// City of Orlando open data -> trade-tagged leads.
// Sources (all public records, Socrata API, no key needed):
//   ryhf-m453  Permit applications (issued permits, contractor + owner)
//   k6e8-nw6w  Code enforcement cases
//   7388-4re5  Business tax receipts (new businesses)

const BASE = 'https://data.cityoforlando.net/resource';

// noun reads naturally in "26 ___ leads"
export const TRADES = {
  landscaping: { label: 'Landscaping & lawn', short: 'Landscaping', noun: 'landscaping' },
  roofing:     { label: 'Roofing', short: 'Roofing', noun: 'roofing' },
  pools:       { label: 'Pools & screen enclosures', short: 'Pools', noun: 'pool' },
  hvac:        { label: 'HVAC, electrical & solar', short: 'HVAC / Electrical / Solar', noun: 'HVAC, electrical and solar' },
};

export const isTrade = t => Object.prototype.hasOwnProperty.call(TRADES, t);

const daysAgo = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
// City text can contain long dashes; the site and emails never show them.
const clean = s => (s || '').replace(/\s*[–—]\s*/g, ' - ').replace(/\s+/g, ' ').trim();
const money = n => (n > 0 ? '$' + Math.round(n).toLocaleString('en-US') : '');
const title = s => clean(s).toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());

async function soql(id, params) {
  const url = `${BASE}/${id}.json?${new URLSearchParams(params)}`;
  const r = await fetch(url, { cf: { cacheTtl: 1800, cacheEverything: true } });
  if (!r.ok) throw new Error(`Orlando ${id}: HTTP ${r.status}`);
  return r.json();
}

// ---- classification -------------------------------------------------------

function tagPermit(p) {
  const type = p.application_type || '';
  // Engineering/fire/floodplain permits shadow the real building permit (same name, $0 value).
  if (/^(Engineering|Fire Permit|FloodPlain)$/i.test(type)) return { tags: [], why: '' };
  const name = (p.project_name || '').toUpperCase();
  const residential = /residential/i.test(p.plan_review_type || '');
  const newBuild = type === 'Building Permit' && p.worktype === 'New';
  const newHome = newBuild && residential;
  const tags = new Set();
  let why = '';

  if (/RE-?ROOF|ROOF/.test(name)) { tags.add('roofing'); why = 'Roof permit. Neighbors on this street often have roofs the same age.'; }
  if (/POOL|\bSPA\b|SCREEN/.test(name)) { tags.add('pools'); why ||= 'Pool or screen enclosure project.'; }
  if (/FENCE|LANDSCAP|IRRIGAT|SOD\b/.test(name)) { tags.add('landscaping'); why ||= 'Site and yard work permitted.'; }
  if (/HVAC|A\/C|\bAC\b|SOLAR|GENERATOR|HEAT PUMP/.test(name)) { tags.add('hvac'); why ||= 'HVAC, solar or generator project.'; }
  if (['Electrical', 'Mechanical Permit', 'GAS'].includes(type)) { tags.add('hvac'); why ||= `${type.replace(' Permit', '')} permit pulled.`; }
  if (newHome) { ['landscaping', 'pools', 'hvac'].forEach(t => tags.add(t)); why ||= 'New home under construction: sod, pool, screen and HVAC buyers.'; }
  else if (newBuild) { ['landscaping', 'hvac'].forEach(t => tags.add(t)); why ||= 'New commercial building: landscaping and maintenance contracts.'; }
  if (/ADDITION/.test(name)) { ['hvac', 'roofing'].forEach(t => tags.add(t)); why ||= 'Home addition: new roofline and HVAC load.'; }
  return { tags: [...tags], why };
}

const CODE_TRADES = {
  LOT:  { tags: ['landscaping'], why: 'Lot violation (overgrowth, debris). Owner has to fix it.' },
  TREE: { tags: ['landscaping'], why: 'Tree violation. Owner has to fix it.' },
  POOL: { tags: ['pools'], why: 'Pool violation (often a green or unsafe pool). Owner has to fix it.' },
};

