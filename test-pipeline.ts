// Test the full pipeline: brand profile → creative brief → Gemini generation → manifest
import { deriveBrandProfile } from './lib/brand-profile.ts';
import { generateCreativeBrief } from './lib/creative-brief.ts';
import { generateImage, isConfigured } from './lib/gemini.ts';
import { createArtifact } from './lib/manifest.ts';

const POST_URL = 'https://aifoc.us/how-might-a-modern-lighthouse-work-with-llms/';

console.log('=== 1. Deriving site brand profile ===');
const brand = await deriveBrandProfile('https://aifoc.us/');
console.log(`Site: ${brand.siteName}`);
console.log(`Palette: primary=${brand.palette.primary}, bg=${brand.palette.background}`);
console.log(`Typography: ${brand.typography.fontFamily} (${brand.typography.style})`);
console.log(`Tone: ${brand.tone}`);
console.log(`Master prompt length: ${brand.masterPrompt.length} chars`);

console.log('\n=== 2. Generating post creative brief ===');
const brief = await generateCreativeBrief(POST_URL, brand);
console.log(`Post: ${brief.postTitle}`);
console.log(`Variants: ${brief.variants.map(v => v.name).join(', ')}`);
console.log(`Creative prompt length: ${brief.creativePrompt.length} chars`);

console.log('\n=== 3. Generating image via Gemini ===');
console.log(`Credential configured: ${isConfigured() ? 'YES' : 'NO (mock mode)'}`);

const variant = brief.variants[0]; // 'editorial-clean'
const result = await generateImage({
  prompt: `${brand.masterPrompt}\n\n${variant.prompt}`,
  aspectRatio: '16:9',
  imageSize: '1K',
  model: 'gemini-3.1-flash-image',
});
console.log(`Generated: ${result.mimeType}, ${result.imageData.length} bytes (base64)`);
console.log(`Interaction ID: ${result.interactionId}`);
if (result.thinking) console.log(`Thinking: ${result.thinking.slice(0, 100)}...`);

console.log('\n=== 4. Creating versioned manifest ===');
const artifact = createArtifact(
  POST_URL,
  'aifoc.us',
  variant.name,
  `images/aifoc.us/${brief.postTitle.slice(0, 30).replace(/\s/g, '-')}.png`,
  result.model,
  variant.prompt,
  variant.rationale,
  {
    title: brief.postTitle,
    description: brief.postDescription.slice(0, 160),
    publishedDate: brief.postDate,
    author: brief.postAuthor,
  },
  brand.version,
);
console.log(`Artifact ID: ${artifact.id}`);
console.log(`Variant: ${artifact.variant}`);
console.log(`Model: ${artifact.generation.model}`);
console.log(`Image path: ${artifact.imageDataPath}`);
console.log(`Brand profile version: ${artifact.brand.profileVersion}`);

console.log('\n=== PIPELINE COMPLETE ===');
console.log('Full pipeline works end-to-end. Ready for real Gemini API calls when credential is available.');
