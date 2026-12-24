// Prospect lists built from the records' history, on top of the daily leads:
//   roof    homes whose last roof permit (or the house itself) is 15 to 25 years old
//   ac      homes whose last A/C permit (or the house itself) is 12 to 20 years old
//   pool    pools built 12 to 25 years ago with no pool permit in 10 years
//   solar   homes with a new roof in the last 2 years and no solar permit
//   lots    properties cited for an overgrown lot 2+ times in 2 years (absentee owners who need upkeep)
//   owners  recent home sales (Orange County Property Appraiser), new owners upgrade in their first year
// Too big for a Worker: the delivery job rebuilds it weekly into .state/history.json (see scripts/deliver.js).
//
// Accuracy over volume: a member who knocks on a "20-year-old roof" that was redone last year stops trusting the
// feed. So any roof-related permit of any type counts as roof work, history is merged by address as well as
// parcel (re-platted lots get new parcel numbers), and the windows sit inside the years the city's records cover
// (roof permits start in 2000). deliver.js also drops homes the appraiser says were built after that date.

import { addOwners } from './orlando.js';

const CITY = 'https://data.cityoforlando.net/resource';
const OCPA_SALES = 'https://ocpa-mainsite-afd-standard.azurefd.net/api/SalesSearch/GetSearchInfoByBySalesData';
const UA = 'Mozilla/5.0 (compatible; JobsiteFeed/1.0; +https://jobsitefeed.com)';
// Zip codes that overlap Orlando's city limits. Sales outside the city are dropped later, when the owner lookup
// says which city the parcel is in.
const ORLANDO_ZIPS = ['32801', '32803', '32804', '32805', '32806', '32807', '32808', '32809', '32811', '32812', '32814', '32819', '32822', '32824', '32825', '32827', '32829', '32832', '32835', '32839'];

const clean = s => (s || '').replace(/\s+/g, ' ').trim();
const pidOf = s => (s || '').replace(/\D/g, '');
const yearsSince = (d, now) => (now - Date.parse(d)) / (365.25 * 864e5);
const later = (a, b) => (!a ? b : !b ? a : a > b ? a : b);

// The city's firewall rejects "+" for spaces, so encode everything as %20.
async function city(id, q) {
  const r = await fetch(`${CITY}/${id}.json?${Object.entries(q).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`);
  if (!r.ok) throw new Error(`Orlando ${id}: HTTP ${r.status}`);
  return r.json();
}

async function cityAll(id, where, select) {
  const rows = [];
  for (let offset = 0; ; offset += 50000) {
    const page = await city(id, { $select: select, $where: where, $order: ':id', $limit: 50000, $offset: offset });
    rows.push(...page);
    if (page.length < 50000) return rows;
  }
}

// One query per permit type: the firewall also rejects OR across types. Work that disqualifies a home (a roof
// repair, a pool equipment permit) is pulled across every review type, since houses are sometimes filed oddly.
const PERMITS = [
  ['reroof', "application_type='Building Permit' AND worktype='Roof'"],
  ['roofWork', "application_type='Building Permit' AND worktype != 'Roof' AND upper(project_name) like '%ROOF%'"],
  ['pool', "application_type='Building Permit' AND worktype='Pool' AND plan_review_type='Residential 1/2'"],
  ['poolWork', "application_type='Building Permit' AND worktype='Pool'"],
  ['poolWork', "application_type='Electrical' AND worktype='Pool'"],
  ['built', "application_type='Building Permit' AND worktype='New' AND plan_review_type='Residential 1/2'"],
  ['ac', "application_type='Mechanical Permit'"],
  ['solar', "application_type='Building Permit' AND worktype='Solar'"],
  ['solar', "application_type='Electrical' AND upper(project_name) like '%SOLAR%'"],
];

// "1055  LANCASTER DR " -> "1055 LANCASTER DR"
const addrKey = s => clean(s).toUpperCase().replace(/[^A-Z0-9 ]/g, '');

