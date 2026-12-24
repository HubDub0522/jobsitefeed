// Renders a trade's leads as an email-safe HTML digest, and sends mail via Resend.
import { TRADES, whyFor, phoneFor, reachFor } from './orlando.js';
import { HISTORY_LISTS, TRADE_PICKS } from './history.js';

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const SECTIONS = [
  { kind: 'code', heading: 'Code cases: the owner has to fix it' },
  { kind: 'permit', heading: 'New permits' },
  { kind: 'business', heading: 'New businesses' },
];

const fmtDate = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

function row(l, trade) {
  const where = [l.addresses ? l.addresses.join(', ') : l.address, l.neighborhood].filter(Boolean).map(esc).join(' &middot; ');
  const facts = [
    l.value && esc(l.value),
    l.owner && `Owner: ${esc(l.owner)}`,
    l.contractor && `Contractor: ${esc(l.contractor)}`,
  ].filter(Boolean).join(' &middot; ');
  // Phone and email become tap-to-call and tap-to-email links inside the "reach them" line.
  const phone = phoneFor(l, trade);
  let reach = esc(reachFor(l, trade));
  if (phone) reach = reach.replace(esc(phone), `<a href="tel:${esc(phone.replace(/[^\d+]/g, ''))}" style="color:#0f172a">${esc(phone)}</a>`);
  if (l.email && l.kind === 'business') reach = reach.replace(esc(l.email), `<a href="mailto:${esc(l.email)}" style="color:#0f172a">${esc(l.email)}</a>`);
  return `
  <tr><td style="padding:14px 0;border-bottom:1px solid #e2e8f0">
    <div style="font:600 15px/1.35 Arial,sans-serif;color:#0f172a">${esc(l.what)}</div>
    <div style="font:14px/1.45 Arial,sans-serif;color:#334155;margin-top:2px">${where}</div>
    ${facts ? `<div style="font:13px/1.45 Arial,sans-serif;color:#475569;margin-top:2px">${facts}</div>` : ''}
    <div style="font:600 13px/1.45 Arial,sans-serif;color:#0f172a;margin-top:4px">Reach them: <span style="font-weight:400">${reach}</span></div>
    ${l.kind === 'history' ? '' : `<div style="font:13px/1.45 Arial,sans-serif;color:#9a6700;margin-top:4px">${esc(whyFor(l, trade))}</div>
    <div style="font:12px/1.4 Arial,sans-serif;color:#94a3b8;margin-top:2px">${esc(l.type)} &middot; ${fmtDate(l.date)}${l.id ? ' &middot; #' + esc(l.id) : ''}</div>`}
  </td></tr>`;
}

const heading = text => `<tr><td style="padding:22px 0 4px;font:700 13px/1 Arial,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#64748b">${text}</td></tr>`;

// History picks (lib/history.js), one section per list, in the order the trade's lists come. Every home in a list
// shares the same reason and source, so they're said once under the heading instead of on each row.
function historyBody(extras, trade) {
  if (!extras.length) return '';
  const lists = [...new Set(extras.map(l => l.list))];
  return `
    <tr><td style="padding:30px 0 0;border-top:2px solid #0b1220;margin-top:10px">
      <div style="font:700 17px/1.3 Arial,sans-serif;color:#0f172a">Today's picks from the property records</div>
      <div style="font:14px/1.5 Arial,sans-serif;color:#475569;margin-top:4px">Homes picked from 30 years of city permits and county property records, each checked against the property appraiser this morning. New ones every day.</div>
    </td></tr>` + lists.map(list => {
    const ls = extras.filter(l => l.list === list);
    const L = HISTORY_LISTS[list];
    return heading(`${L.heading} (${ls.length})`)
      + `<tr><td style="padding:6px 0 4px;font:13px/1.45 Arial,sans-serif;color:#9a6700">${esc(L.why)} <span style="color:#94a3b8">Source: ${esc(L.source.toLowerCase())}.</span></td></tr>`
      + ls.map(l => row(l, trade)).join('');
  }).join('');
}

