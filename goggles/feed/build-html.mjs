// Builds goggles.html: the full report pre-rendered (readable with no JavaScript, e.g. in a Files preview) plus a
// small script that adds filtering and a live refresh when the page runs in Safari.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { buildReport, renderReport } from '../web/report.js';

const here = new URL('.', import.meta.url).pathname;
let bundle = null;
export function clientBundle() {
  if (bundle) return bundle;
  bundle = execFileSync('npx', ['--yes', 'esbuild', `${here}../web/client.js`, '--bundle', '--format=iife', '--minify', '--target=safari16'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  return bundle;
}
export function buildHtml(inputs) { return htmlFor(buildReport(inputs)); }
export function htmlFor(R) {
  const css = fs.readFileSync(`${here}report.css`, 'utf8');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Goggle$ · ${R.slateDate}</title>
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="built" content="${R.at}"><style>${css}</style></head><body><main>${renderReport(R)}</main>
<script>${clientBundle().replace(/<\/script/gi, '<\\/script')}</script></body></html>`;
}
