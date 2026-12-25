// 可重复的天球图和转动序列，不依赖个人视频。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bakedTable } from '../src/baked.js';
import { ARC_PRESETS, traceArcs } from '../src/arcs.js';
import { basis, D2R, R2D, dirAE, makeMap, unproject } from '../src/app/geom.js';
import { SKY, newSky, solveZenith, zenithAt } from '../src/vid/anchor.js';
import { matchSunGroup, refineWithArcs } from '../src/vid/arcfit.js';
import { offsetLevel, pixelOffset, recoverOffsets } from '../src/vid/offset.js';
import { mul, tr, angleDeg } from '../src/vid/rot.js';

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
