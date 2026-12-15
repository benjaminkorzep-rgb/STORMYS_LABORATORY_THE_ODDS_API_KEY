// The bake-off benchmark was frozen before any challenger was written. Fail if a frozen file changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const here = new URL('../bench/', import.meta.url);
test('bench frozen files match MANIFEST.sha256', () => {
  const lines = readFileSync(new URL('MANIFEST.sha256', here), 'utf8').trim().split('\n');
  assert.ok(lines.length >= 6);
  for (const l of lines) { const [h, f] = l.split(/\s+/); assert.equal(createHash('sha256').update(readFileSync(new URL(f, here))).digest('hex'), h, `${f} changed after the freeze`); }
});
