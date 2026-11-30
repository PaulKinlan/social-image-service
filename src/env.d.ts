// Optional Worker secret augmentations beyond wrangler.jsonc required secrets.
declare namespace Cloudflare {
  interface Env {
    GEMINI_API_KEY?: string;
  }
}

interface Env {
  GEMINI_API_KEY?: string;
}
