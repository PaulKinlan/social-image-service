# Social Image Service

Automatically generates branded social preview images for blog posts using Gemini Nano Banana image generation. Crawls post URLs, derives site brand profiles, and produces versioned image artifacts with full provenance. A deterministic SVG→PNG fallback renderer (resvg-wasm + bundled Inter font) produces 1200×630 OG cards when generation is unavailable.

Runs on **Cloudflare Workers** (migrated from Deno Deploy).

## Status

**Architecture/POC — not production-ready.** Real pixel crop/resize implemented but JPEG handling incomplete.

## Quick start

Requires Node.js 22+.

```bash
npm ci
cp .dev.vars.example .dev.vars   # local secrets (gitignored); GEMINI_MOCK=true = no paid calls
npm run dev                      # wrangler dev on http://localhost:8787
npm run typecheck                # tsc --noEmit
npm test                         # Vitest inside workerd (@cloudflare/vitest-pool-workers)
npm run deploy:dry-run           # bundle + validate config without uploading
```

Smoke-test a running Worker (local or deployed):

```bash
BASE_URL=http://localhost:8787 ADMIN_TOKEN=change-me-local-admin-token node scripts/smoke.mjs
```

After changing `wrangler.jsonc`, regenerate binding types with `npm run cf-typegen` (CI fails if `worker-configuration.d.ts` is stale).

> **Local dev note:** `wrangler.jsonc` targets `compatibility_date` 2026-11-29, but the workerd binary shipped with the pinned Wrangler only runs dates up to 2026-11-11 locally, so `npm run dev` passes `--compatibility-date=2026-11-11` (and Vitest pins 2026-08-06 for the pool's bundled workerd). Drop these overrides once Wrangler is upgraded. Deploys always use the date in `wrangler.jsonc`.

## HTTP API

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/`, `/health` | — | Service status + endpoint list |
| GET | `/api/metadata?url=` | — | Extract page metadata (allowlisted sites only) |
| GET | `/api/brand?url=` | — | Derive the site brand profile |
| GET | `/api/brief?url=` | — | Generate a creative brief |
| GET | `/api/og?url=` | — | Fallback OG PNG (1200×630), cached in the Cache API + optional R2 |
| POST | `/api/generate` | Bearer | Generate image candidates (budget-guarded) |
| POST | `/api/edit` | Bearer | Natural-language edit (501 — not yet implemented) |

POST requests require `Authorization: Bearer $ADMIN_TOKEN`; bodies are capped at 10 KB.

## Deploying to Cloudflare

```bash
npx wrangler login

# 1. (Optional) R2 bucket for persistent OG PNG caching.
#    Skip and delete the "r2_buckets" block in wrangler.jsonc to use the Cache API only.
npx wrangler r2 bucket create social-image-og-cache

# 2. Secrets (prompted interactively; never pass values as arguments)
npx wrangler secret put ADMIN_TOKEN       # e.g. output of: openssl rand -hex 32
npx wrangler secret put GEMINI_API_KEY    # optional; without it the mock transport is used

# 3. Deploy
npx wrangler deploy
```

Configuration lives in [`wrangler.jsonc`](wrangler.jsonc):

| Name | Kind | Purpose |
| --- | --- | --- |
| `ADMIN_TOKEN` | secret | Bearer token for POST endpoints (fails closed if unset) |
| `GEMINI_API_KEY` | secret | Gemini API key (sent via `x-goog-api-key` header) |
| `OG_CACHE` | R2 binding (optional) | Persistent cache for rendered fallback PNGs |
| `RATE_LIMITER` | Rate Limiting binding | 30 requests / 60 s per client IP |
| `ALLOWED_ORIGINS` | var | Extra CORS origins (comma-separated) |
| `GEMINI_MODEL` | var | Default model (`gemini-3.1-flash-image`) |
| `GEMINI_MOCK` | var | `"true"` forces the mock transport |
| `ALLOW_LOCALHOST_TARGETS` | var | `"true"` allows crawling `localhost` (local dev only) |

Observability (Workers Logs + Traces) is enabled; logs are structured JSON.

> **CPU note:** rendering a fallback PNG with resvg-wasm takes more CPU than the Workers Free plan allows per request. Use the Workers Paid plan (rendered images are cached at the edge and in R2, so renders are infrequent).

## Architecture

```
src/
├── worker.ts          # Worker entrypoint (default export only)
├── app.ts             # Router + handlers, Cache API / R2 caching, body cap
└── security.ts        # Timing-safe bearer auth, CORS allowlist, fallback rate limiter
lib/
├── provider.ts        # Single transport interface (mock + GeminiGenerateContent), env passed explicitly
├── budget-guard.ts    # Hard call-count/$ budget enforcement
├── brand-profile.ts   # Per-site brand derivation + versioned master prompt
├── creative-brief.ts  # Post-specific creative brief with N variants
├── candidates.ts      # Budget-aware candidate generation + selection
├── image-ops.ts       # PNG codec (decode/encode/crop/resize)
├── post-process.ts    # Dimension measurement + crop planning
├── output-pipeline.ts # Social spec definitions + fail-closed validation
├── publish-gate.ts    # Single publication function with rejection gates
├── manifest.ts        # Versioned artifact provenance
├── edit-intent.ts     # Natural-language editing via provider
├── crawl.ts           # SSRF-safe URL fetcher + metadata extraction
├── render.ts          # FALLBACK ONLY: deterministic SVG→PNG via @resvg/resvg-wasm
├── inter.ttf          # Font bundled into the Worker (wrangler "Data" module rule)
└── health.ts          # Site health monitoring (SEO/CWV checks)
test/                  # Vitest suites run inside workerd
scripts/smoke.mjs      # HTTP smoke test for a running Worker
```

## Supported sites

- aifoc.us
- paul.kinlan.me

## Security

- Secrets are Wrangler secrets only — never in source, config, logs, or git
- Bearer auth compares SHA-256 digests with `crypto.subtle.timingSafeEqual` (no length/timing leaks) and fails closed when `ADMIN_TOKEN` is unset
- Gemini key sent via `x-goog-api-key` header, never in URL query params
- SSRF-safe crawler: domain allowlist, http(s) only, no credentials, no IP-literal hosts (any encoding), default ports only, every redirect hop re-validated, timeouts, streamed size cap; `localhost` only with `ALLOW_LOCALHOST_TARGETS=true`
- CORS allowlist: configured origins + the Worker's own origin + localhost dev origins
- Rate limiting via the Workers Rate Limiting binding, with an in-memory per-isolate fallback
- Mock artifacts marked `isMock: true` and can never pass publication gate
- Hard budget guard prevents cost abuse (per isolate; use a Durable Object if a strict global cap is needed)

## License

MIT
