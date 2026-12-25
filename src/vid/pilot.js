// 视频自动对齐 — 整条流程 (网页与 Node 测试共用一份; 真正费时的计算由「后端」B 去做, 网页里是 Worker 池).
//   ① 镜头: 不知道视场 → 从画面自身的转动解出来 (calib.js)
//   ② 配准: 相邻帧 + 隔得远的帧 → 每个镜头 (剪辑点之间的一段) 里各帧的相对朝向
//   ③ 闭环: 转回原处 / 再次看到太阳的帧直接配上 → 既把环接上, 又反过来校准视场 (视场差 1%, 转一圈就差 3.6°)
//   ④ 定到天上: 太阳、22° 晕、天顶 (anchor.js)
//   有清楚的 22° 晕时它是最准的尺子: 配准之前先用它定镜头的尺度 (各帧自己量内缘, 圆心自己配), 解朝向时再要求
//   每帧的内缘点都落在离太阳 21.7° 的圆上 — 太阳附近各帧的晕才叠得上 (只靠帧间配准, 一路接过去会错开零点几度到一两度).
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
//   ringPts(cam, items, wide) (可缺) → Promise<[{ k, pts }]>,  items = [{ k, C, S, Zp }]: 每帧自己的 22° 晕内缘点 (anchor.js frameRingPts)
//   live() → boolean,                    用户取消了没有
//   viz(事件) (可缺),                     给「分析过程的画面」看的中间结果 (网页里的 scanfx.js); 不影响计算
// }

import { LENS } from '../app/geom.js';
import { NOMINAL, calibPairs, calibrate, rescale } from './calib.js';
import { fovShortDeg, chainOf, retryPairs, longPairs, assemble, accepted, revisitPairs, sunPairs, consistentLoops, loopScale } from './plan.js';
import { solvePoses, components } from './graph.js';
import { parhelicUnary } from './parhelic.js';
import { matchSunGroup, refineWithArcs } from './arcfit.js';
import { recoverOffsets } from './offset.js';
import { balancePoses } from './balance.js';
import { registerStills } from './stills.js';
import { I3, mul, tr, angleDeg } from './rot.js';
import { whiteLevel, blobThreshold, brightBlobs, findSun, sunCandidates, haloScore, zenithPrior, finishSky, ringEdge, ringCentre, solveZenith, worldFrom, RING_EDGE, rayFn, ringLens, ringUnary } from './anchor.js';

const D2R = Math.PI / 180;
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** 22° 晕的内缘至少这么多个方向 (每个 15°) 落在同一个圆上, 才算「有一圈晕绕着这个候选」.
 *  五段真实视频: 真太阳 11–24 (24 个方向里); 幻日、反光、天上随便的点 0–8 */
const HALO_OK = 9;

/**
 * 太阳的候选不止一个时 (幻日、路灯、窗户和雪地的反光也会过曝成圆斑), 在已经拼好的天空上以每个候选为心摊开 (方位 × 到它的角距),
 * 看 22° 晕 (和 46° 晕) 的内缘是不是绕着它一整圈 — 最像的那个才是太阳. 都不像 (没有清楚的晕) 就仍取亮斑最多、最大的那个.
 * 返回 { suns: Map(镜头 → 太阳), pick: Map(镜头 → { pick, scores, byHalo }) }; 中途取消返回 null.
 */
