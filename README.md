# Social Image Service

Automatically generates branded social preview images (OG images) from post URLs. Deno-deployable, multi-site, with caching and an admin dashboard.

## Run locally

```bash
deno task dev
# http://localhost:8000
```

## API

### Generate social image
```
GET /api/og?url=https://aifoc.us/some-post/
→ image/png (1200×630)
```

### Extract metadata (no image)
```
GET /api/metadata?url=https://aifoc.us/some-post/
→ { title, description, siteName, author, ... }
```

## Supported sites
- aifoc.us
- paul.kinlan.me

## Tech
- Deno + Deno Deploy
- Satori (JSX→SVG) + resvg-wasm (SVG→PNG) for image rendering
- SSRF-safe crawler with domain allowlist
- Per-site branding configs (colors, fonts, layouts)

## Roadmap
- [x] URL crawl + metadata extraction
- [x] Satori-based image rendering
- [x] Per-site branding
- [ ] Deno KV caching with immutable versioned URLs
- [ ] Multi-site admin dashboard
- [ ] Natural-language intent editing
- [ ] Platform-specific variants
- [ ] Hugo build-time integration