async function parcelHistory() {
  const parcels = new Map();
  for (const [type, where] of PERMITS) {
    const rows = await cityAll('ryhf-m453', `${where} AND issue_permit_date IS NOT NULL`, 'parcel_number,permit_address,neighborhood,issue_permit_date,plan_review_type');
    for (const r of rows) {
      const pid = pidOf(r.parcel_number);
      if (!pid) continue;
      const d = r.issue_permit_date.slice(0, 10);
      const p = parcels.get(pid) || parcels.set(pid, { pid, addrs: new Set() }).get(pid);
      if (r.permit_address) p.addrs.add(addrKey(r.permit_address));
      if (r.plan_review_type === 'Residential 1/2' && (!p.seen || d > p.seen)) { p.seen = d; p.address = clean(r.permit_address); p.neighborhood = clean(r.neighborhood); }
      if (type === 'built' || type === 'pool') p[type] = p[type] && p[type] < d ? p[type] : d; // first
      else p[type + 'Last'] = later(p[type + 'Last'], d); // latest
    }
  }
  // Share the latest work across parcels with the same address, so a lot that was re-platted (new parcel number)
  // still sees the roof it got under the old one, and vice versa.
  const LATEST = ['reroofLast', 'roofWorkLast', 'poolWorkLast', 'acLast', 'solarLast'];
  const byAddr = new Map();
  for (const p of parcels.values()) for (const a of p.addrs) {
    const m = byAddr.get(a) || byAddr.set(a, {}).get(a);
    for (const k of [...LATEST, 'built']) m[k] = later(m[k], p[k]);
  }
  for (const p of parcels.values()) {
    for (const a of p.addrs) {
      const m = byAddr.get(a);
      for (const k of LATEST) p[k] = later(p[k], m[k]);
      p.house = later(p.house || p.built, m.built); // the newest house on this address, from any parcel
    }
    p.roofLast = later(p.reroofLast, p.roofWorkLast); // any roof work at all
    delete p.addrs;
  }
  return parcels;
}

async function repeatLots(now) {
  const since = new Date(now - 2 * 365.25 * 864e5).toISOString().slice(0, 10);
  const rows = await city('k6e8-nw6w', { $select: 'parcel_id,derived_address,nbrhd_descript,casedt', $where: `casetype='LOT' AND casedt >= '${since}'`, $limit: 50000 });
  const byParcel = new Map();
  for (const r of rows) {
    const pid = pidOf(r.parcel_id);
    if (!pid || !r.casedt) continue;
    const p = byParcel.get(pid) || byParcel.set(pid, { pid, count: 0, address: clean(r.derived_address).replace(/\s+ORLANDO FL$/i, ''), neighborhood: clean(r.nbrhd_descript) }).get(pid);
    p.count++;
    p.first = p.first && p.first < r.casedt ? p.first : r.casedt.slice(0, 10);
    p.last = later(p.last, r.casedt.slice(0, 10));
  }
  return [...byParcel.values()].filter(p => p.count >= 2 && p.address && !/^NO ADDRESS/i.test(p.address))
    .sort((a, b) => b.count - a.count || b.last.localeCompare(a.last));
}

// Single-family and townhouse sales over $100 from the last few months. The appraiser's sales records run a month
// or two behind the deeds, so "recent" means roughly 1 to 4 months ago.
async function recentSales(now) {
  const fmt = d => d.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric', timeZone: 'America/New_York' });
  const from = fmt(new Date(now - 120 * 864e5)), to = fmt(new Date(now));
  const out = new Map();
  for (const zip of ORLANDO_ZIPS) {
    for (let page = 1; page <= 10; page++) {
      const q = { useCode: '0101,0102,0103,0104,0121,0122,0123', salesUnder100: 'false', saleType: '', saleAmtMin: '', saleAmtMax: '', bedroomsMin: '', bathroomsMin: '', heatedAreaMin: '', heatedAreaMax: '', saleDateMin: from, saleDateMax: to, schoolName: '', schoolType: '', subdivisionName: '', streetName: '', zipCode: zip, page, size: 500, sortBy: 'saleDate', sortDir: 'desc' };
      const r = await fetch(`${OCPA_SALES}?${Object.entries(q).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`, { headers: { 'User-Agent': UA } });
      if (!r.ok) throw new Error(`Appraiser sales ${zip}: HTTP ${r.status}`);
      const rows = await r.json();
      for (const s of rows) if (s.parcelId && s.saleAmount >= 100000) out.set(s.parcelId, { pid: s.parcelId, address: clean(s.propertyAddress), sold: s.saleDate.slice(0, 10), price: s.saleAmount, built: s.year });
      if (rows.length < 500) break;
    }
  }
  return [...out.values()].sort((a, b) => b.sold.localeCompare(a.sold));
}

