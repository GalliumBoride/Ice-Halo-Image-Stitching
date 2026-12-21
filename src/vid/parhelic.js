// 幻日环上的点和太阳等高。先在拼好的天空上找到这一圈，再回到每一帧验证亮带，避免近景视差把天空拉歪。
import { D2R, dirAE } from '../app/geom.js';
import { pixFn } from './anchor.js';
import { mv, mul, tr } from './rot.js';

/** 在原图上沿高度方向量亮带的中线。用相邻五个方位的中位数，忽略电线、压缩噪声和过曝。 */
function ridge(rgb, w, h, skip, pix, pose, az, alt, range) {
  const step = 0.25, side = 6, half = range / step + side + 2, p = new Float64Array(2 * half + 1);
  const xy = [], col = [];
  for (let i = -half; i <= half; i++) {
    col.length = 0;
    for (let j = -2; j <= 2; j++) {
      if (!pix(mv(pose, dirAE(az + j * 0.8, alt + i * step)), xy)) continue;
      const x = Math.floor(xy[0] - 0.5), y = Math.floor(xy[1] - 0.5), k = y * w + x;
      if (x < 1 || y < 1 || x >= w - 2 || y >= h - 2 || (skip && (skip[k] || skip[k + 1] || skip[k + w] || skip[k + w + 1]))) continue;
      const dx = xy[0] - 0.5 - x, dy = xy[1] - 0.5 - y;
      const v = (1 - dy) * ((1 - dx) * lum(rgb, k) + dx * lum(rgb, k + 1)) +
                dy * ((1 - dx) * lum(rgb, k + w) + dx * lum(rgb, k + w + 1));
      if (v > 45 && v < 248) col.push(v);
    }
    p[i + half] = col.length < 3 ? NaN : col.sort((a, b) => a - b)[col.length >> 1];
  }
  const mean = i => (p[i - 1] + 2 * p[i] + p[i + 1]) / 4;
  const contrast = i => mean(i) - (mean(i - side) + mean(i + side)) / 2;
  let peak = -1, best = 0;
  for (let i = side + 2; i < p.length - side - 2; i++) {
    const c = contrast(i), v = mean(i);
    if (!(c > Math.max(2, v * 0.015) && v > Math.max(mean(i - side), mean(i + side)) + 0.25 * c)) continue;
    if (!(c >= contrast(i - 1) && c >= contrast(i + 1))) continue;
    const score = Math.min(c, 12) / (1 + ((i - half) * step / 2) ** 2);
    if (score > best) { peak = i; best = score; }
  }
  if (peak < 0) return null;
  const a = contrast(peak - 1), b = contrast(peak), c = contrast(peak + 1);
  const offset = step * (peak - half + (a - c) / (2 * (2 * b - a - c) + 1e-9));
  return { az, offset, contrast: b };
}

const lum = (rgb, k) => (rgb[3 * k] + 2 * rgb[3 * k + 1] + rgb[3 * k + 2]) / 4;

/** 只有在多个相邻方位上都量到同一条弧，才给这一帧加高度约束。绕天顶转了多少仍由配准决定。 */
export function parhelicUnary(B, cam, C, comp, shot) {
  const { zen, W } = shot, pc = zen.detail.parhelic, unary = [];
  if (zen.how.rho !== 'parhelic' || !pc || pc.support < 50 || Math.abs(pc.h - zen.h) > 1.5) return unary;
  const pix = pixFn(cam, B.w, B.h), ang = (90 - zen.h) * D2R, xy = [];
  let count = 0;
  for (let k = 0; k < C.length; k++) {
    if (!C[k] || comp[k] !== shot.comp) continue;
    const pose = mul(C[k], tr(W)), rgb = B.rgb(k), pts = [];
    for (let az = -180; az < 180; az += 5) {
      if (Math.abs(az) < 15 || !pix(mv(pose, dirAE(az, zen.h)), xy) ||
          xy[0] < 0 || xy[0] > B.w || xy[1] < 0 || xy[1] > B.h) continue;
      const q = ridge(rgb, B.w, B.h, B.skip, pix, pose, az, zen.h, 6);
      if (q) pts.push(q);
    }
    // 支持必须来自相邻方位，不能只看几处孤立亮点。环被遮住的帧交给帧间配准。
    const arc = pts.filter(q => pts.some(p => p !== q && Math.abs(p.offset - q.offset) < 0.65 &&
      Math.min(Math.abs(p.az - q.az), 360 - Math.abs(p.az - q.az)) <= 5));
    if (arc.length < 4) continue;
    count++;
    for (const q of arc) {
      const v = mv(pose, dirAE(q.az, zen.h + q.offset));
      unary.push({ k, v, S: zen.Z, ang, sigma: D2R * (q.contrast >= 5 ? 0.16 : 0.28) });
    }
  }
  return count >= 4 && unary.length >= 30 ? unary : [];
}