// Housing cases cover everything from pests to mold, so only route the ones that name a trade.
function tagHousing(name) {
  const tags = [];
  if (/ROOF|LEAK|WATER DAMAGE|CEILING/.test(name)) tags.push('roofing');
  if (/A\/C|\bAC\b|AIR COND|HEAT|COOLING|ELECTRIC|WIRING|NO UTILITIES/.test(name)) tags.push('hvac');
  return tags.length ? { tags, why: 'Housing code case. The owner is required to make repairs.' } : null;
}

// "OFD REFERRAL;UNIT B;NO UTILITIES;WATER DAMAGE" -> "No Utilities, Water Damage"
const caseLabel = s => title((s || '').split(';').filter(p => !/^\s*(OFD REFERRAL|UNIT\b.*)\s*$/i.test(p)).join(', '));

// ---- normalize ------------------------------------------------------------

function fromPermit(p) {
  const { tags, why } = tagPermit(p);
  if (!tags.length || /^(NO ADDRESS)?$/i.test(clean(p.permit_address))) return null; // nowhere to send a crew
  return {
    kind: 'permit',
    date: (p.issue_permit_date || '').slice(0, 10),
    what: title((p.project_name || `${p.application_type} ${p.worktype || ''}`).replace(/^PP\s*-\s*/i, '')),
    type: clean(`${p.application_type || ''}${p.worktype ? ' · ' + p.worktype : ''}`),
    address: clean(p.permit_address),
    neighborhood: clean(p.neighborhood),
    value: money(+p.estimated_cost),
    owner: title(p.parcel_owner_name || p.property_owner_name),
    contractor: clean(p.contractor_name || p.contractor),
    phone: clean(p.contractor_phone_number),
    email: '',
    id: p.permit_number,
    why, tags,
  };
}

function fromCase(c) {
  if (/closed/i.test(c.caseinfostatus || '')) return null; // already fixed, no job left
  const map = c.casetype === 'H' ? tagHousing((c.casename || '').toUpperCase()) : CODE_TRADES[c.casetype];
  if (!map) return null;
  // case_comments is deliberately dropped: it can name the neighbor who complained.
  return {
    kind: 'code',
    date: (c.casedt || '').slice(0, 10),
    what: caseLabel(c.casename) || title(c.case_type),
    type: `Code case · ${clean(c.case_type)} · ${clean(c.caseinfostatus)}`,
    address: clean(c.derived_address).replace(/\s+ORLANDO FL$/i, ''),
    neighborhood: clean(c.nbrhd_descript),
    value: money(+c.parassdvalue) && `Assessed ${money(+c.parassdvalue)}`,
    owner: '', contractor: '', phone: '', email: '',
    id: c.apno,
    why: map.why, tags: map.tags,
  };
}

function fromBusiness(b) {
  // Mobile and home-based businesses have no property to maintain.
  if (/VARIOUS|MOBILE/i.test(b.business_address || '') || /PEDDLER|HOME OCC|VENDOR|SOLICIT/i.test(b.license_type || '')) return null;
  return {
    kind: 'business',
    date: (b.business_open_date || '').slice(0, 10),
    what: clean(b.business_name),
    type: `New business · ${title(b.license_type)}`,
    address: clean(b.business_address).replace(/,\s*ORLANDO,\s*FL$/i, ''),
    neighborhood: clean(b.neighborhood_name),
    value: '',
    owner: clean(b.business_owner_name),
    contractor: '',
    phone: clean(b.phone),
    email: clean(b.business_email),
    id: b.case_number,
    why: 'New business just opened. Pitch a maintenance contract before a competitor does.',
    tags: ['landscaping', 'hvac'],
  };
}

