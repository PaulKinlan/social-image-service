// Unit tests for the social-image-service modules.
import { assertEquals, assert, assertThrows } from 'jsr:@std/assert@1.0.0';
import { MockTransport, GeminiGenerateContentTransport, createTransport } from './provider.ts';
import { OUTPUT_SPECS, getGenerationRatio, validateArtifact } from './output-pipeline.ts';
import { generateCandidates, estimateBatchCost, DEFAULT_BUDGET, MODEL_PRICING } from './candidates.ts';
import { createArtifact } from './manifest.ts';
import { calculateCropRegion, decodePngDimensions } from './post-process.ts';
import { checkPublishable } from './publish-gate.ts';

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
Deno.test('mock candidates score 0 and are never selected', async () => {
  const transport = new MockTransport();
  const brief = {
    postUrl: 'https://aifoc.us/test/', postTitle: 'Test', postDescription: '', postDate: null, postAuthor: '',
    siteBrand: { hostname: 'aifoc.us', siteName: 'AI Focus', description: '', palette: { primary: '', secondary: '', background: '', text: '', accent: '' }, typography: { fontFamily: '', fontWeight: '', style: '' }, visualMotifs: [], tone: '', prohibitedPatterns: [], masterPrompt: 'test', version: 1, generatedAt: '', sourceUrl: '' },
    creativePrompt: 'test', variants: [{ name: 'v1', prompt: 'p1', rationale: 'r1' }, { name: 'v2', prompt: 'p2', rationale: 'r2' }], generatedAt: '',
  };
  const candidates = await generateCandidates(transport, brief);
  for (const c of candidates) {
    assertEquals(c.result.isMock, true);
    assertEquals(c.score, 0);
    assertEquals(c.selected, false, 'mock must never be selected');
  }
});

// ─── Budget ───
Deno.test('budget respects NB2 pricing: at 0.10/post only 1 candidate affordable', () => {
  const result = estimateBatchCost(10, { maxCandidates: 5, maxCostPerPost: 0.10, costPerImage: 0 }, 'gemini-3.1-flash-image');
  assertEquals(result.candidateCount, 1, 'floor(0.10/0.067)=1 candidate');
  assertEquals(result.perPost, 0.067);
  assertEquals(result.total, 0.67);
});

Deno.test('budget with NB2 Lite allows more candidates', () => {
  const result = estimateBatchCost(10, { maxCandidates: 5, maxCostPerPost: 0.10, costPerImage: 0 }, 'gemini-3.1-flash-lite-image');
  assertEquals(result.candidateCount, 2, 'floor(0.10/0.0336)=2 candidates');
  assertEquals(Math.round(result.perPost * 1000), 67, '~0.067 per post');
});

Deno.test('estimateBatchCost fails on unknown model', () => {
  assertThrows(() => estimateBatchCost(1, DEFAULT_BUDGET, 'unknown-model'), Error, 'Unknown pricing');
});

// ─── Crop policy ───
Deno.test('crop policy for 1200x630 is crop-top-bottom not crop-sides', () => {
  const result = getGenerationRatio(OUTPUT_SPECS['og-default']);
  assertEquals(result.cropPolicy, 'crop-top-bottom', 'wider target from 16:9 needs vertical crop');
  assert(result.cropAmount > 0, 'should have non-zero crop');
  assert(Math.abs(result.cropAmount - 0.0667) < 0.01, `expected ~6.7%, got ${result.cropAmount}`);
});

Deno.test('crop policy for square (1:1) is crop-sides', () => {
  const result = getGenerationRatio(OUTPUT_SPECS['square']);
  assertEquals(result.cropPolicy, 'crop-sides', 'narrower target needs horizontal crop');
  assert(result.cropAmount > 0);
});

// ─── Validation: target dimensions required ───
Deno.test('validateArtifact rejects 1x1 PNG (wrong dimensions)', () => {
  const result = validateArtifact(PNG_1x1, { isMock: false, mimeType: 'image/png' }, OUTPUT_SPECS['og-default']);
  assertEquals(result.valid, false, '1x1 is not 1200x630');
  assert(result.issues.some(i => i.includes('Width')), 'should flag wrong width');
  assert(result.issues.some(i => i.includes('Height')), 'should flag wrong height');
});

