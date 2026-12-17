// Guards the move of the nba-matchup Worker into Ben's own Cloudflare account (2026-12-13).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveSources } from '../site/sources.js';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('wrangler config takes the account from CLOUDFLARE_ACCOUNT_ID, not the old account', () => {
  const w = read('worker/wrangler.toml');
  assert.doesNotMatch(w, /^\s*account_id\s*=/m, 'account_id must come from the deploy secret');
  assert.match(w, /id = "42f5412703e14e4893093293a918587a"/, 'KV SNAP must be nba-matchup-SNAP in Ben\'s account');
  assert.doesNotMatch(w, /f816dbba56a749bfb2c9d67158a29ee5/, 'old account KV id still bound');
  assert.match(w, /crons = \["\*\/20 \* \* \* \*", "5-59\/20 \* \* \* \*"\]/, 'cron schedule changed');
});

test('nothing outside comments points at the old Worker address', () => {
  for (const p of ['site/config.json', 'worker/src/push.js', 'scripts/build-snapshot.mjs']) {
    assert.doesNotMatch(read(p), /nbalab/, `${p} still names nba-matchup.nbalab.workers.dev`);
  }
});

test('the site falls back to its own origin when workerUrl is empty', () => {
  const cfg = JSON.parse(read('site/config.json'));
  const urls = resolveSources(cfg).map(s => s.url);
  assert.ok(urls.includes('./api/snapshot.json'), 'same-origin Worker snapshot must stay in the race');
  assert.ok(urls.every(u => !u.includes('<')), 'unresolved placeholder leaked');
});

test('deploy-worker re-embeds the site before wrangler deploy', () => {
  const y = read('.github/workflows/deploy-worker.yml');
  const gen = y.indexOf('node scripts/gen-static.mjs'), dep = y.indexOf('wrangler@4 deploy'), cp = y.indexOf('cp -r core site/core');
  assert.ok(cp > -1 && gen > cp && dep > gen, 'order must be: copy core, gen-static, deploy');
});
