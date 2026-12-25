// 合成连续扫过彩色晕弧的跟踪图。相机真值已知，不依赖本机视频。
import assert from 'node:assert/strict';
import { basis, D2R, makeMap, unproject } from '../src/app/geom.js';
import { I3, mul, tr, angleDeg } from '../src/vid/rot.js';
import { recoverOffsets } from '../src/vid/offset.js';
import { checkSweeps } from '../src/vid/sweep.js';

const w = 160, h = 90, cam = { lens: 'linear', scale: 0.55 };
const pose = az => ({ az, el: 61, roll: 0 });
function camera(az) {
  const { r, u, f } = basis(pose(az));
  return [...r, ...u, ...f];
}

function render(az) {
  const M = makeMap(cam.lens, pose(az), w / 2, h / 2, w / 2 / cam.scale);
  const rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [a, b, c] = unproject(x + 0.5, y + 0.5, M), k = 3 * (y * w + x);
    const arc = Math.exp(-(((Math.asin(c) / D2R - 58) / 1.1) ** 2));
    const t = 10 * (Math.sin(32 * b + 18 * c) + Math.cos(21 * c - 30 * a) + Math.sin(25 * a - 34 * b));
    rgb[k] = 100 + 68 * arc + t;
    rgb[k + 1] = 138 + 31 * arc + 0.8 * t;
    rgb[k + 2] = 167 + 7 * arc + 0.3 * t;
  }
  return rgb;
}

const truth = Array.from({ length: 12 }, (_, k) => camera(4 * k));
const images = truth.map((_, k) => render(4 * k));
const B = { w, h, rgb: k => images[k], live: () => true };
const rotation = (a, b) => mul(truth[b], tr(truth[a]));
const distance = (x, y) => angleDeg(mul(x, tr(y)));
const link = (a, b, kind) => ({ a, b, kind, R: rotation(a, b) });

// 连续两处断点。右边邻帧达不到第一轮阈值，第二轮能用左侧刚补好的边做交叉验证。
async function recover(backend, right = true) {
  const graph = { cuts: [1, 2], links: [link(0, 1, 'adj')] };
  if (right) graph.links.push(link(3, 4, 'adj'));
  const adj = [{ c1: 0.96, R: rotation(0, 1) }, null, null, { c1: 0.68, R: rotation(3, 4) }];
  const reports = await recoverOffsets(backend, cam, adj, graph);
  return { graph, reports };
}
const good = await recover(B);
assert.deepEqual(good.graph.cuts, []);
assert.equal(good.reports.length, 2);
const [first, second] = good.reports;
assert.ok(first.accepted && first.check === 0);
assert.ok(second.accepted && second.method === 'window' && second.cycleDeg < 0.5);
assert.deepEqual(second.checks.map(c => [c.a, c.b]), [[1, 3], [2, 4]]);
const recovered = good.graph.links.filter(l => l.kind === 'offset');
assert.deepEqual(recovered.map(l => [l.a, l.b]), [[1, 2], [2, 3]]);
for (const l of recovered) assert.ok(distance(l.R, rotation(l.a, l.b)) < 0.5);

// 直接配准和左侧复核仍好。右侧画面丢失，或右侧没有可靠的边时，应保留第二处断点。
const blank = new Uint8Array(3 * w * h);
const broken = await recover({ ...B, rgb: k => k === 4 ? blank : B.rgb(k) });
const rejected = broken.reports[1];
assert.ok(!rejected.accepted && rejected.c1 > 0.9 && rejected.checks[0].c1 > 0.9);
assert.equal(rejected.checks[1].c1, 0);
for (const { graph } of [broken, await recover(B, false)]) {
  assert.deepEqual(graph.cuts, [2]);
  assert.ok(!graph.links.some(l => l.a === 2 && l.b === 3));
}
console.log('ok window recovery with two consecutive gaps, missing and conflicting neighbors');

// 闭环两端准确。中间八帧沿等高弧滑动，累计的 16° 漂移被集中到 5→6。
const drifted = truth.map((C, k) => k >= 2 && k <= 9 ? camera(4 + 2 * (k - 1) + (k > 5 ? 18 : 0)) : C);
function sweep({ loop = true, otherArc = false, fixed = false, backend = B } = {}) {
  const C = drifted.map(c => c.slice());
  const links = [link(5, 6, 'offset')];
  if (loop) links.push(link(0, 11, 'loop'));
  const obs = [];
  for (let k = 2; k <= 9; k++) {
    for (let i = 0; i < 6; i++) obs.push({ k, id: 'cza', S: [0, 0, 1] });
    if (otherArc) obs.push({ k, id: 'tangent', S: [1, 0, 0] });
  }
  const shot = { comp: 0, W: I3(), zen: { detail: { arcFit: { accepted: true } } } };
  const info = { a: 5, b: 6, accepted: true, method: 'window' };
  checkSweeps(backend, cam, C, C.map(() => 0), links, [shot], obs, fixed ? [{ k: 5 }, { k: 6 }] : [], [info]);
  return { C, report: info.sweep };
}
const result = sweep();
const { before, after } = result.report;
assert.ok(result.report.accepted && after.skip > before.skip && after.adjacent > before.adjacent);
assert.ok(before.maxStepDeg > 19 && after.maxStepDeg < 4.5);
assert.deepEqual(result.report.frames.map(f => f.k), [2, 3, 4, 5, 6, 7, 8, 9]);
for (const k of [0, 1, 10, 11]) assert.deepEqual(result.C[k], truth[k]);
for (const [k, c] of result.C.entries()) {
  assert.ok(distance(c, truth[k]) < 0.5);
  for (const i of [2, 5, 8]) assert.equal(c[i], drifted[k][i]); // 天顶在相机内的位置不变。
}

for (const flags of [{ loop: false }, { otherArc: true }, { fixed: true }]) {
  const kept = sweep(flags);
  assert.equal(kept.report, undefined);
  assert.deepEqual(kept.C, drifted);
}
const failed = sweep({ backend: { ...B, rgb: () => blank } });
assert.equal(failed.report.accepted, false);
assert.deepEqual(failed.report.frames, []);
assert.deepEqual(failed.C, drifted);
console.log('ok redistributing angular drift, preserving fixed poses and rejecting unsupported corrections');
