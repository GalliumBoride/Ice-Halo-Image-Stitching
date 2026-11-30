// 预烘焙表 vs Light-Point-Trace 引擎现算: 随机太阳高度 (多数不在 0.1° 格点上), 两条线集合互相的最大距离.
//   node tools/test-baked.mjs [个数=40]
import fs from 'node:fs';
import { traceArcs, ARC_PRESETS } from '../src/arcs.js';
import { BAKED_IDS } from '../src/presets.js';
import { bakedTable } from '../src/baked.js';

const index = JSON.parse(fs.readFileSync('src/baked/arcs.json', 'utf8'));
const table = bakedTable(index, new Uint8Array(fs.readFileSync('src/baked/arcs.bin')));
const R2D = 180 / Math.PI, D2R = Math.PI / 180;
const ang = (a, b) => Math.atan2(Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]), a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) * R2D;
function distArc(p, a, b) {
  let nx = a[1] * b[2] - a[2] * b[1], ny = a[2] * b[0] - a[0] * b[2], nz = a[0] * b[1] - a[1] * b[0]; const nl = Math.hypot(nx, ny, nz);
  if (nl < 1e-12) return ang(p, a); nx /= nl; ny /= nl; nz /= nl;
  const s = p[0] * nx + p[1] * ny + p[2] * nz, fx = p[0] - s * nx, fy = p[1] - s * ny, fz = p[2] - s * nz;
  const inA = (a[1] * fz - a[2] * fy) * nx + (a[2] * fx - a[0] * fz) * ny + (a[0] * fy - a[1] * fx) * nz, inB = (fy * b[2] - fz * b[1]) * nx + (fz * b[0] - fx * b[2]) * ny + (fx * b[1] - fy * b[0]) * nz;
  return inA >= 0 && inB >= 0 ? Math.asin(Math.min(1, Math.abs(s))) * R2D : Math.min(ang(p, a), ang(p, b));
}
const segsOf = lines => { const S = []; for (const l of lines) for (let i = 3; i < l.length; i += 3) S.push([[l[i - 3], l[i - 2], l[i - 1]], [l[i], l[i + 1], l[i + 2]]]); return S; };
const ptsOf = lines => { const P = []; for (const l of lines) for (let i = 0; i < l.length; i += 3) P.push([l[i], l[i + 1], l[i + 2]]); return P; };
// 格子 (1°) 里放小段, 查点到小段集合的距离 (只到 CAP 为止)
function nearFn(segs, CAP = 1) {
  const c = D2R, m = new Map(), key = (x, y, z) => `${Math.floor(x / c)},${Math.floor(y / c)},${Math.floor(z / c)}`;
  for (const [a, b] of segs) {
    const n = Math.max(1, Math.ceil(ang(a, b))), seen = new Set();
    for (let s = 0; s <= n; s++) { const t = s / n, k = key(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t); if (!seen.has(k)) { seen.add(k); (m.get(k) || m.set(k, []).get(k)).push([a, b]); } }
  }
  return p => {
    const ix = Math.floor(p[0] / c), iy = Math.floor(p[1] / c), iz = Math.floor(p[2] / c);
    let best = CAP;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const L = m.get(`${ix + dx},${iy + dy},${iz + dz}`); if (L) for (const [a, b] of L) { const d = distArc(p, a, b); if (d < best) best = d; }
    }
    return best;
  };
}

// 格点 (0.1° 的整数倍): 表就是最终结果, 必须 ≤ GRID_TOL. 格点之间: 页面先显示插值的线, 引擎精确算好后替换 — 这里只要求 p99 ≤ MID_P99, 最大值只报告.
const N = +(process.argv[2] || 40), GRID_TOL = 0.045, MID_P99 = 0.1;   // 格点: 去重 0.02 + 拟合 0.02 + 量化
let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const suns = process.env.SUNS ? process.env.SUNS.split(',').map(Number) : [24, 24.05, 0, 45.37, -10, 90];
while (!process.env.SUNS && suns.length < N) suns.push(+(-10 + 100 * rnd()).toFixed(rnd() < 0.4 ? 1 : 2));
const onGrid = h => Math.abs(h * 10 - Math.round(h * 10)) < 1e-6;
const lenOf = l => { let L = 0; for (let i = 3; i < l.length; i += 3) L += ang([l[i - 3], l[i - 2], l[i - 1]], [l[i], l[i + 1], l[i + 2]]); return L; };
const q = (d, x) => { if (!d.length) return 0; const s = d.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(x * s.length))]; };
let bad = 0;
const all = {};
for (const h of suns) for (const id of BAKED_IDS) {
  // 引擎偶尔给出缩成一点的线 (长度 < 0.02°, 如汇聚点): 表里不存, 这里也不比
  const exact = traceArcs(ARC_PRESETS[id], h).filter(l => lenOf(l) > 0.02), bk = table.lines(id, h);
  const toB = nearFn(segsOf(bk)), toE = nearFn(segsOf(exact));
  const dE = ptsOf(exact).map(toB), dB = ptsOf(bk).map(toE);
  (all[id] ||= []).push({ h, grid: onGrid(h), p99: Math.max(q(dE, 0.99), q(dB, 0.99)), max: Math.max(q(dE, 1), q(dB, 1)), emax: q(dE, 1), bmax: q(dB, 1) });
}
for (const [id, R] of Object.entries(all)) {
  const G = R.filter(r => r.grid), M = R.filter(r => !r.grid);
  const gWorst = G.reduce((a, r) => (r.max > a.max ? r : a), { max: 0 }), mP99 = M.length ? M.map(r => r.p99).sort((a, b) => a - b)[Math.floor(M.length * 0.9)] : 0, mWorst = M.reduce((a, r) => (r.max > a.max ? r : a), { max: 0 });
  const okG = gWorst.max <= GRID_TOL, okM = mP99 <= MID_P99;
  if (!okG || !okM) bad++;
  console.log(`${okG && okM ? 'ok ' : 'BAD'} ${id.padEnd(13)} grid (${G.length}): worst ${gWorst.max.toFixed(3)}°${gWorst.h !== undefined ? ` at h=${gWorst.h}` : ''}   between (${M.length}): p99 at 90% of altitudes ${mP99.toFixed(3)}°, worst ${mWorst.max.toFixed(3)}°${mWorst.h !== undefined ? ` at h=${mWorst.h}` : ''} (replaced by the exact lines in the page)`);
}
console.log(bad ? `\n${bad} presets off` : '\nbaked table matches the engine');
process.exit(bad ? 1 : 0);
