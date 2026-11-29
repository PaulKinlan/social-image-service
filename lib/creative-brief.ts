// Post Creative Brief — generates a creative prompt for an individual post's social image.
// Combines the site brand profile with post-specific content analysis.

import type { SiteBrandProfile } from './brand-profile.ts';
import { crawl, type CrawlOptions, type PageMetadata } from './crawl.ts';

export interface PostCreativeBrief {
  postUrl: string;
  postTitle: string;
  postDescription: string;
  postDate: string | null;
  postAuthor: string;
  siteBrand: SiteBrandProfile;
  creativePrompt: string;
  variants: { name: string; prompt: string; rationale: string }[];
  generatedAt: string;
}

export async function generateCreativeBrief(
  postUrl: string,
  brand: SiteBrandProfile,
  opts: CrawlOptions = {},
): Promise<PostCreativeBrief> {
  const meta = await crawl(postUrl, opts);

  const creativePrompt = buildCreativePrompt(meta, brand);
  const variants = generateVariants(meta, brand);

  return {
    postUrl,
    postTitle: meta.title,
    postDescription: meta.description,
    postDate: meta.publishedDate,
    postAuthor: meta.author,
    siteBrand: brand,
    creativePrompt,
    variants,
    generatedAt: new Date().toISOString(),
  };
}

function buildCreativePrompt(meta: PageMetadata, brand: SiteBrandProfile): string {
  return `${brand.masterPrompt}

POST DETAILS:
Title: "${meta.title}"
${meta.description ? `Summary: ${meta.description.slice(0, 200)}` : ''}
${meta.publishedDate ? `Published: ${meta.publishedDate}` : ''}
${meta.author ? `Author: ${meta.author}` : ''}

TASK: Generate a social preview image for this specific post. The image should:
1. Feature the post title "${meta.title}" as the primary text element
2. Use visual elements that relate to the post's topic
3. Maintain the ${brand.siteName} brand identity (colors, typography, style)
4. Be visually compelling without being clickbait
5. Work well at 1200×630 pixels when displayed as a social card`;
}

function generateVariants(meta: PageMetadata, brand: SiteBrandProfile): { name: string; prompt: string; rationale: string }[] {
  return [
    {
      name: 'editorial-clean',
      prompt: `Create a clean, editorial-style social card. Solid ${brand.palette.background} background. Post title "${meta.title}" in ${brand.typography.fontFamily}, large and centered. A thin ${brand.palette.accent} accent line or shape. Site name "${brand.siteName}" small in the bottom corner. Minimal, professional, no photographic elements.`,
      rationale: 'Safe, clean, always-appropriate editorial style that matches the site aesthetic.',
    },
    {
      name: 'conceptual',
      prompt: `Create a conceptual social card that visualizes the core idea of "${meta.title}". Use abstract geometric or illustrative elements in ${brand.palette.primary} and ${brand.palette.accent} on a ${brand.palette.background} background. Include the title text in ${brand.typography.fontFamily}. The visual should hint at the topic without being literal.`,
      rationale: 'More visually engaging — uses abstract imagery to represent the post concept.',
    },
    {
      name: 'text-forward',
      prompt: `Create a typographic social card. Large, bold post title "${meta.title}" dominates the composition in ${brand.typography.fontFamily}. Use ${brand.palette.accent} as a background accent or text color on ${brand.palette.background}. Minimal decorative elements — let the typography be the hero. Site name "${brand.siteName}" in a corner.`,
      rationale: 'Strong typography focus — works well for opinion/essay posts.',
    },
  ];
}
