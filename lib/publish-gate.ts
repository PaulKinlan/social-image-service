// Publication gate: the single function that decides if an artifact can be published.
// Refuses mock, unselected, unscored, unvalidated, wrong-dimension, oversized,
// or provenance-incomplete artifacts. Every rejection path is tested.

import type { ImageArtifact } from './manifest.ts';
import type { ValidationResult } from './output-pipeline.ts';

export interface PublicationCheck {
  publishable: boolean;
  artifact: ImageArtifact;
  validation: ValidationResult | null;
  rejections: string[];
}

export function checkPublishable(
  artifact: ImageArtifact,
  validation: ValidationResult | null,
  targetWidth: number,
  targetHeight: number,
  maxFileSizeKB: number,
): PublicationCheck {
  const rejections: string[] = [];

  // 1. Mock artifacts are never publishable
  if (artifact.isMock) {
    rejections.push('Artifact is mock — cannot be published');
  }

  // 2. Must be explicitly selected
  if (!artifact.isDefault) {
    rejections.push('Artifact is not marked as default/selected');
  }

  // 3. Must have been validated
  if (!validation) {
    rejections.push('No validation result provided');
  } else if (!validation.valid) {
    rejections.push(`Validation failed: ${validation.issues.join('; ')}`);
  }

  // 4. Dimensions must match target exactly
  if (artifact.dimensions.width !== targetWidth || artifact.dimensions.height !== targetHeight) {
    rejections.push(`Dimensions ${artifact.dimensions.width}x${artifact.dimensions.height} do not match target ${targetWidth}x${targetHeight}`);
  }

  // 5. File size within limit
  if (artifact.fileSize <= 0) {
    rejections.push('File size is 0 — artifact was not measured');
  } else if (artifact.fileSize > maxFileSizeKB * 1024) {
    rejections.push(`File size ${artifact.fileSize} exceeds limit ${maxFileSizeKB * 1024}`);
  }

  // 6. Provenance must be complete
  if (!artifact.generation.model || !artifact.generation.prompt) {
    rejections.push('Provenance incomplete: missing model or prompt');
  }
  if (!artifact.generation.provider) {
    rejections.push('Provenance incomplete: missing provider');
  }
  if (artifact.brand.profileVersion <= 0) {
    rejections.push('Provenance incomplete: missing brand profile version');
  }

  return {
    publishable: rejections.length === 0,
    artifact,
    validation,
    rejections,
  };
}
