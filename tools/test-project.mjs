// 项目里的辅助线快照、原图坐标、视频来源和定位依据。无需 DOM 和素材。
import assert from 'node:assert/strict';
import { guideSnapshot, photoRecord, projectData, recordRegistration } from '../src/app/project.js';
import { scaleOfFov } from '../src/app/geom.js';

const G = {
  show: true, radii: [22, 23.5], on: { sun: true, alt: true, phc: false },
  altVals: [30], azVals: [120], arcs: { tangent: true, cha: true, cza: false },
  custom: [{ id: 'c1', mode: 'parry', path: '3-1-5-7', complete: true }, { id: 'c2', on: false }],
};
const guides = guideSnapshot({ guides: G, aids: { peek: true } }, [['sun'], ['phc'], ['alt']],
  [['tangent'], ['cha'], ['cza']], id => ({ tangent: [[]], cha: [] })[id], ['22°', '23.5°']);
G.radii.pop(); G.altVals[0] = -30; G.custom[0].path = '3-5'; G.on.phc = true;
assert.equal(guides.shown, false);
assert.deepEqual(guides.on, ['sun', 'alt']);
assert.deepEqual(guides.radii, [22, 23.5]);
assert.deepEqual(guides.altVals, [30]);
assert.deepEqual(guides.azVals, []);
assert.deepEqual(guides.arcs, [{ id: 'tangent', status: 'ready' }, { id: 'cha', status: 'unavailable' }]);
assert.deepEqual(guides.custom, [{ mode: 'parry', path: '3-1-5-7', complete: true, status: 'pending' }]);

const p = {
  name: 'frame.jpg', w: 320, h: 180, ow: 8000, oh: 4500, placed: true, visible: false,
  az: 0, el: 20, roll: 0, lens: 'linear', scale: 1, placement: { method: 'anchor', sunAlt: 19, guides },
  autoPose: { az: 0, el: 20, roll: -5 }, frame: { videoId: 'v', index: 0, trackingIndex: 0, timeSec: 0.123 },
  masked: true, mask: { canvas: { toDataURL: () => 'png-mask' } }, vk: 0,
};
const sky = photoRecord(p, 20, true).sky;
assert.deepEqual(sky.sunPx, [4000, 2250]);
assert.equal(sky.zenithPx, null);
assert.equal(sky.focalPx, 4000);
assert.equal(sky.horizontalFov, 90);
assert.ok(Math.abs(sky.rotationFromAutoDeg - 5) < 1e-10);
assert.ok(sky.cornersAzEl[0][0] < 0 && sky.cornersAzEl[1][0] > 0 && sky.cornersAzEl[2][1] < 20);
assert.equal(photoRecord(p, 20).sky, undefined);
assert.equal(photoRecord(p, 20).mask, undefined);
const fish = photoRecord({ ...p, el: 90, lens: 'equalarea', scale: scaleOfFov('equalarea', 180) * 16 / 9 }, 20, true);
assert.equal(fish.fov, null);
assert.ok(Math.abs(fish.sky.verticalFov - 180) < 1e-10);
assert.deepEqual(fish.sky.zenithPx, [4000, 2250]);
assert.deepEqual(fish.sky.cornersAzEl, Array(4).fill(null));

// 对称轴可用，幻日环候选不可靠。另一段未定位。随后改镜头重算，第一次估计仍然可查。
const v = { id: 'v', name: 'sky.mp4' };
const g = {
  video: v, photos: [p], comp: [1, 1, 2], links: [{ kind: 'adj' }], cuts: [1], cam: { lens: 'linear', scale: 0.9 },
  auto: {
    h: 19.12, conf: 0.5, sunPick: new Map([[1, { pick: 1, byHalo: true }]]),
    shots: [{ comp: 1, prior: { flat: 0.6 }, sun: { frames: 2 }, zen: {
      how: { rho: 'mirror', h: 'level' }, h: 19.12, conf: 0.5, detail: { parhelic: { support: 2 } },
    } }],
  },
};
p.vg = g; // 运行时存在循环引用
recordRegistration(g);
g.auto = null; g.comp = [2, 2, 2]; g.cuts = []; g.cam.scale = 1;
recordRegistration(g);
const todo = { ...p, placed: false, frame: { videoId: 'v', index: 1, trackingIndex: 2, timeSec: 0.523 } };
const doc = JSON.parse(JSON.stringify(projectData({ sun: { alt: 20, locked: true }, photos: [todo, p] },
  { guides: G }, guides, new Map([['v', v], ['old', { id: 'old' }]]))));
assert.equal(doc.videos.length, 1);
assert.deepEqual(doc.analysis.countsByMethod, { unplaced: 1, anchor: 1 });
assert.equal(doc.photos[0].sky, null);
assert.equal(doc.photos[1].mask, 'png-mask');
assert.equal(doc.photos[1].frame.component, 2);
assert.equal(doc.photos[1].frame.autoComponent, 1);
assert.equal(doc.photos[1].placement.sunAlt, 19);
assert.equal(doc.photos[1].sunAlt, 20);
const a = doc.videos[0].automatic;
assert.equal(a.registration.scale, 0.9);
assert.equal(doc.videos[0].registration.scale, 1);
assert.equal(a.shots[0].sunPick.byHalo, true);
assert.equal(a.shots[0].zenith.how.rho, 'mirror');
assert.equal(a.shots[0].zenith.detail.parhelic.support, 2);
assert.equal(a.shots[1].zenith, null);
console.log('all project checks passed');
