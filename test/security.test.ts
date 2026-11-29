// Bearer auth, CORS allowlist and rate-limiter tests for src/security.ts.
import { describe, expect, it } from 'vitest';
import {
  corsHeaders,
  InMemoryRateLimiter,
  isOriginAllowed,
  parseAllowedOrigins,
  timingSafeEqualStrings,
  verifyBearer,
} from '../src/security.ts';

function req(headers: Record<string, string> = {}, url = 'https://social-image-service.example.workers.dev/api/generate'): Request {
  return new Request(url, { headers });
}

describe('timing-safe bearer auth', () => {
  it('compares equal and unequal secrets (including different lengths)', async () => {
    expect(await timingSafeEqualStrings('secret', 'secret')).toBe(true);
    expect(await timingSafeEqualStrings('secret', 'secreT')).toBe(false);
    expect(await timingSafeEqualStrings('short', 'a-much-longer-secret')).toBe(false);
    expect(await timingSafeEqualStrings('', '')).toBe(true);
  });

  it('accepts the correct bearer token', async () => {
    expect(await verifyBearer(req({ Authorization: 'Bearer tok-123' }), 'tok-123')).toBe(true);
    expect(await verifyBearer(req({ Authorization: 'bearer tok-123' }), 'tok-123')).toBe(true);
  });

  it('rejects wrong, missing, malformed or non-bearer credentials', async () => {
    expect(await verifyBearer(req({ Authorization: 'Bearer wrong' }), 'tok-123')).toBe(false);
    expect(await verifyBearer(req(), 'tok-123')).toBe(false);
    expect(await verifyBearer(req({ Authorization: 'tok-123' }), 'tok-123')).toBe(false);
    expect(await verifyBearer(req({ Authorization: 'Basic dG9rLTEyMw==' }), 'tok-123')).toBe(false);
  });

  it('fails closed when no admin token is configured', async () => {
    expect(await verifyBearer(req({ Authorization: 'Bearer ' }), '')).toBe(false);
    expect(await verifyBearer(req({ Authorization: 'Bearer anything' }), undefined)).toBe(false);
  });
});

describe('CORS allowlist', () => {
  const allow = parseAllowedOrigins(' https://paul.kinlan.me/ , https://aifoc.us,, ');

  it('parses and normalises the ALLOWED_ORIGINS var', () => {
    expect(allow).toEqual(['https://paul.kinlan.me', 'https://aifoc.us']);
    expect(parseAllowedOrigins(undefined)).toEqual([]);
  });

  it('allows configured, self (workers.dev) and localhost origins', () => {
    const self = 'https://social-image-service.example.workers.dev';
    expect(isOriginAllowed('https://aifoc.us', self, allow)).toBe(true);
    expect(isOriginAllowed(self, self, allow)).toBe(true);
    expect(isOriginAllowed('http://localhost:8787', self, allow)).toBe(true);
    expect(isOriginAllowed('http://127.0.0.1:5173', self, allow)).toBe(true);
  });

  it('rejects other origins, including look-alikes', () => {
    const self = 'https://social-image-service.example.workers.dev';
    expect(isOriginAllowed('https://evil.com', self, allow)).toBe(false);
    expect(isOriginAllowed('https://aifoc.us.evil.com', self, allow)).toBe(false);
    expect(isOriginAllowed('http://localhost.evil.com', self, allow)).toBe(false);
    expect(isOriginAllowed('', self, allow)).toBe(false);
  });

  it('only echoes Access-Control-Allow-Origin for allowed origins', () => {
    const ok = corsHeaders(req({ Origin: 'https://aifoc.us' }), allow);
    expect(ok['Access-Control-Allow-Origin']).toBe('https://aifoc.us');
    expect(ok.Vary).toBe('Origin');
    const denied = corsHeaders(req({ Origin: 'https://evil.com' }), allow);
    expect(denied['Access-Control-Allow-Origin']).toBeUndefined();
  });
});

describe('InMemoryRateLimiter', () => {
  it('allows up to the limit per window then blocks', () => {
    const rl = new InMemoryRateLimiter(3, 1000);
    expect([1, 2, 3].map(() => rl.check('ip', 0))).toEqual([true, true, true]);
    expect(rl.check('ip', 10)).toBe(false);
    expect(rl.check('other-ip', 10)).toBe(true);
  });

  it('resets after the window elapses', () => {
    const rl = new InMemoryRateLimiter(1, 1000);
    expect(rl.check('ip', 0)).toBe(true);
    expect(rl.check('ip', 500)).toBe(false);
    expect(rl.check('ip', 1001)).toBe(true);
  });

  it('bounds memory by pruning keys', () => {
    const rl = new InMemoryRateLimiter(1, 1000, 2);
    rl.check('a', 0);
    rl.check('b', 0);
    expect(rl.check('c', 0)).toBe(true); // evicts oldest
    expect(rl.check('a', 0)).toBe(true); // 'a' was evicted, so it starts fresh
  });
});
