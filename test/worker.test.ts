// Integration tests for the Worker entrypoint, run inside workerd via @cloudflare/vitest-pool-workers.
import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/worker.ts';
import { MAX_BODY_BYTES, RATE_LIMIT_MAX } from '../src/app.ts';
import { resetSmokeGuard } from '../lib/budget-guard.ts';
import { decodePngDimensions } from '../lib/post-process.ts';

// Typed like a real incoming request (with `cf` properties) for worker.fetch().
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;
const BASE = 'https://social-image-service.example.workers.dev';
const TOKEN = 'test-admin-token';
let ipCounter = 0;

const PAGE_HTML = `<html><head>
  <title>Fallback title</title>
  <meta property="og:title" content="How might a modern lighthouse work with LLMs?">
  <meta property="og:description" content="Exploring automated site audits with language models.">
  <meta property="og:site_name" content="AI Focus">
</head><body><p>${'Lighthouse audits are useful for developers. '.repeat(3)}</p></body></html>`;

function mockUpstream(html = PAGE_HTML) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } }));
}

interface CallInit {
  method?: string;
  body?: BodyInit | null;
  headers?: HeadersInit;
  ip?: string;
}

async function call(path: string, init: CallInit = {}, testEnv: Env = env): Promise<Response> {
  const headers = new Headers(init.headers);
  // Unique client IP per request keeps the rate limiter out of unrelated tests.
  headers.set('cf-connecting-ip', init.ip ?? `198.51.100.${++ipCounter % 250}`);
  const request = new IncomingRequest(`${BASE}${path}`, { method: init.method, body: init.body, headers });
  const ctx = createExecutionContext();
  const resp = await worker.fetch(request, testEnv, ctx);
  await waitOnExecutionContext(ctx);
  return resp;
}

beforeEach(() => {
  resetSmokeGuard();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('public GET endpoints', () => {
  it('GET /health reports service status', async () => {
    const resp = await call('/health');
    expect(resp.status).toBe(200);
    const body = await resp.json<{ service: string; status: string; runtime: string }>();
    expect(body).toMatchObject({ service: 'social-image-service', status: 'ok', runtime: 'cloudflare-workers' });
  });

  it('GET / is an alias for /health', async () => {
    expect((await call('/')).status).toBe(200);
  });

  it('unknown paths return 404 and unsupported methods 405', async () => {
    expect((await call('/nope')).status).toBe(404);
    expect((await call('/health', { method: 'DELETE' })).status).toBe(405);
  });

  it('GET /api/metadata rejects non-allowlisted and internal URLs without fetching', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    for (const target of ['https://example.com/', 'http://169.254.169.254/', 'http://localhost:8000/']) {
      const resp = await call(`/api/metadata?url=${encodeURIComponent(target)}`);
      expect(resp.status, target).toBe(400);
    }
    expect((await call('/api/metadata')).status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
  });

  it('GET /api/metadata returns extracted page metadata', async () => {
    mockUpstream();
    const resp = await call(`/api/metadata?url=${encodeURIComponent('https://aifoc.us/post/')}`);
    expect(resp.status).toBe(200);
    const body = await resp.json<{ title: string; siteName: string }>();
    expect(body.title).toBe('How might a modern lighthouse work with LLMs?');
    expect(body.siteName).toBe('AI Focus');
  });

  it('GET /api/brand returns the known aifoc.us profile', async () => {
    mockUpstream();
    const resp = await call(`/api/brand?url=${encodeURIComponent('https://aifoc.us/')}`);
    const body = await resp.json<{ palette: { primary: string }; tone: string }>();
    expect(resp.status).toBe(200);
    expect(body.palette.primary).toBe('#e94560');
    expect(body.tone).toContain('developer');
  });

  it('GET /api/brief returns post title and variants', async () => {
    mockUpstream();
    const resp = await call(`/api/brief?url=${encodeURIComponent('https://aifoc.us/post/')}`);
    const body = await resp.json<{ postTitle: string; variants: unknown[] }>();
    expect(resp.status).toBe(200);
    expect(body.postTitle).toContain('lighthouse');
    expect(body.variants.length).toBeGreaterThan(0);
  });

  it('upstream failures map to 502', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('down', { status: 503 }));
    const resp = await call(`/api/metadata?url=${encodeURIComponent('https://aifoc.us/down')}`);
    expect(resp.status).toBe(502);
  });
});

