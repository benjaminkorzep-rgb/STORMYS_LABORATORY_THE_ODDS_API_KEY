// Makes the nba-matchup Worker's secrets: a fresh VAPID (Web Push) key pair and the /refresh key.
// Used by .github/workflows/setup-worker-keys.yml and refresh-worker.yml. Never prints a secret.
//   node scripts/worker-keys.mjs secrets <out.json>   writes {VAPID_PUBLIC, VAPID_PRIVATE_JWK, REFRESH_KEY}
//   node scripts/worker-keys.mjs refresh-key          prints the /refresh key (caller masks it)
// REFRESH_KEY is derived from CLOUDFLARE_API_TOKEN, so both jobs agree without storing another secret.
import { generateKeyPairSync, createHmac } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const b64u = buf => Buffer.from(buf).toString('base64url');

// Uncompressed P-256 point (0x04 || x || y), base64url: the applicationServerKey browsers expect.
export function publicKeyFromJwk(jwk) {
  const x = Buffer.from(jwk.x, 'base64url'), y = Buffer.from(jwk.y, 'base64url');
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || x.length !== 32 || y.length !== 32) throw new Error('not a P-256 EC key');
  return b64u(Buffer.concat([Buffer.from([4]), x, y]));
}

export function makeVapid() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { kty, crv, x, y, d } = privateKey.export({ format: 'jwk' });
  const jwk = { kty, crv, x, y, d };
  return { publicKey: publicKeyFromJwk(jwk), privateJwk: JSON.stringify(jwk) };
}

export function refreshKey(token) {
  if (!token) throw new Error('CLOUDFLARE_API_TOKEN is not set');
  return createHmac('sha256', token).update('nba-matchup /refresh key v1').digest('hex');
}

export function workerSecrets(token) {
  const v = makeVapid();
  return { VAPID_PUBLIC: v.publicKey, VAPID_PRIVATE_JWK: v.privateJwk, REFRESH_KEY: refreshKey(token) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, out] = process.argv.slice(2);
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (cmd === 'secrets' && out) {
    const s = workerSecrets(token);
    writeFileSync(out, JSON.stringify(s), { mode: 0o600 });
    console.log(`push public key: ${s.VAPID_PUBLIC}`);   // public by design; the private key and refresh key stay in the file
  } else if (cmd === 'refresh-key') {
    process.stdout.write(refreshKey(token));
  } else {
    console.error('usage: node scripts/worker-keys.mjs secrets <out.json> | refresh-key'); process.exit(2);
  }
}
