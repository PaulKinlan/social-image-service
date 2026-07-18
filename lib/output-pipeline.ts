// Social Output Pipeline
// Defines how generated images are post-processed to exact social media specs.
// Post-processing (resize/crop/letterbox) is acceptable; template rendering is NOT the creative engine.

// ─── Target Dimensions ──────────────────────────────────────────

export interface SocialOutputSpec {
  name: string;
  width: number;
  height: number;
  aspectRatio: string; // exact string
  format: 'png' | 'jpeg' | 'webp';
  maxFileSizeKB: number;
  /** Safe zone margins (percent of width/height) where text must be readable. */
  safeZone: { top: number; right: number; bottom: number; left: number };
}

export const OUTPUT_SPECS: Record<string, SocialOutputSpec> = {
  // Primary OG image spec — used by all social platforms
  'og-default': {
    name: 'OpenGraph Default (1200×630)',
    width: 1200,
    height: 630,
    aspectRatio: '1.91:1',
    format: 'png',
    maxFileSizeKB: 300, // Twitter/X limit is ~5MB; keep small for fast crawl
    safeZone: { top: 0.08, right: 0.06, bottom: 0.08, left: 0.06 },
  },
  // Twitter/X specific
  'twitter-large': {
    name: 'Twitter/X Summary Large Image',
    width: 1200,
    height: 600,
    aspectRatio: '2:1',
    format: 'jpeg',
    maxFileSizeKB: 500,
    safeZone: { top: 0.1, right: 0.08, bottom: 0.1, left: 0.08 },
  },
  // Square variant
  'square': {
    name: 'Square (1080×1080)',
    width: 1080,
    height: 1080,
    aspectRatio: '1:1',
    format: 'png',
    maxFileSizeKB: 500,
    safeZone: { top: 0.05, right: 0.05, bottom: 0.05, left: 0.05 },
  },
};

// ─── Generation vs Output Ratio Mapping ─────────────────────────

/**
 * Gemini supports these aspect ratios (from ai.google.dev, retrieved 2026-07-18):
 * NB2 Lite: 1:1, 3:2, 2:3, 3:4, 4:3, 4:5, 5:4, 9:16, 16:9, 21:9
 * NB2/Pro: 1K/2K/4K at standard ratios
 *
 * Our target OG image is 1.91:1 (1200×630). The closest Gemini-supported ratio is 16:9 (1.78:1).
 * Strategy: generate at 16:9, then crop top/bottom to reach 1.91:1.
 */

export function getGenerationRatio(outputSpec: SocialOutputSpec): {
  generationRatio: string;
  cropPolicy: 'none' | 'crop-top-bottom' | 'crop-sides' | 'letterbox';
  cropAmount: number;
} {
  const targetRatio = outputSpec.width / outputSpec.height;
  const genRatio = 16 / 9; // 1.7778

  if (targetRatio > genRatio) {
    // Target is WIDER than 16:9. We need to remove height from the source
    // to make it proportionally wider. Crop top and bottom.
    // Example: 1200x630 = 1.9048 > 1.7778
    // cropAmount = 1 - (genRatio / targetRatio)
    const cropFraction = 1 - (genRatio / targetRatio);
    return { generationRatio: '16:9', cropPolicy: 'crop-top-bottom', cropAmount: cropFraction };
  }

  if (targetRatio < genRatio) {
    // Target is NARROWER than 16:9. Crop left and right.
    // Example: 1080x1080 = 1.0 < 1.7778
    // cropAmount = 1 - (targetRatio / genRatio)
    const cropFraction = 1 - (targetRatio / genRatio);
    return { generationRatio: '16:9', cropPolicy: 'crop-sides', cropAmount: cropFraction };
  }

  return { generationRatio: '16:9', cropPolicy: 'none', cropAmount: 0 };
}

// ─── Text Reliability Policy ────────────────────────────────────

export interface TextPolicy {
  /** Whether to ask Gemini to embed text in the image. */
  embedTextInGeneration: boolean;
  /** Whether to overlay text deterministically as post-processing. */
  deterministicTextOverlay: boolean;
  /** What text to include. */
  textElements: ('title' | 'siteName' | 'author' | 'date')[];
  /** Max title length for overlay (chars). */
  maxTitleLength: number;
  /** Validation: what to do if Gemini-generated text is illegible. */
  onIllegibleText: 'regenerate' | 'overlay' | 'accept';
}

