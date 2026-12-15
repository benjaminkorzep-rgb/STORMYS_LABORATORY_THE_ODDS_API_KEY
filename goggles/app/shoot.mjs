// Runner-side check of the iPhone app: builds it with the newest report.json, serves it on localhost and takes
// iPhone 15 screenshots of each screen, recording page errors and any horizontal overflow. Writes into ./verify/app.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { buildApp } from './build.mjs';

setTimeout(() => { console.log('shoot: gave up after 4 minutes'); process.exit(2); }, 240000).unref();

const RAW = 'https://raw.githubusercontent.com/benjaminkorzep-rgb/STORMYS_LABORATORY_THE_ODDS_API_KEY/goggles-lines';
const dir = path.resolve('verify/app'); const site = path.join(dir, 'site');
fs.mkdirSync(site, { recursive: true });
const payload = await (await fetch(`${RAW}/report.json?t=${Date.now()}`)).json();
await buildApp({ outDir: site, payload });
const types = { '.html': 'text/html', '.png': 'image/png', '.js': 'text/javascript', '.webmanifest': 'application/manifest+json' };
const srv = http.createServer((q, s) => { const f = path.join(site, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html')); if (!fs.existsSync(f)) { s.writeHead(404); return s.end(); } s.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(s); }).listen(8123);

const out = { at: new Date().toISOString(), payloadAt: payload.at, rows: payload.rows.length, shots: [] };
try {
  const { chromium, devices } = await import('playwright');
  const b = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()); const ctx = await b.newContext({ ...devices['iPhone 15'] }); const p = await ctx.newPage(); p.setDefaultTimeout(10000); const errs = [];
  p.on('pageerror', (e) => errs.push(String(e))); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const shot = async (name) => { console.log('shot', name); await p.waitForTimeout(500); const ov = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); await p.screenshot({ path: `${dir}/${name}.png` }); out.shots.push({ name, overflowPx: ov }); };
  await p.goto('http://localhost:8123/'); await p.waitForTimeout(4000);
  await shot('1-picks');
  await p.evaluate(() => window.scrollBy(0, 700)); await shot('2-picks-scrolled');
  const first = p.locator('button.pick').first();
  if (await first.count()) { await first.click(); await shot('3-detail'); await p.locator('#sheet').evaluate((e) => e.scrollBy(0, 700)); await shot('4-detail-scrolled'); await p.locator('button.close').click(); }
  await p.evaluate(() => window.scrollTo(0, 0));
  const held = p.locator('details.heldbox > summary'); if (await held.count()) { await held.click(); await held.scrollIntoViewIfNeeded(); await shot('5-held'); }
  for (const t of ['games', 'markets', 'players', 'roi', 'info']) { await p.locator(`.tabs button[data-tab=${t}]`).click(); await p.evaluate(() => window.scrollTo(0, 0)); await shot(`6-${t}`); }
  out.stamp = await p.locator('#stamp').textContent();
  // Layout pass with pick cards on screen even when no game is pregame: a copy of the payload with every held
  // row shown as ranked (screenshots only; never published as data).
  // When the slate is over the live payload has no rows, so use the saved Dec 14 fixture instead.
  const base = payload.rows.length >= 10 ? payload : JSON.parse(fs.readFileSync(new URL('../test/fixture-app-report.json', import.meta.url), 'utf8'));
  const demo = { ...base, at: new Date().toISOString(), rows: base.rows.map((r, i) => ({ ...r, verdict: 'ranked', score: Math.max(20, 90 - i), word: ['Elite', 'Strong', 'Solid', 'Lean'][Math.min(3, Math.floor(i / 5))], heldReason: null })) };
  await p.evaluate((d) => { localStorage.clear(); window.__demo = d; }, demo);
  await p.route('**/report.json*', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(demo) }));
  await p.goto('http://localhost:8123/'); await p.waitForTimeout(3000);
  await shot('demo-1-picks');
  await p.locator('button.pick').first().click(); await shot('demo-2-detail');
  await p.locator('#sheet').evaluate((e) => e.scrollBy(0, 650)); await shot('demo-3-detail-scrolled');
  await p.locator('#sheet').evaluate((e) => e.scrollBy(0, 900)); await shot('demo-4-detail-evidence'); out.err = await p.locator('#err').textContent(); out.errors = errs;
  await b.close();
} catch (e) { out.shotError = String(e.stack || e); }
srv.close();
fs.writeFileSync(`${dir}/check.json`, JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(0);
