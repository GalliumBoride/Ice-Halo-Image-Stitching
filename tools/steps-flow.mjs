// 整条流程的浏览器测试 (无头 Chrome): node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-flow.mjs
// 示例照片的真实相机已知 → 对齐到真值后检查: 点太阳、手势方向、接缝、导出尺寸与说明文字.
const TRUTH = [{ az: -31, el: 21.5, roll: 1.8 }, { az: 1.5, el: 24.5, roll: -1.2 }, { az: 33, el: 19.5, roll: 2.4 }];
const out = n => `tools/shots/${n}.png`;

export default async function (t) {
  await t.ev(`localStorage.clear(); localStorage.setItem('ice-halo-image-stitching.lang', 'en'); location.hash = '#fresh,notour'; location.reload(); 1`); await t.sleep(1500);
  const X = () => t.ev(`JSON.stringify((() => { const r = document.getElementById('plot').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })())`).then(JSON.parse);
  const cam = () => t.ev(`JSON.stringify((() => { const P = __stitch.S.photos[__stitch.S.cur]; return P ? [P.az, P.el, P.roll, P.fov].map(v => +v.toFixed(3)) : null; })())`);
  console.log('gl ok / float:', await t.ev(`JSON.stringify([__stitch.R.ok, __stitch.R.float, __stitch.R.maxTex])`));
  await t.shot(out('01-empty'));

  await t.ev(`__stitch.addSamples(); 1`); await t.sleep(5000);
  console.log('photos:', await t.ev(`__stitch.S.photos.length`), 'sun:', await t.ev(`__stitch.S.sun.alt`), 'cam:', await cam());
  await t.shot(out('02-first-photo'));

  // 1) 左键拖: 抓住的那一点跟着鼠标走
  const [ox, oy, w, h] = await X();
  const before = JSON.parse(await t.ev(`JSON.stringify((() => { const s = __stitch, M = s.curMap(); return [M.cx, M.cy]; })())`));
  await t.drag(ox + before[0] + 60, oy + before[1] + 10, ox + before[0] + 160, oy + before[1] - 30);
  console.log('after left-drag (+100, -40) px:', await cam());
  // 2) 点太阳 (上一步的竖向拖动改了太阳高度: 先放回示例的 24°)
  await t.ev(`(() => { __stitch.S.sun.alt = 24; const P = __stitch.S.photos[0]; Object.assign(P, { az: 0, el: 24, roll: ${TRUTH[0].roll} }); __stitch.refresh(); })(); 1`); await t.sleep(200);
  const sunPx = JSON.parse(await t.ev(`JSON.stringify((() => { const s = __stitch, P = s.S.photos[0], M = s.alignMapFor(P, ${JSON.stringify(TRUTH[0])}); const h = 24 * Math.PI / 180; const d = [Math.cos(h), 0, Math.sin(h)]; const B = M.B, x = d[0]*B.r[0]+d[1]*B.r[1]+d[2]*B.r[2], y = d[0]*B.u[0]+d[1]*B.u[1]+d[2]*B.u[2], z = d[0]*B.f[0]+d[1]*B.f[1]+d[2]*B.f[2]; return [M.cx + M.K * x / z, M.cy - M.K * y / z]; })())`));
  await t.ev(`document.getElementById('btnPickSun').click(); 1`); await t.sleep(150);
  await t.mouse('mouseMoved', ox + sunPx[0], oy + sunPx[1], 'none'); await t.mouse('mousePressed', ox + sunPx[0], oy + sunPx[1]); await t.mouse('mouseReleased', ox + sunPx[0], oy + sunPx[1]); await t.sleep(300);
  console.log('after sun click (truth -31, 21.5):', await cam());
  await t.shot(out('03-aligned'));
  // 3) Enter 放上天球 → 锁太阳 → 跳到下一张并继承相机
  await t.key('Enter', 'Enter', 13); await t.sleep(400);
  console.log('after Enter:', await t.ev(`JSON.stringify({ cur: __stitch.S.cur, locked: __stitch.S.sun.locked, placed: __stitch.S.photos.map(p => p.placed) })`), 'next cam:', await cam());
  await t.shot(out('04-second-photo'));
  // 4) 其余两张直接设成真值再放上 → 自动进全景
  for (const i of [1, 2]) { await t.ev(`Object.assign(__stitch.S.photos[${i}], ${JSON.stringify(TRUTH[i])}); __stitch.S.cur = ${i}; __stitch.place(); 1`); await t.sleep(300); }
  await t.sleep(600);
  console.log('mode:', await t.ev(`__stitch.S.mode`), 'gains:', await t.ev(`JSON.stringify(__stitch.S.photos.map(p => +p.autoGain.toFixed(3)))`));
  await t.shot(out('05-pano-zenith'));
  await t.ev(`__stitch.preset('wide'); 1`); await t.sleep(400); await t.shot(out('06-pano-wide'));
  // 5) 辅助线: 打开晕弧
  await t.ev(`for (const id of ['tangent', 'cza', 'supralateral', 'parry']) document.querySelector('#arcChips [data-id="' + id + '"]').click(); 1`);
  await t.sleep(2500);
  console.log('arcs:', await t.ev(`JSON.stringify(Object.fromEntries(Object.keys(__stitch.S.guides.arcs).filter(k => __stitch.S.guides.arcs[k]).map(k => { const l = __stitch.arcLines(k); return [k, l ? l.length : null]; })))`));
  await t.ev(`__stitch.preset('sun'); 1`); await t.sleep(500); await t.shot(out('07-pano-arcs'));
  // 6) 擦除
  await t.ev(`__stitch.preset('wide'); __stitch.S.cur = 1; __stitch.S.tool = 'erase'; __stitch.refresh(); 1`); await t.sleep(300);
  const c = JSON.parse(await t.ev(`JSON.stringify((() => { const M = __stitch.panoMap(); return [M.cx, M.cy]; })())`));
  await t.drag(ox + c[0] - 70, oy + c[1] + 40, ox + c[0] + 70, oy + c[1] + 60); await t.mouse('mouseMoved', ox + c[0] + 110, oy + c[1] + 60, 'none'); await t.sleep(300);
  console.log('masked:', await t.ev(`__stitch.S.photos[1].masked`));
  await t.shot(out('08-erase'));
  // 7) 导出
  await t.ev(`__stitch.S.tool = 'move'; __stitch.S.exp.size = 2048; __stitch.S.exp.lines = true; __stitch.doExport(); 1`);
  await t.sleep(6000);
  console.log('export:', await t.ev(`JSON.stringify(__stitch.exported ? { name: __stitch.exported.name, bytes: __stitch.exported.blob.size, dims: __stitch.exportDims() } : null)`));
  await t.shot(out('09-export-dialog'));
  console.log('--- description ---\n' + await t.ev(`__stitch.exported.text`));
  // 导出图的像素对不对: 取出来比一下屏幕 (中心点颜色)
  console.log('export centre pixel:', await t.ev(`(async () => { const b = await createImageBitmap(__stitch.exported.blob); const c = document.createElement('canvas'); c.width = b.width; c.height = b.height; const g = c.getContext('2d'); g.drawImage(b, 0, 0); const d = g.getImageData(b.width / 2 - 40, b.height / 2 - 40, 1, 1).data; const e = g.getImageData(4, 4, 1, 1).data; return JSON.stringify({ size: [b.width, b.height], nearCentre: [...d], corner: [...e] }); })()`));
  // 擦除确实生效: 只留中间一张, 擦一道, 导出后那里应当透明
  await t.ev(`document.getElementById('btnCloseExp').click(); __stitch.S.photos[0].visible = false; __stitch.S.photos[2].visible = false; __stitch.S.exp.size = 2048; __stitch.S.exp.lines = false; __stitch.doExport(); 1`);
  await t.sleep(5000);
  console.log('erase check:', await t.ev(`(async () => { const b = await createImageBitmap(__stitch.exported.blob); const c = document.createElement('canvas'); c.width = b.width; c.height = b.height; const g = c.getContext('2d'); g.drawImage(b, 0, 0); const k = b.width / __stitch.panoMap().K * (__stitch.panoMap().K / (b.width / 2)) ; const sc = (b.width) / (document.getElementById('plot').getBoundingClientRect().width - 52); const fr = 0; const at = (dx, dy) => [...g.getImageData(Math.round(b.width / 2 + dx), Math.round(b.height / 2 + dy), 1, 1).data]; return JSON.stringify({ erased: at(0, 50 * b.width / 942), kept: at(0, -120) }); })()`));
  await t.ev(`__stitch.S.photos[0].visible = true; __stitch.S.photos[2].visible = true; __stitch.refresh(); 1`);
  await t.ev(`document.getElementById('btnCloseExp').click(); document.getElementById('selLang').value = 'zh-CN'; document.getElementById('selLang').dispatchEvent(new Event('change')); 1`); await t.sleep(400);
  await t.shot(out('10-zh-pano'));
  await t.ev(`__stitch.setMode('align'); 1`); await t.sleep(300); await t.shot(out('11-zh-align-placed'));
  await t.ev(`document.getElementById('btnHelp').click(); 1`); await t.sleep(300); await t.shot(out('12-zh-help'));
  // 真实照片: 走文件读取、EXIF、缩图这条路
  if (process.env.REAL_PHOTOS) {
    await t.ev(`localStorage.clear(); localStorage.setItem('ice-halo-image-stitching.lang', 'en'); location.hash = '#fresh,notour'; location.reload(); 1`); await t.sleep(1500);
    await t.files('#fileIn', process.env.REAL_PHOTOS.split(';'));
    await t.sleep(9000);
    console.log('real photos:', await t.ev(`JSON.stringify(__stitch.S.photos.map(p => ({ name: p.name, size: [p.ow, p.oh], work: [p.w, p.h], fov: +p.fov.toFixed(1), src: p.fovSrc, f35: p.f35, sun: p.sunCalc })))`));
    await t.shot(out('13-real-photo'));
  }
}
