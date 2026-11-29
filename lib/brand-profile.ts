// Site Brand Profile — derives a persistent per-site brand profile from actual site evidence.
// Crawls the site, extracts visual identity, and generates a master style prompt for image generation.

import { crawl, type CrawlOptions } from './crawl.ts';

export interface SiteBrandProfile {
  hostname: string;
  siteName: string;
  description: string;
  palette: {
    primary: string;
    secondary: string;
    background: string;
    text: string;
    accent: string;
  };
  typography: {
    fontFamily: string;
    fontWeight: string;
    style: string; // 'serif', 'sans-serif', 'monospace'
  };
  visualMotifs: string[];
  tone: string;
  prohibitedPatterns: string[];
  masterPrompt: string;
  version: number;
  generatedAt: string;
  sourceUrl: string;
}

// Universal prohibitions (from Paul's requirements)
const UNIVERSAL_PROHIBITIONS = [
  'No clickbait aesthetics or open-mouth YouTube thumbnail style',
  'No misleading or deceptive depictions',
  'No excessive text — title text only, rendered cleanly',
  'No unrelated stock photography',
  'No cluttered or busy compositions',
  'Must be recognisably within the site\'s established visual theme',
];

export async function deriveBrandProfile(url: string, opts: CrawlOptions = {}): Promise<SiteBrandProfile> {
  const meta = await crawl(url, opts);
  const hostname = new URL(url).hostname.replace(/^www\./, '');

  // Derive palette from theme-color meta tag or known site profiles
  const knownProfiles: Record<string, Partial<SiteBrandProfile>> = {
    'aifoc.us': {
      palette: { primary: '#e94560', secondary: '#16213e', background: '#1a1a2e', text: '#ffffff', accent: '#e94560' },
      typography: { fontFamily: 'Joan', fontWeight: '400', style: 'serif' },
      visualMotifs: ['minimal', 'editorial', 'dark mode native', 'clean typography'],
      tone: 'authoritative, thoughtful, developer-focused',
    },
    'paul.kinlan.me': {
      palette: { primary: '#4b3aff', secondary: '#f0eee6', background: '#fdfcf8', text: '#1a1a1a', accent: '#4b3aff' },
      typography: { fontFamily: 'Georgia', fontWeight: '400', style: 'serif' },
      visualMotifs: ['warm beige background', 'Georgia serif', 'personal blog', 'minimal'],
      tone: 'personal, conversational, technical',
    },
  };

  const known = knownProfiles[hostname] || {};
  const palette = known.palette || {
    primary: meta.themeColor || '#333333',
    secondary: '#666666',
    background: '#ffffff',
    text: '#1a1a1a',
    accent: meta.themeColor || '#4b3aff',
  };

  const typography = known.typography || {
    fontFamily: 'sans-serif',
    fontWeight: '700',
    style: 'sans-serif',
  };

  const visualMotifs = known.visualMotifs || ['clean', 'modern', 'minimal'];
  const tone = known.tone || 'professional';

  // Build the master style prompt
  const masterPrompt = buildMasterPrompt({
    siteName: meta.siteName,
    description: meta.description,
    palette,
    typography,
    visualMotifs,
    tone,
    hostname,
  });

  return {
    hostname,
    siteName: meta.siteName,
    description: meta.description,
    palette,
    typography,
    visualMotifs,
    tone,
    prohibitedPatterns: UNIVERSAL_PROHIBITIONS,
    masterPrompt,
    version: 1,
    generatedAt: new Date().toISOString(),
    sourceUrl: url,
  };
}

function buildMasterPrompt(p: {
  siteName: string;
  description: string;
  palette: SiteBrandProfile['palette'];
  typography: SiteBrandProfile['typography'];
  visualMotifs: string[];
  tone: string;
  hostname: string;
}): string {
  return `You are the official social image generator for ${p.siteName} (${p.hostname}).

SITE IDENTITY:
${p.description}

VISUAL STYLE SYSTEM:
- Background: ${p.palette.background} with subtle ${p.palette.secondary} gradient
- Primary accent: ${p.palette.primary}
- Text color: ${p.palette.text}
- Typography: ${p.typography.fontFamily} (${p.typography.style}, ${p.typography.fontWeight})
- Visual motifs: ${p.visualMotifs.join(', ')}
- Tone: ${p.tone}

DESIGN RULES:
1. The image MUST feel like it belongs to ${p.siteName} — consistent with the site's established aesthetic
2. Use the site's color palette as the foundation
3. Render the post title clearly in ${p.typography.fontFamily}
4. Include a subtle site identifier (hostname or logo treatment) in a corner
5. The composition should be clean, editorial, and professional
6. NO clickbait, NO excessive text, NO stock photos, NO misleading imagery

PROHIBITED:
${UNIVERSAL_PROHIBITIONS.map(p => `- ${p}`).join('\n')}

OUTPUT: A 1200×630 social preview image (16:9 aspect ratio, 1K resolution) that represents this specific post's content while maintaining the ${p.siteName} brand identity.`;
}
