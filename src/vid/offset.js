// 在缩小后的像素平面上独立估计局部平移。转成相机转动后才与球面配准比较。
import { halve, halveMask, prepLevel } from './feat.js';
import { exp, mul, tr, angleDeg } from './rot.js';
import { ncc, refine } from './register.js';

export function offsetLevel(rgb, w, h, skip, broad = false) {
  while (Math.max(w, h) > 180) {
    const next = halve(rgb, w, h);
    if (skip) skip = halveMask(skip, w, h);
    ({ rgb, w, h } = next);
  }
  return broad ? prepLevel(rgb, w, h, 3.5, 16, skip) : prepLevel(rgb, w, h, 1, 6, skip);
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

export function pixelOffset(A, B, cam, stride = 3) {
  const { w, h } = A, nx = Math.floor(w / (2 * stride)), ny = Math.floor(h / (2 * stride));
  let peak = translation(A, B, 0, 0, stride);
  for (let y = -ny; y <= ny; y++) for (let x = -nx; x <= nx; x++) {
    const p = translation(A, B, x * stride, y * stride, stride);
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
  // 在第一轮全部结束后，已补回的边也能作为邻帧。两边必须各有一条实际匹配，禁止连续猜测。
  const sides = new Map(graph.links.filter(l => l.b === l.a + 1).map(l => [l.a, l.R]));
  for (const a of graph.cuts) {
    const left = sides.get(a - 1), right = sides.get(a + 1);
    if (!left || !right) continue;
    await new Promise(resolve => setTimeout(resolve, 0));
    if (!B.live()) return [];
    cache.clear();
    const attempt = bridge(B, cam, a, left, right, level);
    const o = offsets.find(x => x.a === a);
    if (o) Object.assign(o, attempt.info);
    else offsets.push(attempt.info);
    if (!attempt.link) continue;
    graph.links.push(attempt.link);
    repaired.add(a);
  }
  graph.cuts = graph.cuts.filter(i => !repaired.has(i));
  return offsets;
}

// 一段平滑的晕弧常被压缩噪声淹没。放宽带通尺度寻找亮带和色差，再回到细尺度、前后帧双向复核。
function bridge(B, cam, a, left, right, level) {
  const b = a + 1, broad = i => offsetLevel(B.rgb(i), B.w, B.h, B.skip, true);
  const A = broad(a), Z = broad(b), p = pixelOffset(A, Z, cam);
  const info = { a, b, dx: p.dx * B.w / A.w, dy: p.dy * B.h / A.h, corr: p.corr, method: 'window', accepted: false };
  if (p.corr < 0.62 || p.overlap < 0.4) return { info };
  const r = refine(A, Z, cam, p.R, 2, 0.02, 1e-4);
  const R = r.R;
  Object.assign(info, { c1: r.c1, c2: r.c2, overlap: r.ov });
  if (r.c1 < 0.84 || r.c2 < 0.76 || r.ov < 0.48) return { info };
  const reverse = refine(Z, A, cam, pixelOffset(Z, A, cam).R, 2, 0.02, 1e-4);
  info.cycleDeg = angleDeg(mul(reverse.R, R));
  if (info.cycleDeg > 1.75 || reverse.c1 < 0.8 || angleDeg(R) > 3 + 1.6 * Math.max(angleDeg(left), angleDeg(right))) return { info };
  const cross = (U, V, R, i, j) => {
    const [, c1, c2, overlap] = ncc(U, V, cam, R, 1);
    const [, fine, color] = ncc(level(i), level(j), cam, R, 1);
    return { a: i, b: j, c1, c2, overlap, fine, color };
  };
  const checks = [cross(broad(a - 1), Z, mul(R, left), a - 1, b), cross(A, broad(b + 1), mul(right, R), a, b + 1)];
  const [, fine, color] = ncc(level(a), level(b), cam, R, 1);
  Object.assign(info, { fine, color, checks });
  if (fine < 0.54 || color < 0.48 ||
      !checks.every(c => c.c1 >= 0.67 && c.c2 >= 0.55 && c.overlap >= 0.34 && c.fine >= 0.45 && c.color >= 0.4)) return { info };
  info.accepted = true;
  return { info, link: { a, b, R, sigma: 0.55 * Math.PI / 180, kind: 'offset' } };
}

// ncc 的输出使用共享缓冲区。把亮度、色度和有效重叠折成一个数后再做下一次比较。
function quality(A, Z, cam, R) {
  const [cost, , , overlap] = ncc(A, Z, cam, R, 1);
  return (1 - cost) * Math.min(1, Math.sqrt(overlap / 0.55));
}

/** 用独立平移初值检查已接通的相邻帧。同一帧对只留一条边，避免对同一批像素重复计权。
 * C 已经利用跨帧和闭环求解。没有第三帧验证、像素证据不足或新解与全局解矛盾时保留原边。
 */
export async function balanceOffsets(B, cam, links, C) {
  const byA = new Map(links.filter(l => l.kind === 'adj').map(l => [l.a, l]));
  const cache = new Map(), checks = [], edits = new Map();
  B.reviewStart?.(byA.size);
  const level = i => {
    if (!cache.has(i)) cache.set(i, offsetLevel(B.rgb(i), B.w, B.h, B.skip));
    return cache.get(i);
  };
  let last = performance.now();
  for (const l of byA.values()) {
    B.reviewStep?.();
    if (performance.now() - last > 35) {
      await new Promise(resolve => setTimeout(resolve, 0));
      if (!B.live()) return null;
      last = performance.now();
    }
    const { a, b } = l, prev = byA.get(a - 1), next = byA.get(b);
    if ((!prev && !next) || !C[a] || !C[b]) continue;
    for (const k of cache.keys()) if (k < a - 1) cache.delete(k);
    const A = level(a), Z = level(b), p = pixelOffset(A, Z, cam, 4);
    const check = { a, b, dx: p.dx * B.w / A.w, dy: p.dy * B.h / A.h, corr: p.corr, action: 'keep', weight: 1 };
    checks.push(check);
    if (p.corr < 0.45 || p.overlap < 0.4) continue;
    const candidate = refine(A, Z, cam, p.R, 2, 0.016, 1e-4);
    if (candidate.c1 < 0.65 || candidate.ov < 0.4) continue;
    const R = candidate.R, delta = angleDeg(mul(R, tr(l.R)));
    const direct = quality(A, Z, cam, l.R), pixel = quality(A, Z, cam, R);
    // 同一个第三帧分别核对两个解。两侧都可用时选重叠和相关性较好的一侧。
    const tests = [];
    if (prev) tests.push({ k: a - 1, eval: u => quality(level(a - 1), Z, cam, mul(u, prev.R)) });
    if (next) tests.push({ k: b + 1, eval: u => quality(A, level(b + 1), cam, mul(next.R, u)) });
    const refs = tests.map(t => ({ k: t.k, old: t.eval(l.R), alt: t.eval(R) }));
    const best = refs.sort((x, y) => Math.max(y.old, y.alt) - Math.max(x.old, x.alt))[0];
    Object.assign(check, { deltaDeg: delta, direct, pixel, check: best.k, cross: best.old, pixelCross: best.alt });
    if (Math.min(pixel, best.alt) < 0.62) continue;
    const gain = pixel - direct, crossGain = best.alt - best.old;
    const confidence = Math.min(1, (Math.min(pixel, best.alt) - 0.62) / 0.28);
    const factor = delta / 0.6;
    let weight = 1, action = 'keep', rotation = l.R;
    if (factor < 1 && Math.abs(gain) < 0.06 && Math.abs(crossGain) < 0.06) {
      weight += 0.5 * confidence * (1 - factor * factor);
      action = 'agree';
    } else if (factor > 1 && gain > -0.04 && crossGain > -0.04) {
      // 两组像素都支持另一解时，再用含闭环的全局朝向作独立核对。
      const expected = mul(C[b], tr(C[a]));
      const closer = angleDeg(mul(R, tr(expected))) + 0.2 < angleDeg(mul(l.R, tr(expected)));
      if (closer && gain > 0.06 && crossGain > 0.06 && refs.every(x => x.alt >= x.old - 0.04)) {
        rotation = R; action = 'replace'; weight = 0.75;
      } else {
        // 同一段弧可以沿切线滑动。保留球面解，但降低它对相邻帧的约束。
        weight = 1 / (1 + Math.min(3, confidence * (factor - 1)));
        action = 'ambiguous';
      }
    } else continue;
    Object.assign(check, { weight, action });
    edits.set(l, { ...l, R: rotation, sigma: l.sigma / Math.sqrt(weight) });
  }
  return { links: links.map(l => edits.get(l) || l), checks };
}
