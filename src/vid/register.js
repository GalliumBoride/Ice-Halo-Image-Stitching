// 视频自动对齐 — 两帧之间的配准: 只差一个转动 R (3 个自由度), 让带通后的亮度与色度在重叠处相关最大.
//   相机坐标 = (右, 上, 前); R 把 A 帧相机里的方向变成 B 帧相机里的方向 (r_B = R·r_A).
//   镜头 = 拼接网页里的五种公式 (r = K·g(θ)), 由用户对好的那一帧给出.
// 无 DOM, 浏览器 / Worker / Node 共用.

import { LENS } from '../app/geom.js';
import { exp, mul, tr, angleDeg, I3 } from './rot.js';

const D2R = Math.PI / 180;

/** 取样网格在 B 帧相机里的方向 (每级、每个步长算一次) */
const gridCache = new Map();
function gridOf(cam, w, h, step) {
  const key = `${cam.lens}|${cam.scale}|${w}|${h}|${step}`;
  let g = gridCache.get(key);
  if (g) return g;
  const L = LENS[cam.lens], K = (Math.max(w, h) / 2) / cam.scale, cx = w / 2, cy = h / 2;
  const xs = [], ys = [];
  for (let x = step >> 1; x < w; x += step) xs.push(x);
  for (let y = step >> 1; y < h; y += step) ys.push(y);
  const n = xs.length * ys.length, rays = new Float64Array(3 * n), idx = new Int32Array(n), ok = new Uint8Array(n);
  let k = 0;
  for (const y of ys) for (const x of xs) {
    const dx = x + 0.5 - cx, dy = cy - (y + 0.5), rho = Math.hypot(dx, dy), th = L.gi(rho / K);
    idx[k] = y * w + x;
    if (th <= L.max) {
      const s = Math.sin(th);
      rays[3 * k] = rho > 1e-9 ? s * dx / rho : 0; rays[3 * k + 1] = rho > 1e-9 ? s * dy / rho : 0; rays[3 * k + 2] = Math.cos(th);
      ok[k] = 1;
    }
    k++;
  }
  g = { n, rays, idx, ok, K, cx, cy };
  if (gridCache.size > 64) gridCache.clear();
  gridCache.set(key, g);
  return g;
}

/**
 * 相关. LA, LB: 同一级的特征 { w, h, bp, ch, m }. R: A → B.
 * 在 B 的取样点上比较「B 自己的值」与「从 A 取来的值」. 返回 [代价, 亮度相关, 色度相关, 重叠比例].
 */
