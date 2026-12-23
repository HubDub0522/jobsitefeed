// Finds business emails on contractors' own websites for prospects that have a phone but no email.
// node scripts/find-emails.mjs outreach/orlando-prospects.csv [extra-sites.json]
// A site only counts if it shows the company's phone number or its full name, so a lookalike domain is never used.
// Results are cached in outreach/web-emails.json; rerunning only checks companies not tried yet.
// extra-sites.json: { "Company Name": "https://their-site.com" } for sites found by hand or by search.
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';

const [csvFile, extraFile] = process.argv.slice(2);
const cacheFile = path.join(path.dirname(csvFile), 'web-emails.json');
const cache = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : {};
const extra = extraFile ? JSON.parse(fs.readFileSync(extraFile, 'utf8')) : {};

// ---- csv ---------------------------------------------------------------------------
function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows.filter(r => r.length > 1);
  return { head, rows: body.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? '']))) };
}
const cellOut = v => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

// ---- candidates ------------------------------------------------------------------------
const GENERIC = /\b(LLC|L L C|INC|INCORPORATED|CORP|CORPORATION|CO|COMPANY|LTD|LP|LLP|PA|PLLC|THE|OF|DBA|USA)\b/g;
function domains(company) {
  const base = company.toUpperCase().replace(/\(.*?\)/g, ' ').replace(/,?\s*D\/B\/A\b.*$/, '').replace(/&/g, ' AND ').replace(/[^A-Z0-9 ]/g, ' ').replace(GENERIC, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!base) return [];
  const forms = new Set([base.replace(/ /g, ''), base.replace(/\band\b/g, '').replace(/\s+/g, ''), base.replace(/ and /g, 'n').replace(/ /g, '')]);
  // "Mills Air" also tends to live at millsairconditioning.com / millsac.com
  if (/ air$/.test(base)) forms.add(base.replace(/ /g, '') + 'conditioning');
  const out = [];
  for (const f of forms) {
    if (f.length < 4) continue;
    out.push(`${f}.com`, `${f}inc.com`, `${f}fl.com`, `${f}llc.com`, `${f}orlando.com`, `${f}.net`);
  }
  return [...new Set(out)];
}

