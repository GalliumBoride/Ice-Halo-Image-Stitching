// 环天顶弧只约束高度。闭环有时把一段沿弧的累计漂移集中到最弱的一条边。
// 固定可靠区间的两端，绕天顶重新分配中间帧的方位。俯仰、水平线和太阳位置不变。
import { D2R, dot, clamp } from '../app/geom.js';
import { angleDeg, exp, mul, tr, log, mv } from './rot.js';
import { ncc } from './register.js';
import { offsetLevel } from './offset.js';

const angle = (R, axis) => dot(log(R), axis) / D2R;
const turn = (C, axis, deg) => mul(C, exp(axis.map(v => v * deg * D2R)));
const rel = (C, i, j) => mul(C[j], tr(C[i]));

function score(cam, A, B, R, step) {
  let total = 0;
  for (let i = 0; i < A.length; i++) {
    const [cost, , , overlap] = ncc(A[i], B[i], cam, R, step);
    total += (1 - cost) * Math.min(1, Math.sqrt(overlap / 0.4));
  }
  return total / A.length;
}

// 最小化像素匹配代价的局部二次近似，加相邻角速度差的惩罚。
// 三对角方程的解随拉格朗日乘子线性变化。要求总角度不变，避免移动区间外的帧。
function velocities(records, first, last) {
  const smooth = 0.009;
  const solve = lambda => {
    const p = [], q = [], x = [];
    for (let i = 0; i < records.length; i++) {
      const { w, center, shift, u } = records[i];
      const div = w + 2 * smooth - smooth * (p[i - 1] || 0);
      p.push(smooth / div);
      const neighbors = (i ? q[i - 1] : first) + (i === records.length - 1 ? last : 0);
      q.push((w * (u + center + shift) + lambda + smooth * neighbors) / div);
    }
    for (let i = records.length - 1; i >= 0; i--) x[i] = q[i] + p[i] * (x[i + 1] || 0);
    return x;
  };
  const sum = x => x.reduce((a, b) => a + b, 0);
  const start = sum(solve(0));
  return solve((sum(records.map(o => o.u)) - start) / (sum(solve(1)) - start));
}

function fitSweep(B, cam, C, axis, a, l, r, delta) {
  const levels = [], records = [];
  for (let k = l; k <= r; k++) {
    const rgb = B.rgb(k);
    levels[k] = [false, true].map(wide => offsetLevel(rgb, B.w, B.h, B.skip, wide));
  }
  const rate = k => angle(mul(tr(C[k]), C[k + 1]), axis);
  for (let k = l; k < r; k++) {
    const center = k === a ? delta : 0;
    const sample = t => score(cam, levels[k], levels[k + 1], mul(turn(C[k + 1], axis, t), tr(C[k])), 2);
    const v = sample(center), left = sample(center - 3), right = sample(center + 3);
    // 绕天顶试转 ±3°。匹配峰越窄，越不应该让这一对承担漂移。
    const w = Math.max(0.002, v - 0.5 * (left + right));
    const shift = clamp(0.75 * (right - left) / w, -6, 6);
    records.push({ k, u: rate(k), center, w, shift });
  }
  const velocity = velocities(records, rate(l - 1), rate(r));
  const next = C.slice(), frames = [];
  let t = 0;
  for (let i = 0; i < records.length - 1; i++) {
    const { k, u } = records[i];
    t += velocity[i] - u;
    next[k + 1] = turn(C[k + 1], axis, t);
    frames.push({ k: k + 1, yawDeg: t });
  }
  // 验收使用完整采样和没参与拟合的隔帧匹配。跨帧没有重叠时不接受。
  const stats = X => {
    let adjacent = 0, skip = 0, maxStepDeg = 0;
    for (let k = l; k < r; k++) {
      const R = rel(X, k, k + 1);
      adjacent += score(cam, levels[k], levels[k + 1], R, 1);
      maxStepDeg = Math.max(maxStepDeg, angleDeg(R));
      if (k + 2 <= r) skip += score(cam, levels[k], levels[k + 2], rel(X, k, k + 2), 1);
    }
    const step = rel(X, a, a + 1);
    return { adjacent: adjacent / (r - l), skip: skip / (r - l - 1), maxStepDeg, stepDeg: angleDeg(step),
      score: score(cam, levels[a], levels[a + 1], step, 1) };
  };
  const before = stats(C), after = stats(next);
  const accepted = after.score > before.score + 0.04 && after.adjacent > before.adjacent &&
    after.skip > Math.max(0.52, before.skip + 0.002) && after.maxStepDeg < before.maxStepDeg * 0.88;
  return { next, report: { accepted, from: l, to: r, before, after, frames: accepted ? frames : [] } };
}

export function checkSweeps(B, cam, C, comp, links, shots, observations, anchors, offsets) {
  const fixed = new Set(anchors.map(o => o.k));
  for (const info of offsets) {
    if (!info.accepted || info.method !== 'window') continue;
    const { a, b } = info, s = shots.find(s => s.comp === comp[a]);
    if (!s || !s.zen.detail?.arcFit?.accepted || s.balance?.reason === 'parhelic') continue;
    const axis = mv(tr(s.W), [0, 0, 1]), edge = links.find(l => l.a === a && l.b === b && l.kind === 'offset');
    if (!edge) continue;
    const diff = mul(tr(C[b]), mul(edge.R, C[a])), delta = angle(diff, axis);
    if (Math.abs(delta) < 5 || Math.abs(delta) > 65 || Math.abs(delta) < 0.99 * angleDeg(diff)) continue;
    const ok = k => C[k] && comp[k] === s.comp;
    const along = k => {
      const pts = observations.filter(p => p.k === k);
      const cza = pts.filter(p => p.id === 'cza');
      if (fixed.has(k) || cza.length < Math.max(5, 0.5 * pts.length)) return false;
      // 上侧弧在顶端可与环天顶弧相切。出现明显不同的法线时，沿弧方向也有定位信息。
      const z = Math.abs(dot(cza[0].S, axis));
      return pts.every(p => Math.abs(Math.abs(dot(p.S, axis)) - z) < 0.05);
    };
    let l = a, r = b;
    while (l > a - 10 && ok(l - 2) && along(l)) l--;
    while (r < b + 10 && ok(r + 2) && along(r)) r++;
    if (r - l < 5 || !ok(l - 1) || !ok(r + 1)) continue;
    if (!links.some(e => e.kind === 'loop' && e.a <= l && e.b >= r && comp[e.a] === s.comp)) continue;
    if (links.some(e => e.kind === 'loop' && ((e.a > l && e.a < r) || (e.b > l && e.b < r)))) continue;
    const { next, report } = fitSweep(B, cam, C, axis, a, l, r, delta);
    info.sweep = report;
    if (report.accepted) for (let k = l + 1; k < r; k++) C[k] = next[k];
  }
}
