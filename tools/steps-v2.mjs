// 第二版功能的浏览器测试: node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-v2.mjs
// 拖动语义 (太阳没锁: 左右移动 + 上下太阳高度; 锁了: 移动; 左右键一起: 移动), 左键 + 滚轮改视场, 屏幕方式,
// 已放上的照片拖不动但有提示, 回车不会一次放两张, 新的辅助线, 视频拆帧, 教程走一遍.
const out = n => `tools/shots/v2-${n}.png`;
let bad = 0;
const ok = (name, cond, info = '') => { if (!cond) bad++; console.log(`${cond ? 'ok ' : 'BAD'} ${name}${info ? '  ' + info : ''}`); };

export default async function (t) {
  await t.ev(`localStorage.clear(); localStorage.setItem('ice-halo-image-stitching.lang', 'en'); location.hash = '#fresh,notour'; location.reload(); 1`); await t.sleep(1500);
  await t.ev(`__stitch.addSamples(); 1`); await t.sleep(5000);
  const st = () => t.ev(`JSON.stringify((() => { const s = __stitch.S, P = s.photos[s.cur]; return { cur: s.cur, sun: s.sun.alt, locked: s.sun.locked, az: +P.az.toFixed(3), el: +P.el.toFixed(3), roll: +P.roll.toFixed(3), fov: +P.fov.toFixed(3), zoom: +s.zoom.toFixed(3), placed: s.photos.map(p => p.placed) }; })())`).then(JSON.parse);
  const plot = JSON.parse(await t.ev(`JSON.stringify((() => { const r = document.getElementById('plot').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })())`));
  const cx = plot[0] + plot[2] / 2, cy = plot[1] + plot[3] / 2;
  const mouse = (type, x, y, button, buttons) => t.raw('Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount: 1 });
  const wheel = (x, y, dy, buttons = 0, modifiers = 0) => t.raw('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy, buttons, modifiers });

  // 1) 太阳没锁: 左键横拖 = 方位, 纵拖 = 太阳高度 (相机仰角不变)
  let s0 = await st();
  await t.drag(cx, cy, cx + 80, cy, 'left', 10); let s1 = await st();
  ok('unlocked left drag sideways moves azimuth, not elevation', Math.abs(s1.az - s0.az) > 3 && Math.abs(s1.el - s0.el) < 1e-6 && Math.abs(s1.sun - s0.sun) < 1e-6, JSON.stringify([s0.az, s1.az, s1.el, s1.sun]));
  await t.drag(cx, cy, cx, cy + 60, 'left', 10); let s2 = await st();
  ok('unlocked left drag down lowers the sun, camera elevation unchanged', s2.sun < s1.sun - 2 && Math.abs(s2.el - s1.el) < 1e-6, JSON.stringify([s1.sun, s2.sun, s2.el]));
  // 2) 左右键一起拖 = 移动 (仰角变, 太阳不变)
  await mouse('mouseMoved', cx, cy, 'none', 0); await mouse('mousePressed', cx, cy, 'left', 1); await mouse('mousePressed', cx, cy, 'right', 3);
  for (let i = 1; i <= 10; i++) await mouse('mouseMoved', cx, cy + 6 * i, 'left', 3);
  await mouse('mouseReleased', cx, cy + 60, 'right', 1); await mouse('mouseReleased', cx, cy + 60, 'left', 0); await t.sleep(200);
  let s3 = await st();
  ok('left+right drag moves the camera, not the sun', Math.abs(s3.el - s2.el) > 2 && Math.abs(s3.sun - s2.sun) < 1e-6, JSON.stringify([s2.el, s3.el, s3.sun]));
  // 3) 左键按住 + 滚轮 = 视场; 只滚 = 放大
  await mouse('mousePressed', cx, cy, 'left', 1);
  await wheel(cx, cy, -300, 1); await t.sleep(120);
  await mouse('mouseReleased', cx, cy, 'left', 0);
  let s4 = await st();
  ok('left button + wheel changes the field of view', s4.fov < s3.fov * 0.95 && s4.zoom === s3.zoom, JSON.stringify([s3.fov, s4.fov, s4.zoom]));
  await wheel(cx, cy, -300); await t.sleep(120); let s5 = await st();
  ok('wheel alone zooms, field of view unchanged', s5.zoom > s4.zoom && s5.fov === s4.fov, JSON.stringify([s5.zoom, s5.fov]));
  await t.ev(`__stitch.S.zoom = 1; __stitch.S.panX = __stitch.S.panY = 0; 1`);
  // 4) 屏幕方式: 抓住的天空点跟着鼠标走
  await t.ev(`document.querySelector('#moveSeg [data-v="screen"]').click(); __stitch.S.sun.locked = true; __stitch.refresh(); 1`); await t.sleep(200);
  const grab = await t.ev(`JSON.stringify((() => { const M = __stitch.curMap(); return [M.cx + 120, M.cy - 90]; })())`).then(JSON.parse);
  const before = await t.ev(`JSON.stringify((() => { const M = __stitch.curMap(); const B = M.B, dx = ${grab[0]} - M.cx, dy = M.cy - ${grab[1]}, r = Math.hypot(dx, dy), th = Math.atan(r / M.K), s = Math.sin(th); return [B.r[0]*s*dx/r + B.u[0]*s*dy/r + B.f[0]*Math.cos(th), B.r[1]*s*dx/r + B.u[1]*s*dy/r + B.f[1]*Math.cos(th), B.r[2]*s*dx/r + B.u[2]*s*dy/r + B.f[2]*Math.cos(th)]; })())`).then(JSON.parse);
  await t.drag(plot[0] + grab[0], plot[1] + grab[1], plot[0] + grab[0] - 150, plot[1] + grab[1] + 70, 'left', 14);
  const landed = await t.ev(`JSON.stringify((() => { const M = __stitch.curMap(), d = ${JSON.stringify(before)}, B = M.B; const x = d[0]*B.r[0]+d[1]*B.r[1]+d[2]*B.r[2], y = d[0]*B.u[0]+d[1]*B.u[1]+d[2]*B.u[2], z = d[0]*B.f[0]+d[1]*B.f[1]+d[2]*B.f[2]; return [M.cx + M.K * x / z, M.cy - M.K * y / z]; })())`).then(JSON.parse);
  ok('screen mode: grabbed sky point ends under the pointer', Math.hypot(landed[0] - (grab[0] - 150), landed[1] - (grab[1] + 70)) < 0.5, JSON.stringify(landed.map(v => +v.toFixed(2))));
  await t.ev(`document.querySelector('#moveSeg [data-v="sky"]').click(); __stitch.S.sun.locked = false; __stitch.S.sun.alt = 24; Object.assign(__stitch.S.photos[0], { az: -31, el: 21.5, roll: 1.8 }); __stitch.refresh(); 1`);
  // 5) 回车: 焦点在「放上天球」按钮上也只放一张
  await t.ev(`document.getElementById('btnPlace').focus(); 1`);
  await t.raw('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: String.fromCharCode(13) });
  await t.raw('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await t.sleep(400);
  let s6 = await st();
  ok('Enter with the Place button focused places exactly one photo', s6.placed.filter(Boolean).length === 1 && s6.locked, JSON.stringify(s6.placed));
  // 6) 已放上的照片: 拖不动, 按钮闪, 按「调整这张照片」后能拖
  await t.ev(`__stitch.S.cur = 0; __stitch.refresh(); 1`); await t.sleep(200);
  const p0 = await st();
  await t.drag(cx, cy, cx + 90, cy, 'left', 8);
  const p1 = await st(), nudged = await t.ev(`document.getElementById('actions').classList.contains('nudge')`);
  ok('placed photo: drag is refused and the Adjust button pulses', p1.az === p0.az && nudged, JSON.stringify([p0.az, p1.az, nudged]));
  await t.shot(out('01-placed-banner'));
  await t.ev(`document.getElementById('btnUnplace').click(); 1`); await t.sleep(200);
  await t.drag(cx, cy, cx + 90, cy, 'left', 8);
  const p2 = await st();
  ok('after Adjust this photo, dragging works again', !p2.placed[0] && Math.abs(p2.az - p1.az) > 3, JSON.stringify([p1.az, p2.az]));
  // 7) 全景里「调整对齐」直接解锁并回到对齐
  await t.ev(`Object.assign(__stitch.S.photos[0], { az: -31, el: 21.5, roll: 1.8 }); __stitch.S.cur = 0; __stitch.place(); Object.assign(__stitch.S.photos[1], { az: 1.5, el: 24.5, roll: -1.2 }); __stitch.S.cur = 1; __stitch.place(); Object.assign(__stitch.S.photos[2], { az: 33, el: 19.5, roll: 2.4 }); __stitch.S.cur = 2; __stitch.place(); 1`); await t.sleep(400);
  await t.ev(`__stitch.S.cur = 1; document.getElementById('step4').classList.add('open'); __stitch.refresh(); 1`); await t.sleep(200);
  await t.ev(`document.getElementById('btnRealign').click(); 1`); await t.sleep(300);
  const r1 = await st(), mode = await t.ev(`__stitch.S.mode`);
  ok('Adjust alignment (panorama) unlocks that photo in the align view', mode === 'align' && r1.cur === 1 && !r1.placed[1], JSON.stringify([mode, r1.cur, r1.placed]));
  await t.ev(`__stitch.place(); 1`); await t.sleep(300);
  // 8) 新辅助线
  await t.ev(`const G = __stitch.S.guides; Object.assign(G.on, { subparhelia: true, sub120: true, subphc: true, p120: true }); for (const k of ['helic', 'subhelic', 'subanthelic', 'tricker', 'tape14', 'tape15', 'tape41', 'tape51']) G.arcs[k] = true; document.getElementById('moreGuides').open = true; __stitch.preset('equi'); __stitch.refresh(); 1`);
  await t.ev(`document.querySelector('#arcChips2 .gchip').click(); document.querySelector('#arcChips2 .gchip').click(); 1`);
  await t.sleep(4000);
  const arcs = JSON.parse(await t.ev(`JSON.stringify(Object.fromEntries(Object.keys(__stitch.S.guides.arcs).filter(k => __stitch.S.guides.arcs[k]).map(k => { const l = __stitch.arcLines(k); return [k, l ? l.length : null]; })))`));
  ok('new arcs computed (helic, subhelic, subanthelic, Tricker, Tape)', ['helic', 'subhelic', 'subanthelic', 'tricker', 'tape15', 'tape41', 'tape51'].every(k => arcs[k] > 0), JSON.stringify(arcs));
  ok('Tape 1-4 at 24° marked as not forming', await t.ev(`document.querySelector('[data-id="tape14"]').classList.contains('none')`));
  await t.shot(out('02-new-arcs-equirect'));
  await t.ev(`document.getElementById('selLang').value = 'zh-CN'; document.getElementById('selLang').dispatchEvent(new Event('change')); 1`); await t.sleep(300);
  await t.ev(`document.getElementById('step1').classList.add('open'); __stitch.setMode('align'); document.getElementById('moreGuides').open = true; 1`); await t.sleep(300);
  console.log('zh names:', await t.ev(`[...document.querySelectorAll('#guideChips2 .gchip span, #arcChips2 .gchip span')].map(e => e.textContent).join(' | ')`));
  await t.shot(out('03-zh-more-guides'));
  await t.ev(`document.getElementById('selLang').value = 'en'; document.getElementById('selLang').dispatchEvent(new Event('change')); 1`);

  // 9) 视频拆帧: 在页面里录一段 WebM, 交给拆帧工具
  const made = await t.ev(`(async () => {
    const c = document.createElement('canvas'); c.width = 640; c.height = 360; const g = c.getContext('2d');
    const rec = new MediaRecorder(c.captureStream(30), { mimeType: 'video/webm' }), parts = [];
    rec.ondataavailable = e => parts.push(e.data);
    rec.start(100);
    const t0 = performance.now();
    await new Promise(res => { const step = () => { const s = (performance.now() - t0) / 1000; g.fillStyle = 'hsl(' + (s * 90) + ',60%,50%)'; g.fillRect(0, 0, 640, 360); g.fillStyle = '#fff'; g.font = '80px sans-serif'; g.fillText(s.toFixed(1), 200, 200); if (s < 3.2) requestAnimationFrame(step); else res(); }; step(); });
    rec.stop(); await new Promise(r => rec.onstop = r);
    window.__testVideo = new File(parts, 'halo-test.webm', { type: 'video/webm' });
    return window.__testVideo.size;
  })()`);
  ok('test video recorded', made > 1000, made + ' bytes');
  await t.ev(`__stitch.video.open(window.__testVideo); 1`); await t.sleep(2500);
  // MediaRecorder 的 WebM 时长常是 Infinity: 拆帧工具应当仍能工作或给出提示
  const vmeta = await t.ev(`JSON.stringify({ dur: document.getElementById('vidEl').duration, meta: document.getElementById('vidMeta').textContent, count: document.getElementById('vidCount').textContent, add: !document.getElementById('btnVidAdd').disabled })`);
  console.log('video meta:', vmeta);
  await t.shot(out('04-video-dialog'));
  const n0 = await t.ev(`__stitch.S.photos.length`);
  await t.ev(`document.getElementById('btnVidAdd').click(); 1`); await t.sleep(9000);
  const n1 = await t.ev(`__stitch.S.photos.length`);
  ok('video frames added to the stitching', n1 > n0, `${n0} → ${n1}`);
  await t.ev(`delete window.showDirectoryPicker; window.showDirectoryPicker = undefined; __stitch.video.open(); 1`); await t.sleep(500);
  await t.ev(`document.getElementById('btnVidSave').click(); 1`); await t.sleep(9000);
  const dl = await t.ev(`JSON.stringify(window.__lastDownload ? { name: window.__lastDownload.name, size: window.__lastDownload.size } : null)`);
  ok('save to folder falls back to a .zip download', dl !== 'null' && /\.zip"/.test(dl), dl);
  const zipOk = await t.ev(`(async () => { const b = new Uint8Array(await window.__lastDownload.blob.arrayBuffer()); const v = new DataView(b.buffer); const end = b.length - 22; return JSON.stringify({ sig: v.getUint32(0, true).toString(16), endSig: v.getUint32(end, true).toString(16), files: v.getUint16(end + 10, true) }); })()`);
  ok('zip structure is valid', /"sig":"4034b50","endSig":"6054b50"/.test(zipOk), zipOk);
  await t.ev(`__stitch.video.close(); 1`);

  // 10) 教程: 从头走到尾, 能做的步骤点「替我做」
  await t.ev(`localStorage.clear(); localStorage.setItem('ice-halo-image-stitching.lang', 'en'); location.hash = '#fresh,notour'; location.reload(); 1`); await t.sleep(1500);
  await t.ev(`__stitch.tour.open(0); 1`); await t.sleep(400);
  await t.shot(out('05-tour-welcome'));
  const seen = [];
  for (let i = 0; i < 40; i++) {
    const stepId = await t.ev(`__stitch.tour.step`);
    if (!stepId) break;
    seen.push(stepId);
    if (['drag', 'sunclick', 'place', 'presets', 'describe', 'limits'].includes(stepId)) await t.shot(out(`06-tour-${String(seen.length).padStart(2, '0')}-${stepId}`));
    const buttons = await t.ev(`JSON.stringify([...document.querySelectorAll('.tour-btns button')].map(b => b.textContent))`).then(JSON.parse);
    const doIt = buttons.indexOf('Do it for me');
    if (doIt >= 0) { await t.ev(`document.querySelectorAll('.tour-btns button')[${doIt}].click(); 1`); await t.sleep(stepId === 'samples' ? 5000 : stepId === 'export' ? 6000 : 1800); continue; }
    const next = buttons.findIndex(b => b === 'Next' || b === 'Start the tour' || b === 'Finish');
    if (next < 0) { console.log('no next on', stepId, buttons); break; }
    await t.ev(`document.querySelectorAll('.tour-btns button')[${next}].click(); 1`); await t.sleep(700);
  }
  console.log('tour steps visited:', seen.join(' → '));
  ok('tutorial ran to the end', seen.includes('limits') && seen.length >= 20, seen.length + ' steps');
  ok('tutorial left all three samples placed and an export made', await t.ev(`__stitch.S.photos.filter(p => p.sample && p.placed).length === 3 && !!__stitch.exported`));
  console.log(bad ? `\n${bad} FAILED` : '\nall v2 checks passed');
}