const OUT = [1, 0, 0, 0];
export function ncc(LA, LB, cam, R, step) {
  const { w, h } = LB, G = gridOf(cam, w, h, step), { n, rays, idx, ok, K, cx, cy } = G;
  const lens = cam.lens, lin = lens === 'linear', Lm = LENS[lens], g = Lm.g, tmax = Lm.max;
  const r0 = R[0], r1 = R[1], r2 = R[2], r3 = R[3], r4 = R[4], r5 = R[5], r6 = R[6], r7 = R[7], r8 = R[8];
  const abp = LA.bp, ach = LA.ch, am = LA.m, bbp = LB.bp, bch = LB.ch, bm = LB.m, wm1 = w - 1, hm1 = h - 1;
  const sky = cam.sky, ground = w * h * 0.65;
  let cnt = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, ta = 0, tb = 0, taa = 0, tbb = 0, tab = 0;
  for (let k = 0; k < n; k++) {
    const ib = idx[k];
    if (!ok[k] || !bm[ib]) continue;
    const bx = rays[3 * k], by = rays[3 * k + 1], bz = rays[3 * k + 2];
    // r_A = Rᵀ·r_B
    const x = r0 * bx + r3 * by + r6 * bz, y = r1 * bx + r4 * by + r7 * bz, z = r2 * bx + r5 * by + r8 * bz;
    let px, py;
    if (lin) {
      if (z < 0.15) continue;
      px = cx + K * x / z - 0.5; py = cy - K * y / z - 0.5;
    } else {
      const rho = Math.sqrt(x * x + y * y), th = Math.atan2(rho, z);
      if (th > tmax) continue;
      const rr = rho > 1e-12 ? K * g(th) / rho : 0;
      px = cx + rr * x - 0.5; py = cy - rr * y - 0.5;
    }
    if (!(px >= 0 && py >= 0 && px < wm1 && py < hm1)) continue;
    const x0 = px | 0, y0 = py | 0, i0 = y0 * w + x0;
    if (!(am[i0] & am[i0 + 1] & am[i0 + w] & am[i0 + w + 1])) continue;
    const fx = px - x0, fy = py - y0, w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
    const wt = sky && (ib >= ground || i0 >= ground) ? 0.15 : 1;
    const a1 = wt * (abp[i0] * w00 + abp[i0 + 1] * w10 + abp[i0 + w] * w01 + abp[i0 + w + 1] * w11);
    const a2 = wt * (ach[i0] * w00 + ach[i0 + 1] * w10 + ach[i0 + w] * w01 + ach[i0 + w + 1] * w11);
    const b1 = wt * bbp[ib], b2 = wt * bch[ib];
    cnt++;
    sa += a1; sb += b1; saa += a1 * a1; sbb += b1 * b1; sab += a1 * b1;
    ta += a2; tb += b2; taa += a2 * a2; tbb += b2 * b2; tab += a2 * b2;
  }
  const ov = cnt / n;
  if (cnt < 0.10 * n) { OUT[0] = 1; OUT[1] = 0; OUT[2] = 0; OUT[3] = ov; return OUT; }
  const c1 = (sab - sa * sb / cnt) / Math.sqrt((saa - sa * sa / cnt) * (sbb - sb * sb / cnt) + 1e-12);
  const c2 = (tab - ta * tb / cnt) / Math.sqrt((taa - ta * ta / cnt) * (tbb - tb * tb / cnt) + 1e-12);
  OUT[0] = 1 - (sky ? 0.9 * c1 + 0.1 * c2 : 0.5 * (c1 + c2)); OUT[1] = c1; OUT[2] = c2; OUT[3] = ov;
  return OUT;
}

/** 三维单纯形下降 (Nelder–Mead). f(p) → 数; 从 0 出发, 初始边长 size. 返回 { x, f, evals } */
export function minimize3(f, size, tol, maxEvals = 220) {
  const P = [[0, 0, 0], [size, 0, 0], [0, size, 0], [0, 0, size]], F = P.map(f);
  let evals = 4;
  const order = () => { const o = [0, 1, 2, 3].sort((a, b) => F[a] - F[b]); const p = o.map(i => P[i]), v = o.map(i => F[i]); for (let i = 0; i < 4; i++) { P[i] = p[i]; F[i] = v[i]; } };
  for (;;) {
    order();
    let d = 0;
    for (let i = 1; i < 4; i++) d = Math.max(d, Math.hypot(P[i][0] - P[0][0], P[i][1] - P[0][1], P[i][2] - P[0][2]));
    if ((d < tol && F[3] - F[0] < 1e-6) || d < tol * 0.1 || evals >= maxEvals) break;
    const c = [0, 1, 2].map(k => (P[0][k] + P[1][k] + P[2][k]) / 3);
    const at = t => [0, 1, 2].map(k => c[k] + t * (P[3][k] - c[k]));
    const xr = at(-1), fr = f(xr); evals++;
    if (fr < F[0]) {
      const xe = at(-2), fe = f(xe); evals++;
      if (fe < fr) { P[3] = xe; F[3] = fe; } else { P[3] = xr; F[3] = fr; }
    } else if (fr < F[2]) { P[3] = xr; F[3] = fr; }
    else {
      const xc = fr < F[3] ? at(-0.5) : at(0.5), fc = f(xc); evals++;
      if (fc < Math.min(fr, F[3])) { P[3] = xc; F[3] = fc; }
      else {
        for (let i = 1; i < 4; i++) { P[i] = [0, 1, 2].map(k => P[0][k] + 0.5 * (P[i][k] - P[0][k])); F[i] = f(P[i]); evals++; }
      }
    }
  }
  return { x: P[0], f: F[0], evals };
}

/** 在一级上从 Rb 出发精修. 返回 { R, c1, c2, ov } */
export function refine(LA, LB, cam, Rb, step, size, tol) {
  const f = p => ncc(LA, LB, cam, mul(exp(p), Rb), step)[0];
  const r = minimize3(f, size, tol), R = mul(exp(r.x), Rb), q = ncc(LA, LB, cam, R, step);
  return { R, c1: q[1], c2: q[2], ov: q[3], cost: q[0] };
}

