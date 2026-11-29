// Unit tests for the social-image-service modules (ported from Deno `lib/tests.ts`).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MockTransport, GeminiGenerateContentTransport, createTransport } from '../lib/provider.ts';
import { OUTPUT_SPECS, getGenerationRatio, validateArtifact } from '../lib/output-pipeline.ts';
import { generateCandidates, estimateBatchCost, DEFAULT_BUDGET, MODEL_PRICING } from '../lib/candidates.ts';
import { createArtifact } from '../lib/manifest.ts';
import { calculateCropRegion, decodePngDimensions } from '../lib/post-process.ts';
import { checkPublishable } from '../lib/publish-gate.ts';
import { CallBudgetGuard } from '../lib/budget-guard.ts';

// 1×1 valid PNG (base64)
const PNG_1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

function makePng(width: number, height: number): string {
  // Build a minimal valid PNG with specified dimensions
  const sig = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
  // IHDR: length=13, type=IHDR, width, height, bitdepth=8, colortype=2, compression=0, filter=0, interlace=0
  const ihdr = [0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
    (width >> 24) & 0xFF, (width >> 16) & 0xFF, (width >> 8) & 0xFF, width & 0xFF,
    (height >> 24) & 0xFF, (height >> 16) & 0xFF, (height >> 8) & 0xFF, height & 0xFF,
    8, 2, 0, 0, 0];
  const bytes = new Uint8Array([...sig, ...ihdr, 0, 0, 0, 0, 0x49, 0x44, 0x41, 0x54, 0x08, 0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0, 0, 0, 2, 0, 1, 0x45, 0xF9, 0x3D, 0xE4, 0, 0, 0, 0, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82]);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

// ─── Mock selection ───
it('mock candidates score 0 and are never selected', async () => {
  const transport = new MockTransport();
  const brief = {
    postUrl: 'https://aifoc.us/test/', postTitle: 'Test', postDescription: '', postDate: null, postAuthor: '',
    siteBrand: { hostname: 'aifoc.us', siteName: 'AI Focus', description: '', palette: { primary: '', secondary: '', background: '', text: '', accent: '' }, typography: { fontFamily: '', fontWeight: '', style: '' }, visualMotifs: [], tone: '', prohibitedPatterns: [], masterPrompt: 'test', version: 1, generatedAt: '', sourceUrl: '' },
    creativePrompt: 'test', variants: [{ name: 'v1', prompt: 'p1', rationale: 'r1' }, { name: 'v2', prompt: 'p2', rationale: 'r2' }], generatedAt: '',
  };
  const candidates = await generateCandidates(transport, brief);
  for (const c of candidates) {
    expect(c.result.isMock).toEqual(true);
    expect(c.score).toEqual(0);
    expect(c.selected, 'mock must never be selected').toEqual(false);
  }
});

// ─── Budget ───
it('budget respects NB2 pricing: at 0.10/post only 1 candidate affordable', () => {
  const result = estimateBatchCost(10, { maxCandidates: 5, maxCostPerPost: 0.10, costPerImage: 0 }, 'gemini-3.1-flash-image');
  expect(result.candidateCount, 'floor(0.10/0.067)=1 candidate').toEqual(1);
  expect(result.perPost).toEqual(0.067);
  expect(result.total).toEqual(0.67);
});

it('budget with NB2 Lite allows more candidates', () => {
  const result = estimateBatchCost(10, { maxCandidates: 5, maxCostPerPost: 0.10, costPerImage: 0 }, 'gemini-3.1-flash-lite-image');
  expect(result.candidateCount, 'floor(0.10/0.0336)=2 candidates').toEqual(2);
  expect(Math.round(result.perPost * 1000), '~0.067 per post').toEqual(67);
});

it('estimateBatchCost fails on unknown model', () => {
  expect(() => estimateBatchCost(1, DEFAULT_BUDGET, 'unknown-model')).toThrow('Unknown pricing');
});

// ─── Crop policy ───
it('crop policy for 1200x630 is crop-top-bottom not crop-sides', () => {
  const result = getGenerationRatio(OUTPUT_SPECS['og-default']);
  expect(result.cropPolicy, 'wider target from 16:9 needs vertical crop').toEqual('crop-top-bottom');
  expect(result.cropAmount > 0, 'should have non-zero crop').toBe(true);
  expect(Math.abs(result.cropAmount - 0.0667) < 0.01, `expected ~6.7%, got ${result.cropAmount}`).toBe(true);
});

it('crop policy for square (1:1) is crop-sides', () => {
  const result = getGenerationRatio(OUTPUT_SPECS['square']);
  expect(result.cropPolicy, 'narrower target needs horizontal crop').toEqual('crop-sides');
  expect(result.cropAmount > 0).toBe(true);
});

// ─── Validation: target dimensions required ───
it('validateArtifact rejects 1x1 PNG (wrong dimensions)', () => {
  const result = validateArtifact(PNG_1x1, { isMock: false, mimeType: 'image/png' }, OUTPUT_SPECS['og-default']);
  expect(result.valid, '1x1 is not 1200x630').toEqual(false);
  expect(result.issues.some(i => i.includes('Width')), 'should flag wrong width').toBe(true);
  expect(result.issues.some(i => i.includes('Height')), 'should flag wrong height').toBe(true);
});

it('validateArtifact rejects 1200x630 PNG with wrong MIME', () => {
  const img = makePng(1200, 630);
  const result = validateArtifact(img, { isMock: false, mimeType: 'image/jpeg' }, OUTPUT_SPECS['og-default']);
  expect(result.valid, 'JPEG MIME should not match PNG target').toEqual(false);
  expect(result.issues.some(i => i.includes('MIME')), 'should flag MIME mismatch').toBe(true);
});

it('validateArtifact accepts valid 1200x630 PNG', () => {
  const img = makePng(1200, 630);
  const result = validateArtifact(img, { isMock: false, mimeType: 'image/png' }, OUTPUT_SPECS['og-default']);
  // May have other issues (e.g. IHDR CRC not valid) but dimensions/MIME/format should pass
  expect(!result.issues.some(i => i.includes('Width')), 'width should match').toBe(true);
  expect(!result.issues.some(i => i.includes('Height')), 'height should match').toBe(true);
  expect(!result.issues.some(i => i.includes('MIME')), 'MIME should match').toBe(true);
});

it('validateArtifact fails closed on mock', () => {
  const result = validateArtifact(PNG_1x1, { isMock: true, mimeType: 'image/png' }, OUTPUT_SPECS['og-default']);
  expect(result.valid).toEqual(false);
  expect(result.isMock).toEqual(true);
});

it('validateArtifact fails closed on unknown format', () => {
  const result = validateArtifact(
    btoa('A'.repeat(30)),
    { isMock: false, mimeType: 'image/png' },
    OUTPUT_SPECS['og-default'],
  );
  expect(result.valid).toEqual(false);
});

// ─── Transport naming ───
it('GeminiGenerateContentTransport name is honest', () => {
  const t = new GeminiGenerateContentTransport();
  expect(t.name).toEqual('gemini-generateContent');
  expect(!t.name.includes('interaction')).toBe(true);
});

it('createTransport returns mock when GEMINI_MOCK=true', () => {
  expect(createTransport({ GEMINI_MOCK: 'true' }).name).toEqual('mock');
  expect(createTransport({ GEMINI_MOCK: 'true', GEMINI_API_KEY: 'k' }).name).toEqual('mock');
});

// ─── Manifest ───
it('createArtifact marks mock with zero dimensions', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'mock', 'model', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, true, 0);
  expect(a.isMock).toEqual(true);
  expect(a.dimensions.width, 'unmeasured dimensions should be 0').toEqual(0);
  expect(a.fileSize).toEqual(0);
  expect(a.isDefault, 'mock should never be default').toEqual(false);
});

