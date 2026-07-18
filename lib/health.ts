// Site Health Monitor — scheduled SEO/performance/accessibility checks
// Runs on Deno Deploy with a cron trigger. Stores results in Deno KV.

export interface SiteConfig {
  hostname: string;
  sitemapUrl: string;
  baseUrl: string;
}

export const SITES: SiteConfig[] = [
  { hostname: 'aifoc.us', sitemapUrl: 'https://aifoc.us/sitemap.xml', baseUrl: 'https://aifoc.us/' },
  { hostname: 'paul.kinlan.me', sitemapUrl: 'https://paul.kinlan.me/sitemap.xml', baseUrl: 'https://paul.kinlan.me/' },
];

export interface HealthCheckResult {
  url: string;
  site: string;
  checkedAt: string;
  checks: {
    titleLength: number;
    titleOk: boolean;
    hasDescription: boolean;
    descriptionLength: number;
    descriptionOk: boolean;
    hasCanonical: boolean;
    hasOgImage: boolean;
    hasStructuredData: boolean;
    httpsOk: boolean;
    hasViewport: boolean;
    hasLang: boolean;
    responseTime: number;
    statusCode: number;
  };
  issues: string[];
}

export async function checkPage(url: string, site: string): Promise<HealthCheckResult> {
  const start = performance.now();
  const resp = await fetch(url, {
    headers: { 'User-Agent': 'SiteHealthMonitor/1.0' },
    redirect: 'follow',
  });
  const responseTime = Math.round(performance.now() - start);
  const html = await resp.text();

  const issues: string[] = [];
  const getTitle = () => {
    const m = html.match(/<title[^>]*>([^<]*)<\/title>/i);
    return m ? m[1].trim() : '';
  };
  const getMeta = (name: string) => {
    const m = html.match(new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]+content=["']([^"']*)["']`, 'i'));
    return m ? m[1].trim() : '';
  };
  const hasMeta = (name: string) => html.includes(`name="${name}"`) || html.includes(`property="${name}"`);
  const hasLink = (rel: string) => html.includes(`rel="${rel}"`);

  const title = getTitle();
  const titleLength = title.length;
  const titleOk = titleLength >= 10 && titleLength <= 60;
  if (!titleOk) issues.push(`Title length ${titleLength} (ideal: 10-60 chars)`);

  const description = getMeta('description') || getMeta('og:description');
  const hasDescription = !!description;
  const descriptionLength = description.length;
  const descriptionOk = descriptionLength >= 50 && descriptionLength <= 160;
  if (!hasDescription) issues.push('Missing meta description');
  else if (!descriptionOk) issues.push(`Description length ${descriptionLength} (ideal: 50-160 chars)`);

  const hasCanonical = hasLink('canonical');
  if (!hasCanonical) issues.push('Missing canonical URL');

  const hasOgImage = !!getMeta('og:image');
  if (!hasOgImage) issues.push('Missing og:image');

  const hasStructuredData = html.includes('application/ld+json');
  if (!hasStructuredData) issues.push('Missing structured data (JSON-LD)');

  const httpsOk = url.startsWith('https://');
  if (!httpsOk) issues.push('Not served over HTTPS');

  const hasViewport = hasMeta('viewport');
  if (!hasViewport) issues.push('Missing viewport meta tag');

  const hasLang = html.includes('<html') && html.includes('lang=');
  if (!hasLang) issues.push('Missing html lang attribute');

  if (resp.status >= 400) issues.push(`HTTP ${resp.status}`);

  return {
    url, site, checkedAt: new Date().toISOString(),
    checks: {
      titleLength, titleOk, hasDescription, descriptionLength, descriptionOk,
      hasCanonical, hasOgImage, hasStructuredData, httpsOk, hasViewport, hasLang,
      responseTime, statusCode: resp.status,
    },
    issues,
  };
}

export async function checkSite(site: SiteConfig): Promise<HealthCheckResult[]> {
  // Fetch sitemap
  const resp = await fetch(site.sitemapUrl);
  const sitemap = await resp.text();
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]).slice(0, 50); // limit to 50 pages

  const results: HealthCheckResult[] = [];
  for (const url of urls) {
    try {
      const result = await checkPage(url, site.hostname);
      results.push(result);
      console.log(`  ${site.hostname}: ${url.split('/').pop() || '/'} → ${result.issues.length} issues`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error(`  ${site.hostname}: FAILED ${url}: ${msg}`);
    }
  }
  return results;
}

export function summarizeResults(results: HealthCheckResult[]): Record<string, unknown> {
  const total = results.length;
  const withIssues = results.filter(r => r.issues.length > 0).length;
  const allIssues = results.flatMap(r => r.issues);
  const issueCounts: Record<string, number> = {};
  for (const issue of allIssues) {
    const key = issue.split(' ')[0]; // first word as category
    issueCounts[key] = (issueCounts[key] || 0) + 1;
  }
  const avgResponseTime = Math.round(results.reduce((a, r) => a + r.checks.responseTime, 0) / total);

  return {
    total, withIssues, clean: total - withIssues,
    avgResponseTime,
    topIssues: Object.entries(issueCounts).sort((a, b) => b[1] - a[1]).slice(0, 10),
  };
}
