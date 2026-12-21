// node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-guides.mjs
import assert from 'node:assert/strict';

export default async function (t) {
  const check = async (title, expr) => {
    const result = await t.ev(expr);
    assert.ok(result, title);
    console.log('ok', title, result);
  };
  const wait = async expr => {
    for (let i = 0; i < 200; ++i) {
      if (await t.ev(expr)) return;
      await t.sleep(100);
    }
    throw new Error('timeout ' + expr);
  };
  await t.ev("location.hash = '#fresh,notour'; location.reload(); 1");
  await t.sleep(2000);
  await wait('!!window.__stitch');
  await t.ev(`(async () => {
    window.st = __stitch; window.s = st.S; window.el = id => document.getElementById(id);
    const c = new OffscreenCanvas(4608, 1728), g = c.getContext('2d');
    g.fillStyle = '#2468ac'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#ac6824'; g.fillRect(4400, 10, 175, 70);
    await st.addFiles([new File([await c.convertToBlob()], 'test-color.png', { type: 'image/png' })]);
    Object.assign(s.photos[0], { az: 180, el: 20, roll: 0, lens: 'linear', fov: 100 });
    s.sun.alt = 20; s.zoom = 2; s.panX = 41; s.proc.br = true; s.exp.lines = false;
    Object.assign(s.guides, { on: {}, radii: [], arcs: {}, custom: [], opacity: 1 });
    window.add = (path, mode, complete = true) => {
      el('cMode').value = mode; el('cPath').value = path;
      el('cPath').dispatchEvent(new Event('input')); el('cComplete').checked = complete;
      el('cAdd').click();
    };
    el('step1').querySelector('details').open = true;
    st.refresh(); return true;
  })()`);
  await t.sleep(300);
  await check('available before placement', "!el('btnExportTop').disabled && !el('step5').classList.contains('locked') && s.photos[0].w === 4096");
  await t.ev(`add('315673','column'); el('btnExportTop').click(); 1`);
  await wait('!!st.exported');
  await check('unplaced and unchanged', "s.mode === 'align' && !s.photos[0].placed && s.zoom === 2 && s.panX === 41 && s.proc.br");
  await check('source filename and optical parameters', "st.exported.text.includes('test-color.png') && st.exported.text.includes('3-1-5-6-7-3')");
  await t.ev(`window.pixels = async () => {
    const b = await createImageBitmap(st.exported.blob), {width:w, height:h} = b;
    const g = new OffscreenCanvas(w,h).getContext('2d'); g.drawImage(b,0,0); b.close();
    const d = g.getImageData(0,0,w,h).data;
    let changed = 0, color = 0;
    for (let i=0; i<d.length; i+=4) {
      if (d[i+3] && Math.abs(d[i]-d[i+2])>40) color++;
      if (d[i] > 205 && d[i+2] > 210 && d[i+1] < 165) changed++;
    }
    const at = (x,y) => Array.from(d.slice((x+y*w)*4,(x+y*w)*4+4));
    return {w,h,changed,color,corner:at(2,2),mark:at(4500,40)};
  }; 1`);
  const a = await t.ev('pixels()');
  assert.deepEqual([a.w, a.h], [4608, 1728]);
  assert.deepEqual(a.corner, [36, 104, 172, 255]);
  assert.deepEqual(a.mark, [172, 104, 36, 255]);
  assert.ok(a.changed > 1000);
  console.log('ok original pixels', a);
  await t.ev(`el('btnCloseExp').click(); add('8-1-4-6','column'); add('3157','parry');
    add('3→1→5→7','parry',false);
    for (const id of ['trankle','greenler','subanthelic']) document.querySelector('[data-k="a"][data-id="'+id+'"]').click();
    window.lines = i => st.arcLines(s.guides.custom[i].id); 1`);
  await wait("s.guides.custom.every(c=>!!st.arcLines(c.id)) && ['trankle','greenler','subanthelic'].every(id=>!!st.arcLines(id))");
  await check('Parry selection retained', "el('cMode').value === 'parry' && s.guides.custom[2].complete && !s.guides.custom[3].complete");
  await check('same worker curves as presets', `['greenler','trankle','subanthelic'].every((id,i) =>
    lines(i).length && lines(i).length === st.arcLines(id).length && lines(i).every((l,j) => l.every((v,k) => Math.abs(v-st.arcLines(id)[j][k])<1e-5)))`);
  await check('3157 can be isolated', 'lines(3).length > 0 && lines(3).length < lines(2).length');
  await t.ev("s.zoom=1; s.panX=0; st.refresh(); 1");
  await t.shot('tools/shots/guides.png');
  await t.size(390,844);
  await check('mobile width', 'document.documentElement.scrollWidth <= innerWidth');
  await t.shot('tools/shots/guides-phone.png');
  await t.size(1400,860);
  await t.ev(`st.place(); st.setMode('pano'); Object.assign(s.view,{az:180,el:20,roll:0,lens:'linear',fov:90});
    s.exp.size=2048; s.exp.aspect='2:1'; s.proc.br=true; st.refresh(); 1`);
  await t.sleep(400);
  await check('color action visible with B−R', "!el('btnExportColor').hidden && !el('panoExport').hidden");
  await t.ev("el('btnExportColor').click(); 1");
  await wait("!!st.exported && st.exported.name.startsWith('halo-panorama')");
  const b = await t.ev('pixels()');
  assert.ok(b.color > 100000 && b.w === 2048 && b.h === 1024);
  console.log('ok color panorama', b);
  await check('B−R retained', 's.proc.br');
  await t.ev("el('btnCloseExp').click(); location.hash='#notour'; location.reload(); 1");
  await t.sleep(2000);
  await check('saved path selection', '__stitch.S.guides.custom.length===4 && __stitch.S.guides.custom[2].complete && !__stitch.S.guides.custom[3].complete');
  console.log('all browser guide checks passed');
}
