// Fallback renderer tests: @resvg/resvg-wasm SVG→PNG with the bundled Inter font.
import { describe, expect, it } from 'vitest';
import { BRANDS, getBrand, renderImage } from '../lib/render.ts';
import { decodePngDimensions } from '../lib/post-process.ts';
import { validateArtifact, OUTPUT_SPECS } from '../lib/output-pipeline.ts';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

describe('renderImage', () => {
  it('produces a valid 1200x630 PNG that passes the og-default validator', async () => {
    const png = await renderImage('Hello Workers', 'Rendered with resvg-wasm', 'aifoc.us', { brand: getBrand('aifoc.us') });
    expect(decodePngDimensions(png)).toEqual({ width: 1200, height: 630 });
    const result = validateArtifact(toBase64(png), { isMock: false, mimeType: 'image/png' }, OUTPUT_SPECS['og-default']);
    expect(result.issues.filter((i) => /Width|Height|MIME/.test(i))).toEqual([]);
  });

  it('actually rasterises text glyphs using the bundled font', async () => {
    const brand = BRANDS['default'];
    const blank = await renderImage('', '', '', { brand });
    const withText = await renderImage(
      'A fairly long title that wraps across multiple lines of the card',
      'Description text that should also be drawn',
      'example.site',
      { brand },
    );
    // Glyph pixels add entropy, so the compressed PNG must be noticeably larger.
    expect(withText.byteLength).toBeGreaterThan(blank.byteLength + 2000);
  });

  it('escapes XML-significant characters in titles', async () => {
    const png = await renderImage('<script>&"\'</script>', '', 'x', {});
    expect(decodePngDimensions(png)).toEqual({ width: 1200, height: 630 });
  });

  it('supports custom dimensions and concurrent first-use initialisation', async () => {
    const [a, b] = await Promise.all([
      renderImage('Square', '', 's', { width: 1080, height: 1080 }),
      renderImage('Square 2', '', 's', { width: 1080, height: 1080 }),
    ]);
    expect(decodePngDimensions(a)).toEqual({ width: 1080, height: 1080 });
    expect(decodePngDimensions(b)).toEqual({ width: 1080, height: 1080 });
  });

  it('getBrand falls back to the default brand', () => {
    expect(getBrand('paul.kinlan.me').accentColor).toBe('#4b3aff');
    expect(getBrand('unknown.example')).toBe(BRANDS['default']);
  });
});