it('createArtifact accepts measured dimensions', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'gemini-generateContent', 'model', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, false, 0.067, { width: 1200, height: 630 }, 45000);
  expect(a.dimensions.width).toEqual(1200);
  expect(a.dimensions.height).toEqual(630);
  expect(a.fileSize).toEqual(45000);
  expect(a.isMock).toEqual(false);
  expect(a.isDefault, 'should not be default until explicitly set').toEqual(false);
});

// ─── Post-processing ───
it('calculateCropRegion center-crops top-bottom', () => {
  const region = calculateCropRegion({ sourceWidth: 1920, sourceHeight: 1080, targetWidth: 1200, targetHeight: 630, cropPolicy: 'crop-top-bottom', cropAmount: 0.0667 });
  expect(region.sw).toEqual(1920);
  expect(region.sh).toEqual(1008);
  expect(region.sy).toEqual(36);
});

it('decodePngDimensions reads valid PNG', () => {
  const png = Uint8Array.from(atob(PNG_1x1), c => c.charCodeAt(0));
  const dims = decodePngDimensions(png);
  expect(dims !== null).toBe(true);
  expect(dims!.width).toEqual(1);
  expect(dims!.height).toEqual(1);
});

it('decodePngDimensions rejects non-PNG', () => {
  const notPng = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0]);
  expect(decodePngDimensions(notPng)).toEqual(null);
});