async function pickSuns(B, cam, w, h, blobs, shots, suns, viz) {
  const cands = sunCandidates(blobs, shots.C, shots.comp, cam, w, h, 4), out = new Map(suns), pick = new Map();
  // 只摊离候选不太远的帧 (画面中心离它不超过半个对角线视场 + 52°): 46° 晕以外的用不着
  const o = [0, 0, 0]; rayFn(cam, w, h)(0.5, 0.5, o);
  const reach = Math.cos(Math.min(Math.PI, Math.acos(Math.max(-1, Math.min(1, o[2]))) + 52 * D2R));
  for (const [c, L] of cands) {
    if (L.length < 2) continue;
    const idx = []; for (let k = 0; k < shots.C.length; k++) if (shots.C[k] && shots.comp[k] === c) idx.push(k);
    if (idx.length < 4) continue;
    const Zp = zenithPrior(idx.map(k => shots.C[k])).Z, qs = [];
    for (let i = 0; i < L.length; i++) {
      const S = L[i].S, items = idx.filter(k => { const C = shots.C[k]; return C[6] * S[0] + C[7] * S[1] + C[8] * S[2] >= reach; }).map(k => ({ k, C: shots.C[k] }));
      const M = finishSky(await B.sky(cam, S, Zp, items, 1, 'suncand'));
      if (!B.live()) return null;
      const q = haloScore(M); qs.push(q);
      viz({ t: 'sunCand', comp: c, i, n: L.length, M, q, cand: { frames: L[i].frames, score: L[i].score } });
    }
    // 几个候选找到的是同一圈晕 (圆心相距 1.5° 以内: 一个是太阳, 别的是它旁边的鬼影、偏了的亮斑) → 算一圈, 分数取其中最高的
    const ang = (u, v) => Math.acos(Math.max(-1, Math.min(1, dot3(u, v)))) / D2R, groups = [];
    for (let i = 0; i < qs.length; i++) {
      const c0 = qs[i].r22.c, g = c0 && qs[i].r22.n >= 4 ? groups.find(gr => gr.c && ang(gr.c, c0) <= 1.5) : null;
      if (g) { g.ids.push(i); if (qs[i].score > g.score) { g.score = qs[i].score; g.n22 = qs[i].r22.n; g.c = c0; } }
      else groups.push({ ids: [i], score: qs[i].score, n22: qs[i].r22.n, c: c0 });
    }
    groups.sort((x, y) => y.score - x.score);
    const [g1, g2] = groups, second = g2 || { score: 0, n22: 0 };
    // 赢的那一圈: 22° 晕至少 HALO_OK 个方向, 比第二名多 3 个以上, 总分 (加上 46° 晕) 也明显高
    const byHalo = !!g1 && !!g1.c && g1.n22 >= HALO_OK && g1.n22 >= second.n22 + 3 && g1.score >= 1.3 * second.score;
    // 太阳 = 这一圈晕的圆心附近的那个亮斑 (同一圈里有几个候选时, 取离圆心最近的)
    let k = 0;
    if (byHalo) { k = g1.ids[0]; for (const i of g1.ids) if (ang(L[i].S, g1.c) < ang(L[k].S, g1.c)) k = i; }
    const group = !byHalo && L.length >= 3 ? matchSunGroup(L, Zp, qs) : null;
    if (group) k = group.sun;
    const alive = qs.map((_, i) => !byHalo || !g1.ids.includes(i) || i === k);
    out.set(c, L[k]);
    pick.set(c, { pick: k, byHalo, scores: qs.map((q, i) => ({ n22: q.r22.n, of22: q.r22.of, n46: q.r46.n, of46: q.r46.of, score: q.score, frames: L[i].frames, blob: L[i].score, off: Math.acos(Math.max(-1, Math.min(1, L[i].S[0] * L[0].S[0] + L[i].S[1] * L[0].S[1] + L[i].S[2] * L[0].S[2]))) / D2R, th22: q.r22.th, ringOff: q.r22.off, same: !alive[i] })) });
    if (group) pick.get(c).landmarks = group;
    viz({ t: 'sunPick', comp: c, pick: k, byHalo, apex: group?.apex, same: alive.map(x => !x) });
  }
  return { suns: out, pick };
}
/** 每个镜头的参考朝向: 朝 +x, 画面上方 = +z */
export const C0 = [0, -1, 0, 0, 0, 1, 1, 0, 0];

