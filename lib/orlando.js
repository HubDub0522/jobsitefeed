// City of Orlando open data -> trade-tagged leads.
// Sources (all public records, Socrata API, no key needed):
//   ryhf-m453  Permit applications (issued permits, contractor + owner)
//   k6e8-nw6w  Code enforcement cases
//   7388-4re5  Business tax receipts (new businesses)
// Owner names and mailing addresses come from the Orange County Property Appraiser, by parcel (addOwners).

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

// Production builders bring their own sod, A/C and wiring crews, so their homes are only pool leads
// (buyers add the pool after closing).
const PRODUCTION = /\b(PULTE|LENNAR|D ?R HORTON|TAYLOR MORRISON|MERITAGE|KB HOME|M ?\/ ?I HOMES|DREAM FINDERS|DAVID WEEKLEY|ASHTON WOODS|BEAZER|TOLL BROTHERS|MATTAMY|PARK SQUARE|RYAN HOMES|JONES HOMES|BEACHLINE|TAVISTOCK|STANLEY MARTIN|CENTURY COMMUNITIES|HOLIDAY BUILDERS|MARONDA|ADAMS HOMES|ICI HOMES)\b/;

// Only building permits point at work nobody has been hired for yet: the neighbors of a reroof, the pool a new
// homeowner will want. Electrical, mechanical and gas permits are other contractors' jobs, already sold, so they
// aren't leads for anyone. One permit can mean different things to different trades, hence a "why" per trade.
// builder: trades that sell to the contractor on the permit (a new build is bid out to subs), so their phone is the
// contact. street: trades whose prospects are the neighbors, not this owner.
// Most reroof and pool permits are named for the owner ("MURRAY", "825 MCFALL AVE"), so the city's work type finds
// them, not the name. New homes in a subdivision get a roof permit per lot too, and those aren't reroofs.
const NEW_BUILD = /\bLOTS?\b|\bLOT ?#?\d|\bPH(ASE)?\b|\bPH ?-?[A-Z]?-?\d|\bPARCEL\b|\bADU\b|\bNEW (HOME|CONSTRUCTION|SFR)\b/;

function tagPermit(p) {
  const none = { why: {}, builder: [], street: [], label: '' };
  if ((p.application_type || '') !== 'Building Permit') return none;
  const name = (p.project_name || '').toUpperCase();
  const residential = /residential/i.test(p.plan_review_type || '');
  const house = p.plan_review_type === 'Residential 1/2';
  const isNew = p.worktype === 'New' && +p.estimated_cost >= 20000; // smaller "new" permits are sheds, slabs and signs
  const production = PRODUCTION.test(`${p.contractor_name || ''} ${p.contractor || ''} ${p.parcel_owner_name || ''} ${p.property_owner_name || ''}`.toUpperCase());
  const why = {}, builder = [], street = [];
  let label = ''; // what to call a permit whose name doesn't say

  const roofByType = !/ROOF/.test(name) && p.worktype === 'Roof' && house && !NEW_BUILD.test(name) && !production;
  if (/ROOF/.test(name) || roofByType) {
    if (roofByType) label = 'Reroof';
    why.roofing = 'Reroof permit. Neighbors on this street often have roofs the same age.';
    street.push('roofing');
    if (residential) why.hvac = 'New roof going on: the best time to pitch solar.';
  }
  const poolByType = !/\bPOOL|\bSPA\b/.test(name) && p.worktype === 'Pool' && house;
  if (/\bPOOL|\bSPA\b/.test(name) || poolByType) {
    if (poolByType) label = 'Pool permit';
    const commercial = !residential || /^SPC|HOTEL|RESORT|AQUATIC|CLUB|APART|CONDO/.test(name);
    why.pools = commercial ? 'Commercial pool project: pitch the ongoing service contract.' : 'New pool going in: screen enclosure, fencing and weekly service.';
    if (!commercial) why.hvac = 'New pool going in: pitch a pool heat pump.';
  }
  if (isNew && residential) {
    why.pools ||= 'New home under construction: a pool and screen enclosure buyer.';
    if (!production) {
      why.landscaping = 'New custom home: sod, irrigation and landscape install.';
      builder.push('landscaping');
      if (!why.hvac) { why.hvac = 'New custom home: builders often bid out HVAC, electrical and solar.'; builder.push('hvac'); }
    }
  } else if (isNew) {
    why.landscaping = 'New commercial building: landscape install and a maintenance contract.';
    builder.push('landscaping');
    if (!why.hvac) { why.hvac = 'New commercial building: bid the HVAC and electrical, then the service agreement.'; builder.push('hvac'); }
  }
  if (/ADDITION/.test(name) && residential) {
    why.hvac ||= 'Home addition: more square footage for the A/C to cover.';
    why.roofing ||= 'Home addition: a new roofline to tie in.';
  }
  return { why, builder, street, label };
}