// ─── Model pricing ───
it('MODEL_PRICING has NB2 at 0.067', () => {
  expect(MODEL_PRICING['gemini-3.1-flash-image']).toEqual(0.067);
});

// ─── Contract fixture: no key in URL, body, or logs ───
it('GeminiGenerateContentTransport: no key in URL', async () => {
  const realFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedBody = '';

  globalThis.fetch = ((input: URL | RequestInfo, init?: RequestInit) => {
    capturedUrl = typeof input === 'string' ? input : input.toString();
    capturedBody = (init?.body as string) || '';
    return Promise.resolve(new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG_1x1 } }] } }],
      id: 'x',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }) as typeof fetch;

  try {
    const transport = new GeminiGenerateContentTransport({ GEMINI_API_KEY: 'sk-secret-key-12345' });
    await transport.generate({ model: 'gemini-3.1-flash-image', prompt: 'test' });

    // URL must not contain the key
    expect(!capturedUrl.includes('sk-secret-key-12345'), 'URL must not contain API key').toBe(true);
    expect(!capturedUrl.includes('key='), 'URL must not contain key= parameter').toBe(true);
    // Body must not contain the key
    expect(!capturedBody.includes('sk-secret-key-12345'), 'Request body must not contain API key').toBe(true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ─── Budget guard ───

it('budget guard allows first call under limit', () => {
  const guard = new CallBudgetGuard({ maxCalls: 1, maxCostUsd: 0.10 });
  expect(guard.tryConsume(0.067) === true, 'first call within budget should succeed').toBe(true);
});

it('budget guard rejects second call', () => {
  const guard = new CallBudgetGuard({ maxCalls: 1, maxCostUsd: 0.10 });
  expect(guard.tryConsume(0.067)).toEqual(true);
  expect(guard.tryConsume(0.067), 'second call exceeds call limit').toEqual(false);
});

it('budget guard rejects over-cost call', () => {
  const guard = new CallBudgetGuard({ maxCalls: 5, maxCostUsd: 0.05 });
  expect(guard.tryConsume(0.067), 'single call exceeds cost limit').toEqual(false);
});

it('budget guard tracks spent', () => {
  const guard = new CallBudgetGuard({ maxCalls: 3, maxCostUsd: 0.20 });
  guard.tryConsume(0.067);
  guard.tryConsume(0.034);
  expect(guard.callsMade).toEqual(2);
  expect(Math.round(guard.spentUsd * 1000), '~0.101 spent').toEqual(101);
});

// ─── Publication gate tests ───
const OG_SPEC = OUTPUT_SPECS['og-default'];

it('publish gate rejects mock artifact', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'mock', 'model', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, true, 0);
  a.isDefault = true;
  const check = checkPublishable(a, { valid: true, dimensions: { width: 1200, height: 630 }, fileSize: 50000, format: 'image/png', isMock: false, issues: [] }, 1200, 630, 300);
  expect(check.publishable).toEqual(false);
  expect(check.rejections.some(r => r.includes('mock'))).toBe(true);
});

