// One-call NB2 smoke test. Guarded by CallBudgetGuard (hard cap: 1 call, $0.10).
// Uses public post content from aifoc.us. No personal/reference images.
// Output saved to gitignored scratch directory. No key printing.

import { createTransport, type ImageGenerationResult } from './lib/provider.ts';
import { getSmokeGuard } from './lib/budget-guard.ts';
import { MODEL_PRICING } from './lib/candidates.ts';
import { deriveBrandProfile } from './lib/brand-profile.ts';
import { generateCreativeBrief } from './lib/creative-brief.ts';
import { decodePngDimensions } from './lib/post-process.ts';
import { validateArtifact, OUTPUT_SPECS } from './lib/output-pipeline.ts';

const POST_URL = 'https://aifoc.us/how-might-a-modern-lighthouse-work-with-llms/';
const SCRATCH_DIR = './scratch';
const MODEL = 'gemini-3.1-flash-image';

async function main() {
  // Ensure mock mode is off for this test
  Deno.env.delete('GEMINI_MOCK');

  const guard = getSmokeGuard();
  const cost = MODEL_PRICING[MODEL];
  if (!guard.tryConsume(cost)) {
    console.error('BUDGET GUARD: smoke call not allowed (already used or over limit)');
    console.error(`Calls made: ${guard.callsMade}, Spent: $${guard.spentUsd.toFixed(4)}`);
    Deno.exit(1);
  }

  console.log('=== SMOKE TEST: ONE NB2 CALL ===');
  console.log(`Model: ${MODEL}`);
  console.log(`Estimated cost: $${cost}`);
  console.log(`Budget remaining: ${guard.remaining.calls} calls, $${guard.remaining.usd.toFixed(4)}`);

  // Derive brand + brief (no API calls)
  console.log('\n--- Brand profile ---');
  const brand = await deriveBrandProfile('https://aifoc.us/');
  console.log(`Site: ${brand.siteName}`);

  console.log('\n--- Creative brief ---');
  const brief = await generateCreativeBrief(POST_URL, brand);
  console.log(`Title: ${brief.postTitle}`);

  // Generate one image via Gemini
  console.log('\n--- Calling Gemini NB2 ---');
  const transport = createTransport();
  console.log(`Transport: ${transport.name}, configured: ${transport.isConfigured()}`);

  if (!transport.isConfigured()) {
    console.error('Transport not configured. Aborting.');
    Deno.exit(1);
  }

  const variant = brief.variants[0];
  const startTime = performance.now();
  const result: ImageGenerationResult = await transport.generate({
    model: MODEL,
    prompt: `${brand.masterPrompt}\n\n${variant.prompt}`,
    aspectRatio: '16:9',
    imageSize: '1K',
    mimeType: 'image/png',
  });
  const latencyMs = Math.round(performance.now() - startTime);

  // Decode and measure
  const rawBytes = Uint8Array.from(atob(result.imageData), c => c.charCodeAt(0));
  const dims = decodePngDimensions(rawBytes);

  console.log('\n=== RESULTS ===');
  console.log(`MIME: ${result.mimeType}`);
  console.log(`Dimensions: ${dims ? `${dims.width}x${dims.height}` : 'unknown/not PNG'}`);
  console.log(`File size: ${rawBytes.byteLength} bytes (${(rawBytes.byteLength / 1024).toFixed(1)} KB)`);
  console.log(`Latency: ${latencyMs}ms`);
  console.log(`Model: ${result.model}`);
  console.log(`Provider: ${result.provider}`);
  console.log(`Interaction ID: ${result.interactionId}`);
  console.log(`Is mock: ${result.isMock}`);
  console.log(`Estimated cost: $${cost}`);

  // Validate against OG spec
  const validation = validateArtifact(result.imageData, { isMock: result.isMock, mimeType: result.mimeType }, OUTPUT_SPECS['og-default']);
  console.log(`\nValidation: valid=${validation.valid}`);
  if (validation.issues.length > 0) {
    console.log(`Issues: ${validation.issues.join('; ')}`);
  }

  // Save to gitignored scratch
  await Deno.mkdir(SCRATCH_DIR, { recursive: true });
  const outPath = `${SCRATCH_DIR}/smoke-${Date.now()}.png`;
  await Deno.writeFile(outPath, rawBytes);
  console.log(`\nSaved to: ${outPath} (gitignored)`);

  // Save manifest
  const manifestPath = `${SCRATCH_DIR}/smoke-${Date.now()}.json`;
  await Deno.writeTextFile(manifestPath, JSON.stringify({
    model: result.model,
    mimeType: result.mimeType,
    dimensions: dims,
    fileSize: rawBytes.byteLength,
    latencyMs,
    estimatedCost: cost,
    interactionId: result.interactionId,
    provider: result.provider,
    isMock: result.isMock,
    variant: variant.name,
    promptLength: variant.prompt.length,
    validationIssues: validation.issues,
    timestamp: new Date().toISOString(),
  }, null, 2));
  console.log(`Manifest: ${manifestPath}`);

  console.log('\n=== SMOKE TEST COMPLETE ===');
  console.log(`Budget guard: ${guard.callsMade}/${guard.limits.maxCalls} calls, $${guard.spentUsd.toFixed(4)}/${guard.limits.maxCostUsd}`);
  console.log('Further calls blocked by guard.');
}

main().catch(e => {
  console.error('SMOKE TEST FAILED:', e instanceof Error ? e.message : String(e));
  Deno.exit(1);
});
