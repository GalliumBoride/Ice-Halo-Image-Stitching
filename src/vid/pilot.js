// 视频自动对齐 — 整条流程 (网页与 Node 测试共用一份; 真正费时的计算由「后端」B 去做, 网页里是 Worker 池).
//   ① 镜头: 不知道视场 → 从画面自身的转动解出来 (calib.js)
//   ② 配准: 相邻帧 + 隔得远的帧 → 每个镜头 (剪辑点之间的一段) 里各帧的相对朝向
//   ③ 闭环: 转回原处 / 再次看到太阳的帧直接配上 → 既把环接上, 又反过来校准视场 (视场差 1%, 转一圈就差 3.6°)
//   ④ 定到天上: 太阳、22° 晕、天顶 (anchor.js)
//   用户亲手对好一帧时 (given = 那一帧的镜头) 只做 ② ③, 视场以用户的为准.
//
// 后端 B: {
//   n, w, h, skip,                       帧数、小图尺寸、固定掩膜 (台标 / 字幕; 没有 = null)
//   rgb(k) → Uint8Array,                 第 k 张小图
//   coarse(pairs) → Promise<结果[]>,      标称镜头下的粗配准, pairs = [{ a, b }] (相邻, 依次做)
//   costs(pairs, cams, fine) → Promise<number[]>,   每个镜头下这批帧对的平均代价
//   reg(cam, jobs, chained, stage) → Promise<结果[]>,  jobs = [{ a, b, inits, robust }]; chained: 依次做, 上一对的结果也当初值
//   sky(cam, S, Zp, items) → Promise<天空图>,  items = [{ k, C }]
//   ring(cam, items) → Promise<径向剖面>,      items = [{ k, x, y }]
//   live() → boolean,                    用户取消了没有
//   viz(事件) (可缺),                     给「分析过程的画面」看的中间结果 (网页里的 scanfx.js); 不影响计算
// }

import { LENS } from '../app/geom.js';
import { NOMINAL, calibPairs, calibrate, rescale } from './calib.js';
import { fovShortDeg, chainOf, longPairs, assemble, accepted, revisitPairs, sunPairs, loopScale } from './plan.js';
import { solvePoses, components } from './graph.js';
import { I3, mul, tr } from './rot.js';
import { whiteLevel, blobThreshold, brightBlobs, findSun, zenithPrior, finishSky, ringEdge, ringCentre, solveZenith, worldFrom, RING_EDGE } from './anchor.js';

const D2R = Math.PI / 180;
/** 每个镜头的参考朝向: 朝 +x, 画面上方 = +z */
export const C0 = [0, -1, 0, 0, 0, 1, 1, 0, 0];

/** 相邻 + 远距离配准 → 约束. seeds[i]: 第 i → i+1 帧转动的初值 (可缺). 取消返回 null */
export async function registerAll(B, cam, seeds) {
  const n = B.n, fovS = fovShortDeg(cam, B.w, B.h);
  const adj = await B.reg(cam, Array.from({ length: n - 1 }, (_, i) => ({ a: i, b: i + 1, inits: seeds && seeds[i] ? [seeds[i], I3()] : [I3()], robust: true })), true, 'adj');
  if (!B.live()) return null;
  const long = longPairs(n, chainOf(adj), fovS);
  const lr = await B.reg(cam, long.map(l => ({ a: l.a, b: l.b, inits: [l.R0], robust: l.shaky })), false, 'long');
  if (!B.live()) return null;
  long.forEach((l, i) => { l.res = lr[i]; });
  const A = assemble(n, adj, long, fovS);
  return { adj, long, fovS, links: A.links, cuts: A.cuts };
}

/** 每个连通的一段 (镜头) 以它的第一帧为参考, 解出各帧朝向 */
export function solveShots(n, links) {
  const comp = components(n, links), anchors = new Map(), seen = new Set();
  for (let i = 0; i < n; i++) if (!seen.has(comp[i])) { seen.add(comp[i]); anchors.set(i, C0); }
  return { comp, C: solvePoses(n, links, anchors).C };
}

/**
 * 转回原处的帧直接配上. 返回 [{ a, b, res }] (只留配得上的). known: 已经配上过的 (视场改了以后重配), 否则自己找候选.
 */
async function closeLoops(B, cam, shots, fovS, blobs, known) {
  let cand = known;
  if (!cand) {
    const seen = new Set(); cand = [];
    // 只在同一个镜头里闭环: 跨过剪辑点的两段即使都拍到太阳, 也可能绕着太阳错开一个角 (22° 晕是圆的), 不硬接
    for (const p of [...sunPairs(blobs, cam, B.w, B.h), ...revisitPairs(shots.C, shots.comp, fovS)]) {
      const key = p.a * 100000 + p.b;
      if (shots.comp[p.a] === shots.comp[p.b] && !seen.has(key)) { seen.add(key); cand.push(p); }
    }
  }
  if (!cand.length) return [];
  const res = await B.reg(cam, cand.map(p => ({ a: p.a, b: p.b, inits: [p.R0], robust: !known })), false, 'loop');
  return cand.map((p, i) => ({ a: p.a, b: p.b, res: res[i] })).filter(l => accepted(l.res));
}
const loopLinks = loops => loops.map(l => ({ a: l.a, b: l.b, R: l.res.R, sigma: 0.07 * D2R, kind: 'loop' }));

