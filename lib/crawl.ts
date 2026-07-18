// URL crawler — SSRF-safe fetch + metadata extraction
// Only allows registered/allowlisted domains.

export interface PageMetadata {
  url: string;
  title: string;
  description: string;
  siteName: string;
  author: string;
  publishedDate: string | null;
  ogImage: string | null;
  firstParagraph: string | null;
  themeColor: string | null;
}

const ALLOWED_DOMAINS = new Set([
  'aifoc.us',
  'paul.kinlan.me',
  'localhost',
]);

export function isAllowed(url: string): boolean {
  try {
    const parsed = new URL(url);
    return ALLOWED_DOMAINS.has(parsed.hostname) ||
      [...ALLOWED_DOMAINS].some(d => parsed.hostname.endsWith('.' + d));
  } catch {
    return false;
  }
}

export async function crawl(url: string): Promise<PageMetadata> {
  if (!isAllowed(url)) {
    throw new Error(`Domain not allowlisted: ${url}`);
  }

  const resp = await fetch(url, {
    headers: { 'User-Agent': 'SocialImageService/1.0 (crawler)' },
    redirect: 'follow',
  });

  if (!resp.ok) {
    throw new Error(`Fetch failed: ${resp.status} ${url}`);
  }

  const html = await resp.text();
  return extractMetadata(url, html);
}

function getMeta(html: string, property: string): string | null {
  // Try property= and name= variants
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${escapeRegex(property)}["'][^>]+content=["']([^"']*)["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escapeRegex(property)}["']`, 'i'),
  ];
  for (const p of patterns) {
    const m = html.match(p);
    if (m) return decodeEntities(m[1].trim());
  }
  return null;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function extractMetadata(url: string, html: string): PageMetadata {
  // Title
  const titleMatch = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  const title = getMeta(html, 'og:title') ||
    (titleMatch ? decodeEntities(titleMatch[1].trim()) : 'Untitled');

  // Description
  const description = getMeta(html, 'og:description') ||
    getMeta(html, 'description') ||
    getMeta(html, 'twitter:description') ||
    '';

  // Site name
  const siteName = getMeta(html, 'og:site_name') ||
    new URL(url).hostname.replace(/^www\./, '');

  // Author
  const author = getMeta(html, 'article:author') ||
    getMeta(html, 'author') ||
    '';

  // Published date
  const publishedDate = getMeta(html, 'article:published_time') ||
    getMeta(html, 'datePublished') ||
    null;

  // OG image
  const ogImage = getMeta(html, 'og:image') ||
    getMeta(html, 'twitter:image') ||
    null;

  // First paragraph (rough extraction)
  const paraMatch = html.match(/<p[^>]*>([^<]{50,})<\/p>/i);
  const firstParagraph = paraMatch ? decodeEntities(paraMatch[1].trim()) : null;

  // Theme color
  const themeColor = getMeta(html, 'theme-color');

  return {
    url,
    title: title.slice(0, 200),
    description: description.slice(0, 300),
    siteName,
    author,
    publishedDate,
    ogImage,
    firstParagraph,
    themeColor,
  };
}
