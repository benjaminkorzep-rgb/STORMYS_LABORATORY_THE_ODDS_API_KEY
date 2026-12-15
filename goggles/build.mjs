// Embeds goggles/web/* into goggles/worker/static.js so the Worker serves the app with no assets upload.
import fs from 'node:fs'; import path from 'node:path'; import { execSync } from 'node:child_process';
const dir = new URL('./web/', import.meta.url).pathname;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
let rev = 'dev'; try { rev = execSync('git rev-parse --short HEAD').toString().trim(); } catch {}
const build = `${rev} ${new Date().toISOString()}`;
const files = { __build: build };
for (const f of fs.readdirSync(dir)) { let buf = fs.readFileSync(path.join(dir, f)); if (f === 'sw.js' || f === 'index.html') buf = Buffer.from(buf.toString().replaceAll('__BUILD__', build));
  files['/' + f] = [types[path.extname(f)] || 'application/octet-stream', buf.toString('base64')]; }
fs.writeFileSync(new URL('./worker/static.js', import.meta.url), 'export const FILES = ' + JSON.stringify(files) + ';\n');
console.log('embedded', Object.keys(files).length - 1, 'files, build', build);
