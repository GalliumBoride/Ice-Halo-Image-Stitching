// node tools/test-vid-manual.mjs
import assert from 'node:assert/strict';
import { createAuto } from '../src/app/auto.js';
import { basis, D2R } from '../src/app/geom.js';
import { refineManual, storedReference } from '../src/vid/manual.js';
import { angleDeg, mul, tr, I3 } from '../src/vid/rot.js';

const mat = (az, el = 11, roll = 0) => {
  const b = basis({ az, el, roll });
  return [...b.r, ...b.u, ...b.f];
};
const distance = (a, b) => angleDeg(mul(a, tr(b)));
const C = Array.from({ length: 11 }, (_, i) => mat(i * 7));
const comp = C.map((_, i) => i < 9 ? 0 : 9);
const links = C.flatMap((pose, i) => i && comp[i] === comp[i - 1] ?
  [{ a: i - 1, b: i, R: mul(pose, tr(C[i - 1])), sigma: 0.07 * D2R }] : []);
const graph = { C, comp, links };
const sky = new Map([[0, { rotation: I3(), confidence: 0.95, reference: 'automatic' }]]);
const solve = (marks, refs = sky) => refineManual(graph, new Map(marks.map(([k, delta]) => [k, mat(k * 7 + delta)])), refs);

// 一次正常手动微调能影响整段，但受自动解限制。未定位的另一段不会跟着动。
const one = solve([[4, 1]]);
assert.ok(one.fit.get(4).residualDeg > 0.05 && one.fit.get(4).residualDeg < 0.5);
assert.ok(distance(one.C[0], C[0]) > 0.4 && distance(one.C[0], C[0]) < 1);
assert.equal(one.C[9], null);
const wrong = solve([[4, 30]]);
assert.ok(wrong.fit.get(4).outlier && distance(wrong.C[4], C[4]) < 0.1);
const mixed = solve([[0, 1], [4, 30]]);
assert.ok(mixed.fit.get(4).outlier && !mixed.fit.get(0).outlier);
assert.ok(distance(mixed.C[4], C[4]) < 1);

// 两帧一致的改动可以纠正整段的绝对朝向。多数标注和运动相符时，错误标注被降权。
const agreed = solve([[0, 35], [8, 35]]);
assert.ok(distance(agreed.C[4], mat(4 * 7 + 35)) < 0.4);
const noSky = new Map();
const dissent = solve([[0, -15], [4, -15], [8, 60]], noSky);
assert.ok(dissent.fit.get(8).outlier && distance(dissent.C[8], mat(8 * 7 - 15)) < 0.1);
const pair = solve([[0, 5], [8, 25]], noSky);
assert.ok(pair.fit.get(0).outlier && pair.fit.get(8).outlier);
assert.ok(distance(pair.C[4], mat(4 * 7 + 15)) < 0.1);
const separate = solve([[9, 20]]);
assert.ok(distance(separate.C[10], mat(10 * 7 + 20)) < 1e-6);
assert.ok(distance(separate.C[0], C[0]) < 1e-6);
const sample = [{ k: 0, target: mat(0) }, { k: 3, target: mat(21) }];
assert.ok(storedReference(C, sample, 3).confidence < storedReference(C, sample, 0).confidence);
assert.equal(storedReference(C, sample, 15), null);

// 页面逻辑复用缓存时，保留标注、辅助线和初次自动解。反复点击结果一致。
const cam = { lens: 'linear', scale: 0.7 }, photos = C.map((_, k) => ({
  ...cam, az: 7 * k, el: 11, roll: 0, placed: false,
}));
const S = { photos, mode: 'pano', sun: { alt: 9 } };
const noop = () => {};
const auto = createAuto({ S, t: k => k, scheduleGains: noop, save: noop, toast: noop, refresh: noop });
const video = { selection: { autoRequested: false }, automatic: { registration: cam } };
const g = auto.addGroup({ photos, ks: photos.map((_, k) => k), w: 100, h: 50, rgb: Array(C.length), video });
const P = photos[4];
assert.ok(!auto.canRefine(P));
Object.assign(P, { az: 29, placed: true, placement: { method: 'anchor', guides: { on: ['phc'] } }, autoPose: { ...cam, az: 28, el: 11, roll: 0 } });
assert.equal(auto.onPlaced(P), false);
assert.equal(g.state, 'idle');
assert.ok(auto.canRefine(photos[0]));
Object.assign(g, { cam, comp, links, state: 'done', auto: { ...graph, h: 9, shots: [{ comp: 0, W: I3(), zen: { conf: 0.95 } }] } });
assert.ok(auto.refine(photos[0]));
const saved = P.az;
assert.ok(saved > 28 && saved < 29);
assert.equal(P.placement.manualPose.az, 29);
assert.deepEqual(P.placement.guides.on, ['phc']);
assert.equal(P.autoPose.az, 28);
assert.equal(P.placement.fit.reference, 'automatic');
assert.equal(photos[1].placement.method, 'propagated');
assert.equal(photos[9].placed, false);
assert.ok(auto.refine(P));
assert.equal(P.az, saved);
assert.equal(P.placement.manualPose.az, 29);
auto.onUnplaced(P);
assert.ok(!auto.canRefine(P));

// 全自动模式放置立即重算。换过视场时保留原来的参考，降低置信度，不能把误标传到其他帧。
video.selection.autoRequested = true;
video.automatic.sunAlt = 9;
Object.assign(P, { az: 58, placement: { method: 'anchor' } });
assert.ok(auto.onPlaced(P));
assert.ok(P.placement.fit.outlier && P.az < 28.1);
assert.equal(P.placement.manualPose.az, 58);
assert.ok(auto.refine(P));
assert.ok(P.placement.fit.outlier && P.az < 28.1);
assert.equal(P.placement.manualPose.az, 58);
g.auto = null;
g.relative = C;
g.cam = { ...cam, scale: cam.scale * 1.01 };
auto.solveAndApply(g);
assert.equal(P.placement.fit.reference, 'stored');
assert.ok(P.placement.fit.confidence < 0.5 && P.placement.fit.outlier);
assert.ok(Math.abs(P.placement.fit.scaleChangePct - 1) < 1e-6);
assert.ok(P.az < 30);
assert.equal(P.placement.manualPose.az, 58);
assert.equal(P.autoPose.az, 28);
g.auto = { ...graph, h: 9, shots: [{ comp: 0, W: I3(), zen: { conf: 0.95 } }] };
auto.solveAndApply(g);
assert.equal(P.placement.fit.reference, 'recalibrated');
assert.ok(P.placement.fit.outlier && P.az < 28.1);
console.log('ok soft video anchors, conflicts, component isolation, replay and retention');
