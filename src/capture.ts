/**
 * Build ingest payload from an error.
 * Captures message, stack, and auto-detects service/env when possible.
 */
export interface CaptureOptions {
  service?: string;
  env?: string;
  timestamp?: string | Date;
  metadata?: Record<string, unknown>;
}

export interface IngestPayload {
  service: string;
  env: string;
  timestamp: string;
  message: string;
  stack: string;
  metadata?: Record<string, string | number | boolean>;
}

export const SDK_NAME = 'runguard-sdk';
export const SDK_VERSION = '1.0.2';

// Patterns that identify a stack frame as coming from inside the SDK package.
// `runguard-sdk/dist/` covers the published-from-npm install path;
// `packages/runguard-typescript/` covers monorepo dev mode where the SDK is
// consumed directly from source.
const SDK_FRAME_PATTERNS: RegExp[] = [
  /[\\/]runguard-sdk[\\/]/,
  /[\\/]packages[\\/]runguard-typescript[\\/]/,
];

let warnedAboutServiceFallback = false;

/**
 * Test-only: reset module-level state so tests don't leak between cases.
 * Not part of the public SDK surface.
 */
export function _resetCaptureStateForTesting(): void {
  warnedAboutServiceFallback = false;
}

function safeStringify(value: unknown): string {
  try {
    const seen = new WeakSet();
    return JSON.stringify(value, (_key, v) => {
      // BigInt and Symbol both throw inside JSON.stringify; coerce explicitly
      // so we don't fall all the way through to '[object: unserializable]'.
      if (typeof v === 'bigint') return `${v.toString()}n`;
      if (typeof v === 'symbol') return v.toString();
      if (typeof v === 'function') return `[Function: ${v.name || 'anonymous'}]`;
      if (typeof v === 'object' && v !== null) {
        if (seen.has(v)) return '[Circular]';
        seen.add(v);
      }
      return v;
    }) ?? '[object: unserializable]';
  } catch {
    return '[object: unserializable]';
  }
}

function coerceMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error === null || error === undefined) return String(error);
  if (typeof error === 'bigint') return `${error.toString()}n`;
  if (typeof error === 'symbol') return error.toString();
  if (typeof error === 'object') {
    const obj = error as { message?: unknown };
    if (typeof obj.message === 'string' && obj.message.length > 0) return obj.message;
    return safeStringify(error);
  }
  return String(error);
}

/**
 * Drop frames pointing back into the SDK package so the user's call site is
 * at the top of any synthesized stack — without this, server-side grouping
 * would key off `coerceStack`/`buildPayload` frames and cluster unrelated
 * throws under one signature.
 */
function trimSdkFrames(stack: string): string {
  const lines = stack.split('\n');
  if (lines.length <= 1) return stack;
  const [header, ...frames] = lines;
  const userFrames = frames.filter((line) => !SDK_FRAME_PATTERNS.some((re) => re.test(line)));
  return [header, ...userFrames].join('\n');
}

function coerceStack(error: unknown, message: string): string {
  if (error instanceof Error && typeof error.stack === 'string') return error.stack;
  if (
    typeof error === 'object' &&
    error !== null &&
    'stack' in error &&
    typeof (error as { stack: unknown }).stack === 'string'
  ) {
    return (error as { stack: string }).stack;
  }
  // Synthesize so the server has at least one `(file:line:col)` frame for
  // grouping — without this, every non-Error throw collapses to one signature.
  const synthetic = new Error(message);
  return trimSdkFrames(synthetic.stack ?? message);
}

/**
 * Auto-detect environment. Order: RUNGUARD_ENV (explicit override) → NODE_ENV
 * → 'production'. Pre-0.2.0 the order was inverted, making RUNGUARD_ENV
 * unreachable whenever NODE_ENV was set.
 */
function detectEnv(): string {
  const env = typeof process !== 'undefined' ? process.env : undefined;
  if (env?.RUNGUARD_ENV) return env.RUNGUARD_ENV;
  if (env?.NODE_ENV) return env.NODE_ENV;
  return 'production';
}

