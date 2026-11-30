// 预烘焙晕弧表在页面里: 解压/解码多快, 二自由度的弧是否立即出现, 一自由度的弧多快, 不在格点上时引擎的精确结果是否随后替换上来.
//   node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-baked.mjs
let bad = 0;
const ok = (name, cond, info = '') => { if (!cond) bad++; console.log(`${cond ? 'ok ' : 'BAD'} ${name}${info ? '  ' + info : ''}`); };
const BAKED = ['tangent', 'supralateral', 'infralateral', 'lowitz', 'wegener', 'subhelic', 'tricker'];
const LIVE = ['cza', 'cha', 'parry', 'helic', 'subanthelic', 'tape14', 'tape15', 'tape41', 'tape51'];

export default async function (t) {
  await t.ev(`localStorage.clear(); localStorage.setItem('ice-halo-image-stitching.lang','en'); location.hash = '#fresh,notour'; location.reload(); 1`);
  await t.sleep(2000);
  ok('baked table loaded', await t.ev(`!!__stitch.baked`));
  // 第一次查每个预设 (要把整张表解出来) 多久
  const dec = JSON.parse(await t.ev(`JSON.stringify(${JSON.stringify(BAKED)}.map(id => { const t0 = performance.now(); const l = __stitch.baked.lines(id, 30); return [id, +(performance.now() - t0).toFixed(1), l.length]; }))`));
  console.log('first lookup (decode) ms:', dec.map(d => `${d[0]} ${d[1]}`).join(', '));
  ok('decoding each preset < 300 ms', dec.every(d => d[1] < 300));
  const look = JSON.parse(await t.ev(`JSON.stringify((() => { const t0 = performance.now(); let n = 0; for (let k = 0; k < 200; k++) for (const id of ${JSON.stringify(BAKED)}) n += __stitch.baked.lines(id, 10 + k * 0.237).length; return { ms: (performance.now() - t0) / 200, n }; })())`));
  ok('one lookup of all 7 baked presets at a new sun altitude < 30 ms', look.ms < 30, `${look.ms.toFixed(1)} ms`);

  // 全部勾上, 太阳 24.0° (格点): 二自由度的立即有, 不派给 Worker
  await t.ev(`{ const S = __stitch.S; S.sun.alt = 24; for (const k of ${JSON.stringify([...BAKED, ...LIVE])}) S.guides.arcs[k] = true; window.__t0 = performance.now(); __stitch.requestArcs(); __stitch.refresh(); } 1`);
  const now = JSON.parse(await t.ev(`JSON.stringify(${JSON.stringify(BAKED)}.map(id => { const l = __stitch.arcLines(id); return l ? l.length : null; }))`));
  ok('on the 0.1° grid: all 2DOF arcs available immediately', now.every(n => n !== null), JSON.stringify(now));
  let live = null;
  for (let i = 0; i < 50; i++) {
    await t.sleep(50);
    const r = JSON.parse(await t.ev(`JSON.stringify({ n: ${JSON.stringify(LIVE)}.filter(id => __stitch.arcLines(id)).length, ms: performance.now() - __t0, busy: ${JSON.stringify(BAKED)}.filter(id => __stitch.arcData[id] && __stitch.arcData[id].sun === 24).length })`));
    if (r.n === LIVE.length) { live = r; break; }
  }
  ok('1DOF arcs computed live quickly (< 1 s)', live && live.ms < 1000, live ? `${live.ms.toFixed(0)} ms` : 'timeout');
  ok('on the grid, 2DOF arcs are not recomputed', live && live.busy === 0);

  // 24.37° (不在格点): 表里插值的线立即有; 引擎精确算的随后到
  await t.ev(`{ __stitch.S.sun.alt = 24.37; window.__t0 = performance.now(); __stitch.requestArcs(); __stitch.refresh(); } 1`);
  const now2 = JSON.parse(await t.ev(`JSON.stringify(${JSON.stringify(BAKED)}.map(id => { const l = __stitch.arcLines(id); return l ? l.length : null; }))`));
  ok('off the grid: interpolated 2DOF arcs available immediately', now2.every(n => n !== null), JSON.stringify(now2));
  let exact = null;
  for (let i = 0; i < 100; i++) {
    await t.sleep(100);
    const r = JSON.parse(await t.ev(`JSON.stringify({ n: ${JSON.stringify(BAKED)}.filter(id => __stitch.arcData[id] && __stitch.arcData[id].sun === 24.37).length, ms: performance.now() - __t0 })`));
    if (r.n === BAKED.length) { exact = r; break; }
  }
  ok('off the grid: exact engine lines replace them afterwards', !!exact, exact ? `${exact.ms.toFixed(0)} ms` : 'timeout');
  await t.ev(`__stitch.preset('equi'); __stitch.refresh(); 1`);
  await t.shot('tools/shots/baked-all-arcs.png');
  console.log(bad ? `\n${bad} FAILED` : '\nall baked-arc checks passed');
}
