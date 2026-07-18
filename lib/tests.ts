// Unit tests for the social-image-service modules.
// Run: deno test --allow-read --allow-env lib/

import { assertEquals, assert } from 'jsr:@std/assert@1.0.0';
import { MockTransport, GeminiGenerateContentTransport, createTransport } from './provider.ts';
import { OUTPUT_SPECS, getGenerationRatio, validateArtifact } from './output-pipeline.ts';
import { generateCandidates, estimateBatchCost, DEFAULT_BUDGET } from './candidates.ts';
import { createArtifact } from './manifest.ts';

// ─── Test 1: Mock candidates are never selected ───
Deno.test('mock candidates score 0 and are never selected', async () => {
  const transport = new MockTransport();
  const brief = {
    postUrl: 'https://aifoc.us/test/',
    postTitle: 'Test Post',
    postDescription: 'Test description',
    postDate: null,
    postAuthor: '',
    siteBrand: {
      hostname: 'aifoc.us',
      siteName: 'AI Focus',
      description: '',
      palette: { primary: '#000', secondary: '#000', background: '#000', text: '#fff', accent: '#000' },
      typography: { fontFamily: 'sans', fontWeight: '400', style: 'sans-serif' },
      visualMotifs: [],
      tone: '',
      prohibitedPatterns: [],
      masterPrompt: 'test prompt',
      version: 1,
      generatedAt: '',
      sourceUrl: '',
    },
    creativePrompt: 'test',
    variants: [
      { name: 'v1', prompt: 'p1', rationale: 'r1' },
      { name: 'v2', prompt: 'p2', rationale: 'r2' },
    ],
    generatedAt: '',
  };
  const candidates = await generateCandidates(transport, brief);
  for (const c of candidates) {
    assertEquals(c.result.isMock, true, 'candidate should be mock');
    assertEquals(c.score, 0, 'mock should score 0');
    assertEquals(c.selected, false, 'mock should never be selected');
  }
});

// ─── Test 2: Budget calculation ───
Deno.test('budget respects max candidates and cost ceiling', () => {
  const budget = { maxCandidates: 5, maxCostPerPost: 0.10, costPerImage: 0.034 };
  const result = estimateBatchCost(10, budget);
  // affordable: floor(0.10 / 0.034) = 2 candidates per post
  assertEquals(result.candidateCount, 2, 'should afford 2 candidates');
  assertEquals(result.perPost, 0.068, 'per-post cost should be 2 × $0.034');
  assertEquals(result.total, 0.68, 'total for 10 posts');
});

// ─── Test 3: Crop policy math ───
Deno.test('crop policy for 1200x630 (1.9048:1) from 16:9', () => {
  const spec = OUTPUT_SPECS['og-default'];
  const result = getGenerationRatio(spec);
  assertEquals(result.generationRatio, '16:9', 'should generate at 16:9');
  // Target 1.9048 > Gen 1.7778 → crop top/bottom
  assert(result.cropAmount > 0, 'should have non-zero crop');
  assert(result.cropAmount < 0.1, 'crop should be small (<10%)');
  // Exact: 1 - (1.7778/1.9048) = 0.0667
  assert(Math.abs(result.cropAmount - 0.0667) < 0.01, `crop amount should be ~6.7%, got ${result.cropAmount}`);
});

// ─── Test 4: Validation rejects mock artifacts ───
Deno.test('validateArtifact fails closed on mock', () => {
  const result = validateArtifact(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
    { isMock: true, mimeType: 'image/png' },
    OUTPUT_SPECS['og-default'],
  );
  assertEquals(result.valid, false, 'mock must be invalid');
  assertEquals(result.isMock, true);
  assert(result.issues.some(i => i.includes('MOCK')), 'should flag as mock');
});

// ─── Test 5: Validation rejects unknown formats ───
Deno.test('validateArtifact fails closed on unknown format', () => {
  // Use valid base64 but not PNG/JPEG format
  const result = validateArtifact(
    'AAAA' + 'AA'.repeat(20), // valid base64, not a known image header
    { isMock: false, mimeType: 'image/png' },
    OUTPUT_SPECS['og-default'],
  );
  assertEquals(result.valid, false, 'unknown format must be invalid');
});

// ─── Test 6: Transport selection ───
Deno.test('createTransport returns mock when GEMINI_MOCK=true', () => {
  Deno.env.set('GEMINI_MOCK', 'true');
  Deno.env.delete('GEMINI_API_KEY');
  const t = createTransport();
  assertEquals(t.name, 'mock', 'should use mock transport');
  Deno.env.delete('GEMINI_MOCK');
});

Deno.test('GeminiGenerateContentTransport name is not "interactions"', () => {
  const t = new GeminiGenerateContentTransport();
  assertEquals(t.name, 'gemini-generateContent', 'must be honestly named');
  assert(!t.name.includes('interaction'), 'must not claim Interactions API');
});

// ─── Test 7: Manifest isMock flag ───
Deno.test('createArtifact marks mock artifacts', () => {
  const a = createArtifact('url', 'site', 'variant', 'path', 'mock', 'mock-model', 'prompt', 'rationale', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, true, 0);
  assertEquals(a.isMock, true);
  assertEquals(a.generation.provider, 'mock');
  assertEquals(a.dimensions.width, 0, 'dimensions should be 0 when not measured');
  assertEquals(a.fileSize, 0, 'fileSize should be 0 when not measured');
});

Deno.test('createArtifact marks real artifacts', () => {
  const a = createArtifact('url', 'site', 'variant', 'path', 'gemini-generateContent', 'gemini-3.1-flash-image', 'prompt', 'rationale', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, false, 0.067);
  assertEquals(a.isMock, false);
  assertEquals(a.generation.provider, 'gemini-generateContent');
});

Deno.test('createArtifact accepts measured dimensions', () => {
  const a = createArtifact('url', 'site', 'variant', 'path', 'gemini-generateContent', 'model', 'p', 'r', { title: 't', description: 'd', publishedDate: null, author: '' }, 1, false, 0.067, { width: 1024, height: 576 }, 45000);
  assertEquals(a.dimensions.width, 1024, 'should use measured width');
  assertEquals(a.dimensions.height, 576, 'should use measured height');
  assertEquals(a.fileSize, 45000, 'should use measured file size');
});

// ─── Test 8: Post-processing crop region ───
import { calculateCropRegion, decodePngDimensions } from './post-process.ts';

Deno.test('calculateCropRegion center-crops for top-bottom policy', () => {
  const region = calculateCropRegion({
    sourceWidth: 1920, sourceHeight: 1080,
    targetWidth: 1200, targetHeight: 630,
    cropPolicy: 'crop-top-bottom', cropAmount: 0.0667,
  });
  // 1080 * (1 - 0.0667) = 1008. Offset = (1080 - 1008) / 2 = 36
  assertEquals(region.sw, 1920, 'source width unchanged');
  assertEquals(region.sh, 1008, 'height should be cropped to ~1008');
  assertEquals(region.sy, 36, 'should center-crop with ~36px offset');
});

// ─── Test 9: PNG dimension decoding ───
Deno.test('decodePngDimensions reads valid PNG', () => {
  // 1x1 transparent PNG
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
  const dims = decodePngDimensions(png);
  assert(dims !== null, 'should decode valid PNG');
  assertEquals(dims!.width, 1, 'width should be 1');
  assertEquals(dims!.height, 1, 'height should be 1');
});

Deno.test('decodePngDimensions rejects non-PNG', () => {
  const notPng = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0]);
  assertEquals(decodePngDimensions(notPng), null, 'should reject JPEG');
});
