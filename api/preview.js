// GET /api/preview?trade=landscaping
// Live, masked preview of the last 7 days for the landing page.
import { fetchLeads, forTrade, countByTrade, mask, isTrade, whyFor, phoneFor } from '../lib/orlando.js';

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });

export async function onRequestGet({ request }) {
  const trade = new URL(request.url).searchParams.get('trade') || 'landscaping';
  if (!isTrade(trade)) return json({ error: 'Unknown trade' }, 400);
  try {
    const { since, raw, leads } = await fetchLeads(7);
    const items = forTrade(leads, trade).slice(0, 8).map(l => {
      const { tags, whyBy, ...rest } = mask({ ...l, phone: phoneFor(l, trade) });
      return { ...rest, why: whyFor(l, trade) };
    });
    return json({ trade, since, raw, counts: countByTrade(leads), items }, 200,
      { 'Cache-Control': 'public, max-age=600, s-maxage=1800' });
  } catch (e) {
    return json({ error: 'The city data source is not responding. Try again in a minute.' }, 502);
  }
}
