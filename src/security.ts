// Request-level security helpers for the Worker: bearer auth, CORS allowlist, rate limiting.

const encoder = new TextEncoder();

/**
 * Constant-time secret comparison. Both values are hashed to a fixed 32-byte
 * SHA-256 digest first so neither content nor length leaks through timing.
 */
export async function timingSafeEqualStrings(provided: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

/**
 * Validate `Authorization: Bearer <token>` against the configured admin token.
 * Fails closed when no token is configured.
 */
export async function verifyBearer(req: Request, adminToken: string | undefined): Promise<boolean> {
  if (!adminToken) return false;
  const header = req.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  // Always perform the comparison so missing/garbled headers take the same path.
  const ok = await timingSafeEqualStrings(match ? match[1].trim() : '', adminToken);
  return ok && match !== null;
}

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/;

/** Parse the comma-separated `ALLOWED_ORIGINS` var into a normalised list. */
export function parseAllowedOrigins(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);
}

/**
 * An origin is allowed when it is on the explicit allowlist, is the Worker's own
 * origin (workers.dev / custom domain), or is a localhost development origin.
 */
export function isOriginAllowed(origin: string, selfOrigin: string, allowlist: readonly string[]): boolean {
  if (!origin) return false;
  return allowlist.includes(origin) || origin === selfOrigin || LOCAL_ORIGIN.test(origin);
}

export function corsHeaders(req: Request, allowlist: readonly string[]): Record<string, string> {
  const origin = req.headers.get('Origin') ?? '';
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (isOriginAllowed(origin, new URL(req.url).origin, allowlist)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

/**
 * Fixed-window per-key rate limiter. Used as the fallback when the Workers
 * Rate Limiting binding is unavailable. State is per-isolate (best effort),
 * which matches the original in-memory Deno implementation.
 */
export class InMemoryRateLimiter {
  private readonly entries = new Map<string, { count: number; resetAt: number }>();

  constructor(
    readonly limit: number,
    readonly windowMs: number,
    private readonly maxKeys = 10_000,
  ) {}

  check(key: string, now = Date.now()): boolean {
    const entry = this.entries.get(key);
    if (!entry || now > entry.resetAt) {
      if (this.entries.size >= this.maxKeys) this.prune(now);
      this.entries.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    entry.count++;
    return entry.count <= this.limit;
  }

  private prune(now: number): void {
    for (const [k, v] of this.entries) {
      if (now > v.resetAt) this.entries.delete(k);
    }
    // Still full: drop the oldest insertion to bound memory.
    if (this.entries.size >= this.maxKeys) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }
}
