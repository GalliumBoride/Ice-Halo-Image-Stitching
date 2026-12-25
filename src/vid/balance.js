// 先保留整条原解，用像素平移复核已有帧对，再用重复拍到的晕弧做一次有界的整体调整。
import { D2R } from '../app/geom.js';
import { balanceOffsets } from './offset.js';
import { checkSweeps } from './sweep.js';
import { arcObservations, arcError } from './arc-track.js';
import { solvePoses } from './graph.js';
import { mul, tr, angleDeg } from './rot.js';

const distance = (a, b) => angleDeg(mul(a, tr(b)));
const nFrames = pts => new Set(pts.map(p => p.k)).size;

function linkError(C, links) {
  let sum = 0;
  for (const l of links) sum += distance(l.R, mul(C[l.b], tr(C[l.a])));
  return links.length ? sum / links.length : 0;
}

// 分镜头验收。优先保护长程匹配和已经可靠定位的晕，拒绝大幅挪动，或只在参与求解的点上改善的方案。
export function verifyAdjustment(C, next, indices, links, anchors, test) {
  const shifts = indices.map(k => distance(C[k], next[k]));
  const before = arcError(C, test), after = arcError(next, test), max = Math.max(...shifts);
  let reason = null;
  if (!Number.isFinite(max) || max > 1.5) reason = 'motion';
  if (test.length && !(after < before * 0.98 && before - after > 0.003)) reason = 'holdout';
  for (const id of new Set(test.map(p => p.id))) {
    const same = test.filter(p => p.id === id);
    if (same.length >= 10 && arcError(next, same) > arcError(C, same) + 0.05) reason = 'arc';
  }
  if (anchors.length && arcError(next, anchors) > arcError(C, anchors) + 0.05) reason = 'anchors';
  for (const kind of ['loop', 'long']) {
    const edges = links.filter(l => l.kind === kind);
    const tolerance = kind === 'loop' ? 0.08 : 0.04;
    if (linkError(next, edges) > linkError(C, edges) + tolerance) reason = kind;
  }
  return { accepted: !reason, reason, beforeDeg: before, afterDeg: after, maxDeg: max };
}

export async function balancePoses(B, cam, graph, shots, table, ring, pc, offsets = []) {
  const { C, comp, links } = graph;
  const pixels = await balanceOffsets(B, cam, links, C);
  if (!pixels || !B.live()) return null;
  const observations = await arcObservations(B, cam, C, comp, shots, table);
  if (!observations || !B.live()) return null;
  const active = new Map(), applied = new Set(), unary = ring.concat(pc);
  const located = new Set(shots.map(s => s.comp));
  const edited = new Set(links.flatMap((l, i) => l !== pixels.links[i] ? [comp[l.a]] : []));
  // 没定位到天球的组仍可由用户手动锚定。只保留帧间权重，手动锚点始终固定。
  for (const c of edited) if (!located.has(c)) applied.add(c);
  for (const s of shots) {
    const inShot = p => comp[p.k] === s.comp;
    const points = observations.filter(inShot), train = points.filter(p => !p.test), test = points.filter(p => p.test);
    const hasArc = train.length >= 24 && test.length >= 12 && nFrames(test) >= 4;
    // 大部分帧均能用幻日环在原图上直接定高时，保留那一轮逐帧定位。
    if (s.zen.conf >= 0.8 && nFrames(pc.filter(inShot)) >= 0.7 * s.frames) {
      s.balance = { accepted: false, reason: 'parhelic' };
      continue;
    }
    if (!hasArc && !edited.has(s.comp)) continue;
    const indices = C.flatMap((c, i) => c && comp[i] === s.comp ? [i] : []);
    const evidence = unary.filter(inShot);
    if (hasArc) unary.push(...train);
    active.set(s.comp, { s, indices, evidence, test: hasArc ? test : [], train: hasArc ? train : [] });
  }
  const acceptedC = C.slice();
  if (active.size) {
    const prior = { C: C.map((c, i) => active.has(comp[i]) ? c : null), sigma: 0.6 * D2R };
    const next = solvePoses(C.length, pixels.links, new Map(), { prior, unary, maxIter: 8 }).C;
    for (const [c, { s, indices, evidence, test, train }] of active) {
      const edges = links.filter(l => comp[l.a] === c);
      const quality = verifyAdjustment(C, next, indices, edges, evidence, test);
      s.balance = { ...quality, arcFrames: nFrames(train), fitPoints: train.length, checkPoints: test.length };
      if (!quality.accepted) continue;
      applied.add(c);
      s.balance.frames = indices.map(k => {
        acceptedC[k] = next[k];
        return { k, movedDeg: distance(C[k], next[k]), arcPoints: train.filter(p => p.k === k).length };
      });
    }
  }
  for (const p of pixels.checks) p.applied = p.action !== 'keep' && applied.has(comp[p.a]);
  const balanced = links.map((l, i) => applied.has(comp[l.a]) ? pixels.links[i] : l);
  checkSweeps(B, cam, acceptedC, comp, balanced, shots, observations, ring.concat(pc), offsets);
  return { C: acceptedC, links: balanced, checks: pixels.checks };
}
