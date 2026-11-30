// 预烘焙的晕弧辅助线 (tools/bake-arcs.mjs 用 Light-Point-Trace 的引擎算好): 解码 + 取某个太阳高度的线.
// 表: 每个预设, 太阳高度 H0 … H0 + (NF − 1)·DH 每 DH 一帧. 每帧若干「段」, 每段 K 个采样点 (两头 = 引擎给的端点),
// 画的时候用 Catmull–Rom 样条连起来. 相邻两帧里同一段的采样点一一对应 (ref), 所以帧间可以线性插值, 编码也只存帧间的变化.
// 每段在自己的经纬网里存 (极 = 这段线的拟合平面的法向, 线落在「赤道」附近; 天顶附近方位不稳的问题就没有了);
// 接续段沿用上一帧那段的极.
//
// 一个预设的码流 (rc.js 自适应区间编码; 整数单位都是 Q 度, 经度差折到 (−180°, 180°]):
//   每帧: 段数; 每段: ref (0 = 新段, 否则 = 上一帧第 ref−1 段);
//     新段: K, 极的方位, 极的高度, 然后 K 对 (经, 纬), 沿段二阶预测;
//     接续段: K 对帧间残差 (上一帧那段也是接续段时用二阶预测 2·p₁ − p₂, 否则 p₁), 再沿段差分.

import { RangeDecoder } from './rc.js';

export const Q = 0.01;           // 量化 (度)
export const SPAN = 0.25;        // 样条画成折线时的步长 (度)
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const W = Math.round(360 / Q), HW = W / 2;
export const wrapQ = d => (d > HW ? d - W : d <= -HW ? d + W : d);

export function readVarint(b, pos) {
  let v = 0, s = 0, c;
  do { c = b[pos.i++]; v += (c & 0x7f) * 2 ** s; s += 7; } while (c & 0x80);
  return v;
}
export const unzig = v => (v % 2 ? -(v + 1) / 2 : v / 2);

/** 世界方向 (方位 = atan2(−y, x), 与 geom.js 一致) */
export const dirAE = (azDeg, elDeg) => { const A = azDeg * D2R, E = elDeg * D2R, c = Math.cos(E); return [c * Math.cos(A), -c * Math.sin(A), Math.sin(E)]; };
/** 极 (量化的方位 / 高度) → 局部经纬网 { n, e1, e2 } */
export function frameOf(pa, pe) {
  const n = dirAE(pa * Q, pe * Q);
  let e1 = Math.abs(n[2]) < 0.9 ? [n[1], -n[0], 0] : [0, n[2], -n[1]];          // z × n 或 x × n
  const l = Math.hypot(...e1); e1 = [e1[0] / l, e1[1] / l, e1[2] / l];
  const e2 = [n[1] * e1[2] - n[2] * e1[1], n[2] * e1[0] - n[0] * e1[2], n[0] * e1[1] - n[1] * e1[0]];
  return { n, e1, e2 };
}
/** 局部经纬 (Q 单位, 可为小数) → 世界方向 */
export function toWorld(F, lon, lat) {
  const a = lon * Q * D2R, b = lat * Q * D2R, c = Math.cos(b), x = c * Math.cos(a), y = c * Math.sin(a), z = Math.sin(b);
  return [x * F.e1[0] + y * F.e2[0] + z * F.n[0], x * F.e1[1] + y * F.e2[1] + z * F.n[1], x * F.e1[2] + y * F.e2[2] + z * F.n[2]];
}
/** 世界方向 → 局部经纬 (Q 单位, 取整) */
export function toLocal(F, p) {
  const x = p[0] * F.e1[0] + p[1] * F.e1[1] + p[2] * F.e1[2], y = p[0] * F.e2[0] + p[1] * F.e2[1] + p[2] * F.e2[2], z = p[0] * F.n[0] + p[1] * F.n[1] + p[2] * F.n[2];
  return [Math.round(Math.atan2(y, x) * R2D / Q), Math.round(Math.asin(Math.max(-1, Math.min(1, z))) * R2D / Q)];
}

/** 上下文 (rc.js): 段数 / ref / K / 极 / 新段经度差 / 新段纬度差 / 残差经度 / 残差纬度 */
export const C_N = 0, C_REF = 1, C_K = 2, C_POLE = 3, C_KL = 4, C_KA = 5, C_RL = 6, C_RA = 7;

/**
 * 一个预设的码流 (rc.js 区间编码) → 帧数组: 每帧 [{ ref, F, lo: Int32Array, la: Int32Array }].
 * 新段: 第 0、1 点差分, 之后用二阶预测 2·pᵢ₋₁ − pᵢ₋₂ (沿段). 接续段: 相对帧间预测的残差 rᵢ, 再与前一个点的残差相减 (rᵢ − rᵢ₋₁):
 * 一段线在帧间整体滑一点时, 相邻采样点的残差几乎一样.
 */
