// Live check of the published feed: reads lines.json and goggles.html from the goggles-lines branch, reports what
// they hold, and screenshots the page at iPhone size (with and without JavaScript). Writes into ./verify.
import fs from 'node:fs';
const RAW = 'https://raw.githubusercontent.com/benjaminkorzep-rgb/STORMYS_LABORATORY_THE_ODDS_API_KEY/goggles-lines';
const out = { at: new Date().toISOString() };
const lines = await (await fetch(`${RAW}/lines.json?t=${Date.now()}`)).json();
out.linesAt = lines.at; out.games = lines.games.map((g) => `${g.matchup} ${g.state} ${g.detail || ''}`);
out.offers = lines.offers.length; out.dfs = lines.dfs.length; out.kalshi = lines.kalshi?.length ?? 0; out.polymarket = lines.polymarket?.length ?? 0;
out.perGame = lines.perGame; out.sources = lines.sources;
const html = await (await fetch(`${RAW}/goggles.html?t=${Date.now()}`)).text();
out.htmlBytes = html.length; out.cards = (html.match(/<details class="card"/g) || []).length;
fs.mkdirSync('verify', { recursive: true }); fs.writeFileSync('verify/goggles.html', html); fs.writeFileSync('verify/check.json', JSON.stringify(out, null, 1));
fs.writeFileSync('verify/lines-sample.json', JSON.stringify({ ...lines, offers: lines.offers.slice(0, 60), history: undefined }, null, 1));
try {
  const { chromium, devices } = await import('playwright');
  const b = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
  for (const js of [true, false]) {
    const ctx = await b.newContext({ ...devices['iPhone 15'], javaScriptEnabled: js }); const p = await ctx.newPage(); const errs = [];
    p.on('pageerror', (e) => errs.push(String(e))); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
    await p.goto('file://' + process.cwd() + '/verify/goggles.html'); await p.waitForTimeout(js ? 6000 : 500);
    await p.screenshot({ path: `verify/shot-${js ? 'js' : 'nojs'}-top.png` });
    if (js) { const card = p.locator('details.game').first(); await card.locator(':scope > summary').click(); const c = card.locator('details.card').first(); await c.locator(':scope > summary').click(); await c.scrollIntoViewIfNeeded(); await p.screenshot({ path: 'verify/shot-js-card.png' });
      out.refreshText = await p.locator('#live').textContent(); }
    out[`errors_${js ? 'js' : 'nojs'}`] = errs;
    await ctx.close();
  }
  await b.close();
} catch (e) { out.shotError = String(e.message || e); }
fs.writeFileSync('verify/check.json', JSON.stringify(out, null, 1));
console.log(JSON.stringify({ ...out, perGame: undefined, sources: undefined }, null, 1));
console.log(JSON.stringify(out.sources));