const CODE_TRADES = {
  LOT:  { tags: ['landscaping'], why: 'Lot violation (overgrowth or debris). The owner has to fix it.' },
  TREE: { tags: ['landscaping'], why: 'Tree violation. The owner has to fix it.' },
  POOL: { tags: ['pools'], why: 'Pool violation, often a green or unsafe pool. The owner has to fix it.' },
};

// Housing cases cover everything from pests to mold, so only route the ones that name a trade.
function tagHousing(name) {
  const tags = [];
  if (/ROOF|LEAK|WATER DAMAGE|CEILING/.test(name)) tags.push('roofing');
  if (/A\/C|\bAC\b|AIR COND|HEAT|COOLING|ELECTRIC|WIRING|NO UTILITIES/.test(name)) tags.push('hvac');
  return tags.length ? { tags, why: 'Housing code case. The owner is required to make repairs.' } : null;
}

// Commercial cases are mostly graffiti and paperwork; keep the ones a trade can fix.
function tagCommercial(name) {
  const tags = [];
  if (/ROOF/.test(name)) tags.push('roofing');
  if (/OVERGROWN|GRASS|VEGETATION|LOT CLEAN|LANDSCAP|TREE|CARE OF PREMISE/.test(name)) tags.push('landscaping');
  if (/A\/C|\bAC\b|AIR COND|ELECTRIC|WIRING/.test(name)) tags.push('hvac');
  if (/\bPOOL|\bSPA\b/.test(name)) tags.push('pools');
  return tags.length ? { tags, why: 'Commercial property code case. The owner is required to fix it.' } : null;
}

function caseTrades(c) {
  const name = (c.casename || '').toUpperCase();
  if (c.casetype === 'H') return tagHousing(name);
  if (c.casetype === 'COMM') return tagCommercial(name);
  // Zoning cases that name a pool are unlocked gates and broken pool barriers.
  if (c.casetype === 'Z') return /\bPOOL|\bSPA\b/.test(name) ? { tags: ['pools'], why: 'Pool barrier or gate violation. The owner has to fix it.' } : null;
  return CODE_TRADES[c.casetype] || null;
}

// License types that mean a new physical location someone has to cool and maintain. Individual registrations
// (a doctor joining a hospital, a consultant working from home) aren't a new building.
const PREMISES = /RESTAURANT|TAKE OUT|BAR\/PACKAGE|RETAIL|RTAIL|BEAUTY PARLOR|BARBER|SALON|HEALTH SPA|AUTO SERV|AUTOMOBILE DEALER|CAR WASH|WAREHOUSE|^MANUFACTURER$|WHOLESALE|DISTRIBUTOR|APARTMENTS|HOTEL|MOTEL|PRIVATE SCHOOL|CHILD CARE|DAY CARE|HUMAN CARE|DANCE HALL|ENTERTAINMENT|AMUSEMENT (ARCADE|PARK)|ANIMAL KENNEL|VETERINARIAN|FUNERAL|LAUNDR|BRANCH BANK|COMMISSARY|FOOD PRODUCTS|PAWNBROKER|ART GALLERY/;
const GROUNDS = /APARTMENTS|HOTEL|MOTEL|PRIVATE SCHOOL|CHILD CARE|DAY CARE|HUMAN CARE|AUTOMOBILE DEALER|WAREHOUSE|^MANUFACTURER$|FUNERAL|ANIMAL KENNEL|AMUSEMENT PARK|RESTAURANT/;
const COMMERCIAL_POOL = /APARTMENTS|HOTEL|MOTEL|HEALTH SPA/;

