// 几何核心自检: 各镜头正反变换互逆、相机旋转约定、太阳位置.
import { LENS, makeMap, project, unproject, dirAE, aeOf, parhelionDaz, fovFrom35, f35FromFov, aimAt, photoMap, photoPixel, basis, camFromBasis, screenMove, shortFovOf, longFovOf, PHOTO_LENSES, R2D, fovOfScale, scaleOfFov, scaleRange, f35OfScale, scaleOfF35, photoK } from '../src/app/geom.js';
import { sunPosition } from '../src/app/exif.js';

let bad = 0;
const check = (name, got, want, tol) => {
  const ok = Math.abs(got - want) <= tol;
  if (!ok) bad++;
  console.log(`${ok ? 'ok ' : 'BAD'} ${name}: ${got.toFixed(5)} (expect ${want} ± ${tol})`);
};
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

for (const lens of Object.keys(LENS)) {
  const cam = { az: 17, el: 33, roll: -12 }, M = makeMap(lens, cam, 400, 300, lens === 'equirect' ? 300 : 250);
  let worst = 0, n = 0;
  for (let i = 0; i < 2000; i++) {
    const sx = 100 + rnd() * 600, sy = 50 + rnd() * 500, d = unproject(sx, sy, M);
    if (!d) continue;
    const p = project(d, M);
    if (!p) continue;
    n++; worst = Math.max(worst, Math.hypot(p[0] - sx, p[1] - sy));
  }
  check(`round trip ${lens} (${n} pts)`, worst, 0, 1e-9);
}
{ // 画面中心 = 相机指向; 画面正上方 = 高度更大 (roll = 0)
  const cam = { az: 40, el: 25, roll: 0 }, M = makeMap('linear', cam, 0, 0, 500);
  const c = aeOf(unproject(0, 0, M)), up = aeOf(unproject(0, -50, M)), right = aeOf(unproject(50, 0, M));
  check('centre azimuth', c[0], 40, 1e-9);
  check('centre elevation', c[1], 25, 1e-9);
  check('up on screen is higher', up[1] > c[1] ? 1 : 0, 1, 0);
  check('right on screen is larger azimuth', right[0] > c[0] ? 1 : 0, 1, 0);
  const M2 = makeMap('linear', { az: 0, el: 0, roll: 10 }, 0, 0, 100), p = project(dirAE(10, 0), M2);
  check('roll +10: scene turns clockwise (point right of centre moves down)', Math.atan2(p[1], p[0]) * 180 / Math.PI, 10, 1e-6);
}
check('parhelion at horizon', parhelionDaz(0), 21.8393, 1e-3);
check('35 mm to long-edge FOV, 3:2', fovFrom35(24, 1.5), 2 * Math.atan(36 / 48) * 180 / Math.PI, 0.05);
check('FOV and 35 mm are inverse', f35FromFov(fovFrom35(28, 4 / 3), 4 / 3), 28, 1e-9);
{ // aimAt: 把太阳放到指定像素
  const P = { lens: 'linear', fov: 63.4, w: 4000, h: 3000, az: 0, el: 24, roll: 3 };
  const truth = { ...P, az: -30, el: 21 }, px = photoPixel(dirAE(0, 24), truth);
  aimAt(P, dirAE(0, 24), px[0], px[1], c => photoMap({ ...P, ...c }));
  check('aimAt recovers azimuth', P.az, -30, 1e-6);
  check('aimAt recovers elevation', P.el, 21, 1e-6);
}
{ // camFromBasis 是 basis 的反函数; 屏幕方式移动: 抓住的那一点正好落到鼠标处
  let worstB = 0, worstS = 0;
  for (let i = 0; i < 200; i++) {
    const cam = { az: rnd() * 360 - 180, el: rnd() * 170 - 85, roll: rnd() * 360 - 180 }, B = basis(cam), back = camFromBasis({ az: 0 }, B.r, B.u, B.f);
    const d = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
    worstB = Math.max(worstB, d(back.az, cam.az), Math.abs(back.el - cam.el), d(back.roll, cam.roll));
    for (const lens of ['linear', 'equalarea']) {
      const c2 = { ...cam }, M = makeMap(lens, c2, 400, 300, 300), a = [300 + rnd() * 200, 200 + rnd() * 200], b = [a[0] + rnd() * 60 - 30, a[1] + rnd() * 60 - 30];
      const grabbed = unproject(a[0], a[1], M);
      if (!grabbed || !screenMove(c2, a, b, M)) continue;
      const p = project(grabbed, makeMap(lens, c2, 400, 300, 300));
      worstS = Math.max(worstS, Math.hypot(p[0] - b[0], p[1] - b[1]));
    }
  }
  check('camFromBasis inverts basis (deg)', worstB, 0, 1e-9);
  check('screen move: grabbed point lands under the pointer (px)', worstS, 0, 1e-7);
}
{ // 太阳位置
  const a = sunPosition(Date.UTC(2026, 2, 20, 12, 7, 30), 0, 0);
  check('equinox noon at (0, 0): elevation near 90', a.elevation, 90, 0.6);
  const b = sunPosition(Date.UTC(2026, 5, 21, 12, 2, 0), 60, 0);
  check('summer solstice noon at 60N: 90 - 60 + 23.44', b.elevation, 53.44, 0.1);
  const c = sunPosition(Date.UTC(2026, 11, 21, 12, 0, 0), 60, 0);
  check('winter solstice noon at 60N: 6.56 + refraction', c.elevation, 6.56 + 0.13, 0.08);
  check('noon azimuth is south', c.azimuth, 180, 1.5);
}
// 长边 ↔ 短边视场: 24 mm 全画幅 (36 × 24 mm) 长边 73.74°、短边 53.13°; 各镜头来回换算; 照片短边中点确实在短边视场的一半处
check('24 mm full frame: short-edge FOV', shortFovOf('linear', 2 * Math.atan(18 / 24) * R2D, 2 / 3), 2 * Math.atan(12 / 24) * R2D, 1e-9);
for (const lens of PHOTO_LENSES) for (const fov of [30, 90, 150]) {
  if (fov > LENS[lens].fovMax) continue;
  const s = shortFovOf(lens, fov, 0.75);
  check(`${lens} ${fov}° long edge → short → long`, longFovOf(lens, s, 0.75), fov, 1e-9);
  const P = { lens, fov, w: 4000, h: 3000, az: 0, el: 0, roll: 0 }, c = unproject(2000, 1500, photoMap(P)), e = unproject(2000, 0, photoMap(P));
  check(`${lens} ${fov}°: short-edge midpoint is half the short-edge FOV from the centre`, Math.acos(Math.min(1, c[0] * e[0] + c[1] * e[1] + c[2] * e[2])) * R2D, s / 2, 1e-7);
}
check('equal-area 360° long edge, 4:3 → short edge', shortFovOf('equalarea', 360, 0.75), 4 * Math.asin(0.75) * R2D, 1e-9);
check('short edge beyond what the lens can image → NaN', Number.isNaN(longFovOf('equalarea', 300, 0.75)) ? 1 : 0, 1, 0);
// 尺度 scale (长边半长 / 焦距): 不被长边视场的上限卡住. 16:9 全天鱼眼 (等面积, 180° 圆正好占满短边): 长边在像圈外
{
  const s = scaleOfFov('equalarea', 180) / (9 / 16);                    // 短边 180° → 长边端点的 g
  check('16:9 all-sky frame: scale beyond the equal-area limit (g ≤ 2)', s, 2 * Math.sin(Math.PI / 4) * 16 / 9, 1e-12);
  check('16:9 all-sky frame: long edge has no field of view', Number.isNaN(fovOfScale('equalarea', s)) ? 1 : 0, 1, 0);
  check('16:9 all-sky frame: short edge back to 180°', fovOfScale('equalarea', s * 9 / 16), 180, 1e-9);
  check('scale range lets it through', s < scaleRange('equalarea')[1] ? 1 : 0, 1, 0);
  // 照片投影: 短边中点 = 地平 (离中心 90°), 像圈外的角落反投影不出方向
  const P = { lens: 'equalarea', scale: s, w: 1600, h: 900, az: 0, el: 90, roll: 0 }, M = photoMap(P);
  const c = unproject(800, 450, M), e = unproject(800, 0, M);
  check('16:9 all-sky frame: short-edge midpoint is 90° from the centre', Math.acos(Math.min(1, c[0] * e[0] + c[1] * e[1] + c[2] * e[2])) * R2D, 90, 1e-7);
  check('16:9 all-sky frame: a corner outside the circle maps to no direction', unproject(0, 0, M) ? 0 : 1, 1, 0);
  check('photoK uses the scale', photoK(P), 800 / s, 1e-9);
}
// 等效焦距 ↔ scale: 线性镜头下与旧的 35 mm 公式一致; 来回换算
check('35 mm focal length → scale agrees with the rectilinear formula, 3:2', scaleOfF35(24, 3000, 2000), Math.tan(fovFrom35(24, 1.5) / 2 * Math.PI / 180), 1e-12);
check('scale ↔ 35 mm focal length round trip', f35OfScale(scaleOfF35(8, 1600, 900), 1600, 900), 8, 1e-12);
console.log(bad ? `\n${bad} FAILED` : '\nall math checks passed');
process.exit(bad ? 1 : 0);
