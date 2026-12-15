// 图片处理: 照 HaloCam 网站 (HaloCamProject/sdk/site/server/stackwork.py) 的做法, 那边又是照 IceHaloStacker 的:
//   先 USM (非锐化掩模: 原图 + 强度 × (原图 − 高斯模糊)), 再 B−R (蓝减红, 一个灰度输出).
//   HaloCam 的默认: USM 强度 500 %, 半径 (高斯的 σ) 约 2° 天空; B−R 之前先压一下色噪 (色度按 σ 0.8 px 平滑, 强度 30 %).
//   B−R 的权重两种:
//     'scr'   按天空颜色逐片回归 (Sky-Color Regression: Yuji Ayatsuka, "Revealing halos concealed by cirrus clouds",
//             Atmos. Meas. Tech. 17, 3739–3750, 2024; 写法照 stackwork.scr): 每一片天空自己拟合 b→r、r→g、g→b 的斜率,
//             灰度 = 2.5 (斜率_br·B − R) + 斜率_rg·斜率_gb·G, 再平移到这一片的平均 = 中灰. 别的相机的照片用这个
//             (HaloCam 的经验: 固定权重会让别的相机的天空一片白).
//     'fixed' IceHaloStacker 的固定权重 R −170 %, G +50 %, B +200 %, 常数 0.
// 和 HaloCam 不同的地方: 半径和回归的窗口按天空的度数算 (不按像素), 所以放大缩小、预览和导出看到的一样;
//   回归只用有照片的地方 (那边用镜头的圆).
// 这里是 CPU 上的那一半 (回归); 着色器在 gl.js.

export const USM_DEFAULT = { amount: 500, radius: 2 };    // %, 度
export const PROTECT = 0.3;                                // 色噪保护的强度 (HaloCam noise_strength 30)
export const MIX_FIXED = [-1.7, 0.5, 2.0, 0];               // IceHaloStacker: R, G, B, 常数
export const SCR_RATIO = 2.5, SCR_DARK = 50, SCR_BRIGHT = 240;
export const SCR_HALF_DEG = 40;      // 回归窗口的半宽 (度). HaloCam: 缩到长边 180 px, 窗口 ±31 px; 他们 180° 的鱼眼圆约 131 px → ±43°
export const SCR_PPD = 1;            // 回归用的小图: 每度约 1 像素

/**
 * 天空颜色回归.  px = 小图的 RGBA (8 位, 不预乘; alpha < 128 = 没有照片), w × h.  half = 窗口半宽 (小图像素).
 * 返回每个像素的 [斜率_br, 斜率_rg·斜率_gb, 平移, 1] (Float32Array, 和 px 同样的行序), 着色器里:
 *   灰度 = 2.5 (斜率_br·B − R) + 斜率_rg·斜率_gb·G + 平移
 * 窗口里天空像素太少 (边上) 的地方用整幅图的拟合.  整幅图都没有天空时返回 null.
 */
export function scrFit(px, w, h, half) {
  const W1 = w + 1, sz = W1 * (h + 1), K = 10;
  const S = Array.from({ length: K }, () => new Float64Array(sz));   // 积分图: n r g b rr gg bb br rg gb
  const d = SCR_DARK, b8 = SCR_BRIGHT, tot = new Float64Array(K), v = new Float64Array(K);
  for (let y = 0; y < h; y++) {
    const row = new Float64Array(K);
    for (let x = 0; x < w; x++) {
      const o = 4 * (y * w + x), R = px[o], G = px[o + 1], B = px[o + 2];
      const sky = px[o + 3] >= 128 && !(R < d && G < d && B < d) && !(R > b8 && G > b8 && B > b8);
      if (sky) {
        const r = R / 255, g = G / 255, b = B / 255;
        v[0] = 1; v[1] = r; v[2] = g; v[3] = b; v[4] = r * r; v[5] = g * g; v[6] = b * b; v[7] = b * r; v[8] = r * g; v[9] = g * b;
      } else v.fill(0);
      const i = (y + 1) * W1 + x + 1, up = y * W1 + x + 1;
      for (let k = 0; k < K; k++) { row[k] += v[k]; S[k][i] = S[k][up] + row[k]; tot[k] += v[k]; }
    }
  }
  if (tot[0] < 1) return null;
  const fit = (s, out) => {
    const n = Math.max(s[0], 1e-9), ra = s[1] / n, ga = s[2] / n, ba = s[3] / n;
    const vb = s[6] - n * ba * ba, vr = s[4] - n * ra * ra, vg = s[5] - n * ga * ga;
    const sbr = vb > 1e-12 ? (s[7] - n * ba * ra) / vb : 1;
    const srg = vr > 1e-12 ? (s[8] - n * ra * ga) / vr : 1;
    const sgb = vg > 1e-12 ? (s[9] - n * ga * ba) / vg : 1;
    out[0] = sbr; out[1] = srg * sgb; out[2] = 0.5 - (SCR_RATIO * (sbr * ba - ra) + srg * sgb * ga);
  };
  const whole = [0, 0, 0]; fit(tot, whole);
  const size = 2 * half + 1, few = 0.15 * size * size, out = new Float32Array(4 * w * h), s = new Float64Array(K), loc = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - half), y1 = Math.min(h, y + half + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - half), x1 = Math.min(w, x + half + 1);
      for (let k = 0; k < K; k++) { const A = S[k]; s[k] = A[y1 * W1 + x1] - A[y0 * W1 + x1] - A[y1 * W1 + x0] + A[y0 * W1 + x0]; }
      const p = s[0] < few ? whole : (fit(s, loc), loc), o = 4 * (y * w + x);
      out[o] = p[0]; out[o + 1] = p[1]; out[o + 2] = p[2]; out[o + 3] = 1;
    }
  }
  return out;
}
