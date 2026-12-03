// 视场「长边 / 短边」开关: 换算正确, 填短边后相机的长边视场对, 选择会记住.
//   node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-edge.mjs
let bad = 0;
const ok = (name, cond, info = '') => { if (!cond) bad++; console.log(`${cond ? 'ok ' : 'BAD'} ${name}${info ? '  ' + info : ''}`); };
export default async function (t) {
  await t.ev(`localStorage.clear(); localStorage.setItem('ice-halo-image-stitching.lang','zh-CN'); location.hash = '#fresh,notour'; location.reload(); 1`);
  await t.sleep(2000);
  await t.ev(`__stitch.addSamples(); 1`); await t.sleep(5000);
  const st = () => t.ev(`JSON.stringify({ box: document.getElementById('phFov').value, fov: __stitch.S.photos[__stitch.S.cur].fov, w: __stitch.S.photos[__stitch.S.cur].w, h: __stitch.S.photos[__stitch.S.cur].h, edge: __stitch.S.fovEdge, on: [...document.getElementById('fovEdgeSeg').children].map(b => b.classList.contains('on') ? b.textContent : '').join(''), max: document.getElementById('phFov').max })`).then(JSON.parse);
  let s = await st();
  ok('default: long edge, box shows the camera FOV', s.edge === 'long' && Math.abs(+s.box - s.fov) < 0.006 && s.on === '长边', JSON.stringify(s));
  const L = s.fov, ratio = Math.min(s.w, s.h) / Math.max(s.w, s.h), want = 2 * Math.atan(ratio * Math.tan(L / 2 * Math.PI / 180)) * 180 / Math.PI;
  await t.shot('tools/shots/edge-long.png');
  await t.ev(`document.querySelector('#fovEdgeSeg [data-v=short]').click(); 1`); await t.sleep(300);
  s = await st();
  ok('short edge: box shows the short-edge FOV (rectilinear tan rule)', s.edge === 'short' && Math.abs(+s.box - want) < 0.006 && s.on === '短边', `${s.box} vs ${want.toFixed(2)}`);
  ok('camera FOV unchanged by switching', Math.abs(s.fov - L) < 1e-9);
  await t.shot('tools/shots/edge-short.png');
  // 填 40° 短边 → 长边 = 2 atan(tan20° / ratio)
  await t.ev(`{ const el = document.getElementById('phFov'); el.focus(); el.value = '40'; el.dispatchEvent(new Event('input', { bubbles: true })); el.blur(); } 1`); await t.sleep(300);
  s = await st();
  const wantL = 2 * Math.atan(Math.tan(20 * Math.PI / 180) / ratio) * 180 / Math.PI;
  ok('typing 40° short edge sets the long-edge FOV', Math.abs(s.fov - wantL) < 1e-6 && Math.abs(+s.box - 40) < 0.006, `${s.fov.toFixed(4)} vs ${wantL.toFixed(4)}`);
  // 记住选择
  await t.ev(`location.hash = '#notour'; location.reload(); 1`); await t.sleep(2500);
  const e2 = await t.ev(`__stitch.S.fovEdge`);
  ok('the choice is remembered', e2 === 'short', e2);
  await t.ev(`localStorage.clear(); 1`);
  console.log(bad ? `\n${bad} FAILED` : '\nall edge checks passed');
}
