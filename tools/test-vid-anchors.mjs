// 可重复的天球图和转动序列，不依赖个人视频。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bakedTable } from '../src/baked.js';
import { ARC_PRESETS, traceArcs } from '../src/arcs.js';
import { basis, D2R, R2D, dirAE, makeMap, unproject } from '../src/app/geom.js';
import { SKY, newSky, solveZenith, zenithAt } from '../src/vid/anchor.js';
import { matchSunGroup, refineWithArcs } from '../src/vid/arcfit.js';
import { balanceOffsets, offsetLevel, pixelOffset, recoverOffsets } from '../src/vid/offset.js';
import { arcError, arcObservations } from '../src/vid/arc-track.js';
import { balancePoses, verifyAdjustment } from '../src/vid/balance.js';
import { I3, exp, mul, tr, angleDeg } from '../src/vid/rot.js';

const table = bakedTable(JSON.parse(fs.readFileSync(new URL('../src/baked/arcs.json', import.meta.url))),
  fs.readFileSync(new URL('../src/baked/arcs.bin', import.meta.url)));
function sky(h, rho, ids, half = false) {
  const M = newSky([1, 0, 0], [0, 0, 1]), { nT, nP, dT, dP } = SKY;
  M.v = new Float32Array(nT * nP); M.ok = new Uint8Array(nT * nP); M.cover = 0.24;
  const c = Math.cos(h * D2R), s = Math.sin(h * D2R);
  for (const id of ids) {
    // 板晶弧用独立的追迹程序生成。其他弧用绘图时的预烘焙曲线。
    const lines = table.has(id) ? table.lines(id, h) : traceArcs(ARC_PRESETS[id], h);
    for (const l of lines) for (let k = 0; k < l.length; k += 3) {
      const x = l[k], y = l[k + 1], z = l[k + 2];
      if (z < 0) continue;
      const th = Math.acos(c * x + s * z) * R2D, ph = Math.atan2(-y, c * z - s * x) * R2D + rho;
      for (let i = Math.floor(th / dT) - 4; i <= th / dT + 4; i++) {
        for (let j = Math.floor(ph / dP) - 6; j <= ph / dP + 6; j++) {
          const idx = i * nP + (j + nP) % nP;
          const dist = Math.hypot((i + 0.5) * dT - th, (j * dP - ph) * Math.sin(th * D2R));
          M.v[idx] = Math.max(M.v[idx], 3 * Math.exp(-0.5 * (dist / 0.65) ** 2));
        }
      }
    }
  }
  for (let i = 0; i < 170; i++) for (let j = 0; j < nP; j++) {
    const th = (i + 0.5) * dT, idx = i * nP + j;
    M.ok[idx] = !half || j < nP / 2;
    M.v[idx] += 0.35 * Math.sin(i / 3 + j / 4) + 0.3 * Math.sin(i / 2 - j / 6)
      + 6 * Math.exp(-(((th - 22.3) / 0.8) ** 2)) + 4 * Math.exp(-(((th - 46.3) / 0.8) ** 2));
  }
  const prior = { Z: zenithAt(M, 0, 90 - h - 6), flat: 0.55 };
  return { M, prior, zen: solveZenith(M, prior) };
}
for (const [h, rho, ids] of [[6, -6, ['cza', 'supralateral']], [18, 7, ['tangent']], [27, -9, ['supralateral']],
  [38, 5, ['infralateral']], [63, 8, ['cha']]]) {
  const { M, prior, zen } = sky(h, rho, ids);
  const z = refineWithArcs(M, prior, zen, table);
  assert.equal(z.how.rho, 'arcs', ids.join(','));
  assert.ok(Math.abs(z.h - h) < 0.6 && Math.abs(z.rho - rho) < 0.6);
  assert.ok(z.detail.arcFit.accepted && z.detail.arcFit.arcs.some(a => a.id === ids[0]));
  if (h === 6) {
    const pc = { ...zen, how: { rho: 'parhelic' }, detail: { ...zen.detail, parhelic: { h: 5, support: 45 } } };
    assert.equal(refineWithArcs(M, prior, pc, table).how.rho, 'arcs');
    pc.detail.parhelic.support = 160;
    assert.equal(refineWithArcs(M, prior, pc, table), pc);
    const fixed = refineWithArcs(M, prior, zen, table, 6.1);
    assert.equal(fixed.how.h, 'given');
    assert.equal(fixed.h, 6.1);
  }
}
for (const { M, prior, zen } of [sky(20, 0, []), sky(18, 0, ['tangent'], true)]) {
  const z = refineWithArcs(M, prior, zen, table);
  assert.deepEqual(z.Z, zen.Z);
  assert.ok(!z.detail.arcFit?.accepted);
}
console.log('ok angular fit, fixed height, parhelic priority, circular and one-sided controls');