export async function buildHistory(now = Date.now()) {
  const all = await parcelHistory();
  // Only parcels with a single-family permit on record (p.address), so apartments and offices stay out.
  const parcels = [...all.values()].filter(p => p.address);
  const age = d => (d ? yearsSince(d, now) : null);
  const pick = (f, sort) => parcels.filter(f).sort(sort);
  const roofBase = p => later(p.roofLast, p.house); // the last roof work, or the house itself
  const acBase = p => later(p.acLast, p.house);
  const item = (p, date, extra) => ({ pid: p.pid, address: p.address, neighborhood: p.neighborhood, date, ...extra });
  const lists = {
    roof: pick(p => age(roofBase(p)) >= 15 && age(roofBase(p)) < 25, (a, b) => roofBase(a).localeCompare(roofBase(b)))
      .map(p => item(p, roofBase(p), { original: !p.roofLast || p.house > p.roofLast })),
    ac: pick(p => age(acBase(p)) >= 12 && age(acBase(p)) < 20, (a, b) => acBase(a).localeCompare(acBase(b)))
      .map(p => item(p, acBase(p), { original: !p.acLast || p.house > p.acLast })),
    pool: pick(p => age(p.pool) >= 12 && age(p.pool) < 25 && age(p.poolWorkLast) >= 10 && !(p.house > p.pool), (a, b) => a.pool.localeCompare(b.pool))
      .map(p => item(p, p.pool)),
    // From a month old: the daily feed already sends this week's reroofs as solar leads.
    // Not new builds: a subdivision lot gets a roof permit too, and its buyer may not have closed yet.
    solar: pick(p => p.reroofLast && age(p.reroofLast) >= 1 / 12 && age(p.reroofLast) < 2 && !p.solarLast && !(p.house && age(p.house) < 3), (a, b) => b.reroofLast.localeCompare(a.reroofLast))
      .map(p => item(p, p.reroofLast)),
    lots: await repeatLots(now),
    // What the permits say about each sold home, so a trade only gets new owners its work fits (see TRADE_LISTS).
    owners: (await recentSales(now)).map(s => {
      const p = all.get(s.pid);
      return p ? { ...s, roofDate: roofBase(p), roofOriginal: !p.roofLast || p.house > p.roofLast, acDate: acBase(p), acOriginal: !p.acLast || p.house > p.acLast, pool: p.pool } : s;
    }),
  };
  return { builtAt: new Date(now).toISOString(), lists };
}

// ---- turning list items into leads -------------------------------------------

const yearOf = d => d.slice(0, 4);
const ago = (d, now) => Math.floor(yearsSince(d, now));
const MONTH = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

