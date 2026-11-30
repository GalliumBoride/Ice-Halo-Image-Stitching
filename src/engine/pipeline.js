// 计算流水线 — 与原窗体 Recompute → EnsureEndpoints → GetFamLines 的顺序一致.
// Web Worker 与 Node 对账脚本共用这一份.

import { LP, setSun, setIndex, PathCtx, faceOk, trace2D, traceParry, mc2D, orientCompute, axesMeta, allFams } from './lp.js';
import { zenHalfOn, zenEdgeSky, zenHalfEndpoints } from './zenhalf.js';
import { AP } from './aperture.js';
import { computeEndpoints } from './ep.js';
import { getFamLines, apertureEndpoints } from './formlogic.js';
import { tidyEndpoints } from './parallel.js';
import { isCollapsed } from './collapse.js';
import { endpoints1D, specCollapsed } from './ep1.js';

/**
 * 全局配置 (同窗体 Recompute 开头): 太阳高度°, 部分反射, 锥晶顶角°, 真实晶体孔径层.
 * cfg = { sun, partial, apexUp, apexLo, aperture: { on, dist[6], h }, zenHalf }
 */
export function setConfig(cfg) {
  setSun(cfg.sun);
  setIndex(Number.isFinite(cfg.n) && cfg.n > 1 ? cfg.n : 1.31);
  LP.partial = !!cfg.partial;
  LP.zenHalf = !!cfg.zenHalf;
  if (Number.isFinite(cfg.apexUp)) LP.upperApexDeg = cfg.apexUp;
  if (Number.isFinite(cfg.apexLo)) LP.lowerApexDeg = cfg.apexLo;
  const ap = cfg.aperture || {};
  AP.on = !!ap.on;
  AP.H = Number.isFinite(ap.h) ? ap.h : 1;
  AP.dist = (ap.dist && ap.dist.length === 6) ? ap.dist.slice() : [1, 1, 1, 1, 1, 1];
  AP.pyr = !!ap.pyr;                                // 锥晶: 柱身上下各接一段截头六棱锥 (通用凸多面体孔径)
  AP.hU = Number.isFinite(ap.hU) && ap.hU >= 0 ? ap.hU : 0.5;
  AP.hL = Number.isFinite(ap.hL) && ap.hL >= 0 ? ap.hL : 0.5;
}

export const isTwoDof = modeIdx => modeIdx === 0 || modeIdx === 3;

/** 天球部分: 边界点 (Trace2D / Parry) + MC 填充. modeIdx: 0 柱晶 1 板晶 2 Parry 3 Lowitz */
export function computeSky(P, modeIdx, om, fx, rollDeg) {
  if (modeIdx === 2) return { sky: traceParry(P, (rollDeg % 360) * Math.PI / 180), mc: new Float64Array(0) };
  const sky = trace2D(P, om, fx);
  if (zenHalfOn(om)) sky.set('ζ边界', zenEdgeSky(P, om, fx));      // ζ 半圈: 截断边也是区域的边
  return { sky, mc: mc2D(P, om, fx, 400000) };
}

/** 取向平面部分 (仅 2DOF): 601×601 网格 + 族根点 + MC. 与天球部分互相独立, 可在另一个 Worker 并行. */
export function computeOri(P, om, fx) {
  const ax = axesMeta(om);
  return orientCompute(P, om, fx,
    ax.x0 * Math.PI / 180, ax.x1 * Math.PI / 180, ax.y0 * Math.PI / 180, ax.y1 * Math.PI / 180,
    601, 601, 120000);
}

/** 主结果 (天球 + 取向平面, 顺序执行; 对账脚本用). */
export function computeMain(faces, modeIdx, om, fx, rollDeg) {
  if (faces.some(f => !faceOk(f))) return null;
  const P = new PathCtx(faces);
  const t0 = performance.now();
  const { sky, mc } = computeSky(P, modeIdx, om, fx, rollDeg);
  const traceMs = performance.now() - t0;
  const ori = isTwoDof(modeIdx) ? computeOri(P, om, fx) : null;
  return { name: P.name, faces, P, sky, mc, ori, traceMs, oriMs: performance.now() - t0 - traceMs };
}

/** 末端点 (2DOF): 闭式引擎 + 真实晶体孔径末端点, 再整理 (假焦散端 / 孤立交点 / 汇聚点, 见 parallel.js). */
export function computeEps(pr, om, fx) {
  let eps;
  // 降成一条线 (J ≡ 0): 取向平面里的边界交点只是线上的点, 不一定是线的两头 — 改用一维末端点 (ep1.js)
  if (pr.collapsed ?? isCollapsed(pr.P, om, fx)) {
    const sp = specCollapsed(pr.P, om, fx);
    if (sp) return endpoints1D(pr.P, om, fx, sp);
  }
  // 外反射 (单个面): 唯一的边界「面被照到」在天上缩成太阳本身 (g0 = 0 时 D = S), 没有末端点可算
  if (pr.faces.length === 1) return tidyEndpoints([], pr, om, fx);   // 只剩汇聚点 (焦散整段压成一点, 如映日)
  try { eps = computeEndpoints(pr.faces, om, fx); } catch (e) { eps = []; }
  try { eps.push(...apertureEndpoints(pr.P, pr.ori, om, fx)); } catch (e) { /* 同 C#: 忽略 */ }
  if (zenHalfOn(om)) eps = zenHalfEndpoints(eps, pr.P, om, fx, allFams(pr.P, om));
  return tidyEndpoints(eps, pr, om, fx);
}

/** 全部族的连线 (族序 = 绘制顺序; 相接点注册表每光路一份). 返回 Map(族名 → {par, sky}). skip: 不追踪的族名 */
export function computeLines(pr, om, fx, skip = null) {
  const out = new Map();
  if (!pr.ori) return out;
  const reg = [];
  const ax = axesMeta(om);
  for (const fm of pr.ori.fams)
    if (!skip || !skip.has(fm.name)) out.set(fm.name, getFamLines(pr.P, pr.ori, pr.eps, fm, ax.perX, ax.perY, om, fx, reg));
  // ζ 只转半圈: 断头延拓会把线伸出截断边一点点 (≤ 0.3°), 伸出去的部分不属于这群晶体, 标成不成立
  if (zenHalfOn(om))
    for (const fl of out.values())
      for (const [pars, skys] of [[fl.par, fl.sky], [fl.conn ? fl.conn.par : [], fl.conn ? fl.conn.sky : []]])
        pars.forEach((par, li) => {
          for (let i = 0; i < par.length / 2; i++) {
            const v = par[2 * i + 1];
            if (v < 0 || v > Math.PI) skys[li][4 * i + 3] = 0;
          }
        });
  return out;
}
