// 手机端测试 (无头 Chrome, 390 × 844, 手机浏览器标识, 真的触摸事件):
//   node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-phone.mjs
// 自动识别为触屏; 单指 / 双指 / 捏合 / 扭转; 「辅助线 / 放大」开关; 点太阳; 放上与调整; 全景; 更多菜单; 没有横向溢出; 教程 (手机版) 走一遍.
const out = n => `tools/shots/phone-${n}.png`;
let bad = 0;
const ok = (name, cond, info = '') => { if (!cond) bad++; console.log(`${cond ? 'ok ' : 'BAD'} ${name}${info ? '  ' + info : ''}`); };
const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

export default async function (t) {
  await t.raw('Emulation.setUserAgentOverride', { userAgent: UA, platform: 'Android' });
  await t.raw('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await t.raw('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await t.ev(`localStorage.clear(); localStorage.setItem('ice-halo-image-stitching.lang', 'en'); location.hash = '#fresh,notour'; location.reload(); 1`); await t.sleep(1800);
  ok('detected as touch + phone', await t.ev(`__stitch.IS_TOUCH && __stitch.isPhone() && document.documentElement.classList.contains('touch')`));
  await t.shot(out('01-empty'));
  await t.ev(`__stitch.addSamples(); 1`); await t.sleep(5000);
  ok('no sideways scrolling', await t.ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`), await t.ev(`document.documentElement.scrollWidth + ' / ' + window.innerWidth`));
  ok('align buttons sit under the picture', await t.ev(`document.getElementById('actions').parentElement.id === 'stageBar' && !document.getElementById('actions').hidden`));
  await t.shot(out('02-align'));

  const st = () => t.ev(`JSON.stringify((() => { const s = __stitch.S, P = s.photos[s.cur]; return { cur: s.cur, sun: s.sun.alt, locked: s.sun.locked, az: +P.az.toFixed(3), el: +P.el.toFixed(3), roll: +P.roll.toFixed(3), fov: +P.fov.toFixed(3), zoom: +s.zoom.toFixed(3), panX: +s.panX.toFixed(1), placed: s.photos.map(p => p.placed) }; })())`).then(JSON.parse);
  const plot = JSON.parse(await t.ev(`JSON.stringify((() => { const r = document.getElementById('plot').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })())`));
  const cx = plot[0] + plot[2] / 2, cy = plot[1] + plot[3] / 2;
  const touch = (type, pts) => t.raw('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, i) => ({ x: p[0], y: p[1], id: i, radiusX: 4, radiusY: 4, force: 1 })) });
  const swipe1 = async (x0, y0, x1, y1, n = 10) => { await touch('touchStart', [[x0, y0]]); for (let i = 1; i <= n; i++) await touch('touchMove', [[x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n]]); await touch('touchEnd', []); await t.sleep(150); };
  const two = async (a0, b0, a1, b1, n = 12) => {
    await touch('touchStart', [a0]); await touch('touchStart', [a0, b0]);
    for (let i = 1; i <= n; i++) { const f = i / n, L = (p, q) => [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]; await touch('touchMove', [L(a0, a1), L(b0, b1)]); }
    await touch('touchEnd', []); await t.sleep(150);
  };
  const tap = async (x, y) => { await touch('touchStart', [[x, y]]); await touch('touchEnd', []); await t.sleep(250); };
  const tapEl = async sel => { const b = JSON.parse(await t.ev(`JSON.stringify((() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })())`)); await tap(b[0], b[1]); };

  // 单指: 横滑 = 方位, 竖滑 = 太阳高度
  let s0 = await st();
  await swipe1(cx, cy, cx + 70, cy); let s1 = await st();
  ok('one finger sideways moves azimuth only', Math.abs(s1.az - s0.az) > 3 && s1.el === s0.el && s1.sun === s0.sun, JSON.stringify([s0.az, s1.az]));
  await swipe1(cx, cy, cx, cy + 50); let s2 = await st();
  ok('one finger down lowers the sun (not locked yet)', s2.sun < s1.sun - 1 && s2.el === s1.el, JSON.stringify([s1.sun, s2.sun]));
  // 双指: 平移 = 移动, 捏开 = 视场变小 (辅助线变大), 扭转 = 旋转
  await two([cx - 60, cy], [cx + 60, cy], [cx - 60, cy + 40], [cx + 60, cy + 40]); let s3 = await st();
  ok('two fingers dragged together move the camera, not the sun', Math.abs(s3.el - s2.el) > 2 && s3.sun === s2.sun, JSON.stringify([s2.el, s3.el]));
  await two([cx - 40, cy], [cx + 40, cy], [cx - 70, cy], [cx + 70, cy]); let s4 = await st();
  ok('pinch out scales the guides up (smaller field of view)', s4.fov < s3.fov * 0.8 && s4.zoom === 1, JSON.stringify([s3.fov, s4.fov]));
  const r = 60, a = 12 * Math.PI / 180;
  await two([cx - r, cy], [cx + r, cy], [cx - r * Math.cos(a), cy - r * Math.sin(a)], [cx + r * Math.cos(a), cy + r * Math.sin(a)]); let s5 = await st();
  ok('twist clockwise rotates the guides by the same angle', Math.abs(s5.roll - s4.roll - 12) < 0.6, JSON.stringify([s4.roll, s5.roll]));
  // 放大模式: 捏合只放大, 单指平移, 参数不变
  await tapEl('#touchSeg [data-v="view"]');
  ok('Zoom switch on', await t.ev(`__stitch.S.touchTarget === 'view'`));
  await two([cx - 40, cy], [cx + 40, cy], [cx - 80, cy], [cx + 80, cy]); let s6 = await st();
  ok('Zoom: pinch zooms the view, field of view unchanged', s6.zoom > 1.6 && s6.fov === s5.fov && s6.az === s5.az, JSON.stringify([s6.zoom, s6.fov]));
  await swipe1(cx, cy, cx + 60, cy); let s7 = await st();
  ok('Zoom: one finger pans, camera unchanged', Math.abs(s7.panX - s6.panX - 60) < 2 && s7.az === s6.az, JSON.stringify([s6.panX, s7.panX]));
  await t.shot(out('03-zoom-mode'));
  await tapEl('#touchSeg [data-v="guides"]');
  // 点太阳 (把相机先恢复到示例的旋转与视场, 太阳高度回到 24°)
  await t.ev(`Object.assign(__stitch.S.photos[0], { az: 0, el: 24, roll: 1.8, fov: 2 * Math.atan(43.2666 * 0.8 / 2 / 26) * 180 / Math.PI }); __stitch.S.sun.alt = 24; __stitch.refresh(); 1`); await t.sleep(200);
  await tapEl('#btnPickSun');
  ok('button reads "Tap the sun…"', /tap/i.test(await t.ev(`document.getElementById('pickSunText').textContent`)), await t.ev(`document.getElementById('pickSunText').textContent`));
  const sunPx = JSON.parse(await t.ev(`JSON.stringify((() => { const s = __stitch, P = s.S.photos[0], M = s.alignMapFor(P, { az: -31, el: 21.5, roll: 1.8 }); const h = 24 * Math.PI / 180, d = [Math.cos(h), 0, Math.sin(h)], B = M.B; const x = d[0]*B.r[0]+d[1]*B.r[1]+d[2]*B.r[2], y = d[0]*B.u[0]+d[1]*B.u[1]+d[2]*B.u[2], z = d[0]*B.f[0]+d[1]*B.f[1]+d[2]*B.f[2]; return [M.cx + M.K * x / z, M.cy - M.K * y / z]; })())`));
  await tap(plot[0] + sunPx[0], plot[1] + sunPx[1]); let s8 = await st();
  ok('tap the sun aligns azimuth and elevation', Math.abs(s8.az + 31) < 0.01 && Math.abs(s8.el - 21.5) < 0.01, JSON.stringify([s8.az, s8.el]));
  await tapEl('#btnPlace'); let s9 = await st();
  ok('tap Place on the sky places one photo and locks the sun', s9.placed.filter(Boolean).length === 1 && s9.locked, JSON.stringify(s9.placed));
  // 锁定后单指竖滑 = 移动, 不改太阳
  await swipe1(cx, cy, cx, cy + 40); let s10 = await st();
  ok('after locking, one finger up/down moves (sun stays)', Math.abs(s10.el - s9.el) > 1 && s10.sun === s9.sun, JSON.stringify([s9.el, s10.el, s10.sun]));
  // 回到已放上的那张: 手势被拒, 按钮显眼; 点「调整」后可以动
  await t.ev(`__stitch.S.cur = 0; __stitch.refresh(); 1`); await t.sleep(200);
  const p0 = await st();
  await two([cx - 50, cy], [cx + 50, cy], [cx - 80, cy], [cx + 80, cy]);
  const p1 = await st();
  ok('placed photo: two-finger gesture refused, button pulses', p1.fov === p0.fov && await t.ev(`document.getElementById('actions').classList.contains('nudge')`));
  await t.shot(out('04-placed'));
  await tapEl('#btnUnplace'); await swipe1(cx, cy, cx + 50, cy);
  ok('after Adjust, one finger moves it again', (await st()).az !== p0.az);
  // 全景: 单指转视角, 捏合改视场
  await t.ev(`Object.assign(__stitch.S.photos[0], { az: -31, el: 21.5, roll: 1.8 }); __stitch.S.cur = 0; __stitch.place(); Object.assign(__stitch.S.photos[1], { az: 1.5, el: 24.5, roll: -1.2 }); __stitch.S.cur = 1; __stitch.place(); Object.assign(__stitch.S.photos[2], { az: 33, el: 19.5, roll: 2.4 }); __stitch.S.cur = 2; __stitch.place(); __stitch.preset('wide'); 1`); await t.sleep(500);
  const v0 = JSON.parse(await t.ev(`JSON.stringify(__stitch.S.view)`));
  await swipe1(cx, cy, cx + 60, cy);
  await two([cx - 40, cy], [cx + 40, cy], [cx - 25, cy], [cx + 25, cy]);
  const v1 = JSON.parse(await t.ev(`JSON.stringify(__stitch.S.view)`));
  ok('panorama: one finger turns the view, pinch in widens the field of view', v1.az !== v0.az && v1.fov > v0.fov, JSON.stringify([v0.az, v1.az, v0.fov, v1.fov]));
  ok('no sideways scrolling in panorama', await t.ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`));
  await t.shot(out('05-pano'));
  // 更多菜单: 语言切换
  await tapEl('#btnMore');
  ok('More menu opens', await t.ev(`!document.getElementById('moreMenu').hidden`));
  await t.shot(out('06-menu'));
  await tapEl('#menuLangs [data-lang="zh-CN"]');
  ok('language switched from the menu', await t.ev(`document.documentElement.lang === 'zh-CN'`));
  ok('touch help shown in help dialog', await t.ev(`document.getElementById('btnHelp').click(), getComputedStyle(document.querySelector('#dlgHelp dl.touch-only')).display === 'grid'`));
  await t.shot(out('07-help-zh'));
  await t.ev(`document.getElementById('btnCloseHelp').click(); 1`);

  // 手机版教程: 从头走到尾
  await t.ev(`localStorage.clear(); localStorage.setItem('ice-halo-image-stitching.lang', 'en'); location.hash = '#fresh,notour'; location.reload(); 1`); await t.sleep(1800);
  await t.ev(`__stitch.tour.open(0); 1`); await t.sleep(400);
  const seen = [];
  for (let i = 0; i < 45; i++) {
    const stepId = await t.ev(`__stitch.tour.step`);
    if (!stepId) break;
    seen.push(stepId);
    await t.sleep(500);
    const fits = await t.ev(`(() => { const r = document.querySelector('.tour-card').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1; })()`);
    if (!fits) { bad++; console.log('BAD tour card off screen at', stepId); }
    if (['samples', 'drag', 'sunclick', 'rotate', 'touchmode', 'place', 'presets', 'project'].includes(stepId)) await t.shot(out(`08-tour-${String(seen.length).padStart(2, '0')}-${stepId}`));
    const buttons = await t.ev(`JSON.stringify([...document.querySelectorAll('.tour-btns button')].map(b => b.textContent))`).then(JSON.parse);
    const doIt = buttons.indexOf('Do it for me');
    if (doIt >= 0) { await t.ev(`document.querySelectorAll('.tour-btns button')[${doIt}].click(); 1`); await t.sleep(stepId === 'samples' ? 5000 : stepId === 'export' ? 6000 : 1800); continue; }
    const next = buttons.findIndex(b => b === 'Next' || b === 'Start the tour' || b === 'Finish');
    if (next < 0) { console.log('no next on', stepId, buttons); break; }
    await t.ev(`document.querySelectorAll('.tour-btns button')[${next}].click(); 1`); await t.sleep(600);
  }
  console.log('tour:', seen.join(' → '));
  ok('phone tutorial ran to the end with the touch steps', seen.includes('limits') && seen.includes('touchmode'), seen.length + ' steps');
  console.log(bad ? `\n${bad} FAILED` : '\nall phone checks passed');
}
