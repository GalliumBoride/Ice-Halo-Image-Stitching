// 晕弧辅助线: 用光点法引擎 (engine/lp.js, 取自 Light-Point-Trace, 一字未改) 算出天上的曲线.
//   一自由度取向 (板晶 / Parry): 弧本身就是一条曲线 D(α).
//   二自由度取向 (柱晶 / Lowitz): 只画焦散线 J = 0 (照片里最亮、最锐的那条边), 与原 Image Fitter 窗体一致.
// 输出: 折线数组, 每条是 Float32Array [x, y, z, x, y, z, …] (单位方向; 世界系见 app/geom.js, 与引擎相同).

import { LP, setSun, setIndex, PathCtx, faceOk, chain3, newC3, valid3, jana3, OMode } from './engine/lp.js';

const TAU = 2 * Math.PI;

/** mode: 'column' | 'plate' | 'parry' | 'lowitz';  fixed: 柱晶 = c 轴倾角 ζ°, Parry / Lowitz = roll° */
export function modeOf(mode, fixed) {
  const f = Number.isFinite(fixed) ? fixed : 90;
  switch (mode) {
    case 'plate': return { om: OMode.ZetaFixed, fx: 0, dof: 1 };
    case 'parry': return { om: OMode.ZetaFixed, fx: Math.PI / 2, dof: 1, roll: (f % 360) * Math.PI / 180 };
    case 'lowitz': return { om: OMode.ZenFree, fx: (f % 360) * Math.PI / 180, dof: 2 };
    default: return { om: OMode.ZetaFixed, fx: Math.max(0, Math.min(180, f)) * Math.PI / 180, dof: 2 };
  }
}

export function parsePath(s) {
  const faces = String(s || '').split(/[-\s,]+/).filter(Boolean).map(Number);
  if (!faces.length || faces.some(f => !Number.isInteger(f) || !faceOk(f))) return null;
  return faces;
}

function pushDir(out, c) {
  const n = Math.hypot(c.Dx, c.Dy, c.Dz) || 1;
  out.push(c.Dx / n, c.Dy / n, c.Dz / n);
}
const angBetween = (a, i, b, j) => Math.acos(Math.max(-1, Math.min(1, a[i] * b[j] + a[i + 1] * b[j + 1] + a[i + 2] * b[j + 2])));

/** 一自由度: 沿自由角取样, 成立的连续段各成一条折线; 两头二分到成立边界 */
function trace1D(P, M, N = 7200) {
  const c = newC3(P), lines = [];
  const at = t => (M.roll === undefined ? chain3(0, t, M.om, M.fx, P, c) : chain3(t, M.roll, M.om, M.fx, P, c));
  const ok = t => valid3(at(t), 1e-7);
  const edge = (tIn, tOut) => { for (let i = 0; i < 40; i++) { const m = 0.5 * (tIn + tOut); if (ok(m)) tIn = m; else tOut = m; } return tIn; };
  const h = TAU / N;
  let cur = null, prevOk = ok(0), first = null;
  for (let i = 0; i <= N; i++) {
    const t = i * h, v = i === 0 ? prevOk : ok(t);
    if (v) {
      if (!cur) { cur = []; if (i > 0) { at(edge(t, t - h)); pushDir(cur, c); } else first = cur; }
      at(t); pushDir(cur, c);
    } else if (cur) {
      at(edge(t - h, t)); pushDir(cur, c);
      lines.push(cur); cur = null;
    }
    prevOk = v;
  }
  if (cur) { if (first && first !== cur && lines[0] === first) { lines[0] = cur.concat(first.slice(3)); } else lines.push(cur); }   // 首尾相接
  return lines.filter(l => l.length >= 6);
}

/**
 * 退化的二自由度光路: 天空方向只随第一个角 (c 轴方位) 变, 第二个角 (自转) 只决定成不成立.
 * 对每个方位找一个成立的自转角, 连续成立的方位连成一条线, 两头二分到成立边界. 天上相邻点隔得远时加密.
 */