const PERMITS_SRC = 'City permit history, checked with the property appraiser';
export const HISTORY_LISTS = {
  // Worded as what the records show ("last roof permit"), since work done without a permit leaves no record.
  roof: {
    heading: 'Aging roofs', source: PERMITS_SRC,
    what: (i, now) => i.original ? `No roof permit since the house was built in ${yearOf(i.date)} (${ago(i.date, now)} years ago)` : `Last roof permit: ${yearOf(i.date)} (${ago(i.date, now)} years ago)`,
    why: 'Shingle roofs here last 15 to 20 years, and insurers often won\'t renew older ones. Tile lasts longer, so look at the roof first.',
  },
  ac: {
    heading: 'Aging A/C systems', source: PERMITS_SRC,
    what: (i, now) => i.original ? `No A/C permit since the house was built in ${yearOf(i.date)} (${ago(i.date, now)} years ago)` : `Last A/C permit: ${yearOf(i.date)} (${ago(i.date, now)} years ago)`,
    why: 'A/C systems in Florida last about 10 to 15 years. Some get swapped without a permit, so ask how old theirs is.',
  },
  solar: {
    heading: 'New roofs, no solar yet', source: PERMITS_SRC,
    what: i => `Roof permit in ${MONTH(i.date)}, no solar permit on record`,
    why: 'A new roof is the best time for solar: nothing to tear off first.',
  },
  pool: {
    heading: 'Older pools', source: PERMITS_SRC,
    what: (i, now) => `Pool built in ${yearOf(i.date)} (${ago(i.date, now)} years ago)`,
    why: 'Pools this age are usually due for resurfacing, a re-screen or new equipment.',
  },
  lots: {
    heading: 'Repeat overgrown lots', source: 'City code enforcement records',
    what: i => `Cited for an overgrown lot ${i.count} times since ${MONTH(i.first)}`,
    why: 'The owner keeps getting cited: they need regular maintenance, not a one-time cleanup.',
  },
  owners: {
    heading: 'New homeowners', source: 'Property appraiser sales records',
    what: i => `Sold in ${MONTH(i.sold)} for $${i.price.toLocaleString('en-US')}${i.built ? `, built ${i.built}` : ''}`,
    why: 'New owners make most of their upgrades in the first year.',
  },
};

// Which lists each trade gets, how many a day, and for new homeowners, which sales fit the trade (a roofer has no use
// for a buyer whose roof is two years old) plus a note on what the permits show. Landscaping has no aging equipment,
// so it gets more sales and lots.
const olderThan = (d, years) => !!d && yearsSince(d, Date.now()) >= years;
const OWNERS_FOR = {
  // Roof permits only go back to 2000, so an older date can't show what happened to the roof since.
  roofing: { fits: i => i.roofDate >= '2000' && olderThan(i.roofDate, 15), note: i => i.roofOriginal ? `. No roof permit since it was built` : `. Last roof permit: ${yearOf(i.roofDate)}` },
  hvac: { fits: i => olderThan(i.acDate, 12), note: i => i.acOriginal ? `. No A/C permit since it was built` : `. Last A/C permit: ${yearOf(i.acDate)}` },
  pools: { fits: i => !!i.pool, note: i => `. Has a pool, built ${yearOf(i.pool)}` },
};
// How the site and the free sample describe each trade's picks.
export const TRADE_PICKS = {
  roofing: 'aging roofs (last roof permit 15 to 25 years ago) and new homeowners with older roofs',
  hvac: 'aging A/C systems, new roofs with no solar yet, and new homeowners with older A/C',
  pools: 'pools built 12 to 25 years ago and new homeowners with a pool',
  landscaping: 'lots cited again and again for overgrowth, and new homeowners',
};

export const TRADE_LISTS = {
  roofing: [['roof', 10], ['owners', 3, OWNERS_FOR.roofing]],
  hvac: [['ac', 6], ['solar', 4], ['owners', 3, OWNERS_FOR.hvac]],
  pools: [['pool', 10], ['owners', 3, OWNERS_FOR.pools]],
  landscaping: [['lots', 5], ['owners', 8]],
};

function historyLead(list, item, now) {
  const L = HISTORY_LISTS[list];
  return {
    kind: 'history', list,
    date: item.date || item.sold || item.last || '',
    what: L.what(item, now),
    type: L.source,
    address: item.address, neighborhood: item.neighborhood || '',
    value: '', owner: '', contractor: '', phone: '', email: '',
    parcel: item.pid, id: '',
    why: L.why,
  };
}

