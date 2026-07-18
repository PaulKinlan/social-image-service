// Natural-Language Edit Intent
// Uses the single provider transport for all editing. No bypass to gemini.ts.
import type { ProviderTransport, ImageGenerationResult } from './provider.ts';
import type { ImageArtifact } from './manifest.ts';

export interface EditIntent {
  instruction: string;
  artifactId: string;
  previousInteractionId: string | null;
  appliedAt: string;
}

export interface EditResult {
  originalArtifactId: string;
  newArtifactId: string;
  result: ImageGenerationResult;
  intent: EditIntent;
}

export async function applyEdit(
  transport: ProviderTransport,
  intent: EditIntent,
  imageData: string,
  mimeType: string,
): Promise<EditResult> {
  const result = await transport.edit(
    intent.instruction,
    { data: imageData, mimeType },
    intent.previousInteractionId,
  );

  return {
    originalArtifactId: intent.artifactId,
    newArtifactId: crypto.randomUUID(),
    result,
    intent,
  };
}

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

export function summarizeEdits(artifact: ImageArtifact): string {
  if (artifact.overrides.length === 0) return 'No edits applied.';
  return 'Edit history:\n' + artifact.overrides.map((o, i) => `${i + 1}. "${o.intent}" (${o.appliedAt})`).join('\n');
}