function collapsedCurve(P, M, N = 2880, nW = 720) {
  const { om, fx } = M, c = newC3(P), h = TAU / N;
  const okSw = sc => { for (let j = 0; j < nW; j++) { const sw = (j + 0.371) * TAU / nW; if (valid3(chain3(sc, sw, om, fx, P, c), 1e-7)) return sw; } return null; };
  const dirAt = (sc, sw) => { chain3(sc, sw, om, fx, P, c); const n = Math.hypot(c.Dx, c.Dy, c.Dz) || 1; return [c.Dx / n, c.Dy / n, c.Dz / n]; };
  const edge = (a, b) => { for (let i = 0; i < 30; i++) { const m = 0.5 * (a + b); if (okSw(m) !== null) a = m; else b = m; } return a; };
  const lines = [];
  let cur = null, first = null, prev = null;
  const push = (line, sc) => { const sw = okSw(sc); if (sw === null) return; const d = dirAt(sc, sw); line.push(d[0], d[1], d[2]); };
  for (let i = 0; i <= N; i++) {
    const sc = i * h, sw = okSw(sc);
    if (sw !== null) {
      if (!cur) { cur = []; if (i > 0) push(cur, edge(sc, sc - h)); else first = cur; }
      const d = dirAt(sc, sw);
      if (prev && Math.acos(clamp1(prev[0] * d[0] + prev[1] * d[1] + prev[2] * d[2])) > 0.01)       // 隔得远: 中间补 8 个点
        for (let k = 1; k < 8; k++) push(cur, sc - h + h * k / 8);
      cur.push(d[0], d[1], d[2]); prev = d;
    } else if (cur) {
      push(cur, edge(sc - h, sc));
      lines.push(cur); cur = null; prev = null;
    }
  }
  if (cur) { if (first && first !== cur && lines[0] === first) lines[0] = cur.concat(first.slice(3)); else lines.push(cur); }
  return lines.filter(l => l.length >= 6);
}
const clamp1 = x => (x > 1 ? 1 : x < -1 ? -1 : x);