const OCPA_PRC = 'https://ocpa-mainsite-afd-standard.azurefd.net/api/PRC';
const prc = (endpoint, pid) => fetch(`${OCPA_PRC}/${endpoint}?pid=${pid}`, { headers: { 'User-Agent': UA } }).then(r => (r.ok ? r.json() : null)).catch(() => null);
const WINDOWS = { roof: [15, 25], ac: [12, 20], pool: [12, 25] };
const inWindow = (list, year, now) => { const a = (now - Date.UTC(year, 6, 1)) / (365.25 * 864e5); return a >= WINDOWS[list][0] && a < WINDOWS[list][1]; };

// Checks a list item against the property appraiser the day it goes out, and fills in the owner. Returns the lead,
// or null when the records don't hold up: not a house, a house newer than the permit (torn down and rebuilt), a
// pool the appraiser doesn't show (filled in), a sale outside the city, or a parcel the appraiser no longer has.
async function verify(list, item, now) {
  const l = historyLead(list, item, now);
  await addOwners([l]);
  if (l.appraiser !== 200 && l.appraiser !== 404) throw new Error('appraiser unreachable'); // try again another day
  const house = /^01/.test(l.dor || ''); // 01xx = single family, townhouse or duplex unit
  if (list === 'lots') return l.owner ? l : null;
  if (!house) return null;
  if (list === 'owners') return l.city === 'ORLANDO' ? l : null;
  if (list === 'roof' || list === 'ac') {
    if (list === 'roof' && /^012/.test(l.dor)) return null; // townhouse roofs are usually the association's
    const built = +((await prc('GetPRCPropFeatBldg', item.pid))?.[0]?.dateBuilt || '').slice(0, 4);
    if (!built || built > +item.date.slice(0, 4) + 1) return null; // a new home's permit comes a year before it's done
    if (item.original) {
      // The appraiser's year built is when the house was finished, so it dates an original roof or A/C better.
      if (!inWindow(list, built, now)) return null;
      l.what = HISTORY_LISTS[list].what({ ...item, date: `${built}-07-01` }, now);
    }
    return l;
  }
  if (list === 'pool') {
    const features = (await prc('GetPRCPropFeatXfob', item.pid)) || [];
    const pool = features.find(f => /^PL\d/.test(f.xfobCode || '')); // PL1-PL3 = pool, SCR = screen enclosure
    const year = +(pool?.dateBuilt || '').slice(0, 4);
    if (!year || !inWindow('pool', year, now)) return null;
    l.what = HISTORY_LISTS.pool.what({ ...item, date: `${year}-07-01` }, now) + (features.some(f => /^SCR/.test(f.xfobCode || '')) ? ', with a screen enclosure' : '');
    return l;
  }
  return l; // solar
}

// The next few verified prospects for a member, from each of their trade's lists. Skips homes already sent to this
// member (sent: Set of parcel ids) and ones that failed a check before (rejected: Set of "list:parcel", updated
// here). cache shares verified leads across members in one run.
export async function pickHistory(history, trade, sent, rejected, cache, now = Date.now()) {
  const out = [];
  for (const [list, n, only] of TRADE_LISTS[trade] || []) {
    const items = (history?.lists?.[list] || []).filter(i => !sent.has(i.pid) && !rejected.has(`${list}:${i.pid}`) && (!only || only.fits(i)));
    const note = new Map(only ? items.map(i => [i.pid, only.note(i)]) : []);
    let got = 0;
    for (let i = 0; i < items.length && got < n && i < n * 5; i += 5) {
      const batch = items.slice(i, i + 5);
      const leads = await Promise.all(batch.map(it => {
        const key = `${list}:${it.pid}`;
        if (!cache.has(key)) cache.set(key, verify(list, it, now).catch(() => undefined)); // undefined = lookup failed, try another day
        return cache.get(key);
      }));
      leads.forEach((l, j) => {
        if (l === null) rejected.add(`${list}:${batch[j].pid}`);
        else if (l && got < n && !out.some(o => o.parcel === l.parcel)) { out.push({ ...l, what: l.what + (note.get(l.parcel) || ''), whyBy: { [trade]: l.why }, tags: [trade] }); got++; }
      });
    }
  }
  return out;
}