/**
 * 配准: 粗 (1 级) → 精 (0 级). FA, FB: features() 的结果. R0: 初值.
 * 精配只在「相关够高且离粗配不超过 1°」时采用, 否则留用粗配的结果.
 * 返回 { R, c1 (亮度相关), c2 (色度相关), ov (重叠比例) }
 */
export function register(FA, FB, cam, R0) {
  const co = refine(FA.L[1], FB.L[1], cam, R0 || I3(), 3, 0.6 * D2R, 2e-4);
  const fi = refine(FA.L[0], FB.L[0], cam, co.R, 3, 0.15 * D2R, 5e-5);
  // 粗层的掩膜向外扩得更远，有效像素不足时 co 可能只是未经优化的初值。
  if (co.ov < 0.15 && fi.ov >= 0.2 && fi.c1 >= 0.8) return fi;
  if (fi.c1 < 0.6 || angleDeg(mul(fi.R, tr(co.R))) > 1.0) return co;
  return fi;
}

/**
 * 大范围搜索初值 (预测的初值配不上时用): 在 3 级 (长边 80) 上把 B 相对 A 左右 / 上下错开试一遍,
 * 取最好的几个在 3 级、2 级上各自精修, 返回按 2 级代价从小到大排的候选 [{ R, cost }].
 */
export function searchInit(FA, FB, cam, Rc = I3(), keep = 3) {
  const L3a = FA.L[3], L3b = FB.L[3], Lm = LENS[cam.lens], K3 = (Math.max(L3b.w, L3b.h) / 2) / cam.scale;
  const dth = 2 / K3;                                            // 3 级上 2 个像素对应的角度 (画面中心处)
  const half = (len) => { const t = Lm.gi((len / 2) / K3); return Number.isFinite(t) ? Math.min(t, Lm.max) : Lm.max; };
  const rx = Math.min(1.2, half(L3b.w)), ry = Math.min(1.2, half(L3b.h));     // 最多错开半个画面 (不超过 70°)
  const nx = Math.max(1, Math.round(rx / dth)), ny = Math.max(1, Math.round(ry / dth)), cand = [];
  for (let j = -ny; j <= ny; j++)
    for (let i = -nx; i <= nx; i++) {
      const R = mul(exp([j * dth, i * dth, 0]), Rc), q = ncc(L3a, L3b, cam, R, 1);
      if (q[3] >= 0.15) cand.push({ i, j, cost: q[0] });
    }
  cand.sort((a, b) => a.cost - b.cost);
  const top = [];
  for (const c of cand) { if (top.every(t => Math.abs(t.i - c.i) + Math.abs(t.j - c.j) > 3)) top.push(c); if (top.length >= keep) break; }
  const out = [];
  for (const c of top) {
    const a = refine(L3a, L3b, cam, mul(exp([c.j * dth, c.i * dth, 0]), Rc), 1, dth, 2e-3);
    const b = refine(FA.L[2], FB.L[2], cam, a.R, 2, dth / 2, 8e-4);
    out.push({ R: b.R, cost: b.cost, c1: b.c1 });
  }
  return out.sort((a, b) => a.cost - b.cost);
}

/**
 * 接力用的配准: 先在给的几个初值里挑粗一级代价最小的; 配得不好 (亮度相关 < need) 再做大范围搜索.
 * 返回 { R, c1, c2, ov, searched }
 */
export function registerRobust(FA, FB, cam, inits, need = 0.75) {
  let best = null, bc = Infinity;
  for (const R of inits && inits.length ? inits : [I3()]) { const c = ncc(FA.L[1], FB.L[1], cam, R, 3)[0]; if (c < bc) { bc = c; best = R; } }
  let out = register(FA, FB, cam, best);
  out.searched = false;
  if (out.c1 >= need && out.ov >= 0.2) return out;
  for (const c of searchInit(FA, FB, cam)) {
    const r = register(FA, FB, cam, c.R);
    if (r.ov >= 0.15 && r.cost < out.cost - 0.01) { out = r; out.searched = true; }
  }
  return out;
}
