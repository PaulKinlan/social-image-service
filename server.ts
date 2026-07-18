// Social Image Service — HTTP entry point
// Deno Deploy server that generates branded social preview images from URLs.

import { crawl, isAllowed } from './lib/crawl.ts';
import { renderImage, getBrand } from './lib/render.ts';

const PORT = Deno.env.get('PORT') ? parseInt(Deno.env.get('PORT')!) : 8000;

Deno.serve({ port: PORT }, async (req: Request) => {
  const url = new URL(req.url);

  // CORS headers
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };

  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  // Health check
  if (url.pathname === '/' || url.pathname === '/health') {
    return Response.json({
      service: 'social-image-service',
      status: 'ok',
      version: '0.1.0',
      endpoints: ['/api/og', '/api/metadata', '/admin'],
    }, { headers: corsHeaders });
  }

  // Main endpoint: generate social image from a URL
  if (url.pathname === '/api/og') {
    const targetUrl = url.searchParams.get('url');
    if (!targetUrl) {
      return Response.json({ error: 'Missing url parameter' }, { status: 400, headers: corsHeaders });
    }

    if (!isAllowed(targetUrl)) {
      return Response.json({ error: 'Domain not allowlisted' }, { status: 403, headers: corsHeaders });
    }

    try {
      // Crawl the page for metadata
      const meta = await crawl(targetUrl);
      const brand = getBrand(new URL(targetUrl).hostname);

      // Render the image
      const png = await renderImage(meta.title, meta.description, meta.siteName, { brand });

      // Return as PNG with long cache headers
      return new Response(new Uint8Array(png), {
        headers: {
          'Content-Type': 'image/png',
          'Cache-Control': 'public, immutable, max-age=31536000',
          ...corsHeaders,
        },
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Unknown error';
      console.error('OG generation failed:', message);
      return Response.json({ error: message }, { status: 500, headers: corsHeaders });
    }
  }

  // Metadata extraction endpoint (returns JSON, no image)
  if (url.pathname === '/api/metadata') {
    const targetUrl = url.searchParams.get('url');
    if (!targetUrl) {
      return Response.json({ error: 'Missing url parameter' }, { status: 400, headers: corsHeaders });
    }

    if (!isAllowed(targetUrl)) {
      return Response.json({ error: 'Domain not allowlisted' }, { status: 403, headers: corsHeaders });
    }

    try {
      const meta = await crawl(targetUrl);
      return Response.json(meta, { headers: corsHeaders });
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Unknown error';
      return Response.json({ error: message }, { status: 500, headers: corsHeaders });
    }
  }

  // 404
  return Response.json({ error: 'Not found' }, { status: 404, headers: corsHeaders });
});