// "OFD REFERRAL;UNIT B;NO UTILITIES;WATER DAMAGE" -> "No Utilities, Water Damage"
const caseLabel = s => title((s || '').split(';').filter(p => !/^\s*(OFD REFERRAL|UNIT\b.*)\s*$/i.test(p)).join(', '));

// ---- normalize ------------------------------------------------------------

// The city writes a missing address as blank, "NO ADDRESS", "NO ADDRESS ORLANDO FL" or just "ORLANDO FL".
const noAddress = a => /^(NO ADDRESS)?\s*(ORLANDO,? FL)?$/i.test(clean(a));

function fromPermit(p) {
  const { why: whyBy, builder, street, label } = tagPermit(p);
  const tags = Object.keys(whyBy);
  if (!tags.length || noAddress(p.permit_address)) return null; // nowhere to send a crew
  const name = title((p.project_name || `${p.application_type} ${p.worktype || ''}`).replace(/^PP\s*-\s*/i, ''));
  return {
    kind: 'permit',
    date: (p.issue_permit_date || '').slice(0, 10),
    what: label ? `${label} (${name})` : name, // "Reroof (Murray)"
    type: clean(`${p.application_type || ''}${p.worktype ? ' · ' + p.worktype : ''}`),
    address: clean(p.permit_address),
    neighborhood: clean(p.neighborhood),
    value: money(+p.estimated_cost),
    owner: title(p.parcel_owner_name || p.property_owner_name),
    contractor: clean(p.contractor_name || p.contractor),
    phone: clean(p.contractor_phone_number),
    email: '',
    parcel: (p.parcel_number || '').replace(/\D/g, ''),
    id: p.permit_number,
    why: whyBy[tags[0]], whyBy, tags, builder, street,
  };
}

function fromCase(c) {
  if (/closed/i.test(c.caseinfostatus || '')) return null; // already fixed, no job left
  const map = caseTrades(c);
  if (!map) return null;
  const address = noAddress(c.derived_address) ? '' : clean(c.derived_address).replace(/\s+ORLANDO FL$/i, '');
  const parcel = (c.parcel_id || '').replace(/\D/g, '');
  if (!address && !parcel) return null; // nowhere to send a crew or a letter
  // case_comments is deliberately dropped: it can name the neighbor who complained.
  return {
    kind: 'code',
    date: (c.casedt || '').slice(0, 10),
    what: caseLabel(c.casename) || title(c.case_type),
    // "Single Family Class II" -> "Single Family": the property type tells a contractor what they're walking up to.
    type: ['Code case', clean(c.case_type), title(c.pa_dordesc).replace(/\s+Class\s+[IVX]+$/i, '')].filter(Boolean).join(' · '),
    address, // a missing one is filled from the parcel by addOwners()
    neighborhood: clean(c.nbrhd_descript),
    value: money(+c.parassdvalue) && `Assessed ${money(+c.parassdvalue)}`,
    owner: '', contractor: '', phone: '', email: '',
    parcel, // owner is looked up later by addOwners()
    id: c.apno,
    why: map.why, tags: map.tags,
  };
}

function fromBusiness(b) {
  const type = (b.license_type || '').toUpperCase().trim();
  const address = clean(b.business_address);
  // Mobile businesses have no property to maintain.
  if (/VARIOUS|MOBILE/i.test(address) || !PREMISES.test(type)) return null;
  const whyBy = { hvac: 'New business just opened: pitch an HVAC service agreement before a competitor does.' };
  // A suite in a plaza means the landlord handles the grounds.
  if (GROUNDS.test(type) && !/\b(STE|SUITE|UNIT|APT|BLDG)\b|#/i.test(address)) whyBy.landscaping = 'New business on its own property: pitch a grounds maintenance contract.';
  if (COMMERCIAL_POOL.test(type)) whyBy.pools = 'New apartment, hotel or spa: pitch commercial pool service.';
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
    why: whyBy.hvac, whyBy,
    tags: Object.keys(whyBy),
  };
}

