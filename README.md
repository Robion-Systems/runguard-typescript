# runguard-sdk

[RunGuard](https://runguard.ai/?utm_source=npm&utm_medium=package) is an error inbox for people who build with AI. Your own AI, such as Claude Code, reads the errors through MCP and opens a pull request with a fix.

This package sends the errors of your TypeScript or JavaScript app to it. Runs on **Node.js**, **Cloudflare Workers**, **Bun**, **Deno**, and **browsers** with a single package.

Zero runtime dependencies. Uses the platform's global `fetch`.

> **Read-only mirror.** This repo is a snapshot of the SDK source published
> to [npm as `runguard-sdk`](https://www.npmjs.com/package/runguard-sdk).
> Pull requests cannot be merged here — please open an issue describing
> the problem or change, and we'll work it back into the upstream source.
> The SDK is developed in a private monorepo by [Robion Systems](https://github.com/Robion-Systems).

## Prerequisites

1. Sign in at [runguard.ai](https://runguard.ai/?utm_source=npm&utm_medium=package) with Google or GitHub.
2. Create a project. You get a server key, which starts with `rg_`. Keep it secret.
3. For errors in the browser, also make a browser key in the project, under **Connect your AI**. It starts with `rgb_` and only works on the addresses you list.

## Install

```bash
npm install runguard-sdk
```

## Usage

```ts
import { init, capture } from 'runguard-sdk';

// Once at app startup (or set RUNGUARD_API_KEY env var)
init({ apiKey: process.env.RUNGUARD_API_KEY! });

try {
  await doWork();
} catch (err) {
  capture(err); // sends to RunGuard; never throws, never blocks > 3s
  throw err;
}
```

### Cloudflare Workers

The SDK is workerd-compatible out of the box. Pass the API key from your binding rather than reading `process.env`:

```ts
import { init, capture } from 'runguard-sdk';

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    init({ apiKey: env.RUNGUARD_API_KEY });
    try {
      return await handle(request);
    } catch (err) {
      ctx.waitUntil(capture(err, { service: 'edge-api' }));
      throw err;
    }
  },
};
```

### Next.js

For errors on the server, make `instrumentation.ts` in the root of your project, or in `src/` if you use that. It needs Next.js 15 or newer:

```ts
import { init, capture } from 'runguard-sdk';

export function register() {
  init({ apiKey: process.env.RUNGUARD_API_KEY! });
}

export async function onRequestError(error: unknown) {
  await capture(error);
}
```

For errors in the browser, use the browser code below with a browser key.

### Browser

```ts
import { init, capture } from 'runguard-sdk';

// The browser key. Never put the server key (rg_) in a web page:
// everyone can read it there, and RunGuard refuses it.
init({ apiKey: 'rgb_your_browser_key' });

window.addEventListener('error', (e) => capture(e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => capture(e.reason));
```

## What happens next

RunGuard groups the errors in your project's inbox. Your own AI, such as Claude Code or Cursor, can read them there and open a pull request with a fix. Connect it in your project under **Connect your AI**.

## Options

- **`init({ apiKey, baseUrl?, timeoutMs? })`** — configure the SDK.
  - `baseUrl` defaults to `https://api.runguard.ai` or `RUNGUARD_BASE_URL`.
  - `timeoutMs` defaults to `3000` (or `RUNGUARD_TIMEOUT_MS`). The send is aborted and returns `false` after this many ms.
- **`capture(error, options?)`** — send an error. Returns `Promise<boolean>` (true if sent). Options: `service`, `env`, `timestamp` (`string | Date`), `metadata`.
- **`captureSync(error, options?)`** — fire-and-forget; does not return a promise.

### Env vars

- `RUNGUARD_API_KEY` — API key (if not passed to `init`)
- `RUNGUARD_BASE_URL` — Ingest base URL (optional)
- `RUNGUARD_TIMEOUT_MS` — Send timeout in ms (default 3000)
- `RUNGUARD_SERVICE` — Service name override
- `RUNGUARD_ENV` — Environment override; **wins over `NODE_ENV`**

### Service detection

When `service` is not passed and `RUNGUARD_SERVICE` is unset, the SDK tries, in order:

1. `OTEL_SERVICE_NAME`
2. `K_SERVICE` (Cloud Run)
3. `FLY_APP_NAME` (fly.io)
4. `npm_package_name` (only set inside `npm run …` scripts)
5. Falls back to `"app"` and logs a one-time warning to stderr.

The SDK deliberately does **not** read `<cwd>/package.json` at runtime — doing so requires Node-only filesystem APIs that can't be statically imported in browser / Cloudflare Workers bundles. If none of the above env vars are present, set `RUNGUARD_SERVICE` or pass `service` with each call: `capture(err, { service: 'my-svc' })`.

### Release

Pass your version as `release` in the metadata: `capture(err, { metadata: { release: '1.4.2' } })`. RunGuard uses it to see if a fixed error came back: an older release that is still running doesn't open it again, a newer one does. Without a release, it opens again when it comes back more than a day after the fix.

### Auto-collected metadata

Every payload includes the following keys under `metadata` (in addition to anything you pass):

| Key | Value |
|---|---|
| `sdk_name` | `"runguard-sdk"` |
| `sdk_version` | Package version |
| `sdk_runtime` | `node-<version>` / `cloudflare-workers` / `browser` |
| `sdk_platform` | `process.platform` or `navigator.userAgent` |
| `sdk_pid` | Node process id (Node only) |
| `sdk_hostname` | `process.env.HOSTNAME` when set — typically populated by Kubernetes (pod name), fly.io, and Render. **Not** auto-set by plain Docker, ECS, or Lambda; export `HOSTNAME` in your container if you need it there. |

User-supplied `metadata` keys override SDK auto-keys on collision. Per-payload limit: 20 keys total; values are server-side stringified and truncated to 1000 chars. Client-side, the SDK pre-coerces `BigInt`, `Symbol`, and function values to strings (so `JSON.stringify` of the payload never throws); `null` / `undefined` values are dropped.

### Graceful failure

`capture()` never throws and never blocks longer than `timeoutMs`. It returns `false` when:

- the API key is missing,
- the server returns a non-2xx response (401, 5xx, …),
- the network is unreachable, or
- the send exceeds `timeoutMs` (default 3000 ms).

No retries — the SDK is at-most-once delivery. Pair it with a logger if you need a local fallback for ingest outages.

### Privacy note

Error stacks contain file paths from the throwing process. On developer machines this means paths like `/Users/<you>/...` are sent to RunGuard. Production stacks typically resolve to container paths (`/app/src/...`). If a path is sensitive, change `err.stack` before you call `capture`.

## License

MIT
