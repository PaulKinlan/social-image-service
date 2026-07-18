import { checkSite, summarizeResults } from './lib/health.ts';

const site = { hostname: 'aifoc.us', sitemapUrl: 'https://aifoc.us/sitemap.xml', baseUrl: 'https://aifoc.us/' };
console.log('Checking aifoc.us...');
const results = await checkSite(site);
const summary = summarizeResults(results);
console.log('Pages checked:', summary.total);
console.log('Pages with issues:', summary.withIssues);
console.log('Clean:', summary.clean);
console.log('Avg response time:', summary.avgResponseTime, 'ms');
console.log('Top issues:', JSON.stringify(summary.topIssues, null, 2));
console.log('\nSample issues (first 5 pages with issues):');
for (const r of results.filter(r => r.issues.length > 0).slice(0, 5)) {
  console.log('  ' + r.url.split('aifoc.us')[1] + ':');
  for (const issue of r.issues) console.log('    -', issue);
}
