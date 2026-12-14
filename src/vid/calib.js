// 视频自动对齐 — 镜头自己定: 不知道焦距也不知道镜头公式时, 从画面自身的转动把它们解出来.
//   原理: 相机只转不挪时, 两帧之间的画面变形由「转动 + 镜头」唯一决定. 镜头设错了, 再怎么调转动,
//   画面边上也对不齐 (转得越多越明显) → 相关变低. 所以挑一些转过小半个画面的帧对, 扫一遍尺度, 相关最高处就是答案.
//   精度有限 (约 2–3%), 只当初值; 有 22° 晕时由晕的半径校准 (anchor.js).
// 无 DOM, 浏览器 / Worker / Node 共用.

import { refine, register, searchInit, ncc } from './register.js';
import { exp, log, mul, I3 } from './rot.js';

const D2R = Math.PI / 180;
/** 还不知道镜头时先用的: 线性, 长边视场 77° */
export const NOMINAL = { lens: 'linear', scale: 0.8 };

/** 换一个尺度后同一对帧的转动 (画面中心的像素位移不变): 俯仰、偏航 ∝ scale, 绕视线转的那一份不变 */
export function rescale(R, s0, s1) { const v = log(R); return exp([v[0] * s1 / s0, v[1] * s1 / s0, v[2]]); }

/** 只做粗一级的配准 (定镜头时够用, 快). 配不上再大范围搜一次. 返回 { R, c1, c2, ov, cost } */
export function registerCoarse(FA, FB, cam, inits) {
  let best = null, bc = Infinity;
  for (const R of inits && inits.length ? inits : [I3()]) { const c = ncc(FA.L[1], FB.L[1], cam, R, 3)[0]; if (c < bc) { bc = c; best = R; } }
  let out = refine(FA.L[1], FB.L[1], cam, best, 3, 0.6 * D2R, 2e-4);
  if (out.c1 >= 0.75 && out.ov >= 0.2) return out;
  for (const c of searchInit(FA, FB, cam)) {
    const r = refine(FA.L[1], FB.L[1], cam, c.R, 3, 0.6 * D2R, 2e-4);
    if (r.ov >= 0.15 && r.c1 + r.c2 > out.c1 + out.c2 + 0.02) out = r;
  }
  return out;
}

/**
 * 挑定镜头用的帧对. adj[i] = 第 i → i+1 帧按 NOMINAL 配准的结果. w, h: 帧的尺寸.
 * 每对转过约 0.45 个短边 (按 NOMINAL 下的像素位移算), 中间不能跨过配不上的地方; 在全片里均匀取最多 max 对.
 * 返回 [{ a, b, R0 }] (R0 = NOMINAL 下的接力转动)
 */
export function calibPairs(adj, w, h, max = 16) {
  const n = adj.length + 1, K0 = (Math.max(w, h) / 2) / NOMINAL.scale, target = 0.45 * Math.min(w, h), all = [];
  for (let a = 0; a < n - 2; a++) {
    let R = I3();
    for (let b = a + 1; b < n && b - a <= 40; b++) {
      const r = adj[b - 1];
      if (!r || r.c1 < 0.8 || r.ov < 0.2) break;
      R = mul(r.R, R);
      const v = log(R), shift = Math.hypot(v[0], v[1]) * K0;
      if (shift >= target) { if (shift < 1.5 * target) all.push({ a, b, R0: R }); break; }
    }
  }
  if (all.length <= max) return all;
  const out = [];
  for (let k = 0; k < max; k++) out.push(all[Math.floor((k + 0.5) * all.length / max)]);
  return out;
}

/** 一对帧在给定镜头下配得多好 (代价越小越好). fine: 用细一级 (慢, 更灵敏) */
export function pairCost(FA, FB, cam, R0n, fine) {
  const R0 = rescale(R0n, NOMINAL.scale, cam.scale);
  if (!fine) return refine(FA.L[1], FB.L[1], cam, R0, 3, 0.6 * D2R, 2e-4).cost;
  const co = refine(FA.L[1], FB.L[1], cam, R0, 3, 0.6 * D2R, 2e-4);
  return refine(FA.L[0], FB.L[0], cam, co.R, 3, 0.2 * D2R, 5e-5).cost;
}

/** 扫描用的尺度: 等比, 线性镜头下长边视场约 33° – 131° */
export function scaleGrid(n = 15, lo = 0.30, hi = 2.2) { const g = []; for (let i = 0; i < n; i++) g.push(lo * Math.pow(hi / lo, i / (n - 1))); return g; }

/** 一批帧对在一个镜头下的平均代价 (单线程; 网页里同样的事分给 Worker) */
export function meanCost(F, pairs, cam, fine) { let s = 0; for (const p of pairs) s += pairCost(F[p.a], F[p.b], cam, p.R0, fine); return s / Math.max(1, pairs.length); }

/**
 * 定镜头. evalCams(cams, fine) → Promise<每个镜头下全部帧对的平均代价>: 一次给一批镜头, 可以并行算.
 * lenses: 要比较的镜头公式 (排在前面的优先, 后面的要明显更好才换).
 * 返回 { lens, scale, cost, curve: { lens: [[scale, cost]…] }, sharp }:
 *   sharp = 最低处比两边 (尺度差 ±15%) 低多少 — 太小说明画面转得不够 / 没什么可比的, 结果不可信.
 */
export async function calibrate(evalCams, lenses = ['linear', 'stereo', 'equidist']) {
  const grid = scaleGrid(), cams = [], curve = {};
  for (const lens of lenses) for (const s of grid) cams.push({ lens, scale: s });
  const c0 = await evalCams(cams, false);
  let best = null;
  lenses.forEach((lens, li) => {
    const c = grid.map((s, i) => [s, c0[li * grid.length + i]]);
    curve[lens] = c;
    let k = 0; for (let i = 1; i < c.length; i++) if (c[i][1] < c[k][1]) k = i;
    if (!best || c[k][1] < best.cost - 0.004) best = { lens, k, cost: c[k][1] };
  });
  // 最低点附近用细一级: 先在左右各一格之间取 9 点, 再在最低的那点左右取 5 点, 最后过最低三点作抛物线
  const lens = best.lens, c = curve[lens], lo = Math.log(c[Math.max(0, best.k - 1)][0]), hi = Math.log(c[Math.min(c.length - 1, best.k + 1)][0]);
  const round = async (a, b, m) => {
    const xs = Array.from({ length: m }, (_, i) => a + (b - a) * i / (m - 1)), f = await evalCams(xs.map(x => ({ lens, scale: Math.exp(x) })), true);
    let k = 0; for (let i = 1; i < m; i++) if (f[i] < f[k]) k = i;
    return { xs, f, k };
  };
  const r1 = await round(lo, hi, 9), step = (hi - lo) / 8;
  const r2 = await round(r1.xs[r1.k] - step, r1.xs[r1.k] + step, 5), k = Math.max(1, Math.min(3, r2.k));
  const a = r2.f[k - 1], b = r2.f[k], d = r2.f[k + 1], den = a - 2 * b + d;
  const x = r2.xs[k] + (den > 1e-12 ? Math.max(-1, Math.min(1, 0.5 * (a - d) / den)) : 0) * step / 2;
  return { lens, scale: Math.exp(x), cost: Math.min(...r2.f), curve, sharp: 0.5 * (r1.f[0] + r1.f[8]) - Math.min(...r1.f) };
}
