import { SDK_NAME, SDK_VERSION, type IngestPayload } from './capture';

export interface RunguardConfig {
  apiKey: string;
  baseUrl?: string;
  /** Abort send after this many ms (default 3000). */
  timeoutMs?: number;
}

const DEFAULT_BASE_URL = 'https://api.runguard.ai';
const DEFAULT_TIMEOUT_MS = 3000;

interface ResolvedConfig {
  apiKey: string;
  baseUrl: string;
  timeoutMs: number;
}

let globalConfig: ResolvedConfig | null = null;

/**
 * Test-only: reset module-level config so tests don't leak between cases.
 * Not part of the public SDK surface.
 */
export function _resetClientStateForTesting(): void {
  globalConfig = null;
}

function resolveBaseUrl(explicit: string | undefined): string {
  if (explicit) return explicit;
  const fromEnv =
    typeof process !== 'undefined' && typeof process.env?.RUNGUARD_BASE_URL === 'string'
      ? process.env.RUNGUARD_BASE_URL
      : undefined;
  return fromEnv ?? DEFAULT_BASE_URL;
}

function resolveTimeout(explicit: number | undefined): number {
  if (typeof explicit === 'number' && explicit > 0) return explicit;
  if (typeof process !== 'undefined') {
    const raw = process.env?.RUNGUARD_TIMEOUT_MS;
    if (typeof raw === 'string') {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return DEFAULT_TIMEOUT_MS;
}

/**
 * Configure the SDK. `apiKey` is required; `baseUrl` and `timeoutMs` are
 * optional. May be called multiple times; each call replaces the previous
 * config.
 */
export function init(config: RunguardConfig): void {
  globalConfig = {
    apiKey: config.apiKey,
    baseUrl: resolveBaseUrl(config.baseUrl),
    timeoutMs: resolveTimeout(config.timeoutMs),
  };
}

function resolveRuntimeConfig(): ResolvedConfig | null {
  if (globalConfig) {
    // Empty apiKey is treated as "not configured" so we don't waste a fetch
    // slot (and a 3s timeout budget per call) on a guaranteed 401.
    if (!globalConfig.apiKey) return null;
    return globalConfig;
  }
  const apiKey =
    typeof process !== 'undefined' && typeof process.env?.RUNGUARD_API_KEY === 'string'
      ? process.env.RUNGUARD_API_KEY
      : undefined;
  if (!apiKey) return null;
  return {
    apiKey,
    baseUrl: resolveBaseUrl(undefined),
    timeoutMs: resolveTimeout(undefined),
  };
}

function userAgent(): string {
  if (typeof process !== 'undefined' && process.versions?.node) {
    return `${SDK_NAME}/${SDK_VERSION} node/${process.versions.node}`;
  }
  return `${SDK_NAME}/${SDK_VERSION}`;
}

/**
 * Send an ingest payload to RunGuard. Never throws; returns false on any
 * failure (missing key, network error, non-2xx response, or timeout).
 */
export async function send(payload: IngestPayload): Promise<boolean> {
  const cfg = resolveRuntimeConfig();
  if (!cfg) return false;

  const url = cfg.baseUrl.replace(/\/$/, '') + '/ingest';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': cfg.apiKey,
        'User-Agent': userAgent(),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
