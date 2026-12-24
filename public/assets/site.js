// Stripe Payment Link for the $49/mo founding plan. Paste it here once it exists in Stripe.
const CHECKOUT_URL = 'https://buy.stripe.com/3cI8wRfFRd0j5AX4lBb7y00';

const PITCH = {
  landscaping: 'Overgrown-lot and tree violations, new custom homes that need sod and irrigation, and new commercial properties that need a maintenance contract, plus daily picks of lots cited again and again and new homeowners.',
  roofing: 'Every reroof permit (the neighbors often have roofs the same age), additions with new rooflines, housing cases citing roof leaks, plus daily picks of homes whose last roof permit was 15 to 25 years ago.',
  pools: 'New pools going in (screen enclosures and weekly service), new homes under construction, commercial pool projects, pool violations the owner has to fix, plus daily picks of pools built 12 to 25 years ago.',
  hvac: 'Housing cases for no A/C or bad wiring, new custom homes and commercial buildings, additions, new roofs and pools (solar and pool heat pump openings), new businesses that need service agreements, plus daily picks of A/C systems 12 to 20 years old.',
};
const KIND = { permit: 'Permit', code: 'Code case', business: 'New business' };

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

let rawShown = false;
function showRaw(raw) {
  if (rawShown) return;
  for (const k of ['permits', 'cases', 'businesses']) {
    const el = document.querySelector(`[data-raw="${k}"]`);
    if (el) el.textContent = raw[k].toLocaleString('en-US');
  }
  rawShown = true;
}

async function loadTrade(trade) {
  $('#p-pitch').textContent = PITCH[trade];
  $('#p-leads').innerHTML = '<li class="lead lead-loading">Loading live data...</li>';
  try {
    const r = await fetch(`/api/preview?trade=${trade}`);
    const d = await r.json();
    if (!r.ok) throw new Error(d.error);
    showRaw(d.raw);
    const c = d.counts[trade];
    $('#p-total').textContent = c.total;
    $('#p-chips').innerHTML = [['permit', 'permits'], ['code', 'code cases'], ['business', 'new businesses']]
      .filter(([k]) => c[k]).map(([k, label]) => `<span class="chip">${c[k]} ${label}</span>`).join('');
    $('#p-leads').innerHTML = d.items.length ? d.items.map(l => `
      <li class="lead">
        <span class="lead-kind ${l.kind}">${KIND[l.kind]}</span>
        <div>
          <div class="lead-what">${esc(l.what)}</div>
          <div class="lead-meta">${esc(l.address)}${l.neighborhood ? ' &middot; ' + esc(l.neighborhood) : ''}${l.value ? ' &middot; ' + esc(l.value) : ''} &middot; ${fmtDate(l.date)}</div>
          ${l.owner || l.phone || l.email ? `<div class="lead-meta">${[l.owner && 'Owner: <span class="lead-hidden">' + esc(l.owner) + '</span>', l.contractor && 'Contractor: ' + esc(l.contractor), l.phone && 'Phone: <span class="lead-hidden">' + esc(l.phone) + '</span>', l.email && 'Email: <span class="lead-hidden">' + esc(l.email) + '</span>'].filter(Boolean).join(' &middot; ')}</div>` : ''}
          <div class="lead-why">${esc(l.why)}</div>
        </div>
      </li>`).join('') : '<li class="lead lead-loading">No leads for this trade in the last 7 days.</li>';
  } catch (e) {
    $('#p-leads').innerHTML = `<li class="lead lead-loading">${esc(e.message || 'Could not load live data.')}</li>`;
  }
}

document.querySelectorAll('.tab').forEach(tab => tab.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach(t => t.setAttribute('aria-selected', String(t === tab)));
  loadTrade(tab.dataset.trade);
  const sel = $('#f-trade');
  if (!sel.value) sel.value = tab.dataset.trade;
}));
// Metro page: live lead preview. Home page: just the live stats.
if ($('#p-leads')) loadTrade('landscaping');
else if ($('[data-raw]')) fetch('/api/preview?trade=landscaping').then(r => r.json()).then(d => showRaw(d.raw)).catch(() => {});

// Checkout: until the Stripe link exists, the button sends people to the free sample instead.
if (CHECKOUT_URL && $('#checkout-btn')) $('#checkout-btn').href = CHECKOUT_URL;

$('#sample-form')?.addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.currentTarget, note = $('#form-note'), btn = f.querySelector('button');
  const data = Object.fromEntries(new FormData(f));
  note.className = 'form-note';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(data.email)) { note.textContent = 'Please enter a valid email.'; note.classList.add('err'); return; }
  if (!data.trade) { note.textContent = 'Please pick your trade.'; note.classList.add('err'); return; }
  btn.disabled = true; btn.textContent = 'Sending...';
  try {
    const r = await fetch('/api/sample', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error);
    note.textContent = `Sent. ${d.count} leads are on their way to ${data.email}. Check your inbox (and spam, just in case).`;
    note.classList.add('ok');
    f.reset();
    if (window.gtag) gtag('event', 'sample_request', { trade: data.trade });
  } catch (err) {
    note.textContent = err.message || 'Something went wrong. Please try again.';
    note.classList.add('err');
  } finally {
    btn.disabled = false; btn.textContent = 'Send my free sample';
  }
});

$('#waitlist-form')?.addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.currentTarget, note = $('#waitlist-note'), btn = f.querySelector('button');
  const data = Object.fromEntries(new FormData(f));
  note.className = 'form-note';
  if (!/^[^s@]+@[^s@]+.[^s@]{2,}$/.test(data.email)) { note.textContent = 'Please enter a valid email.'; note.classList.add('err'); return; }
  if (!data.city.trim()) { note.textContent = 'Which city or metro do you work in?'; note.classList.add('err'); return; }
  btn.disabled = true; btn.textContent = 'Saving...';
  try {
    const r = await fetch('/api/waitlist', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error);
    note.textContent = `You're on the list for ${data.city.trim()}. We'll email you when it opens.`;
    note.classList.add('ok');
    f.reset();
    if (window.gtag) gtag('event', 'waitlist_signup', { city: data.city });
  } catch (err) {
    note.textContent = err.message || 'Something went wrong. Please try again.';
    note.classList.add('err');
  } finally {
    btn.disabled = false; btn.textContent = 'Notify me';
  }
});
