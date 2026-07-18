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

  // If target is wider than 16:9, crop sides (rare)
  if (targetRatio > genRatio) {
    const cropFraction = (targetRatio - genRatio) / targetRatio;
    return { generationRatio: '16:9', cropPolicy: 'crop-sides', cropAmount: cropFraction };
  }

  // If target is narrower than 16:9 (our case: 1200/630 = 1.9048 > 1.7778)
  // Wait: 1.9048 > 1.7778 means target is WIDER, so crop sides
  // Let me recalculate:
  // 16:9 = 1.7778. Target 1200:630 = 1.9048.
  // 1.9048 > 1.7778 → target is wider → need to crop top/bottom of a 16:9 image
  // to make it wider, OR crop sides... no.
  // A wider target from a narrower source means we need to CROP the source's
  // height (top/bottom) to match. The formula for vertical crop is:
  // cropAmount = 1 - (genRatio / targetRatio)
  // = 1 - (1.7778 / 1.9048) = 1 - 0.9333 = 0.0667 = 6.7%
  // This means crop 6.7% of the height (3.35% top + 3.35% bottom)
  if (targetRatio > genRatio) {
    const cropFraction = 1 - (genRatio / targetRatio);
    return { generationRatio: '16:9', cropPolicy: 'crop-top-bottom', cropAmount: cropFraction };
  }

  // If target is narrower than gen ratio, crop sides
  if (targetRatio < genRatio) {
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

  // Decode image dimensions from base64
  const bytes = atob(imageData);
  let width = 0, height = 0;
  if (bytes.length < 24) {
    issues.push('Image data too short to contain valid headers');
    return { valid: false, dimensions: { width: 0, height: 0 }, fileSize: 0, format: result.mimeType, isMock: false, issues };
  }
  if (bytes.slice(0, 4) === '\x89PNG') {
    width = (bytes.charCodeAt(16) << 24) | (bytes.charCodeAt(17) << 16) | (bytes.charCodeAt(18) << 8) | bytes.charCodeAt(19);
    height = (bytes.charCodeAt(20) << 24) | (bytes.charCodeAt(21) << 16) | (bytes.charCodeAt(22) << 8) | bytes.charCodeAt(23);
  } else if (bytes.slice(0, 3) === '\xff\xd8\xff') {
    // JPEG — minimal header parsing (skip to SOF marker)
    issues.push('JPEG dimension parsing not implemented — cannot validate');
    return { valid: false, dimensions: { width: 0, height: 0 }, fileSize: 0, format: result.mimeType, isMock: false, issues };
  } else {
    issues.push('Unknown image format — cannot validate dimensions');
    return { valid: false, dimensions: { width: 0, height: 0 }, fileSize: 0, format: result.mimeType, isMock: false, issues };
  }

  if (width <= 0 || height <= 0) {
    issues.push(`Invalid dimensions: ${width}x${height}`);
  }

  // MIME check
  if (!result.mimeType.startsWith('image/')) {
    issues.push(`Wrong MIME type: ${result.mimeType}`);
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
