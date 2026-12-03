// 放大: 对齐视图与全景视图都能放大看细节 (滚轮 / 右上角 + − / 0 键 / 空格拖动平移), 全景里放大不改导出的范围.
//   node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-zoom.mjs
let bad = 0;
const ok = (name, cond, info = '') => { if (!cond) bad++; console.log(`${cond ? 'ok ' : 'BAD'} ${name}${info ? '  ' + info : ''}`); };

export default async function (t) {
  const wheel = (x, y, dy, buttons = 0, modifiers = 0) => t.raw('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy, buttons, modifiers });
  const st = async () => JSON.parse(await t.ev(`JSON.stringify({ mode: __stitch.S.mode, zoom: __stitch.S.zoom, pz: __stitch.S.pz, vfov: __stitch.S.view.fov, vaz: __stitch.S.view.az, pfov: __stitch.S.photos[__stitch.S.cur] && __stitch.S.photos[__stitch.S.cur].fov, level: document.getElementById('zoomLevel').textContent, ctl: !document.getElementById('zoomCtl').hidden, hints: document.getElementById('hints').textContent })`));
  await t.ev(`localStorage.clear(); localStorage.setItem('ice-halo-image-stitching.lang','en'); location.hash = '#fresh,notour'; location.reload(); 1`);
  await t.sleep(2000);
  await t.ev(`__stitch.addSamples(); 1`); await t.sleep(5000);
  const box = JSON.parse(await t.ev(`JSON.stringify(document.getElementById('gl').getBoundingClientRect())`));
  const cx = box.left + box.width / 2, cy = box.top + box.height / 2;

  // 对齐视图
  let s = await st();
  ok('align view: zoom control shown at 1×', s.ctl && s.level === '1×', JSON.stringify([s.ctl, s.level]));
  await wheel(cx, cy, -400); await t.sleep(200);
  let s2 = await st();
  ok('align view: wheel zooms the picture, photo FOV unchanged', s2.zoom > 1.5 && s2.pfov === s.pfov, JSON.stringify([s2.zoom, s2.pfov, s.pfov]));
  await t.ev(`document.getElementById('zoomIn').click(); 1`); await t.sleep(100);
  let s3 = await st();
  ok('align view: + zooms in by 1.5×', Math.abs(s3.zoom / s2.zoom - 1.5) < 1e-9, `${s2.zoom.toFixed(3)} → ${s3.zoom.toFixed(3)}, label ${s3.level}`);
  await t.ev(`document.getElementById('zoomLevel').click(); 1`); await t.sleep(100);
  ok('align view: clicking the level fits again', (await st()).zoom === 1);

  // 三张都放上, 进全景
  await t.ev(`Object.assign(__stitch.S.photos[0], { az: -31, el: 21.5, roll: 1.8 }); __stitch.S.cur = 0; __stitch.place(); Object.assign(__stitch.S.photos[1], { az: 1.5, el: 24.5, roll: -1.2 }); __stitch.S.cur = 1; __stitch.place(); Object.assign(__stitch.S.photos[2], { az: 33, el: 19.5, roll: 2.4 }); __stitch.S.cur = 2; __stitch.place(); __stitch.setMode('pano'); __stitch.refresh(); 1`);
  await t.sleep(600);
  s = await st();
  ok('panorama: zoom control shown at 1×', s.mode === 'pano' && s.ctl && s.level === '1×', JSON.stringify([s.mode, s.ctl, s.level]));
  ok('panorama: hints say wheel = zoom, left button + wheel = field of view', /Wheel\s*zoom/.test(s.hints) && /Left button \+ wheel\s*field of view/.test(s.hints), s.hints);
  await t.shot('tools/shots/zoom-pano-1x.png');
  const before = await t.ev(`JSON.stringify(__stitch.exportDims())`);
  await wheel(cx + 120, cy - 40, -600); await t.sleep(200);
  s2 = await st();
  ok('panorama: wheel zooms the picture', s2.pz.z > 2, JSON.stringify(s2.pz));
  ok('panorama: zooming does not change the export camera', s2.vfov === s.vfov && s2.vaz === s.vaz && (await t.ev(`JSON.stringify(__stitch.exportDims())`)) === before, JSON.stringify([s.vfov, s2.vfov]));
  await t.shot('tools/shots/zoom-pano-zoomed.png');
  // 空格 + 拖动 = 平移
  await t.raw('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  const pz0 = (await st()).pz;
  await t.drag(cx, cy, cx + 80, cy + 30);
  await t.raw('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  s3 = await st();
  ok('panorama: space + drag pans the zoomed picture, view camera unchanged', Math.abs(s3.pz.x - pz0.x - 80) < 1 && Math.abs(s3.pz.y - pz0.y - 30) < 1 && s3.vaz === s.vaz, JSON.stringify([pz0, s3.pz, s3.vaz]));
  // 左键按住 + 滚轮 = 视场 (放大倍数不变)
  await t.mouse('mousePressed', cx, cy, 'left');
  await wheel(cx, cy, 300, 1); await t.sleep(150);
  await t.mouse('mouseReleased', cx, cy, 'left');
  const s4 = await st();
  ok('panorama: left button + wheel changes the field of view, not the zoom', s4.vfov > s.vfov && Math.abs(s4.pz.z - s3.pz.z) < 1e-9, JSON.stringify([s.vfov, s4.vfov, s3.pz.z, s4.pz.z]));
  // 0 键 / 点倍数 = 回到适应窗口
  await t.key('0', 'Digit0', 48); await t.sleep(100);
  ok('panorama: 0 fits the frame again', (await st()).pz.z === 1);
  await t.ev(`document.getElementById('zoomIn').click(); document.getElementById('zoomIn').click(); 1`); await t.sleep(100);
  const s5 = await st();
  ok('panorama: + + zooms 2.25×', Math.abs(s5.pz.z - 2.25) < 1e-9 && s5.level === '2.3×', JSON.stringify([s5.pz.z, s5.level]));
  await t.ev(`document.getElementById('zoomOut').click(); document.getElementById('zoomOut').click(); document.getElementById('zoomOut').click(); 1`); await t.sleep(100);
  ok('panorama: cannot zoom out past the frame fitting the window', (await st()).pz.z === 1);
  console.log(bad ? `\n${bad} FAILED` : '\nall zoom checks passed');
}
