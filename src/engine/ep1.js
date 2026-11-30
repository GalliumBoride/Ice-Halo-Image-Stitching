// 一自由度的弧的末端点: 板晶 / Parry (只有一个角在转), 以及降成一条线的二自由度光路 (J ≡ 0, 有一个角根本不动天上的点).
//
// 解决什么问题: 二自由度的末端点引擎找的是「两条边界在取向平面里相交」、「焦散碰到边界」; 一自由度的弧在取向里只是一条线,
// 这些都不存在. 但弧照样会在确定的点上停下或折回 — 幻日内侧那个锐利的边就是一个折回点.
//
// 工具 (纯一维): 沿那个会动的角 s 走一圈.
//   停下 (●): 光路从成立变成不成立 — 某条边界 (入射掠射、TIR、出射临界、孔径…) 在这里过零. 二分到 1e-14, 标上过零的那条.
//   折回 (▲) / 尖点 (✱): 弧在天上的走向反过来 (D'(s) 与先前的走向点积变号), 二分 D'(s)·走向 = 0. 两支重合 (原路返回,
//     如板晶弧都在同一条等高线上) 是折回; 两支分开是尖点.
//   整条弧压成一点 (如 Parry 3 = 映日): 汇聚点 (◎).
// 降成一条线的二自由度光路: 沿会动的那个角扫, 每个位置在不动的那个角里找裕度最大的取向 (先粗扫再黄金分割);
// 「这个位置有没有光」= 最大裕度 ≥ 0, 末端点在最大裕度过零处 — 不动的那个角的成立区间缩成一点时也准.

import { LP, K, allFams, famValue, chain3, newC3, validAt, axesMeta, orientOf } from './lp.js';
import { apOk } from './aperture.js';