const bright = [[-23, 6], [0, 6], [0, 28.2]].map(([az, el], i) => ({ S: dirAE(az, el), frames: 9, score: 100 - i * 20 }));
const haloScores = bright.map(() => ({ r22: { n: 4 } }));
const pick = () => matchSunGroup(bright, [0, 0, 1], haloScores);
assert.deepEqual(pick(), { sun: 1, apex: 2, parhelion: 0 });
bright[2].frames = 1;
assert.equal(pick(), null);
bright[2].frames = 9;
bright.push({ ...bright[2], S: dirAE(-23, 28.2) }); haloScores.push(haloScores[0]);
assert.equal(pick(), null);
console.log('ok distinguishing the sun from a bright sundog and rejecting ambiguous landmarks');

const w = 256, h = 144, cam = { lens: 'linear', scale: 0.55 };
function frame(i) {
  const p = { az: 3 * i, el: 12 + 0.8 * i, roll: 0.5 * i }, { r, u, f } = basis(p);
  const M = makeMap(cam.lens, p, w / 2, h / 2, w / 2 / cam.scale), rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [a, b, c] = unproject(x + 0.5, y + 0.5, M), k = 3 * (y * w + x);
    const t = 15 * (Math.sin(50 * b + 30 * c) + Math.cos(31 * c - 41 * a) + Math.sin(33 * b - 55 * c));
    rgb[k] = 110 + t; rgb[k + 1] = 140 + 0.9 * t; rgb[k + 2] = 165 + 0.4 * t;
  }
  return { rgb, C: [...r, ...u, ...f] };
}
const frames = [0, 1, 2].map(frame), rot = i => mul(frames[i + 1].C, tr(frames[i].C));
const B = { w, h, rgb: k => frames[k].rgb, live: () => true };
const offset = pixelOffset(...frames.slice(0, 2).map(f => offsetLevel(f.rgb, w, h)), cam);
assert.ok(offset.dx < 0 && offset.dy > 0 && offset.corr > 0.7);
const graph = { cuts: [1], links: [] }, adj = [{ R: rot(0), c1: 0.99 }, null];
const [o] = await recoverOffsets(B, cam, adj, graph);
assert.ok(o.accepted && o.check === 0 && !graph.cuts.length);
assert.ok(angleDeg(mul(graph.links[0].R, tr(rot(1)))) < 0.5);
for (const bad of [0, 2]) {
  const g = { cuts: [1], links: [] };
  await recoverOffsets({ ...B, rgb: k => k === bad ? new Uint8Array(3 * w * h) : B.rgb(k) }, cam, adj, g);
  assert.deepEqual(g, { cuts: [1], links: [] });
}
console.log('ok pixel offset, rotation fit and third-frame rejection');

