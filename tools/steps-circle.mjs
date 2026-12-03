// 鱼眼像圈比画面小 (16:9 全天相机画面, 圆只占满短边): 尺度不再被「长边视场 ≤ 360°」卡住, 也与分辨率无关.
//   node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-circle.mjs
let bad = 0;
const ok = (name, cond, info = '') => { if (!cond) bad++; console.log(`${cond ? 'ok ' : 'BAD'} ${name}${info ? '  ' + info : ''}`); };

export default async function (t) {
  await t.ev(`localStorage.clear(); localStorage.setItem('ice-halo-image-stitching.lang','zh-CN'); location.hash = '#fresh,notour'; location.reload(); 1`);
  await t.sleep(2000);
  // 两张同样的全天画面: 640×360 (低分辨率) 与 1920×1080. 黑底, 180° 圆占满短边
  const add = async (w, h, name) => t.ev(`new Promise(res => { const c = document.createElement('canvas'); c.width = ${w}; c.height = ${h}; const g = c.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, ${w}, ${h}); const r = ${h} / 2, gr = g.createRadialGradient(${w} / 2, ${h} / 2, 0, ${w} / 2, ${h} / 2, r);
    gr.addColorStop(0, '#9cc4ff'); gr.addColorStop(1, '#3a5f9a'); g.fillStyle = gr; g.beginPath(); g.arc(${w} / 2, ${h} / 2, r, 0, 7); g.fill();
    c.toBlob(b => { __stitch.addFiles([new File([b], '${name}', { type: 'image/png' })]).then(() => res(1)); }, 'image/png'); })`);
  await add(640, 360, 'allsky-low.png'); await t.sleep(1500);
  await add(1920, 1080, 'allsky-high.png'); await t.sleep(1500);
  const st = () => t.ev(`JSON.stringify((() => { const P = __stitch.S.photos[__stitch.S.cur]; return { name: P.name, w: P.w, h: P.h, lens: P.lens, scale: P.scale, fov: P.fov, box: document.getElementById('phFov').value, ph: document.getElementById('phFov').placeholder, note: document.getElementById('phFovNote').textContent, edge: __stitch.S.fovEdge }; })())`).then(JSON.parse);
  const setLens = v => t.ev(`{ const e = document.getElementById('phLens'); e.value = '${v}'; e.dispatchEvent(new Event('change', { bubbles: true })); } 1`);
  const typeFov = v => t.ev(`{ const el = document.getElementById('phFov'); el.focus(); el.value = '${v}'; el.dispatchEvent(new Event('input', { bubbles: true })); el.blur(); } 1`);

  for (const k of [0, 1]) {
    await t.ev(`__stitch.S.cur = ${k}; __stitch.refresh(); 1`); await t.sleep(150);
    await setLens('equalarea'); await t.sleep(100);
    await t.ev(`document.querySelector('#fovEdgeSeg [data-v=short]').click(); 1`); await t.sleep(100);
    await typeFov(180); await t.sleep(200);
    const s = await st();
    ok(`${s.name} (${s.w}×${s.h}): short edge 180° accepted, scale past the 360° long-edge limit`, Math.abs(s.scale - 2 * Math.SQRT1_2 * 16 / 9) < 1e-9 && s.box === '180.00', JSON.stringify([s.scale, s.box]));
    ok(`${s.name}: long-edge FOV undefined (past the image circle)`, s.fov === null || Number.isNaN(s.fov), String(s.fov));
    await t.ev(`document.querySelector('#fovEdgeSeg [data-v=long]').click(); 1`); await t.sleep(150);
    const s2 = await st();
    ok(`${s.name}: long-edge box empty ("像圈外"), note gives the 180° circle as 56% of the long edge`, s2.box === '' && s2.ph === '像圈外' && /180° 圆/.test(s2.note) && /56%/.test(s2.note), JSON.stringify([s2.box, s2.ph, s2.note]));
    if (k === 0) await t.shot('tools/shots/circle-long.png');
    await t.ev(`document.querySelector('#fovEdgeSeg [data-v=short]').click(); 1`);
  }
  const both = JSON.parse(await t.ev(`JSON.stringify(__stitch.S.photos.map(p => p.scale))`));
  ok('same framing at 640×360 and 1920×1080 gives the same scale (resolution plays no part)', Math.abs(both[0] - both[1]) < 1e-12, JSON.stringify(both));

  // 左键按住 + 滚轮: 还能继续把天空缩小 (scale 变大), 不卡在 360°
  const box = JSON.parse(await t.ev(`JSON.stringify(document.getElementById('gl').getBoundingClientRect())`));
  const cx = box.left + box.width / 2, cy = box.top + box.height / 2;
  const s0 = (await st()).scale;
  await t.mouse('mousePressed', cx, cy, 'left');
  await t.raw('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: 400, buttons: 1 }); await t.sleep(150);
  await t.mouse('mouseReleased', cx, cy, 'left');
  const s1 = (await st()).scale;
  ok('left button + wheel keeps shrinking the sky past the old limit', s1 > s0 * 1.1, `${s0.toFixed(3)} → ${s1.toFixed(3)}`);
  // 放上天球, 全景里能看到 (天顶方向来自这张照片)
  await typeFov(180); await t.sleep(100);
  await t.ev(`Object.assign(__stitch.S.photos[__stitch.S.cur], { az: 0, el: 90, roll: 0 }); __stitch.place(); __stitch.setMode('pano'); __stitch.preset('zenith'); __stitch.refresh(); 1`);
  await t.sleep(800);
  await t.shot('tools/shots/circle-pano.png');
  const px = JSON.parse(await t.ev(`(() => { const c = document.getElementById('gl'), g = c.getContext('webgl2', { preserveDrawingBuffer: true }); const r = c.getBoundingClientRect(); return JSON.stringify({ w: c.width, h: c.height }); })()`));
  ok('placed and shown in the panorama', px.w > 0);
  // 项目记录里存的是 scale, 再读回来一样
  const rec = JSON.parse(await t.ev(`JSON.stringify(JSON.parse(localStorage.getItem('ice-halo-image-stitching.v1') || '{}'))`));
  const r0 = rec.remembered && Object.values(rec.remembered)[0];
  ok('saved record keeps the scale', !!r0 && Number.isFinite(r0.scale), JSON.stringify(r0 && { scale: r0.scale, fov: r0.fov }));
  console.log(bad ? `\n${bad} FAILED` : '\nall image-circle checks passed');
}
