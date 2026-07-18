// Social Image Service — Protected HTTP server for Deno Deploy.
// Public GET: read-only demo/gallery + manifest inspection.
// POST (auth required): crawl, generate, edit — all behind admin bearer token.

import { crawl, isAllowed } from './lib/crawl.ts';
import { deriveBrandProfile } from './lib/brand-profile.ts';
import { generateCreativeBrief } from './lib/creative-brief.ts';
import { createTransport } from './lib/provider.ts';
import { generateCandidates, MODEL_PRICING } from './lib/candidates.ts';
import { createArtifact } from './lib/manifest.ts';
import { validateArtifact, OUTPUT_SPECS } from './lib/output-pipeline.ts';
import { decodePngDimensions } from './lib/post-process.ts';
import { getSmokeGuard } from './lib/budget-guard.ts';
import { renderImage, getBrand } from './lib/render.ts';

const PORT = parseInt(Deno.env.get('PORT') || '8000');
const ADMIN_TOKEN = Deno.env.get('ADMIN_TOKEN') || '';
const ALLOWED_ORIGINS = ['https://paulkinlan.social-image-service.deno.dev', 'http://localhost:8000'];

// Rate limiting (in-memory, per-IP)
const rateLimit = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 30;

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = rateLimit.get(ip);
  if (!entry || now > entry.resetAt) {
    rateLimit.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  entry.count++;
  return entry.count <= RATE_LIMIT_MAX;
}

function checkAuth(req: Request): boolean {
  if (!ADMIN_TOKEN) return false;
  const auth = req.headers.get('Authorization');
  return auth === `Bearer ${ADMIN_TOKEN}`;
}

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') || '';
  const allowed = ALLOWED_ORIGINS.includes(origin) ? origin : '';
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Vary': 'Origin',
  };
}