/** 相邻 + 远距离配准 → 约束. seeds[i]: 第 i → i+1 帧转动的初值 (可缺). 取消返回 null */
export async function registerAll(B, cam, seeds) {
  if (B.stills) return registerStills(B, cam);
  const n = B.n, fovS = fovShortDeg(cam, B.w, B.h);
  const adj = await B.reg(cam, Array.from({ length: n - 1 }, (_, i) => ({ a: i, b: i + 1, inits: seeds && seeds[i] ? [seeds[i], I3()] : [I3()], robust: true })), true, 'adj');
  if (!B.live()) return null;
  const retry = retryPairs(adj, fovS);
  if (retry.length) {
    const again = await B.reg(cam, retry, false, 'long');
    if (!B.live()) return null;
    retry.forEach(({ a, inits, speed }, i) => {
      const r = again[i], old = adj[a];
      if (accepted(r, 0.6) && (!old || r.c1 >= old.c1 - 0.08) && angleDeg(mul(r.R, tr(inits[0]))) < 0.4 * speed) adj[a] = r;
    });
  }
  const long = longPairs(n, chainOf(adj), fovS);
  const lr = await B.reg(cam, long.map(l => ({ a: l.a, b: l.b, inits: [l.R0], robust: l.shaky })), false, 'long');
  if (!B.live()) return null;
  long.forEach((l, i) => { l.res = lr[i]; });
  const A = assemble(n, adj, long, fovS);
  const offsets = A.cuts.length ? await recoverOffsets(B, cam, adj, A) : [];
  if (!B.live()) return null;
  return { adj, long, fovS, links: A.links, cuts: A.cuts, offsets };
}

/**
 * 每个连通的一段 (镜头) 以它的第一帧为参考, 解出各帧朝向.
 * 带晕的约束重解时 (ring = { unary, C: 上一次的解, suns: Map(镜头 → 太阳方向) }): 每个镜头改为固定「离太阳最远、自己没有内缘点」的那一帧
 * (保持它上一次的朝向), 这样看得到晕的帧都能动, 去套那个圆.
 */
export function solveShots(n, links, ring = null) {
  const comp = components(n, links), anchors = new Map(), seen = new Set();
  if (!ring) { for (let i = 0; i < n; i++) if (!seen.has(comp[i])) { seen.add(comp[i]); anchors.set(i, C0); } return { comp, C: solvePoses(n, links, anchors).C }; }
  const has = new Set(ring.unary.map(u => u.k)), best = new Map();
  for (let i = 0; i < n; i++) {
    const C = ring.C[i]; if (!C) continue;
    const S = ring.suns.get(comp[i]), d = S ? C[6] * S[0] + C[7] * S[1] + C[8] * S[2] : 0, score = (has.has(i) ? 10 : 0) + (S ? d : 0), b = best.get(comp[i]);
    if (!b || score < b.score - 1e-12) best.set(comp[i], { i, score });
  }
  for (const b of best.values()) anchors.set(b.i, ring.C[b.i]);
  return { comp, C: solvePoses(n, links, anchors, { unary: ring.unary }).C };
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
  const ok = cand.map((p, i) => ({ a: p.a, b: p.b, res: res[i] }))
    .filter(l => shots.comp[l.a] === shots.comp[l.b] && accepted(l.res));
  return consistentLoops(shots.C, shots.comp, ok);
}
const loopLinks = loops => loops.map(l => ({ a: l.a, b: l.b, R: l.res.R, sigma: 0.07 * D2R, kind: 'loop' }));

