// 自动曝光 / 白平衡匹配: 比较照片两两重叠处的亮度和颜色, 给每张照片解一个增益 (Brown & Lowe 2007 的增益补偿).
//   只看重叠区, 不看整张的平均亮度 — 含太阳的那张本来就该更亮, 不能被拉暗.
//   亮度、红、绿、蓝各解一次: 亮度那一份 = 曝光增益; 红绿蓝三份除掉它们共同的明暗后 = 白平衡 (只改颜色, 不改亮度).
//   用缩略图 (线性光); 过曝和太暗的像素不参与.

import { photoMap, unproject, project, basis, photoK, LENS } from './geom.js';

const SIGMA_N = 0.03, SIGMA_G = 0.3;
const WY = [0.2126, 0.7152, 0.0722];

/** 照片中心到画面角的视线夹角 (弧度), 用来快速判断两张照片可不可能重叠 */
function halfDiag(P) {
  const L = LENS[P.lens];
  let a = L.gi(Math.hypot(P.w, P.h) / 2 / photoK(P));
  if (!Number.isFinite(a) || a > L.max) a = L.max;
  return a + 0.03;
}

/** 列主元高斯消元解 A g = b; 奇异时返回 null */
function solve(A, b) {
  const n = b.length, g = new Array(n).fill(1);
  for (let k = 0; k < n; k++) {
    let p = k;
    for (let r = k + 1; r < n; r++) if (Math.abs(A[r][k]) > Math.abs(A[p][k])) p = r;
    if (Math.abs(A[p][k]) < 1e-12) return null;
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
  return g;
}

/**
 * photos: [{ w, h, lens, scale, az, el, roll, lum: { w, h, data, r?, g?, b? } }]
 * → { gains: 每张的曝光增益, tints: 每张的 [红, 绿, 蓝] 白平衡系数 (亮度不变; 缩略图没有颜色时全是 1) }
 */
export function computeMatch(photos) {
  const n = photos.length, gains = new Array(n).fill(1), tints = photos.map(() => [1, 1, 1]);
  if (n < 2) return { gains, tints };
  const maps = photos.map(photoMap), axes = photos.map(p => basis(p).f), half = photos.map(halfDiag);
  const color = photos.every(p => p.lum && p.lum.r);
  const NC = color ? 4 : 1;                                   // 0 亮度, 1–3 红绿蓝
  const A = [], b = [];
  for (let c = 0; c < NC; c++) { A.push(Array.from({ length: n }, () => new Float64Array(n))); b.push(new Float64Array(n)); }
  const n2 = 1 / (SIGMA_N * SIGMA_N), g2 = 1 / (SIGMA_G * SIGMA_G);
  const add = (c, i, j, Ii, Ij, N) => {
    A[c][i][i] += N * (Ii * Ii * n2 + g2); A[c][j][j] += N * (Ij * Ij * n2 + g2);
    A[c][i][j] -= N * Ii * Ij * n2; A[c][j][i] -= N * Ii * Ij * n2;
    b[c][i] += N * g2; b[c][j] += N * g2;
  };
  let pairs = 0, cpairs = 0;
  const si = [0, 0, 0], sj = [0, 0, 0];
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const Pi = photos[i], Pj = photos[j], Li = Pi.lum, Lj = Pj.lum;
      if (!Li || !Lj) continue;
      const ca = axes[i][0] * axes[j][0] + axes[i][1] * axes[j][1] + axes[i][2] * axes[j][2];
      if (half[i] + half[j] < Math.PI && ca < Math.cos(half[i] + half[j])) continue;      // 离得太远, 不会重叠
      const sxi = Pi.w / Li.w, syi = Pi.h / Li.h, sxj = Lj.w / Pj.w, syj = Lj.h / Pj.h;
      let s0 = 0, s1 = 0, cnt = 0, ccnt = 0;
      si[0] = si[1] = si[2] = sj[0] = sj[1] = sj[2] = 0;
      for (let y = 1; y < Li.h - 1; y += 2)
        for (let x = 1; x < Li.w - 1; x += 2) {
          const d = unproject((x + 0.5) * sxi, (y + 0.5) * syi, maps[i]);
          if (!d) continue;
          const q = project(d, maps[j]);
          if (!q || q[0] < 0 || q[1] < 0 || q[0] >= Pj.w || q[1] >= Pj.h) continue;
          const ki = y * Li.w + x, kj = Math.min(Lj.h - 1, Math.floor(q[1] * syj)) * Lj.w + Math.min(Lj.w - 1, Math.floor(q[0] * sxj));
          const a = Li.data[ki], c = Lj.data[kj];
          if (a > 0.85 || c > 0.85 || a < 0.01 || c < 0.01) continue;
          s0 += a; s1 += c; cnt++;
          if (!color) continue;
          const ri = Li.r[ki], gi = Li.g[ki], bi = Li.b[ki], rj = Lj.r[kj], gj = Lj.g[kj], bj = Lj.b[kj];
          if (Math.max(ri, gi, bi, rj, gj, bj) > 0.9) continue;                            // 有一路过曝: 颜色不可信
          si[0] += ri; si[1] += gi; si[2] += bi; sj[0] += rj; sj[1] += gj; sj[2] += bj; ccnt++;
        }
      if (cnt >= 30) { add(0, i, j, s0 / cnt, s1 / cnt, cnt); pairs++; }
      if (color && ccnt >= 30) { for (let c = 0; c < 3; c++) add(c + 1, i, j, si[c] / ccnt, sj[c] / ccnt, ccnt); cpairs++; }
    }
  const run = c => {
    for (let i = 0; i < n; i++) if (A[c][i][i] === 0) { A[c][i][i] = 1; b[c][i] = 1; }    // 不和别人重叠的照片: 增益 1
    return solve(A[c], b[c]);
  };
  if (pairs) {
    const g = run(0);
    if (g) for (let i = 0; i < n; i++) gains[i] = Number.isFinite(g[i]) ? Math.max(0.35, Math.min(2.8, g[i])) : 1;
  }
  if (color && cpairs) {
    const ch = [run(1), run(2), run(3)];
    if (ch.every(Boolean))
      for (let i = 0; i < n; i++) {
        const y = WY[0] * ch[0][i] + WY[1] * ch[1][i] + WY[2] * ch[2][i];
        if (!(y > 0.05) || !ch.every(v => Number.isFinite(v[i]) && v[i] > 0.05)) continue;
        tints[i] = ch.map(v => Math.max(0.6, Math.min(1.6, v[i] / y)));
      }
  }
  return { gains, tints };
}
/** 只要曝光增益 */
export function computeGains(photos) { return computeMatch(photos).gains; }

/** 缩略图的线性亮度和红绿蓝 (给 computeMatch 用). imageData: RGBA 8 位 */
export function luminanceOf(imageData) {
  const { width: w, height: h, data } = imageData, out = new Float32Array(w * h), r = new Float32Array(w * h), g = new Float32Array(w * h), b = new Float32Array(w * h);
  const lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) lut[i] = lin(i);
  for (let i = 0; i < w * h; i++) {
    r[i] = lut[data[4 * i]]; g[i] = lut[data[4 * i + 1]]; b[i] = lut[data[4 * i + 2]];
    out[i] = WY[0] * r[i] + WY[1] * g[i] + WY[2] * b[i];
  }
  return { w, h, data: out, r, g, b };
}