/**
 * Auto-detect service name. Order:
 *   RUNGUARD_SERVICE → OTEL_SERVICE_NAME → K_SERVICE (Cloud Run) →
 *   FLY_APP_NAME (fly.io) → npm_package_name (set only inside `npm run …` scripts) →
 *   'app' (with a one-time warning).
 *
 * We deliberately do NOT read `cwd/package.json` — doing so requires `node:fs`
 * which can't be statically imported in browser/Workers bundles, and any
 * runtime workaround (eval('require'), dynamic import) either breaks ESM
 * consumers or forces buildPayload to become async. Callers that need a
 * package-derived service name should pass it to capture() or set RUNGUARD_SERVICE.
 */
function detectService(): string {
  const env = typeof process !== 'undefined' ? process.env : undefined;
  if (env?.RUNGUARD_SERVICE) return env.RUNGUARD_SERVICE;
  if (env?.OTEL_SERVICE_NAME) return env.OTEL_SERVICE_NAME;
  if (env?.K_SERVICE) return env.K_SERVICE;
  if (env?.FLY_APP_NAME) return env.FLY_APP_NAME;
  if (env?.npm_package_name) return env.npm_package_name;
  if (!warnedAboutServiceFallback) {
    warnedAboutServiceFallback = true;
    // One-time signal. Intentional that this fires once per Workers isolate
    // (module-level state persists for the isolate lifetime) — keeps logs
    // quiet for long-lived isolates while still alerting the operator once.
    // eslint-disable-next-line no-console
    console.warn(
      '[runguard] service name could not be detected; defaulting to "app". ' +
        'Pass `service` to capture() or set RUNGUARD_SERVICE / OTEL_SERVICE_NAME.',
    );
  }
  return 'app';
}

function collectAutoMetadata(): Record<string, string> {
  const out: Record<string, string> = {
    sdk_name: SDK_NAME,
    sdk_version: SDK_VERSION,
  };
  // `navigator` is a runtime global not in our @types/node-only lib, so reach
  // for it through globalThis.
  const userAgent = (globalThis as { navigator?: { userAgent?: unknown } }).navigator?.userAgent;
  // First, because Workers look like Node with `nodejs_compat` (a `process`) and
  // like a browser without it. Cloudflare documents this fixed user agent.
  if (userAgent === 'Cloudflare-Workers') {
    out.sdk_runtime = 'cloudflare-workers';
    out.sdk_platform = userAgent;
    return out;
  }
  if (typeof process !== 'undefined') {
    if (process.versions?.node) out.sdk_runtime = `node-${process.versions.node}`;
    if (process.platform) out.sdk_platform = process.platform;
    if (typeof process.pid === 'number') out.sdk_pid = String(process.pid);
    const host = process.env?.HOSTNAME;
    if (host) out.sdk_hostname = host;
  } else if (typeof userAgent === 'string') {
    out.sdk_runtime = 'browser';
    out.sdk_platform = userAgent.slice(0, 200);
  }
  return out;
}

/**
 * Coerce user-supplied metadata to JSON-safe primitives so JSON.stringify of
 * the final payload never throws. The server expects string-coercible values
 * with a 1000-char cap; the SDK does the cap server-side, but we MUST handle
 * BigInt/Symbol/function/undefined here because JSON.stringify of those would
 * either throw (BigInt/Symbol) or silently drop fields (undefined/function).
 */
function coerceUserMetadata(input: Record<string, unknown>): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out[key] = value;
      continue;
    }
    if (typeof value === 'bigint') {
      out[key] = `${value.toString()}n`;
      continue;
    }
    if (typeof value === 'symbol') {
      out[key] = value.toString();
      continue;
    }
    out[key] = safeStringify(value);
  }
  return out;
}

function normalizeTimestamp(value: CaptureOptions['timestamp']): string {
  if (value === undefined) return new Date().toISOString();
  if (value instanceof Date) return value.toISOString();
  // Accept any string the caller passes; ingest validates ISO8601 server-side.
  return value;
}

/**
 * Build an ingest payload from an error and optional overrides.
 */
export function buildPayload(error: unknown, options: CaptureOptions = {}): IngestPayload {
  const message = coerceMessage(error);
  const stack = coerceStack(error, message);
  const timestamp = normalizeTimestamp(options.timestamp);
  const metadata: Record<string, string | number | boolean> = {
    ...collectAutoMetadata(),
    ...(options.metadata ? coerceUserMetadata(options.metadata) : {}),
  };
  return {
    service: options.service ?? detectService(),
    env: options.env ?? detectEnv(),
    timestamp,
    message,
    stack,
    metadata,
  };
}
