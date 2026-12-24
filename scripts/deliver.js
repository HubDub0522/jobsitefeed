// Daily member delivery. Run by .github/workflows/deliver.yml every morning before 7am Eastern.
//
// Members = active Stripe subscriptions (trade comes from the Payment Link's "Trade" dropdown)
// plus anyone in COMP_MEMBERS ("email:trade, email:trade") for free trials.
// Each record goes out once: .state/delivery.json remembers what was already sent
// (the workflow carries it between runs in the Actions cache).
//
// Env: RESEND_API_KEY, FROM_EMAIL, STRIPE_SECRET, COMP_MEMBERS, OWNER_EMAIL, MANAGE_URL, SITE_URL
// Flags: --dry-run (send nothing, write HTML previews to .preview/), --to=email (only this member),
//        --resend-today (count today's already-sent records as new again; pair with --to after a failed send)
import fs from 'node:fs';
import { addOwners, fetchLeads, forTrade, groupSubdivisions, isTrade, leadKey, TRADES } from '../lib/orlando.js';
import { renderDigest, leadsCsv, sendEmail, esc } from '../lib/email.js';
import { buildHistory, pickHistory } from '../lib/history.js';

const env = process.env;
const DRY = process.argv.includes('--dry-run');
const RESEND = process.argv.includes('--resend-today');
const ONLY = (process.argv.find(a => a.startsWith('--to=')) || '').slice(5).toLowerCase();
const STATE_FILE = '.state/delivery.json';
const KEEP_DAYS = 30;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const etDate = (offsetDays = 0) =>
  new Date(Date.now() - offsetDays * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

// ---- members ---------------------------------------------------------------

async function stripe(path) {
  const r = await fetch(`https://api.stripe.com/v1/${path}`, { headers: { Authorization: `Bearer ${env.STRIPE_SECRET}` } });
  if (!r.ok) throw new Error(`Stripe ${path}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

async function stripeList(path) {
  const out = [];
  let after = '';
  for (;;) {
    const page = await stripe(`${path}${path.includes('?') ? '&' : '?'}limit=100${after ? `&starting_after=${after}` : ''}`);
    out.push(...page.data);
    if (!page.has_more) return out;
    after = page.data[page.data.length - 1].id;
  }
}

// The dropdown's option keys should be the trade ids, but match the labels too in case they aren't.
function tradeFrom(value) {
  const v = String(value || '').toLowerCase();
  if (isTrade(v)) return v;
  if (/landsc|lawn/.test(v)) return 'landscaping';
  if (/roof/.test(v)) return 'roofing';
  if (/pool|screen/.test(v)) return 'pools';
  if (/hvac|electric|solar/.test(v)) return 'hvac';
  return '';
}

async function stripeMembers(warnings) {
  if (!env.STRIPE_SECRET) return [];
  const [sessions, subs] = await Promise.all([
    stripeList('checkout/sessions?status=complete'),
    stripeList('subscriptions?status=all'),
  ]);
  const subById = new Map(subs.map(s => [s.id, s]));
  const members = [];
  for (const s of sessions) {
    const sub = s.mode === 'subscription' && subById.get(s.subscription);
    if (!sub || !['active', 'trialing', 'past_due'].includes(sub.status)) continue;
    const fields = s.custom_fields || [];
    const tradeField = fields.find(f => f.type === 'dropdown') || {};
    const trade = tradeFrom(tradeField.dropdown?.value);
    const email = (s.customer_details?.email || '').toLowerCase();
    const company = fields.find(f => f.type === 'text')?.text?.value || '';
    if (!trade || !email) { warnings.push(`Stripe subscription ${sub.id} (${email || 'no email'}) has no usable trade, skipped.`); continue; }
    members.push({ id: sub.id, email, trade, company, startedAt: sub.created * 1000 });
  }
  return members;
}

function compMembers(warnings) {
  return (env.COMP_MEMBERS || '').split(',').map(s => s.trim()).filter(Boolean).flatMap(entry => {
    const [email, trade] = entry.split(':').map(s => s.trim().toLowerCase());
    if (!email || !isTrade(trade)) { warnings.push(`COMP_MEMBERS entry "${entry}" should look like email:trade, skipped.`); return []; }
    return [{ id: `comp:${email}:${trade}`, email, trade, company: '', startedAt: 0 }];
  });
}

// ---- run -------------------------------------------------------------------

const warnings = [];
const prior = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : null;
const state = prior || { seen: {}, members: {} };
const today = etDate();

// Two triggers start this job (Cloudflare's cron, and GitHub's schedule as a backup), so a full run sends once a day.
if (!DRY && !ONLY && state.deliveredOn === today) {
  console.log(`Already delivered today (${today}), nothing to do.`);
  process.exit(0);
}

const { all } = await fetchLeads(10); // 10 days: code cases can land in the city data a few days late
await addOwners(all);
// First run (or lost state): only yesterday-and-later counts as new, so nobody gets a week of "new" leads.
const fresh = all.filter(l => {
  if (!prior) return l.date >= etDate(1);
  const seenOn = state.seen[leadKey(l)];
  return !seenOn || (RESEND && seenOn === today);
});

// History lists (aging roofs, A/C, pools, new homeowners...): rebuilt weekly, kept beside the state in the cache.
const HISTORY_FILE = '.state/history.json';
let history = fs.existsSync(HISTORY_FILE) ? JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')) : null;
if (!history || Date.now() - Date.parse(history.builtAt) > 6.5 * 864e5) {
  try {
    history = await buildHistory();
    fs.mkdirSync('.state', { recursive: true });
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(history));
  } catch (e) {
    warnings.push(`History lists not rebuilt (${e.message})${history ? ", using last week's" : ', so no picks today'}.`);
  }
}
state.historySent ||= {}; // member id -> parcel ids already picked for them
const rejected = new Set(state.rejected || []); // "list:parcel" that failed the appraiser check
const verified = new Map(); // one appraiser check per home per run, shared across members

let members = [...await stripeMembers(warnings), ...compMembers(warnings)];
if (ONLY) members = members.filter(m => m.email === ONLY);

const sent = [], failed = [];
const freshByTrade = {};
for (const trade of Object.keys(TRADES)) freshByTrade[trade] = forTrade(fresh, trade);

for (const m of members) {
  // New members get the last 7 days as a welcome. On a first run, only the ones who joined in the last 3 days.
  const welcome = !state.members[m.id] && (prior || Date.now() - m.startedAt < 3 * 864e5);
  const rows = welcome ? forTrade(all.filter(l => l.date >= etDate(7)), m.trade) : freshByTrade[m.trade];
  // A quiet day still gets a short email, so members never wonder whether the feed broke.
  const weekCount = groupSubdivisions(forTrade(all.filter(l => l.date >= etDate(7)), m.trade)).length;

  const sentBefore = new Set(state.historySent[m.id] || []);
  // Skip homes already in today's leads, too, so nothing shows up twice.
  const skip = new Set([...sentBefore, ...rows.map(l => l.parcel).filter(Boolean)]);
  const extras = history ? await pickHistory(history, m.trade, skip, rejected, verified) : [];

  const t = TRADES[m.trade];
  const leads = groupSubdivisions(rows).sort((a, b) => b.date.localeCompare(a.date));
  const html = renderDigest({ trade: m.trade, leads, mode: welcome ? 'welcome' : 'daily', siteUrl: env.SITE_URL, manageUrl: env.MANAGE_URL, weekCount, extras });
  const picks = extras.length ? `, plus ${extras.length} prospects` : '';
  const subject = welcome
    ? (leads.length ? `Welcome to JobsiteFeed: ${leads.length} ${t.noun} leads from the last 7 days${picks}` : 'Welcome to JobsiteFeed')
    : leads.length ? `${leads.length} new ${t.noun} leads in Orlando${picks}`
    : extras.length ? `${extras.length} ${t.noun} prospects in Orlando today` : `No new ${t.noun} leads in Orlando today`;
  const csvRows = [...rows, ...extras];
  const csv = csvRows.length ? { filename: `jobsitefeed-${m.trade}-${today}.csv`, content: leadsCsv(csvRows, m.trade) } : null;

  if (DRY) {
    fs.mkdirSync('.preview', { recursive: true });
    fs.writeFileSync(`.preview/${m.email.replace(/[^a-z0-9]+/g, '_')}-${m.trade}.html`, html);
    if (csv) fs.writeFileSync(`.preview/${csv.filename}`, csv.content);
    sent.push({ ...m, count: leads.length, picks: extras.length, welcome });
    continue;
  }
  try {
    // Recurring mail with an unsubscribe header gets a little more trust from Gmail and Yahoo.
    const unsubscribe = [`<mailto:${env.OWNER_EMAIL || 'hello@jobsitefeed.com'}?subject=Cancel%20my%20JobsiteFeed>`, env.MANAGE_URL && `<${env.MANAGE_URL}>`].filter(Boolean).join(', ');
    await sendEmail(env, { to: m.email, subject, html, replyTo: env.OWNER_EMAIL, attachments: csv ? [csv] : undefined, headers: { 'List-Unsubscribe': unsubscribe } });
    state.members[m.id] ||= today;
    state.historySent[m.id] = [...sentBefore, ...extras.map(l => l.parcel)];
    sent.push({ ...m, count: leads.length, picks: extras.length, welcome });
  } catch (e) {
    failed.push({ ...m, error: e.message });
  }
  await sleep(600); // stay under Resend's rate limit
}

// Remember what went out. Everything fresh is marked seen even for trades with no members yet,
// so a member who joins next week isn't sent last week's leads as "new".
if (!DRY && !ONLY) {
  for (const l of fresh) state.seen[leadKey(l)] = today;
  const cutoff = etDate(KEEP_DAYS);
  for (const [k, d] of Object.entries(state.seen)) if (d < cutoff) delete state.seen[k];
  for (const m of members) if (!state.members[m.id] && !failed.some(f => f.id === m.id)) state.members[m.id] = today;
  state.deliveredOn = today;
  state.rejected = [...rejected];
  fs.mkdirSync('.state', { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state));
}

// ---- report ----------------------------------------------------------------

const lines = [
  `${DRY ? 'DRY RUN. ' : ''}${prior ? '' : 'First run (no saved state): only leads dated yesterday or later counted as new. '}${fresh.length} new records today.`,
  ...Object.entries(freshByTrade).map(([t, ls]) => `${TRADES[t].short}: ${ls.length} new`),
  `Members: ${members.length}. Emailed: ${sent.length}${failed.length ? `. FAILED: ${failed.length}` : ''}.`,
  ...sent.map(m => `  sent ${m.email} (${m.trade}${m.welcome ? ', welcome' : ''}): ${m.count ? `${m.count} leads` : 'no new leads'}, ${m.picks} picks`),
  history ? `History lists built ${history.builtAt.slice(0, 10)}: ${Object.entries(history.lists).map(([k, v]) => `${k} ${v.length}`).join(', ')}.` : 'No history lists.',
  ...failed.map(m => `  FAILED ${m.email} (${m.trade}): ${m.error}`),
  ...warnings.map(w => `  warning: ${w}`),
];
console.log(lines.join('\n'));

if (!DRY && env.OWNER_EMAIL && env.RESEND_API_KEY && (members.length || failed.length || warnings.length)) {
  await sendEmail(env, {
    to: env.OWNER_EMAIL,
    subject: `${failed.length ? 'PROBLEM: ' : ''}JobsiteFeed delivery: ${sent.length} sent${failed.length ? `, ${failed.length} failed` : ''}`,
    html: `<pre style="font:13px/1.5 monospace">${esc(lines.join('\n'))}</pre>`,
  }).catch(e => console.error('Owner report failed:', e.message));
}
if (failed.length) process.exitCode = 1;
