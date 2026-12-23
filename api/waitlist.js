// POST /api/waitlist  { email, city, trade?, website? (honeypot) }
// Someone outside a live metro wants in. Emails the owner; the signup list lives in that inbox for now.
import { TRADES } from '../lib/orlando.js';
import { sendEmail, esc } from '../lib/email.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Bad request.' }, 400); }

  if (body.website) return json({ ok: true }); // honeypot
  const email = String(body.email || '').trim().toLowerCase();
  const city = String(body.city || '').trim().slice(0, 80);
  const trade = TRADES[body.trade]?.label || (body.trade === 'other' ? 'Something else' : '(not given)');
  if (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: 'Please enter a valid email.' }, 400);
  if (!city) return json({ error: 'Which city or metro do you work in?' }, 400);

  if (!env.RESEND_API_KEY || !env.OWNER_EMAIL) {
    if (env.DEV) return json({ ok: true, dev: true });
    return json({ error: 'Signups open shortly. Email hello@jobsitefeed.com with your city and we will add you.' }, 503);
  }
  try {
    await sendEmail(env, {
      to: env.OWNER_EMAIL,
      replyTo: email,
      subject: `Waitlist: ${city} (${trade})`,
      html: `<p>${esc(email)}<br>${esc(city)}<br>${esc(trade)}</p>`,
    });
  } catch {
    return json({ error: 'We could not save that. Please try again in a minute.' }, 502);
  }
  return json({ ok: true });
}
