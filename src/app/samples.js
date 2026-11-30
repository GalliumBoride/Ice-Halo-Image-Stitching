// 示例照片: 三张合成的冰晕照片 (22° 晕、幻日、幻日环、淡淡的 46° 晕), 真实相机已知, 太阳高度 24°.
// 用来让第一次打开的人不用自己的照片也能把流程走一遍, 也用来做自动测试 (对齐到真值后接缝应当连续).

import { basis, dirAE, parhelionDaz, fovFrom35, dot, clamp, D2R, R2D } from './geom.js';

export const SAMPLE_SUN = 24;
const FOV = fovFrom35(26, 4 / 3);
export const SAMPLES = [
  { name: 'sample-left.jpg', truth: { az: -31, el: 21.5, roll: 1.8 }, expo: 1.0, f35: 26 },
  { name: 'sample-centre.jpg', truth: { az: 1.5, el: 24.5, roll: -1.2 }, expo: 0.9, f35: 26 },
  { name: 'sample-right.jpg', truth: { az: 33, el: 19.5, roll: 2.4 }, expo: 0.76, f35: 26 },
];

function hash3(x, y, z) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1440662683);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function vnoise(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), xf = x - xi, yf = y - yi, zf = z - zi;
  const s = t => t * t * (3 - 2 * t), u = s(xf), v = s(yf), w = s(zf), L = (a, b, t) => a + (b - a) * t;
  return L(L(L(hash3(xi, yi, zi), hash3(xi + 1, yi, zi), u), L(hash3(xi, yi + 1, zi), hash3(xi + 1, yi + 1, zi), u), v),
           L(L(hash3(xi, yi, zi + 1), hash3(xi + 1, yi, zi + 1), u), L(hash3(xi, yi + 1, zi + 1), hash3(xi + 1, yi + 1, zi + 1), u), v), w);
}
const gs = (x, s) => Math.exp(-(x / s) * (x / s));

/** 画一张示例照片 → canvas (W × H) */
export function renderSample(sp, W = 1200, H = 900) {
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d'), id = ctx.createImageData(W, H), p = id.data;
  const B = basis(sp.truth), K = (W / 2) / Math.tan(FOV / 2 * D2R), h = SAMPLE_SUN, Sd = dirAE(0, h);
  const dp = parhelionDaz(h), Pl = dirAE(-dp, h), Pr = dirAE(dp, h);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const X = (x + 0.5 - W / 2) / K, Y = (H / 2 - y - 0.5) / K;
      let dx = B.r[0] * X + B.u[0] * Y + B.f[0], dy = B.r[1] * X + B.u[1] * Y + B.f[1], dz = B.r[2] * X + B.u[2] * Y + B.f[2];
      const n = Math.hypot(dx, dy, dz); dx /= n; dy /= n; dz /= n;
      const d = [dx, dy, dz], az = Math.atan2(-dy, dx) * R2D, el = Math.asin(dz) * R2D;
      const psi = Math.acos(clamp(dot(d, Sd), -1, 1)) * R2D;
      const k = Math.pow(Math.max(0, el) / 90, 0.55);
      let r = (184 + (58 - 184) * k) / 255, g = (203 + (104 - 203) * k) / 255, b = (228 + (178 - 228) * k) / 255;
      const veil = 0.07 + 0.16 * (vnoise(dx * 7 + 3, dy * 7, dz * 18) * 0.65 + vnoise(dx * 19, dy * 19 + 5, dz * 40) * 0.35);
      r += veil * 0.9; g += veil * 0.9; b += veil * 0.8;
      const aur = 0.5 * Math.exp(-psi / 4) + 0.22 * Math.exp(-psi / 16);
      r += aur; g += aur; b += aur * 0.9;
      const h22 = psi < 21.84 ? gs(psi - 21.84, 0.3) : gs(psi - 21.84, 1.2), red = gs(psi - 21.6, 0.28);
      const inner = psi < 21.4 && psi > 8 ? -0.05 : 0;
      r += 0.34 * h22 + 0.2 * red + inner; g += 0.31 * h22 + 0.04 * red + inner; b += 0.27 * h22 + inner;
      const h46 = 0.07 * gs(psi - 45.7, 1.3);
      r += h46; g += h46; b += h46 * 0.9;
      if (psi > 4) { const pc = 0.13 * gs(el - h, 0.22); r += pc; g += pc; b += pc; }
      for (const [P, s] of [[Pl, -1], [Pr, 1]]) {
        const dist = Math.acos(clamp(dot(d, P), -1, 1)) * R2D, along = (az - s * dp) * s;
        const spot = 0.95 * gs(dist, 0.55), tail = along > 0 ? 0.3 * gs(el - h, 0.4) * Math.exp(-along / 3.5) : 0;
        const rim = along < 0 ? 0.35 * gs(dist, 0.45) : 0;
        r += spot + tail + rim * 0.5; g += spot * 0.9 + tail; b += spot * 0.75 + tail * 0.9 - rim * 0.2;
      }
      if (psi < 0.27) { r = g = b = 3; } else { const gl = 0.9 * Math.exp(-psi / 0.9); r += gl; g += gl; b += gl * 0.9; }
      const ridge = 1.0 + 0.9 * Math.sin(az * D2R * 3 + 0.5) + 0.55 * Math.sin(az * D2R * 7.3 + 1.3) + 0.35 * Math.sin(az * D2R * 13 + 2);
      if (el < ridge) { const q = 0.14 + 0.05 * vnoise(az * 0.4, el * 2, 1); r = q * 0.9; g = q; b = q * 0.95; }
      const e = sp.expo * (1 - 0.16 * (X * X + Y * Y) / (Math.tan(FOV / 2 * D2R) ** 2)), o = (y * W + x) * 4;
      p[o] = clamp(r * e * 255, 0, 255); p[o + 1] = clamp(g * e * 255, 0, 255); p[o + 2] = clamp(b * e * 255, 0, 255); p[o + 3] = 255;
    }
  ctx.putImageData(id, 0, 0);
  return cv;
}
