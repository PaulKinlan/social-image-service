// Gemini Image Generation Adapter
// Interfaces with the Gemini Interactions API for Nano Banana image generation.
// Supports mock mode (no credential) and real mode (credential via env var).
// NEVER logs, prints, or commits the API key.

export type GeminiModel = 'gemini-3.1-flash-image' | 'gemini-3.1-flash-lite-image' | 'gemini-3-pro-image';

export interface ImageGenerationRequest {
  prompt: string;
  referenceImages?: { data: string; mimeType: string }[]; // base64-encoded
  aspectRatio?: string; // '16:9', '1:1', '4:3', etc.
  imageSize?: '512px' | '1K' | '2K' | '4K';
  model?: GeminiModel;
  previousInteractionId?: string; // for multi-turn editing
  thinkingLevel?: 'minimal' | 'high';
}

export interface ImageGenerationResult {
  imageData: string; // base64-encoded PNG/JPEG
  mimeType: string;
  interactionId: string | null;
  model: string;
  prompt: string;
  generatedAt: string;
  thinking?: string; // model's reasoning (if available)
}

function getApiKey(): string | null {
  // Load from environment ONLY. Never print, log, or store.
  return Deno.env.get('GEMINI_API_KEY') || null;
}

export function isConfigured(): boolean {
  if (Deno.env.get('GEMINI_MOCK') === 'true') return false; // force mock mode for testing
  return getApiKey() !== null;
}

export async function generateImage(req: ImageGenerationRequest): Promise<ImageGenerationResult> {
  const apiKey = getApiKey();

  if (!apiKey || Deno.env.get('GEMINI_MOCK') === 'true') {
    return mockGeneration(req);
  }

  // Real API call via Gemini Interactions API
  const model = req.model || 'gemini-3.1-flash-image';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  const input: unknown[] = [{ text: req.prompt }];
  if (req.referenceImages) {
    for (const img of req.referenceImages) {
      input.push({
        inline_data: { mime_type: img.mimeType, data: img.data },
      });
    }
  }

  const body = {
    contents: [{ parts: input }],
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
    const error = await resp.text();
    throw new Error(`Gemini API error ${resp.status}: ${error.slice(0, 200)}`);
  }

  const data = await resp.json();

  // Extract image from response
  const candidates = data.candidates || [];
  for (const candidate of candidates) {
    const parts = candidate.content?.parts || [];
    for (const part of parts) {
      if (part.inline_data?.data) {
        return {
          imageData: part.inline_data.data,
          mimeType: part.inline_data.mime_type || 'image/png',
          interactionId: data.id || null,
          model,
          prompt: req.prompt,
          generatedAt: new Date().toISOString(),
        };
      }
    }
  }

  throw new Error('No image in Gemini response');
}

// Mock mode — generates a placeholder response when no credential is available
async function mockGeneration(req: ImageGenerationRequest): Promise<ImageGenerationResult> {
  console.log('[gemini] MOCK MODE — no GEMINI_API_KEY set. Would generate with:');
  console.log(`  Model: ${req.model || 'gemini-3.1-flash-image'}`);
  console.log(`  Aspect: ${req.aspectRatio || 'default'}`);
  console.log(`  Size: ${req.imageSize || '1K'}`);
  console.log(`  Prompt: ${req.prompt.slice(0, 100)}...`);
  console.log(`  Reference images: ${req.referenceImages?.length || 0}`);

  // Return a 1x1 transparent pixel as placeholder
  const PLACEHOLDER = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  return {
    imageData: PLACEHOLDER,
    mimeType: 'image/png',
    interactionId: 'mock-' + Date.now(),
    model: req.model || 'gemini-3.1-flash-image',
    prompt: req.prompt,
    generatedAt: new Date().toISOString(),
    thinking: 'MOCK: No credential available. Set GEMINI_API_KEY env var to enable real generation.',
  };
}