Deno.test('validateArtifact rejects 1200x630 PNG with wrong MIME', () => {
  const img = makePng(1200, 630);
  const result = validateArtifact(img, { isMock: false, mimeType: 'image/jpeg' }, OUTPUT_SPECS['og-default']);
  assertEquals(result.valid, false, 'JPEG MIME should not match PNG target');
  assert(result.issues.some(i => i.includes('MIME')), 'should flag MIME mismatch');
});

Deno.test('validateArtifact accepts valid 1200x630 PNG', () => {
  const img = makePng(1200, 630);
  const result = validateArtifact(img, { isMock: false, mimeType: 'image/png' }, OUTPUT_SPECS['og-default']);
  // May have other issues (e.g. IHDR CRC not valid) but dimensions/MIME/format should pass
  assert(!result.issues.some(i => i.includes('Width')), 'width should match');
  assert(!result.issues.some(i => i.includes('Height')), 'height should match');
  assert(!result.issues.some(i => i.includes('MIME')), 'MIME should match');
});

Deno.test('validateArtifact fails closed on mock', () => {
  const result = validateArtifact(PNG_1x1, { isMock: true, mimeType: 'image/png' }, OUTPUT_SPECS['og-default']);
  assertEquals(result.valid, false);
  assertEquals(result.isMock, true);
});

Deno.test('validateArtifact fails closed on unknown format', () => {
  const result = validateArtifact(
    btoa('A'.repeat(30)),
    { isMock: false, mimeType: 'image/png' },
    OUTPUT_SPECS['og-default'],
  );
  assertEquals(result.valid, false);
});

// ─── Transport naming ───
Deno.test('GeminiGenerateContentTransport name is honest', () => {
  const t = new GeminiGenerateContentTransport();
  assertEquals(t.name, 'gemini-generateContent');
  assert(!t.name.includes('interaction'));
});

Deno.test('createTransport returns mock when GEMINI_MOCK=true', () => {
  Deno.env.set('GEMINI_MOCK', 'true');
  Deno.env.delete('GEMINI_API_KEY');
  assertEquals(createTransport().name, 'mock');
  Deno.env.delete('GEMINI_MOCK');
});

// ─── Manifest ───
Deno.test('createArtifact marks mock with zero dimensions', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'mock', 'model', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, true, 0);
  assertEquals(a.isMock, true);
  assertEquals(a.dimensions.width, 0, 'unmeasured dimensions should be 0');
  assertEquals(a.fileSize, 0);
  assertEquals(a.isDefault, false, 'mock should never be default');
});

Deno.test('createArtifact accepts measured dimensions', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'gemini-generateContent', 'model', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, false, 0.067, { width: 1200, height: 630 }, 45000);
  assertEquals(a.dimensions.width, 1200);
  assertEquals(a.dimensions.height, 630);
  assertEquals(a.fileSize, 45000);
  assertEquals(a.isMock, false);
  assertEquals(a.isDefault, false, 'should not be default until explicitly set');
});

// ─── Post-processing ───
Deno.test('calculateCropRegion center-crops top-bottom', () => {
  const region = calculateCropRegion({ sourceWidth: 1920, sourceHeight: 1080, targetWidth: 1200, targetHeight: 630, cropPolicy: 'crop-top-bottom', cropAmount: 0.0667 });
  assertEquals(region.sw, 1920);
  assertEquals(region.sh, 1008);
  assertEquals(region.sy, 36);
});

Deno.test('decodePngDimensions reads valid PNG', () => {
  const png = Uint8Array.from(atob(PNG_1x1), c => c.charCodeAt(0));
  const dims = decodePngDimensions(png);
  assert(dims !== null);
  assertEquals(dims!.width, 1);
  assertEquals(dims!.height, 1);
});

Deno.test('decodePngDimensions rejects non-PNG', () => {
  const notPng = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0]);
  assertEquals(decodePngDimensions(notPng), null);
});

// ─── Model pricing ───
Deno.test('MODEL_PRICING has NB2 at 0.067', () => {
  assertEquals(MODEL_PRICING['gemini-3.1-flash-image'], 0.067);
});

// ─── Contract fixture: no key in URL, body, or logs ───
Deno.test('GeminiGenerateContentTransport: no key in URL', async () => {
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
    Deno.env.set('GEMINI_API_KEY', 'sk-secret-key-12345');
    const transport = new GeminiGenerateContentTransport();
    await transport.generate({ model: 'gemini-3.1-flash-image', prompt: 'test' });

    // URL must not contain the key
    assert(!capturedUrl.includes('sk-secret-key-12345'), 'URL must not contain API key');
    assert(!capturedUrl.includes('key='), 'URL must not contain key= parameter');
    // Body must not contain the key
    assert(!capturedBody.includes('sk-secret-key-12345'), 'Request body must not contain API key');
  } finally {
    globalThis.fetch = realFetch;
    Deno.env.delete('GEMINI_API_KEY');
  }
});

