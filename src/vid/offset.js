// 在缩小后的像素平面上独立估计局部平移。只为跟踪断点提供初值。
import { halve, halveMask, prepLevel } from './feat.js';
import { exp, mul, tr, angleDeg } from './rot.js';
import { ncc, refine } from './register.js';

export function offsetLevel(rgb, w, h, skip) {
  while (Math.max(w, h) > 180) {
    const next = halve(rgb, w, h);
    if (skip) skip = halveMask(skip, w, h);
    ({ rgb, w, h } = next);
  }
  return prepLevel(rgb, w, h, 1, 6, skip);
}

function translation(A, B, dx, dy, step) {
  const { w, h } = A, x0 = Math.max(0, -dx), y0 = Math.max(0, -dy), x1 = Math.min(w, w - dx), y1 = Math.min(h, h - dy);
  let aa = 0, bb = 0, ab = 0, n = 0;
  for (let y = y0; y < y1; y += step) for (let x = x0; x < x1; x += step) {
    const i = y * w + x, j = i + dy * w + dx;
    if (!(A.m[i] && B.m[j])) continue;
    const u = A.bp[i], v = B.bp[j], a = A.ch[i], b = B.ch[j];
    aa += u * u + a * a; bb += v * v + b * b; ab += u * v + a * b; n++;
  }
  const overlap = n * step * step / (w * h);
  const corr = ab / Math.sqrt(aa * bb + 1);
  const score = overlap < 0.3 ? 0 : corr * Math.pow(overlap, 0.2);
  return { dx, dy, corr, overlap, score };
}

export function pixelOffset(A, B, cam) {
  const { w, h } = A, nx = Math.floor(w / 6), ny = Math.floor(h / 6);
  let peak = translation(A, B, 0, 0, 3);
  for (let y = -ny; y <= ny; y++) for (let x = -nx; x <= nx; x++) {
    const p = translation(A, B, x * 3, y * 3, 3);
    if (p.score > peak.score) peak = p;
  }
  const { dx, dy } = peak;
  peak = translation(A, B, dx, dy, 1);
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) {
    const p = translation(A, B, dx + x, dy + y, 1);
    if (p.score > peak.score) peak = p;
  }
  const k = 2 * cam.scale / Math.max(w, h);
  return { ...peak, R: exp([peak.dy * k, peak.dx * k, 0]) };
}

// 单段亮弧沿切线滑动也会很像。跨到第三帧验证，只为未连通的地方增加弱约束。
export async function recoverOffsets(B, cam, adj, graph) {
  const cache = new Map(), offsets = [], cuts = new Set(graph.cuts);
  const level = i => {
    if (!cache.has(i)) cache.set(i, offsetLevel(B.rgb(i), B.w, B.h, B.skip));
    return cache.get(i);
  };
  let last = performance.now();
  for (const a of graph.cuts) {
    if (![a - 1, a + 1].some(i => adj[i]?.c1 >= 0.75 && !cuts.has(i))) continue;
    if (performance.now() - last > 40) {
      await new Promise(resolve => setTimeout(resolve, 0));
      if (!B.live()) return [];
      last = performance.now();
      cache.clear();
    }
    const b = a + 1, A = level(a), Z = level(b), p = pixelOffset(A, Z, cam);
    const info = { a, b, dx: p.dx * B.w / A.w, dy: p.dy * B.h / A.h, corr: p.corr, accepted: false };
    offsets.push(info);
    if (p.corr < 0.5 || p.overlap < 0.4) continue;
    const fit = R => refine(A, Z, cam, R, 2, 0.016, 1e-4);
    const good = u => u.c1 >= 0.8 && u.c2 >= 0.65 && u.ov >= 0.45;
    const r = fit(p.R);
    if (!good(r)) continue;
    let best = null;
    for (const j of [a - 1, b]) {
      const near = adj[j];
      if (!near || near.c1 < 0.75 || cuts.has(j)) continue;
      // 沿弧方向有多个近似等价解时，优先保持相邻帧的转动连续。
      const dist = u => angleDeg(mul(u.R, tr(near.R)));
      const alt = fit(near.R);
      const u = good(alt) && alt.cost <= r.cost + 0.06 && dist(alt) < dist(r) ? alt : r;
      if (dist(u) > Math.max(3, 0.7 * angleDeg(near.R))) continue;
      const q = j < a ? ncc(level(j), Z, cam, mul(u.R, near.R), 1) : ncc(A, level(b + 1), cam, mul(near.R, u.R), 1);
      if (q[1] >= 0.75 && q[2] >= 0.6 && q[3] >= 0.35 && (!best || q[0] < best.cost))
        best = { u, cost: q[0], cross: q[1], check: j < a ? j : b + 1 };
    }
    if (!best) continue;
    const { u, cross, check } = best;
    Object.assign(info, { accepted: true, c1: u.c1, c2: u.c2, overlap: u.ov, check, cross });
    graph.links.push({ a, b, R: u.R, sigma: 0.35 * Math.PI / 180, kind: 'offset' });
  }
  const repaired = new Set(offsets.filter(o => o.accepted).map(o => o.a));
  graph.cuts = graph.cuts.filter(i => !repaired.has(i));
  return offsets;
}
