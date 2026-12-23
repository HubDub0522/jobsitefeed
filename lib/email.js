// Renders a trade's leads as an email-safe HTML digest, and sends mail via Resend.
import { TRADES } from './orlando.js';

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const SECTIONS = [
  { kind: 'code', heading: 'Code cases: the owner has to fix it' },
  { kind: 'permit', heading: 'New permits' },
  { kind: 'business', heading: 'New businesses' },
];

const fmtDate = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

function row(l) {
  const where = [l.addresses ? l.addresses.join(', ') : l.address, l.neighborhood].filter(Boolean).map(esc).join(' &middot; ');
  const facts = [
    l.value && esc(l.value),
    l.owner && `Owner: ${esc(l.owner)}`,
    l.contractor && `Contractor: ${esc(l.contractor)}`,
    l.phone && `<a href="tel:${esc(l.phone.replace(/[^\d+]/g, ''))}" style="color:#0f172a">${esc(l.phone)}</a>`,
    l.email && `<a href="mailto:${esc(l.email)}" style="color:#0f172a">${esc(l.email)}</a>`,
  ].filter(Boolean).join(' &middot; ');
  return `
  <tr><td style="padding:14px 0;border-bottom:1px solid #e2e8f0">
    <div style="font:600 15px/1.35 Arial,sans-serif;color:#0f172a">${esc(l.what)}</div>
    <div style="font:14px/1.45 Arial,sans-serif;color:#334155;margin-top:2px">${where}</div>
    ${facts ? `<div style="font:13px/1.45 Arial,sans-serif;color:#475569;margin-top:2px">${facts}</div>` : ''}
    <div style="font:13px/1.45 Arial,sans-serif;color:#9a6700;margin-top:4px">${esc(l.why)}</div>
    <div style="font:12px/1.4 Arial,sans-serif;color:#94a3b8;margin-top:2px">${esc(l.type)} &middot; ${fmtDate(l.date)}${l.id ? ' &middot; #' + esc(l.id) : ''}</div>
  </td></tr>`;
}

export function renderDigest({ trade, leads, sample = false, siteUrl = 'https://jobsitefeed.com', limit = 60 }) {
  const t = TRADES[trade];
  const shown = leads.slice(0, limit);
  const more = leads.length - shown.length;
  const body = SECTIONS.map(s => {
    const ls = shown.filter(l => l.kind === s.kind);
    if (!ls.length) return '';
    return `
    <tr><td style="padding:22px 0 4px;font:700 13px/1 Arial,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#64748b">${s.heading} (${ls.length})</td></tr>
    ${ls.map(row).join('')}`;
  }).join('');

  const intro = sample
    ? `Here's your free sample: every ${esc(t.noun)} lead we found in City of Orlando records over the last 7 days. Members get this every morning by 7am, with only the new ones.`
    : `Here's what's new in Orlando for ${esc(t.noun)} since yesterday.`;

  const cta = sample ? `
    <tr><td style="padding:28px 0 8px">
      <table role="presentation" cellpadding="0" cellspacing="0" style="background:#0b1220;border-radius:10px;width:100%"><tr><td style="padding:22px">
        <div style="font:700 18px/1.3 Arial,sans-serif;color:#fff">Get this every morning for $49/mo</div>
        <div style="font:14px/1.5 Arial,sans-serif;color:#cbd5e1;margin:6px 0 16px">Founding-member price, locked in for as long as you stay. Regular price $99/mo. Cancel anytime.</div>
        <a href="${esc(siteUrl)}/#pricing" style="display:inline-block;background:#facc15;color:#0b1220;font:700 15px/1 Arial,sans-serif;padding:13px 20px;border-radius:8px;text-decoration:none">Become a founding member</a>
      </td></tr></table>
    </td></tr>` : '';

  return `<!doctype html><html><body style="margin:0;background:#f1f5f9">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9"><tr><td align="center" style="padding:24px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;background:#fff;border-radius:12px"><tr><td style="padding:28px 28px 20px">
    <div style="font:800 20px/1 Arial,sans-serif;color:#0b1220">Jobsite<span style="color:#ca8a04">Feed</span></div>
    <div style="font:700 22px/1.3 Arial,sans-serif;color:#0f172a;margin-top:20px">${leads.length} ${esc(t.noun)} leads in Orlando</div>
    <div style="font:15px/1.55 Arial,sans-serif;color:#334155;margin-top:8px">${intro}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      ${body || '<tr><td style="padding:20px 0;font:15px Arial,sans-serif;color:#475569">No new leads for this trade in this window.</td></tr>'}
      ${more > 0 ? `<tr><td style="padding:14px 0;font:14px Arial,sans-serif;color:#475569">Plus ${more} more. Members get the full list and a CSV.</td></tr>` : ''}
      ${cta}
    </table>
    <div style="font:12px/1.5 Arial,sans-serif;color:#94a3b8;margin-top:24px">Source: official City of Orlando public records. JobsiteFeed is independent and not affiliated with the City of Orlando.</div>
  </td></tr></table>
  </td></tr></table></body></html>`;
}

export async function sendEmail(env, { to, subject, html, replyTo }) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.FROM_EMAIL, to: [to], subject, html, ...(replyTo ? { reply_to: replyTo } : {}) }),
  });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 200)}`);
}