export function decodePreset(bytes, nf) {
  const rd = new RangeDecoder(bytes), frames = [];
  let prev = [];
  for (let f = 0; f < nf; f++) {
    const n = rd.u(C_N), cur = [];
    for (let j = 0; j < n; j++) {
      const ref = rd.u(C_REF) - 1, p1 = ref >= 0 ? prev[ref] : null;
      let K, F;
      if (p1) { K = p1.lo.length; F = p1.F; }
      else { K = rd.u(C_K); const pa = rd.s(C_POLE), pe = rd.s(C_POLE); F = frameOf(pa, pe); }
      const lo = new Int32Array(K), la = new Int32Array(K);
      if (!p1) {
        for (let i = 0; i < K; i++) {
          const da = rd.s(C_KL), de = rd.s(C_KA);
          if (i === 0) { lo[0] = da; la[0] = de; }
          else if (i === 1) { lo[1] = lo[0] + da; la[1] = la[0] + de; }
          else { lo[i] = lo[i - 1] + wrapQ(lo[i - 1] - lo[i - 2]) + da; la[i] = 2 * la[i - 1] - la[i - 2] + de; }
        }
      } else {
        const p2 = p1.prev && p1.prev.lo.length === K ? p1.prev : null;
        let ra = 0, re = 0;
        for (let i = 0; i < K; i++) {
          ra += rd.s(C_RL); re += rd.s(C_RA);
          const pa = p2 ? p1.lo[i] + wrapQ(p1.lo[i] - p2.lo[i]) : p1.lo[i], pe = p2 ? 2 * p1.la[i] - p2.la[i] : p1.la[i];
          lo[i] = pa + ra; la[i] = pe + re;
        }
      }
      cur.push({ ref, F, lo, la, prev: p1 });
    }
    frames.push(cur);
    for (const s of prev) s.prev = null;          // 只留一层 (二阶预测用), 与编码端相同
    prev = cur;
  }
  for (const s of prev) s.prev = null;
  return frames;
}

/** 采样点 (局部经纬, Q 单位) → 样条折线 Float32Array [x, y, z, …] (世界方向) */
export function splineOf(F, lo, la) {
  const K = lo.length, P = [];
  for (let i = 0; i < K; i++) P.push(toWorld(F, lo[i], la[i]));
  if (K < 2) return new Float32Array(0);
  const out = [];
  const at = i => (i < 0 ? [2 * P[0][0] - P[1][0], 2 * P[0][1] - P[1][1], 2 * P[0][2] - P[1][2]]
    : i >= K ? [2 * P[K - 1][0] - P[K - 2][0], 2 * P[K - 1][1] - P[K - 2][1], 2 * P[K - 1][2] - P[K - 2][2]] : P[i]);
  out.push(...P[0]);
  for (let i = 0; i + 1 < K; i++) {
    const p0 = at(i - 1), p1 = P[i], p2 = P[i + 1], p3 = at(i + 2);
    const ang = Math.acos(Math.max(-1, Math.min(1, p1[0] * p2[0] + p1[1] * p2[1] + p1[2] * p2[2]))) * R2D;
    const m = Math.max(1, Math.ceil(ang / SPAN));
    for (let s = 1; s <= m; s++) {
      const t = s / m, t2 = t * t, t3 = t2 * t;
      const a = -0.5 * t3 + t2 - 0.5 * t, b = 1.5 * t3 - 2.5 * t2 + 1, c = -1.5 * t3 + 2 * t2 + 0.5 * t, d = 0.5 * t3 - 0.5 * t2;
      const x = a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], y = a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1], z = a * p0[2] + b * p1[2] + c * p2[2] + d * p3[2];
      const l = Math.hypot(x, y, z) || 1;
      out.push(x / l, y / l, z / l);
    }
  }
  return Float32Array.from(out);
}

/**
 * 预烘焙表. index = { h0, dh, nf, q, presets: { id: [起点, 长度] } }, bytes = Uint8Array (全部预设接在一起).
 * lines(id, h) → 折线数组 (同 traceArcs 的输出); 不在表里返回 null.
 * 太阳高度落在两帧之间: 两帧里接得上的段按比例插值; 接不上的 (段刚出现 / 消失) 用近的那一帧.
 */
export function bakedTable(index, bytes) {
  if (index.q !== Q || index.v !== 2) throw new Error('baked table: format mismatch');
  const dec = {}, memo = {};
  const framesOf = id => {
    if (!dec[id]) {
      const [o, n] = index.presets[id];
      const frames = decodePreset(bytes.subarray(o, o + n), index.nf);
      for (let f = 0; f + 1 < frames.length; f++) frames[f + 1].forEach((s, j) => { if (s.ref >= 0) frames[f][s.ref].next = j; });
      dec[id] = frames;
    }
    return dec[id];
  };
  return {
    has: id => !!index.presets[id],
    range: [index.h0, index.h0 + (index.nf - 1) * index.dh],
    lines(id, h) {
      if (!index.presets[id]) return null;
      if (memo[id] && memo[id].h === h) return memo[id].lines;
      const half = !!(index.half && index.half[id]), F = framesOf(id), x = Math.max(0, Math.min(index.nf - 1, (h - index.h0) / index.dh));
      const f0 = Math.min(index.nf - 1, Math.floor(x + 1e-9)), t = Math.max(0, x - f0), g = t < 0.5 || f0 + 1 >= index.nf ? f0 : f0 + 1;
      const lines = [];
      for (const s of F[g]) {
        let A = s, B = null, u = 0;
        if (g === f0 && t > 1e-9 && s.next !== undefined) { B = F[f0 + 1][s.next]; u = t; }
        else if (g === f0 + 1 && s.ref >= 0) { A = F[f0][s.ref]; B = s; u = t; }
        const K = s.lo.length, lo = new Float64Array(K), la = new Float64Array(K);
        for (let i = 0; i < K; i++) {
          if (B) { lo[i] = A.lo[i] + u * wrapQ(B.lo[i] - A.lo[i]); la[i] = A.la[i] + u * (B.la[i] - A.la[i]); }
          else { lo[i] = s.lo[i]; la[i] = s.la[i]; }
        }
        const sp = splineOf(s.F, lo, la);
        lines.push(sp);
        // 只存了一半的 (左右对称): 镜像出另一半
        if (half) { const m = sp.slice(); for (let i = 1; i < m.length; i += 3) m[i] = -m[i]; lines.push(m); }
      }
      memo[id] = { h, lines };
      return lines;
    },
  };
}
