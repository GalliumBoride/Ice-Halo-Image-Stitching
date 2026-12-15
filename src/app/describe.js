// 导出时附带的「镜头参数说明」: 给人读的文字, 不是给程序读的参数表.
// 说清楚这张全景图是什么投影、画面里哪儿是太阳和天顶、怎么从像素量角度、怎么在模拟软件里对上它, 以及每张照片是怎么放的.
// 每行不超过约 76 个字符宽, 用记事本或窄窗口看也不会折行错位.

import { LENS, D2R, R2D, viewMap, project, dirAE, wrap180, fovOfScale, f35OfScale } from './geom.js';

/** 照片两条边的视场 (边在像圈之外为 NaN) 和等效焦距 */
function photoLens(p) {
  const ratio = Math.min(p.w, p.h) / Math.max(p.w, p.h);
  return { long: fovOfScale(p.lens, p.scale), short: fovOfScale(p.lens, p.scale * ratio), mm: f35OfScale(p.scale, p.w, p.h) };
}
const mmText = mm => (mm >= 10 ? String(Math.round(mm)) : mm.toFixed(1));

const LENS_NAME = {
  en: { linear: 'rectilinear (ordinary lens, straight lines stay straight)', equidist: 'equidistant fisheye', equalarea: 'equal-area fisheye', stereo: 'stereographic fisheye', ortho: 'orthographic fisheye', equirect: 'equirectangular (longitude–latitude map)' },
  zh: { linear: '线性 (普通镜头, 直线仍是直线)', equidist: '等距鱼眼', equalarea: '等面积鱼眼', stereo: '立体投影鱼眼', ortho: '正交鱼眼', equirect: '等距柱状 (经纬展开图)' },
};
const LENS_SHORT = {
  en: { linear: 'rectilinear', equidist: 'equidistant fisheye', equalarea: 'equal-area fisheye', stereo: 'stereographic fisheye', ortho: 'orthographic fisheye', equirect: 'equirectangular' },
  zh: { linear: '线性', equidist: '等距鱼眼', equalarea: '等面积鱼眼', stereo: '立体投影鱼眼', ortho: '正交鱼眼', equirect: '等距柱状' },
};
const INVERSE = { linear: 'θ = atan(r / f)', equidist: 'θ = r / f', equalarea: 'θ = 2·asin(r / 2f)', stereo: 'θ = 2·atan(r / 2f)', ortho: 'θ = asin(r / f)' };

const f1 = v => v.toFixed(1), f2 = v => v.toFixed(2);
const px = p => `(${Math.round(p[0])}, ${Math.round(p[1])})`;
const inside = (p, W, H) => p && p[0] >= 0 && p[1] >= 0 && p[0] <= W && p[1] <= H;
const wide = s => [...String(s)].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2E7F ? 2 : 1), 0);
const evText = p => { const e = Math.log2(Math.max(1e-6, p.gain)) + (p.ev || 0); return `${e >= 0 ? '+' : '−'}${Math.abs(e).toFixed(2)} EV`; };

/**
 * info = { file, W, H, sunAlt, view: { lens, fov, az, el, roll }, photos: [{ name, lens, fov, w, h, az, el, roll, gain, ev, masked }],
 *          blend, feather, exposure, guides: bool, date: Date,
 *          proc: { usm: { amount (%), radius (度), px } | null, br: 'scr' | 'fixed' | null } }
 * 返回 { text, facts: [[名称, 值], …] }
 */