/**
 * 全自动. given: 用户定好的镜头 { lens, scale } (小图上的) — 有它就不自己定视场; hFixed: 已经定好的太阳高度;
 * locate = false: 只配准, 不找太阳和天顶 (用户亲手对了一帧时). ring = false: 不用 22° 晕定镜头、约束朝向 (对照用).
 * halo = false: 太阳只按亮斑定, 不看候选身边有没有一整圈晕 (对照用).
 * 返回 null (取消) 或 {
 *   cam, calib, loops, loopFix: { kappa, before, after } | null, ringFix | null,
 *   sunPick: Map(镜头 → { pick (第几个候选), byHalo, scores: [{ n22, of22, n46, of46, score }] }) | null (候选不止一个的镜头才有),
 *   ringSeen: { lens, scale, rms, frames, pts, agree, off } | null (22° 晕这把尺子量到的镜头; agree = 与画面转动定的相差不到 1%, 没有改),
 *   ringCal: { lens, scale, rms, frames, pts, from } | null (两者差得多, 镜头改由 22° 晕定), ringPose: { frames, pts, radius, moved, movedMax } | null (朝向带了晕的约束),
 *   links, cuts, adj, long, fovS, comp, C (镜头坐标系里的朝向), checks (像素位移复核),
 *   shots: [{ comp, frames, sun: { S, frames }, ring, zen: { Z, h, rho, how, conf }, W, cover }]  (找到太阳的镜头),
 *   phc: { frames, pts } | null (幻日环的逐帧高度约束), h (太阳高度; 没有任何镜头找到太阳 = null), conf
 * }
 */
