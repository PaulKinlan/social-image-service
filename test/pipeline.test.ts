// End-to-end pipeline tests (ported from Deno `test-pipeline.ts` / `test-health.ts`)
// with fixture HTML instead of live network calls.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveBrandProfile } from '../lib/brand-profile.ts';
import { generateCreativeBrief } from '../lib/creative-brief.ts';
import { createTransport, GeminiGenerateContentTransport } from '../lib/provider.ts';
import { generateCandidates } from '../lib/candidates.ts';
import { createArtifact } from '../lib/manifest.ts';
import { checkSite, summarizeResults } from '../lib/health.ts';

const POST_URL = 'https://aifoc.us/how-might-a-modern-lighthouse-work-with-llms/';
const PNG_1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

const HOME_HTML = `<html lang="en"><head><title>AI Focus</title>
  <meta property="og:site_name" content="AI Focus">
  <meta name="description" content="Thoughtful writing about AI and the web platform for developers.">
</head></html>`;

const POST_HTML = `<html lang="en"><head>
  <title>How might a modern lighthouse work with LLMs? | AI Focus</title>
  <meta property="og:title" content="How might a modern lighthouse work with LLMs?">
  <meta property="og:description" content="Exploring how LLM-powered audits could extend Lighthouse with semantic checks.">
  <meta property="og:site_name" content="AI Focus">
  <meta name="author" content="Paul Kinlan">
  <meta property="article:published_time" content="2026-07-01T00:00:00Z">
</head><body><p>Lighthouse is a great tool for measuring web page quality and performance.</p></body></html>`;

function mockSite() {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('generativelanguage.googleapis.com')) {
      return Response.json({ id: 'gen-1', candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG_1x1 } }] } }] });
    }
    return new Response(url === 'https://aifoc.us/' ? HOME_HTML : POST_HTML, { headers: { 'Content-Type': 'text/html' } });
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('brand profile → creative brief → candidates → manifest', () => {
  it('derives the aifoc.us brand profile', async () => {
    mockSite();
    const brand = await deriveBrandProfile('https://aifoc.us/');
    expect(brand.siteName).toBe('AI Focus');
    expect(brand.palette.primary).toBe('#e94560');
    expect(brand.typography.fontFamily).toBe('Joan');
    expect(brand.masterPrompt).toContain('AI Focus');
    expect(brand.prohibitedPatterns.length).toBeGreaterThan(0);
  });

  it('builds a creative brief with variants from the post', async () => {
    mockSite();
    const brand = await deriveBrandProfile('https://aifoc.us/');
    const brief = await generateCreativeBrief(POST_URL, brand);
    expect(brief.postTitle).toBe('How might a modern lighthouse work with LLMs?');
    expect(brief.postAuthor).toBe('Paul Kinlan');
    expect(brief.variants.length).toBeGreaterThan(0);
    expect(brief.creativePrompt.length).toBeGreaterThan(0);
  });

  it('stops before promotion when only mock candidates exist', async () => {
    mockSite();
    const brand = await deriveBrandProfile('https://aifoc.us/');
    const brief = await generateCreativeBrief(POST_URL, brand);
    const transport = createTransport({ GEMINI_MOCK: 'true' });
    expect(transport.name).toBe('mock');
    const candidates = await generateCandidates(transport, brief);
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.find((c) => c.selected)).toBeUndefined();
  });

  it('runs the real-transport path against a mocked Gemini API and records provenance', async () => {
    mockSite();
    const brand = await deriveBrandProfile('https://aifoc.us/');
    const brief = await generateCreativeBrief(POST_URL, brand);
    const transport = new GeminiGenerateContentTransport({ GEMINI_API_KEY: 'test-key' });
    const candidates = await generateCandidates(transport, brief);
    expect(candidates.every((c) => c.result.isMock === false)).toBe(true);
    const chosen = candidates[0];
    const artifact = createArtifact(
      POST_URL, 'aifoc.us', chosen.variant, 'images/aifoc.us/test.png',
      chosen.result.provider, chosen.result.model, chosen.prompt, chosen.rationale,
      { title: brief.postTitle, description: brief.postDescription.slice(0, 160), publishedDate: brief.postDate, author: brief.postAuthor },
      brand.version, chosen.result.isMock, chosen.result.estimatedCost,
    );
    expect(artifact.generation.provider).toBe('gemini-generateContent');
    expect(artifact.isMock).toBe(false);
    expect(artifact.isDefault).toBe(false);
  });
});

describe('site health checks', () => {
  it('checks sitemap pages and summarises issues', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith('sitemap.xml')) {
        return new Response('<urlset><url><loc>https://aifoc.us/a/</loc></url><url><loc>https://aifoc.us/b/</loc></url></urlset>');
      }
      if (url.endsWith('/a/')) return new Response(POST_HTML);
      return new Response('<html><title>x</title></html>', { status: 404 });
    });
    const results = await checkSite({ hostname: 'aifoc.us', sitemapUrl: 'https://aifoc.us/sitemap.xml', baseUrl: 'https://aifoc.us/' });
    expect(results).toHaveLength(2);
    expect(results[1].issues).toContain('HTTP 404');
    const summary = summarizeResults(results);
    expect(summary.total).toBe(2);
    expect(summary.withIssues).toBeGreaterThan(0);
  });
});
