// 晕弧辅助线对账: 引擎算出的曲线 vs 教科书闭式 (环天顶弧高度 / 上切弧切点 / 幻日位置).
import { traceArc, traceArcs, ARC_PRESETS } from '../src/arcs.js';
import { aeOf, parhelionDaz, dirAE, dot, R2D, D2R } from '../src/app/geom.js';

let bad = 0;
const check = (name, got, want, tol) => { const ok = Math.abs(got - want) <= tol; if (!ok) bad++; console.log(`${ok ? 'ok ' : 'BAD'} ${name}: ${got.toFixed(4)} (expect ${want.toFixed(4)} ± ${tol})`); };
const pointsOf = lines => { const p = []; for (const l of lines) for (let i = 0; i < l.length; i += 3) p.push([l[i], l[i + 1], l[i + 2]]); return p; };
const n = 1.31;
for (const h of [10, 20, 30]) {
  // 环天顶弧在太阳方位处的高度: sin e = √(n² − cos² h)
  let t0 = performance.now();
  const cza = pointsOf(traceArcs(ARC_PRESETS.cza, h));
  const atAz0 = cza.map(aeOf).filter(a => Math.abs(a[0]) < 0.2).map(a => a[1]);
  check(`CZA elevation at sun azimuth, h=${h}`, atAz0.length ? atAz0.reduce((a, b) => a + b) / atAz0.length : NaN, Math.asin(Math.sqrt(n * n - Math.cos(h * D2R) ** 2)) * R2D, 0.05);
  // 上切弧最低点 = 22° 晕顶 (h + 最小偏向角)
  const tan = pointsOf(traceArcs(ARC_PRESETS.tangent, h));
  const top = tan.map(aeOf).filter(a => Math.abs(a[0]) < 0.15 && a[1] > h).map(a => a[1]);
  const dmin = 2 * Math.asin(n / 2) * R2D - 60;
  check(`upper tangent arc touches 22° halo top, h=${h} (${tan.length} pts, ${(performance.now() - t0).toFixed(0)} ms)`, Math.min(...top), h + dmin, 0.05);
  // 幻日 (板晶 3-5) 离太阳最近的点 = Bravais 公式
  const sd = pointsOf(traceArc({ path: [3, 5], mode: 'plate', mirror: true }, h));
  const S = dirAE(0, h), near = sd.map(aeOf).map(a => Math.abs(a[0])).reduce((a, b) => Math.min(a, b), 999);
  check(`parhelion azimuth offset, h=${h}`, near, parhelionDaz(h), 0.02);
  check(`parhelion stays at sun elevation, h=${h}`, Math.max(...sd.map(aeOf).map(a => Math.abs(a[1] - h))), 0, 0.01);
}
for (const id of Object.keys(ARC_PRESETS)) {
  const t0 = performance.now(), lines = traceArcs(ARC_PRESETS[id], 20);
  const pts = pointsOf(lines), ae = pts.map(aeOf), mn = a => a.reduce((x, y) => Math.min(x, y), Infinity), mx = a => a.reduce((x, y) => Math.max(x, y), -Infinity);
  const els = ae.map(a => a[1]), maxGap = [0, ...lines.map(l => { let g = 0; for (let i = 3; i < l.length; i += 3) g = Math.max(g, Math.acos(Math.min(1, l[i] * l[i - 3] + l[i + 1] * l[i - 2] + l[i + 2] * l[i - 1])) * R2D); return g; })].reduce((a, b) => Math.max(a, b));
  const sunDist = pts.map(p => Math.acos(Math.max(-1, Math.min(1, dot(p, dirAE(0, 20))))) * R2D);
  console.log(`${id.padEnd(13)} ${String(lines.length).padStart(3)} lines ${String(pts.length).padStart(6)} pts  el ${mn(els).toFixed(1)}…${mx(els).toFixed(1)}  sun-dist ${mn(sunDist).toFixed(2)}…${mx(sunDist).toFixed(1)}  max step ${maxGap.toFixed(2)}°  ${(performance.now() - t0).toFixed(0)} ms`);
}
// 不断链: 每条线内相邻两点 ≤ 3°; 每个线头要么接在别的线上 (≤ 0.05°), 要么是真端点 (离别的线 ≥ 0.5°; 自己的线沿线 1° 以内不算)
const angD = (l, i, m, j) => Math.acos(Math.max(-1, Math.min(1, l[i] * m[j] + l[i + 1] * m[j + 1] + l[i + 2] * m[j + 2]))) * R2D;
// 点 l[i] 到小段 m[j]–m[j+1] 的距离 (度; 小段很短, 用弦近似)
const segD = (l, i, m, j) => {
  const ax = m[j], ay = m[j + 1], az = m[j + 2], dx = m[j + 3] - ax, dy = m[j + 4] - ay, dz = m[j + 5] - az;
  const t = Math.max(0, Math.min(1, ((l[i] - ax) * dx + (l[i + 1] - ay) * dy + (l[i + 2] - az) * dz) / (dx * dx + dy * dy + dz * dz || 1)));
  return Math.hypot(l[i] - ax - t * dx, l[i + 1] - ay - t * dy, l[i + 2] - az - t * dz) * R2D;
};
for (const h of [5, 24, 45]) for (const id of Object.keys(ARC_PRESETS)) {
  const lines = traceArcs(ARC_PRESETS[id], h);
  let step = 0, loose = [];
  lines.forEach((l, a) => {
    const nn = l.length / 3;
    for (let i = 1; i < nn; i++) step = Math.max(step, angD(l, 3 * i - 3, l, 3 * i));
    for (const e of [0, nn - 1]) {
      const along = new Float64Array(nn);
      if (e === 0) for (let i = 1; i < nn; i++) along[i] = along[i - 1] + angD(l, 3 * i - 3, l, 3 * i);
      else for (let i = nn - 2; i >= 0; i--) along[i] = along[i + 1] + angD(l, 3 * i + 3, l, 3 * i);
      let best = Infinity;
      // 到别的线 (折线的每一小段, 不只是顶点) 的距离
      lines.forEach((m, b) => { for (let j = 0; j < m.length / 3; j++) if (!(a === b && along[j] < 1)) {
        best = Math.min(best, angD(l, 3 * e, m, 3 * j));
        if (j + 1 < m.length / 3 && !(a === b && along[j + 1] < 1)) best = Math.min(best, segD(l, 3 * e, m, 3 * j));
      } });
      if (best > 0.05 && best < 0.5) loose.push(best.toFixed(2));
    }
  });
  const ok = step <= 3 && !loose.length;
  if (!ok) bad++;
  if (!ok || h === 24) console.log(`${ok ? 'ok ' : 'BAD'} continuous ${id} h=${h}: ${lines.length} lines, max step ${step.toFixed(2)}°${loose.length ? ', loose ends ' + loose.join(' ') : ''}`);
}
// Parry: 各面对分别落在哪里 (h = 20°)
for (const spec of ARC_PRESETS.parry) {
  const pts = pointsOf(traceArc(spec, 20)).map(aeOf);
  if (!pts.length) { console.log(`parry ${spec.path.join('-')}: (none)`); continue; }
  const mid = pts.filter(a => Math.abs(a[0]) < 1).map(a => a[1]);
  console.log(`parry ${spec.path.join('-')}: az ${Math.min(...pts.map(a => a[0])).toFixed(0)}…${Math.max(...pts.map(a => a[0])).toFixed(0)}, el ${Math.min(...pts.map(a => a[1])).toFixed(1)}…${Math.max(...pts.map(a => a[1])).toFixed(1)}${mid.length ? `, on sun meridian at el ${Math.min(...mid).toFixed(1)}…${Math.max(...mid).toFixed(1)}` : ''}`);
}
console.log(bad ? `\n${bad} FAILED` : '\nall arc checks passed');
process.exit(bad ? 1 : 0);