export const DEFAULT_TEXT_POLICY: TextPolicy = {
  // Let Gemini attempt text — it's good at it (Gemini 3 models have advanced text rendering)
  embedTextInGeneration: true,
  // If Gemini's text fails, overlay deterministically as post-processing
  deterministicTextOverlay: true,
  textElements: ['title', 'siteName'],
  maxTitleLength: 80,
  // If text is illegible after 2 attempts, overlay it deterministically
  onIllegibleText: 'overlay',
};

/**
 * Validate text legibility in a generated image.
 * In production, this would use OCR or visual analysis.
 * For now, it's a placeholder that always returns "unknown".
 */
export function validateTextLegibility(_imageData: string): 'legible' | 'illegible' | 'unknown' {
  // TODO: implement OCR-based validation
  return 'unknown';
}

// ─── Validation ─────────────────────────────────────────────────

export interface ValidationResult {
  valid: boolean;
  dimensions: { width: number; height: number };
  fileSize: number;
  format: string;
  isMock: boolean;
  issues: string[];
}

export function validateArtifact(
  imageData: string,
  result: { isMock: boolean; mimeType: string },
  targetSpec: SocialOutputSpec,
): ValidationResult {
  const issues: string[] = [];

  // Fail closed on mock
  if (result.isMock) {
    issues.push('MOCK ARTIFACT — cannot be published');
    return { valid: false, dimensions: { width: 0, height: 0 }, fileSize: 0, format: result.mimeType, isMock: true, issues };
  }

  // MIME check against target spec format
  const expectedMime = `image/${targetSpec.format}`;
  if (result.mimeType !== expectedMime) {
    issues.push(`MIME ${result.mimeType} does not match target ${expectedMime}`);
  }

  // Decode base64 safely
  let bytes: string;
  try {
    bytes = atob(imageData);
  } catch {
    issues.push('Invalid base64 data');
    return { valid: false, dimensions: { width: 0, height: 0 }, fileSize: 0, format: result.mimeType, isMock: false, issues };
  }

  if (bytes.length < 24) {
    issues.push('Image data too short to contain valid headers');
    return { valid: false, dimensions: { width: 0, height: 0 }, fileSize: 0, format: result.mimeType, isMock: false, issues };
  }

  let width = 0, height = 0;
  if (bytes.slice(0, 4) === '\x89PNG') {
    width = (bytes.charCodeAt(16) << 24) | (bytes.charCodeAt(17) << 16) | (bytes.charCodeAt(18) << 8) | bytes.charCodeAt(19);
    height = (bytes.charCodeAt(20) << 24) | (bytes.charCodeAt(21) << 16) | (bytes.charCodeAt(22) << 8) | bytes.charCodeAt(23);
  } else if (bytes.slice(0, 3) === '\xff\xd8\xff') {
    issues.push('JPEG dimension parsing not implemented — cannot validate');
    return { valid: false, dimensions: { width: 0, height: 0 }, fileSize: 0, format: result.mimeType, isMock: false, issues };
  } else {
    issues.push('Unknown image format — cannot validate dimensions');
    return { valid: false, dimensions: { width: 0, height: 0 }, fileSize: 0, format: result.mimeType, isMock: false, issues };
  }

  if (width <= 0 || height <= 0) {
    issues.push(`Invalid dimensions: ${width}x${height}`);
  }

  // Require exact target dimensions after post-processing
  if (width !== targetSpec.width) {
    issues.push(`Width ${width} does not match target ${targetSpec.width}`);
  }
  if (height !== targetSpec.height) {
    issues.push(`Height ${height} does not match target ${targetSpec.height}`);
  }

  const fileSizeKB = Math.ceil((imageData.length * 3) / 4 / 1024);
  if (fileSizeKB > targetSpec.maxFileSizeKB) {
    issues.push(`File size ~${fileSizeKB}KB exceeds ${targetSpec.maxFileSizeKB}KB limit`);
  }

  return {
    valid: issues.length === 0,
    dimensions: { width, height },
    fileSize: fileSizeKB * 1024,
    format: result.mimeType,
    isMock: false,
    issues,
  };
}
