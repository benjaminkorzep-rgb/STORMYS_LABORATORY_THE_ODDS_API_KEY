// Runs only when the page is opened in a real browser. The page is complete without it; this adds the filter box
// and a refresh that re-reads the free GitHub-hosted feed and rebuilds the page with the same code.
import { buildReport, renderReport } from './report.js';

const RAW = 'https://raw.githubusercontent.com/benjaminkorzep-rgb/STORMYS_LABORATORY_THE_ODDS_API_KEY';
const get = async (u) => { const r = await fetch(`${u}?t=${Date.now()}`, { cache: 'no-store' }); if (!r.ok) throw new Error(`${r.status}`); return r.json(); };

function wire() {
  const q = document.getElementById('q'); const btn = document.getElementById('refresh');
  if (q) q.addEventListener('input', () => { const v = q.value.trim().toLowerCase();
    document.querySelectorAll('[data-f]').forEach((el) => { el.style.display = !v || el.dataset.f.includes(v) ? '' : 'none'; });
    if (v) document.querySelectorAll('details').forEach((d) => { if (d.querySelector('[data-f]:not([style*="none"])')) d.open = true; }); });
  if (btn) { btn.hidden = false; btn.onclick = refresh; }
}
async function refresh() {
  const live = document.getElementById('live'); live.textContent = ' refreshing…';
  try {
    const [lines, history, snapshot, daily, record] = await Promise.all([get(`${RAW}/goggles-lines/lines.json`), get(`${RAW}/goggles-lines/history.json`).catch(() => ({})),
      get(`${RAW}/snapshot-data/latest.json`), window.__DAILY ? Promise.resolve(window.__DAILY) : get(`${RAW}/snapshot-data/daily.json`), get(`${RAW}/snapshot-data/ledger-summary.json`).catch(() => null)]);
    window.__DAILY = daily;
    const R = buildReport({ lines, snapshot, daily, history, record, nowMs: Date.now() });
    document.querySelector('main').innerHTML = renderReport(R); wire();
    document.getElementById('live').textContent = ` refreshed ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  } catch (e) { live.textContent = ` refresh failed (${e.message}); showing the saved read`; }
}
wire();
const built = Date.parse(document.querySelector('meta[name=built]')?.content || '');
if (!Number.isFinite(built) || Date.now() - built > 3 * 60000) refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 120000);
