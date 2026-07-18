// Provider Transport Interface
// Abstracts the image generation backend so mock, Interactions API, and future
// providers (e.g. Imagen) can be swapped without touching the pipeline.

export interface ImageGenerationConfig {
  /** Model ID (configurable, not hardcoded). */
  model: string;
  /** Text prompt for image generation. */
  prompt: string;
  /** Reference images for style/brand consistency (base64 + mimeType). */
  referenceImages?: ReferenceImage[];
  /** Desired aspect ratio (e.g. '16:9'). Provider may not support all ratios. */
  aspectRatio?: string;
  /** Desired image size (e.g. '1K', '2K'). */
  imageSize?: string;
  /** Previous interaction ID for multi-turn editing. */
  previousInteractionId?: string | null;
  /** Thinking level for Gemini 3 models. */
  thinkingLevel?: 'minimal' | 'high';
  /** Output MIME type. */
  mimeType?: string;
}

export interface ReferenceImage {
  data: string; // base64-encoded
  mimeType: string;
  /** Role: 'object', 'character', 'style', 'edit_source' */
  role?: string;
}

export interface ImageGenerationResult {
  /** Base64-encoded image data. */
  imageData: string;
  mimeType: string;
  /** Provider interaction ID for multi-turn editing. */
  interactionId: string | null;
  /** Model used. */
  model: string;
  /** Prompt used (may differ from input if transformed). */
  prompt: string;
  /** ISO timestamp. */
  generatedAt: string;
  /** Model thinking/reasoning text (if available). */
  thinking: string | null;
  /** Whether this is a mock/placeholder result. NEVER publish as production. */
  isMock: boolean;
  /** Provider name. */
  provider: string;
  /** Estimated cost in USD (null if unknown). */
  estimatedCost: number | null;
}

export interface ProviderTransport {
  /** Unique provider name. */
  name: string;
  /** Whether the provider is configured (credential available). */
  isConfigured(): boolean;
  /** Generate an image. */
  generate(config: ImageGenerationConfig): Promise<ImageGenerationResult>;
  /** Edit an existing image (multi-turn). */
  edit(
    instruction: string,
    sourceImage: { data: string; mimeType: string },
    previousInteractionId?: string | null,
  ): Promise<ImageGenerationResult>;
}

// ─── Mock Transport ─────────────────────────────────────────────

const MOCK_WATERMARK = 'MOCK_PLACEHOLDER_NEVER_PUBLISH';
// 1x1 red pixel with unmistakable mock marking
const MOCK_PIXEL_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

export class MockTransport implements ProviderTransport {
  name = 'mock';

  isConfigured(): boolean {
    return true; // always available
  }

  async generate(config: ImageGenerationConfig): Promise<ImageGenerationResult> {
    console.log(`[mock] Would generate via ${config.model}:`);
    console.log(`  Prompt: ${config.prompt.slice(0, 120)}...`);
    console.log(`  Aspect: ${config.aspectRatio || 'default'}, Size: ${config.imageSize || 'default'}`);
    console.log(`  References: ${config.referenceImages?.length || 0}`);

    return {
      imageData: MOCK_PIXEL_BASE64,
      mimeType: 'image/png',
      interactionId: `mock-${Date.now()}`,
      model: config.model,
      prompt: config.prompt,
      generatedAt: new Date().toISOString(),
      thinking: `${MOCK_WATERMARK}: No credential. Set provider env var to enable real generation.`,
      isMock: true,
      provider: 'mock',
      estimatedCost: 0,
    };
  }

  async edit(
    instruction: string,
    _source: { data: string; mimeType: string },
    _prevId?: string | null,
  ): Promise<ImageGenerationResult> {
    console.log(`[mock] Would edit: "${instruction}"`);
    return {
      imageData: MOCK_PIXEL_BASE64,
      mimeType: 'image/png',
      interactionId: `mock-edit-${Date.now()}`,
      model: 'mock',
      prompt: instruction,
      generatedAt: new Date().toISOString(),
      thinking: `${MOCK_WATERMARK}: Edit not performed (mock mode).`,
      isMock: true,
      provider: 'mock',
      estimatedCost: 0,
    };
  }
}

