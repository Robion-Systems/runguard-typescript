import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetCaptureStateForTesting,
  buildPayload,
  capture,
  captureSync,
  init,
  SDK_NAME,
  SDK_VERSION,
  send,
} from './index';
import { _resetClientStateForTesting } from './client';

beforeEach(() => {
  _resetCaptureStateForTesting();
  _resetClientStateForTesting();
});

describe('buildPayload — basics', () => {
  it('extracts message and stack from Error', () => {
    const err = new Error('boom');
    err.stack = 'Error: boom\n    at foo (file.ts:1:1)';
    const payload = buildPayload(err);
    expect(payload.message).toBe('boom');
    expect(payload.stack).toContain('file.ts:1:1');
    expect(payload.service).toBeDefined();
    expect(payload.env).toBeDefined();
    expect(payload.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('accepts service and env overrides', () => {
    const payload = buildPayload(new Error('x'), { service: 'my-svc', env: 'staging' });
    expect(payload.service).toBe('my-svc');
    expect(payload.env).toBe('staging');
  });

  it('accepts string timestamp override', () => {
    const payload = buildPayload(new Error('x'), { timestamp: '2026-01-02T03:04:05.000Z' });
    expect(payload.timestamp).toBe('2026-01-02T03:04:05.000Z');
  });

  it('accepts Date timestamp override', () => {
    const when = new Date('2026-01-02T03:04:05.000Z');
    const payload = buildPayload(new Error('x'), { timestamp: when });
    expect(payload.timestamp).toBe('2026-01-02T03:04:05.000Z');
  });
});

describe('buildPayload — non-Error throws', () => {
  it('handles plain string and synthesizes a real stack', () => {
    const payload = buildPayload('something broke');
    expect(payload.message).toBe('something broke');
    expect(payload.stack).toContain('something broke');
    // Synthesized stack must include at least one (file:line:col) frame so the
    // server-side grouping signature doesn't collapse every string throw together.
    expect(payload.stack).toMatch(/\(.+:\d+:\d+\)|\b\S+:\d+:\d+/);
  });

  it('strips SDK frames from synthesized stacks so the user frame is at the top', () => {
    const payload = buildPayload('something broke');
    // SDK frames (runguard-sdk install path, or packages/runguard-typescript
    // dev path) should not appear in the synthesized stack — the user's call
    // site stays at the top.
    for (const line of payload.stack.split('\n')) {
      expect(line).not.toMatch(/[\\/]runguard-sdk[\\/]/);
      expect(line).not.toMatch(/[\\/]packages[\\/]runguard-typescript[\\/]/);
    }
  });

  it('serializes plain objects instead of losing them to [object Object]', () => {
    const payload = buildPayload({ code: 'E_FOO', detail: 'x' });
    expect(payload.message).toContain('E_FOO');
    expect(payload.message).toContain('x');
    expect(payload.stack.length).toBeGreaterThan(0);
  });

  it('uses object.message when present', () => {
    const payload = buildPayload({ message: 'custom message', code: 'E_BAR' });
    expect(payload.message).toBe('custom message');
  });

  it('handles circular references without throwing', () => {
    const a: Record<string, unknown> = { name: 'a' };
    a.self = a;
    const payload = buildPayload(a);
    expect(payload.message).toContain('Circular');
  });

  it('handles null and undefined', () => {
    expect(buildPayload(null).message).toBe('null');
    expect(buildPayload(undefined).message).toBe('undefined');
    expect(buildPayload(null).stack.length).toBeGreaterThan(0);
  });

  it('handles BigInt-valued fields without falling back to [object: unserializable]', () => {
    const payload = buildPayload({ code: 'E_QUOTA', limit: 1000n });
    expect(payload.message).toContain('E_QUOTA');
    expect(payload.message).toContain('1000n');
    expect(payload.message).not.toBe('[object: unserializable]');
  });

  it('handles Symbol values without throwing', () => {
    const sym = Symbol('marker');
    const payload = buildPayload({ tag: sym, code: 'E_SYM' });
    expect(payload.message).toContain('E_SYM');
    expect(payload.message).not.toBe('[object: unserializable]');
  });

  it('coerces a thrown BigInt to a string', () => {
    const payload = buildPayload(42n);
    expect(payload.message).toBe('42n');
  });
});

describe('buildPayload — env precedence (RUNGUARD_ENV overrides NODE_ENV)', () => {
  const original = { RUNGUARD_ENV: process.env.RUNGUARD_ENV, NODE_ENV: process.env.NODE_ENV };
  afterEach(() => {
    process.env.RUNGUARD_ENV = original.RUNGUARD_ENV;
    process.env.NODE_ENV = original.NODE_ENV;
  });

  it('RUNGUARD_ENV wins over NODE_ENV', () => {
    process.env.NODE_ENV = 'production';
    process.env.RUNGUARD_ENV = 'staging-eu';
    expect(buildPayload(new Error('x')).env).toBe('staging-eu');
  });

  it('falls back to NODE_ENV when RUNGUARD_ENV is unset', () => {
    delete process.env.RUNGUARD_ENV;
    process.env.NODE_ENV = 'test';
    expect(buildPayload(new Error('x')).env).toBe('test');
  });
});

describe('buildPayload — service detection chain', () => {
  const keys = ['RUNGUARD_SERVICE', 'OTEL_SERVICE_NAME', 'K_SERVICE', 'FLY_APP_NAME', 'npm_package_name'] as const;
  const snapshot: Record<string, string | undefined> = {};
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    for (const k of keys) {
      snapshot[k] = process.env[k];
      delete process.env[k];
    }
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    for (const k of keys) {
      if (snapshot[k] === undefined) delete process.env[k];
      else process.env[k] = snapshot[k];
    }
    warnSpy.mockRestore();
  });

  it('RUNGUARD_SERVICE wins over the rest', () => {
    process.env.RUNGUARD_SERVICE = 'svc-rg';
    process.env.OTEL_SERVICE_NAME = 'svc-otel';
    expect(buildPayload(new Error('x')).service).toBe('svc-rg');
  });

  it('OTEL_SERVICE_NAME used when RUNGUARD_SERVICE missing', () => {
    process.env.OTEL_SERVICE_NAME = 'svc-otel';
    expect(buildPayload(new Error('x')).service).toBe('svc-otel');
  });

  it('K_SERVICE (Cloud Run) used as a fallback', () => {
    process.env.K_SERVICE = 'svc-cloudrun';
    expect(buildPayload(new Error('x')).service).toBe('svc-cloudrun');
  });

  it('FLY_APP_NAME used as a fallback', () => {
    process.env.FLY_APP_NAME = 'svc-fly';
    expect(buildPayload(new Error('x')).service).toBe('svc-fly');
  });

  it('npm_package_name used as a fallback (npm scripts only)', () => {
    process.env.npm_package_name = 'my-pkg';
    expect(buildPayload(new Error('x')).service).toBe('my-pkg');
  });

  it('falls back to "app" with a one-time warn when no env hints exist', () => {
    expect(buildPayload(new Error('x')).service).toBe('app');
    expect(warnSpy).toHaveBeenCalledTimes(1);
    // Second call must not re-warn — module-level once flag.
    expect(buildPayload(new Error('y')).service).toBe('app');
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });
});

describe('buildPayload — auto-collected metadata', () => {
  it('always attaches sdk_name and sdk_version', () => {
    const payload = buildPayload(new Error('x'));
    expect(payload.metadata?.sdk_name).toBe(SDK_NAME);
    expect(payload.metadata?.sdk_version).toBe(SDK_VERSION);
  });

  it('attaches runtime/platform/pid in Node', () => {
    const payload = buildPayload(new Error('x'));
    expect(payload.metadata?.sdk_runtime).toMatch(/^node-/);
    expect(payload.metadata?.sdk_platform).toBeTruthy();
    expect(payload.metadata?.sdk_pid).toMatch(/^\d+$/);
  });

  it.each([
    ['Cloudflare-Workers', 'cloudflare-workers'],
    ['Mozilla/5.0 (Macintosh) Chrome/140.0', 'browser'],
  ])('without a Node process, user agent %s is runtime %s', (userAgent, runtime) => {
    vi.stubGlobal('process', undefined);
    vi.stubGlobal('navigator', { userAgent });
    try {
      const { metadata } = buildPayload(new Error('x'), { service: 'app' });
      expect(metadata?.sdk_runtime).toBe(runtime);
      expect(metadata?.sdk_platform).toBe(userAgent);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('is a Worker, not Node, when nodejs_compat provides a process', () => {
    vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' });
    try {
      const { metadata } = buildPayload(new Error('x'), { service: 'app' });
      expect(metadata?.sdk_runtime).toBe('cloudflare-workers');
      expect(metadata?.sdk_pid).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('user-supplied metadata overrides auto fields on conflict', () => {
    const payload = buildPayload(new Error('x'), { metadata: { sdk_version: 'spoofed', custom: 'v' } });
    expect(payload.metadata?.sdk_version).toBe('spoofed');
    expect(payload.metadata?.custom).toBe('v');
  });

  it('coerces BigInt user-metadata values so JSON.stringify of the payload never throws', () => {
    const payload = buildPayload(new Error('x'), { metadata: { limit: 1000n } });
    expect(payload.metadata?.limit).toBe('1000n');
    // Must round-trip through JSON.stringify (which is what client.send does).
    expect(() => JSON.stringify(payload)).not.toThrow();
  });

  it('coerces Symbol and function user-metadata values', () => {
    const payload = buildPayload(new Error('x'), {
      metadata: { tag: Symbol('m'), fn: () => 1 },
    });
    expect(typeof payload.metadata?.tag).toBe('string');
    expect(typeof payload.metadata?.fn).toBe('string');
    expect(() => JSON.stringify(payload)).not.toThrow();
  });

  it('drops null/undefined user-metadata values rather than emitting "null"/"undefined"', () => {
    const payload = buildPayload(new Error('x'), {
      metadata: { kept: 'yes', dropNull: null, dropUndef: undefined },
    });
    expect(payload.metadata?.kept).toBe('yes');
    expect(payload.metadata).not.toHaveProperty('dropNull');
    expect(payload.metadata).not.toHaveProperty('dropUndef');
  });
});

describe('capture — graceful behavior', () => {
  it('returns false when apiKey is empty and does not call fetch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('ok', { status: 200 }),
    );
    init({ apiKey: '' });
    const result = await capture(new Error('test'));
    expect(result).toBe(false);
    // Was a real bug pre-0.2.0: empty key still made a network round-trip.
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('returns false when never initialized and RUNGUARD_API_KEY unset', async () => {
    const orig = process.env.RUNGUARD_API_KEY;
    delete process.env.RUNGUARD_API_KEY;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('ok', { status: 200 }),
    );
    try {
      const result = await capture(new Error('test'));
      expect(result).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      if (orig !== undefined) process.env.RUNGUARD_API_KEY = orig;
    }
  });

  it('returns false on network error without throwing', async () => {
    init({ apiKey: 'rg_anything', baseUrl: 'http://127.0.0.1:1' });
    const result = await capture(new Error('test'));
    expect(result).toBe(false);
  });

  it('returns false when the configured timeout elapses (no wall-clock assertion)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, fetchInit) => {
      return new Promise((_resolve, reject) => {
        const signal = (fetchInit as RequestInit | undefined)?.signal;
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    });
    init({ apiKey: 'rg_anything', baseUrl: 'http://localhost:9', timeoutMs: 25 });
    const result = await capture(new Error('test'));
    expect(result).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  });

  it('sends x-api-key and User-Agent headers', async () => {
    let observedHeaders: Record<string, string> | undefined;
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((_url, fetchInit) => {
        const headers = (fetchInit as RequestInit | undefined)?.headers as
          | Record<string, string>
          | undefined;
        observedHeaders = headers;
        return Promise.resolve(new Response('ok', { status: 200 }));
      });
    init({ apiKey: 'rg_unit_test' });
    const ok = await capture(new Error('x'));
    expect(ok).toBe(true);
    expect(observedHeaders?.['x-api-key']).toBe('rg_unit_test');
    expect(observedHeaders?.['User-Agent']).toMatch(/^runguard-sdk\/\d+\.\d+\.\d+/);
    fetchSpy.mockRestore();
  });

  it('init() may be called multiple times — last config wins', async () => {
    const seenUrls: string[] = [];
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((url) => {
        seenUrls.push(typeof url === 'string' ? url : (url as URL).toString());
        return Promise.resolve(new Response('ok', { status: 200 }));
      });
    init({ apiKey: 'rg_first', baseUrl: 'https://first.example' });
    init({ apiKey: 'rg_second', baseUrl: 'https://second.example' });
    await capture(new Error('x'));
    expect(seenUrls).toEqual(['https://second.example/ingest']);
    fetchSpy.mockRestore();
  });
});

describe('client — RUNGUARD_TIMEOUT_MS env parsing', () => {
  const original = process.env.RUNGUARD_TIMEOUT_MS;
  afterEach(() => {
    if (original === undefined) delete process.env.RUNGUARD_TIMEOUT_MS;
    else process.env.RUNGUARD_TIMEOUT_MS = original;
  });

  it('honors RUNGUARD_TIMEOUT_MS when init does not pass timeoutMs', async () => {
    process.env.RUNGUARD_TIMEOUT_MS = '15';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((_u, fetchInit) => {
      return new Promise((_resolve, reject) => {
        const signal = (fetchInit as RequestInit | undefined)?.signal;
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    });
    init({ apiKey: 'rg_x' });
    const result = await capture(new Error('x'));
    expect(result).toBe(false);
    fetchSpy.mockRestore();
  });

  it('ignores non-numeric RUNGUARD_TIMEOUT_MS', async () => {
    process.env.RUNGUARD_TIMEOUT_MS = 'not-a-number';
    // Should fall back to default (3000ms) — verify by checking init does not throw and send works.
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('ok', { status: 200 }));
    init({ apiKey: 'rg_x' });
    const ok = await send({
      service: 'svc',
      env: 'test',
      timestamp: new Date().toISOString(),
      message: 'm',
      stack: 'm',
    });
    expect(ok).toBe(true);
    fetchSpy.mockRestore();
  });
});

describe('captureSync', () => {
  it('does not throw and invokes send', () => {
    const sendSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('ok', { status: 200 }));
    init({ apiKey: 'rg_x' });
    expect(() => captureSync(new Error('test'))).not.toThrow();
    expect(sendSpy).toHaveBeenCalledTimes(1);
    sendSpy.mockRestore();
  });
});