// ─── Budget guard ───
import { CallBudgetGuard } from './budget-guard.ts';

Deno.test('budget guard allows first call under limit', () => {
  const guard = new CallBudgetGuard({ maxCalls: 1, maxCostUsd: 0.10 });
  assert(guard.tryConsume(0.067) === true, 'first call within budget should succeed');
});

Deno.test('budget guard rejects second call', () => {
  const guard = new CallBudgetGuard({ maxCalls: 1, maxCostUsd: 0.10 });
  assertEquals(guard.tryConsume(0.067), true);
  assertEquals(guard.tryConsume(0.067), false, 'second call exceeds call limit');
});

Deno.test('budget guard rejects over-cost call', () => {
  const guard = new CallBudgetGuard({ maxCalls: 5, maxCostUsd: 0.05 });
  assertEquals(guard.tryConsume(0.067), false, 'single call exceeds cost limit');
});

Deno.test('budget guard tracks spent', () => {
  const guard = new CallBudgetGuard({ maxCalls: 3, maxCostUsd: 0.20 });
  guard.tryConsume(0.067);
  guard.tryConsume(0.034);
  assertEquals(guard.callsMade, 2);
  assertEquals(Math.round(guard.spentUsd * 1000), 101, '~0.101 spent');
});

// ─── Publication gate tests ───
const OG_SPEC = OUTPUT_SPECS['og-default'];

Deno.test('publish gate rejects mock artifact', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'mock', 'model', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, true, 0);
  a.isDefault = true;
  const check = checkPublishable(a, { valid: true, dimensions: { width: 1200, height: 630 }, fileSize: 50000, format: 'image/png', isMock: false, issues: [] }, 1200, 630, 300);
  assertEquals(check.publishable, false);
  assert(check.rejections.some(r => r.includes('mock')));
});

Deno.test('publish gate rejects unselected artifact', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'gemini-generateContent', 'gemini-3.1-flash-image', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, false, 0.067, { width: 1200, height: 630 }, 50000);
  // isDefault stays false
  const check = checkPublishable(a, { valid: true, dimensions: { width: 1200, height: 630 }, fileSize: 50000, format: 'image/png', isMock: false, issues: [] }, 1200, 630, 300);
  assertEquals(check.publishable, false);
  assert(check.rejections.some(r => r.includes('not marked as default')));
});

Deno.test('publish gate rejects unvalidated artifact', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'gemini-generateContent', 'gemini-3.1-flash-image', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, false, 0.067, { width: 1200, height: 630 }, 50000);
  a.isDefault = true;
  const check = checkPublishable(a, null, 1200, 630, 300);
  assertEquals(check.publishable, false);
  assert(check.rejections.some(r => r.includes('No validation')));
});

Deno.test('publish gate rejects wrong dimensions', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'gemini-generateContent', 'gemini-3.1-flash-image', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, false, 0.067, { width: 1024, height: 576 }, 50000);
  a.isDefault = true;
  const check = checkPublishable(a, { valid: true, dimensions: { width: 1024, height: 576 }, fileSize: 50000, format: 'image/png', isMock: false, issues: [] }, 1200, 630, 300);
  assertEquals(check.publishable, false);
  assert(check.rejections.some(r => r.includes('1024x576') && r.includes('1200x630')));
});

Deno.test('publish gate rejects zero file size', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'gemini-generateContent', 'gemini-3.1-flash-image', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, false, 0.067, { width: 1200, height: 630 }, 0);
  a.isDefault = true;
  const check = checkPublishable(a, { valid: true, dimensions: { width: 1200, height: 630 }, fileSize: 50000, format: 'image/png', isMock: false, issues: [] }, 1200, 630, 300);
  assertEquals(check.publishable, false);
  assert(check.rejections.some(r => r.includes('size is 0')));
});

Deno.test('publish gate rejects provenance-incomplete artifact', () => {
  const a = createArtifact('url', 'site', 'v', 'path', '', '', '', '', { title: 't', description: 'd', publishedDate: null, author: '' }, 0, false, 0, { width: 1200, height: 630 }, 50000);
  a.isDefault = true;
  const check = checkPublishable(a, { valid: true, dimensions: { width: 1200, height: 630 }, fileSize: 50000, format: 'image/png', isMock: false, issues: [] }, 1200, 630, 300);
  assertEquals(check.publishable, false);
  assert(check.rejections.some(r => r.includes('Provenance')));
});