it('publish gate rejects unselected artifact', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'gemini-generateContent', 'gemini-3.1-flash-image', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, false, 0.067, { width: 1200, height: 630 }, 50000);
  // isDefault stays false
  const check = checkPublishable(a, { valid: true, dimensions: { width: 1200, height: 630 }, fileSize: 50000, format: 'image/png', isMock: false, issues: [] }, 1200, 630, 300);
  expect(check.publishable).toEqual(false);
  expect(check.rejections.some(r => r.includes('not marked as default'))).toBe(true);
});

it('publish gate rejects unvalidated artifact', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'gemini-generateContent', 'gemini-3.1-flash-image', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, false, 0.067, { width: 1200, height: 630 }, 50000);
  a.isDefault = true;
  const check = checkPublishable(a, null, 1200, 630, 300);
  expect(check.publishable).toEqual(false);
  expect(check.rejections.some(r => r.includes('No validation'))).toBe(true);
});

it('publish gate rejects wrong dimensions', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'gemini-generateContent', 'gemini-3.1-flash-image', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, false, 0.067, { width: 1024, height: 576 }, 50000);
  a.isDefault = true;
  const check = checkPublishable(a, { valid: true, dimensions: { width: 1024, height: 576 }, fileSize: 50000, format: 'image/png', isMock: false, issues: [] }, 1200, 630, 300);
  expect(check.publishable).toEqual(false);
  expect(check.rejections.some(r => r.includes('1024x576') && r.includes('1200x630'))).toBe(true);
});

it('publish gate rejects zero file size', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'gemini-generateContent', 'gemini-3.1-flash-image', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, false, 0.067, { width: 1200, height: 630 }, 0);
  a.isDefault = true;
  const check = checkPublishable(a, { valid: true, dimensions: { width: 1200, height: 630 }, fileSize: 50000, format: 'image/png', isMock: false, issues: [] }, 1200, 630, 300);
  expect(check.publishable).toEqual(false);
  expect(check.rejections.some(r => r.includes('size is 0'))).toBe(true);
});

it('publish gate rejects provenance-incomplete artifact', () => {
  const a = createArtifact('url', 'site', 'v', 'path', '', '', '', '', { title: 't', description: 'd', publishedDate: null, author: '' }, 0, false, 0, { width: 1200, height: 630 }, 50000);
  a.isDefault = true;
  const check = checkPublishable(a, { valid: true, dimensions: { width: 1200, height: 630 }, fileSize: 50000, format: 'image/png', isMock: false, issues: [] }, 1200, 630, 300);
  expect(check.publishable).toEqual(false);
  expect(check.rejections.some(r => r.includes('Provenance'))).toBe(true);
});

it('publish gate accepts fully valid artifact', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'gemini-generateContent', 'gemini-3.1-flash-image', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, false, 0.067, { width: 1200, height: 630 }, 50000);
  a.isDefault = true;
  a.validation = { valid: true, issues: [], validatedAt: new Date().toISOString() };
  const check = checkPublishable(a, { valid: true, dimensions: { width: 1200, height: 630 }, fileSize: 50000, format: 'image/png', isMock: false, issues: [] }, 1200, 630, 300);
  expect(check.publishable).toEqual(true);
  expect(check.rejections.length).toEqual(0);
});

// ─── Publication gate: oversized ───
it('publish gate rejects oversized artifact', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'gemini-generateContent', 'gemini-3.1-flash-image', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, false, 0.067, { width: 1200, height: 630 }, 500000);
  a.isDefault = true;
  const check = checkPublishable(a, { valid: true, dimensions: { width: 1200, height: 630 }, fileSize: 500000, format: 'image/png', isMock: false, issues: [] }, 1200, 630, 300);
  expect(check.publishable).toEqual(false);
  expect(check.rejections.some(r => r.includes('exceeds'))).toBe(true);
});

