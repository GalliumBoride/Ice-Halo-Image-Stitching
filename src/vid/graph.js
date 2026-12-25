// 视频自动对齐 — 把帧间配准接成每一帧的朝向.
//   未知数 = 每帧的朝向 C_i (世界 → 相机, 相机坐标 = 右 / 上 / 前);  约束 = 配准 C_b ≈ R·C_a.
//   anchors 固定局部坐标系；手动标注用 prior.targets 软约束。
//   先从锚点沿配准一帧帧带过去当初值, 再整体最小二乘 (稳健损失: 个别配错的不会拖歪全局).
// 无 DOM, 浏览器 / Worker / Node 共用.

import { exp, log, mul, tr, ortho } from './rot.js';

/** 连通块编号 (并查集) */
export function components(n, links) {
  const p = new Int32Array(n).map((_, i) => i), find = i => { while (p[i] !== i) { p[i] = p[p[i]]; i = p[i]; } return i; };
  for (const l of links) { const a = find(l.a), b = find(l.b); if (a !== b) p[a] = b; }
  return Array.from({ length: n }, (_, i) => find(i));
}

/** 带状对称正定方程组 A·x = b. A: 下三角带状存储 band[i·(k+1) + (j − i + k)], j ∈ [i − k, i]. 原地分解, 返回 x */
function solveBanded(band, b, n, k) {
  const K = k + 1, at = (i, j) => i * K + (j - i + k);
  for (let i = 0; i < n; i++) {
    const j0 = Math.max(0, i - k);
    for (let j = j0; j <= i; j++) {
      let s = band[at(i, j)];
      for (let m = Math.max(j0, j - k); m < j; m++) s -= band[at(i, m)] * band[at(j, m)];
      if (j === i) { if (!(s > 1e-300)) s = 1e-300; band[at(i, i)] = Math.sqrt(s); }
      else band[at(i, j)] = s / band[at(j, j)];
    }
  }
  const x = Float64Array.from(b);
  for (let i = 0; i < n; i++) { let s = x[i]; for (let m = Math.max(0, i - k); m < i; m++) s -= band[at(i, m)] * x[m]; x[i] = s / band[at(i, i)]; }
  for (let i = n - 1; i >= 0; i--) { let s = x[i]; for (let m = i + 1; m <= Math.min(n - 1, i + k); m++) s -= band[at(m, i)] * x[m]; x[i] = s / band[at(i, i)]; }
  return x;
}

/**
 * n 帧; links: [{ a, b, R (a → b), sigma (弧度) }]; anchors: Map(帧 → C).
 * unary: [{ k, v, S, ang, sigma }] — 第 k 帧里相机坐标方向 v 上的那个点, 在世界里离方向 S 的角距应当是 ang (弧度).
 *   (22° 晕的内缘点: 离太阳 21.7°. 这种约束只管「晕套不套得上」, 绕太阳转多少仍由帧间配准定.)
 * prior: { C, sigma } 上一轮朝向及允许的变化量 (弧度)。用作初值与软约束，不会替代用户固定的帧。
 *   指定 prior.targets: [{ k, C, sigma }] 时，prior.C 只作初值，约束来自 targets（同帧可有多条）。
 * 返回 { C: 每帧的朝向或 null (接不到任何锚点), comp: 连通块编号, resid: 每条约束解完后的偏差 (度), iters }
 */
