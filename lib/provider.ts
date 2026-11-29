// Provider Transport Interface
// Single source of truth for all image generation. No split-brain adapters.
// Mock and Gemini transports implement the same interface.

export interface ImageGenerationConfig {
  model: string;
  prompt: string;
  referenceImages?: ReferenceImage[];
  aspectRatio?: string;
  imageSize?: string;
  previousInteractionId?: string; // for multi-turn editing (NOT YET IMPLEMENTED in generateContent transport)
  thinkingLevel?: 'minimal' | 'high';
  mimeType?: string;
}

export interface ReferenceImage {
  data: string;
  mimeType: string;
  role?: string;
}

export interface ImageGenerationResult {
  imageData: string;
  mimeType: string;
  interactionId: string | null;
  model: string;
  prompt: string;
  generatedAt: string;
  thinking: string | null;
  isMock: boolean;
  provider: string;
  estimatedCost: number | null;
}

export interface ProviderTransport {
  name: string;
  isConfigured(): boolean;
  generate(config: ImageGenerationConfig): Promise<ImageGenerationResult>;
  edit(instruction: string, sourceImage: { data: string; mimeType: string }, previousInteractionId?: string | null): Promise<ImageGenerationResult>;
}

/**
 * Provider configuration. On Workers this is a subset of the Worker `Env`
 * (secrets + vars); it is passed explicitly rather than read from globals.
 */
export interface ProviderEnv {
  GEMINI_API_KEY?: string;
  GEMINI_API_BASE?: string;
  GEMINI_MOCK?: string;
  GEMINI_MODEL?: string;
}

export const DEFAULT_MODEL = 'gemini-3.1-flash-image';

interface GeminiInlineData {
  data?: string;
  mimeType?: string;
  mime_type?: string;
}

/** Subset of the generateContent REST response this transport reads. */
interface GeminiGenerateContentResponse {
  id?: string;
  candidates?: {
    content?: { parts?: { text?: string; inlineData?: GeminiInlineData; inline_data?: GeminiInlineData }[] };
  }[];
}

// ─── Mock Transport ───

const MOCK_WATERMARK = 'MOCK_PLACEHOLDER_NEVER_PUBLISH';
const MOCK_PIXEL_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

export class MockTransport implements ProviderTransport {
  name = 'mock';
  isConfigured(): boolean { return true; }

  async generate(config: ImageGenerationConfig): Promise<ImageGenerationResult> {
    return {
      imageData: MOCK_PIXEL_BASE64,
      mimeType: 'image/png',
      interactionId: `mock-${Date.now()}`,
      model: config.model,
      prompt: config.prompt,
      generatedAt: new Date().toISOString(),
      thinking: MOCK_WATERMARK,
      isMock: true,
      provider: 'mock',
      estimatedCost: 0,
    };
  }

  async edit(instruction: string, _source: { data: string; mimeType: string }, _prevId?: string | null): Promise<ImageGenerationResult> {
    return {
      imageData: MOCK_PIXEL_BASE64,
      mimeType: 'image/png',
      interactionId: `mock-edit-${Date.now()}`,
      model: 'mock',
      prompt: instruction,
      generatedAt: new Date().toISOString(),
      thinking: MOCK_WATERMARK,
      isMock: true,
      provider: 'mock',
      estimatedCost: 0,
    };
  }
}

// ─── Gemini generateContent Transport ───
// Uses the generateContent endpoint (NOT the Interactions API).
// generateContent does NOT support aspect_ratio, image_size, or response_format controls.
// Multi-turn editing via previousInteractionId is NOT implemented in this transport.
// When the Interactions API REST endpoint is verified, a separate transport will be added.

export class GeminiGenerateContentTransport implements ProviderTransport {
  name = 'gemini-generateContent';
  private apiKey: string | null;
  private baseUrl: string;
  private mock: boolean;
  private defaultModel: string;

  constructor(env: ProviderEnv = {}) {
    this.apiKey = env.GEMINI_API_KEY || null;
    this.baseUrl = env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com';
    this.mock = env.GEMINI_MOCK === 'true';
    this.defaultModel = env.GEMINI_MODEL || DEFAULT_MODEL;
  }

  isConfigured(): boolean {
    if (this.mock) return false;
    return this.apiKey !== null;
  }

  async generate(config: ImageGenerationConfig): Promise<ImageGenerationResult> {
    if (!this.apiKey) throw new Error('GEMINI_API_KEY not set');

    // Uses x-goog-api-key header (NOT URL query param) to avoid key leaking into logs.
    // Source: https://ai.google.dev/gemini-api/docs/get-started/tutorial?lang=rest (retrieved 2026-07-18)
    const url = `${this.baseUrl}/v1beta/models/${config.model}:generateContent`;

    const parts: unknown[] = [{ text: config.prompt }];
    if (config.referenceImages) {
      for (const ref of config.referenceImages) {
        // Google REST API uses inlineData/mimeType (camelCase), NOT inline_data/mime_type.
        // Source: https://ai.google.dev/api/rest/v1beta/GenerateContentRequest (retrieved 2026-07-18)
        parts.push({ inlineData: { mimeType: ref.mimeType, data: ref.data } });
      }
    }

    const body = {
      contents: [{ parts }],
      generationConfig: { responseModalities: ['IMAGE', 'TEXT'] },
    };

    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': this.apiKey, // header, not query param
      },
      body: JSON.stringify(body),
    });

    if (!resp.ok) {
      const err = await resp.text();
      throw new Error(`Gemini API ${resp.status}: ${err.slice(0, 300)}`);
    }

    const data = await resp.json<GeminiGenerateContentResponse>();
    for (const candidate of data.candidates || []) {
      for (const part of candidate.content?.parts || []) {
        const inlineData = part.inlineData || part.inline_data; // accept both shapes
        if (inlineData?.data) {
          return {
            imageData: inlineData.data,
            mimeType: inlineData.mimeType || inlineData.mime_type || 'image/png',
            interactionId: data.id || null,
            model: config.model,
            prompt: config.prompt,
            generatedAt: new Date().toISOString(),
            thinking: null,
            isMock: false,
            provider: this.name,
            estimatedCost: null,
          };
        }
      }
    }
    throw new Error('No image in Gemini response');
  }

  async edit(instruction: string, source: { data: string; mimeType: string }, _previousInteractionId?: string | null): Promise<ImageGenerationResult> {
    // Multi-turn editing is NOT implemented in generateContent transport.
    // This uses image-as-reference approach: pass the source image as a reference
    // with the edit instruction as the prompt. This is single-turn, not multi-turn.
    return this.generate({
      model: this.defaultModel,
      prompt: instruction,
      referenceImages: [{ data: source.data, mimeType: source.mimeType, role: 'edit_source' }],
    });
  }
}

// ─── Transport Factory ───

export function createTransport(env: ProviderEnv = {}): ProviderTransport {
  const gemini = new GeminiGenerateContentTransport(env);
  if (gemini.isConfigured()) return gemini;
  return new MockTransport();
}

export function getModelDefaults(env: ProviderEnv = {}) {
  return {
    model: env.GEMINI_MODEL || DEFAULT_MODEL,
    aspectRatio: '16:9',
    imageSize: '1K',
    mimeType: 'image/png',
  };
}