/**
 * 全自动. given: 用户定好的镜头 { lens, scale } (小图上的) — 有它就不自己定视场; hFixed: 已经定好的太阳高度;
 * locate = false: 只配准, 不找太阳和天顶 (用户亲手对了一帧时).
 * 返回 null (取消) 或 {
 *   cam, calib, loops, loopFix: { kappa, before, after } | null, ringFix | null,
 *   links, cuts, adj, long, fovS, comp, C (镜头坐标系里的朝向),
 *   shots: [{ comp, frames, sun: { S, frames }, ring, zen: { Z, h, rho, how, conf }, W, cover }]  (找到太阳的镜头),
 *   h (太阳高度; 没有任何镜头找到太阳 = null), conf
 * }
 */
export async function autoAlign(B, { given = null, hFixed = null, lenses, locate = true, keepSky = false } = {}) {
  const n = B.n, w = B.w, h = B.h, viz = e => { if (B.viz) B.viz(e); };
  let cam, calib = null, seeds = null;
  if (given) cam = { lens: given.lens, scale: given.scale };
  else {
    const co = await B.coarse(Array.from({ length: n - 1 }, (_, i) => ({ a: i, b: i + 1 })));
    if (!B.live()) return null;
    const pairs = calibPairs(co, w, h);
    if (pairs.length >= 4) {
      const c = await calibrate((cams, fine) => B.costs(pairs, cams, fine), lenses);
      if (!B.live()) return null;
      cam = { lens: c.lens, scale: c.scale }; calib = { lens: c.lens, scale: c.scale, sharp: c.sharp, pairs: pairs.length };
    } else { cam = { ...NOMINAL }; calib = { lens: cam.lens, scale: cam.scale, sharp: 0, pairs: pairs.length }; }
    seeds = co.map(r => (r && r.c1 >= 0.5 ? rescale(r.R, NOMINAL.scale, cam.scale) : null));
    viz({ t: 'lens', cam, calib });
  }
  let reg = await registerAll(B, cam, seeds);
  if (!reg) return null;
  let shots = solveShots(n, reg.links);
  viz({ t: 'shots', cam, C: shots.C, comp: shots.comp, cuts: reg.cuts });

  // 亮斑 (太阳的候选)
  const skip = B.skip || null;
  let white = 0; for (let k = 0; k < n; k++) white = Math.max(white, whiteLevel(B.rgb(k), w, h, skip));
  const thr = blobThreshold(white), blobs = []; for (let k = 0; k < n; k++) blobs.push(brightBlobs(B.rgb(k), w, h, thr, skip));
  viz({ t: 'blobs', blobs, thr });

  // 闭环, 顺带校视场
  let loops = await closeLoops(B, cam, shots, reg.fovS, blobs, null), loopFix = null, ringFix = null;
  if (!B.live()) return null;
  const rescaleAll = async (k, robustLoops) => {         // 视场改了: 全部重配 (初值 = 旧结果按比例缩放)
    cam = { lens: cam.lens, scale: cam.scale * k };
    viz({ t: 'lens', cam, calib, refit: true });
    const r2 = await registerAll(B, cam, reg.adj.map(r => (r && r.c1 >= 0.5 ? rescale(r.R, 1, k) : null)));
    if (!r2) return false;
    reg = r2; shots = solveShots(n, reg.links);
    loops = await closeLoops(B, cam, shots, reg.fovS, blobs, robustLoops ? null : loops.map(l => ({ a: l.a, b: l.b, R0: rescale(l.res.R, 1, k) })));
    return B.live();
  };
  if (loops.length && !given) {
    const ls = loopScale(shots.C, shots.comp, loops.map(l => ({ a: l.a, b: l.b, R: l.res.R })));
    if (ls && ls.before > 0.3 && ls.after < 0.6 * ls.before && Math.abs(ls.kappa - 1) > 0.004) {
      loopFix = { kappa: ls.kappa, before: ls.before, after: ls.after, n: ls.n };
      viz({ t: 'loopFix', ...loopFix });
      if (!(await rescaleAll(ls.kappa, false))) return null;
      const l2 = loopScale(shots.C, shots.comp, loops.map(l => ({ a: l.a, b: l.b, R: l.res.R })));
      if (l2) { loopFix.left = l2.before; loopFix.kappa2 = l2.kappa; }
    }
  }
  let links = reg.links.concat(loopLinks(loops));
  shots = solveShots(n, links);
  viz({ t: 'shots', cam, C: shots.C, comp: shots.comp, cuts: reg.cuts });
  const base = () => ({ cam, calib, loops: loops.length, loopFix, ringFix, links, cuts: reg.cuts, adj: reg.adj, long: reg.long, fovS: reg.fovS, comp: shots.comp, C: shots.C, white });
  if (!locate) return { ...base(), shots: [], h: null, conf: 0 };

  // 太阳
  let suns = findSun(blobs, shots.C, shots.comp, cam, w, h);
  viz({ t: 'suns', suns, cam, C: shots.C, comp: shots.comp });
  const ringOf = async sun => {
    const items = sun.members.filter(m => !m.edge), step = Math.max(1, Math.ceil(items.length / 24)), pick = items.filter((_, i) => i % step === 0);
    return pick.length >= 2 ? ringEdge(await B.ring(cam, pick.map(m => ({ k: m.k, x: m.x, y: m.y })))) : null;
  };
  const brightest = () => [...suns.values()].sort((a, b) => b.score - a.score)[0];
  // 没有环可闭时, 22° 晕的大小明显不对 → 用它校视场 (只当镜头自己定的不准时的补救: 晕的内缘本身有 ±0.25° 的出入)
  if (!given && !loops.length && brightest()) {
    const re = await ringOf(brightest());
    if (!B.live()) return null;
    if (re && re.n >= 8 && re.spread <= 0.25) {
      const g = LENS[cam.lens].g, f = g(RING_EDGE * D2R) / g(re.edge * D2R);
      if (Math.abs(f - 1) > 0.015 && Math.abs(f - 1) < 0.12) {
        ringFix = { factor: f, edge: re.edge };
        viz({ t: 'ringFix', ...ringFix });
        if (!(await rescaleAll(f, true))) return null;
        links = reg.links.concat(loopLinks(loops)); shots = solveShots(n, links);
        suns = findSun(blobs, shots.C, shots.comp, cam, w, h);
        viz({ t: 'shots', cam, C: shots.C, comp: shots.comp, cuts: reg.cuts });
        viz({ t: 'suns', suns, cam, C: shots.C, comp: shots.comp });
      }
    }
  }

  // 天顶
  const out = [];
  for (const [c, sun] of suns) {
    const idx = []; for (let k = 0; k < n; k++) if (shots.C[k] && shots.comp[k] === c) idx.push(k);
    if (idx.length < 4 || sun.frames < 2) continue;
    const prior = zenithPrior(idx.map(k => shots.C[k]));
    const items = idx.map(k => ({ k, C: shots.C[k] }));
    let M = finishSky(await B.sky(cam, sun.S, prior.Z, items));
    if (!B.live()) return null;
    viz({ t: 'skyMap', comp: c, M, S: sun.S });
    // 太阳的位置用 22° 晕的圆心校一下 (亮斑的重心会被薄云带偏); 挪动明显就以新位置重做天空图
    const rc = ringCentre(M);
    viz({ t: 'ringCentre', comp: c, rc });
    if (rc && rc.shift > 0.08) {
      sun.S = rc.S; M = finishSky(await B.sky(cam, sun.S, prior.Z, items)); if (!B.live()) return null;
      if (B.viz) { viz({ t: 'skyMap', comp: c, M, S: sun.S, moved: rc.shift }); viz({ t: 'ringCentre', comp: c, rc: ringCentre(M), again: true }); }
    }
    const ring = await ringOf(sun);
    if (!B.live()) return null;
    viz({ t: 'ring', comp: c, ring });
    out.push({ comp: c, frames: idx.length, sun: { S: sun.S, frames: sun.frames, score: sun.score, shift: rc ? rc.shift : null, ringRadius: rc ? rc.radius : null }, ring, prior, M, zen: solveZenith(M, prior, { hFixed }), cover: M.cover });
    viz({ t: 'zenith', comp: c, zen: out[out.length - 1].zen });
  }
  // 多个镜头: 太阳高度以最有把握的那个为准, 其余的只定朝向
  let hSun = hFixed, conf = 0;
  if (out.length) {
    const best = out.slice().sort((a, b) => b.zen.conf - a.zen.conf || b.frames - a.frames)[0];
    if (hSun == null) hSun = best.zen.h;
    conf = best.zen.conf;
    for (const s of out) if (s !== best && Math.abs(s.zen.h - hSun) > 0.05) s.zen = solveZenith(s.M, s.prior, { hFixed: hSun });
  }
  for (const s of out) { s.W = worldFrom(s.sun.S, s.zen.Z); if (!keepSky) delete s.M; }
  return { ...base(), shots: out, h: out.length ? hSun : null, conf };
}

/** 第 k 帧在世界里的朝向 (行 = 右 / 上 / 前); 它所在的镜头没定到天上则返回 null */
export function worldPose(res, k) {
  const C = res.C[k], s = C && res.shots.find(x => x.comp === res.comp[k]);
  return s ? mul(C, tr(s.W)) : null;
}
