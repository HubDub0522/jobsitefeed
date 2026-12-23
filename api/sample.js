// POST /api/sample  { email, trade, company?, website? (honeypot) }
// Emails the visitor a free 7-day sample for their trade and notifies the owner of the new lead.
import { fetchLeads, forTrade, isTrade, addOwners, TRADES } from '../lib/orlando.js';
import { renderDigest, sendEmail, esc } from '../lib/email.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Bad request.' }, 400); }

  if (body.website) return json({ ok: true }); // honeypot: bots fill every field
  const email = String(body.email || '').trim().toLowerCase();
  const company = String(body.company || '').trim().slice(0, 120);
  const trade = body.trade;
  if (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: 'Please enter a valid email.' }, 400);
  if (!isTrade(trade)) return json({ error: 'Please pick your trade.' }, 400);

  let leads;
  try { leads = forTrade((await fetchLeads(7)).leads, trade); }
  catch { return json({ error: 'The city data source is not responding. Try again in a minute.' }, 502); }
  // 3 data requests + 35 owner lookups + 2 emails stays under the Workers free plan's 50 subrequests.
  await addOwners(leads, 35);

  const html = renderDigest({ trade, leads, mode: 'sample', limit: 60, siteUrl: env.SITE_URL || new URL(request.url).origin });
  const subject = `Your free sample: ${leads.length} ${TRADES[trade].noun} leads in Orlando this week`;

  // Local dev (DEV=1 in .dev.vars) without a Resend key: hand the email back so it can be previewed.
  // Live without a key: say so, instead of claiming an email went out.
  if (!env.RESEND_API_KEY) {
    if (env.DEV) return json({ ok: true, dev: true, count: leads.length, html });
    return json({ error: 'Free samples switch on shortly. Email hello@jobsitefeed.com and we will send yours by hand.' }, 503);
  }

  try {
    await sendEmail(env, { to: email, subject, html });
  } catch (e) {
    return json({ error: 'We could not send the email. Double-check the address and try again.' }, 502);
  }
  if (env.OWNER_EMAIL) {
    await sendEmail(env, {
      to: env.OWNER_EMAIL,
      replyTo: email,
      subject: `New sample request: ${company || email} (${TRADES[trade].short})`,
      html: `<p>${esc(email)}<br>${esc(company) || '(no company given)'}<br>${esc(TRADES[trade].label)}<br>${leads.length} leads sent</p>`,
    }).catch(() => {});
  }
  return json({ ok: true, count: leads.length });
}
