// 视频自动对齐 — 转动的小工具. 矩阵 = 长度 9 的数组 (行优先), 向量 = 长度 3 的数组. 无 DOM, 浏览器 / Worker / Node 共用.

export const I3 = () => [1, 0, 0, 0, 1, 0, 0, 0, 1];
/** A·B */
export function mul(A, B) {
  const o = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[3 * i + j] = A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j];
  return o;
}
/** 转置 (= 逆) */
export const tr = A => [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]];
/** A·v */
export const mv = (A, v) => [A[0] * v[0] + A[1] * v[1] + A[2] * v[2], A[3] * v[0] + A[4] * v[1] + A[5] * v[2], A[6] * v[0] + A[7] * v[1] + A[8] * v[2]];

/** 转动向量 (方向 = 轴, 长度 = 弧度) → 矩阵 */
export function exp(p) {
  const x = p[0], y = p[1], z = p[2], t2 = x * x + y * y + z * z, t = Math.sqrt(t2);
  let a, b;                                        // R = I + a·K + b·K²
  if (t < 1e-5) { a = 1 - t2 / 6; b = 0.5 - t2 / 24; } else { a = Math.sin(t) / t; b = (1 - Math.cos(t)) / t2; }
  return [
    1 - b * (y * y + z * z), b * x * y - a * z, b * x * z + a * y,
    b * x * y + a * z, 1 - b * (x * x + z * z), b * y * z - a * x,
    b * x * z - a * y, b * y * z + a * x, 1 - b * (x * x + y * y),
  ];
}
/** 矩阵 → 转动向量 */
export function log(R) {
  const c = Math.max(-1, Math.min(1, (R[0] + R[4] + R[8] - 1) / 2)), v = [R[7] - R[5], R[2] - R[6], R[3] - R[1]], s = Math.hypot(v[0], v[1], v[2]) / 2;
  const t = Math.atan2(s, c);
  if (s < 1e-9) {
    if (c > 0) return [v[0] / 2, v[1] / 2, v[2] / 2];
    // 接近 180°: 从对角元取轴
    const d = [R[0], R[4], R[8]], k = d[0] >= d[1] && d[0] >= d[2] ? 0 : d[1] >= d[2] ? 1 : 2, ax = [0, 0, 0];
    ax[k] = Math.sqrt(Math.max(0, (d[k] + 1) / 2));
    for (let j = 0; j < 3; j++) if (j !== k) ax[j] = (R[3 * k + j] + R[3 * j + k]) / (4 * ax[k] || 1);
    return [ax[0] * Math.PI, ax[1] * Math.PI, ax[2] * Math.PI];
  }
  const f = t / (2 * s);
  return [v[0] * f, v[1] * f, v[2] * f];
}
/** 转过的角度 (度) */
export const angleDeg = R => Math.atan2(Math.hypot(R[7] - R[5], R[2] - R[6], R[3] - R[1]) / 2, (R[0] + R[4] + R[8] - 1) / 2) * 180 / Math.PI;
/** 数值误差累积后重新正交化 (Gram–Schmidt). 保持原来的手性: 相机的 (右, 上, 前) 是左手系, 行列式 = −1 */
export function ortho(R) {
  const det = R[0] * (R[4] * R[8] - R[5] * R[7]) - R[1] * (R[3] * R[8] - R[5] * R[6]) + R[2] * (R[3] * R[7] - R[4] * R[6]), sg = det < 0 ? -1 : 1;
  let a = [R[0], R[1], R[2]], b = [R[3], R[4], R[5]];
  const n = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  a = n(a);
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  b = n([b[0] - d * a[0], b[1] - d * a[1], b[2] - d * a[2]]);
  const c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  return [a[0], a[1], a[2], b[0], b[1], b[2], sg * c[0], sg * c[1], sg * c[2]];
}
