// SSRF protection + metadata extraction tests for lib/crawl.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { crawl, extractMetadata, isAllowed, isIpLiteral, readTextCapped, safeFetch } from '../lib/crawl.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

function htmlResponse(body: string, init: ResponseInit = {}): Response {
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/html' }, ...init });
}

describe('isAllowed (SSRF allowlist)', () => {
  it('accepts allowlisted domains and subdomains over http(s)', () => {
    expect(isAllowed('https://aifoc.us/post/')).toBe(true);
    expect(isAllowed('https://paul.kinlan.me/')).toBe(true);
    expect(isAllowed('https://www.aifoc.us/')).toBe(true);
    expect(isAllowed('http://aifoc.us/')).toBe(true);
  });

  it('rejects non-allowlisted and look-alike domains', () => {
    expect(isAllowed('https://example.com/')).toBe(false);
    expect(isAllowed('https://evilaifoc.us/')).toBe(false);
    expect(isAllowed('https://aifoc.us.evil.com/')).toBe(false);
    expect(isAllowed('not a url')).toBe(false);
  });

  it('rejects non-http protocols and embedded credentials', () => {
    expect(isAllowed('ftp://aifoc.us/')).toBe(false);
    expect(isAllowed('file:///etc/passwd')).toBe(false);
    expect(isAllowed('javascript:alert(1)')).toBe(false);
    expect(isAllowed('https://user:pass@aifoc.us/')).toBe(false);
  });

  it('rejects IP literal targets in every encoding', () => {
    for (const u of [
      'http://127.0.0.1/',
      'http://10.0.0.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://192.168.1.1/',
      'http://2130706433/',
      'http://0x7f000001/',
      'http://127.1/',
      'http://[::1]/',
      'http://[fd00::1]/',
    ]) {
      expect(isAllowed(u), u).toBe(false);
    }
  });

  it('rejects non-default ports on public targets', () => {
    expect(isAllowed('https://aifoc.us:8443/')).toBe(false);
    expect(isAllowed('https://aifoc.us:443/')).toBe(true); // default port is normalised away
  });

  it('only allows localhost when explicitly enabled', () => {
    expect(isAllowed('http://localhost:8000/')).toBe(false);
    expect(isAllowed('http://localhost:8000/', { allowLocalhost: true })).toBe(true);
    expect(isAllowed('http://127.0.0.1:8000/', { allowLocalhost: true })).toBe(false);
  });

  it('isIpLiteral detects IPv4/IPv6 forms but not hostnames', () => {
    expect(isIpLiteral('8.8.8.8')).toBe(true);
    expect(isIpLiteral('[2001:db8::1]')).toBe(true);
    expect(isIpLiteral('aifoc.us')).toBe(false);
    expect(isIpLiteral('1password.com')).toBe(false);
  });
});

describe('safeFetch redirects', () => {
  it('follows allowlisted redirects and re-validates each hop', async () => {
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push(url);
      if (url === 'https://aifoc.us/old') return new Response(null, { status: 301, headers: { Location: '/new' } });
      return htmlResponse('<title>ok</title>');
    });
    const resp = await safeFetch('https://aifoc.us/old');
    expect(resp.status).toBe(200);
    expect(calls).toEqual(['https://aifoc.us/old', 'https://aifoc.us/new']);
  });

  it('blocks redirects to non-allowlisted or internal targets', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 302, headers: { Location: 'http://169.254.169.254/latest/meta-data/' } }),
    );
    await expect(safeFetch('https://aifoc.us/redirect')).rejects.toThrow('not allowlisted');
  });

  it('gives up after too many redirects', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(null, { status: 302, headers: { Location: 'https://aifoc.us/loop' } }));
    await expect(safeFetch('https://aifoc.us/loop', { maxRedirects: 2 })).rejects.toThrow('Too many redirects');
  });
});

describe('readTextCapped', () => {
  it('rejects bodies whose declared length exceeds the cap', async () => {
    const resp = new Response('x'.repeat(10), { headers: { 'Content-Length': '999999' } });
    await expect(readTextCapped(resp, 100)).rejects.toThrow('too large');
  });

  it('rejects streamed bodies that exceed the cap', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 5; i++) controller.enqueue(new Uint8Array(64));
        controller.close();
      },
    });
    await expect(readTextCapped(new Response(stream), 100)).rejects.toThrow('too large');
  });

  it('returns text under the cap', async () => {
    expect(await readTextCapped(new Response('hello'), 100)).toBe('hello');
  });
});

describe('crawl + extractMetadata', () => {
  it('extracts OG metadata from allowlisted pages', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(htmlResponse(`
      <html><head>
        <title>Fallback</title>
        <meta property="og:title" content="Modern &amp; Lighthouse">
        <meta name="description" content="A description">
        <meta property="og:site_name" content="AI Focus">
        <meta name="theme-color" content="#e94560">
        <meta property="article:published_time" content="2026-01-01">
      </head><body><p>${'Paragraph text '.repeat(5)}</p></body></html>`));
    const meta = await crawl('https://aifoc.us/post/');
    expect(meta.title).toBe('Modern & Lighthouse');
    expect(meta.description).toBe('A description');
    expect(meta.siteName).toBe('AI Focus');
    expect(meta.themeColor).toBe('#e94560');
    expect(meta.publishedDate).toBe('2026-01-01');
    expect(meta.firstParagraph).toContain('Paragraph text');
  });

  it('never fetches non-allowlisted URLs', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    await expect(crawl('https://example.com/')).rejects.toThrow('not allowlisted');
    expect(spy).not.toHaveBeenCalled();
  });

  it('surfaces upstream HTTP errors', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('nope', { status: 404 }));
    await expect(crawl('https://aifoc.us/missing')).rejects.toThrow('Fetch failed: 404');
  });

  it('decodes named and numeric HTML entities', () => {
    const meta = extractMetadata('https://aifoc.us/', '<meta name="description" content="I&rsquo;ve &#8220;shipped&#x201D; &amp; more &hellip; &bogus;">');
    expect(meta.description).toBe('I\u2019ve \u201cshipped\u201d & more \u2026 &bogus;');
  });

  it('falls back to <title> and hostname', () => {
    const meta = extractMetadata('https://www.aifoc.us/x', '<title>Plain</title>');
    expect(meta.title).toBe('Plain');
    expect(meta.siteName).toBe('aifoc.us');
    expect(meta.description).toBe('');
  });
});
