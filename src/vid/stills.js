// 普通照片没有连续转速。独立搜索前后两张与隔一张的双向旋转，再检查三张的闭合差。
import { D2R } from '../app/geom.js';
import { halve, prepLevel } from './feat.js';
import { ncc, refine } from './register.js';
import { fovShortDeg } from './plan.js';
import { angleDeg, exp, log, mul, tr, I3 } from './rot.js';

function levels(rgb, w, h) {
  let image = { rgb, w, h };
  const reduce = len => {
    while (Math.max(image.w, image.h) > len) image = halve(image.rgb, image.w, image.h);
    return image;
  };
  const m = reduce(320), s = reduce(110);
  return {
    coarse: prepLevel(s.rgb, s.w, s.h, 0.95, 4.8, null, 0.62),
    medium: prepLevel(m.rgb, m.w, m.h, 1, 7, null, 0.7),
  };
}

// 水平转动在仰拍照片里常伴随较大的画面旋转。用小图同时搜索三轴，取几个分离的峰。
function seed(A, Z, cam) {
  const { w, h } = A.coarse, peaks = [], best = [];
  const step = Math.max(0.012, Math.min(0.09, 0.095 * cam.scale));
  const nx = Math.round(11 * w / Math.max(w, h)), ny = Math.round(11 * h / Math.max(w, h));
  for (let i = -nx; i <= nx; i++) for (let j = -ny; j <= ny; j++) for (let k = -3; k <= 3; k++) {
    const R = exp([j * step, i * step, k * 0.13]);
    const [, y, c, ov] = ncc(A.coarse, Z.coarse, cam, R, 3);
    if (ov >= 0.14) peaks.push({ R, score: (0.55 * y + 0.45 * c) * ov ** 0.1 });
  }
  for (const p of peaks.sort((a, b) => b.score - a.score)) {
    if (best.some(q => angleDeg(mul(q.R, tr(p.R))) < 7)) continue;
    best.push(p);
    if (best.length === 5) break;
  }
  const refined = best.map(p => {
    const coarse = refine(A.coarse, Z.coarse, cam, p.R, 2, 0.04, 1e-3);
    return refine(A.medium, Z.medium, cam, coarse.R, 4, 0.029, 3e-4);
  });
  return refined.sort((a, b) => a.cost - b.cost)[0]?.R || I3();
}

function checkPair(forward, reverse) {
  if (!forward || !reverse) return null;
  const cycle = mul(forward.R, reverse.R), err = angleDeg(cycle);
  const c1 = Math.min(forward.c1, reverse.c1), c2 = Math.min(forward.c2, reverse.c2);
  const ov = Math.min(forward.ov, reverse.ov);
  if (!(err <= 0.6 && c1 >= 0.76 && ov >= 0.14)) return null;
  const R = mul(exp(log(cycle).map(t => -0.5 * t)), forward.R);
  // 低重叠的匹配须同时有可靠亮度、颜色信息。灰度照片需要更高的亮度相关性。
  const strong = err < 0.45 && ((c1 >= 0.9 && c2 >= 0.62) || (c1 >= 0.97 && ov >= 0.3));
  return { R, c1, c2, ov, strong, err };
}

export async function registerStills(B, cam) {
  const { n, w, h } = B, adj = Array(n - 1).fill(null), long = [], links = [], cuts = [];
  const cache = new Map(), pairs = [], jobs = [];
  const level = k => {
    if (!cache.has(k)) cache.set(k, levels(B.rgb(k), w, h));
    return cache.get(k);
  };
  B.seedStart?.(Math.max(0, 2 * n - 3));
  for (let a = 0; a < n - 1; a++) {
    for (let b = a + 1; b <= Math.min(a + 2, n - 1); b++) {
      if (!B.live()) return null;
      const A = level(a), Z = level(b);
      pairs.push({ a, b });
      jobs.push({ a, b, inits: [seed(A, Z, cam)], robust: false },
        { a: b, b: a, inits: [seed(Z, A, cam)], robust: false });
      B.seedStep?.();
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    cache.delete(a);
  }
  if (!B.live()) return null;
  const matches = await B.reg(cam, jobs, false, 'adj');
  if (!B.live()) return null;
  // 有效重叠较小时，精配会跳离小图中已经找到的峰。只在正反向独立搜索结果
  // 本来就接近、反向精配也可靠时，才可用其逆再试一次；仍须通过双向核对。
  const retry = [];
  matches.forEach((m, i) => {
    const other = matches[i ^ 1], j = jobs[i];
    if (checkPair(m, other) || !(other?.c1 >= 0.9 && other.c2 >= 0.62 && other.ov >= 0.14)) return;
    if (angleDeg(mul(j.inits[0], other.R)) <= 2) retry.push({ ...j, i, inits: [tr(other.R)] });
  });
  if (retry.length) {
    const again = await B.reg(cam, retry, false, 'long');
    if (!B.live()) return null;
    retry.forEach(({ i }, k) => { if (checkPair(again[k], matches[i ^ 1])) matches[i] = again[k]; });
  }
  const byPair = new Map();
  pairs.forEach((p, i) => {
    p.res = checkPair(matches[2 * i], matches[2 * i + 1]);
    if (p.res) byPair.set(p.a * n + p.b, p.res);
  });
  for (let i = 0; i + 2 < n; i++) {
    const a = byPair.get(i * n + i + 1), b = byPair.get((i + 1) * n + i + 2), c = byPair.get(i * n + i + 2);
    if (!a || !b || !c) continue;
    if (angleDeg(mul(mul(b.R, a.R), tr(c.R))) < 0.65) a.supported = b.supported = c.supported = true;
    else c.rejected = true;
  }
  const covered = new Set();
  for (const { a, b, res } of pairs) {
    if (!res || res.rejected || (!res.strong && !res.supported)) continue;
    if (b === a + 1) adj[a] = res;
    else long.push({ a, b, cls: 1, res });
    links.push({ a, b, R: res.R, kind: b === a + 1 ? 'adj' : 'long', sigma: (res.strong ? 0.12 : 0.25) * D2R });
    for (let i = a; i < b; i++) covered.add(i);
  }
  for (let a = 0; a < n - 1; a++) if (!covered.has(a)) cuts.push(a);
  return { adj, long, fovS: fovShortDeg(cam, w, h), links, cuts, offsets: [] };
}
