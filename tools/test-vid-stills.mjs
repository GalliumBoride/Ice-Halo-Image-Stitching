// 直接使用页面示例渲染器及真实配准后端。内存中的 RGBA 数组代替浏览器画布。
import assert from 'node:assert/strict';
import { registerStills } from '../src/vid/stills.js';
import { solvePoses } from '../src/vid/graph.js';
import { SAMPLES, renderSample } from '../src/app/samples.js';
import { basis, scaleOfF35 } from '../src/app/geom.js';
import { localBackend } from '../src/vid/local.js';
import { angleDeg, mul, tr } from '../src/vid/rot.js';
const w = process.env.SMALL ? 320 : 640, h = w * 3 / 4, cam = { lens: 'linear', scale: scaleOfF35(26, w, h) };
function render(spec) {
  const rgba = new Uint8ClampedArray(w * h * 4), rgb = new Uint8Array(w * h * 3);
  const ctx = { createImageData: () => ({ data: rgba }), putImageData() {} };
  globalThis.document = { createElement: () => ({ getContext: () => ctx }) };
  try { renderSample(spec, w, h); } finally { delete globalThis.document; }
  for (let k = 0; k < w * h; k++) for (let c = 0; c < 3; c++) rgb[3 * k + c] = rgba[4 * k + c];
  return rgb;
}
const frames = SAMPLES.map(render), B = localBackend(frames, w, h);
const poses = SAMPLES.map(s => { const { r, u, f } = basis(s.truth); return [...r, ...u, ...f]; });
const rotation = (a, b) => mul(poses[b], tr(poses[a]));

const result = await registerStills(B, cam);
assert.deepEqual(result.cuts, []);
assert.equal(result.links.length, 2);
assert.equal(result.long.length, 0); // 左右两张直接重叠太少，不能按相似的晕弧强接。
const sol = solvePoses(3, result.links, new Map([[1, poses[1]]]));
const max = Math.max(...sol.C.map((p, k) => angleDeg(mul(p, tr(poses[k])))));
assert.ok(max < (w === 640 ? 0.25 : 0.4), String(max));
const pair = localBackend([frames[0], frames[2]], w, h);
assert.deepEqual((await registerStills(pair, cam)).cuts, [0]);
const failed = await registerStills({ ...pair, reg: async (_, jobs, chained) => {
  assert.equal(chained, false);
  // 两个方向都很像但旋转不互逆。
  return jobs.map(() => ({ c1: 0.99, c2: 0.97, ov: 0.5, R: rotation(0, 1) }));
} }, cam);
assert.equal(failed.links.length, 0);
assert.equal(await registerStills({ ...B, live: () => false }, cam), null);
console.log('ok stills: three overlapping samples, max error ' + max.toFixed(3) + '°, rejection and cancellation');