describe('GET /api/og (resvg-wasm fallback renderer + caching)', () => {
  it('renders a 1200x630 PNG, then serves it from cache without refetching', async () => {
    const spy = mockUpstream();
    const target = `https://aifoc.us/og-${crypto.randomUUID()}/`;
    const first = await call(`/api/og?url=${encodeURIComponent(target)}`);
    expect(first.status).toBe(200);
    expect(first.headers.get('Content-Type')).toBe('image/png');
    expect(first.headers.get('X-OG-Cache')).toBe('miss');
    const png = new Uint8Array(await first.arrayBuffer());
    expect(decodePngDimensions(png)).toEqual({ width: 1200, height: 630 });
    expect(spy).toHaveBeenCalledTimes(1);

    const second = await call(`/api/og?url=${encodeURIComponent(target)}`);
    expect(second.status).toBe(200);
    expect(['edge', 'r2']).toContain(second.headers.get('X-OG-Cache'));
    expect(new Uint8Array(await second.arrayBuffer()).byteLength).toBe(png.byteLength);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('persists renders to the optional R2 bucket', async () => {
    mockUpstream();
    const target = `https://paul.kinlan.me/r2-${crypto.randomUUID()}/`;
    const resp = await call(`/api/og?url=${encodeURIComponent(target)}`);
    expect(resp.status).toBe(200);
    const listed = await env.OG_CACHE.list({ prefix: 'og/v1/' });
    const objects = await Promise.all(listed.objects.map((o: R2Object) => env.OG_CACHE.head(o.key)));
    expect(objects.some((o: R2Object | null) => o?.customMetadata?.sourceUrl === target)).toBe(true);
  });

  it('works without the R2 binding (Cache API only)', async () => {
    mockUpstream();
    const { OG_CACHE: _omit, ...rest } = env;
    const target = `https://aifoc.us/no-r2-${crypto.randomUUID()}/`;
    const resp = await call(`/api/og?url=${encodeURIComponent(target)}`, {}, rest as Env);
    expect(resp.status).toBe(200);
    expect(resp.headers.get('Content-Type')).toBe('image/png');
  });

  it('rejects non-allowlisted targets', async () => {
    expect((await call(`/api/og?url=${encodeURIComponent('https://example.com/')}`)).status).toBe(400);
  });
});

describe('CORS', () => {
  it('OPTIONS preflight echoes allowed origins only', async () => {
    const ok = await call('/api/generate', { method: 'OPTIONS', headers: { Origin: 'http://localhost:8787' } });
    expect(ok.status).toBe(204);
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:8787');
    expect(ok.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');

    const self = await call('/health', { headers: { Origin: BASE } });
    expect(self.headers.get('Access-Control-Allow-Origin')).toBe(BASE);

    const denied = await call('/health', { headers: { Origin: 'https://evil.example' } });
    expect(denied.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});

describe('auth-required POST endpoints', () => {
  const genBody = JSON.stringify({ url: 'https://aifoc.us/post/' });

  it('rejects missing and wrong bearer tokens with 401', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const none = await call('/api/generate', { method: 'POST', body: genBody });
    expect(none.status).toBe(401);
    expect(none.headers.get('WWW-Authenticate')).toBe('Bearer');
    const wrong = await call('/api/generate', { method: 'POST', body: genBody, headers: { Authorization: 'Bearer nope' } });
    expect(wrong.status).toBe(401);
    expect(spy).not.toHaveBeenCalled();
  });

  it('fails closed when ADMIN_TOKEN is unset', async () => {
    const resp = await call('/api/generate', {
      method: 'POST', body: genBody, headers: { Authorization: 'Bearer ' },
    }, { ...env, ADMIN_TOKEN: '' });
    expect(resp.status).toBe(401);
  });

  it('enforces the 10KB body limit (declared and streamed)', async () => {
    const big = JSON.stringify({ url: 'https://aifoc.us/', pad: 'x'.repeat(MAX_BODY_BYTES) });
    const resp = await call('/api/generate', { method: 'POST', body: big, headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(resp.status).toBe(413);

    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 3; i++) c.enqueue(new Uint8Array(5000).fill(0x20));
        c.close();
      },
    });
    const streamed = await call('/api/generate', {
      method: 'POST', body: stream, headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(streamed.status).toBe(413);
  });

  it('rejects invalid JSON and non-object bodies', async () => {
    const auth = { Authorization: `Bearer ${TOKEN}` };
    expect((await call('/api/generate', { method: 'POST', body: '{nope', headers: auth })).status).toBe(400);
    expect((await call('/api/generate', { method: 'POST', body: '[1,2]', headers: auth })).status).toBe(400);
  });

  it('rejects non-allowlisted URLs and unknown models', async () => {
    const auth = { Authorization: `Bearer ${TOKEN}` };
    const bad = await call('/api/generate', { method: 'POST', body: JSON.stringify({ url: 'http://10.0.0.1/' }), headers: auth });
    expect(bad.status).toBe(400);
    const model = await call('/api/generate', {
      method: 'POST', body: JSON.stringify({ url: 'https://aifoc.us/p', model: 'nope' }), headers: auth,
    });
    expect(model.status).toBe(400);
  });

  it('generates mock candidates (never selected) and then trips the budget guard', async () => {
    mockUpstream();
    const auth = { Authorization: `Bearer ${TOKEN}` };
    const resp = await call('/api/generate', { method: 'POST', body: genBody, headers: auth });
    expect(resp.status).toBe(200);
    const body = await resp.json<{ candidates: { isMock: boolean; selected: boolean }[]; budget: { calls: number } }>();
    expect(body.candidates.length).toBeGreaterThan(0);
    expect(body.candidates.every((c) => c.isMock && !c.selected)).toBe(true);
    expect(body.budget.calls).toBe(1);

    const second = await call('/api/generate', { method: 'POST', body: genBody, headers: auth });
    expect(second.status).toBe(429);
    expect((await second.json<{ error: string }>()).error).toBe('Budget exhausted');
  });

  it('POST /api/edit validates input and returns 501', async () => {
    const auth = { Authorization: `Bearer ${TOKEN}` };
    expect((await call('/api/edit', { method: 'POST', body: '{}', headers: auth })).status).toBe(400);
    const resp = await call('/api/edit', {
      method: 'POST', body: JSON.stringify({ instruction: 'make it blue', imageData: 'AAAA' }), headers: auth,
    });
    expect(resp.status).toBe(501);
  });

  it('POST to unknown paths is 404 even before auth', async () => {
    expect((await call('/api/unknown', { method: 'POST', body: '{}' })).status).toBe(404);
  });
});

describe('rate limiting', () => {
  it('returns 429 after the per-IP limit using the in-memory fallback', async () => {
    const { RATE_LIMITER: _omit, ...rest } = env;
    const ip = `203.0.113.${Math.floor(Math.random() * 200)}`;
    const statuses: number[] = [];
    for (let i = 0; i < RATE_LIMIT_MAX + 1; i++) {
      statuses.push((await call('/health', { ip }, rest as Env)).status);
    }
    expect(statuses.slice(0, RATE_LIMIT_MAX).every((s) => s === 200)).toBe(true);
    const last = statuses[RATE_LIMIT_MAX];
    expect(last).toBe(429);
  });

  it('uses the Workers Rate Limiting binding when configured', async () => {
    const limit = vi.fn(async (_opts: RateLimitOptions) => ({ success: false }));
    const limiter: RateLimit = { limit };
    const resp = await call('/health', {}, { ...env, RATE_LIMITER: limiter });
    expect(resp.status).toBe(429);
    expect(resp.headers.get('Retry-After')).toBe('60');
    expect(limit).toHaveBeenCalledOnce();
  });
});
