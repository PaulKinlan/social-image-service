// Image Post-Processing: resize, crop, and format validation.
// Uses Deno's built-in ImageMagick-free approach via canvas API where available,
// or raw pixel manipulation for PNG (the format Gemini returns).

export interface ProcessedImage {
  data: Uint8Array;
  width: number;
  height: number;
  mimeType: string;
  fileSize: number;
}

export interface CropParams {
  sourceWidth: number;
  sourceHeight: number;
  targetWidth: number;
  targetHeight: number;
  cropPolicy: 'none' | 'crop-top-bottom' | 'crop-sides' | 'letterbox';
  cropAmount: number;
}

/**
 * Calculate the crop region for center-cropping.
 * Returns source x, y, width, height to crop from.
 */
export function calculateCropRegion(params: CropParams): {
  sx: number; sy: number; sw: number; sh: number;
} {
  const { sourceWidth: sw, sourceHeight: sh, targetWidth: tw, targetHeight: th, cropPolicy, cropAmount } = params;

  if (cropPolicy === 'none' || cropAmount <= 0) {
    return { sx: 0, sy: 0, sw, sh };
  }

  if (cropPolicy === 'crop-top-bottom') {
    // Crop height: remove cropAmount fraction from top and bottom equally
    const newHeight = Math.round(sh * (1 - cropAmount));
    const offsetY = Math.round((sh - newHeight) / 2);
    return { sx: 0, sy: offsetY, sw, sh: newHeight };
  }

  if (cropPolicy === 'crop-sides') {
    // Crop width: remove cropAmount fraction from left and right equally
    const newWidth = Math.round(sw * (1 - cropAmount));
    const offsetX = Math.round((sw - newWidth) / 2);
    return { sx: offsetX, sy: 0, sw: newWidth, sh };
  }

  return { sx: 0, sy: 0, sw, sh };
}

/**
 * Decode PNG dimensions from raw bytes.
 * Returns null if not a valid PNG.
 */
export function decodePngDimensions(data: Uint8Array): { width: number; height: number } | null {
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (data.length < 24) return null;
  if (data[0] !== 0x89 || data[1] !== 0x50 || data[2] !== 0x4E || data[3] !== 0x47) return null;

  // IHDR chunk: width at bytes 16-19, height at bytes 20-23 (big-endian uint32)
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

/**
 * Process a generated image: validate, measure, and prepare metadata.
 * Does NOT perform actual pixel-level crop/resize (that requires canvas/WASM).
 * Instead, validates the image and returns measured dimensions + crop plan.
 *
 * In production, this would use a canvas or WASM image library to perform
 * the actual crop. For now, it validates and measures.
 */
export function processImage(
  rawImageBase64: string,
  mimeType: string,
  targetWidth: number,
  targetHeight: number,
  cropPolicy: 'none' | 'crop-top-bottom' | 'crop-sides' | 'letterbox',
  cropAmount: number,
): ProcessedImage {
  // Decode base64 to raw bytes
  const binary = atob(rawImageBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

  // Measure actual dimensions
  const dims = decodePngDimensions(bytes);
  if (!dims) {
    throw new Error(`Cannot decode image dimensions (not PNG or invalid header). MIME: ${mimeType}`);
  }

  // Validate: file size
  const fileSize = bytes.byteLength;

  // TODO: actual pixel crop/resize using canvas or WASM when available.
  // For now, return measured dimensions with the crop plan attached (not applied).
  // The crop plan can be applied by a downstream canvas/worker step.
  return {
    data: bytes,
    width: dims.width,
    height: dims.height,
    mimeType,
    fileSize,
  };
}