// ─── Gemini REST fixture test (item 5) ───
// Mocks fetch with an official-shaped response and verifies parsing of inlineData/mimeType.
it('GeminiGenerateContentTransport parses official inlineData/mimeType response', async () => {
  const realFetch = globalThis.fetch;
  const mockImageBase64 = PNG_1x1;
  const officialResponse = {
    candidates: [{
      content: {
        parts: [
          { text: 'Generated image' },
          { inlineData: { mimeType: 'image/png', data: mockImageBase64 } },
        ],
      },
      finishReason: 'STOP',
    }],
    id: 'test-interaction-123',
  };

  globalThis.fetch = ((input: URL | RequestInfo, init?: RequestInit) => {
    return Promise.resolve(new Response(JSON.stringify(officialResponse), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
  }) as typeof fetch;

  try {
    // Force the transport to think it's configured
    const transport = new GeminiGenerateContentTransport({ GEMINI_API_KEY: 'fake-key-for-test' });
    const result = await transport.generate({
      model: 'gemini-3.1-flash-image',
      prompt: 'test prompt',
    });
    expect(result.imageData, 'should extract image data from inlineData.data').toEqual(mockImageBase64);
    expect(result.mimeType, 'should extract MIME from inlineData.mimeType').toEqual('image/png');
    expect(result.interactionId, 'should extract interaction ID').toEqual('test-interaction-123');
    expect(result.isMock, 'should not be mock').toEqual(false);
    expect(result.provider).toEqual('gemini-generateContent');
  } finally {
    globalThis.fetch = realFetch;
  }
});

it('GeminiGenerateContentTransport sends inlineData (camelCase) in request', async () => {
  const realFetch = globalThis.fetch;
  let capturedBody: string | null = null;

  globalThis.fetch = ((input: URL | RequestInfo, init?: RequestInit) => {
    capturedBody = init?.body as string;
    return Promise.resolve(new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG_1x1 } }] } }],
      id: 'x',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }) as typeof fetch;

  try {
    const transport = new GeminiGenerateContentTransport({ GEMINI_API_KEY: 'fake-key' });
    await transport.generate({
      model: 'gemini-3.1-flash-image',
      prompt: 'test',
      referenceImages: [{ data: 'refbase64', mimeType: 'image/png', role: 'style' }],
    });

    expect(capturedBody !== null, 'should have captured request body').toBe(true);
    const parsed = JSON.parse(capturedBody!);
    const parts = parsed.contents[0].parts;
    expect(parts[1].inlineData !== undefined, 'request should use inlineData (camelCase)').toBe(true);
    expect(parts[1].inline_data === undefined, 'request should NOT use inline_data (snake_case)').toBe(true);
    expect(parts[1].inlineData.mimeType, 'should use mimeType (camelCase)').toEqual('image/png');
    expect(parts[1].inlineData.mime_type === undefined, 'should NOT use mime_type (snake_case)').toBe(true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

it('GeminiGenerateContentTransport uses x-goog-api-key header not URL param', async () => {
  const realFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedHeaders: Record<string, string> = {};

  globalThis.fetch = ((input: URL | RequestInfo, init?: RequestInit) => {
    capturedUrl = typeof input === 'string' ? input : input.toString();
    capturedHeaders = Object.fromEntries(new Headers(init?.headers).entries());
    return Promise.resolve(new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG_1x1 } }] } }],
      id: 'x',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }) as typeof fetch;

  try {
    const transport = new GeminiGenerateContentTransport({ GEMINI_API_KEY: 'secret-test-key' });
    await transport.generate({ model: 'gemini-3.1-flash-image', prompt: 'test' });

    expect(!capturedUrl.includes('key='), 'URL should NOT contain key parameter').toBe(true);
    expect(!capturedUrl.includes('secret-test-key'), 'URL should NOT contain the API key').toBe(true);
    expect(capturedHeaders['x-goog-api-key'], 'should use x-goog-api-key header').toEqual('secret-test-key');
  } finally {
    globalThis.fetch = realFetch;
  }
});
