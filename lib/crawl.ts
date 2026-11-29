// URL crawler — SSRF-safe fetch + metadata extraction.
//
// Defence in depth (Cloudflare Workers runtime):
//  1. Only http(s) URLs without embedded credentials are accepted.
//  2. The hostname must be on the explicit domain allowlist (or a subdomain of it).
//  3. IP-literal hosts (IPv4, IPv6, decimal/hex/octal encodings) are always rejected,
//     so private / loopback / link-local / metadata ranges can never be targeted directly.
//  4. Only default ports are allowed for public targets.
//  5. Redirects are followed manually (max 5 hops) and every hop is re-validated.
//  6. Responses are time-limited and size-capped while streaming (no unbounded buffering).
//  7. `localhost` targets are only permitted when explicitly enabled for local development.
// Allowlisted names resolving to private addresses are not reachable either: Workers
// subrequests egress via Cloudflare's network, which cannot route to RFC 1918 space.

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

export interface CrawlOptions {
  /** Permit `localhost` targets (local development only). Defaults to false. */
  allowLocalhost?: boolean;
  /** Maximum response body size in bytes. Defaults to 2 MiB. */
  maxBytes?: number;
  /** Request timeout in milliseconds. Defaults to 10 s. */
  timeoutMs?: number;
  /** Maximum redirect hops to follow. Defaults to 5. */
  maxRedirects?: number;
}

export const ALLOWED_DOMAINS: ReadonlySet<string> = new Set([
  'aifoc.us',
  'paul.kinlan.me',
]);

const LOCALHOST_NAMES = new Set(['localhost']);
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_REDIRECTS = 5;

/** True when the hostname is an IP literal in any common encoding. */
export function isIpLiteral(hostname: string): boolean {
  const h = hostname.toLowerCase();
  // IPv6 literal (URL.hostname keeps the brackets).
  if (h.startsWith('[') || h.includes(':')) return true;
  // Dotted IPv4 / shorthand / decimal / hex / octal forms, e.g. 127.1, 2130706433, 0x7f000001.
  if (/^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+)){0,3}\.?$/.test(h)) return true;
  return false;
}

function hostAllowed(hostname: string, allowLocalhost: boolean): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  if (LOCALHOST_NAMES.has(h)) return allowLocalhost;
  if (isIpLiteral(h)) return false;
  if (ALLOWED_DOMAINS.has(h)) return true;
  for (const d of ALLOWED_DOMAINS) {
    if (h.endsWith('.' + d)) return true;
  }
  return false;
}

export function isAllowed(url: string, opts: CrawlOptions = {}): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  if (parsed.username || parsed.password) return false;
  const allowLocalhost = opts.allowLocalhost === true;
  if (!hostAllowed(parsed.hostname, allowLocalhost)) return false;
  const isLocal = LOCALHOST_NAMES.has(parsed.hostname.toLowerCase());
  // Public targets: default ports only.
  if (!isLocal && parsed.port !== '') return false;
  return true;
}

/** Fetch an allowlisted URL, re-validating each redirect hop. */
export async function safeFetch(url: string, opts: CrawlOptions = {}): Promise<Response> {
  const maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  let current = url;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!isAllowed(current, opts)) {
      throw new Error(`Domain not allowlisted: ${current}`);
    }
    const resp = await fetch(current, {
      headers: { 'User-Agent': 'SocialImageService/1.0 (crawler)', Accept: 'text/html,application/xhtml+xml' },
      redirect: 'manual',
      signal,
    });
    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('Location');
      await resp.body?.cancel();
      if (!location) throw new Error(`Redirect without Location: ${current}`);
      current = new URL(location, current).toString();
      continue;
    }
    return resp;
  }
  throw new Error(`Too many redirects: ${url}`);
}

/** Read a response body as text, aborting once `maxBytes` is exceeded. */
export async function readTextCapped(resp: Response, maxBytes: number): Promise<string> {
  const declared = Number(resp.headers.get('Content-Length') || '0');
  if (declared > maxBytes) {
    await resp.body?.cancel();
    throw new Error(`Response too large: ${declared} bytes (max ${maxBytes})`);
  }
  if (!resp.body) return '';
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel();
      throw new Error(`Response too large (max ${maxBytes} bytes)`);
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

export async function crawl(url: string, opts: CrawlOptions = {}): Promise<PageMetadata> {
  if (!isAllowed(url, opts)) {
    throw new Error(`Domain not allowlisted: ${url}`);
  }

  const resp = await safeFetch(url, opts);

  if (!resp.ok) {
    await resp.body?.cancel();
    throw new Error(`Fetch failed: ${resp.status} ${url}`);
  }

  const html = await readTextCapped(resp, opts.maxBytes ?? DEFAULT_MAX_BYTES);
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

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201d', ldquo: '\u201c',
  hellip: '\u2026', mdash: '\u2014', ndash: '\u2013', copy: '\u00a9',
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, ent: string) => {
    if (ent[0] === '#') {
      const code = ent[1] === 'x' || ent[1] === 'X' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[ent.toLowerCase()] ?? match;
  });
}

export function extractMetadata(url: string, html: string): PageMetadata {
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
