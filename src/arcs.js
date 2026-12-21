// 晕弧辅助线: 完全交给 Light-Point-Trace 的引擎 (src/engine/ 整个目录从 Light-Point-Trace 原样拷来, 不要改).
// 这里只是照它自己 worker.js 的做法调一遍, 再把它画在天上的线取出来:
//   一自由度 (板晶 / Parry): endpoints1D 的 runs — 按参数顺序、一直画到精确末端点的折线.
//   二自由度 (柱晶 / Lowitz): computeOri → computeEps → computeLines (同 oriStages), 取焦散族 J = 0 的连线,
//     连同它的补线 (fl.conn); 只画成立的那几段. 整块取向被压成一条线的退化光路 (下日弧、Tricker 弧…) 取 eps.runs.
//   水平柱晶弥散弧: 用 Chain3 沿基面和柱面全反射临界线取样 (见 diffuse.js)。
// 输出: 折线数组, 每条是 Float32Array [x, y, z, …] (单位方向; 世界系与引擎相同: x 朝太阳方位, z 天顶).

import { setConfig, computeOri, computeEps, computeLines, isTwoDof } from './engine/pipeline.js';
import { modeParams } from './engine/formlogic.js';
import { PathCtx } from './engine/lp.js';
import { parsePath, diffuseFamily } from './paths.js';
import { diffuseEdges } from './diffuse.js';
export { parsePath } from './paths.js';
import { isCollapsed } from './engine/collapse.js';
import { endpoints1D, spec1 } from './engine/ep1.js';

const MODE_IDX = { column: 0, plate: 1, parry: 2, lowitz: 3 };

/** Light-Point-Trace 的线 (每点 x, y, z, 成立与否) → 只取成立的连续段 */
function validRuns(flats) {
  const out = [];
  for (const f of flats) {
    let cur = null;
    for (let i = 0; i < f.length; i += 4) {
      if (f[i + 3] > 0.5) { (cur || (cur = [])).push(f[i], f[i + 1], f[i + 2]); }
      else if (cur) { if (cur.length >= 6) out.push(cur); cur = null; }
    }
    if (cur && cur.length >= 6) out.push(cur);
  }
  return out;
}

/**
 * 一条光路的辅助线.
 * spec = { path: '3-5' 或面号数组, mode: 'column' | 'plate' | 'parry' | 'lowitz', fixed (柱晶 ζ / Parry 与 Lowitz 的 roll, 度),
 *          mirror (再画一份左右镜像), partial (允许部分反射) },  sun = 太阳高度°, n = 折射率
 */
export function traceArc(spec, sun, n = 1.31) {
  const faces = Array.isArray(spec.path) ? spec.path : parsePath(spec.path);
  if (!faces) return [];
  const mi = MODE_IDX[spec.mode] ?? 0, fixedDeg = Number.isFinite(spec.fixed) ? spec.fixed : (mi === 3 ? 270 : 90);
  const family = mi === 0 && fixedDeg === 90 && diffuseFamily(faces);
  setConfig({ sun, n, partial: !family && !!spec.partial, zenHalf: false, aperture: { on: false } });
  const P = new PathCtx(faces), { om, fx } = modeParams(mi, fixedDeg);
  let lines = [];
  if (family) {
    lines = diffuseEdges(P, om, sun, n, family);
  } else if (!isTwoDof(mi)) {
    const E = endpoints1D(P, om, fx, spec1(P, om, fx, mi, fixedDeg));
    lines = (E.runs || []).map(r => Array.from(r));
  } else if (isCollapsed(P, om, fx)) {
    // 整块取向压成一条线: computeEps 走 specCollapsed → endpoints1D, 用不到取向平面 (省掉 computeOri; 与带上它逐位相同)
    const eps = computeEps({ P, faces: P.faces, name: P.name, ori: null, eps: null, collapsed: true }, om, fx);
    lines = (eps.runs || []).map(r => Array.from(r));
  } else {
    // 同 Light-Point-Trace worker.js 的 oriStages. 只画焦散, 别的族不追 (焦散的线与全追时逐位相同, 快 3–10 倍)
    const O = computeOri(P, om, fx), jf = O.fams.find(f => f.kind === 6);
    if (jf) {
      const pr = { P, faces: P.faces, name: P.name, ori: O, eps: null, collapsed: false };
      pr.eps = computeEps(pr, om, fx);
      const fl = computeLines(pr, om, fx, new Set(O.fams.filter(f => f !== jf).map(f => f.name))).get(jf.name);
      if (fl) lines = validRuns([...fl.sky, ...fl.conn.sky]);
    }
  }
  if (spec.mirror) lines = lines.concat(lines.map(l => { const m = l.slice(); for (let i = 1; i < m.length; i += 3) m[i] = -m[i]; return m; }));
  return lines.map(l => Float32Array.from(l));
}

/** 一组光路 (一个辅助线条目可以由好几条光路组成, 如 Parry 弧) */
export function traceArcs(specs, sun, n = 1.31) {
  const out = [];
  for (const s of specs) { try { out.push(...traceArc(s, sun, n)); } catch (e) { /* 这条光路在引擎里走不通: 不画 */ } }
  return out;
}

// 预设表在 presets.js (不带引擎, 主线程也要用它来分活)
export { ARC_PRESETS } from './presets.js';
