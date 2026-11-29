// Social Image Service — Cloudflare Worker entrypoint.
// The entry module only exports handlers; routing lives in src/app.ts.

import { handleRequest } from './app.ts';

export default {
  async fetch(req, env, ctx): Promise<Response> {
    try {
      return await handleRequest(req, env, ctx);
    } catch (e) {
      const error = e instanceof Error ? e.message : 'Unknown error';
      console.error(JSON.stringify({ message: 'unhandled error', path: new URL(req.url).pathname, error }));
      return Response.json({ error: 'Internal server error' }, { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;
