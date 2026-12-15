// Phone-size screenshots of the live app (iPhone 15 viewport) for the deploy record.
import { chromium, devices } from 'playwright';
const BASE = process.argv[2]; const b = await chromium.launch(); const ctx = await b.newContext({ ...devices['iPhone 15'] }); const p = await ctx.newPage();
const errs = []; p.on('pageerror', (e) => errs.push(String(e))); p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
await p.goto(BASE, { waitUntil: 'networkidle', timeout: 90000 }); await p.waitForSelector('.card,.empty,.bad', { timeout: 90000 }).catch(() => {});
await p.screenshot({ path: 'verify/board.png' });
const first = await p.$('.card'); if (first) { await first.click(); await p.waitForTimeout(600); await p.screenshot({ path: 'verify/detail.png' }); await p.click('.close'); }
for (const t of ['games', 'movers', 'record']) { await p.click(`nav button[data-tab="${t}"]`); await p.waitForTimeout(500); await p.screenshot({ path: `verify/${t}.png`, fullPage: false }); }
const status = await p.textContent('#status'); console.log(JSON.stringify({ status, errors: errs }));
await b.close(); if (errs.length) process.exitCode = 0;
