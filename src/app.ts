// Social Image Service — request handling (framework-free router).
// Kept separate from src/worker.ts because workerd treats every named export of the
// main module as an entrypoint, so the entry module must only export handlers.
// Public GET: health, metadata/brand/brief inspection, deterministic fallback OG PNG.
// POST (auth required): generate, edit — behind the ADMIN_TOKEN bearer secret.

import { crawl, isAllowed, type CrawlOptions } from '../lib/crawl.ts';
import { deriveBrandProfile } from '../lib/brand-profile.ts';
import { generateCreativeBrief } from '../lib/creative-brief.ts';
import { createTransport } from '../lib/provider.ts';
import { generateCandidates, MODEL_PRICING } from '../lib/candidates.ts';
import { getSmokeGuard } from '../lib/budget-guard.ts';
import { renderImage, getBrand } from '../lib/render.ts';
import { corsHeaders, InMemoryRateLimiter, parseAllowedOrigins, verifyBearer } from './security.ts';

export const VERSION = '0.3.0';
export const MAX_BODY_BYTES = 10_000;
export const RATE_LIMIT_MAX = 30;
export const RATE_LIMIT_WINDOW_MS = 60_000;
const OG_CACHE_CONTROL = 'public, immutable, max-age=86400';

// Per-isolate fallback limiter (intentionally shared across requests; holds no request data).
const fallbackLimiter = new InMemoryRateLimiter(RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS);

type Json = Record<string, unknown>;

interface RequestContext {
  req: Request;
  url: URL;
  env: Env;
  ctx: ExecutionContext;
  cors: Record<string, string>;
  crawlOpts: CrawlOptions;
}

function json(body: Json, status: number, cors: Record<string, string>, extra: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...cors, ...extra } });
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : 'Unknown error';
}

function clientKey(req: Request): string {
  return req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
}

async function checkRateLimit(env: Env, key: string): Promise<boolean> {
  const binding = (env as Partial<Env>).RATE_LIMITER;
  if (binding) {
    const { success } = await binding.limit({ key });
    return success;
  }
  return fallbackLimiter.check(key);
}

