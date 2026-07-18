# Social Image Service

Automatically generates branded social preview images for blog posts using Gemini Nano Banana image generation. Crawls post URLs, derives site brand profiles, and produces versioned image artifacts with full provenance.

## Status

**Architecture/POC — not production-ready.** One controlled smoke test completed. Real pixel crop/resize implemented but JPEG handling incomplete. No deployment yet.

## Quick start

```bash
deno task check   # type-check all modules
deno task test    # run all unit tests (35+)
deno task dev     # start local server on :8000
```

## Architecture

```
lib/
├── provider.ts        # Single transport interface (mock + GeminiGenerateContent)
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
├── render.ts          # FALLBACK ONLY: deterministic SVG→PNG via resvg
└── health.ts          # Site health monitoring (SEO/CWV checks)
```

## Supported sites

- aifoc.us
- paul.kinlan.me

## Security

- API keys loaded via environment variables only — never in source, logs, or git
- Gemini key sent via `x-goog-api-key` header, never in URL query params
- SSRF-safe crawler with domain allowlist
- Mock artifacts marked `isMock: true` and can never pass publication gate
- Hard budget guard prevents cost abuse

## License

MIT
