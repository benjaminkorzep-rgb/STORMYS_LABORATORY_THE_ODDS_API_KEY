// Builds the Goggle$ phone app into a folder that any static host (GitHub Pages) can serve:
// index.html (CSS and JS inlined), manifest.webmanifest, sw.js and PNG Home Screen icons.
// Usage: node goggles/app/build.mjs [outDir] [payload.json to inline for an offline single-file copy]
import fs from 'node:fs';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

const here = new URL('.', import.meta.url).pathname;

// ---------- PNG icon (drawn in code: two gold goggle lenses and a bridge on the dark background) ----------
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
export function iconPng(size, { maskable = false } = {}) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const s = size / 512; const ss = 3; // 3×3 supersampling
  const bg = [11, 15, 20]; const gold = [255, 211, 77];
  const pad = maskable ? 0 : 0; const rad = maskable ? 0 : 0; // iOS rounds corners itself; keep a full square
  const scale = maskable ? 0.78 : 1; // keep the art inside the maskable safe zone
  const cx = 256; const cy = 266;
  const inside = (x, y) => {
    const X = (x - 256) / scale + 256; const Y = (y - 256) / scale + 256;
    const ring = (ox) => { const d = Math.hypot(X - (cx + ox), Y - cy); return d <= 92 && d >= 58; };
    const bridge = X > 210 && X < 302 && Y > 236 && Y < 262 && !(Math.hypot(X - 168, Y - cy) < 92) && !(Math.hypot(X - 344, Y - cy) < 92);
    const strapL = X > 40 && X < 80 && Y > 250 && Y < 282; const strapR = X > 432 && X < 472 && Y > 250 && Y < 282;
    const dollar = Y > 120 && Y < 150 && X > 244 && X < 268; // small bar above the bridge: the "$"
    return ring(-88) || ring(88) || bridge || strapL || strapR || dollar;
  };
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let hit = 0;
      for (let i = 0; i < ss; i++) for (let j = 0; j < ss; j++) if (inside((x + (i + 0.5) / ss) / s, (y + (j + 0.5) / ss) / s)) hit++;
      const a = hit / (ss * ss); const o = y * (size * 4 + 1) + 1 + x * 4;
      for (let c = 0; c < 3; c++) raw[o + c] = Math.round(bg[c] * (1 - a) + gold[c] * a);
      raw[o + 3] = 255;
    }
  }
  void pad; void rad;
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

export const MANIFEST = {
  name: 'Goggle$ — NBA props vs the market', short_name: 'Goggle$', start_url: './', scope: './', display: 'standalone', orientation: 'portrait',
  background_color: '#0b0f14', theme_color: '#0b0f14', description: 'NBA player props compared with the live market. Research only.',
  icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png' }, { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }],
};

// Network first, cache as a fallback: the app always shows the newest build and data when online, and the
// last one when offline.
export const SW = `const C='goggles-v1';
self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open(C).then(c=>c.addAll(['./','./manifest.webmanifest','./apple-touch-icon.png'])).catch(()=>{}))});
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{if(e.request.method!=='GET')return;e.respondWith(fetch(e.request).then(r=>{if(r.ok&&new URL(e.request.url).origin===location.origin){const c=r.clone();caches.open(C).then(x=>x.put(e.request,c))}return r}).catch(()=>caches.match(e.request,{ignoreSearch:true})))});
`;

let cached = null;
export function bundle() {
  if (cached) return cached;
  return (cached = execFileSync('npx', ['--yes', 'esbuild', `${here}app.js`, '--bundle', '--format=iife', '--minify', '--target=safari16'], { encoding: 'utf8', maxBuffer: 1 << 26 }));
}
// The phone app as one self-contained file with the data inlined (works when opened from Files or offline).
export function singleFile(payload) {
  return indexHtml({ css: fs.readFileSync(`${here}app.css`, 'utf8'), js: bundle(), payload });
}

export function indexHtml({ css, js, payload = null }) {
  const inline = payload ? `<script>window.__GOGGLES=${JSON.stringify(payload).replace(/</g, '\\u003c')}</script>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Goggle$</title>
<meta name="description" content="NBA player props compared with the live market. Research only.">
<meta name="theme-color" content="#0b0f14">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Goggle$">
<meta name="format-detection" content="telephone=no">
<link rel="manifest" href="manifest.webmanifest">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<link rel="icon" type="image/png" href="icon-192.png">
<style>${css}</style></head><body>
<header class="bar-top"><h1>Goggle$</h1><div class="meta"><small id="slate"></small><small id="stamp" class="stamp">Loading…</small></div><button id="refresh" aria-label="Refresh"><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button></header>
<div id="err" hidden></div>
<main id="view"><p class="empty">Loading tonight's lines…</p></main>
<nav class="tabs">
<button data-tab="picks"><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>Rankings</button><button data-tab="games"><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>Games</button><button data-tab="markets"><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>Markets</button><button data-tab="players"><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>Players</button><button data-tab="roi"><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M3 17l6-6 4 4 8-8M15 7h6v6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>ROI</button><button data-tab="info"><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v6M12 7.5v.01" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>Info</button>
</nav>
<div id="scrim"></div><div id="sheet" role="dialog" aria-modal="true"></div>
${inline}<script>${js.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;
}

export async function buildApp({ outDir, payload = null }) {
  fs.mkdirSync(outDir, { recursive: true });
  const css = fs.readFileSync(`${here}app.css`, 'utf8');
  const html = indexHtml({ css, js: bundle(), payload });
  fs.writeFileSync(`${outDir}/index.html`, html);
  fs.writeFileSync(`${outDir}/manifest.webmanifest`, JSON.stringify(MANIFEST, null, 1));
  fs.writeFileSync(`${outDir}/sw.js`, SW);
  fs.writeFileSync(`${outDir}/apple-touch-icon.png`, iconPng(180));
  fs.writeFileSync(`${outDir}/icon-192.png`, iconPng(192));
  fs.writeFileSync(`${outDir}/icon-512.png`, iconPng(512));
  fs.writeFileSync(`${outDir}/icon-maskable-512.png`, iconPng(512, { maskable: true }));
  return fs.readdirSync(outDir).map((f) => ({ f, bytes: fs.statSync(`${outDir}/${f}`).size }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outDir = process.argv[2] || `${here}dist`;
  const payload = process.argv[3] ? JSON.parse(fs.readFileSync(process.argv[3], 'utf8')) : null;
  const files = await buildApp({ outDir, payload });
  for (const { f, bytes } of files) console.log(`${f}\t${bytes}`);
}
