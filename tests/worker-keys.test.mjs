// The Worker's push and refresh keys (scripts/worker-keys.mjs), checked against how push.js uses them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeVapid, publicKeyFromJwk, refreshKey, workerSecrets } from '../scripts/worker-keys.mjs';

test('the public key is the 65-byte uncompressed point of the private key', () => {
  const v = makeVapid();
  const raw = Buffer.from(v.publicKey, 'base64url');
  assert.equal(raw.length, 65);
  assert.equal(raw[0], 4);
  const jwk = JSON.parse(v.privateJwk);
  assert.deepEqual(raw.subarray(1, 33), Buffer.from(jwk.x, 'base64url'));
  assert.deepEqual(raw.subarray(33), Buffer.from(jwk.y, 'base64url'));
});

test('a signature made the way push.js makes it verifies against the public key', async () => {
  const v = makeVapid();
  const priv = await crypto.subtle.importKey('jwk', JSON.parse(v.privateJwk), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const pub = await crypto.subtle.importKey('raw', Buffer.from(v.publicKey, 'base64url'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const msg = new TextEncoder().encode('header.payload');
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, msg);
  assert.equal(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, sig, msg), true);
});

test('the private JWK carries only the key fields', () => {
  assert.deepEqual(Object.keys(JSON.parse(makeVapid().privateJwk)).sort(), ['crv', 'd', 'kty', 'x', 'y']);
});

test('each run makes a new key pair', () => {
  assert.notEqual(makeVapid().publicKey, makeVapid().publicKey);
});

test('publicKeyFromJwk rejects a key that is not P-256', () => {
  assert.throws(() => publicKeyFromJwk({ kty: 'EC', crv: 'P-384', x: 'AA', y: 'AA' }), /not a P-256/);
});

test('the refresh key is the same for one token and different for another', () => {
  assert.equal(refreshKey('tok-a'), refreshKey('tok-a'));
  assert.notEqual(refreshKey('tok-a'), refreshKey('tok-b'));
  assert.match(refreshKey('tok-a'), /^[0-9a-f]{64}$/);
  assert.throws(() => refreshKey(''), /CLOUDFLARE_API_TOKEN/);
});

test('the secrets file holds exactly the three Worker secrets', () => {
  const s = workerSecrets('tok-a');
  assert.deepEqual(Object.keys(s).sort(), ['REFRESH_KEY', 'VAPID_PRIVATE_JWK', 'VAPID_PUBLIC']);
  assert.equal(s.REFRESH_KEY, refreshKey('tok-a'));
});

test('no secret name is also a wrangler var, and the site carries no push key of its own', () => {
  const w = readFileSync(new URL('../worker/wrangler.toml', import.meta.url), 'utf8');
  for (const name of ['VAPID_PUBLIC', 'VAPID_PRIVATE_JWK', 'REFRESH_KEY']) assert.doesNotMatch(w, new RegExp(`^\\s*${name}\\s*=`, 'm'), name);
  assert.match(w, /^PUBLIC_URL = "https:\/\/nba-matchup\.benkorzep13\.workers\.dev"$/m);
  assert.equal(JSON.parse(readFileSync(new URL('../site/config.json', import.meta.url), 'utf8')).vapidPublicKey, undefined);
});