const D2R = Math.PI / 180, R2D = 180 / Math.PI, TAU = 2 * Math.PI;
const unit = d => { const n = Math.hypot(d[0], d[1], d[2]) || 1; return [d[0] / n, d[1] / n, d[2] / n]; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const azEl = D => ({ az: Math.atan2(D[1], D[0]) * R2D, el: Math.asin(Math.max(-1, Math.min(1, D[2]))) * R2D });

/** 成立的判据 (全部 sense·F ≥ 0 ⟺ valid3 + apOk). 蓝边 (允许部分反射) 下 TIR 线只是亮度台阶, 不算 */
function fencesOf(P, om) {
  return allFams(P, om).filter(f => f.kind !== 6 && !(f.kind === 2 && LP.partial));
}

/** 板晶 / Parry: 参数 s 就是那个转动的角 */
export function spec1(P, om, fx, modeIdx, fixedDeg) {
  const roll0 = ((fixedDeg % 360) * Math.PI) / 180;
  const xy = modeIdx === 1 ? (s => [0, s]) : (s => [s, roll0]);
  return { s0: 0, s1: TAU, periodic: true, dir: modeIdx === 1 ? [0, 1] : [1, 0], pick: s => { const p = xy(s); return validAt(P, om, fx, p[0], p[1], 0) ? p : null; } };
}

/**
 * 降成一条线的二自由度光路: 哪个角不动天上的点 (只认沿坐标轴的), 沿另一个角扫. 不动的角不沿坐标轴时返回 null.
 */
export function specCollapsed(P, om, fx) {
  const ax = axesMeta(om), X0 = ax.x0 * D2R, X1 = ax.x1 * D2R, Y0 = ax.y0 * D2R, Y1 = ax.y1 * D2R;
  const c = newC3(P), Dat = (x, y) => { chain3(x, y, om, fx, P, c); return unit([c.Dx, c.Dy, c.Dz]); };
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  let gx = 0, gy = 0;
  for (let k = 0; k < 64; k++) {
    const x = X0 + (X1 - X0) * ((k * 0.618034 + 0.05) % 1), y = Y0 + (Y1 - Y0) * ((k * 0.381966 + 0.1) % 1), h = 1e-4;
    gx = Math.max(gx, dist(Dat(x + h, y), Dat(x - h, y))); gy = Math.max(gy, dist(Dat(x, y + h), Dat(x, y - h)));
  }
  let sweepX;
  if (gy < 1e-7 * gx) sweepX = true; else if (gx < 1e-7 * gy) sweepX = false; else return null;
  const fam = fencesOf(P, om), sg = f => (f.kind === 1 || f.kind === 3 ? -1 : 1);
  const xy = (s, t) => (sweepX ? [s, t] : [t, s]);
  const T0 = sweepX ? Y0 : X0, T1 = sweepX ? Y1 : X1, perT = sweepX ? ax.perY : ax.perX;
  const margin = (s, t) => {
    const p = xy(s, t);
    let m = Infinity;
    for (const f of fam) { const v = sg(f) * famValue(f, P, om, fx, p[0], p[1]); if (!Number.isFinite(v)) return -Infinity; if (v < m) m = v; }
    return m;
  };
  const NT = 48, g = (Math.sqrt(5) - 1) / 2;
  const best = s => {
    let bt = T0, bm = -Infinity;
    for (let k = 0; k < NT; k++) { const t = T0 + (T1 - T0) * (k + 0.5) / NT, m = margin(s, t); if (m > bm) { bm = m; bt = t; } }
    let lo = bt - (T1 - T0) / NT, hi = bt + (T1 - T0) / NT;
    if (!perT) { lo = Math.max(lo, T0); hi = Math.min(hi, T1); }
    let x1 = hi - g * (hi - lo), x2 = lo + g * (hi - lo), f1 = margin(s, x1), f2 = margin(s, x2);
    for (let it = 0; it < 40; it++) {
      if (f1 > f2) { hi = x2; x2 = x1; f2 = f1; x1 = hi - g * (hi - lo); f1 = margin(s, x1); }
      else { lo = x1; x1 = x2; f1 = f2; x2 = lo + g * (hi - lo); f2 = margin(s, x2); }
    }
    const t = f1 > f2 ? x1 : x2, m = Math.max(f1, f2);
    return m >= bm ? [t, m] : [bt, bm];
  };
  return {
    s0: sweepX ? X0 : Y0, s1: sweepX ? X1 : Y1, periodic: sweepX ? ax.perX : ax.perY, collapsed: true, dir: sweepX ? [1, 0] : [0, 1],
    pick: s => { const [t, m] = best(s); if (!(m >= 0)) return null; const p = xy(s, t); return apOk(P, om, fx, p[0], p[1]) ? p : null; },
  };
}

/**
 * 一维末端点. spec = { s0, s1, periodic, dir, pick(s) → [u, v] (成立的取向) | null }.
 * 返回 [{ kind: 'end'|'aper'|'turn'|'cusp'|'focus', label, sc, sw (度), D, az, el }];
 * 数组上另挂 .runs = [Float32Array (xyz)]: 每段成立的弧按参数顺序, 一直画到精确的末端点
 * (出射临界附近 D ∝ √距离, 等距采样的最后一点可差零点几度, 所以两头按平方加密).
 */
export function endpoints1D(P, om, fx, spec, N = 7200) {
  const c = newC3(P), E9 = new Float64Array(9);
  const Dof = p => { chain3(p[0], p[1], om, fx, P, c); return unit([c.Dx, c.Dy, c.Dz]); };
  // 出射临界那一头: D 在那里有平方根折点 (s 准到 1e-14, D 只准到 1e-7). 改用光滑延拓 D̃ = P − qE·u_E, 在边界上与 D 相等
  const Dsmooth = p => {
    chain3(p[0], p[1], om, fx, P, c);
    if (P.zw || P.faces.length === 1) return unit([c.Dx, c.Dy, c.Dz]);
    const e = orientOf(om, fx, p[0], p[1], E9), cf = P.coef, j = 3 * (P.faces.length - 1);
    const ux = cf[j] * e[0] + cf[j + 1] * e[3] + cf[j + 2] * e[6], uy = cf[j] * e[1] + cf[j + 1] * e[4] + cf[j + 2] * e[7], uz = cf[j] * e[2] + cf[j + 1] * e[5] + cf[j + 2] * e[8];
    const sq = Math.sqrt(Math.max(c.qE * c.qE - K, 0));
    return unit([c.Dx + sq * ux, c.Dy + sq * uy, c.Dz + sq * uz]);
  };
  const fam = fencesOf(P, om);
  const S = i => spec.s0 + (spec.s1 - spec.s0) * i / N;
  const pts = [];
  for (let i = 0; i <= N; i++) pts.push(spec.pick(S(i)));
  const rec = (kind, label, p, D = Dof(p)) => ({ kind, label, sc: p[0] * R2D, sw: p[1] * R2D, D, ...azEl(D) });
  const out = [];
  const endAfter = new Map(), endBefore = new Map();   // 样本 i 之后 / 之前紧挨着一个末端点: { s, D }

  // ---- 停下: 成立 ↔ 不成立
  for (let i = 0; i < N; i++) {
    const a = pts[i], b = pts[i + 1];
    if (!!a === !!b) continue;
    let sIn = a ? S(i) : S(i + 1), sOut = a ? S(i + 1) : S(i), pIn = a || b;
    for (let it = 0; it < 64 && Math.abs(sOut - sIn) > 1e-14; it++) {
      const m = 0.5 * (sIn + sOut), pm = spec.pick(m);
      if (pm) { sIn = m; pIn = pm; } else sOut = m;
    }
    const vals = fam.map(f => ({ f, v: Math.abs(famValue(f, P, om, fx, pIn[0], pIn[1])) })).filter(x => Number.isFinite(x.v)).sort((x, y) => x.v - y.v);
    const hits = vals.length ? vals.filter(x => x.v <= Math.max(1e-9, 100 * vals[0].v)).map(x => x.f) : [];
    // 成立判据带容差 (出射临界允许 qE 超过 −√K 1e-6): 再沿扫描方向把那条边界自己的 F 解到 0
    let pE = pIn;
    if (hits.length && spec.dir) {
      const f0 = hits[0], dv = spec.dir, Fl = l => famValue(f0, P, om, fx, pIn[0] + l * dv[0], pIn[1] + l * dv[1]);
      const f00 = Fl(0);
      let a = 0, b = NaN;
      for (let st = 1e-10; st < 1e-2 && Number.isNaN(b); st *= 4)
        for (const l of [st, -st]) { const fl = Fl(l); if (Number.isFinite(fl) && (fl > 0) !== (f00 > 0)) { b = l; break; } }
      if (!Number.isNaN(b)) {
        let fa = f00;
        for (let it = 0; it < 90 && Math.abs(b - a) > 1e-16; it++) { const m = 0.5 * (a + b), fm = Fl(m); if (!Number.isFinite(fm)) break; if ((fm > 0) === (fa > 0)) { a = m; fa = fm; } else b = m; }
        pE = [pIn[0] + 0.5 * (a + b) * dv[0], pIn[1] + 0.5 * (a + b) * dv[1]];
      }
    }
    const DE = hits.some(f => f.kind === 3) ? Dsmooth(pE) : Dof(pE);
    out.push(rec(hits.some(f => f.kind === 7) ? 'aper' : 'end', hits.map(f => f.name).join('∩') || '?', pE, DE));
    (a ? endAfter : endBefore).set(a ? i : i + 1, { s: sIn, D: DE });
  }

  // ---- 成立段 (周期且整圈成立时首尾相接)
  const runs = [];
  {
    let r = null;
    for (let i = 0; i <= N; i++) {
      if (pts[i]) { if (!r) r = []; r.push(i); }
      else if (r) { runs.push(r); r = null; }
    }
    if (r) runs.push(r);
    if (spec.periodic && runs.length > 1 && runs[0][0] === 0 && runs[runs.length - 1][runs[runs.length - 1].length - 1] === N) {
      const L = runs.pop(); runs[0] = [...L.slice(0, -1), ...runs[0].map(i => i + N)];
    } else if (spec.periodic && runs.length === 1 && runs[0].length === N + 1) runs[0] = [...runs[0].slice(0, -1), ...runs[0].slice(0, -1).map(i => i + N), N + N];
  }
  const at = i => pts[i % N] || pts[i];
  const polys = [];

  for (const run of runs) {
    const Ds = run.map(i => Dof(at(i)));
    {                                                   // 画用的折线: 两头接到精确末端点
      // 样本号 → 末端点表的键 (首尾相接的段里, 第二圈的样本号要减 N)
      const key = idx => (spec.periodic && idx >= N ? idx - N : idx);
      // 末端点附近 D ∝ √(到末端的距离): 最后 K 个等距间隔换成按平方分布的 M 个点 (D 上大致等距)
      const poly = [], M = 64, i0 = key(run[0]), i1 = key(run[run.length - 1]);
      const E0 = endBefore.get(i0), E1 = endAfter.get(i1);
      const DsUse = run.length > N + 1 ? Ds.slice(0, N + 1) : Ds, idx = run.slice(0, DsUse.length);
      const K = Math.min(24, Math.floor((DsUse.length - 1) / 2));
      let lo = 0, hi = DsUse.length - 1;
      if (E0) {
        const sB = S(idx[K]);
        poly.push(E0.D);
        for (let k = 1; k < M; k++) { const p = spec.pick(E0.s + (sB - E0.s) * (k / M) ** 2); if (p) poly.push(Dof(p)); }
        lo = K;
      }
      if (E1) hi = DsUse.length - 1 - K;
      for (let k = lo; k <= hi; k++) poly.push(DsUse[k]);
      if (E1) {
        // 首尾相接的段 (跨过 s1 → s0 接缝) 末端点在第二圈: 它的 s 要加一个周期, 与 sA (第二圈的样本) 同一圈, 否则加密点会扫过整条弧
        const sA = S(idx[hi]), sE = E1.s + (spec.periodic && idx[idx.length - 1] >= N ? spec.s1 - spec.s0 : 0);
        for (let k = M - 1; k >= 1; k--) { const p = spec.pick(sE - (sE - sA) * (k / M) ** 2); if (p) poly.push(Dof(p)); }
        poly.push(E1.D);
      }
      polys.push(Float32Array.from(poly.flat()));
    }
    // 整条压成一点: 汇聚点
    let spread = 0;
    for (const D of Ds) spread = Math.max(spread, Math.hypot(...sub(D, Ds[0])));
    if (spread < 1e-9) { out.push({ ...rec('focus', '汇聚点', at(run[0])) }); continue; }
    // 只看一圈 (首尾相接时 run 里有重复的一圈, 用来跨过接缝)
    const len = Math.min(run.length, N + 2);
    for (let k = 1; k + 1 < len; k++) {
      const d0 = sub(Ds[k], Ds[k - 1]), d1 = sub(Ds[k + 1], Ds[k]);
      if (!(dot(d0, d1) < 0)) continue;
      // 二分 D'(s)·d0 = 0 (D' 用中心差分)
      const h = 1e-7, dirAt = s => { const a = spec.pick(s - h), b = spec.pick(s + h); return a && b ? dot(sub(Dof(b), Dof(a)), d0) : NaN; };
      let lo = S(run[k - 1] % N), hi = S(run[k + 1] % N);
      if (hi < lo) hi += spec.s1 - spec.s0;
      let flo = dirAt(lo);
      if (!Number.isFinite(flo)) continue;
      for (let it = 0; it < 60 && hi - lo > 1e-13; it++) {
        const m = 0.5 * (lo + hi), fm = dirAt(m);
        if (!Number.isFinite(fm)) break;
        if ((fm > 0) === (flo > 0)) { lo = m; flo = fm; } else hi = m;
      }
      const sT = 0.5 * (lo + hi), pT = spec.pick(sT);
      if (!pT) continue;
      const DT = Dof(pT);
      // 折回还是尖点: 一侧取点 A (离折点 r), 另一侧找离折点同样远的点 B; 原路返回时 A、B 重合, 尖点处两支分开 ~ r^1.5
      const ds = 6 * (spec.s1 - spec.s0) / N, pa = spec.pick(sT - ds);
      let kind = 'turn';
      if (pa) {
        const A = Dof(pa), ra = Math.hypot(...sub(A, DT)), far = s => { const p = spec.pick(s); return p ? Math.hypot(...sub(Dof(p), DT)) - ra : NaN; };
        let lo = sT, hi = sT + ds;
        for (let k = 0; k < 8 && far(hi) < 0; k++) hi += ds;
        if (ra > 1e-12 && far(hi) >= 0) {
          for (let it = 0; it < 60; it++) { const m = 0.5 * (lo + hi), f = far(m); if (!Number.isFinite(f)) break; if (f < 0) lo = m; else hi = m; }
          const pb = spec.pick(0.5 * (lo + hi));
          if (pb && Math.hypot(...sub(Dof(pb), A)) > 1e-3 * ra) kind = 'cusp';
        }
      }
      out.push(rec(kind, kind === 'turn' ? '弧折回' : '弧尖点', pT));
    }
  }

  // ---- 天上同一点的合并 (如幻日弧两头都落在同一处)
  const done = m => { m.runs = polys; return m; };
  const merged = [];
  const rank = { focus: 0, turn: 1, cusp: 2, aper: 3, end: 4 };
  for (const r of out) {
    const m = merged.find(q => Math.hypot(...sub(q.D, r.D)) < 1e-7);
    if (!m) { merged.push(r); continue; }
    if (!m.label.split(' | ').includes(r.label)) m.label += ' | ' + r.label;
    if (rank[r.kind] < rank[m.kind]) m.kind = r.kind;
  }
  return done(merged);
}
