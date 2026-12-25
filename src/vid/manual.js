// 手动位置是天球朝向的观测值。每个镜头独立核对，绝不跨越断点传播。
import { D2R } from '../app/geom.js';
import { solvePoses } from './graph.js';
import { tr, mul, angleDeg, I3 } from './rot.js';

const distance = (A, B) => angleDeg(mul(A, tr(B)));
const correction = (C, target) => mul(tr(C), target);

// 同一个镜头中，正确的手动标注要求的整体旋转应当接近。找支持最多的旋转，
// 同票时取离自动结果最近的。只有一个标注且没有自动参考时，绝对方向只能由它给出。
function consensus(values, reference) {
  let best = null, count = 0, cost = Infinity;
  for (const a of values) {
    let support = 0, error = reference ? distance(a, reference) : 0;
    for (const b of values) {
      const d = distance(a, b);
      if (d <= 2) support++;
      error += Math.min(2, d);
    }
    if (support > count || (support === count && error < cost)) {
      best = a; count = support; cost = error;
    }
  }
  return { best, count };
}

// references: Map(镜头 → { rotation, reference, confidence, scaleChangePct })。
// rotation 把镜头局部解 C[k] 变成天球解 C[k] · rotation。
export function refineManual({ C, links, comp }, marks, references) {
  const indices = new Map(), fit = new Map(), targets = [], initial = new Array(C.length).fill(null);
  for (let k = 0; k < C.length; k++) if (C[k]) {
    if (!indices.has(comp[k])) indices.set(comp[k], []);
    indices.get(comp[k]).push(k);
  }
  for (const [c, ks] of indices) {
    const keys = ks.filter(k => marks.has(k));
    if (!keys.length) continue;
    const ref = references.get(c), conf = ref?.confidence || 0;
    const shifts = keys.map(k => correction(C[k], marks.get(k)));
    const { best, count } = consensus(shifts, ref?.rotation);
    const majority = count >= 2 && count * 2 > keys.length;
    const agreed = majority && ref && distance(best, ref.rotation) > 2;
    // 各帧的自动定位属于同一个天空解。整段总权重不随抽帧密度增加。
    const skySigma = (0.4 + 1.2 * (1 - conf)) * Math.sqrt(ks.length) * (agreed ? 5 : 1);
    for (const k of ks) {
      initial[k] = agreed || !ref ? best : ref.rotation;
      if (ref) targets.push({ k, C: ref.rotation, sigma: skySigma * D2R });
    }
    keys.forEach((k, i) => {
      const q = shifts[i], referenceDeg = ref ? distance(q, ref.rotation) : null;
      const peerDeg = distance(q, best);
      // 没有绝对参考且两帧打架时，不凭标注先后决定对错。两点一起降权，避免拉出裂缝。
      const ambiguous = !ref && !majority && keys.length > 1;
      const mismatch = ambiguous ? Math.max(...shifts.map(s => distance(q, s))) :
        majority ? peerDeg : referenceDeg || 0;
      const limit = majority || ambiguous ? 2 : 2.5 + 5 * (1 - conf);
      const weight = 1 / (1 + (mismatch / limit) ** 4);
      const sigmaDeg = 0.25 / Math.sqrt(weight);
      targets.push({ k, C: q, sigma: sigmaDeg * D2R });
      fit.set(k, { reference: ref?.reference || 'manual', confidence: conf, scaleChangePct: ref?.scaleChangePct ?? null,
        referenceDeg, support: count, weight, sigmaDeg, outlier: mismatch > limit });
    });
  }
  // 只求相对最终自动解的微调 Q：C' = C · Q。帧间边限制 Q 的变化，保留原解中的
  // 晕弧修正、闭环和像素复核权重，不会再用原始匹配把已修正的朝向拖回去。
  const edges = links.filter(l => initial[l.a] && initial[l.b]).map(l => ({ ...l, R: I3() }));
  const result = solvePoses(C.length, edges, new Map(), { prior: { C: initial, targets }, maxIter: 12 });
  const poses = C.map((pose, k) => {
    const q = result.C[k] || references.get(comp[k])?.rotation;
    return pose && q ? mul(pose, q) : null;
  });
  for (const [k, f] of fit) f.residualDeg = distance(poses[k], marks.get(k));
  return { C: poses, comp, fit };
}

// 镜头改变且本次没有定出天球时，利用原存档中的相机方向作低权重参考。
export function storedReference(C, samples, scaleChangePct) {
  if (scaleChangePct == null || Math.abs(scaleChangePct) > 8 || !samples.length) return null;
  const { best, count } = consensus(samples.map(({ k, target }) => correction(C[k], target)), null);
  if (2 * count <= samples.length) return null;
  return { rotation: best, reference: 'stored', scaleChangePct,
    confidence: 0.5 * count / samples.length / (1 + Math.abs(scaleChangePct)) };
}
