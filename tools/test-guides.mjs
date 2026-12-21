// Compare the fast analytic edges to independent contour tracing in the light-point engine.
import assert from 'node:assert/strict';
import { traceArc, traceArcs, parsePath, ARC_PRESETS } from '../src/arcs.js';
import { customSpecs, BAKED_IDS } from '../src/presets.js';
import { diffuseFamily } from '../src/paths.js';
import { setConfig, computeOri, computeEps, computeLines } from '../src/engine/pipeline.js';
import { modeParams } from '../src/engine/formlogic.js';
import { PathCtx } from '../src/engine/lp.js';

for (const text of ['3157', '３１５７', '3-1-5-7', '3, 1, 5, 7', '3→1→5→7'])
  assert.deepEqual(parsePath(text), [3, 1, 5, 7]);
assert.deepEqual(parsePath('13-28'), [13, 28]);
assert.deepEqual(parsePath('15'), [15]);
for (const text of ['', '3159', '-1', '3-9-5', '3.5', '3'.repeat(13)]) assert.equal(parsePath(text), null);
for (const text of ['315673', '814568', '356713', '327653']) assert.equal(diffuseFamily(parsePath(text)), 'greenler');
for (const text of ['3157', '8146', '3517', '3275']) assert.equal(diffuseFamily(parsePath(text)), 'trankle');
for (const text of ['3145', '315', '315763', '3117']) assert.equal(diffuseFamily(parsePath(text)), null);

for (const h of [10, 20, 30]) {
  const parry = { mode: 'parry', path: '3157' };
  const full = traceArcs(customSpecs({ ...parry, complete: true }), h);
  assert.deepEqual(full, traceArcs(ARC_PRESETS.subanthelic, h));
  const single = traceArcs(customSpecs(parry), h);
  assert.deepEqual(single, traceArc({ ...parry, mirror: true }, h));
  if (h === 10) assert.ok(!single.length && full.length);
  assert.deepEqual(traceArcs(customSpecs({ ...parry, mode: 'column', complete: true }), h), traceArcs(ARC_PRESETS.trankle, h));
}

// Nearest distance to a line segment on the unit sphere, in degrees (small-angle limit).
function distance(lines, x, y, z) {
  let best = Infinity;
  for (const l of lines) for (let i = 3; i < l.length; i += 3) {
    const dx = l[i] - l[i-3], dy = l[i+1] - l[i-2], dz = l[i+2] - l[i-1];
    const ax = x - l[i-3], ay = y - l[i-2], az = z - l[i-1];
    const t = Math.max(0, Math.min(1, (ax*dx + ay*dy + az*dz) / (dx*dx + dy*dy + dz*dz || 1)));
    best = Math.min(best, (ax-t*dx)**2 + (ay-t*dy)**2 + (az-t*dz)**2);
  }
  return Math.sqrt(best) * 180 / Math.PI;
}

for (const id of ['greenler', 'trankle']) {
  assert.ok(!BAKED_IDS.includes(id));
  const spec = { ...ARC_PRESETS[id][0], mirror: false };
  for (const h of [-5, 0, 10, 20, 32, 33, 45, 80]) {
    const curves = traceArc(spec, h);
    assert.equal(curves.length, (id === 'greenler' ? 4 : 2) + (h <= 32 ? 2 : 0));
    for (const l of curves) for (let i = 0; i < l.length; i += 3) {
      assert.ok(Math.abs(Math.hypot(l[i],l[i+1],l[i+2])-1) < 1e-6);
      if (i) assert.ok(Math.hypot(l[i]-l[i-3],l[i+1]-l[i-2],l[i+2]-l[i-1]) < 0.01);
    }
    if (h === 20) {
      const a = h * Math.PI / 180;
      assert.ok(distance(curves, -Math.cos(a), 0, Math.sin(a)) < 0.001);
    }
  }
  const sun = 20, curves = traceArc(spec, sun);
  setConfig({ sun, n: 1.31, partial: false });
  const { om, fx } = modeParams(0, 90), P = new PathCtx(spec.path);
  const ori = computeOri(P, om, fx), pr = { P, faces: P.faces, name: P.name, ori, collapsed: false };
  pr.eps = computeEps(pr, om, fx);
  const tir = computeLines(pr, om, fx, new Set(ori.fams.filter(f => f.kind !== 2).map(f => f.name)));
  assert.equal(tir.size, spec.path.length - 2);
  for (const [name, fl] of tir) {
    let checked = 0, max = 0;
    for (const l of [...fl.sky, ...fl.conn.sky]) for (let i = 0; i < l.length; i += 4) {
      if (l[i+3] <= 0.5) continue;
      max = Math.max(max, distance(curves, l[i], l[i+1], l[i+2]));
      checked++;
    }
    console.log(id, name, checked, 'samples, max deviation', max.toFixed(6), 'deg');
    assert.ok(checked > 100 && max < 0.002);
  }
}
console.log('all diffuse and subanthelic arc checks passed');