Deno.serve({ port: PORT }, async (req: Request) => {
  const url = new URL(req.url);
  const cors = corsHeaders(req);
  const ip = req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || 'unknown';

  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });

  // Rate limit
  if (!checkRateLimit(ip)) {
    return Response.json({ error: 'Rate limit exceeded' }, { status: 429, headers: cors });
  }

  // ─── Public GET endpoints ───

  if (url.pathname === '/' || url.pathname === '/health') {
    return Response.json({
      service: 'social-image-service',
      status: 'ok',
      version: '0.2.0',
      endpoints: {
        'GET /api/metadata?url=': 'Public: extract page metadata',
        'GET /api/brand?url=': 'Public: derive site brand profile',
        'GET /api/brief?url=': 'Public: generate creative brief',
        'POST /api/generate': 'Auth required: generate image candidates',
        'POST /api/edit': 'Auth required: natural-language edit',
      },
    }, { headers: cors });
  }

  if (url.pathname === '/api/metadata') {
    const targetUrl = url.searchParams.get('url');
    if (!targetUrl || !isAllowed(targetUrl)) {
      return Response.json({ error: 'Invalid or non-allowlisted URL' }, { status: 400, headers: cors });
    }
    try {
      const meta = await crawl(targetUrl);
      return Response.json(meta, { headers: cors });
    } catch (e) {
      return Response.json({ error: e instanceof Error ? e.message : 'Unknown error' }, { status: 500, headers: cors });
    }
  }

  if (url.pathname === '/api/brand') {
    const targetUrl = url.searchParams.get('url');
    if (!targetUrl || !isAllowed(targetUrl)) {
      return Response.json({ error: 'Invalid or non-allowlisted URL' }, { status: 400, headers: cors });
    }
    try {
      const brand = await deriveBrandProfile(targetUrl);
      return Response.json({ siteName: brand.siteName, palette: brand.palette, typography: brand.typography, tone: brand.tone, visualMotifs: brand.visualMotifs, version: brand.version }, { headers: cors });
    } catch (e) {
      return Response.json({ error: e instanceof Error ? e.message : 'Unknown error' }, { status: 500, headers: cors });
    }
  }

  if (url.pathname === '/api/brief') {
    const targetUrl = url.searchParams.get('url');
    if (!targetUrl || !isAllowed(targetUrl)) {
      return Response.json({ error: 'Invalid or non-allowlisted URL' }, { status: 400, headers: cors });
    }
    try {
      const brand = await deriveBrandProfile(targetUrl);
      const brief = await generateCreativeBrief(targetUrl, brand);
      return Response.json({
        postTitle: brief.postTitle,
        postDescription: brief.postDescription.slice(0, 200),
        postDate: brief.postDate,
        variants: brief.variants.map(v => ({ name: v.name, rationale: v.rationale })),
      }, { headers: cors });
    } catch (e) {
      return Response.json({ error: e instanceof Error ? e.message : 'Unknown error' }, { status: 500, headers: cors });
    }
  }

  // ─── Fallback OG image (deterministic SVG) ───
  if (url.pathname === '/api/og') {
    const targetUrl = url.searchParams.get('url');
    if (!targetUrl || !isAllowed(targetUrl)) {
      return Response.json({ error: 'Invalid URL' }, { status: 400, headers: cors });
    }
    try {
      const meta = await crawl(targetUrl);
      const brand = getBrand(new URL(targetUrl).hostname);
      const png = await renderImage(meta.title, meta.description, meta.siteName, { brand });
      return new Response(new Uint8Array(png), {
        headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, immutable, max-age=86400', ...cors },
      });
    } catch (e) {
      return Response.json({ error: e instanceof Error ? e.message : 'Unknown error' }, { status: 500, headers: cors });
    }
  }

  // ─── Auth-required POST endpoints ───

  if (req.method === 'POST') {
    if (!checkAuth(req)) {
      return Response.json({ error: 'Unauthorized' }, { status: 401, headers: cors });
    }

    // Body size limit
    const contentLength = parseInt(req.headers.get('content-length') || '0');
    if (contentLength > 10_000) {
      return Response.json({ error: 'Body too large (max 10KB)' }, { status: 413, headers: cors });
    }

    let body: { url?: string; instruction?: string; imageData?: string; mimeType?: string; model?: string };
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: 'Invalid JSON' }, { status: 400, headers: cors });
    }

    if (url.pathname === '/api/generate') {
      const targetUrl = body.url;
      if (!targetUrl || !isAllowed(targetUrl)) {
        return Response.json({ error: 'Invalid or non-allowlisted URL' }, { status: 400, headers: cors });
      }

      const model = body.model || 'gemini-3.1-flash-image';
      const cost = MODEL_PRICING[model];
      if (!cost) {
        return Response.json({ error: `Unknown model pricing: ${model}` }, { status: 400, headers: cors });
      }

      const guard = getSmokeGuard();
      if (!guard.tryConsume(cost)) {
        return Response.json({ error: 'Budget exhausted', calls: guard.callsMade, spent: guard.spentUsd }, { status: 429, headers: cors });
      }

      try {
        const brand = await deriveBrandProfile(new URL(targetUrl).origin + '/');
        const brief = await generateCreativeBrief(targetUrl, brand);
        const transport = createTransport();
        const candidates = await generateCandidates(transport, brief, undefined, undefined, model);

        const results = candidates.map(c => ({
          variant: c.variant,
          isMock: c.result.isMock,
          score: c.score,
          selected: c.selected,
          provider: c.result.provider,
          model: c.result.model,
          mimeType: c.result.mimeType,
          estimatedCost: c.result.estimatedCost,
          rationale: c.rationale,
        }));

        return Response.json({
          postTitle: brief.postTitle,
          model,
          budget: { calls: guard.callsMade, max: guard.limits.maxCalls, spent: guard.spentUsd.toFixed(4), maxUsd: guard.limits.maxCostUsd },
          candidates: results,
        }, { headers: cors });
      } catch (e) {
        return Response.json({ error: e instanceof Error ? e.message : 'Unknown error' }, { status: 500, headers: cors });
      }
    }

    if (url.pathname === '/api/edit') {
      if (!body.instruction || !body.imageData) {
        return Response.json({ error: 'Missing instruction or imageData' }, { status: 400, headers: cors });
      }
      const guard = getSmokeGuard();
      if (!guard.tryConsume(0.067)) {
        return Response.json({ error: 'Budget exhausted' }, { status: 429, headers: cors });
      }
      return Response.json({ error: 'Edit endpoint not yet implemented with real Gemini' }, { status: 501, headers: cors });
    }
  }

  return Response.json({ error: 'Not found' }, { status: 404, headers: cors });
});