export function solvePoses(n, links, anchors, { fScale = 2, maxIter = 20, unary = null, prior = null } = {}) {
  const comp = components(n, links), C = new Array(n).fill(null);
  const anchored = new Set([...anchors.keys()].map(i => comp[i]));
  // 初值: 从所有锚点同时出发, 沿约束一层层带过去 (先走跨度小的)
  const adj = Array.from({ length: n }, () => []);
  for (const l of links) { adj[l.a].push({ to: l.b, R: l.R, s: l.sigma * (1 + 0.01 * Math.abs(l.b - l.a)) }); adj[l.b].push({ to: l.a, R: tr(l.R), s: l.sigma * (1 + 0.01 * Math.abs(l.b - l.a)) }); }
  for (const a of adj) a.sort((p, q) => p.s - q.s);
  let front = [];
  for (const [i, Ci] of anchors) { C[i] = Ci.slice(); front.push(i); }
  if (prior) for (let i = 0; i < n; i++) if (prior.C[i] && !anchors.has(i)) {
    C[i] = prior.C[i].slice(); front.push(i); anchored.add(comp[i]);
  }
  while (front.length) {
    const next = [];
    for (const i of front) for (const e of adj[i]) if (!C[e.to]) { C[e.to] = mul(e.R, C[i]); next.push(e.to); }
    front = next;
  }
  // 自由的帧 (在有锚点的连通块里, 自己不是锚点) → 未知数编号
  const id = new Int32Array(n).fill(-1);
  let nf = 0;
  for (let i = 0; i < n; i++) if (C[i] && !anchors.has(i) && anchored.has(comp[i])) id[i] = nf++;
  const use = links.filter(l => C[l.a] && C[l.b] && (id[l.a] >= 0 || id[l.b] >= 0));
  const un = (unary || []).filter(u => C[u.k] && id[u.k] >= 0);
  const targets = prior ? (prior.targets || prior.C.flatMap((Ci, k) => Ci ? [{ k, C: Ci, sigma: prior.sigma }] : []))
    .filter(t => id[t.k] >= 0) : [];
  const resOf = l => log(mul(tr(l.R), mul(C[l.b], tr(C[l.a]))));
  let iters = 0;
  if (nf && (use.length || targets.length)) {
    let kb = 0;
    for (const l of use) if (id[l.a] >= 0 && id[l.b] >= 0) kb = Math.max(kb, Math.abs(id[l.a] - id[l.b]));
    const N = 3 * nf, k = 3 * kb + 2, K = k + 1;
    for (; iters < maxIter; iters++) {
      const band = new Float64Array(N * K), g = new Float64Array(N);
      const add = (i, j, v) => { if (i >= j) band[i * K + (j - i + k)] += v; };
      for (const l of use) {
        const r = resOf(l), w = 1 / l.sigma, z = (r[0] * r[0] + r[1] * r[1] + r[2] * r[2]) * w * w / (fScale * fScale);
        const wt = w * w / Math.sqrt(1 + z);                    // soft-L1 的等效权
        const ia = id[l.a], ib = id[l.b], M = l.R;
        // 残差 ≈ r + Mᵀ·δ_b − δ_a
        if (ia >= 0) { for (let c = 0; c < 3; c++) { add(3 * ia + c, 3 * ia + c, wt); g[3 * ia + c] -= wt * r[c]; } }
        if (ib >= 0) {
          // Jᵀ·J = M·Mᵀ = I;  Jᵀ·r = M·r
          const Mr = [M[0] * r[0] + M[1] * r[1] + M[2] * r[2], M[3] * r[0] + M[4] * r[1] + M[5] * r[2], M[6] * r[0] + M[7] * r[1] + M[8] * r[2]];
          for (let c = 0; c < 3; c++) { add(3 * ib + c, 3 * ib + c, wt); g[3 * ib + c] += wt * Mr[c]; }
        }
        if (ia >= 0 && ib >= 0) {
          // 交叉块 J_bᵀ·J_a = −M (行 = b 的分量, 列 = a 的分量)
          for (let c = 0; c < 3; c++) for (let d = 0; d < 3; d++) {
            const v = -wt * M[3 * c + d], i = 3 * ib + c, j = 3 * ia + d;
            if (i >= j) add(i, j, v); else add(j, i, v);
          }
        }
      }
      for (const t of targets) {
        const r = log(mul(C[t.k], tr(t.C))), wt = 1 / (t.sigma * t.sigma);
        for (let c = 0; c < 3; c++) { const j = 3 * id[t.k] + c; add(j, j, wt); g[j] += wt * r[c]; }
      }
      for (const u of un) {
        // 残差 r = ∠(Cᵀ·v, S) − ang;  C ← exp(δ)·C 时 ∠ 的变化 = δ · (v × C·S) / sin ∠
        const Ck = C[u.k], S = u.S, v = u.v, sc = [Ck[0] * S[0] + Ck[1] * S[1] + Ck[2] * S[2], Ck[3] * S[0] + Ck[4] * S[1] + Ck[5] * S[2], Ck[6] * S[0] + Ck[7] * S[1] + Ck[8] * S[2]];
        const J = [v[1] * sc[2] - v[2] * sc[1], v[2] * sc[0] - v[0] * sc[2], v[0] * sc[1] - v[1] * sc[0]], sn = Math.hypot(J[0], J[1], J[2]);
        if (sn < 1e-6) continue;
        const r = Math.atan2(sn, v[0] * sc[0] + v[1] * sc[1] + v[2] * sc[2]) - u.ang, w = 1 / u.sigma, z = r * r * w * w / (fScale * fScale), wt = w * w / Math.sqrt(1 + z), i0 = 3 * id[u.k];
        for (let c = 0; c < 3; c++) { g[i0 + c] += wt * r * J[c] / sn; for (let d = 0; d <= c; d++) add(i0 + c, i0 + d, wt * J[c] * J[d] / (sn * sn)); }
      }
      for (let i = 0; i < N; i++) band[i * K + k] *= 1 + 1e-9;
      const rhs = new Float64Array(N);
      for (let i = 0; i < N; i++) rhs[i] = -g[i];
      const x = solveBanded(band, rhs, N, k);
      let big = 0;
      for (let i = 0; i < n; i++) if (id[i] >= 0) {
        const d = [x[3 * id[i]], x[3 * id[i] + 1], x[3 * id[i] + 2]];
        big = Math.max(big, Math.hypot(d[0], d[1], d[2]));
        C[i] = ortho(mul(exp(d), C[i]));
      }
      if (big < 1e-8) { iters++; break; }
    }
  }
  for (let i = 0; i < n; i++) if (C[i] && !anchored.has(comp[i])) C[i] = null;
  const resid = links.map(l => (C[l.a] && C[l.b] ? Math.hypot(...resOf(l)) * 180 / Math.PI : NaN));
  return { C, comp, resid, iters };
}