// mode: 'sample' (free 7-day sample), 'welcome' (new member's first email, last 7 days), 'daily' (new since yesterday)
// weekCount: the trade's leads over the last 7 days, shown on a quiet day so members can see the feed is alive.
// extras: members' daily picks from the history lists, shown below the new leads.
export function renderDigest({ trade, leads, mode = 'daily', siteUrl = 'https://jobsitefeed.com', manageUrl = '', limit = Infinity, weekCount = 0, extras = [] }) {
  const t = TRADES[trade];
  const sample = mode === 'sample';
  // A member still gets an email on a day with nothing new, so a quiet day never looks like a broken feed.
  const quiet = !leads.length && !sample;
  // Cut by section order, not date, so a long sample keeps every code case (the best leads) before any permit.
  const shown = SECTIONS.flatMap(s => leads.filter(l => l.kind === s.kind)).slice(0, limit);
  const more = leads.length - shown.length;
  const body = SECTIONS.map(s => {
    const ls = shown.filter(l => l.kind === s.kind);
    if (!ls.length) return '';
    return heading(`${s.heading} (${ls.length})`) + ls.map(l => row(l, trade)).join('');
  }).join('');
  const picks = extras.length ? ` Below the new leads: ${extras.length} picks from the property records.` : '';

  const intro = {
    sample: `Here's your free sample: every ${esc(t.noun)} lead we found in City of Orlando records over the last 7 days. Members get this every morning by 7am, with only the new ones, plus daily picks from the property records that aren't in this sample: ${esc(TRADE_PICKS[trade])}.`,
    welcome: `Welcome to JobsiteFeed. To get you started, here's every ${esc(t.noun)} lead from the last 7 days. From tomorrow you'll get only the new ones, every morning by 7am. The full list is attached as a CSV.${picks}`,
    daily: `Here's what's new in Orlando for ${esc(t.noun)} since yesterday's email. The full list is attached as a CSV.${picks}`,
  }[mode];
  const quietIntro = (mode === 'welcome'
    ? `Welcome to JobsiteFeed. There were no ${esc(t.noun)} leads in Orlando's records over the last 7 days, which is unusual. From tomorrow you'll get every new one by 7am.`
    : `Your feed is working. The city didn't publish any new ${esc(t.noun)} leads since yesterday's email. Quiet days happen, especially on weekends and holidays when city offices are closed. Code cases sometimes reach the city's records a few days late, and if one lands for your trade, it'll be in tomorrow's email.`)
    + (weekCount ? ` There have been ${weekCount} ${esc(t.noun)} leads in the last 7 days.` : '')
    + (extras.length ? ` Below are today's ${extras.length} picks from the property records.` : '');
  const headline = quiet
    ? (mode === 'welcome' ? `Welcome to JobsiteFeed` : extras.length ? `${extras.length} ${esc(t.noun)} prospects for today` : `No new ${esc(t.noun)} leads today`)
    : `${leads.length} ${mode === 'daily' ? 'new ' : ''}${esc(t.noun)} leads in Orlando`;
  const footer = sample ? '' : manageUrl
    ? `<a href="${esc(manageUrl)}" style="color:#64748b">Manage or cancel your membership</a>. Reply to this email to change your trade or areas.<br>`
    : 'Reply to this email to change your trade or areas, or to cancel.<br>';

  const cta = sample ? `
    <tr><td style="padding:28px 0 8px">
      <table role="presentation" cellpadding="0" cellspacing="0" style="background:#0b1220;border-radius:10px;width:100%"><tr><td style="padding:22px">
        <div style="font:700 18px/1.3 Arial,sans-serif;color:#fff">Get this every morning for $49/mo</div>
        <div style="font:14px/1.5 Arial,sans-serif;color:#cbd5e1;margin:6px 0 16px">Founding-member price, locked in for as long as you stay. Regular price $99/mo. Cancel anytime.</div>
        <a href="${esc(siteUrl)}/orlando#pricing" style="display:inline-block;background:#facc15;color:#0b1220;font:700 15px/1 Arial,sans-serif;padding:13px 20px;border-radius:8px;text-decoration:none">Become a founding member</a>
      </td></tr></table>
    </td></tr>` : '';

  return `<!doctype html><html><body style="margin:0;background:#f1f5f9">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9"><tr><td align="center" style="padding:24px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;background:#fff;border-radius:12px"><tr><td style="padding:28px 28px 20px">
    <table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="padding-right:10px"><img src="${esc(siteUrl)}/assets/logo-mark-96.png" width="28" height="28" alt="" style="display:block;border:0"></td><td style="font:800 20px/1 Arial,sans-serif;color:#0b1220">Jobsite<span style="color:#ca8a04">Feed</span></td></tr></table>
    <div style="font:700 22px/1.3 Arial,sans-serif;color:#0f172a;margin-top:20px">${headline}</div>
    <div style="font:15px/1.55 Arial,sans-serif;color:#334155;margin-top:8px">${quiet ? quietIntro : intro}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      ${body || (quiet ? '' : '<tr><td style="padding:20px 0;font:15px Arial,sans-serif;color:#475569">No new leads for this trade in this window.</td></tr>')}
      ${more > 0 && sample ? `<tr><td style="padding:14px 0;font:14px Arial,sans-serif;color:#475569">Plus ${more} more. Members get the full list and a CSV.</td></tr>` : ''}
      ${historyBody(extras, trade)}
      ${cta}
    </table>
    <div style="font:12px/1.5 Arial,sans-serif;color:#94a3b8;margin-top:24px">${footer}Source: official City of Orlando and Orange County Property Appraiser public records, provided as is, with no guarantee of accuracy or results. JobsiteFeed is independent, is not affiliated with the City of Orlando, and does not perform or guarantee any work. You're responsible for following do-not-call and solicitation laws when you contact anyone. <a href="${esc(siteUrl)}/terms" style="color:#94a3b8">Terms</a></div>
  </td></tr></table>
  </td></tr></table></body></html>`;
}

// One row per record (grouped subdivisions expanded), for mail merges and spreadsheets.
const CSV_COLS = ['date', 'kind', 'what', 'address', 'neighborhood', 'value', 'owner', 'owner_mailing_address', 'contractor', 'phone', 'email', 'reach_them', 'type', 'why', 'id'];
const csvValue = (l, c, trade) => ({
  owner_mailing_address: () => l.mail,
  phone: () => phoneFor(l, trade),
  reach_them: () => reachFor(l, trade),
  why: () => whyFor(l, trade),
}[c] || (() => l[c]))();
export function leadsCsv(leads, trade) {
  const cell = v => /[",\r\n]/.test(v = String(v ?? '')) ? `"${v.replace(/"/g, '""')}"` : v;
  // Leading BOM so Excel reads the file as UTF-8.
  return '﻿' + [CSV_COLS, ...leads.map(l => CSV_COLS.map(c => csvValue(l, c, trade)))].map(r => r.map(cell).join(',')).join('\r\n');
}

const base64 = s => {
  let bin = '';
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return btoa(bin);
};

export async function sendEmail(env, { to, subject, html, replyTo, attachments, headers }) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: env.FROM_EMAIL, to: [to], subject, html,
      ...(replyTo ? { reply_to: replyTo } : {}),
      ...(headers ? { headers } : {}),
      ...(attachments ? { attachments: attachments.map(a => ({ filename: a.filename, content: base64(a.content) })) } : {}),
    }),
  });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 200)}`);
}
