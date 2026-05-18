/**
 * RunGuard SDK – capture runtime errors and send them to RunGuard.
 *
 * @example
 * ```ts
 * import { init, capture } from 'runguard-sdk';
 * init({ apiKey: process.env.RUNGUARD_API_KEY! });
 *
 * try {
 *   await doWork();
 * } catch (err) {
 *   capture(err);
 *   throw err;
 * }
 * ```
 */

import { buildPayload, type CaptureOptions, type IngestPayload } from './capture';
import { send } from './client';

export { init, send } from './client';
export { buildPayload, SDK_NAME, SDK_VERSION, _resetCaptureStateForTesting } from './capture';
export type { RunguardConfig } from './client';
export type { CaptureOptions, IngestPayload } from './capture';

/**
 * Capture an error and send it to RunGuard.
 * Uses automatic stack trace and env/service detection.
 * Graceful: if RunGuard is unreachable or misconfigured, does not throw.
 *
 * @param error - Error instance or any value (stringified if not Error)
 * @param options - Optional service, env, or metadata overrides
 * @returns Promise that resolves to true if sent successfully, false otherwise
 */
export function capture(error: unknown, options: CaptureOptions = {}): Promise<boolean> {
  const payload = buildPayload(error, options);
  return send(payload);
}

/**
 * Synchronous capture that fires-and-forgets (for use in narrow contexts).
 * Still uses the same graceful behavior; does not throw.
 */
export function captureSync(error: unknown, options: CaptureOptions = {}): void {
  const payload = buildPayload(error, options);
  send(payload).catch(() => {});
}
