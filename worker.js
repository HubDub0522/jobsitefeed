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

  // Cron trigger (wrangler.toml). GitHub's own schedule can start hours late, so Cloudflare starts the daily
  // delivery workflow on time. GITHUB_TOKEN is a fine-grained token with Actions read/write on the repo.
  async scheduled(event, env) {
    if (!env.GITHUB_TOKEN) return console.log('GITHUB_TOKEN not set; relying on the GitHub schedule.');
    const r = await fetch('https://api.github.com/repos/HubDub0522/jobsitefeed/actions/workflows/deliver.yml/dispatches', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'jobsitefeed-cron', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: 'main', inputs: { dry_run: 'false' } }),
    });
    if (!r.ok) throw new Error(`Delivery dispatch failed: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  },
};