export function describe(info, lang = 'en') {
  const zh = lang !== 'en', V = info.view, { W, H } = info;
  const M = viewMap(V, [0, 0, W, H]), cx = W / 2, cy = H / 2, eq = V.lens === 'equirect', L = LENS[V.lens], out = [];
  const line = (s = '') => out.push(s);
  const head = s => { line(); line(s); line('-'.repeat(Math.max(8, wide(s)))); };
  const side = az => { const a = wrap180(az); return Math.abs(a) < 0.05 ? (zh ? '正对太阳方位' : "at the sun's azimuth") : zh ? `太阳${a < 0 ? '左' : '右'}侧 ${f1(Math.abs(a))}°` : `${f1(Math.abs(a))}° ${a < 0 ? 'left' : 'right'} of the sun`; };
  const sunP = project(dirAE(0, info.sunAlt), M), zenP = project([0, 0, 1], M), horP = project(dirAE(0, 0), M);
  const where = p => (inside(p, W, H) ? (zh ? `像素 ${px(p)}` : `pixel ${px(p)}`) : p ? (zh ? `画面外 (延伸到像素 ${px(p)})` : `outside the frame (would be pixel ${px(p)})`) : (zh ? '这个投影画不到' : 'not reachable in this projection'));
  const vFov = eq ? H / M.K * R2D : 2 * Math.min(L.gi(H / 2 / M.K) || L.max, L.max) * R2D;
  const dFov = eq ? null : 2 * Math.min(L.gi(Math.hypot(W, H) / 2 / M.K) || L.max, L.max) * R2D;
  const scale = (R2D / M.K).toFixed(4), ppd = f2(M.K * D2R), stamp = info.date.toISOString().slice(0, 16).replace('T', ' ');
  const azWord = `${V.az >= 0 ? '+' : '−'} ${f1(Math.abs(wrap180(V.az)))}°`;
  const rollText = Math.abs(V.roll) < 0.05 ? (zh ? '0° (画面中心处「上」朝天顶)' : '0° (at the centre, "up" points to the zenith)') : (zh ? `景物顺时针转了 ${f1(V.roll)}°` : `scene turned ${f1(V.roll)}° clockwise`);

  if (zh) {
    line('冰晕全景图 · 镜头参数说明');
    line(`${info.file}`);
    line(`${W} × ${H} 像素, 生成于 ${stamp} UTC`);
    head('这张图是什么');
    line(`由 ${info.photos.length} 张照片拼成。每张照片都是靠把理论晕线对上照片里的晕来定位的,`);
    line('所以图里的方向都以太阳为基准:');
    line('  方位 = 沿地平方向离太阳多少度 (太阳左侧为负, 右侧为正)');
    line('  高度 = 离地平线多少度');
    line(`对齐时用的太阳高度: ${f1(info.sunAlt)}°`);
    head('全景图的投影');
    line(`镜头模型: ${LENS_NAME.zh[V.lens]}`);
    if (eq) {
      line('  横向是方位, 纵向是高度, 都是均匀刻度。');
      line(`  每像素 ${scale}° (每度 ${ppd} 像素)`);
      line(`  画面横向跨 ${f1(V.fov)}° 方位, 纵向跨 ${f1(vFov)}° 高度`);
      line(`  画面中心 ${px([cx, cy])}: ${side(V.az)}, 高度 ${f1(V.el)}°`);
    } else {
      line(`  公式: ${L.formula}`);
      line('    θ = 某个方向与「画面中心所对的方向」的夹角');
      line('    r = 它在图上离画面中心多少像素');
      line(`    f = ${f1(M.K)} 像素 (这张图的焦距)`);
      line(`  视场: 左右两边之间 ${f1(V.fov)}°, 上下 ${f1(vFov)}°, 对角 ${f1(dFov)}°`);
      line(`  画面中心 ${px([cx, cy])} 对着: ${side(V.az)}, 高度 ${f1(V.el)}°${V.el > 89.9 ? ' (天顶)' : ''}`);
      line(`  画面旋转: ${rollText}`);
      line(`  中心处的比例: 每像素 ${scale}° (每度 ${ppd} 像素)`);
    }
    head('画面里几个关键位置');
    line(`  太阳:             ${where(sunP)}`);
    line(`  天顶:             ${where(zenP)}`);
    line(`  太阳正下方的地平: ${where(horP)}`);
    head('怎样在图上量角度');
    if (eq) {
      line(`  像素 (x, y) 的方位 = ${f1(V.az)}° + (x − ${f1(cx)}) × ${scale}°`);
      line(`             高度 = ${f1(V.el)}° − (y − ${f1(cy)}) × ${scale}°`);
    } else {
      line(`  1. 量出这个点离画面中心 ${px([cx, cy])} 的像素距离 r。`);
      line(`  2. ${INVERSE[V.lens]}, 其中 f = ${f1(M.K)}。`);
      line('     得到的 θ 就是它离中心方向的角度。');
      line('  3. 两点之间的角度: 分别求出两个方向, 再用球面余弦公式。');
      line('     两点都靠近中心时, 可以直接用上面的「每像素多少度」估算。');
    }
    head('在模拟软件里对上这张图');
    line('(HaloPoint、HaloSim、Lumice 等, 把下面的值填进去)');
    line(`  太阳高度    ${f1(info.sunAlt)}°`);
    line(`  镜头类型    ${LENS_SHORT.zh[V.lens]}`);
    line(`  视场        ${f1(V.fov)}° (横向, 左边到右边)`);
    if (dFov) line(`              软件要对角视场时填 ${f1(dFov)}°`);
    line(`  相机方位    太阳方位 ${azWord}`);
    line(`  相机仰角    ${f1(V.el)}°`);
    if (!eq) line(`  相机旋转    ${f1(V.roll)}° (景物顺时针为正)`);
    line(`  画面尺寸    ${W} × ${H}`);
    head('每张照片是怎么放的');
    info.photos.forEach((p, i) => {
      line(`  ${i + 1}. ${p.name}`);
      const pl = photoLens(p), fz = v => (Number.isFinite(v) ? `${f1(v)}°` : '超出像圈');
      line(`     镜头: ${LENS_SHORT.zh[p.lens]}, 长边视场 ${fz(pl.long)}, 短边视场 ${fz(pl.short)} (约等效 ${mmText(pl.mm)} mm)`);
      line(`     相机对着: ${side(p.az)}, 高度 ${f1(p.el)}°`);
      line(`     旋转 ${f1(p.roll)}°, 亮度 ${evText(p)}${p.masked ? ', 有擦除' : ''}`);
    });
    line();
    line('  长边 / 短边视场: 沿照片较长 / 较短的那条边能看到多少度。「超出像圈」= 这条边伸到了鱼眼成像的圆以外。');
    line('  等效焦距: 换算到 35 mm 全画幅 (对角线 43.3 mm) 的焦距, 对鱼眼也适用。');
    line('  旋转: 正值表示照片里的景物相对水平顺时针歪了这么多度。');
    line('  亮度: 拼接时这张照片被调亮 (+) 或调暗 (−) 了多少档。');
    head('拼接方式');
    line(info.blend === 'feather' ? `  混合: 羽化, 重叠处按离照片边缘的距离加权平均 (过渡宽度 ${Math.round(info.feather * 100)}%)` : '  混合: 覆盖, 列表里靠后的照片盖住靠前的');
    line(`  曝光: ${info.exposure === 'auto' ? '按重叠区域的亮度自动匹配' : '不做自动匹配'}`);
    line(`  白平衡: ${info.wb === 'auto' ? '按重叠区域的颜色自动匹配 (只改偏色, 不改亮度)' : '不做自动匹配'}`);
    if (info.guides) line('  辅助线已画在图上。');
    const P = info.proc || {};
    if (P.usm) line(`  USM 锐化: 强度 ${Math.round(P.usm.amount)}%, 半径 (高斯的 σ) ${P.usm.radius.toFixed(1)}° 天空 (图中心约 ${Math.round(P.usm.px)} 像素)`);
    if (P.br) line(P.br === 'fixed' ? '  B−R (蓝减红): IceHaloStacker 的固定权重, 红 −170%, 绿 +50%, 蓝 +200%; 输出灰度图' : '  B−R (蓝减红): 权重按每一片天空的颜色拟合 (天空颜色回归, Ayatsuka 2024), 窗口约 ±40°; 输出灰度图');
    if (P.usm || P.br) line('  图片处理的顺序同 IceHaloStacker: 先 USM, 再 B−R; 在 sRGB 上做。');
    line();
    line('由 Ice Halo Image Stitching 生成');
    line('https://github.com/GalliumBoride/Ice-Halo-Image-Stitching');
  } else {
    line('Ice halo panorama: what the lens parameters mean');
    line(`${info.file}`);
    line(`${W} × ${H} px, made ${stamp} UTC`);
    head('What this image is');
    line(`${info.photos.length} photo${info.photos.length === 1 ? '' : 's'} stitched together. Each photo was positioned by laying the`);
    line('theoretical halo curves over the halos in it, so every direction here is');
    line('measured from the sun:');
    line('  azimuth   = degrees along the horizon from the sun');
    line('              (left of the sun is negative, right is positive)');
    line('  elevation = degrees above the horizon');
    line(`Sun elevation used for the alignment: ${f1(info.sunAlt)}°`);
    head('Projection of the panorama');
    line(`Lens model: ${LENS_NAME.en[V.lens]}`);
    if (eq) {
      line('  Across is azimuth, down is elevation, both on an even scale.');
      line(`  ${scale}° per pixel (${ppd} pixels per degree)`);
      line(`  The frame spans ${f1(V.fov)}° of azimuth and ${f1(vFov)}° of elevation.`);
      line(`  Image centre ${px([cx, cy])}: ${side(V.az)}, elevation ${f1(V.el)}°`);
    } else {
      line(`  Formula: ${L.formula}`);
      line('    θ = angle between a direction and the direction the image');
      line('        centre looks at');
      line('    r = how many pixels from the image centre it lands');
      line(`    f = ${f1(M.K)} px (the focal length of this image)`);
      line(`  Field of view: ${f1(V.fov)}° left edge to right edge,`);
      line(`                 ${f1(vFov)}° top to bottom, ${f1(dFov)}° corner to corner`);
      line(`  The image centre ${px([cx, cy])} looks ${side(V.az)},`);
      line(`  elevation ${f1(V.el)}°${V.el > 89.9 ? ' (the zenith)' : ''}.`);
      line(`  Image rotation: ${rollText}`);
      line(`  Scale at the centre: ${scale}° per pixel (${ppd} pixels per degree)`);
    }
    head('Where things are in the image');
    line(`  Sun:                    ${where(sunP)}`);
    line(`  Zenith:                 ${where(zenP)}`);
    line(`  Horizon below the sun:  ${where(horP)}`);
    head('How to measure an angle on the image');
    if (eq) {
      line(`  For pixel (x, y):`);
      line(`    azimuth   = ${f1(V.az)}° + (x − ${f1(cx)}) × ${scale}°`);
      line(`    elevation = ${f1(V.el)}° − (y − ${f1(cy)}) × ${scale}°`);
    } else {
      line(`  1. Measure r, the distance in pixels from the image centre ${px([cx, cy])}.`);
      line(`  2. ${INVERSE[V.lens]}, with f = ${f1(M.K)}.`);
      line('     θ is the angle from the centre direction.');
      line('  3. For the angle between two points, get both directions and use');
      line('     the spherical cosine rule. Near the centre, the "degrees per');
      line('     pixel" above is a good estimate.');
    }
    head('To match this image in a halo simulator');
    line('(HaloPoint, HaloSim, Lumice and others: enter these values)');
    line(`  Sun elevation      ${f1(info.sunAlt)}°`);
    line(`  Lens type          ${LENS_SHORT.en[V.lens]}`);
    line(`  Field of view      ${f1(V.fov)}° (horizontal, left edge to right edge)`);
    if (dFov) line(`                     ${f1(dFov)}° if the program asks for the diagonal`);
    line(`  Camera azimuth     sun azimuth ${azWord}`);
    line(`  Camera elevation   ${f1(V.el)}°`);
    if (!eq) line(`  Camera roll        ${f1(V.roll)}° (positive = scene turned clockwise)`);
    line(`  Image size         ${W} × ${H}`);
    head('How each photo was placed');
    info.photos.forEach((p, i) => {
      line(`  ${i + 1}. ${p.name}`);
      const pl = photoLens(p), fz = v => (Number.isFinite(v) ? `${f1(v)}°` : 'past the image circle');
      line(`     lens: ${LENS_SHORT.en[p.lens]}, field of view ${fz(pl.long)} long edge, ${fz(pl.short)} short edge (about ${mmText(pl.mm)} mm equivalent)`);
      line(`     camera aims: ${side(p.az)}, elevation ${f1(p.el)}°`);
      line(`     rotation ${f1(p.roll)}°, brightness ${evText(p)}${p.masked ? ', partly erased' : ''}`);
    });
    line();
    line('  Field of view, long / short edge: the angle seen along the longer /');
    line('  shorter side of the photo. "Past the image circle": that side reaches');
    line('  beyond the round image of a fisheye lens.');
    line('  Equivalent focal length: converted to 35 mm full frame (43.3 mm');
    line('  diagonal); it applies to fisheye lenses too.');
    line('  Rotation: positive means the scene in the photo is tilted that many');
    line('  degrees clockwise from level.');
    line('  Brightness: how many stops the photo was brightened (+) or darkened');
    line('  (−) for the stitch.');
    head('How it was stitched');
    line(info.blend === 'feather' ? `  Blending: feathered. Overlaps are averaged, weighted by distance from\n  each photo's edge (transition width ${Math.round(info.feather * 100)}%).` : '  Blending: overwrite. Later photos in the list cover earlier ones.');
    line(`  Exposure: ${info.exposure === 'auto' ? 'matched automatically from the brightness in the overlaps' : 'no automatic matching'}`);
    line(`  White balance: ${info.wb === 'auto' ? 'matched automatically from the colour in the overlaps (changes the\n  colour cast only, not the brightness)' : 'no automatic matching'}`);
    if (info.guides) line('  The guide lines are drawn on the image.');
    const P = info.proc || {};
    if (P.usm) line(`  USM sharpening: amount ${Math.round(P.usm.amount)} %, radius (the Gaussian's sigma) ${P.usm.radius.toFixed(1)}° of sky\n  (about ${Math.round(P.usm.px)} px at the centre of the image)`);
    if (P.br) line(P.br === 'fixed' ? "  B−R (blue minus red): IceHaloStacker's fixed weights, red −170 %, green +50 %,\n  blue +200 %; a grey image" : '  B−R (blue minus red): weights fitted to the sky part by part (Sky-Color\n  Regression, Ayatsuka 2024), window about ±40°; a grey image');
    if (P.usm || P.br) line('  Processing as IceHaloStacker does it: USM first, then B−R, on the sRGB values.');
    line();
    line('Made with Ice Halo Image Stitching');
    line('https://github.com/GalliumBoride/Ice-Halo-Image-Stitching');
  }

  const facts = zh ? [
    ['投影', `${LENS_SHORT.zh[V.lens]}${eq ? '' : `, ${L.formula}`}`],
    ['视场', eq ? `方位 ${f1(V.fov)}° × 高度 ${f1(vFov)}°` : `横向 ${f1(V.fov)}°, 对角 ${f1(dFov)}°`],
    ['画面中心对着', `${side(V.az)}, 高度 ${f1(V.el)}°`],
    ['太阳', `高度 ${f1(info.sunAlt)}°, ${where(sunP)}`],
    ['中心处比例', `每像素 ${scale}°`],
  ] : [
    ['Projection', `${LENS_SHORT.en[V.lens]}${eq ? '' : `, ${L.formula}`}`],
    ['Field of view', eq ? `${f1(V.fov)}° azimuth × ${f1(vFov)}° elevation` : `${f1(V.fov)}° across, ${f1(dFov)}° diagonal`],
    ['Centre looks', `${side(V.az)}, elevation ${f1(V.el)}°`],
    ['Sun', `elevation ${f1(info.sunAlt)}°, ${where(sunP)}`],
    ['Scale at centre', `${scale}° per pixel`],
  ];
  return { text: out.join('\n') + '\n', facts };
}
