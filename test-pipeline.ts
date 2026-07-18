// Test the full pipeline: brand profile → creative brief → Gemini generation → manifest
import { deriveBrandProfile } from './lib/brand-profile.ts';
import { generateCreativeBrief } from './lib/creative-brief.ts';
import { createTransport } from './lib/provider.ts';
import { generateCandidates } from './lib/candidates.ts';
import { createArtifact } from './lib/manifest.ts';

const POST_URL = 'https://aifoc.us/how-might-a-modern-lighthouse-work-with-llms/';

console.log('=== 1. Deriving site brand profile ===');
const brand = await deriveBrandProfile('https://aifoc.us/');
console.log(`Site: ${brand.siteName}`);
console.log(`Palette: primary=${brand.palette.primary}, bg=${brand.palette.background}`);
console.log(`Typography: ${brand.typography.fontFamily} (${brand.typography.style})`);
console.log(`Master prompt: ${brand.masterPrompt.length} chars`);

console.log('\n=== 2. Generating post creative brief ===');
const brief = await generateCreativeBrief(POST_URL, brand);
console.log(`Post: ${brief.postTitle}`);
console.log(`Variants: ${brief.variants.map(v => v.name).join(', ')}`);

console.log('\n=== 3. Generating candidates via provider transport ===');
const transport = createTransport();
console.log(`Transport: ${transport.name}, configured: ${transport.isConfigured()}`);
const candidates = await generateCandidates(transport, brief);
for (const c of candidates) {
  console.log(`  ${c.variant}: mock=${c.result.isMock}, score=${c.score ?? 'unscored'}, selected=${c.selected}`);
}

console.log('\n=== 4. Creating versioned manifest ===');
const selected = candidates.find(c => c.selected);
if (!selected) {
  console.log('No candidate was selected (all mock/unscored). Creating non-publishable draft record.');
  console.log('PIPELINE STOPPED — cannot promote to artifact without a validated selection.');
  Deno.exit(0);
}
const artifact = createArtifact(
  POST_URL,
  'aifoc.us',
  selected.variant,
  `images/aifoc.us/test.png`,
  selected.result.provider,
  selected.result.model,
  selected.prompt,
  selected.rationale,
  { title: brief.postTitle, description: brief.postDescription.slice(0, 160), publishedDate: brief.postDate, author: brief.postAuthor },
  brand.version,
  selected.result.isMock,
  selected.result.estimatedCost,
);
console.log(`Artifact ID: ${artifact.id}`);
console.log(`Provider: ${artifact.generation.provider}`);
console.log(`Mock: ${artifact.isMock}`);
console.log(`Validated: ${artifact.validation.valid}`);

console.log('\n=== PIPELINE COMPLETE ===');
