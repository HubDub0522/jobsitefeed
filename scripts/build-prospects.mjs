// Orlando-area contractor prospect list for JobsiteFeed outreach.
// Run: download https://www2.myfloridalicense.com/sto/file_download/extracts/CONSTRUCTIONLICENSE_1.csv, then
// node scripts/build-prospects.mjs CONSTRUCTIONLICENSE_1.csv outreach   (outreach/ is gitignored: it holds contact data)
import fs from 'node:fs';
import path from 'node:path';

const [dbprFile, outDir] = process.argv.slice(2);
const ORL = 'https://data.cityoforlando.net/resource';
const SINCE = '2025-12-23';

async function soqlAll(id, params) {
  const rows = [];
  for (let offset = 0; ; offset += 50000) {
    const url = `${ORL}/${id}.json?${new URLSearchParams({ ...params, $limit: 50000, $offset: offset, $order: ':id' })}`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${id} HTTP ${r.status} ${await r.text()}`);
    const page = await r.json();
    rows.push(...page);
    if (page.length < 50000) return rows;
  }
}

// ---- normalising -------------------------------------------------------------
const SUFFIX = /\b(LLC|L L C|INC|INCORPORATED|CORP|CORPORATION|CO|COMPANY|LTD|LP|LLP|PA|PLLC|THE|OF|AND|DBA)\b/g;
const normName = s => (s || '').toUpperCase().replace(/&/g, ' AND ').replace(/[^A-Z0-9 ]/g, ' ').replace(SUFFIX, ' ').replace(/\s+/g, ' ').trim();
const digits = s => { const d = (s || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''); return d.length === 10 && !/^(\d)\1+$/.test(d) ? d : ''; };
const fmtPhone = d => d ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : '';
const title = s => (s || '').toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()).replace(/\b(Llc|Inc|Corp|Co|Pa|Lp|Llp|Ii|Iii|Hvac|Usa|Fl)\b/g, w => w.toUpperCase());
const okEmail = e => /^[^\s@,;]+@[^\s@,;]+\.[a-z]{2,}$/i.test(e || '') && !/@(city|cityoforlando)\./i.test(e);
const FREE = /@(gmail|yahoo|hotmail|outlook|aol|icloud|live|msn|bellsouth|comcast|cfl\.rr|att|me|ymail|protonmail)\./i;

// What a contractor does, from its name. Order matters: a "Roofing & Solar" company is a roofer.
function tradeFromName(n) {
  const s = (n || '').toUpperCase();
  if (/ROOF/.test(s)) return 'roofing';
  if (/\bPOOLS?\b|\bSPAS?\b|SCREEN|ENCLOSURE|POOL/.test(s)) return 'pools';
  if (/LAWN|LANDSCAP|\bTREES?\b|IRRIGAT|\bSOD\b|NURSER|GROUNDS|\bYARD|TURF|ARBOR/.test(s)) return 'landscaping';
  if (/AIR COND|\bAIR (AND|&) HEAT|\bAIR (SOLUTIONS|SERVICES?|PROS?|EXPERTS?|MASTERS?|DOCTORS?|SYSTEMS)\b|HVAC|COOLING|HEATING|\bA ?\/ ?C\b|MECHANICAL|REFRIGERAT|COMFORT|CLIMATE|ELECTRIC|SOLAR|GENERATOR/.test(s)) return 'hvac';
  return '';
}
function tradeFromPermit(p) {
  const n = (p.project_name || '').toUpperCase(), t = p.application_type || '';
  if (/ROOF/.test(n)) return 'roofing';
  if (/POOL|\bSPA\b|SCREEN ENCL|ENCLOSURE/.test(n)) return 'pools';
  if (/IRRIGAT|LANDSCAP/.test(n)) return 'landscaping';
  if (/SOLAR|PHOTOVOLT|\bPV\b|HVAC|A\/C|\bAC\b|HEAT PUMP|GENERATOR/.test(n) || ['Electrical', 'Mechanical Permit'].includes(t)) return 'hvac';
  return '';
}
const DBPR_TRADE = { CCC: 'roofing', RC: 'roofing', CPC: 'pools', RP: 'pools', PCC: 'pools', CAC: 'hvac', RA: 'hvac', CMC: 'hvac', RM: 'hvac', CVC: 'hvac', RV: 'hvac' };
const COUNTY = { 58: 'Orange', 59: 'Osceola', 69: 'Seminole' };
// Not buyers: permit runners, inspectors, suppliers, fire/alarm/sign/low-voltage trades, and businesses
// that only share a keyword (Tree House Pediatrics, Nails & Spa).
const NOT_CONTRACTOR = /PERMIT|INSPECT|LIFE SAFETY|FIRETRONIC|ENGINEER|ARCHITECT|EXHIBITION|ZERO ?REZ|FLOOR COVERING|SUPPLY|SUPPLIES|PEDIATRIC|NAILS|SALON|APARTMENT|CONDOMINIUM|EXPRESS|CONSULT|AIRLINE|AIRPORT|AVIATION|AIRCRAFT|SPRINKLER|\bFIRE\b|\bSIGNS?\b|SECURITY|ALARM|LOW VOLTAGE|TELECOM|COMMUNICATIONS|\bDATA\b|CABLING|ELEVATOR|EQUIPMENT|DISTRIBUT|WHOLESALE|RENTAL|INSURANCE|REALTY|HOTEL|RESORT|RESTAURANT|CAFE|MEDICAL|DENTAL|CHURCH|SCHOOL|ACADEMY|UNIVERSITY|HOSPITAL|HEALTH|CLEANING|JANITOR|CAR WASH|\bAUTO\b|MOTORS|TRANSPORT|FREIGHT|LOGISTICS|STAFFING|CONVERGINT|JOHNSON CONTROLS|SIEMENS|HONEYWELL/;
const BTR_TRADE_TYPES = ['LAWN MAINT SERVICE', 'LANDSCAPING', 'POOLS/SPA/BATH', 'CONTRA NOT DBPR', 'CONTRACTOR DBPR', 'BUILD CONTRA', 'RES CONTRA', 'GENERAL CONTRACTOR', 'SERVICE'];
// Mass-production builders and utilities pull lots of permits but will not buy a lead feed.
const SKIP = /\b(PULTE|LENNAR|D R HORTON|DR HORTON|TAYLOR MORRISON|MERITAGE|KB HOME|DUKE ENERGY|ORLANDO UTILITIES|OUC\b|TOLL BROTHERS|M I HOMES|MI HOMES|DREAM FINDERS|DAVID WEEKLEY|ASHTON WOODS|BEAZER|NVR|RYAN HOMES|SPECTRUM|CHARTER COMM|AT ?& ?T|FRONTIER|COMCAST|CITY OF ORLANDO|ORANGE COUNTY)\b/;

// ---- load ------------------------------------------------------------------------
console.error('permits...');
const permits = await soqlAll('ryhf-m453', {
  $select: 'contractor,contractor_name,contractor_address,contractor_phone_number,application_type,project_name,issue_permit_date',
  $where: `issue_permit_date >= '${SINCE}' AND application_type in ('Building Permit','Electrical','Mechanical Permit','GAS')`,
});
console.error('business tax receipts...');
const btr = await soqlAll('7388-4re5', {
  $select: 'business_name,business_owner_name,business_address,business_mailing_address,phone,business_email,license_type,license_status,last_licensed_issue_date',
  $where: `business_email IS NOT NULL OR license_type in ('LAWN MAINT SERVICE','LANDSCAPING','POOLS/SPA/BATH','CONTRA NOT DBPR','CONTRACTOR DBPR','BUILD CONTRA','RES CONTRA')`,
});
console.error('dbpr...');
const dbpr = fs.readFileSync(dbprFile, 'latin1').split(/\r?\n/).filter(Boolean).map(l => l.slice(1, -1).split('","'))
  .filter(r => COUNTY[r[11]] && DBPR_TRADE[r[1]] && r[13] === 'C' && r[14] === 'A');

// ---- build companies -----------------------------------------------------------------
const companies = new Map();   // key -> company
const byPhone = new Map();     // phone digits -> key
function company(name) {
  const key = normName(name);
  if (!key) return null;
  if (!companies.has(key)) companies.set(key, { key, name: name.trim(), contacts: new Set(), emails: new Map(), phones: new Set(), addr: '', permits: { roofing: 0, pools: 0, hvac: 0, landscaping: 0, other: 0 }, total: 0, last: '', example: '', licenses: new Set(), county: '', btrTypes: new Set(), btrStatus: '', sources: new Set() });
  return companies.get(key);
}
const link = (c, phone) => { const d = digits(phone); if (d) { c.phones.add(d); if (!byPhone.has(d)) byPhone.set(d, c.key); } };

for (const p of permits) {
  const name = p.contractor_name || (p.contractor || '').replace(/^.*\((.*)\)\s*$/, '$1');
  if (!name || SKIP.test(normName(name))) continue;
  const c = company(name); if (!c) continue;
  c.sources.add('Orlando permits');
  const person = (p.contractor || '').match(/^([^(]+)\(/)?.[1]?.trim();
  if (person && normName(person) !== c.key) c.contacts.add(title(person));
  link(c, p.contractor_phone_number);
  if (!c.addr && p.contractor_address) c.addr = p.contractor_address;
  const t = tradeFromPermit(p) || 'other';
  c.permits[t]++; c.total++;
  const d = (p.issue_permit_date || '').slice(0, 10);
  if (d > c.last) { c.last = d; c.example = (p.project_name || p.application_type || '').replace(/^PP\s*-\s*/i, ''); }
}

for (const r of dbpr) {
  const [, cls, person, dba, , a1, , , city, st, zip, cc] = r;
  const name = dba || person;
  const k = normName(name);
  const c = companies.get(k) || company(name);
  c.sources.add('FL license');
  c.licenses.add(`${cls}${r[12]}`);
  c.county ||= COUNTY[cc];
  if (dba && person) c.contacts.add(title(person.replace(/^([^,]+),\s*(.*)$/, '$2 $1')));
  if (!c.addr) c.addr = `${a1},${city}, ${st} ${zip.slice(0, 5)}`;
}

for (const b of btr) {
  const email = (b.business_email || '').trim().toLowerCase();
  const phoneKey = byPhone.get(digits(b.phone));
  let c = companies.get(normName(b.business_name)) || (phoneKey && companies.get(phoneKey));
  // A business known only from its city license must be registered as a contractor, lawn, pool or service business.
  const relevant = c || (BTR_TRADE_TYPES.includes(b.license_type) && (tradeFromName(b.business_name) || ['LAWN MAINT SERVICE', 'LANDSCAPING', 'POOLS/SPA/BATH'].includes(b.license_type)));
  if (!relevant || SKIP.test(normName(b.business_name)) || NOT_CONTRACTOR.test(normName(b.business_name))) continue;
  // Only keep businesses still around: open, or renewed in the last 2 years.
  const recent = b.license_status === 'Open' || (b.last_licensed_issue_date || '') >= '2024-12-01';
  if (!c && !recent) continue;
  c ||= company(b.business_name);
  c.sources.add('Orlando business license');
  if (okEmail(email)) c.emails.set(email, recent ? 'Orlando business license' : 'Orlando business license (lapsed)');
  link(c, b.phone);
  if (b.business_owner_name) c.contacts.add(title(b.business_owner_name));
  c.btrTypes.add(b.license_type);
  if (b.license_status === 'Open') c.btrStatus = 'Open'; else c.btrStatus ||= b.license_status || '';
  if (!c.addr) c.addr = b.business_mailing_address || b.business_address || '';
}

// ---- classify + rank ----------------------------------------------------------------
const TRADE_LABEL = { landscaping: 'Landscaping', roofing: 'Roofing', pools: 'Pools', hvac: 'HVAC/Electrical/Solar' };
const rows = [];
for (const c of companies.values()) {
  if (NOT_CONTRACTOR.test(c.key)) continue;
  let trade = tradeFromName(c.name);
  if (!trade) for (const l of c.licenses) { trade = DBPR_TRADE[l.replace(/\d+$/, '')]; if (trade) break; }
  if (!trade && [...c.btrTypes].some(t => /LAWN|LANDSCAP/.test(t))) trade = 'landscaping';
  if (!trade && [...c.btrTypes].some(t => /POOL/.test(t))) trade = 'pools';
  if (!trade) { // fall back to what they actually permit
    const [best, n] = Object.entries(c.permits).filter(([k]) => k !== 'other').sort((a, b) => b[1] - a[1])[0];
    if (n >= 2 && n >= c.total * 0.5) trade = best;
  }
  if (!trade) continue;
  const emails = [...c.emails.keys()];
  const email = emails.find(e => !FREE.test(e)) || emails[0] || '';
  const phone = [...c.phones][0] || '';
  const tradePermits = c.permits[trade];
  const priority = email && tradePermits >= 3 ? 'A' : email ? 'B' : phone && tradePermits >= 3 ? 'C' : phone ? 'D' : 'E';
  const addr = c.addr.replace(/\s+/g, ' ').trim();
  const city = (addr.match(/,\s*([A-Za-z .]+),\s*FL/i)?.[1] || '').trim();
  rows.push({
    priority,
    trade: TRADE_LABEL[trade],
    company: title(c.name),
    contact: [...c.contacts].filter(n => n.split(' ').length >= 2 && !/\b(LLC|INC|CORP|CO|COMPANY|SERVICES?|ROOFING|POOLS?|AIR|ELECTRIC|LAWN|LANDSCAPING|CONDIT)\b/i.test(n)).slice(0, 2).join('; '),
    email,
    other_emails: emails.filter(e => e !== email).join('; '),
    email_source: email ? c.emails.get(email) : '',
    phone: fmtPhone(phone),
    address: title(addr),
    city: title(city),
    county: c.county,
    orlando_permits_12mo: c.total,
    trade_permits_12mo: tradePermits,
    last_orlando_permit: c.last,
    recent_job: title(c.example),
    fl_licenses: [...c.licenses].join('; '),
    orlando_btr: c.btrStatus,
    sources: [...c.sources].join('; '),
  });
}
rows.sort((a, b) => a.priority.localeCompare(b.priority) || b.trade_permits_12mo - a.trade_permits_12mo || b.orlando_permits_12mo - a.orlando_permits_12mo || a.company.localeCompare(b.company));

// ---- write ----------------------------------------------------------------------------
fs.mkdirSync(outDir, { recursive: true });
const cols = Object.keys(rows[0]);
const cell = v => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
fs.writeFileSync(path.join(outDir, 'orlando-prospects.csv'), '﻿' + [cols.join(','), ...rows.map(r => cols.map(k => cell(r[k])).join(','))].join('\r\n') + '\r\n');

const tally = {};
for (const r of rows) { tally[r.trade] ||= { A: 0, B: 0, C: 0, D: 0, E: 0, total: 0 }; tally[r.trade][r.priority]++; tally[r.trade].total++; }
console.log(JSON.stringify({ permits: permits.length, btr: btr.length, dbpr: dbpr.length, rows: rows.length, tally }, null, 1));
