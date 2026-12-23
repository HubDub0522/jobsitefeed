// Cloudflare Worker entry: /api/* goes to the handlers in api/, everything else is the static site in public/.
import * as preview from './api/preview.js';
import * as sample from './api/sample.js';
import * as waitlist from './api/waitlist.js';

const ROUTES = {
  'GET /api/preview': preview.onRequestGet,
  'POST /api/sample': sample.onRequestPost,
  'POST /api/waitlist': waitlist.onRequestPost,
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;
    if (url.hostname.startsWith('www.')) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.toString(), 301);
    }
    if (pathname.startsWith('/api/')) {
      const handler = ROUTES[`${request.method} ${pathname}`];
      if (!handler) return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
      return handler({ request, env, ctx });
    }
    return env.ASSETS.fetch(request);
  },
};
