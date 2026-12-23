// Builds the JobsiteFeed logo set: SVGs with the wordmark outlined (no font needed) + PNGs.
// Run: npm i --no-save opentype.js@1.3.4 @resvg/resvg-js@2.6.2, put Inter 800 (inter-800.woff, from @fontsource/inter) next to this file, then: node brand/make.mjs brand
import fs from 'node:fs';
import path from 'node:path';
import opentype from 'opentype.js';
import { Resvg } from '@resvg/resvg-js';

const out = process.argv[2] || 'out';
fs.mkdirSync(out, { recursive: true });
const font = opentype.parse(fs.readFileSync(new URL('./inter-800.woff', import.meta.url)).buffer);

const C = { night: '#0b1220', hi: '#facc15', hiDark: '#ca8a04', white: '#ffffff' };

// The mark, on a 64 grid: a caution-yellow tile holding a three-row feed.
// The newest row is hazard-taped; the older rows are plain.
function mark({ x = 0, y = 0, s = 64, id = 'm' } = {}) {
  const k = s / 64;
  return `<g transform="translate(${x} ${y}) scale(${k})">
  <defs>
    <clipPath id="${id}-r1"><rect x="12" y="13" width="40" height="11" rx="3"/></clipPath>
  </defs>
  <rect width="64" height="64" rx="15" fill="${C.hi}"/>
  <rect x="12" y="13" width="40" height="11" rx="3" fill="${C.night}"/>
  <g clip-path="url(#${id}-r1)" fill="${C.hi}">
    ${[0, 1, 2, 3, 4, 5, 6].map(i => `<polygon points="${8 + i * 8},24 ${12 + i * 8},24 ${23 + i * 8},13 ${19 + i * 8},13"/>`).join('')}
  </g>
  <rect x="12.75" y="13.75" width="38.5" height="9.5" rx="2.4" fill="none" stroke="${C.night}" stroke-width="1.5"/>
  <rect x="12" y="30" width="40" height="7.5" rx="3" fill="${C.night}"/>
  <rect x="12" y="43.5" width="26" height="7.5" rx="3" fill="${C.night}"/>
</g>`;
}

function word(text, x, baseline, size, fill) {
  const p = font.getPath(text, x, baseline, size);
  return { d: p.toPathData(2), w: font.getAdvanceWidth(text, size), fill };
}

// Horizontal lockup: mark + "Jobsite" + "Feed".
function lockup({ theme, height = 64, pad = 0, bg = null }) {
  const size = height * 0.62;
  const tracking = -0.02 * size;
  const gap = height * 0.28;
  const base = height * 0.5 + size * 0.36; // optically centred on the mark
  const tx = height + gap;
  const jobsite = font.getPath('Jobsite', tx, base, size, { letterSpacing: -0.02 });
  const feedX = tx + font.getAdvanceWidth('Jobsite', size, { letterSpacing: -0.02 }) + tracking;
  const feed = font.getPath('Feed', feedX, base, size, { letterSpacing: -0.02 });
  const width = feedX + font.getAdvanceWidth('Feed', size, { letterSpacing: -0.02 });
  const [c1, c2] = theme === 'dark' ? [C.white, C.hi] : [C.night, C.hiDark];
  const W = Math.ceil(width + pad * 2), H = Math.ceil(height + pad * 2);
  return {
    W, H, svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
${bg ? `<rect width="${W}" height="${H}" fill="${bg}"/>` : ''}
<g transform="translate(${pad} ${pad})">
${mark({ s: height, id: 'lk' + theme })}
<path d="${jobsite.toPathData(2)}" fill="${c1}"/>
<path d="${feed.toPathData(2)}" fill="${c2}"/>
</g>
</svg>`,
  };
}

const svgDoc = (W, H, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">\n${body}\n</svg>`;
const write = (name, data) => fs.writeFileSync(path.join(out, name), data);
const png = (name, svg, width) => write(name, new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render().asPng());

// Mark alone
const markSvg = svgDoc(64, 64, mark());
write('jobsitefeed-mark.svg', markSvg);
png('jobsitefeed-mark-512.png', markSvg, 512);
png('apple-touch-icon.png', svgDoc(64, 64, `<rect width="64" height="64" fill="${C.hi}"/>${mark()}`), 180); // iOS rounds the corners itself

// Square avatar (Stripe icon, social profiles): mark centred on night
const av = svgDoc(400, 400, `<rect width="400" height="400" fill="${C.night}"/>${mark({ x: 80, y: 80, s: 240, id: 'av' })}`);
write('jobsitefeed-avatar.svg', av);
png('jobsitefeed-avatar-400.png', av, 400);

// Lockups
for (const theme of ['light', 'dark']) {
  const l = lockup({ theme, height: 64 });
  write(`jobsitefeed-logo-${theme}.svg`, l.svg);
  png(`jobsitefeed-logo-${theme}-1200.png`, l.svg, 1200);
}

// Google Workspace logo: max 320x132, shown on white
{
  const l = lockup({ theme: 'light', height: 40 });
  const W = 320, H = 132, s = Math.min((W - 32) / l.W, (H - 32) / l.H);
  const inner = l.svg.replace(/^<svg[^>]*>|<\/svg>\s*$/g, '');
  const ws = svgDoc(W, H, `<rect width="${W}" height="${H}" fill="#fff"/><g transform="translate(${(W - l.W * s) / 2} ${(H - l.H * s) / 2}) scale(${s})">${inner}</g>`);
  png('google-workspace-logo-320x132.png', ws, 320);
}

// Contact sheet to eyeball everything at real sizes
{
  const dark = lockup({ theme: 'dark', height: 44 }), light = lockup({ theme: 'light', height: 44 });
  const strip = n => n.svg.replace(/^<svg[^>]*>|<\/svg>\s*$/g, '');
  const sizes = [16, 24, 32, 48, 96];
  let sx = 60;
  const marks = sizes.map(s => { const g = mark({ x: sx, y: 300 - s, s, id: 'cs' + s }); sx += s + 28; return g; }).join('');
  let dx = 60;
  const marksDark = sizes.map(s => { const g = mark({ x: 560 + dx - 60, y: 300 - s, s, id: 'cd' + s }); dx += s + 28; return g; }).join('');
  const sheet = svgDoc(1000, 360, `
<rect width="500" height="360" fill="#ffffff"/><rect x="500" width="500" height="360" fill="${C.night}"/>
<g transform="translate(60 60)">${strip(light)}</g>
<g transform="translate(560 60)">${strip(dark)}</g>
<g transform="translate(60 140)">${strip(lockup({ theme: 'light', height: 26 }))}</g>
<g transform="translate(560 140)">${strip(lockup({ theme: 'dark', height: 26 }))}</g>
${marks}${marksDark}`);
  png('_contact-sheet.png', sheet, 2000);
}
console.log('done', fs.readdirSync(out).join(' '));
