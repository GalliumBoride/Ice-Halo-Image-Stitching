// 不依赖私人视频或 DOM 的检测与落图回归测试。
import assert from 'node:assert/strict';
import { createAuto } from '../src/app/auto.js';
import { basis, D2R } from '../src/app/geom.js';
import { whiteLevel, blobThreshold, brightBlobs, ringUnary, RING_EDGE, newSky, SKY, parhelicScore } from '../src/vid/anchor.js';
import { parhelicUnary } from '../src/vid/parhelic.js';
import { staticMask } from '../src/vid/feat.js';
import { assemble, consistentLoops, retryPairs } from '../src/vid/plan.js';
import { solvePoses } from '../src/vid/graph.js';
import { I3, exp, mul, tr, angleDeg } from '../src/vid/rot.js';

const w = 320, h = 180, cam = { lens: 'linear', scale: 1 };
const mat = P => { const b = basis(P); return [...b.r, ...b.u, ...b.f]; };
const error = (a, b) => angleDeg(mul(a, tr(b)));
{
  // 灰白日面 + 少量比日面亮的压缩噪声 + 固定白色台标。
  const rgb = new Uint8Array(w * h * 3).fill(130), mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) {
    if (Math.hypot(i % w - 160, Math.floor(i / w) - 90) < 10) rgb.fill(208, i * 3, i * 3 + 3);
    if (i < w * 8) { mask[i] = 1; rgb.fill(255, i * 3, i * 3 + 3); }
  }
  rgb.fill(255, 3 * w * 12, 3 * w * 12 + 6);
  const white = whiteLevel(rgb, w, h, mask);
  assert.equal(white, 208);
  const blobs = brightBlobs(rgb, w, h, blobThreshold(white), mask);
  assert.equal(blobs.length, 1);
  assert.ok(Math.abs(blobs[0].x - 160) < 2);
  assert.equal(whiteLevel(rgb, w, h, mask.fill(1)), 0);
}
{
  const frames = Array.from({ length: 10 }, (_, k) => {
    const f = new Uint8Array(w * h * 3).fill(40 + k * 15);
    for (let y = 20; y < 42; y++) f.fill(150 + k * 8, (y * w + 18) * 3, (y * w + 30) * 3);
    return f;
  });
  const mask = staticMask(frames, w, h);
  assert.ok(mask[30 * w + 19] && !mask[90 * w + 160]);
  assert.equal(staticMask(frames.map(() => frames[0]), w, h), null);
}
{
  // 同一圆上的 16 个点，另有 6 个落在相邻亮边上。
  const edge = (n, deg) => Array.from({ length: n }, (_, i) => {
    const a = 2 * Math.PI * i / n, r = w / 2 * Math.tan(deg * D2R);
    return { x: w / 2 + r * Math.cos(a), y: h / 2 + r * Math.sin(a) };
  });
  const pts = edge(16, RING_EDGE).concat(edge(6, RING_EDGE + 1.8));
  const find = pts => ringUnary([{ k: 0, pts }], [I3()], cam, w, h, [0, 0, 1], RING_EDGE);
  assert.equal(find(pts).pts, 16);
  assert.equal(find(Array(8).fill(pts[0])).pts, 0);
}
{
  // 在太阳对面的短弧跨过 ±180°。一侧地景形成的明暗台阶不应给幻日环投票。
  const M = newSky([1, 0, 0], [0, 0, 1]);
  M.v = new Float32Array(M.sum.length);
  M.ok = new Uint8Array(M.sum.length);
  for (let t = 0; t < SKY.nT; t++) for (let p = 0; p < SKY.nP; p++) {
    const i = t * SKY.nP + p, th = (t + 0.5) * SKY.dT;
    const z = Math.sin(th * D2R) * Math.cos(p * SKY.dP * D2R);
    M.ok[i] = th > 140 ? 1 : 0;
    M.v[i] = Math.abs(z) < 0.012 ? 10 : 0;
  }
  const arc = parhelicScore(M, 0, 0);
  assert.ok(arc.support > 60 && arc.span < 85);
  for (let i = 0; i < M.v.length; i++) M.v[i] = Math.cos((i % SKY.nP) * SKY.dP * D2R) > 0 ? 10 : 0;
  assert.equal(parhelicScore(M, 0, 0).support, 0);
}
{
  // 镜头正对与太阳相隔 90° 的地平线，亮线在中心。初值有 0.7° 的俯仰误差。
  const C = Array.from({ length: 5 }, () => mat({ az: 90, el: 0.7, roll: 0 }));
  const rgb = new Uint8Array(w * h * 3).fill(130);
  rgb.fill(165, 3 * 89 * w, 3 * 91 * w);
  const zen = { h: 0, Z: [0, 0, 1], how: { rho: 'parhelic' }, detail: { parhelic: { support: 80, h: 0 } } };
  const find = skip => parhelicUnary({ w, h, skip, rgb: () => rgb }, cam, C, C.map(() => 0), { comp: 0, zen, W: I3() });
  const unary = find(null);
  assert.ok(unary.length >= 30);
  const sol = solvePoses(C.length, [], new Map(), { prior: { C, sigma: 0.6 * D2R }, unary });
  assert.ok(error(sol.C[0], mat({ az: 90, el: 0, roll: 0 })) < 0.25);
  assert.equal(find(new Uint8Array(w * h).fill(1)).length, 0);
  rgb.fill(130);
  assert.equal(find(null).length, 0);
}
{
  const match = (deg, c1 = 0.94) => ({ R: exp([0, deg * D2R, 0]), ov: 0.55, c1 });
  const turn = match(13), cut = [turn, match(0, 0.1), turn];
  const retry = retryPairs(cut, 45);
  assert.equal(retry.length, 1);
  assert.ok(error(retry[0].inits[0], turn.R) < 1e-6);
  assert.deepEqual(assemble(4, cut, [], 45).cuts, [1]); // 只预测，不凭空连上真实剪辑点
  const jump = [match(4), { ...match(53, 0.96), ov: 0.25 }, match(4)];
  assert.deepEqual(assemble(4, jump, [], 58).cuts, [1]);
  assert.deepEqual(assemble(4, [turn, match(12, 0.72), turn], [], 45).cuts, []);
  const loops = [1, 1.1, 0.9, 23].map((d, a) => ({ a, b: a + 40, res: match(d) }));
  assert.deepEqual(consistentLoops(Array.from({ length: 44 }, I3), Array(44).fill(0), loops), loops.slice(0, 3));
}
{
  // 两段都已自动定位，第三段没看到太阳。故意让自动校正过的朝向不同于帧间配准的结果。
  const photos = Array.from({ length: 5 }, () => ({ placed: false }));
  const auto = createAuto({ S: { photos } });
  const g = auto.addGroup({ photos, ks: [0, 1, 2, 3, 4], w, h, rgb: Array(5) });
  g.cam = cam;
  g.comp = [0, 0, 2, 2, 4];
  g.links = [0, 2].map(a => ({ a, b: a + 1, R: I3(), sigma: 0.01 }));
  const C = [0, 2, 10, 12, 20].map(az => mat({ az, el: 20, roll: 3 }));
  g.auto = { C, comp: g.comp, shots: [0, 2].map(comp => ({ comp, W: I3() })) };
  const result = auto.solveAndApply(g);
  assert.equal(result.placed, 4);
  for (let k = 0; k < 4; k++) assert.ok(error(mat(photos[k]), C[k]) < 1e-6);
  Object.assign(photos[2], { az: 40, vAnchor: true, vAuto: false });
  auto.solveAndApply(g);
  assert.ok(photos[2].placement.fit.outlier);
  assert.equal(photos[2].placement.manualPose.az, 40);
  assert.ok(error(mat(photos[3]), C[3]) < 0.5);
  assert.ok(error(mat(photos[1]), C[1]) < 1e-6);
  assert.equal(photos[4].placed, false);
}
console.log('video detection and placement checks passed');