/** 二自由度: 取向平面 (两个角都是周期) 上 J = 0 的等值线 → 天空 */
function caustic2D(P, M, N = 540) {
  const { om, fx } = M, h = TAU / N, off = 0.1371 * h, c = newC3(P);
  const J = new Float64Array(N * N), V = new Uint8Array(N * N);
  let anyValid = false;
  for (let iw = 0; iw < N; iw++)
    for (let is = 0; is < N; is++) {
      const sc = off + is * h, sw = off + iw * h, k = iw * N + is;
      if (valid3(chain3(sc, sw, om, fx, P, c), 0.03)) { V[k] = 1; anyValid = true; J[k] = jana3(sc, sw, om, fx, P); } else J[k] = NaN;
    }
  if (!anyValid) return [];
  // 退化光路 (同 Light-Point-Trace 的 collapse.js): 成立的姿态处 |J| 的中位数 < 1e-9 → 整块被压成天上一条线 (下日弧、Tricker 弧…),
  // J = 0 只是舍入噪声. 改走一维: 沿第一个角取样, 只要第二个角有一处成立就取那里的天空方向.
  {
    const js = [];
    for (let k = 0; k < J.length && js.length < 4000; k += 7) if (V[k] && J[k] === J[k]) js.push(Math.abs(J[k]));
    js.sort((a, b) => a - b);
    if (js.length >= 20 && js[js.length >> 1] < 1e-9) return collapsedCurve(P, M);
  }
  const Jat = (sc, sw) => jana3(sc, sw, om, fx, P);
  // 交点: 每条网格边上至多一个, 沿边二分. 边编号: 横边 H(is, iw) = iw·N + is, 竖边 = N² + iw·N + is
  const pts = [], edgeIdx = new Map();
  const cross = (ia, ib, sc0, sw0, horiz) => {
    const a = J[ia], b = J[ib];
    if (!(V[ia] && V[ib]) || !(a === a) || !(b === b) || a * b > 0 || a === b) return -1;
    let lo = 0, hi = h, flo = a;
    for (let i = 0; i < 34; i++) {
      const m = 0.5 * (lo + hi), fv = horiz ? Jat(sc0 + m, sw0) : Jat(sc0, sw0 + m);
      if (!(fv === fv)) return -1;
      if (flo * fv <= 0) hi = m; else { lo = m; flo = fv; }
    }
    const m = 0.5 * (lo + hi);
    pts.push(horiz ? sc0 + m : sc0, horiz ? sw0 : sw0 + m);
    return pts.length / 2 - 1;
  };
  const getEdge = (id, ia, ib, sc0, sw0, horiz) => {
    let v = edgeIdx.get(id);
    if (v === undefined) { v = cross(ia, ib, sc0, sw0, horiz); edgeIdx.set(id, v); }
    return v;
  };
  const nbr = [];                                   // 每个交点的邻居 (≤ 2)
  const link = (a, b) => { (nbr[a] || (nbr[a] = [])).push(b); (nbr[b] || (nbr[b] = [])).push(a); };
  let nSeg = 0;
  for (let iw = 0; iw < N; iw++) {
    const iw1 = (iw + 1) % N;
    for (let is = 0; is < N; is++) {
      const is1 = (is + 1) % N;
      const a = iw * N + is, b = iw * N + is1, cc = iw1 * N + is1, d = iw1 * N + is;
      if (!(V[a] || V[b] || V[cc] || V[d])) continue;
      const sc0 = off + is * h, sw0 = off + iw * h;
      const eB = getEdge(a, a, b, sc0, sw0, true);
      const eT = getEdge(d, d, cc, sc0, sw0 + h, true);
      const eL = getEdge(N * N + a, a, d, sc0, sw0, false);
      const eR = getEdge(N * N + b, b, cc, sc0 + h, sw0, false);
      const n = (eB >= 0) + (eT >= 0) + (eL >= 0) + (eR >= 0);
      if (n === 2) { const e = [eB, eR, eT, eL].filter(x => x >= 0); link(e[0], e[1]); nSeg++; }
      else if (n === 4) {
        const jc = Jat(sc0 + h / 2, sw0 + h / 2);
        if (jc * J[a] > 0) { link(eB, eR); link(eT, eL); } else { link(eB, eL); link(eR, eT); }
        nSeg += 2;
      }
      if (nSeg > 60000) return [];                   // 整片 J ≈ 0 (退化光路): 只有舍入噪声, 不画
    }
  }
  // 连成链 (先从端点出发, 再走闭环)
  const used = new Uint8Array(pts.length / 2), chains = [];
  const walk = s => {
    const ch = [s]; used[s] = 1;
    let p = s;
    for (;;) {
      const nx = (nbr[p] || []).find(q => !used[q]);
      if (nx === undefined) break;
      used[nx] = 1; ch.push(nx); p = nx;
    }
    return ch;
  };
  for (let i = 0; i < used.length; i++) if (!used[i] && nbr[i] && nbr[i].length === 1) chains.push(walk(i));
  for (let i = 0; i < used.length; i++) if (!used[i] && nbr[i]) { const ch = walk(i); if (nbr[i].includes(ch[ch.length - 1]) && ch.length > 2) ch.push(i); chains.push(ch); }

  // 取向 → 天空; 严格成立才画, 成立 / 不成立之间二分出端点; 天上跨度大的地方加密
  const okAt = (sc, sw) => valid3(chain3(sc, sw, om, fx, P, c), 1e-7);
  const near = (x, ref) => x + TAU * Math.round((ref - x) / TAU);
  const project = (sc, sw) => {                      // 拉回 J = 0 (一步牛顿, 数值梯度)
    const e = 1e-5, j0 = Jat(sc, sw);
    const gx = (Jat(sc + e, sw) - Jat(sc - e, sw)) / (2 * e), gy = (Jat(sc, sw + e) - Jat(sc, sw - e)) / (2 * e), g2 = gx * gx + gy * gy;
    return (g2 > 1e-18 && j0 === j0) ? [sc - j0 * gx / g2, sw - j0 * gy / g2] : [sc, sw];
  };
  const dirOf = (sc, sw) => { chain3(sc, sw, om, fx, P, c); const n = Math.hypot(c.Dx, c.Dy, c.Dz) || 1; return [c.Dx / n, c.Dy / n, c.Dz / n]; };
  const lines = [];
  const emit = (line, p, q, dp, dq, depth) => {      // 在 p→q 之间按天上的间隔加点 (不含 p, 含 q)
    const gap = Math.acos(Math.max(-1, Math.min(1, dp[0] * dq[0] + dp[1] * dq[1] + dp[2] * dq[2])));
    if (gap > 0.012 && depth < 5) {
      const m = project(0.5 * (p[0] + q[0]), 0.5 * (p[1] + q[1]));
      if (okAt(m[0], m[1])) { const dm = dirOf(m[0], m[1]); emit(line, p, m, dp, dm, depth + 1); emit(line, m, q, dm, dq, depth + 1); return; }
    }
    line.push(dq[0], dq[1], dq[2]);
  };
  for (const ch of chains) {
    let line = null, prev = null, prevDir = null;
    for (let k = 0; k < ch.length; k++) {
      let sc = pts[2 * ch[k]], sw = pts[2 * ch[k] + 1];
      if (prev) { sc = near(sc, prev[0]); sw = near(sw, prev[1]); }
      const v = okAt(sc, sw), here = [sc, sw];
      if (prev && v !== prev.ok) {                   // 成立边界: 沿这一小段二分
        let a = prev.ok ? prev : here, b = prev.ok ? here : prev;
        for (let i = 0; i < 24; i++) { const m = [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1])]; if (okAt(m[0], m[1])) a = m; else b = m; }
        const de = dirOf(a[0], a[1]);
        if (prev.ok) { line.push(de[0], de[1], de[2]); lines.push(line); line = null; }
        else { line = [de[0], de[1], de[2]]; prevDir = de; prev = { 0: a[0], 1: a[1], ok: true }; }
      }
      if (v) {
        const d = dirOf(sc, sw);
        if (!line) { line = [d[0], d[1], d[2]]; }
        else emit(line, prev, here, prevDir, d, 0);
        prevDir = d;
      }
      here.ok = v; prev = here;
    }
    if (line) lines.push(line);
  }
  return lines.filter(l => l.length >= 6);
}

