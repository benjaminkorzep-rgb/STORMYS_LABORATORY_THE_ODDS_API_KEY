import { readFileSync } from 'node:fs';
export const G = JSON.parse(readFileSync('/tmp/bt/espn-games.json'));
export const P = JSON.parse(readFileSync('/tmp/bt/espn-props.json'));
export const MK = (t) => { const s = String(t || '').toLowerCase(); if (/milestone|1st|first|quarter|half|double|triple/.test(s)) return null;
  if (/points.*rebounds.*assists|pts.*reb.*ast|\bpra\b/.test(s)) return 'pra'; if (/three|3-?pt|3-?point/.test(s)) return "fg3m";
  if (/\+|and|&/.test(s)) return null; if (/point/.test(s)) return 'pts'; if (/rebound/.test(s)) return 'reb'; if (/assist/.test(s)) return 'ast'; return null; };
export function csv(path) { const txt = readFileSync(path, 'utf8').trim().split(/\r?\n/); const head = txt[0].split(',');
  return txt.slice(1).map((l) => { const v = []; let cur = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === ',' && !q) { v.push(cur); cur = ''; } else cur += ch; } v.push(cur); return Object.fromEntries(head.map((h, i) => [h, v[i]])); }); }
export const norm = (n) => String(n || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z ]/g, '').replace(/\b(jr|sr|ii|iii|iv)\b/g, '').replace(/\s+/g, ' ').trim();