function targetParam(c: RequestContext): string | null {
  const target = c.url.searchParams.get('url');
  return target && isAllowed(target, c.crawlOpts) ? target : null;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Read a request body with a hard byte cap, independent of Content-Length honesty. */
async function readBodyCapped(req: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(req.headers.get('content-length') || '0');
  if (declared > maxBytes) return null;
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buf.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(buf);
}

// ─── Public GET handlers ───

function handleHealth(c: RequestContext): Response {
  return json({
    service: 'social-image-service',
    status: 'ok',
    version: VERSION,
    runtime: 'cloudflare-workers',
    endpoints: {
      'GET /api/metadata?url=': 'Public: extract page metadata',
      'GET /api/brand?url=': 'Public: derive site brand profile',
      'GET /api/brief?url=': 'Public: generate creative brief',
      'GET /api/og?url=': 'Public: deterministic fallback OG PNG (1200x630)',
      'POST /api/generate': 'Auth required: generate image candidates',
      'POST /api/edit': 'Auth required: natural-language edit',
    },
  }, 200, c.cors);
}

async function handleMetadata(c: RequestContext): Promise<Response> {
  const target = targetParam(c);
  if (!target) return json({ error: 'Invalid or non-allowlisted URL' }, 400, c.cors);
  try {
    return json({ ...(await crawl(target, c.crawlOpts)) }, 200, c.cors);
  } catch (e) {
    return json({ error: errorMessage(e) }, 502, c.cors);
  }
}

async function handleBrand(c: RequestContext): Promise<Response> {
  const target = targetParam(c);
  if (!target) return json({ error: 'Invalid or non-allowlisted URL' }, 400, c.cors);
  try {
    const brand = await deriveBrandProfile(target, c.crawlOpts);
    return json({
      siteName: brand.siteName,
      palette: brand.palette,
      typography: brand.typography,
      tone: brand.tone,
      visualMotifs: brand.visualMotifs,
      version: brand.version,
    }, 200, c.cors);
  } catch (e) {
    return json({ error: errorMessage(e) }, 502, c.cors);
  }
}

async function handleBrief(c: RequestContext): Promise<Response> {
  const target = targetParam(c);
  if (!target) return json({ error: 'Invalid or non-allowlisted URL' }, 400, c.cors);
  try {
    const brand = await deriveBrandProfile(target, c.crawlOpts);
    const brief = await generateCreativeBrief(target, brand, c.crawlOpts);
    return json({
      postTitle: brief.postTitle,
      postDescription: brief.postDescription.slice(0, 200),
      postDate: brief.postDate,
      variants: brief.variants.map((v) => ({ name: v.name, rationale: v.rationale })),
    }, 200, c.cors);
  } catch (e) {
    return json({ error: errorMessage(e) }, 502, c.cors);
  }
}

/**
 * Fallback OG image. Lookup order: edge Cache API → optional R2 bucket → render.
 * Fresh renders are written back to both tiers via ctx.waitUntil().
 */
async function handleOg(c: RequestContext): Promise<Response> {
  const target = targetParam(c);
  if (!target) return json({ error: 'Invalid URL' }, 400, c.cors);

  const cacheKey = new Request(`${c.url.origin}/api/og?url=${encodeURIComponent(target)}`, { method: 'GET' });
  const edgeCache = typeof caches !== 'undefined' ? caches.default : undefined;
  const bucket = (c.env as Partial<Env>).OG_CACHE;
  const objectKey = `og/v1/${await sha256Hex(target)}.png`;

  const cached = await edgeCache?.match(cacheKey);
  if (cached) {
    return new Response(cached.body, { headers: { ...Object.fromEntries(cached.headers), ...c.cors, 'X-OG-Cache': 'edge' } });
  }

  const pngHeaders = { 'Content-Type': 'image/png', 'Cache-Control': OG_CACHE_CONTROL };

  if (bucket) {
    const obj = await bucket.get(objectKey);
    if (obj) {
      const bytes = new Uint8Array(await obj.arrayBuffer());
      if (edgeCache) c.ctx.waitUntil(edgeCache.put(cacheKey, new Response(bytes, { headers: pngHeaders })));
      return new Response(bytes, { headers: { ...pngHeaders, ...c.cors, 'X-OG-Cache': 'r2' } });
    }
  }

  try {
    const meta = await crawl(target, c.crawlOpts);
    const brand = getBrand(new URL(target).hostname);
    const png = await renderImage(meta.title, meta.description, meta.siteName, { brand });
    if (bucket) {
      c.ctx.waitUntil(bucket.put(objectKey, png, {
        httpMetadata: { contentType: 'image/png', cacheControl: OG_CACHE_CONTROL },
        customMetadata: { sourceUrl: target },
      }));
    }
    if (edgeCache) c.ctx.waitUntil(edgeCache.put(cacheKey, new Response(png.slice(), { headers: pngHeaders })));
    return new Response(png, { headers: { ...pngHeaders, ...c.cors, 'X-OG-Cache': 'miss' } });
  } catch (e) {
    console.error(JSON.stringify({ message: 'og render failed', target, error: errorMessage(e) }));
    return json({ error: errorMessage(e) }, 502, c.cors);
  }
}

// ─── Auth-required POST handlers ───

interface PostBody {
  url?: string;
  instruction?: string;
  imageData?: string;
  mimeType?: string;
  model?: string;
}

async function handleGenerate(c: RequestContext, body: PostBody): Promise<Response> {
  const target = body.url;
  if (!target || typeof target !== 'string' || !isAllowed(target, c.crawlOpts)) {
    return json({ error: 'Invalid or non-allowlisted URL' }, 400, c.cors);
  }
  const model = body.model || c.env.GEMINI_MODEL || 'gemini-3.1-flash-image';
  const cost = MODEL_PRICING[model];
  if (!cost) return json({ error: `Unknown model pricing: ${model}` }, 400, c.cors);

  const guard = getSmokeGuard();
  if (!guard.tryConsume(cost)) {
    return json({ error: 'Budget exhausted', calls: guard.callsMade, spent: guard.spentUsd }, 429, c.cors);
  }

  try {
    const brand = await deriveBrandProfile(new URL(target).origin + '/', c.crawlOpts);
    const brief = await generateCreativeBrief(target, brand, c.crawlOpts);
    const transport = createTransport(c.env);
    const candidates = await generateCandidates(transport, brief, undefined, undefined, model);
    return json({
      postTitle: brief.postTitle,
      model,
      budget: { calls: guard.callsMade, max: guard.limits.maxCalls, spent: guard.spentUsd.toFixed(4), maxUsd: guard.limits.maxCostUsd },
      candidates: candidates.map((cand) => ({
        variant: cand.variant,
        isMock: cand.result.isMock,
        score: cand.score,
        selected: cand.selected,
        provider: cand.result.provider,
        model: cand.result.model,
        mimeType: cand.result.mimeType,
        estimatedCost: cand.result.estimatedCost,
        rationale: cand.rationale,
      })),
    }, 200, c.cors);
  } catch (e) {
    console.error(JSON.stringify({ message: 'generate failed', target, error: errorMessage(e) }));
    return json({ error: errorMessage(e) }, 500, c.cors);
  }
}

function handleEdit(c: RequestContext, body: PostBody): Response {
  if (!body.instruction || !body.imageData) {
    return json({ error: 'Missing instruction or imageData' }, 400, c.cors);
  }
  const guard = getSmokeGuard();
  if (!guard.tryConsume(0.067)) return json({ error: 'Budget exhausted' }, 429, c.cors);
  return json({ error: 'Edit endpoint not yet implemented with real Gemini' }, 501, c.cors);
}

async function handlePost(c: RequestContext): Promise<Response> {
  if (c.url.pathname !== '/api/generate' && c.url.pathname !== '/api/edit') {
    return json({ error: 'Not found' }, 404, c.cors);
  }
  if (!(await verifyBearer(c.req, c.env.ADMIN_TOKEN))) {
    return json({ error: 'Unauthorized' }, 401, c.cors, { 'WWW-Authenticate': 'Bearer' });
  }
  const raw = await readBodyCapped(c.req, MAX_BODY_BYTES);
  if (raw === null) return json({ error: 'Body too large (max 10KB)' }, 413, c.cors);

  let body: PostBody;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    body = parsed as PostBody;
  } catch {
    return json({ error: 'Invalid JSON' }, 400, c.cors);
  }

  return c.url.pathname === '/api/generate' ? handleGenerate(c, body) : handleEdit(c, body);
}

export async function handleRequest(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const cors = corsHeaders(req, parseAllowedOrigins(env.ALLOWED_ORIGINS));
  const c: RequestContext = {
    req,
    url,
    env,
    ctx,
    cors,
    crawlOpts: { allowLocalhost: env.ALLOW_LOCALHOST_TARGETS === 'true' },
  };

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  if (!(await checkRateLimit(env, clientKey(req)))) {
    return json({ error: 'Rate limit exceeded' }, 429, cors, { 'Retry-After': String(RATE_LIMIT_WINDOW_MS / 1000) });
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    switch (url.pathname) {
      case '/':
      case '/health':
        return handleHealth(c);
      case '/api/metadata':
        return handleMetadata(c);
      case '/api/brand':
        return handleBrand(c);
      case '/api/brief':
        return handleBrief(c);
      case '/api/og':
        return handleOg(c);
    }
    return json({ error: 'Not found' }, 404, cors);
  }

  if (req.method === 'POST') return handlePost(c);

  return json({ error: 'Method not allowed' }, 405, cors, { Allow: 'GET, POST, OPTIONS' });
}