/**
 * 一条光路的辅助线.
 * spec = { path: '3-5' 或面号数组, mode, fixed, mirror }, sun = 太阳高度°, n = 折射率
 */
export function traceArc(spec, sun, n = 1.31) {
  const faces = Array.isArray(spec.path) ? spec.path : parsePath(spec.path);
  if (!faces) return [];
  setSun(sun); setIndex(n); LP.partial = !!spec.partial; LP.zenHalf = false;
  const P = new PathCtx(faces), M = modeOf(spec.mode, spec.fixed);
  let lines = M.dof === 1 ? trace1D(P, M) : caustic2D(P, M);
  if (spec.mirror) lines = lines.concat(lines.map(l => { const m = l.slice(); for (let i = 1; i < m.length; i += 3) m[i] = -m[i]; return m; }));
  return lines.map(l => Float32Array.from(l));
}

/** 一组光路 (一个辅助线条目可以由好几条光路组成, 如 Parry 弧) */
export function traceArcs(specs, sun, n = 1.31) {
  const out = [];
  for (const s of specs) { try { out.push(...traceArc(s, sun, n)); } catch (e) { /* 这条光路在引擎里走不通: 不画 */ } }
  return out;
}

// 60° 棱镜的全部进出面组合 (Parry / Lowitz 的弧由不同的面对产生; 取向群体左右对称, 12 个有序面对已含镜像)
const WEDGE60 = [[3, 5], [5, 3], [3, 7], [7, 3], [4, 6], [6, 4], [4, 8], [8, 4], [5, 7], [7, 5], [6, 8], [8, 6]];

/**
 * 预设晕弧. 面号: 1 / 2 基面, 3–8 柱面 (与 Light-Point-Trace 相同).
 * Parry 取向按 Light-Point-Trace 的约定: roll 90° = 面 3 朝上. mirror: 再画一份左右镜像 (方位取反) —
 * 柱晶 / Parry 晶体群体左右对称, 镜像光路 (面 4↔8, 5↔7) 画出的正是镜像的那半边.
 * 名字与光路取自 336 弧表 (ArcData.cs) 和 HaloCam 词表; 每组都用 Light-Point-Trace 的 classify.js 核对过
 * 「同一片晕」的全部光路 = 这里的光路 + 镜像 + 晶体自身对称 (取向里自动包含).
 */
const P90 = (path, extra) => ({ path, mode: 'parry', fixed: 90, mirror: true, ...extra });
const COL = (path, extra) => ({ path, mode: 'column', fixed: 90, mirror: true, ...extra });
export const ARC_PRESETS = {
  tangent:      [{ path: [3, 5], mode: 'column', fixed: 90 }],
  cza:          [{ path: [1, 3], mode: 'plate' }],
  cha:          [{ path: [3, 2], mode: 'plate' }],
  supralateral: [{ path: [3, 1], mode: 'column', fixed: 90 }],
  infralateral: [{ path: [1, 3], mode: 'column', fixed: 90 }],
  parry:        WEDGE60.map(path => ({ path, mode: 'parry', fixed: 90 })),
  lowitz:       WEDGE60.map(path => ({ path, mode: 'lowitz', fixed: 270 })),
  wegener:      [COL([3, 1, 5])],                                   // Wegener 反日弧
  helic:        [P90([3, 4, 5]), P90([3, 5, 7])],                   // 偕日弧 (表: Helic)
  subhelic:     [COL([1, 3, 4, 2]), COL([1, 3, 5, 2])],             // 下日弧 (表: 柱晶 Flip Helic)
  subanthelic:  [P90([3, 1, 4, 5]), P90([3, 1, 5, 7])],             // 对日弧 (表: Parry Flip Anthelic)
  tricker:      [COL([1, 2, 3, 4, 1], { partial: true })],          // Tricker 反日弧 (端面上部分反射)
  // 四条 Tape 弧 (HaloCam 词表: 光路 1-4、1-5、4-1、5-1). 336 表的 Tape A/B 把出射面与它的对面并成一组 (8+5 / 4+7),
  // 在面 3 朝上时不是一条弧 (A 的镜像是 B); 这里按真实的弧分: 出 / 入射面是上斜面 (4, 8) 还是下斜面 (5, 7).
  tape14:       [P90([1, 4])],                                      // 基面进, 上斜面出
  tape15:       [P90([1, 5])],                                      // 基面进, 下斜面出
  tape41:       [P90([4, 1])],                                      // 上斜面进, 基面出 (表: Tape C)
  tape51:       [P90([5, 1])],                                      // 下斜面进, 基面出 (表: Tape D)
};

export { angBetween };