// ---- fetch + read -------------------------------------------------------------------------
async function get(url) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 9000);
  try {
    const r = await fetch(url, { signal: ctl.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', Accept: 'text/html' } });
    if (!r.ok || !/html/i.test(r.headers.get('content-type') || '')) return null;
    return { url: r.url, html: (await r.text()).slice(0, 1_500_000) };
  } catch { return null; } finally { clearTimeout(t); }
}
const cfDecode = hex => { const k = parseInt(hex.slice(0, 2), 16); let s = ''; for (let i = 2; i < hex.length; i += 2) s += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ k); return s; };
const JUNK = /(example|domain|email|yourname|sentry|wixpress|wix\.com|godaddy|squarespace|sitelock|schema|w3\.org|png|jpe?g|gif|svg|webp|\.js$|\.css$|cloudflare|googleapis|duda|hibu|yext|nextdoor|angi|homeadvisor|thumbtack|houzz|bbb\.org|privacy|noreply|no-reply|donotreply|u003e)/i;
const FREE = /@(gmail|yahoo|hotmail|outlook|aol|icloud|live|msn|bellsouth|comcast|cfl\.rr|att|me|ymail)\./;
// Only addresses a visitor can see or click: scripts and styles carry font and plugin credits.
function emailsIn(html) {
  const found = new Set();
  const visible = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/gi, ' ');
  for (const m of visible.matchAll(/data-cfemail="([0-9a-f]+)"/gi)) found.add(cfDecode(m[1]));
  for (const m of visible.matchAll(/mailto:([^"'?>\s]+)/gi)) { try { found.add(decodeURIComponent(m[1])); } catch {} }
  for (const m of visible.replace(/<[^>]+>/g, ' ').matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,10}/gi)) found.add(m[0]);
  return [...found].map(e => e.trim().toLowerCase().replace(/^\/\//, '')).filter(e => /^[^\s@]+@[^\s@]+\.[a-z]{2,10}$/.test(e) && !JUNK.test(e));
}
// The company's own domain, or a free mailbox shown on its site. Any other domain is usually the web designer.
const sameOrg = (e, host) => { const d = e.split('@')[1]; const core = h => h.replace(/^www\./, '').split('.').slice(-2)[0]; return d === host || core(d) === core(host) || (core(d).length >= 8 && core(host).startsWith(core(d).slice(0, 8))); };
const phonesIn = html => new Set([...html.replace(/<[^>]+>/g, ' ').matchAll(/\(?\b(\d{3})\)?[\s.\-]*(\d{3})[\s.\-]*(\d{4})\b/g)].map(m => m[1] + m[2] + m[3]));
// "Rinaldi's Air & Heat" and "Rinaldis Air And Heat" must compare equal.
const flat = s => s.toUpperCase().replace(/&AMP;|&#0?38;/g, '&').replace(/['’`]/g, '').replace(/&|\bAND\b/g, ' ').replace(/[^A-Z0-9 ]/g, ' ');
const words = s => flat(s).replace(GENERIC, ' ').split(/\s+/).filter(w => w.length > 1);
function verified(html, company, phone) {
  if (phone && phonesIn(html).has(phone)) return 'phone';
  const raw = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');
  const text = flat(raw).replace(/\s+/g, ' ');
  const w = words(company);
  // A name match alone also needs the site to be in Florida: "C & S Electric" exists in many states.
  const florida = /\bFLORIDA\b|\bFL 3[234]\d{3}\b|\bORLANDO\b|\(?\b(407|321|689)\)?[ .-]?\d{3}[ .-]?\d{4}\b/.test(text);
  return w.length >= 2 && florida && text.includes(w.join(' ')) ? 'name' : '';
}
function pickEmail(list, site) {
  const host = new URL(site).hostname.replace(/^www\./, '');
  const ok = list.filter(e => sameOrg(e, host) || FREE.test(e));
  const pref = l => l.find(e => /^(info|office|contact|service|hello|sales|admin)@/.test(e)) || l[0];
  return pref(ok.filter(e => sameOrg(e, host))) || pref(ok) || '';
}

async function checkSite(start, company, phone) {
  const home = await get(start);
  if (!home) return null;
  const how = verified(home.html, company, phone);
  let emails = emailsIn(home.html);
  // Contact / about pages usually carry the address when the homepage only has a form.
  const links = [...home.html.matchAll(/href="([^"#]*?(contact|about)[^"#]*)"/gi)].map(m => { try { return new URL(m[1], home.url).href; } catch { return null; } })
    .filter(u => u && new URL(u).hostname === new URL(home.url).hostname);
  let how2 = how;
  for (const u of [...new Set(links)].slice(0, 3)) {
    const p = await get(u);
    if (!p) continue;
    emails = emails.concat(emailsIn(p.html));
    how2 ||= verified(p.html, company, phone);
  }
  if (!how2) return { site: home.url, verified: '' };
  const host = new URL(home.url).hostname.replace(/^www\./, '');
  emails = [...new Set(emails)].filter(e => sameOrg(e, host) || FREE.test(e));
  return { site: home.url, verified: how2, email: pickEmail(emails, home.url), all: emails };
}

async function lookup(r) {
  const phone = r.phone.replace(/\D/g, '');
  const tries = extra[r.company] ? [extra[r.company]] : [];
  for (const d of domains(r.company)) {
    try { await dns.lookup(d); tries.push(`https://${d}`); } catch {}
  }
  for (const u of tries) {
    const res = await checkSite(u, r.company, phone);
    if (res?.verified) return res;
  }
  return { tried: tries.length };
}

// ---- run --------------------------------------------------------------------------------------
const { head, rows } = parseCsv(fs.readFileSync(csvFile, 'utf8').replace(/^﻿/, ''));
const todo = rows.filter(r => !r.email && r.phone && (!cache[r.company] || (extra[r.company] && !cache[r.company].verified)));
console.error(`checking ${todo.length} companies`);
let done = 0, hits = 0;
const queue = [...todo];
await Promise.all(Array.from({ length: 12 }, async () => {
  for (let r; (r = queue.shift());) {
    cache[r.company] = await lookup(r);
    if (cache[r.company].email) hits++;
    if (++done % 50 === 0) { console.error(`${done}/${todo.length}, ${hits} emails`); fs.writeFileSync(cacheFile, JSON.stringify(cache, null, 1)); }
  }
}));
fs.writeFileSync(cacheFile, JSON.stringify(cache, null, 1));

// Merge back: website column, email from the verified site, priority recomputed.
const cols = head.includes('website') ? head : [...head.slice(0, head.indexOf('email_source') + 1), 'website', ...head.slice(head.indexOf('email_source') + 1)];
for (const r of rows) {
  const c = cache[r.company];
  if (c?.verified) r.website ||= c.site;
  if (!r.email && c?.email) {
    r.email = c.email;
    r.other_emails = (c.all || []).filter(e => e !== c.email).slice(0, 3).join('; ');
    r.email_source = `Company website (matched by ${c.verified})`;
    r.priority = +r.trade_permits_12mo >= 3 ? 'A' : 'B';
  }
}
rows.sort((a, b) => a.priority.localeCompare(b.priority) || b.trade_permits_12mo - a.trade_permits_12mo || b.orlando_permits_12mo - a.orlando_permits_12mo || a.company.localeCompare(b.company));
fs.writeFileSync(csvFile, '﻿' + [cols.join(','), ...rows.map(r => cols.map(k => cellOut(r[k])).join(','))].join('\r\n') + '\r\n');
const verifiedSites = Object.values(cache).filter(c => c.verified).length;
console.log(JSON.stringify({ checked: todo.length, sites_found: verifiedSites, emails_found: Object.values(cache).filter(c => c.email).length }));
