// 同一批合成照片，先手动放好一张，再使用页面上的自动拼接按钮。
import assert from 'node:assert/strict';
import { SAMPLES } from '../src/app/samples.js';

export default async function (t) {
  const wait = async expr => {
    for (let i = 0; i < 600; i++) {
      if (await t.ev(expr)) return;
      await t.sleep(100);
    }
    throw Error('timeout ' + expr);
  };
  await t.ev("location.hash='#fresh,notour,nofx'; location.reload(); 1");
  await t.sleep(1400);
  await wait('!!window.__stitch');
  await t.ev(`(async () => {
    window.app = __stitch; window.s = app.S;
    await app.addSamples(); s.cur = 0;
    Object.assign(s.photos[0], ${JSON.stringify(SAMPLES[0].truth)}); app.place();
  })()`);
  await wait('!btnRefine.hidden');
  assert.equal(await t.ev('s.photos.filter(p=>p.placed).length'), 1);
  await t.ev('btnRefine.click()');
  await wait('!app.auto.running() && !!s.photos[0].placement.fit && !s.photos[0].vg');
  const poses = await t.ev('s.photos.map(({az,el,roll,placed})=>({az,el,roll,placed}))');
  console.log('still photo poses', poses);
  for (const [i, p] of poses.entries()) {
    assert.ok(p.placed);
    for (const field of ['az','el','roll']) assert.ok(Math.abs(p[field] - SAMPLES[i].truth[field]) < 1);
  }
  assert.equal(await t.ev('s.photos.some(p => p.vg || p.frame || p.masked)'), false);
  assert.equal(await t.ev('app.auto.groups.length'), 0);
  await t.ev('s.cur=2;app.unplace();s.photos[2].az+=0.3;app.place();1');
  await wait("!btnRefine.hidden && !app.auto.running()");
  await t.ev('btnRefine.click()');
  await wait('!app.auto.running() && !!s.photos[2].placement.fit && !s.photos[0].vg');
  assert.equal(await t.ev('s.photos.filter(p=>p.placement?.manualPose).length'), 2);
  assert.equal(await t.ev('s.photos.filter(p=>p.placed).length'), 3);
  console.log('ok manual-first stills, joint refit and cleanup');
}
