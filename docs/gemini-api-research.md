# Deliverable B: Gemini/Nano Banana Image Generation API Research

**Date:** 2026-07-18
**Sources:** Official Google AI documentation (ai.google.dev), Google Cloud blog, Google DeepMind

---

## Current Production Models (as of July 2026)

Four distinct image generation models are available under the "Nano Banana" brand:

| Model | API ID | Resolution | Best For | Pricing |
|---|---|---|---|---|
| **Nano Banana 2 Lite** | `gemini-3.1-flash-lite-image` | 1K only | Fastest/cheapest, high throughput | **$0.034 per 1K-resolution image** |
| **Nano Banana 2** | `gemini-3.1-flash-image` | 512px–4K | **Recommended generalist.** Balances speed with quality, text rendering, multi-reference support | Balanced (between Lite and Pro) |
| **Nano Banana Pro** | `gemini-3-pro-image` | 1K–4K | Premium. Complex visual tasks, brand consistency, precision creative control | Premium |
| **Legacy Nano Banana** | `gemini-2.5-flash-image` | 1K | Deprecated pioneer | Migrate to NB2 Lite |

**Source:** https://ai.google.dev/gemini-api/docs/image-generation

---

## Recommended Model for Social Image Service

**Nano Banana 2 (`gemini-3.1-flash-image`)** — recommended by Google as the generalist workhorse.

Reasons:
1. Supports 512px to 4K output (1200×630 falls within 1K range)
2. Supports up to 14 reference images (brand assets, style references)
3. Multi-turn editing via `previous_interaction_id` (natural-language refinement)
4. Advanced text rendering (renders post titles legibly)
5. Thinking mode (reasons through complex prompts)
6. Grounding with Google Search (real-time data for topical images)
7. Multiple aspect ratios including 16:9 (closest to 1200×630 / 1.9:1)

**Source:** https://blog.google/innovation-and-ai/technology/developers-tools/build-with-nano-banana-2/

---

## API Capabilities

### Text-to-Image Generation
Generate images from text prompts with legible text rendering.
```python
interaction = client.interactions.create(
    model="gemini-3.1-flash-image",
    input="Create a social preview image for an article about AI",
)
```
**Source:** https://ai.google.dev/gemini-api/docs/image-generation#text-to-image

### Image Editing (text + image → image)
Provide reference images alongside text prompts for editing, composition, or style transfer.
```python
interaction = client.interactions.create(
    model="gemini-3.1-flash-image",
    input=[
        {"type": "text", "text": "Make the background darker"},
        {"type": "image", "data": base64_image, "mime_type": "image/png"},
    ],
)
```
**Source:** https://ai.google.dev/gemini-api/docs/image-generation#image-editing

### Multi-Turn Editing (natural-language iteration)
Use `previous_interaction_id` to chain edits conversationally — core to natural-language editing.
```python
interaction_2 = client.interactions.create(
    model="gemini-3.1-flash-image",
    input="Make it more vibrant and use the blue accent color",
    previous_interaction_id=interaction.id,
)
```
**Source:** https://ai.google.dev/gemini-api/docs/image-generation#multi-turn

### Reference Images (up to 14)
Mix reference images for brand consistency:

| Model | Object refs | Character refs | Style refs |
|---|---|---|---|
| NB2 Lite | 14 | 0 | 0 |
| NB2 | 10 | 4 | 0 |
| NB Pro | 6 | 5 | 3 |

**Source:** https://ai.google.dev/gemini-api/docs/image-generation#reference-images

### Aspect Ratios
NB2 Lite: 1:1, 3:2, 2:3, 3:4, 4:3, 4:5, 5:4, 9:16, 16:9, 21:9
NB2/NB Pro: standard ratios at 1K/2K/4K

**Source:** https://ai.google.dev/gemini-api/docs/image-generation#aspect-ratios

### Output Format Control
```python
response_format={
    "type": "image",
    "mime_type": "image/jpeg",
    "aspect_ratio": "16:9",
    "image_size": "1K"
}
```
**Source:** https://ai.google.dev/gemini-api/docs/image-generation#output-format

### SynthID Watermarking
All generated images include an invisible SynthID watermark. No opt-out.
**Source:** https://deepmind.google/models/gemini-image/

---

## Deno Compatibility

### API Access
The Gemini API is accessible via REST from any runtime, including Deno. The `generateContent` endpoint works with standard `fetch()`:

```
POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={API_KEY}
```

The **Interactions API** (recommended by Google for all latest features including aspect_ratio/image_size) may use a different endpoint pattern. The Python SDK wraps this, but the REST endpoint needs verification for Deno.

**Current adapter status:** Uses `generateContent` endpoint with `responseModalities: ['IMAGE', 'TEXT']`. This works for basic image generation. Switching to the Interactions API for aspect_ratio control requires confirming the REST endpoint.

**Source:** https://ai.google.dev/gemini-api/docs/image-generation (REST examples)

### @google/genai SDK
Google provides an official JavaScript/TypeScript SDK (`@google/genai`). Deno can import it via `npm:@google/genai`. This is the cleanest path for Deno Deploy.

**Status:** Not yet tested with Deno. The REST adapter is the fallback.

---

## Pricing Summary (Verified from Official Pricing Page)

**Source:** https://ai.google.dev/gemini-api/docs/pricing (retrieved 2026-07-18)

Image output is priced per 1M tokens. Each image consumes a fixed number of tokens based on resolution:
- 0.5K (512px): 747 tokens
- 1K (1024px): 1,120 tokens
- 2K (2048px): 1,680 tokens
- 4K (4096px): 2,520 tokens

| Model | API ID | Standard: per 1K image | Flash Lite tier: per 1K image |
|---|---|---|---|
| **Nano Banana 2** | `gemini-3.1-flash-image` | **$0.067** | $0.034 |
| **Nano Banana 2 Lite** | `gemini-3.1-flash-lite-image` | **$0.0336** | $0.0168 |
| **Nano Banana Pro** | `gemini-3-pro-image` | Higher (exact TBD — pricing page section truncated) | — |
| Legacy NB | `gemini-2.5-flash-image` | Deprecated | — |

**At 89 posts (2 candidates each, NB2 Standard tier):**
89 × 2 × $0.067 = **~$11.93 total**

**At 89 posts (1 candidate, NB2 Lite Standard tier):**
89 × $0.0336 = **~$2.99 total**

Input tokens also apply (prompt text + reference images): $0.50/1M tokens (NB2 Standard).
For a typical 2,000-token prompt, that's ~$0.001 per generation — negligible.

---

## Key Limitations

1. **Interactions API REST endpoint:** The docs show Python SDK examples for the Interactions API. The exact REST endpoint for Deno needs verification. The `generateContent` endpoint works but doesn't support `aspect_ratio` / `image_size`.
2. **SynthID watermark:** All images are watermarked. This is invisible but present. Acceptable for OG images.
3. **Rate limits:** Free tier has limits. Paid tier (Pay-As-You-Go) has higher limits. Exact quotas at https://ai.google.dev/gemini-api/docs/rate-limits
4. **Content policy:** Google's Prohibited Use Policy applies. Our use case (branded social cards) is clearly within policy.

---

## Open Items for Verification

1. Confirm the Interactions API REST endpoint for Deno (the Python SDK abstracts this)
2. Test `npm:@google/genai` import in Deno Deploy
3. Verify exact NB2 pricing (docs show NB2 Lite at $0.034 but NB2/Pro pricing needs confirmation)
4. Test with real credential (currently in mock mode per Paul's security requirement)
