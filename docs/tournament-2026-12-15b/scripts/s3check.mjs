import * as H from './lib.mjs'; import { probs, picks, INC } from './pipe.mjs';
const a = picks(INC, probs(INC, H.oos)), b = picks({ ...INC, pm: H.S3.mult }, probs({ ...INC, pm: H.S3.mult }, H.oos));
const key = (p) => p.day + p.market + p.side + p.price; const A = new Set(a.map(key)), B = new Set(b.map(key));
console.log('only inc', a.filter((p) => !B.has(key(p))).map((p) => [p.side, p.price, p.profit]), 'only mult', b.filter((p) => !A.has(key(p))).map((p) => [p.side, p.price, p.profit]));
const t = (c) => { const ps = picks(c, probs(c, H.tune)); return [ps.length, (ps.reduce((s, p) => s + p.profit, 0) / ps.length * 100).toFixed(1)]; };
console.log('tune inc', t(INC), 'tune mult', t({ ...INC, pm: H.S3.mult }));