// 原配准正确、错误、有歧义的三组对照。第三帧丢失时不得覆盖旧边。
const links = [0, 1].map(a => ({ a, b: a + 1, R: rot(a), sigma: 0.25 * D2R, kind: 'adj' }));
const cameras = frames.map(f => f.C);
const consistent = await balanceOffsets(B, cam, links, cameras);
assert.equal(consistent.links.length, 2);
// 第一对的周期纹理会产生相关度高的错误峰。已有的球面解在两次核对中都更好。
assert.ok(consistent.checks[0].deltaDeg > 5 && consistent.checks[0].direct > consistent.checks[0].pixel);
assert.equal(consistent.checks[0].action, 'keep');
assert.equal(consistent.links[0], links[0]);
assert.equal(consistent.checks[1].action, 'agree');
assert.equal(consistent.links[1].R, links[1].R);
assert.ok(consistent.links[1].sigma < links[1].sigma);
const drift = { ...links[1], R: mul(exp([0, 0, 0.75 * D2R]), rot(1)) };
const unsure = await balanceOffsets(B, cam, [links[0], drift], cameras);
assert.equal(unsure.checks[1].action, 'ambiguous');
assert.equal(unsure.links[1].R, drift.R);
assert.ok(unsure.links[1].sigma > drift.sigma);
const wrong = [links[0], { ...links[1], R: I3() }];
const replaced = await balanceOffsets(B, cam, wrong, cameras);
assert.equal(replaced.checks[1].action, 'replace');
assert.ok(angleDeg(mul(replaced.links[1].R, tr(rot(1)))) < 0.5);
const missing = await balanceOffsets({ ...B, rgb: k => k ? frames[k].rgb : new Uint8Array(3 * w * h) }, cam, wrong, cameras);
assert.equal(missing.links[1], wrong[1]);
const guarded = { comp: 0, zen: { conf: 0.95, how: { rho: 'parhelic' } }, frames: 3 };
const protectedPose = await balancePoses(B, cam, { links, C: cameras, comp: [0, 0, 0] }, [guarded], table, [], cameras.map((_, k) => ({ k })));
assert.equal(guarded.balance.reason, 'parhelic');
assert.deepEqual(protectedPose.C, cameras);
assert.deepEqual(protectedPose.links, links);
console.log('ok confidence weighting, replacement, missing evidence and parhelic protection');

// 真实渲染一个等高度的彩色弧，给初始相机独立注入俯仰偏差。只允许弧给出法线方向的改正。
const sun = 10, alt = Math.asin(Math.sqrt(1.31 ** 2 - Math.cos(sun * D2R) ** 2)) * R2D;
const skyFrames = [-0.6, 0.4, -0.35, 0.15, 0, 0.5, 0.25, -0.4, 0.1].map((error, i) => {
  const p = { az: (i - 4) * 2, el: alt + 1, roll: Math.sin(i) };
  const M = makeMap(cam.lens, p, w / 2, h / 2, w / 2 / cam.scale), rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = unproject(x + 0.5, y + 0.5, M), k = 3 * (y * w + x);
    const peak = Math.exp(-(((Math.asin(v[2]) * R2D - alt) / 0.65) ** 2));
    rgb[k] = 85 + 82 * peak; rgb[k + 1] = 140 + 35 * peak; rgb[k + 2] = 174 + 8 * peak;
  }
  const { r, u, f } = basis({ ...p, el: p.el + error });
  return { rgb, C: [...r, ...u, ...f] };
});
const skyB = { ...B, rgb: k => skyFrames[k].rgb }, C = skyFrames.map(f => f.C), comp = C.map(() => 0);
const shot = { comp: 0, W: I3(), frames: C.length, zen: { h: sun, how: { rho: 'arcs' },
  detail: { arcFit: { accepted: true, arcs: [{ id: 'cza' }] } } } };
const obs = await arcObservations(skyB, cam, C, comp, [shot], table);
const test = obs.filter(m => m.test);
assert.ok(test.length >= 12);
const solved = await balancePoses(skyB, cam, { C, comp, links: [] }, [shot], table, [], []);
assert.ok(shot.balance.accepted && shot.balance.checkPoints === test.length);
assert.ok(arcError(solved.C, test) < 0.4 * arcError(C, test));
assert.equal(verifyAdjustment(solved.C, C, comp.map((_, i) => i), [], [], test).accepted, false);
const slid = C.map(c => mul(c, exp([0, 0, 4 * D2R])));
assert.ok(Math.abs(arcError(slid, obs) - arcError(C, obs)) < 0.01);
const masked = await arcObservations({ ...skyB, skip: new Uint8Array(w * h).fill(1) }, cam, C, comp, [shot], table);
assert.equal(masked.length, 0);
console.log('ok frame-wise arc correction, tangential freedom, masks and holdout rollback');