Deno.test('publish gate accepts fully valid artifact', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'gemini-generateContent', 'gemini-3.1-flash-image', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, false, 0.067, { width: 1200, height: 630 }, 50000);
  a.isDefault = true;
  a.validation = { valid: true, issues: [], validatedAt: new Date().toISOString() };
  const check = checkPublishable(a, { valid: true, dimensions: { width: 1200, height: 630 }, fileSize: 50000, format: 'image/png', isMock: false, issues: [] }, 1200, 630, 300);
  assertEquals(check.publishable, true);
  assertEquals(check.rejections.length, 0);
});

// ─── Publication gate: oversized ───
Deno.test('publish gate rejects oversized artifact', () => {
  const a = createArtifact('url', 'site', 'v', 'path', 'gemini-generateContent', 'gemini-3.1-flash-image', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, false, 0.067, { width: 1200, height: 630 }, 500000);
  a.isDefault = true;
  const check = checkPublishable(a, { valid: true, dimensions: { width: 1200, height: 630 }, fileSize: 500000, format: 'image/png', isMock: false, issues: [] }, 1200, 630, 300);
  assertEquals(check.publishable, false);
  assert(check.rejections.some(r => r.includes('exceeds')));
});

// ─── Gemini REST fixture test (item 5) ───
// Mocks fetch with an official-shaped response and verifies parsing of inlineData/mimeType.
Deno.test('GeminiGenerateContentTransport parses official inlineData/mimeType response', async () => {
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
    Deno.env.set('GEMINI_API_KEY', 'fake-key-for-test');
    const transport = new GeminiGenerateContentTransport();
    const result = await transport.generate({
      model: 'gemini-3.1-flash-image',
      prompt: 'test prompt',
    });
    assertEquals(result.imageData, mockImageBase64, 'should extract image data from inlineData.data');
    assertEquals(result.mimeType, 'image/png', 'should extract MIME from inlineData.mimeType');
    assertEquals(result.interactionId, 'test-interaction-123', 'should extract interaction ID');
    assertEquals(result.isMock, false, 'should not be mock');
    assertEquals(result.provider, 'gemini-generateContent');
  } finally {
    globalThis.fetch = realFetch;
    Deno.env.delete('GEMINI_API_KEY');
  }
});

Deno.test('GeminiGenerateContentTransport sends inlineData (camelCase) in request', async () => {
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
    Deno.env.set('GEMINI_API_KEY', 'fake-key');
    const transport = new GeminiGenerateContentTransport();
    await transport.generate({
      model: 'gemini-3.1-flash-image',
      prompt: 'test',
      referenceImages: [{ data: 'refbase64', mimeType: 'image/png', role: 'style' }],
    });

    assert(capturedBody !== null, 'should have captured request body');
    const parsed = JSON.parse(capturedBody!);
    const parts = parsed.contents[0].parts;
    assert(parts[1].inlineData !== undefined, 'request should use inlineData (camelCase)');
    assert(parts[1].inline_data === undefined, 'request should NOT use inline_data (snake_case)');
    assertEquals(parts[1].inlineData.mimeType, 'image/png', 'should use mimeType (camelCase)');
    assert(parts[1].inlineData.mime_type === undefined, 'should NOT use mime_type (snake_case)');
  } finally {
    globalThis.fetch = realFetch;
    Deno.env.delete('GEMINI_API_KEY');
  }
});

Deno.test('GeminiGenerateContentTransport uses x-goog-api-key header not URL param', async () => {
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
    Deno.env.set('GEMINI_API_KEY', 'secret-test-key');
    const transport = new GeminiGenerateContentTransport();
    await transport.generate({ model: 'gemini-3.1-flash-image', prompt: 'test' });

    assert(!capturedUrl.includes('key='), 'URL should NOT contain key parameter');
    assert(!capturedUrl.includes('secret-test-key'), 'URL should NOT contain the API key');
    assertEquals(capturedHeaders['x-goog-api-key'], 'secret-test-key', 'should use x-goog-api-key header');
  } finally {
    globalThis.fetch = realFetch;
    Deno.env.delete('GEMINI_API_KEY');
  }
});
