// node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-video-switch.mjs
// 两段本机录的短片，覆盖重新打开、同名文件、拖放、失败回退与正在取帧的情况。
import assert from 'node:assert/strict';

export default async function (t) {
  const wait = async expr => {
    for (let i = 0; i < 150; i++) {
      if (await t.ev(expr)) return;
      await t.sleep(100);
    }
    throw new Error('timeout ' + expr);
  };
  await t.ev("location.hash = '#fresh,notour,nofx'; location.reload(); 1");
  await t.sleep(1200);
  await wait('!!window.__stitch');
  await t.ev(`(async () => {
    window.st = __stitch; window.el = id => document.getElementById(id);
    async function clip(width) {
      const c = document.createElement('canvas'); c.width = width; c.height = 144;
      const ctx = c.getContext('2d'), stream = c.captureStream(24), parts = [];
      const rec = new MediaRecorder(stream, { mimeType: 'video/webm' });
      rec.ondataavailable = e => parts.push(e.data); rec.start(100);
      for (let i = 0; i < 36; i++) {
        ctx.fillStyle = 'rgb(' + (50 + i * 5) + ', 80, 110)'; ctx.fillRect(0, 0, width, 144);
        ctx.fillStyle = 'white'; ctx.fillText(String(i), 80 + i, 35);
        await new Promise(r => setTimeout(r, 46));
      }
      rec.stop(); await new Promise(r => rec.onstop = r); stream.getTracks().forEach(track => track.stop());
      return new File(parts, 'case.webm', { type: 'video/webm' });
    }
    window.a = await clip(256); window.b = await clip(320);
    window.bad = new File(['bad'], 'bad.webm', { type: 'video/webm' });
    window.picks = 0;
    el('fileVideo').addEventListener('click', e => { e.preventDefault(); picks++; });
    window.choose = file => {
      const input = el('fileVideo'), dt = new DataTransfer(); dt.items.add(file);
      input.files = dt.files; input.dispatchEvent(new Event('change'));
    };
    window.drop = file => {
      const items = new DataTransfer(); items.items.add(file);
      el('vidEl').dispatchEvent(new DragEvent('drop', { dataTransfer: items, bubbles: true, cancelable: true }));
    };
    window.ready = width => el('vidEl').videoWidth === width && !el('btnVidAdd').disabled;
    window.extract = () => {
      el('vidFrom').value = 0; el('vidTo').value = 0.4; el('vidEvery').value = 0.2;
      el('vidAuto').checked = false; el('vidAuto').dispatchEvent(new Event('change')); el('btnVidAdd').click();
    };
    st.video.open(); el('btnVidPick').click(); choose(a);
  })()`);
  await wait('ready(256)');
  assert.equal(await t.ev("el('btnVidChange').offsetWidth > 0 && !el('fileVideo').value"), true);
  await t.ev(`el('vidFov').value = 60; el('vidDense').checked = true;
    el('btnCloseVid').click(); el('btnVideo').click(); el('btnVidChange').click(); choose(b);`);
  assert.equal(await t.ev('picks'), 2);
  await wait('ready(320)');
  assert.equal(await t.ev("!el('vidFov').value && !el('vidDense').checked && !el('fileVideo').value"), true);
  await t.ev("el('vidPrefix').value = 'edited'; choose(bad)");
  await wait("ready(320) && el('vidNote').textContent.includes('bad.webm')");
  assert.equal(await t.ev("el('vidPrefix').value"), 'edited');
  await t.ev("choose(bad); choose(b); drop(a)");
  await wait('ready(256)');
  assert.equal(await t.ev("el('vidNote').textContent"), '');
  assert.equal(await t.ev("el('vidPrefix').value"), 'case');
  console.log('ok video picker, same filename, failed change, drag and rapid changes');
  assert.equal(await t.ev("extract(); drop(b); st.video.busy && el('btnVidChange').disabled"), true);
  await wait('st.S.photos.length === 3 && !st.video.busy');
  await t.ev("window.original = st.S.photos[0]; window.group = original.vg; st.video.open(); choose(b); st.video.close(); st.video.open()");
  assert.equal(await t.ev('ready(256)'), true);
  await t.ev("drop(b)");
  await wait('ready(320)');
  assert.equal(await t.ev("st.S.photos[0] === original && st.S.photos.length === 3 && original.vg === group && !!group.rgb.length"), true);
  await t.ev("el('vidPrefix').value = 'second'; extract()");
  await wait('st.S.photos.length === 6');
  assert.equal(await t.ev('st.S.photos[3].frame.videoId !== original.frame.videoId && original.ow === 256 && st.S.photos[3].ow === 320'), true);
  assert.equal(t.logs.filter(l => l.startsWith('EXC ')).length, 0);
  console.log('ok busy guard, cancelled replacement, independent video groups and retained tracking');
}
