// README 用的截图: node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-docs.mjs
const TRUTH = [{ az: -31, el: 21.5, roll: 1.8 }, { az: 1.5, el: 24.5, roll: -1.2 }, { az: 33, el: 19.5, roll: 2.4 }];
export default async function (t) {
  await t.ev(`localStorage.clear(); localStorage.setItem('ice-halo-image-stitching.lang', 'en'); location.hash = '#fresh,notour'; location.reload(); 1`); await t.sleep(1500);
  await t.ev(`__stitch.addSamples(); 1`); await t.sleep(5000);
  await t.ev(`Object.assign(__stitch.S.photos[0], ${JSON.stringify(TRUTH[0])}); __stitch.place(); 1`); await t.sleep(400);
  await t.ev(`Object.assign(__stitch.S.photos[1], { az: -3.2, el: 22.1, roll: 2.6 }); __stitch.refresh(); document.getElementById('toast').hidden = true; 1`); await t.sleep(500);
  await t.shot('docs/screenshot-align.png');
  for (const i of [1, 2]) { await t.ev(`Object.assign(__stitch.S.photos[${i}], ${JSON.stringify(TRUTH[i])}); __stitch.S.cur = ${i}; __stitch.place(); 1`); await t.sleep(300); }
  await t.ev(`__stitch.preset('wide'); for (const id of ['tangent', 'supralateral']) document.querySelector('#arcChips [data-id="' + id + '"]').click(); document.getElementById('toast').hidden = true; 1`); await t.sleep(2500);
  await t.ev(`document.getElementById('toast').hidden = true; 1`);
  await t.shot('docs/screenshot-panorama.png');
  await t.ev(`__stitch.S.exp.size = 2048; __stitch.doExport(); 1`); await t.sleep(6000);
  await t.shot('docs/screenshot-export.png');
}