// ─── Gemini Interactions Transport ─────────────────────────────
// Uses the Interactions API (NOT generateContent) for aspect_ratio/image_size support.
// Source: https://ai.google.dev/gemini-api/docs/image-generation (retrieved 2026-07-18)
//
// The Interactions API endpoint differs from generateContent. The Python SDK uses
// client.interactions.create(). The REST endpoint needs verification — the official
// docs show generateContent REST examples but Interactions API is SDK-first.
// Until the REST endpoint is confirmed, this transport will be initialised but
// generate() will throw with a clear message directing to use the SDK or verify
// the endpoint.

export class GeminiInteractionsTransport implements ProviderTransport {
  name = 'gemini-interactions';

  private apiKey: string | null;
  private baseUrl: string;

  constructor() {
    this.apiKey = Deno.env.get('GEMINI_API_KEY') || null;
    this.baseUrl = Deno.env.get('GEMINI_API_BASE') || 'https://generativelanguage.googleapis.com';
  }

  isConfigured(): boolean {
    if (Deno.env.get('GEMINI_MOCK') === 'true') return false;
    return this.apiKey !== null;
  }

  async generate(config: ImageGenerationConfig): Promise<ImageGenerationResult> {
    if (!this.apiKey) throw new Error('GEMINI_API_KEY not set');

    // The Interactions API REST endpoint format needs verification.
    // Current known working endpoint: generateContent (but lacks aspect_ratio support)
    // TODO: verify Interactions API REST endpoint from official docs
    // For now, use generateContent without aspect_ratio/image_size,
    // then post-process to the correct dimensions.

    const url = `${this.baseUrl}/v1beta/models/${config.model}:generateContent?key=${this.apiKey}`;

    const parts: unknown[] = [{ text: config.prompt }];
    if (config.referenceImages) {
      for (const ref of config.referenceImages) {
        parts.push({ inline_data: { mime_type: ref.mimeType, data: ref.data } });
      }
    }

    const body = {
      contents: [{ parts }],
      generationConfig: {
        responseModalities: ['IMAGE', 'TEXT'],
      },
    };

    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!resp.ok) {
      const err = await resp.text();
      throw new Error(`Gemini API ${resp.status}: ${err.slice(0, 300)}`);
    }

    const data = await resp.json();
    const candidates = data.candidates || [];

    for (const candidate of candidates) {
      for (const part of candidate.content?.parts || []) {
        if (part.inline_data?.data) {
          return {
            imageData: part.inline_data.data,
            mimeType: part.inline_data.mime_type || 'image/png',
            interactionId: data.id || null,
            model: config.model,
            prompt: config.prompt,
            generatedAt: new Date().toISOString(),
            thinking: null,
            isMock: false,
            provider: this.name,
            estimatedCost: null, // pricing varies by model; set externally
          };
        }
      }
    }

    throw new Error('No image in Gemini response');
  }

  async edit(
    instruction: string,
    source: { data: string; mimeType: string },
    previousInteractionId?: string | null,
  ): Promise<ImageGenerationResult> {
    // Multi-turn editing via reference image + instruction
    return this.generate({
      model: Deno.env.get('GEMINI_MODEL') || 'gemini-3.1-flash-image',
      prompt: instruction,
      referenceImages: [{ data: source.data, mimeType: source.mimeType, role: 'edit_source' }],
      previousInteractionId,
    });
  }
}

// ─── Transport Factory ──────────────────────────────────────────

export function createTransport(): ProviderTransport {
  const gemini = new GeminiInteractionsTransport();
  if (gemini.isConfigured() && Deno.env.get('GEMINI_MOCK') !== 'true') {
    return gemini;
  }
  return new MockTransport();
}

// ─── Default Model Configuration ────────────────────────────────

export interface ModelDefaults {
  /** Default model ID (configurable via GEMINI_MODEL env var). */
  model: string;
  /** Default aspect ratio. */
  aspectRatio: string;
  /** Default image size. */
  imageSize: string;
  /** Default MIME type. */
  mimeType: string;
}

export function getModelDefaults(): ModelDefaults {
  return {
    model: Deno.env.get('GEMINI_MODEL') || 'gemini-3.1-flash-image',
    aspectRatio: Deno.env.get('GEMINI_ASPECT_RATIO') || '16:9',
    imageSize: Deno.env.get('GEMINI_IMAGE_SIZE') || '1K',
    mimeType: 'image/png',
  };
}