export async function autoAlign(B, { given = null, hFixed = null, lenses, locate = true, keepSky = false, ring = true, halo = true, arcTable = null } = {}) {
  const n = B.n, w = B.w, h = B.h, viz = e => { if (B.viz) B.viz(e); };
  // 亮斑 (太阳的候选)
  const skip = B.skip || null;
  let white = 0; for (let k = 0; k < n; k++) white = Math.max(white, whiteLevel(B.rgb(k), w, h, skip));
  const thr = blobThreshold(white), blobs = []; for (let k = 0; k < n; k++) blobs.push(brightBlobs(B.rgb(k), w, h, thr, skip));
  let cam, calib = null, seeds = null, ringCal = null, ringSeen = null;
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
    viz({ t: 'lens', cam, calib });
    // 22° 晕当尺子: 有圆亮斑的帧各自量内缘 (以亮斑为心, 不用配准), 所有帧的内缘都得是 21.7° 的圆 → 镜头的尺度.
    // 两把尺子各有所长: 画面转动定的尺度顺利时很准 (千分之二), 但手持的视频里常常差百分之二三, 偶尔差到百分之八 —
    // 太阳两侧的晕就叠不上了; 晕这把尺子稳, 但「内缘在 21.7°」本身只准到千分之五上下.
    // 所以: 两者相差不到 1% 就算互相印证, 仍用转动定的; 差得多就信晕
    if (ring && locate && B.ringPts) {
      const cand = [];
      for (let k = 0; k < n; k++) { const b = (blobs[k] || []).find(x => x.round >= 0.5 && x.aspect >= 0.4 && x.aspect <= 2.5 && x.area >= 40 && !x.edge); if (b) cand.push({ k, x: b.x, y: b.y }); }
      const step = Math.max(1, Math.ceil(cand.length / 40)), pick = cand.filter((_, i) => i % step === 0), o = [0, 0, 0];
      const measure = async (test, wide) => {
        const ray = rayFn(test, w, h), items = [];
        for (const c of pick) if (ray(c.x, c.y, o)) items.push({ k: c.k, C: I3(), S: o.slice(), Zp: Math.abs(o[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], x: c.x, y: c.y });
        const got = await B.ringPts(test, items, wide);
        if (!B.live()) return null;
        return ringLens(items.map((it, i) => ({ k: it.k, cx: it.x, cy: it.y, pts: got[i] ? got[i].pts : [] })), test, w, h, [test.lens, ...(lenses || ['linear', 'stereo', 'equidist']).filter(l => l !== test.lens)]);
      };
      const reliable = r => !!r && r.frames >= 4 && r.pts >= 48 && r.rms <= 0.3 && r.sharp >= 1.8;
      for (let pass = 0; pass < 2 && pick.length >= 4; pass++) {
        let rl = await measure(cam, pass === 0), verified = false;
        if (!B.live()) return null;
        // 快速转动、视差、画面中只有一条光带时，运动给的初值会把整圈晕推到搜索窗外。
        // 在相邻的尺度重新采样；必须在新镜头上窄窗复测通过，才可替换原解。
        if (!pass && !reliable(rl) && calib.sharp < 0.03) {
          const lens = !lenses || lenses.includes('linear') ? 'linear' : cam.lens;
          for (const factor of (cam.scale < 0.8 ? [1.32, 1 / 1.32] : [1 / 1.32, 1.32])) {
            if (!B.live()) return null;
            const alt = await measure({ lens, scale: cam.scale * factor }, true);
            if (!B.live()) return null;
            if (!reliable(alt)) continue;
            const check = await measure({ lens: alt.lens, scale: alt.scale }, false);
            if (reliable(check) && check.lens === alt.lens && Math.abs(check.scale / alt.scale - 1) < 0.02) { rl = check; verified = true; break; }
          }
        }
        if (!B.live()) return null;
        const ok = reliable(rl);
        const change = ok ? Math.abs(Math.log(rl.scale / cam.scale)) : 0, agree = ok && !ringCal && rl.lens === cam.lens && change <= 0.01;
        viz({ t: 'ringLens', rl, ok, agree, off: ok ? rl.scale / cam.scale - 1 : 0, pass });
        if (ok && !ringCal) ringSeen = { lens: rl.lens, scale: rl.scale, rms: rl.rms, frames: rl.frames, pts: rl.pts, agree, off: rl.scale / cam.scale - 1 };
        if (!ok || agree) break;
        ringCal = { lens: rl.lens, scale: rl.scale, rms: rl.rms, frames: rl.frames, pts: rl.pts, from: ringCal ? ringCal.from : { lens: cam.lens, scale: cam.scale }, byLens: rl.byLens };
        cam = { lens: rl.lens, scale: rl.scale };
        viz({ t: 'lens', cam, calib, ring: true });
        if (verified || change < 0.03) break;            // 尺度改得多 → 按新的镜头再量一遍 (极坐标的格子才摆得正)
      }
    }
    seeds = co.map(r => (r && r.c1 >= 0.5 ? rescale(r.R, NOMINAL.scale, cam.scale) : null));
  }
  let reg = await registerAll(B, cam, seeds);
  if (!reg) return null;
  // 竖拍的下部常是近处的雪地。视差使整幅图配不稳时，优先比对天空和远景，保留少量地面信息以定左右位移。
  if (!given && h > w && reg.cuts.length >= 2 && calib.sharp < 0.03) {
    const skyCam = { ...cam, sky: true }, alt = await registerAll(B, skyCam, null);
    if (!alt) return null;
    if (alt.cuts.length < reg.cuts.length && alt.links.length >= reg.links.length) { reg = alt; cam = skyCam; }
  }
  let shots = solveShots(n, reg.links);
  viz({ t: 'shots', cam, C: shots.C, comp: shots.comp, cuts: reg.cuts });
  viz({ t: 'blobs', blobs, thr });

  // 闭环, 顺带校视场
  let loops = await closeLoops(B, cam, shots, reg.fovS, blobs, null), loopFix = null, ringFix = null;
  if (!B.live()) return null;
  const rescaleAll = async (k, robustLoops) => {         // 视场改了: 全部重配 (初值 = 旧结果按比例缩放)
    cam = { ...cam, scale: cam.scale * k };
    viz({ t: 'lens', cam, calib, refit: true });
    const r2 = await registerAll(B, cam, reg.adj.map(r => (r && r.c1 >= 0.5 ? rescale(r.R, 1, k) : null)));
    if (!r2) return false;
    reg = r2; shots = solveShots(n, reg.links);
    loops = await closeLoops(B, cam, shots, reg.fovS, blobs, robustLoops ? null : loops.map(l => ({ a: l.a, b: l.b, R0: rescale(l.res.R, 1, k) })));
    return B.live();
  };
  // 只有很少几帧量到了半圈晕时，单靠晕定的尺度也可能偏。允许完整回转时的多对闭环纠正明显的系统误差。
  if (loops.length && !given && (!ringCal || ringCal.pts < 96)) {
    // 重配以后环还说差得明显就再校一轮 (第一轮是从没配准好的状态估的, 常常只校到一半)
    for (let round = 0; round < 2; round++) {
      const ls = loopScale(shots.C, shots.comp, loops.map(l => ({ a: l.a, b: l.b, R: l.res.R })));
      // 相互矛盾的闭环（例如两个幻日被配在了一起）不能用来定视场。
      if (ls && (ls.after > 3 || (cam.sky && ls.after > 1.5))) break;
      if (ringCal && !(ls && ls.n >= 2 && ls.before > 2 && ls.after < 0.5 * ls.before && Math.abs(ls.kappa - 1) < 0.06)) break;
      if (!(ls && ls.before > 0.3 && ls.after < (round ? 0.8 : 0.6) * ls.before && Math.abs(ls.kappa - 1) > (round ? 0.006 : 0.004))) break;
      if (!loopFix) loopFix = { kappa: ls.kappa, before: ls.before, after: ls.after, n: ls.n, rounds: 1 };
      else { loopFix.kappa *= ls.kappa; loopFix.rounds = 2; }
      viz({ t: 'loopFix', kappa: ls.kappa, before: ls.before, after: ls.after, n: ls.n });
      if (!(await rescaleAll(ls.kappa, false))) return null;
    }
    if (loopFix) { const l2 = loopScale(shots.C, shots.comp, loops.map(l => ({ a: l.a, b: l.b, R: l.res.R }))); if (l2) { loopFix.left = l2.before; loopFix.kappa2 = l2.kappa; } }
  }
  let links = reg.links.concat(loopLinks(loops));
  shots = solveShots(n, links);
  viz({ t: 'shots', cam, C: shots.C, comp: shots.comp, cuts: reg.cuts });
  let ringPose = null, sunPick = null;
  const base = () => ({ cam, calib, ringCal, ringSeen, ringPose, sunPick, loops: loops.length, loopFix, ringFix, links, cuts: reg.cuts, offsets: reg.offsets, adj: reg.adj, long: reg.long, fovS: reg.fovS, comp: shots.comp, C: shots.C, white });
  const balance = async (out, ringPts, pc) => {
    const result = await balancePoses(B, cam, { C: shots.C, comp: shots.comp, links }, out, arcTable, ringPts, pc, reg.offsets);
    if (!result || !B.live()) return null;
    links = result.links;
    shots.C = result.C;
    viz({ t: 'balance', checks: result.checks, shots: out, offsets: reg.offsets, cuts: reg.cuts });
    viz({ t: 'shots', cam, C: shots.C, comp: shots.comp, cuts: reg.cuts });
    return result.checks;
  };
  if (!locate) {
    const checks = await balance([], [], []);
    if (!checks) return null;
    shots = solveShots(n, links);
    return { ...base(), checks, phc: null, shots: [], h: null, conf: 0 };
  }

  // 太阳: 先按亮斑 (各帧一致看到的过曝圆斑), 候选不止一个时再看谁身边有一整圈晕
  let suns = findSun(blobs, shots.C, shots.comp, cam, w, h);
  const choose = async () => {
    if (!halo) return true;
    const r = await pickSuns(B, cam, w, h, blobs, shots, suns, viz);
    if (!r) return false;
    suns = r.suns; sunPick = r.pick; return true;
  };
  if (!(await choose())) return null;
  viz({ t: 'suns', suns, cam, C: shots.C, comp: shots.comp });
  const ringOf = async sun => {
    const items = sun.members.filter(m => !m.edge), step = Math.max(1, Math.ceil(items.length / 24)), pick = items.filter((_, i) => i % step === 0);
    return pick.length >= 2 ? ringEdge(await B.ring(cam, pick.map(m => ({ k: m.k, x: m.x, y: m.y })))) : null;
  };
  const brightest = () => [...suns.values()].sort((a, b) => b.score - a.score)[0];
  // 没有环可闭时, 22° 晕的大小明显不对 → 用它校视场 (只当镜头自己定的不准时的补救: 晕的内缘本身有 ±0.25° 的出入;
  //  晕这把尺子已经量过 (ringSeen) 就不用了)
  if (!given && !ringCal && !ringSeen && !loops.length && brightest()) {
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
        if (!(await choose())) return null;
        viz({ t: 'shots', cam, C: shots.C, comp: shots.comp, cuts: reg.cuts });
        viz({ t: 'suns', suns, cam, C: shots.C, comp: shots.comp });
      }
    }
  }

  // 天顶. 先把各帧叠成以太阳为中心的天空图
  const pre = [];
  for (const [c, sun] of suns) {
    const idx = []; for (let k = 0; k < n; k++) if (shots.C[k] && shots.comp[k] === c) idx.push(k);
    if (idx.length < 4 || sun.frames < 2) continue;
    const prior = zenithPrior(idx.map(k => shots.C[k]));
    const M = finishSky(await B.sky(cam, sun.S, prior.Z, idx.map(k => ({ k, C: shots.C[k] }))));
    if (!B.live()) return null;
    viz({ t: 'skyMap', comp: c, M, S: sun.S });
    // 太阳的位置用 22° 晕的圆心校一下 (亮斑的重心会被薄云带偏)
    const rc = ringCentre(M);
    viz({ t: 'ringCentre', comp: c, rc });
    const moved = !!rc && rc.shift > 0.08;
    if (moved) sun.S = rc.S;
    pre.push({ c, sun, idx, prior, M, rc, redo: moved });
  }
  // 每帧自己的 22° 晕内缘点都得落在离太阳那么远的圆上 → 带着这条约束重解朝向 (绕太阳转多少仍由配准定)
  const unary = [];
  if (ring && B.ringPts && pre.length) {
    const o = [0, 0, 0]; rayFn(cam, w, h)(0.5, 0.5, o);
    const reach = Math.cos(Math.min(Math.PI, (RING_EDGE + 2) * D2R + Math.acos(Math.max(-1, Math.min(1, o[2]))))), items = [];
    for (const s of pre) for (const k of s.idx) { const C = shots.C[k], S = s.sun.S; if (C[6] * S[0] + C[7] * S[1] + C[8] * S[2] >= reach) items.push({ k, C, S, Zp: s.prior.Z, comp: s.c }); }
    const got = items.length ? await B.ringPts(cam, items, false) : [];
    if (!B.live()) return null;
    const stat = { frames: 0, pts: 0, rad: null };
    for (const s of pre) {
      const fr = []; items.forEach((it, i) => { if (it.comp === s.c && got[i]) fr.push({ k: it.k, pts: got[i].pts }); });
      const u = ringUnary(fr, shots.C, cam, w, h, s.sun.S, ringCal && !loopFix ? RING_EDGE : null);
      if (u.frames >= 3 && u.pts >= 24) { for (const x of u.unary) unary.push(x); stat.frames += u.frames; stat.pts += u.pts; stat.rad = u.rad; s.redo = true; }
    }
    if (unary.length) {
      const old = shots.C, sunOf = new Map(pre.map(s => [s.c, s.sun.S]));
      shots = solveShots(n, links, { unary, C: old, suns: sunOf });
      // 挪了多少 (看得到晕的帧, 朝向变化的角度)
      const ks = [...new Set(unary.map(u => u.k))], mv = ks.map(k => { const R = mul(shots.C[k], tr(old[k])); return Math.atan2(Math.hypot(R[7] - R[5], R[2] - R[6], R[3] - R[1]) / 2, (R[0] + R[4] + R[8] - 1) / 2) / D2R; }).sort((a, b) => a - b);
      ringPose = { frames: stat.frames, pts: stat.pts, radius: stat.rad, moved: mv[mv.length >> 1], movedMax: mv[mv.length - 1] };
      viz({ t: 'ringPose', ...ringPose, unary, cam });
      viz({ t: 'shots', cam, C: shots.C, comp: shots.comp, cuts: reg.cuts });
    }
  }
  const locateZenith = (M, prior, fixed) => refineWithArcs(M, prior, solveZenith(M, prior, { hFixed: fixed }), arcTable, fixed);
  const out = [];
  for (const s of pre) {
    const { c, sun, idx, prior, rc } = s;
    let M = s.M;
    if (s.redo) {
      // 太阳挪了, 或各帧按晕重新摆过 → 天空图重做
      M = finishSky(await B.sky(cam, sun.S, prior.Z, idx.map(k => ({ k, C: shots.C[k] })))); if (!B.live()) return null;
      if (B.viz) { viz({ t: 'skyMap', comp: c, M, S: sun.S, moved: rc ? rc.shift : 0 }); viz({ t: 'ringCentre', comp: c, rc: ringCentre(M), again: true }); }
    }
    const ring2 = await ringOf(sun);
    if (!B.live()) return null;
    viz({ t: 'ring', comp: c, ring: ring2 });
    const hq = haloScore(M);
    viz({ t: 'sunHalo', comp: c, q: hq });
    out.push({ comp: c, frames: idx.length, sun: { S: sun.S, frames: sun.frames, score: sun.score, shift: rc ? rc.shift : null, ringRadius: rc ? rc.radius : null, halo: { n22: hq.r22.n, of22: hq.r22.of, n46: hq.r46.n, of46: hq.r46.of } }, ring: ring2, prior, M, zen: locateZenith(M, prior, hFixed), cover: M.cover });
    viz({ t: 'zenith', comp: c, zen: out[out.length - 1].zen });
  }
  // 多个镜头: 太阳高度以最有把握的那个为准, 其余的只定朝向
  let hSun = hFixed, conf = 0;
  if (out.length) {
    const best = out.slice().sort((a, b) => b.zen.conf - a.zen.conf || b.frames - a.frames)[0];
    if (hSun == null) hSun = best.zen.h;
    conf = best.zen.conf;
    for (const s of out) if (s !== best && Math.abs(s.zen.h - hSun) > 0.05) s.zen = locateZenith(s.M, s.prior, hSun);
  }
  for (const s of out) { s.W = worldFrom(s.sun.S, s.zen.Z); if (!keepSky) delete s.M; }
  // 回到原图核对幻日环：只有能追踪到连续亮弧的镜头才重解。保留 22° 晕的约束，
  // 用上一轮朝向作软约束，避免为了套一段短弧，整组帧绕天顶滑动。
  const pc = ring ? out.flatMap(s => parhelicUnary(B, cam, shots.C, shots.comp, s)) : [];
  let phc = null;
  if (pc.length) {
    const old = shots.C, active = new Set(pc.map(u => shots.comp[u.k]));
    const prior = { C: old.map((C, k) => active.has(shots.comp[k]) ? C : null), sigma: 0.6 * D2R };
    const sol = solvePoses(n, links, new Map(), { prior, unary: unary.concat(pc), maxIter: 8 });
    shots.C = old.map((C, k) => sol.C[k] || C);
    phc = { frames: new Set(pc.map(u => u.k)).size, pts: pc.length };
  }
  const checks = await balance(out, unary, pc);
  if (!checks) return null;
  if (keepSky) for (const s of out) if (s.balance?.accepted || pc.some(p => shots.comp[p.k] === s.comp)) {
    const items = shots.C.flatMap((C, k) => C && shots.comp[k] === s.comp ? [{ k, C }] : []);
    s.M = finishSky(await B.sky(cam, s.sun.S, s.prior.Z, items));
    if (!B.live()) return null;
    s.cover = s.M.cover;
  }
  return { ...base(), checks, phc, shots: out, h: out.length ? hSun : null, conf };
}

/** 第 k 帧在世界里的朝向 (行 = 右 / 上 / 前); 它所在的镜头没定到天上则返回 null */
export function worldPose(res, k) {
  const C = res.C[k], s = C && res.shots.find(x => x.comp === res.comp[k]);
  return s ? mul(C, tr(s.W)) : null;
}
