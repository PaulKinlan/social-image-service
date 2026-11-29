import { defineConfig } from 'vitest/config';
import { cloudflareTest } from '@cloudflare/vitest-pool-workers';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        // The workerd bundled with vitest-pool-workers supports dates up to 2026-08-06;
        // wrangler.jsonc keeps the production date (2026-11-29) for dev/deploy.
        compatibilityDate: '2026-08-06',
        // Test-only values; real secrets are set with `wrangler secret put`.
        bindings: {
          ADMIN_TOKEN: 'test-admin-token',
          GEMINI_API_KEY: '',
          GEMINI_MOCK: 'true',
        },
      },
    }),
  ],
  test: {
    include: ['test/**/*.test.ts'],
  },
});
