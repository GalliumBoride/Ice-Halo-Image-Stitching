// 手机上全景视图的放大: 「辅助线 / 放大」开关在全景里也有; 选「放大」后捏合放大、单指平移, 全景相机 (导出范围) 不动.
//   node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-zoom-phone.mjs
let bad = 0;
const ok = (name, cond, info = '') => { if (!cond) bad++; console.log(`${cond ? 'ok ' : 'BAD'} ${name}${info ? '  ' + info : ''}`); };
const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

export default async function (t) {
  await t.raw('Emulation.setUserAgentOverride', { userAgent: UA, platform: 'Android' });
  await t.raw('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await t.raw('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await t.ev(`localStorage.clear(); localStorage.setItem('ice-halo-image-stitching.lang', 'en'); location.hash = '#fresh,notour'; location.reload(); 1`); await t.sleep(1800);
  await t.ev(`__stitch.addSamples(); 1`); await t.sleep(5000);
  await t.ev(`Object.assign(__stitch.S.photos[0], { az: -31, el: 21.5, roll: 1.8 }); __stitch.S.cur = 0; __stitch.place(); Object.assign(__stitch.S.photos[1], { az: 1.5, el: 24.5, roll: -1.2 }); __stitch.S.cur = 1; __stitch.place(); Object.assign(__stitch.S.photos[2], { az: 33, el: 19.5, roll: 2.4 }); __stitch.S.cur = 2; __stitch.place(); __stitch.setMode('pano'); __stitch.refresh(); 1`);
  await t.sleep(600);
  const vis = id => t.ev(`(() => { const e = document.getElementById('${id}'); return !!e && !e.hidden && e.offsetParent !== null; })()`);
  ok('panorama on a phone: Guides / Zoom switch shown', await vis('touchSeg'));
  ok('panorama on a phone: align buttons hidden', !(await vis('btnPlace')) && !(await vis('btnPickSun')) && !(await vis('btnUnplace')));
  ok('panorama on a phone: + / − zoom control shown', await vis('zoomCtl'));
  ok('no sideways scrolling', await t.ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`));
  await t.shot('tools/shots/phone-zoom-pano.png');

  const plot = JSON.parse(await t.ev(`JSON.stringify((() => { const r = document.getElementById('plot').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })())`));
  const cx = plot[0] + plot[2] / 2, cy = plot[1] + plot[3] / 2;
  const touch = (type, pts) => t.raw('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, i) => ({ x: p[0], y: p[1], id: i, radiusX: 4, radiusY: 4, force: 1 })) });
  const two = async (a0, b0, a1, b1, n = 12) => {
    await touch('touchStart', [a0]); await touch('touchStart', [a0, b0]);
    for (let i = 1; i <= n; i++) { const f = i / n, L = (p, q) => [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]; await touch('touchMove', [L(a0, a1), L(b0, b1)]); }
    await touch('touchEnd', []); await t.sleep(150);
  };
  const swipe1 = async (x0, y0, x1, y1, n = 10) => { await touch('touchStart', [[x0, y0]]); for (let i = 1; i <= n; i++) await touch('touchMove', [[x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n]]); await touch('touchEnd', []); await t.sleep(150); };
  const st = async () => JSON.parse(await t.ev(`JSON.stringify({ pz: __stitch.S.pz, fov: __stitch.S.view.fov, az: __stitch.S.view.az, el: __stitch.S.view.el, target: __stitch.S.touchTarget })`));

  await t.ev(`document.querySelector('#touchSeg [data-v=view]').click(); 1`); await t.sleep(150);
  const s0 = await st();
  await two([cx - 30, cy], [cx + 30, cy], [cx - 90, cy], [cx + 90, cy]);
  const s1 = await st();
  ok('Zoom + pinch out zooms the panorama ~3×, camera unchanged', s1.target === 'view' && Math.abs(s1.pz.z - 3) < 0.05 && s1.fov === s0.fov && s1.az === s0.az, JSON.stringify([s1.pz, s1.fov, s0.fov]));
  await swipe1(cx, cy, cx + 60, cy + 20);
  const s2 = await st();
  ok('Zoom + one finger pans, camera unchanged', Math.abs(s2.pz.x - s1.pz.x - 60) < 2 && Math.abs(s2.pz.y - s1.pz.y - 20) < 2 && s2.az === s1.az && s2.el === s1.el, JSON.stringify([s1.pz, s2.pz]));
  await t.shot('tools/shots/phone-zoom-pano-zoomed.png');
  await t.ev(`document.querySelector('#touchSeg [data-v=guides]').click(); 1`); await t.sleep(150);
  const s3 = await st();
  ok('back to Guides resets the zoom', s3.pz.z === 1 && s3.pz.x === 0);
  await two([cx - 30, cy], [cx + 30, cy], [cx - 60, cy], [cx + 60, cy]);
  const s4 = await st();
  ok('Guides + pinch still changes the panorama field of view', s4.fov < s3.fov - 1 && s4.pz.z === 1, JSON.stringify([s3.fov, s4.fov]));
  console.log(bad ? `\n${bad} FAILED` : '\nall phone zoom checks passed');
}
