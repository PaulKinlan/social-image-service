#!/usr/bin/env node
// HTTP smoke test against a running Worker (local `wrangler dev` or a deployed URL).
//
//   BASE_URL=http://localhost:8787 ADMIN_TOKEN=... OG_TARGET=https://aifoc.us/ node scripts/smoke.mjs
//
// Makes no paid API calls unless GEMINI_API_KEY is configured on the Worker and
// GEMINI_MOCK is not "true" (POST /api/generate is budget-guarded either way).

const BASE_URL = (process.env.BASE_URL || 'http://localhost:8787').replace(/\/$/, '');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const OG_TARGET = process.env.OG_TARGET || 'https://aifoc.us/';
const RUN_GENERATE = process.env.RUN_GENERATE === 'true';

let failures = 0;
async function check(name, fn) {
  try {
    const detail = await fn();
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (e) {
    failures++;
    console.error(`FAIL ${name} — ${e instanceof Error ? e.message : e}`);
  }
}
function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}

await check('GET /health', async () => {
  const r = await fetch(`${BASE_URL}/health`);
  const body = await r.json();
  expect(r.status === 200 && body.status === 'ok', `status ${r.status}`);
  return `v${body.version} on ${body.runtime}`;
});

await check('CORS preflight (localhost origin allowed)', async () => {
  const r = await fetch(`${BASE_URL}/api/generate`, { method: 'OPTIONS', headers: { Origin: 'http://localhost:5173' } });
  expect(r.status === 204, `status ${r.status}`);
  expect(r.headers.get('access-control-allow-origin') === 'http://localhost:5173', 'missing ACAO');
});

await check('CORS denies unknown origin', async () => {
  const r = await fetch(`${BASE_URL}/health`, { headers: { Origin: 'https://evil.example' } });
  expect(!r.headers.get('access-control-allow-origin'), 'ACAO should be absent');
});

await check('SSRF: metadata rejects internal IP', async () => {
  const r = await fetch(`${BASE_URL}/api/metadata?url=${encodeURIComponent('http://169.254.169.254/latest/meta-data/')}`);
  expect(r.status === 400, `status ${r.status}`);
});

await check('POST /api/generate without token → 401', async () => {
  const r = await fetch(`${BASE_URL}/api/generate`, { method: 'POST', body: JSON.stringify({ url: OG_TARGET }) });
  expect(r.status === 401, `status ${r.status}`);
});

await check('POST /api/generate wrong token → 401', async () => {
  const r = await fetch(`${BASE_URL}/api/generate`, {
    method: 'POST', body: JSON.stringify({ url: OG_TARGET }), headers: { Authorization: 'Bearer wrong' },
  });
  expect(r.status === 401, `status ${r.status}`);
});

if (ADMIN_TOKEN) {
  await check('POST oversized body → 413', async () => {
    const r = await fetch(`${BASE_URL}/api/generate`, {
      method: 'POST', body: JSON.stringify({ url: OG_TARGET, pad: 'x'.repeat(20_000) }),
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    expect(r.status === 413, `status ${r.status}`);
  });
}

await check('GET /api/og renders PNG', async () => {
  const r = await fetch(`${BASE_URL}/api/og?url=${encodeURIComponent(OG_TARGET)}`);
  expect(r.status === 200, `status ${r.status}: ${await r.clone().text().catch(() => '')}`);
  expect(r.headers.get('content-type') === 'image/png', `content-type ${r.headers.get('content-type')}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const w = view.getUint32(16);
  const h = view.getUint32(20);
  expect(w === 1200 && h === 630, `dimensions ${w}x${h}`);
  return `${bytes.byteLength} bytes, ${w}x${h}, cache=${r.headers.get('x-og-cache')}`;
});

await check('GET /api/og second request is cached', async () => {
  const r = await fetch(`${BASE_URL}/api/og?url=${encodeURIComponent(OG_TARGET)}`);
  await r.arrayBuffer();
  expect(r.status === 200, `status ${r.status}`);
  expect(['edge', 'r2'].includes(r.headers.get('x-og-cache') ?? ''), `cache=${r.headers.get('x-og-cache')}`);
  return `cache=${r.headers.get('x-og-cache')}`;
});

if (ADMIN_TOKEN && RUN_GENERATE) {
  await check('POST /api/generate (authorised)', async () => {
    const r = await fetch(`${BASE_URL}/api/generate`, {
      method: 'POST', body: JSON.stringify({ url: OG_TARGET }), headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    const body = await r.json();
    expect(r.status === 200, `status ${r.status}: ${JSON.stringify(body)}`);
    return `${body.candidates.length} candidates, mock=${body.candidates.every((c) => c.isMock)}`;
  });
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll smoke checks passed');
process.exit(failures ? 1 : 0);
