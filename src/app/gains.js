// 自动曝光匹配: 比较照片两两重叠处的亮度, 给每张照片解一个增益 (Brown & Lowe 2007 的增益补偿).
//   只看重叠区, 不看整张的平均亮度 — 含太阳的那张本来就该更亮, 不能被拉暗.
//   亮度用缩略图 (线性光); 过曝和太暗的像素不参与.

import { photoMap, unproject, project } from './geom.js';

const SIGMA_N = 0.03, SIGMA_G = 0.3;

/** photos: [{ w, h, lens, fov, az, el, roll, lum: { w, h, data: Float32Array } }] → 每张的增益 */
export function computeGains(photos) {
  const n = photos.length, g = new Array(n).fill(1);
  if (n < 2) return g;
  const maps = photos.map(photoMap);
  const A = Array.from({ length: n }, () => new Float64Array(n)), b = new Float64Array(n);
  let pairs = 0;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const Pi = photos[i], Pj = photos[j], Li = Pi.lum, Lj = Pj.lum;
      if (!Li || !Lj) continue;
      const sxi = Pi.w / Li.w, syi = Pi.h / Li.h, sxj = Lj.w / Pj.w, syj = Lj.h / Pj.h;
      let si = 0, sj = 0, cnt = 0;
      for (let y = 1; y < Li.h - 1; y += 2)
        for (let x = 1; x < Li.w - 1; x += 2) {
          const d = unproject((x + 0.5) * sxi, (y + 0.5) * syi, maps[i]);
          if (!d) continue;
          const q = project(d, maps[j]);
          if (!q || q[0] < 0 || q[1] < 0 || q[0] >= Pj.w || q[1] >= Pj.h) continue;
          const a = Li.data[y * Li.w + x], c = Lj.data[Math.min(Lj.h - 1, Math.floor(q[1] * syj)) * Lj.w + Math.min(Lj.w - 1, Math.floor(q[0] * sxj))];
          if (a > 0.85 || c > 0.85 || a < 0.01 || c < 0.01) continue;
          si += a; sj += c; cnt++;
        }
      if (cnt < 30) continue;
      const Ii = si / cnt, Ij = sj / cnt, N = cnt, n2 = 1 / (SIGMA_N * SIGMA_N), g2 = 1 / (SIGMA_G * SIGMA_G);
      A[i][i] += N * (Ii * Ii * n2 + g2); A[j][j] += N * (Ij * Ij * n2 + g2);
      A[i][j] -= N * Ii * Ij * n2; A[j][i] -= N * Ii * Ij * n2;
      b[i] += N * g2; b[j] += N * g2;
      pairs++;
    }
  if (!pairs) return g;
  for (let i = 0; i < n; i++) if (A[i][i] === 0) { A[i][i] = 1; b[i] = 1; }     // 不和别人重叠的照片: 增益 1
  // 高斯消元 (列主元)
  for (let k = 0; k < n; k++) {
    let p = k;
    for (let r = k + 1; r < n; r++) if (Math.abs(A[r][k]) > Math.abs(A[p][k])) p = r;
    if (Math.abs(A[p][k]) < 1e-12) return g;
    [A[k], A[p]] = [A[p], A[k]]; [b[k], b[p]] = [b[p], b[k]];
    for (let r = k + 1; r < n; r++) {
      const f = A[r][k] / A[k][k];
      if (!f) continue;
      for (let c = k; c < n; c++) A[r][c] -= f * A[k][c];
      b[r] -= f * b[k];
    }
  }
  for (let k = n - 1; k >= 0; k--) {
    let s = b[k];
    for (let c = k + 1; c < n; c++) s -= A[k][c] * g[c];
    g[k] = s / A[k][k];
  }
  return g.map(v => (Number.isFinite(v) ? Math.max(0.35, Math.min(2.8, v)) : 1));
}

/** 缩略图的线性亮度 (给 computeGains 用). imageData: RGBA 8 位 */
export function luminanceOf(imageData) {
  const { width: w, height: h, data } = imageData, out = new Float32Array(w * h);
  const lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) lut[i] = lin(i);
  for (let i = 0; i < w * h; i++) out[i] = 0.2126 * lut[data[4 * i]] + 0.7152 * lut[data[4 * i + 1]] + 0.0722 * lut[data[4 * i + 2]];
  return { w, h, data: out };
}
