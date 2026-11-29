// FALLBACK IMAGE RENDERER — deterministic SVG generation + resvg (SVG→PNG)
// This is NOT the primary image generation system. It is a fallback for when
// Gemini/Nano Banana image generation fails, and for status/error cards.
// The primary system uses Gemini image generation (lib/provider.ts).
// Runs on Cloudflare Workers via @resvg/resvg-wasm with the bundled Inter font.
//
// Generates branded social preview images (1200×630) as a safe fallback.

import { Resvg, initWasm } from '@resvg/resvg-wasm';
// Wrangler bundles `.wasm` imports as a compiled WebAssembly.Module (CompiledWasm rule).
import resvgWasm from '@resvg/resvg-wasm/index_bg.wasm';
// Bundled Inter font bytes (wrangler "Data" module rule → ArrayBuffer).
import interFont from './inter.ttf';

const FONT_FAMILY = 'Inter';
let wasmReady: Promise<void> | null = null;

/** Initialise resvg once per isolate; concurrent callers share the same promise. */
function ensureWasm(): Promise<void> {
  if (!wasmReady) {
    wasmReady = initWasm(resvgWasm).catch((err: unknown) => {
      // "Already initialized" is benign (e.g. hot reload); anything else must be retried.
      if (err instanceof Error && /already/i.test(err.message)) return;
      wasmReady = null;
      throw err;
    });
  }
  return wasmReady;
}

let fontBytes: Uint8Array | null = null;
function getFontBytes(): Uint8Array {
  fontBytes ??= new Uint8Array(interFont);
  return fontBytes;
}

export interface BrandConfig {
  siteName: string;
  bgGradient: [string, string];
  accentColor: string;
  textColor: string;
  logoText: string;
  fontFamily: string;
}

export const BRANDS: Record<string, BrandConfig> = {
  'aifoc.us': {
    siteName: 'AI Focus',
    bgGradient: ['#1a1a2e', '#16213e'],
    accentColor: '#e94560',
    textColor: '#ffffff',
    logoText: 'aifoc.us',
    fontFamily: 'Inter, sans-serif',
  },
  'paul.kinlan.me': {
    siteName: 'Paul Kinlan',
    bgGradient: ['#fdfcf8', '#f0eee6'],
    accentColor: '#4b3aff',
    textColor: '#1a1a1a',
    logoText: 'paul.kinlan.me',
    fontFamily: 'Georgia, serif',
  },
  'default': {
    siteName: '',
    bgGradient: ['#1a1a2e', '#16213e'],
    accentColor: '#e94560',
    textColor: '#ffffff',
    logoText: '',
    fontFamily: 'sans-serif',
  },
};

export function getBrand(hostname: string): BrandConfig {
  return BRANDS[hostname] || BRANDS['default'];
}

export interface RenderOptions {
  width?: number;
  height?: number;
  brand?: BrandConfig;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function wrapText(text: string, maxChars: number): string[] {
  const words = text.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if ((current + ' ' + word).trim().length > maxChars) {
      if (current) lines.push(current.trim());
      current = word;
    } else {
      current += ' ' + word;
    }
  }
  if (current) lines.push(current.trim());
  return lines;
}

export async function renderImage(
  title: string,
  description: string,
  siteName: string,
  options: RenderOptions = {},
): Promise<Uint8Array> {
  const width = options.width || 1200;
  const height = options.height || 630;
  const brand = options.brand || BRANDS['default'];

  await ensureWasm();

  // Calculate title layout
  const fontSize = title.length > 80 ? 36 : title.length > 50 ? 44 : 52;
  const maxChars = title.length > 80 ? 38 : title.length > 50 ? 32 : 28;
  const titleLines = wrapText(title, maxChars).slice(0, 4); // Max 4 lines
  const titleY = 180;
  const lineHeight = fontSize * 1.3;

  // Build SVG
  const logo = brand.logoText || siteName;
  const descLines = description ? wrapText(description.slice(0, 150), 55).slice(0, 2) : [];
  const descStartY = titleY + titleLines.length * lineHeight + 20;

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" style="stop-color:${brand.bgGradient[0]}"/>
      <stop offset="100%" style="stop-color:${brand.bgGradient[1]}"/>
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#bg)"/>`;

  // Logo/header
  svg += `
  <circle cx="60" cy="60" r="8" fill="${brand.accentColor}"/>
  <text x="80" y="66" font-family="${brand.fontFamily}" font-size="24" font-weight="700" fill="${brand.accentColor}">${escapeXml(logo)}</text>`;

  // Title
  for (let i = 0; i < titleLines.length; i++) {
    svg += `\n  <text x="60" y="${titleY + i * lineHeight}" font-family="${brand.fontFamily}" font-size="${fontSize}" font-weight="700" fill="${brand.textColor}">${escapeXml(titleLines[i])}</text>`;
  }

  // Description
  for (let i = 0; i < descLines.length; i++) {
    svg += `\n  <text x="60" y="${descStartY + i * 36}" font-family="${brand.fontFamily}" font-size="26" fill="${brand.textColor}" opacity="0.7">${escapeXml(descLines[i])}</text>`;
  }

  // Footer
  svg += `\n  <text x="60" y="${height - 40}" font-family="${brand.fontFamily}" font-size="22" fill="${brand.textColor}" opacity="0.5">${escapeXml(siteName)}</text>`;

  svg += `\n</svg>`;

  // SVG → PNG
  // No system fonts exist on Workers: every family resolves to the bundled Inter font.
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: {
      loadSystemFonts: false,
      fontBuffers: [getFontBytes()],
      defaultFontFamily: FONT_FAMILY,
      sansSerifFamily: FONT_FAMILY,
      serifFamily: FONT_FAMILY,
    },
  });
  try {
    const rendered = resvg.render();
    try {
      return rendered.asPng();
    } finally {
      rendered.free();
    }
  } finally {
    resvg.free();
  }
}
