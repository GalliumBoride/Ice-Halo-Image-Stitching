// node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-project.mjs
// 在页面内录制短片，实际走拆帧、保存、打开。无需个人素材，也不把下载写进用户的下载目录。
import assert from 'node:assert/strict';

export default async function (t) {
  await t.raw('Page.setDownloadBehavior', { behavior: 'deny' });
  const wait = async expr => {
    for (let i = 0; i < 400; i++) {
      if (await t.ev(expr)) return;
      await t.sleep(100);
    }
    throw new Error('timeout ' + expr);
  };
  await t.ev("location.hash = '#fresh,notour,nofx'; location.reload(); 1");
  await t.sleep(1400);
  await wait('!!window.__stitch');
  await t.ev(`(async () => {
    window.st = __stitch; window.s = st.S; window.el = id => document.getElementById(id);
    window.save = async () => { el('btnSave').click(); return JSON.parse(await __lastDownload.blob.text()); };
    window.openData = async data => {
      const dt = new DataTransfer();
      dt.items.add(new File([JSON.stringify(data)], 'case.json', {type: 'application/json'}));
      el('fileProject').files = dt.files;
      el('fileProject').dispatchEvent(new Event('change'));
      await new Promise(r => setTimeout(r, 150));
    };
    window.removeAll = () => { while (s.photos.length) el('btnRemove').click(); };
    window.note = text => {
      el('phObservation').value = text; el('phObservation').dispatchEvent(new Event('input'));
    };
    await st.addSamples();
    window.srcImage = s.photos[1].keep;
    Object.assign(s.guides, {on:{sun:true, phc:false}, radii:[22], arcs:{tangent:true}});
    st.requestArcs();
    note('上切弧，未见幻日环');
    st.place();
    s.guides.on.phc = true; s.guides.arcs.tangent = false; s.guides.radii.push(46);
    st.place();
    window.doc1 = await save();
  })()`);
  const first = await t.ev('doc1');
  assert.equal(first.version, 2);
  assert.deepEqual(first.photos[0].placement.guides.on, ['sun']);
  assert.deepEqual(first.photos[0].placement.guides.radii, [22]);
  assert.equal(first.photos[0].placement.guides.arcs[0].id, 'tangent');
  assert.ok(first.analysis.selectedGuides.on.includes('phc'));
  assert.equal(first.photos[0].observation, '上切弧，未见幻日环');
  assert.equal(first.photos[1].observation, undefined);
  assert.equal(first.photos[2].sky, null);
  await t.ev(`(async () => {
    removeAll(); await openData(doc1); await st.addSamples(); window.doc2 = await save();
    removeAll();
    const legacy = { app: doc1.app, version: 1, sun: doc1.sun, photos:
      doc1.photos.map(({placement, sky, observation, scale, ...photo}) => photo) };
    await openData(legacy); await st.addSamples(); window.old = await save();
    removeAll();
  })()`);
  const second = await t.ev('doc2');
  assert.deepEqual(second.photos[0].placement, first.photos[0].placement);
  assert.equal(second.photos[0].observation, first.photos[0].observation);
  assert.equal(await t.ev('old.photos[0].placement.method'), 'restored');
  assert.equal(await t.ev('old.photos[0].fov'), first.photos[0].fov);
  console.log('ok manual guide snapshot, notes, v1 and v2 project import');

  await t.ev(`(async () => {
    const c = document.createElement('canvas'); c.width = 320; c.height = 192;
    const ctx = c.getContext('2d'), parts = [], stream = c.captureStream(25);
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm' });
    rec.ondataavailable = e => parts.push(e.data); rec.start(100);
    for (let i = 0; i < 33; i++) {
      ctx.drawImage(srcImage, -i * 2, -48, 384, 288);
      await new Promise(r => setTimeout(r, 45));
    }
    rec.stop(); await new Promise(r => rec.onstop = r); stream.getTracks().forEach(t => t.stop());
    window.clip = new File(parts, 'case.webm', { type: 'video/webm' });
    st.video.open(clip);
    window.extract = (prefix, auto) => {
      el('vidFrom').value = 0.123; el('vidTo').value = 1; el('vidEvery').value = 0.4;
      el('vidPrefix').value = prefix; el('vidAuto').checked = auto;
      el('vidEvery').dispatchEvent(new Event('input')); el('btnVidAdd').click();
    };
  })()`);
  await wait("el('vidMeta').textContent.includes('case.webm') && !el('btnVidAdd').disabled");
  await t.ev("extract('manual', false)");
  await wait('s.photos.length === 3');
  await t.ev(`(async () => {
    s.cur = 1; note('frame 2'); st.place();
    s.photos.reverse(); window.doc3 = await save(); removeAll();
    await openData(doc3); st.video.open(); extract('manual', false);
  })()`);
  await wait('s.photos.length === 3');
  const manual = await t.ev('doc3'), reopened = await t.ev('save()');
  assert.deepEqual(manual.photos.map(p => p.frame.index), [2, 1, 0]);
  assert.equal(manual.videos[0].selection.autoRequested, false);
  assert.equal(manual.videos[0].name, 'case.webm');
  assert.deepEqual(manual.photos.map(p => p.frame.trackingIndex), [4, 2, 0]);
  assert.equal(manual.photos[1].frame.timeSec, 0.523);
  assert.equal(manual.photos[1].frame.videoId, manual.videos[0].id);
  assert.equal(reopened.photos[1].observation, 'frame 2');
  assert.deepEqual(reopened.photos[1].placement, manual.photos[1].placement);
  assert.deepEqual(reopened.photos.map(p => p.placed), [false, true, false]);
  console.log('ok manual video extraction, time and order, re-extraction', reopened.photos.map(p => p.frame.mediaTimeSec));
  assert.equal(await t.ev("!el('btnRefine').hidden && st.auto.canRefine(s.photos[s.cur])"), true);
  await t.ev("el('btnRefine').click()");
  await wait('!st.auto.running()');
  const assisted = await t.ev('save()');
  assert.ok(assisted.photos[1].placement.manualPose && assisted.photos[1].placement.fit);
  assert.ok(assisted.photos.filter(p => p.placed).length >= 2);
  console.log('ok manual-first auto-stitch control and soft placement');

  await t.ev("removeAll(); st.video.open(); extract('auto', true)");
  await wait('s.photos.length === 3 && st.auto.groups.length && !st.auto.running()');
  const automatic = await t.ev('save()');
  const v = automatic.videos[0];
  assert.equal(v.state, 'done');
  assert.ok(v.automatic.shots.length);
  assert.ok(Array.isArray(v.registration.pixelChecks));
  assert.deepEqual(v.registration.pixelChecks, v.automatic.registration.pixelChecks);
  for (const p of automatic.photos) {
    assert.equal(v.tracking.timesSec[p.frame.trackingIndex], p.frame.timeSec);
    assert.equal(p.frame.videoId, v.id);
    assert.equal(p.placement.method, p.placed ? 'auto' : 'unplaced');
    assert.equal(!!p.autoPose, p.placed);
    assert.ok(!p.placement.guides);
  }
  await t.ev(`s.cur = 1; if (s.photos[1].placed) st.unplace(); st.setMode('align');
    s.guides.on.phc = false; s.photos[1].az += 3; s.photos[1].scale *= 1.01; st.place(); 1`);
  await wait('!st.auto.running()');
  const hand = await t.ev('save()');
  assert.equal(hand.photos[1].placement.method, 'anchor');
  assert.ok(!hand.photos[1].placement.guides.on.includes('phc'));
  assert.deepEqual(hand.videos[0].automatic, v.automatic);
  assert.deepEqual(hand.photos[1].autoPose, automatic.photos[1].autoPose);
  assert.equal(hand.videos[0].registration.scale, hand.photos[1].scale);
  assert.ok(Array.isArray(hand.videos[0].registration.pixelChecks));
  const mark = hand.photos[1].placement;
  assert.ok(Number.isFinite(mark.fit.residualDeg) && mark.fit.weight > 0);
  if (automatic.photos[1].placed) assert.ok(Math.abs(mark.manualPose.az - automatic.photos[1].az - 3) < 1e-6);
  for (const p of hand.photos) if (p.placement.method === 'propagated') {
    assert.deepEqual(p.placement.anchorTrackingIndices, [hand.photos[1].frame.trackingIndex]);
  }
  assert.ok(!JSON.stringify(hand).includes('"rgb"'));
  console.log('ok automatic result retained after re-registration', automatic.analysis.countsByMethod, hand.analysis.countsByMethod);
  await t.ev(`(async () => {
    s.cur = 0; st.unplace(); window.partial = await save(); removeAll();
    await openData(partial); st.video.open(); extract('auto', true);
  })()`);
  await wait('s.photos.length === 3 && !st.auto.running()');
  const partial = await t.ev('save()');
  assert.equal(partial.videos[0].state, 'restored');
  assert.deepEqual(partial.videos[0].automatic, v.automatic);
  assert.deepEqual(partial.photos[1].placement, hand.photos[1].placement);
  assert.equal(partial.photos[0].placement.method, 'unplaced');
  assert.equal(partial.photos[0].sky, null);
  assert.equal(await t.ev('s.photos[1].vAnchor'), true);
  console.log('ok restoring a mix of unplaced frames and manual anchors');
  await t.ev(`removeAll(); st.video.open(); s.sun.alt = 14; s.sun.locked = true;
    el('vidFov').value = 180; extract('auto', true);`);
  assert.equal(await t.ev("!st.video.busy && !el('vidFov').validity.valid && el('vidOptions').open"), true);
  await t.ev("el('vidFov').value = 56; el('vidDense').checked = true; extract('auto', true)");
  await wait('s.photos.length === 3 && !st.auto.running()');
  const dense = await t.ev('save()'), dv = dense.videos[0];
  assert.equal(dv.state, 'done');
  assert.equal(dv.selection.fixedFovDeg, 56);
  assert.equal(dv.selection.denseTracking, true);
  assert.ok(dv.tracking.timesSec.length > v.tracking.timesSec.length);
  assert.equal(dv.automatic.fixedSunAlt, 14);
  assert.equal(dv.automatic.calibration, null);
  assert.ok(Math.abs(dv.registration.scale - Math.tan(28 * Math.PI / 180)) < 1e-8);
  assert.deepEqual(dense.photos.map(p => p.frame.timeSec), automatic.photos.map(p => p.frame.timeSec));
  for (const p of dense.photos) {
    assert.equal(dv.tracking.timesSec[p.frame.trackingIndex], p.frame.timeSec);
    assert.ok(Math.abs(p.fov - 56) < 1e-6);
  }
  console.log('ok fixed video FOV, locked sun and extra tracking frames');
  assert.equal(t.logs.filter(l => l.startsWith('EXC ')).length, 0);
  console.log('all browser project checks passed');
}