// A builder pulling permits for a whole subdivision shows up as dozens of near-identical
// rows. Collapse 3+ new-build permits of the same type, owner and neighborhood into one lead.
export function groupSubdivisions(leads) {
  const groups = new Map();
  const out = [];
  for (const l of leads) {
    if (l.kind === 'permit' && / · New$/.test(l.type) && l.owner && l.neighborhood) {
      const key = `${l.type}|${l.contractor || l.owner}|${l.neighborhood}`; // the builder, whoever holds each lot's title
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
    const tags = [...new Set(g.flatMap(l => l.tags))];
    const whyBy = Object.fromEntries(tags.map(t => [t, t === 'pools'
      ? 'A builder is putting up a batch of new homes here: pool and screen buyers, all on one street.'
      : 'A builder is putting up a batch of new homes here: one pitch can cover the whole street.']));
    return [{
      ...first,
      what: permitType === 'Building Permit'
        ? `${addresses.length} new homes in ${first.neighborhood}`
        : `${g.length} new-home ${permitType.replace(/ Permit$/, '').toLowerCase()} permits in ${first.neighborhood}`,
      address: addresses.slice(0, 3).join('; ') + (addresses.length > 3 ? ` +${addresses.length - 3} more` : ''),
      addresses,
      mail: '', ownerLives: false, // the builder owns every lot, so no one owner's mailing address applies
      value: values.length ? `${money(Math.min(...values))} to ${money(Math.max(...values))} each` : '',
      id: '',
      why: whyBy[tags[0]], whyBy, tags,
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

// Best leads first: a code case (the owner must act, nobody hired yet) beats a permit, which beats a new business.
// The sort is stable, so each group stays newest first.
const KIND_RANK = { code: 0, permit: 1, business: 2 };
// A code case whose address the parcel lookup couldn't fill has nowhere to send anyone, so it's left out.
export const forTrade = (leads, trade) => leads.filter(l => l.tags.includes(trade) && l.address).sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind]);

export const whyFor = (l, trade) => l.whyBy?.[trade] || l.why;

// The contractor's phone on a permit is the lead's contact only when the trade sells to that contractor. On a reroof
// it's the roofer who already won the job.
export const phoneFor = (l, trade) => (l.kind === 'permit' && !l.builder?.includes(trade) ? '' : l.phone);

// One line telling the member how to reach this lead. Public records never carry a homeowner's phone or email,
// so for homes it's the door or the mailbox.
export function reachFor(l, trade) {
  const phone = phoneFor(l, trade);
  if (l.kind === 'business') {
    if (phone && l.email) return `Call ${phone} or email ${l.email}.`;
    if (phone || l.email) return phone ? `Call ${phone}.` : `Email ${l.email}.`;
    return 'Stop by: it just opened.';
  }
  if (l.kind === 'permit' && l.builder?.includes(trade) && l.contractor) return `Call the builder, ${l.contractor}${phone ? `, at ${phone}` : ''}.`;
  if (l.street?.includes(trade)) return "Knock on the neighbors' doors on this street.";
  if (l.addresses) return 'Knock or leave door hangers once the buyers move in.';
  // A company owner is a business contact, so its phone is fair game to look up.
  if (COMPANY.test(l.owner) && l.mail) return `The owner is a company: mail a letter to ${l.mail}, or look up its phone number.`;
  if (l.ownerLives) return 'The owner lives here: knock or leave a door hanger.';
  if (l.mail) return `The owner lives elsewhere: mail a letter to ${l.mail}.`;
  return 'Go by the address.';
}
const COMPANY = /\b(LLC|L ?L ?C|LL|INC|L ?P|LTD|CORP|CO|COMPANY|PARTNERS|PROPERTIES|HOLDINGS|INVESTMENTS?|GROUP|ASSOCIATION|ASSN|BANK|CHURCH|MINISTRIES|HOMES|REALTY|VENTURES?|FUND|BORROWER|OWNER|DEVELOPMENT|DEVELOPING|APARTMENTS|CONDOMINIUM|HOA|CITY OF|COUNTY|AUTHORITY|SERVICES)\b/i;

// Owner and mailing address per parcel from the Orange County Property Appraiser (current, unlike the city's permit
// records). Parcels it doesn't know (new splits) fall back to the owner on the property's latest city permit, with
// the year attached when old. Code cases with no address get the parcel's.
// One request per parcel (the city's firewall rejects batched lookups). budget caps the requests, to stay under a
// Worker's subrequest limit.
const OCPA = 'https://ocpa-mainsite-afd-standard.azurefd.net/api/PRC/GetPRCGeneralInfo';
const streetKey = s => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// " SMITH JOHN, SMITH JANE" -> "Smith John & Smith Jane"; drops "73.6072% INT" shares and anyone past the second owner
const owners = s => title(s.replace(/\s+[\d.]+% INT\b/gi, '')).split(/\s*,\s*/).filter(Boolean).slice(0, 2).join(' & ');

// Also sets appraiser (the HTTP status, so callers can tell "parcel unknown" from "site down"), dor (land use code)
// and city (jurisdiction) for the history lists' checks.
export async function addOwners(leads, budget = Infinity) {
  const todo = leads.filter(l => l.parcel && !l.addresses && !l.appraiser && ['code', 'permit', 'history'].includes(l.kind));
  const spend = () => budget-- > 0;
  for (let i = 0; i < todo.length; i += 5) { // 5 at a time, to stay polite to public servers
    await Promise.all(todo.slice(i, i + 5).map(async l => {
      try {
        if (!spend()) return;
        const r = await fetch(`${OCPA}?pid=${l.parcel}`, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; JobsiteFeed/1.0; +https://jobsitefeed.com)' } });
        l.appraiser = r.status;
        const a = r.ok ? await r.json() : null;
        if (a?.ownerName?.trim()) {
          l.owner = owners(a.ownerName);
          l.mail = [clean(a.mailAddress), clean(a.mailCity), clean(`${a.mailState || ''} ${(a.mailZip || '').slice(0, 5)}`)].filter(Boolean).join(', ');
          l.ownerLives = !!a.mailAddress && streetKey(a.mailAddress) === streetKey(a.propertyAddress);
          l.dor = a.dorCode || '';
          l.city = clean(a.cityDescription).toUpperCase();
          if (!l.address && a.propertyAddress?.trim()) l.address = clean(a.propertyAddress);
          return;
        }
        if (l.owner || !spend()) return;
        const [p] = await soql('ryhf-m453', { $select: 'parcel_owner_name,property_owner_name,processed_date', $where: `parcel_number='${l.parcel}'`, $order: 'processed_date DESC', $limit: 1 });
        const name = title(p?.parcel_owner_name || p?.property_owner_name);
        const year = +(p?.processed_date || '').slice(0, 4);
        if (name) l.owner = year && year < new Date().getFullYear() - 3 ? `${name} (per ${year} city record)` : name;
      } catch {} // an owner is a bonus; the lead still stands without one
    }));
  }
  return leads;
}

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
  const { addresses, parcel, builder, street, ...rest } = l;
  return {
    ...rest,
    mail: l.mail ? '••••' : '',
    address: l.address.replace(/(^|;\s*)\d+[A-Z]?\s+/g, '$1•••• '),
    owner: l.owner ? l.owner.split(' ')[0].slice(0, 1) + '••••' : '',
    phone: l.phone ? '(•••) •••-••••' : '',
    email: l.email ? '••••@••••' : '',
    id: '',
  };
}
