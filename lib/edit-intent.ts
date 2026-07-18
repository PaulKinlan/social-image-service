// Natural-Language Edit Intent
// Paul can say what's wrong, change the intent, request an edit, or override the site style
// without using a graphics UI. Uses Gemini's multi-turn editing via previous_interaction_id.

import { generateImage, type ImageGenerationResult } from './gemini.ts';
import type { ImageArtifact } from './manifest.ts';

export interface EditIntent {
  /** The natural-language instruction from Paul (voice or text). */
  instruction: string;
  /** The artifact being edited. */
  artifactId: string;
  /** The previous interaction ID for multi-turn editing. */
  previousInteractionId: string | null;
  /** Timestamp. */
  appliedAt: string;
}

export interface EditResult {
  originalArtifactId: string;
  newArtifactId: string;
  result: ImageGenerationResult;
  intent: EditIntent;
}

/**
 * Apply a natural-language edit to an existing image.
 * Uses Gemini's multi-turn editing (previous_interaction_id) to refine
 * the image conversationally.
 *
 * Examples of what Paul can say:
 * - "make it darker"
 * - "use the header image as a background"
 * - "the title is too small, make it bigger"
 * - "change the accent color to green"
 * - "add a subtle gradient"
 * - "this feels too corporate, make it more personal"
 */
export async function applyEdit(
  intent: EditIntent,
  imageData: string, // base64 of current image
  mimeType: string,
): Promise<EditResult> {
  const result = await generateImage({
    prompt: intent.instruction,
    referenceImages: [{ data: imageData, mimeType }],
    aspectRatio: '16:9',
    imageSize: '1K',
    model: 'gemini-3.1-flash-image',
    previousInteractionId: intent.previousInteractionId,
  });

  return {
    originalArtifactId: intent.artifactId,
    newArtifactId: crypto.randomUUID(),
    result,
    intent,
  };
}

/**
 * Parse a free-text/voice instruction into a structured edit intent.
 * In production, this would use an LLM to parse intent.
 * For now, it's a pass-through with basic categorisation.
 */
export function parseInstruction(
  text: string,
  artifactId: string,
  previousInteractionId: string | null,
): EditIntent {
  return {
    instruction: text.trim(),
    artifactId,
    previousInteractionId,
    appliedAt: new Date().toISOString(),
  };
}

/**
 * Get a human-readable summary of all edits applied to an artifact.
 */
export function summarizeEdits(artifact: ImageArtifact): string {
  if (artifact.overrides.length === 0) return 'No edits applied.';
  const lines = artifact.overrides.map(
    (o, i) => `${i + 1}. "${o.intent}" (${o.appliedAt})`,
  );
  return `Edit history:\n${lines.join('\n')}`;
}