// A builder pulling permits for a whole subdivision shows up as dozens of near-identical
// rows. Collapse 3+ new-build permits of the same type, owner and neighborhood into one lead.
export function groupSubdivisions(leads) {
  const groups = new Map();
  const out = [];
  for (const l of leads) {
    if (l.kind === 'permit' && / · New$/.test(l.type) && l.owner && l.neighborhood) {
      const key = `${l.type}|${l.owner}|${l.neighborhood}`;
      if (!groups.has(key)) { groups.set(key, []); out.push(key); }
      groups.get(key).push(l);
    } else out.push(l);
  }
  return out.flatMap(item => {
    if (typeof item !== 'string') return [item];
    const g = groups.get(item);
    if (g.length < 3) return g;
    const first = g[0];
    const values = g.map(l => +l.value.replace(/[^\d]/g, '')).filter(Boolean);
    const addresses = [...new Set(g.map(l => l.address))];
    const permitType = first.type.replace(/ · New$/, '');
    return [{
      ...first,
      what: permitType === 'Building Permit'
        ? `${addresses.length} new homes in ${first.neighborhood}`
        : `${g.length} new-home ${permitType.replace(/ Permit$/, '').toLowerCase()} permits in ${first.neighborhood}`,
      address: addresses.slice(0, 3).join('; ') + (addresses.length > 3 ? ` +${addresses.length - 3} more` : ''),
      addresses,
      value: values.length ? `${money(Math.min(...values))} to ${money(Math.max(...values))} each` : '',
      id: '',
      why: 'A builder is putting up a batch of new homes here: sod, pools, screens and HVAC, all on one street.',
      tags: [...new Set(g.flatMap(l => l.tags))],
    }];
  });
}

// ---- public API -----------------------------------------------------------

export async function fetchLeads(days = 7) {
  const since = daysAgo(days);
  const until = daysAgo(-1); // the city's data has typo'd future dates (e.g. year 8201)
  const [permits, cases, businesses] = await Promise.all([
    soql('ryhf-m453', { $where: `issue_permit_date >= '${since}'`, $order: 'issue_permit_date DESC', $limit: 5000 }),
    soql('k6e8-nw6w', { $where: `casedt >= '${since}'`, $order: 'casedt DESC', $limit: 5000 }),
    soql('7388-4re5', { $where: `business_open_date >= '${since}' AND business_open_date < '${until}'`, $order: 'business_open_date DESC', $limit: 2000 }),
  ]);
  const seen = new Set();
  const leads = [
    ...permits.map(fromPermit),
    ...cases.map(fromCase),
    ...businesses.map(fromBusiness),
  ].filter(l => {
    if (!l) return false;
    const key = `${l.kind}|${l.address}|${l.what}|${l.date}`;
    return !seen.has(key) && seen.add(key);
  }).sort((a, b) => b.date.localeCompare(a.date));
  const grouped = groupSubdivisions(leads).sort((a, b) => b.date.localeCompare(a.date));
  // all = one row per record (for "already sent" tracking and CSVs); leads = grouped for reading.
  return { since, raw: { permits: permits.length, cases: cases.length, businesses: businesses.length }, all: leads, leads: grouped };
}

// Stable identity for a single record, used to remember what members have already been sent.
export const leadKey = l => `${l.kind}|${l.id || `${l.address}|${l.what}|${l.date}`}`;

export const forTrade = (leads, trade) => leads.filter(l => l.tags.includes(trade));

export function countByTrade(leads) {
  const out = {};
  for (const t of Object.keys(TRADES)) {
    const ls = forTrade(leads, t);
    out[t] = { total: ls.length, permit: 0, code: 0, business: 0 };
    for (const l of ls) out[t][l.kind]++;
  }
  return out;
}

// Public preview: enough to prove the data is real, not enough to use it.
export function mask(l) {
  const { addresses, ...rest } = l;
  return {
    ...rest,
    address: l.address.replace(/(^|;\s*)\d+[A-Z]?\s+/g, '$1•••• '),
    owner: l.owner ? l.owner.split(' ')[0].slice(0, 1) + '••••' : '',
    phone: l.phone ? '(•••) •••-••••' : '',
    email: l.email ? '••••@••••' : '',
    id: '',
  };
}
