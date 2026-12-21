// 视频自动对齐 — 自己定到天上: 不用手动对第一帧, 从画面里把太阳、天顶、太阳高度找出来.
//   帧间配准只给出各帧「相对」怎么转 (镜头坐标系: 该镜头第一帧朝 +x, 画面上方 = +z). 这里找出镜头坐标系里的
//     太阳 S  — 各帧里过曝的圆亮斑, 被最多帧一致看到的那个;
//     天顶 Z  — 先验: 拍的人把画面端平 → 每帧的「右」都水平 → Z 垂直于它们;
//               再由晕修正: 幻日环 (过太阳、绕天顶的圆) 最灵敏; 没有就用晕的左右对称轴 + 幻日到太阳的距离;
//     太阳高度 = 90° − ∠(S, Z).
//   还顺带用 22° 晕内缘校一下视场. 哪一步没把握都如实说 (conf), 由调用方决定要不要请用户手动对一帧.
// 无 DOM, 浏览器 / Worker / Node 共用.

import { LENS } from '../app/geom.js';

const D2R = Math.PI / 180;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const median = a => { if (!a.length) return NaN; const s = Float64Array.from(a).sort(), m = s.length >> 1; return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]); };

/** 22° 晕内缘 (亮度升得最陡处) 的角半径, 度. 红光最小偏向 21.5°, 黄绿 21.8°, 再被日面抹开一点 */
export const RING_EDGE = 21.7;

/** 像素中心 (列 + 0.5, 行 + 0.5) → 相机坐标 (右, 上, 前) 里的单位方向. 超出像圈返回 false */
export function rayFn(cam, w, h) {
  const K = (Math.max(w, h) / 2) / cam.scale, gi = LENS[cam.lens].gi, lin = cam.lens === 'linear', cx = w / 2, cy = h / 2;
  return (px, py, o) => {
    const X = (px - cx) / K, Y = (cy - py) / K;
    if (lin) { const l = 1 / Math.sqrt(X * X + Y * Y + 1); o[0] = X * l; o[1] = Y * l; o[2] = l; return true; }
    const r = Math.hypot(X, Y), t = gi(r);
    if (!Number.isFinite(t)) return false;
    const s = r > 1e-12 ? Math.sin(t) / r : 0;
    o[0] = X * s; o[1] = Y * s; o[2] = Math.cos(t); return true;
  };
}
/** 相机坐标里的方向 (右, 上, 前) → 像素中心坐标, 写进 o[0], o[1]. 落不到画面这一侧 (线性镜头的背面等) 返回 false */
export function pixFn(cam, w, h) {
  const K = (Math.max(w, h) / 2) / cam.scale, L = LENS[cam.lens], g = L.g, max = L.max, cx = w / 2, cy = h / 2;
  return (d, o) => {
    const t = Math.acos(d[2] > 1 ? 1 : d[2] < -1 ? -1 : d[2]);
    if (t >= max) return false;
    const sn = Math.hypot(d[0], d[1]), r = K * g(t);
    if (sn < 1e-12) { o[0] = cx; o[1] = cy; return true; }
    o[0] = cx + r * d[0] / sn; o[1] = cy - r * d[1] / sn; return true;
  };
}
/** 相机坐标 → 镜头坐标系 (C 的行 = 右 / 上 / 前) */
const toShot = (C, o) => [C[0] * o[0] + C[3] * o[1] + C[6] * o[2], C[1] * o[0] + C[4] * o[1] + C[7] * o[2], C[2] * o[0] + C[5] * o[1] + C[8] * o[2]];

/** 一帧的白点。最亮的千分之一像素中取下界，避免一个压缩亮点就把全片的门槛抬到太阳以上。 */
export function whiteLevel(rgb, w, h, skip = null) {
  const hist = new Uint32Array(256);
  let n = 0;
  for (let j = 0; j < h; j += 2) for (let i = 0, p = 3 * j * w; i < w; i += 2, p += 6) {
    if (skip && skip[j * w + i]) continue;
    hist[Math.min(rgb[p], rgb[p + 1], rgb[p + 2])]++; n++;
  }
  let left = Math.max(1, Math.ceil(n / 1000));
  for (let i = 255; i > 0; i--) if ((left -= hist[i]) <= 0) return i;
  return 0;
}
/** 亮斑的门槛: 比「白」低 8 级, 但不低于 200 (全片都没有很亮的东西 → 基本找不到, 由调用方处理) */
export const blobThreshold = white => Math.max(200, white - 8);

/**
 * 一帧里过曝的亮斑 (太阳的候选). 隔一个像素取样.
 * skip: 固定不动的台标 / 字幕 (白色的台标比太阳还大), 不算.
 * 返回 [{ x, y (像素中心坐标), area (像素数), edge (贴着画面边), round (面积 / 外接椭圆面积), aspect }], 按面积从大到小, 最多 5 个.
 */
export function brightBlobs(rgb, w, h, thr = 245, skip = null) {
  const W = w >> 1, H = h >> 1, m = new Uint8Array(W * H);
  let any = false;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    if (skip && skip[2 * j * w + 2 * i]) continue;
    const p = 3 * (2 * j * w + 2 * i);
    if (rgb[p] >= thr && rgb[p + 1] >= thr && rgb[p + 2] >= thr) { m[j * W + i] = 1; any = true; }
  }
  if (!any) return [];
  const out = [], stack = new Int32Array(W * H);
  for (let s = 0; s < W * H; s++) {
    if (m[s] !== 1) continue;
    let top = 0, area = 0, sx = 0, sy = 0, x0 = W, x1 = -1, y0 = H, y1 = -1;
    stack[top++] = s; m[s] = 2;
    while (top) {
      const q = stack[--top], i = q % W, j = (q / W) | 0;
      area++; sx += i; sy += j;
      if (i < x0) x0 = i; if (i > x1) x1 = i; if (j < y0) y0 = j; if (j > y1) y1 = j;
      if (i > 0 && m[q - 1] === 1) { m[q - 1] = 2; stack[top++] = q - 1; }
      if (i < W - 1 && m[q + 1] === 1) { m[q + 1] = 2; stack[top++] = q + 1; }
      if (j > 0 && m[q - W] === 1) { m[q - W] = 2; stack[top++] = q - W; }
      if (j < H - 1 && m[q + W] === 1) { m[q + W] = 2; stack[top++] = q + W; }
    }
    if (area < 4) continue;
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    out.push({ x: 2 * sx / area + 0.5, y: 2 * sy / area + 0.5, area: 4 * area, edge: x0 === 0 || y0 === 0 || x1 === W - 1 || y1 === H - 1, round: area / (Math.PI / 4 * bw * bh), aspect: bw / bh });
  }
  out.sort((a, b) => b.area - a.area);
  return out.slice(0, 5);
}

/**
 * 太阳在哪: 各帧的亮斑换成镜头坐标系里的方向, 取被最多帧一致看到 (2° 以内) 的那一个.
 *   雪地、云、反光的窗: 不圆, 先筛掉; 幻日也可能过曝, 但比太阳小得多 → 按亮斑直径加权.
 * blobs[k] = 第 k 帧的亮斑; C[k] = 朝向或 null; comp[k] = 属于哪个镜头.
 * 返回 Map(镜头 → { S, frames (看到它的帧数), score, members: [{ k, x, y, edge }] })
 */
export function findSun(blobs, C, comp, cam, w, h) {
  const out = new Map();
  for (const [c, L] of sunCandidates(blobs, C, comp, cam, w, h, 1)) out.set(c, L[0]);
  return out;
}

/**
 * 太阳的候选: 同 findSun, 但每个镜头给出前 max 团 (按亮斑分数降序; 第二团起要离前面的都 4° 以上, 且至少两帧看到).
 * 返回 Map(镜头 → [{ S, frames, score, members }])
 */
export function sunCandidates(blobs, C, comp, cam, w, h, max = 4) {
  const ray = rayFn(cam, w, h), o = [0, 0, 0], cand = [];
  for (let k = 0; k < C.length; k++) {
    if (!C[k] || !blobs[k]) continue;
    for (const b of blobs[k]) {
      if (b.round < 0.5 || b.aspect < 0.4 || b.aspect > 2.5 || !ray(b.x, b.y, o)) continue;
      cand.push({ k, comp: comp[k], d: toShot(C[k], o), wt: Math.sqrt(b.area) * (b.edge ? 0.3 : 1), x: b.x, y: b.y, edge: b.edge });
    }
  }
  const out = new Map(), near = Math.cos(2 * D2R), apart = Math.cos(4 * D2R);
  for (const c of new Set(cand.map(x => x.comp))) {
    const L = cand.filter(x => x.comp === c), used = new Uint8Array(L.length), list = [];
    while (list.length < max) {
      let best = null;
      for (let i = 0; i < L.length; i++) {
        if (used[i]) continue;
        const seen = new Set(); let score = 0;
        for (let j = 0; j < L.length; j++) if (!used[j] && !seen.has(L[j].k) && dot(L[i].d, L[j].d) >= near) { seen.add(L[j].k); score += L[j].wt; }
        if (!best || score > best.score) best = { S: L[i].d, score };
      }
      if (!best) break;
      let S = best.S, members = [];
      for (let it = 0; it < 3; it++) {
        const acc = [0, 0, 0]; members = [];
        for (let j = 0; j < L.length; j++) if (!used[j] && dot(S, L[j].d) >= near) { const b = L[j]; acc[0] += b.wt * b.d[0]; acc[1] += b.wt * b.d[1]; acc[2] += b.wt * b.d[2]; members.push(b); }
        S = unit(acc);
      }
      for (let j = 0; j < L.length; j++) if (dot(S, L[j].d) >= apart) used[j] = 1;
      const frames = new Set(members.map(m => m.k)).size;
      if (list.length && (frames < 2 || list.some(x => dot(x.S, S) >= apart))) continue;
      list.push({ S, frames, score: best.score, members: members.map(m => ({ k: m.k, x: m.x, y: m.y, edge: m.edge })) });
    }
    out.set(c, list);
  }
  return out;
}

/** 46° 晕内缘在带通天空图上的读数 (度). 同 RING_EDGE, 是读数不是物理常数 */
export const RING46_EDGE = 45.4;
/**
 * 「这里是不是太阳」: 以候选为心摊开的天空图上, 有没有一圈 22° 晕绕着它 (和 46° 晕).
 * 每 15° 一个方向找内缘 (亮度升得最陡处), 再在这些点里找「最多点落在同一个小圆上」的那个圆 (三点定圆, 全部组合试一遍):
 *   半径要在 21.7° 左右, 圆心要在候选 6° 以内 — 候选离真太阳几度 (镜头的鬼影、亮斑偏了) 时, 找到的是同一圈晕, 圆心落在真太阳上.
 * 别的亮点 (幻日、路灯、窗户和雪地的反光、天上随便一点): 各方向的「内缘」是云、楼、地景的边, 凑不成绕它的圆.
 * 46° 晕: 以同一个圆心, 数内缘落在同一个半径上的方向.
 * 返回 { r22: { n (圆上的方向数), of (这一圈上有天空的方向数), th (半径), off (圆心离候选, 度), c (圆心, 镜头坐标系; M 带着 S/e1/e2 时), pts, all },
 *        r46: { n, of, th, pts, all }, score = n22 + 0.5·n46 }
 */
export function haloScore(M) {
  const { nP, dT, dP } = SKY, per = Math.round(360 / 24 / dP);
  const cover = (lo, hi) => { let of = 0; for (let s = 0; s < 24; s++) { let ok = 0, all = 0; for (let t = Math.round(lo / dT); t <= Math.round(hi / dT); t++) for (let k = 0; k < per; k++) { all++; ok += M.ok[t * nP + (s * per + k) % nP]; } if (ok >= 0.5 * all) of++; } return of; };
  const P3 = q => { const st = Math.sin(q.th * D2R); return [st * Math.cos(q.phi), st * Math.sin(q.phi), Math.cos(q.th * D2R)]; };
  const angOf = (c, P) => Math.acos(Math.max(-1, Math.min(1, dot(c, P)))) / D2R;
  // 22°
  const E = sectorEdges(M, 0.5, 15, 29), Ps = E.map(P3), TOL = 0.5, OFF = 6, R0 = RING_EDGE - 0.6, R1 = RING_EDGE + 0.6;
  let best = null;
  for (let i = 0; i < Ps.length; i++) for (let j = i + 1; j < Ps.length; j++) for (let k = j + 1; k < Ps.length; k++) {
    const A = Ps[i], u = [Ps[j][0] - A[0], Ps[j][1] - A[1], Ps[j][2] - A[2]], v = [Ps[k][0] - A[0], Ps[k][1] - A[1], Ps[k][2] - A[2]];
    let c = cross(u, v); const l = Math.hypot(c[0], c[1], c[2]); if (l < 1e-9) continue;
    c = [c[0] / l, c[1] / l, c[2] / l]; if (c[2] < 0) c = [-c[0], -c[1], -c[2]];
    const R = angOf(c, A); if (R < R0 || R > R1 || Math.acos(Math.min(1, c[2])) / D2R > OFF) continue;
    let n = 0; for (const P of Ps) if (Math.abs(angOf(c, P) - R) <= TOL) n++;
    if (!best || n > best.n) best = { n, c, R };
  }
  let r22 = { n: 0, of: cover(17, 27), th: NaN, off: NaN, c: null, pts: [], all: E.map(q => ({ phi: q.phi, th: q.th })) }, c22 = [0, 0, 1];
  if (best && best.n >= 3) {
    let { c, R } = best, inl = Ps.filter(P => Math.abs(angOf(c, P) - R) <= TOL);
    if (inl.length >= 4) { const f = fitCircle(inl, c, R, false); if (f.rad >= R0 && f.rad <= R1 && Math.acos(Math.min(1, f.c[2])) / D2R <= OFF) { c = f.c; R = f.rad; } }
    const idx = Ps.map((P, i) => i).filter(i => Math.abs(angOf(c, Ps[i]) - R) <= TOL);
    c22 = c;
    r22 = { ...r22, n: idx.length, th: R, off: Math.acos(Math.min(1, c[2])) / D2R, cl: c, pts: idx.map(i => ({ phi: E[i].phi, th: E[i].th })),
      c: M.S ? unit([c[0] * M.e1[0] + c[1] * M.e2[0] + c[2] * M.S[0], c[0] * M.e1[1] + c[1] * M.e2[1] + c[2] * M.S[1], c[0] * M.e1[2] + c[1] * M.e2[2] + c[2] * M.S[2]]) : null };
  }
  // 46°: 同一个圆心
  const E46 = sectorEdges(M, 0.35, 41, 51), a46 = E46.map(q => angOf(c22, P3(q)));
  let b46 = { n: 0, c: RING46_EDGE };
  for (let r = RING46_EDGE - 1.5; r <= RING46_EDGE + 1.5 + 1e-9; r += 0.1) { let m = 0; for (const x of a46) if (Math.abs(x - r) <= 0.6) m++; if (m > b46.n) b46 = { n: m, c: r }; }
  const i46 = a46.map((x, i) => i).filter(i => Math.abs(a46[i] - b46.c) <= 0.6);
  const r46 = { n: i46.length, of: cover(43, 49), th: i46.length ? i46.reduce((s2, i) => s2 + a46[i], 0) / i46.length : NaN, pts: i46.map(i => ({ phi: E46[i].phi, th: E46[i].th })), all: E46.map(q => ({ phi: q.phi, th: q.th })) };
  return { r22, r46, score: r22.n + 0.5 * r46.n };
}

/** 3×3 对称阵的特征分解 (Jacobi). 返回 { val: 升序, vec: 对应的三个单位向量 } */
function eig3(A) {
  const a = [[A[0], A[1], A[2]], [A[1], A[3], A[4]], [A[2], A[4], A[5]]], v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 30; sweep++) {
    let off = 0;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      off += a[p][q] * a[p][q];
      if (Math.abs(a[p][q]) < 1e-300) continue;
      const th = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]), c = Math.cos(th), s = Math.sin(th);
      for (let k = 0; k < 3; k++) { const x = a[k][p], y = a[k][q]; a[k][p] = c * x - s * y; a[k][q] = s * x + c * y; }
      for (let k = 0; k < 3; k++) { const x = a[p][k], y = a[q][k]; a[p][k] = c * x - s * y; a[q][k] = s * x + c * y; }
      for (let k = 0; k < 3; k++) { const x = v[k][p], y = v[k][q]; v[k][p] = c * x - s * y; v[k][q] = s * x + c * y; }
    }
    if (off < 1e-24) break;
  }
  const o = [0, 1, 2].sort((i, j) => a[i][i] - a[j][j]);
  return { val: o.map(i => a[i][i]), vec: o.map(i => [v[0][i], v[1][i], v[2][i]]) };
}

/**
 * 天顶的先验. 拍的人会把画面端平 (无人机云台更是) → 各帧的「右」方向都水平 → 天顶 = 与它们都垂直的方向.
 * frames: 该镜头的各帧朝向. 返回 { Z, flat }: flat ∈ [0, 1], 「右」方向铺开成一个平面的程度 — 镜头没怎么左右转时接近 0, 这时 Z 只是「画面上方」的平均, 不可信.
 */
export function zenithPrior(frames) {
  const A = [0, 0, 0, 0, 0, 0], up = [0, 0, 0];
  for (const C of frames) {
    const r = [C[0], C[1], C[2]];
    A[0] += r[0] * r[0]; A[1] += r[0] * r[1]; A[2] += r[0] * r[2]; A[3] += r[1] * r[1]; A[4] += r[1] * r[2]; A[5] += r[2] * r[2];
    up[0] += C[3]; up[1] += C[4]; up[2] += C[5];
  }
  const E = eig3(A), n = Math.max(1, frames.length);
  let Z = E.vec[0];
  if (dot(Z, up) < 0) Z = [-Z[0], -Z[1], -Z[2]];
  // 「右」方向铺成平面 ⟺ 中间那个特征值也不小 (全都平行时只有最大的一个)
  const flat = Math.max(0, Math.min(1, 4 * (E.val[1] - E.val[0]) / n));
  return { Z, flat };
}

// ── 以太阳为中心的极坐标天空图 ──────────────────────────────────────────────

export const SKY = { dT: 0.5, nT: 360, dP: 1, nP: 360 };

/**
 * 新的天空图. S: 太阳; Zp: 天顶的先验 (只用来定方位角的零点: φ = 0 朝先验的上方, 面对太阳时顺时针为正).
 * 图上一格 = 到太阳的角距 θ (0.5°) × 绕太阳的方位角 φ (1°); 存的是各帧带通亮度 (与曝光无关) 的和与个数.
 */
export function newSky(S, Zp) {
  let e1 = [Zp[0] - dot(Zp, S) * S[0], Zp[1] - dot(Zp, S) * S[1], Zp[2] - dot(Zp, S) * S[2]];
  if (Math.hypot(e1[0], e1[1], e1[2]) < 1e-6) e1 = cross(S, [S[1], S[2], -S[0]]);
  e1 = unit(e1);
  return { S, e1, e2: cross(S, e1), sum: new Float32Array(SKY.nT * SKY.nP), wt: new Float32Array(SKY.nT * SKY.nP) };
}

/** 把一帧 (特征的第 lev 级) 摊到天空图上. F: features() 的结果; C: 该帧朝向 */
export function splatSky(sky, F, C, cam, lev = 1) {
  const L = F.L[lev], { w, h, bp, m } = L, ray = rayFn(cam, w, h), o = [0, 0, 0], { S, e1, e2, sum, wt } = sky;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const q = j * w + i;
    if (!m[q] || !ray(i + 0.5, j + 0.5, o)) continue;
    const d = toShot(C, o), ct = dot(d, S);
    const it = (Math.acos(ct > 1 ? 1 : ct < -1 ? -1 : ct) / D2R / SKY.dT) | 0;
    let ip = Math.round(Math.atan2(dot(d, e2), dot(d, e1)) / D2R / SKY.dP); if (ip < 0) ip += SKY.nP; if (ip >= SKY.nP) ip -= SKY.nP;
    if (it >= SKY.nT) continue;
    sum[it * SKY.nP + ip] += bp[q]; wt[it * SKY.nP + ip] += 1;
  }
}
export function mergeSky(a, b) { for (let i = 0; i < a.sum.length; i++) { a.sum[i] += b.sum[i]; a.wt[i] += b.wt[i]; } return a; }

/** 归一: 每格的平均值除以全图的典型起伏 (稳健标准差); 太阳附近每格太窄, 沿 φ 抹宽到约 0.5°. 返回 { v, ok } */
export function finishSky(sky) {
  const { nT, nP, dT, dP } = SKY, v = new Float32Array(nT * nP), ok = new Uint8Array(nT * nP);
  for (let t = 0; t < nT; t++) {
    const half = Math.min(nP >> 2, Math.max(0, Math.round(0.25 / (dP * Math.sin((t + 0.5) * dT * D2R) + 1e-9))));
    for (let p = 0; p < nP; p++) {
      let s = 0, n = 0;
      for (let k = -half; k <= half; k++) { const q = t * nP + ((p + k + nP) % nP); s += sky.sum[q]; n += sky.wt[q]; }
      if (n > 0) { v[t * nP + p] = s / n; ok[t * nP + p] = 1; }
    }
  }
  const abs = []; for (let i = 0; i < v.length; i += 3) if (ok[i]) abs.push(Math.abs(v[i]));
  const sd = 1.4826 * median(abs) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= sd;
  let cover = 0, tot = 0;
  for (let t = 0; t < nT; t++) { const a = Math.sin((t + 0.5) * dT * D2R); for (let p = 0; p < nP; p++) { tot += a; if (ok[t * nP + p]) cover += a; } }
  return { v, ok, cover: cover / tot, S: sky.S, e1: sky.e1, e2: sky.e2 };
}

/** 天空图上取值 (θ, φ 度; 双线性). 没数据返回 NaN */
export function skyAt(M, th, ph) {
  const { nT, nP, dT, dP } = SKY, ft = th / dT - 0.5, fp = ph / dP;
  let t0 = Math.floor(ft); const at = ft - t0; if (t0 < 0) t0 = 0; if (t0 >= nT - 1) return NaN;
  let p0 = Math.floor(fp); const ap = fp - p0; p0 = ((p0 % nP) + nP) % nP; const p1 = (p0 + 1) % nP;
  const a = t0 * nP + p0, b = t0 * nP + p1, c = a + nP, d = b + nP;
  if (!(M.ok[a] & M.ok[b] & M.ok[c] & M.ok[d])) return NaN;
  return (M.v[a] * (1 - ap) + M.v[b] * ap) * (1 - at) + (M.v[c] * (1 - ap) + M.v[d] * ap) * at;
}

// ── 22° 晕: 校视场 ────────────────────────────────────────────────────────

/**
 * 一帧里以太阳为心的径向亮度剖面 (只在这一帧自己的几何里量, 不依赖帧间配准).
 * F: 特征; (sx, sy): 太阳的像素中心坐标 (0 级分辨率). acc: 累加器 (newRing()). 12 个方向分开记.
 */
export const RING = { r0: 16, r1: 29, dR: 0.1, nSec: 12 };
export function newRing() { const n = Math.round((RING.r1 - RING.r0) / RING.dR); return { n, sum: new Float64Array(RING.nSec * n), wt: new Float64Array(RING.nSec * n) }; }
export function ringProfile(acc, F, cam, sx, sy) {
  const L = F.L[0], { w, h, bp, m } = L, ray = rayFn(cam, w, h), o = [0, 0, 0], s = [0, 0, 0];
  if (!ray(sx, sy, s)) return;
  const c0 = Math.cos(RING.r1 * D2R), c1 = Math.cos(RING.r0 * D2R);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const q = j * w + i;
    if (!m[q] || !ray(i + 0.5, j + 0.5, o)) continue;
    const ct = dot(o, s);
    if (ct < c0 || ct > c1) continue;
    const ib = ((Math.acos(ct) / D2R - RING.r0) / RING.dR) | 0;
    if (ib < 0 || ib >= acc.n) continue;
    let sec = Math.floor((Math.atan2(i + 0.5 - sx, sy - (j + 0.5)) / D2R + 180) / (360 / RING.nSec)); if (sec >= RING.nSec) sec = RING.nSec - 1;
    acc.sum[sec * acc.n + ib] += bp[q]; acc.wt[sec * acc.n + ib] += 1;
  }
}
/**
 * 从剖面找 22° 晕的内缘: 每个方向各找「由暗到亮升得最陡」的位置, 取中位数.
 * 返回 { edge (度, 按现在的镜头), spread (各方向之间的离散, 度), n (量到的方向数), amp } 或 null (没有 22° 晕 / 看不清).
 */
export function ringEdge(acc) {
  const n = acc.n, per = [], amps = [];
  for (let s = 0; s < RING.nSec; s++) {
    const p = new Float64Array(n), ok = new Uint8Array(n);
    let filled = 0;
    for (let i = 0; i < n; i++) {                       // 抹 0.5°
      let a = 0, b = 0;
      for (let k = -2; k <= 2; k++) if (i + k >= 0 && i + k < n) { a += acc.sum[s * n + i + k]; b += acc.wt[s * n + i + k]; }
      if (b >= 25) { p[i] = a / b; ok[i] = 1; filled++; }
    }
    if (filled < 0.9 * n) continue;
    // 噪声: 远离内缘处相邻差的起伏
    const dif = []; for (let i = 1; i < n; i++) if (ok[i] && ok[i - 1]) dif.push(Math.abs(p[i] - p[i - 1]));
    const noise = 1.4826 * median(dif) * 3 + 1e-9;
    let best = -1, slope = 0;
    const i0 = Math.round((19.5 - RING.r0) / RING.dR), i1 = Math.round((24.5 - RING.r0) / RING.dR);
    for (let i = i0; i <= i1; i++) {
      if (!(ok[i - 4] && ok[i + 4])) continue;
      const g = p[i + 4] - p[i - 4];                     // 0.8° 上的升幅
      if (g > slope) { slope = g; best = i; }
    }
    if (best < 0 || slope < 6 * noise) continue;
    // 抛物线细化
    const g = k => p[Math.min(n - 1, k + 4)] - p[Math.max(0, k - 4)], a = g(best - 1), b = g(best), c = g(best + 1), den = a - 2 * b + c;
    per.push(RING.r0 + (best + 0.5 + (Math.abs(den) > 1e-12 ? Math.max(-1, Math.min(1, 0.5 * (a - c) / den)) : 0)) * RING.dR);
    amps.push(slope / noise);
  }
  if (per.length < 4) return null;
  const edge = median(per), spread = 1.4826 * median(per.map(x => Math.abs(x - edge)));
  return { edge, spread, n: per.length, amp: median(amps), per };
}

/**
 * 天空图上每 15° 一个方向找 22° 晕的内缘: 这个方向上亮度随 θ 升得最陡的位置 (在 lo + 2° … hi − 2° 里找).
 * 返回 [{ phi (弧度), th (度), slope }], 只含量到的方向.
 */
export function sectorEdges(M, minSlope = 0.5, lo = 17, hi = 27) {
  const { nP, dT, dP } = SKY, nSec = 24, per = Math.round(360 / nSec / dP), t0 = Math.round(lo / dT), t1 = Math.round(hi / dT), pts = [];
  for (let sct = 0; sct < nSec; sct++) {
    const p = new Float64Array(t1 - t0 + 1).fill(NaN);
    for (let t = t0; t <= t1; t++) { let a = 0, n = 0; for (let k = 0; k < per; k++) { const q = t * nP + (sct * per + k) % nP; if (M.ok[q]) { a += M.v[q]; n++; } } if (n >= per / 2) p[t - t0] = a / n; }
    const g = i => p[i + 1] - p[i - 1];
    let best = -1, slope = 0;
    for (let i = Math.round(2 / dT); i <= p.length - 1 - Math.round(2 / dT); i++) { const v = g(i); if (v === v && v > slope) { slope = v; best = i; } }
    if (best < 0 || slope < minSlope) continue;
    const a = g(best - 1), b = slope, c = g(best + 1), den = a - 2 * b + c;
    const off = a === a && c === c && Math.abs(den) > 1e-12 ? Math.max(-1, Math.min(1, 0.5 * (a - c) / den)) : 0;
    pts.push({ phi: (sct + 0.5) * per * dP * D2R - 0.5 * dP * D2R, th: (t0 + best + 0.5 + off) * dT, slope });
  }
  return pts;
}

/**
 * 用 22° 晕的圆心校正太阳的位置. 过曝亮斑的重心会被旁边的薄云、镜头眩光带偏零点几度, 晕的内缘是个几何上的圆, 更可靠.
 * 在天空图上每 15° 一个方向量内缘到 (现在认为的) 太阳的距离 θ(φ) ≈ θ0 + a·cos φ + b·sin φ → 真正的圆心在 (a, b) 处.
 * 返回 { S (校正后的太阳方向), shift (度), radius (θ0), n (用上的方向数), rms, pts (用上的内缘点 [{ phi 弧度, th 度 }]), c (拟合的三个系数) } 或 null (没有清楚的 22° 晕).
 */
export function ringCentre(M) {
  const pts = sectorEdges(M);
  if (pts.length < 12) return null;
  const med = median(pts.map(q => q.th));
  let use = pts.filter(q => Math.abs(q.th - med) <= 1), fit = null;
  for (let it = 0; it < 3 && use.length >= 12; it++) {
    // 最小二乘 θ = c0 + c1·cos φ + c2·sin φ
    const A = [0, 0, 0, 0, 0, 0, 0, 0, 0], y = [0, 0, 0];
    for (const q of use) { const f = [1, Math.cos(q.phi), Math.sin(q.phi)]; for (let i = 0; i < 3; i++) { y[i] += f[i] * q.th; for (let j = 0; j < 3; j++) A[3 * i + j] += f[i] * f[j]; } }
    const det = A[0] * (A[4] * A[8] - A[5] * A[7]) - A[1] * (A[3] * A[8] - A[5] * A[6]) + A[2] * (A[3] * A[7] - A[4] * A[6]);
    if (Math.abs(det) < 1e-9) return null;
    const sol = k => { const B = A.slice(); for (let i = 0; i < 3; i++) B[3 * i + k] = y[i]; return (B[0] * (B[4] * B[8] - B[5] * B[7]) - B[1] * (B[3] * B[8] - B[5] * B[6]) + B[2] * (B[3] * B[7] - B[4] * B[6])) / det; };
    const c = [sol(0), sol(1), sol(2)], res = use.map(q => q.th - c[0] - c[1] * Math.cos(q.phi) - c[2] * Math.sin(q.phi)), rms = Math.sqrt(res.reduce((a, b) => a + b * b, 0) / res.length);
    fit = { c, rms, n: use.length };
    const lim = Math.max(0.25, 2.5 * rms), keep = use.filter((_, i) => Math.abs(res[i]) <= lim);
    if (keep.length === use.length) break;
    use = keep;
  }
  if (!fit || fit.n < 12 || fit.rms > 0.3) return null;
  const a = fit.c[1], b = fit.c[2], shift = Math.hypot(a, b);
  if (shift > 1.5) return null;
  const { S, e1, e2 } = M;
  return { S: unit([S[0] + D2R * (a * e1[0] + b * e2[0]), S[1] + D2R * (a * e1[1] + b * e2[1]), S[2] + D2R * (a * e1[2] + b * e2[2])]), shift, radius: fit.c[0], n: fit.n, rms: fit.rms, pts: use, c: fit.c };
}

// ── 22° 晕当尺子: 每一帧自己量内缘 ─────────────────────────────────────────
//   晕是天上一个固定的圆 (内缘离太阳 RING_EDGE), 比帧间配准可靠: 配准只知道两帧「相对」怎么转, 一路接过去会攒下误差,
//   镜头尺度差 1% 太阳两侧就各错开零点几度 — 叠出来的晕成了双影. 这里每帧单独把内缘量出来 (像素位置), 用来
//     ① 定镜头的尺度 (圆心每帧自己定, 不靠亮斑的重心, 也不靠配准);  ② 给每帧的朝向加约束: 这些点必须落在离太阳那么远的圆上.

/**
 * 一帧自己的 22° 晕内缘点. 以 (现在认为的) 太阳方向 S 为心把这一帧单独摊成极坐标图, 每 15° 一个方向找内缘, 再换回这一帧的像素.
 * F: 特征; C: 这一帧的朝向 (还没有配准时给单位阵, S 就是相机坐标里的方向); Zp: 定方位角零点用, 随便一个不与 S 平行的方向.
 * wide: 镜头的尺度还没准 (可能差一成) 时把搜索范围放宽. 返回 [{ x, y (像素中心坐标), slope }]
 */
export function frameRingPts(F, C, cam, S, Zp, wide = false) {
  const L = F.L[0], sky = newSky(S, Zp);
  splatSky(sky, F, C, cam, 0);
  const M = finishSky(sky), E = wide ? sectorEdges(M, 0.6, 15, 29) : sectorEdges(M, 0.6), pix = pixFn(cam, L.w, L.h), o = [0, 0], out = [];
  for (const q of E) {
    const st = Math.sin(q.th * D2R), ct = Math.cos(q.th * D2R), cp = Math.cos(q.phi), sp = Math.sin(q.phi);
    const d = [ct * S[0] + st * (cp * sky.e1[0] + sp * sky.e2[0]), ct * S[1] + st * (cp * sky.e1[1] + sp * sky.e2[1]), ct * S[2] + st * (cp * sky.e1[2] + sp * sky.e2[2])];
    if (pix([C[0] * d[0] + C[1] * d[1] + C[2] * d[2], C[3] * d[0] + C[4] * d[1] + C[5] * d[2], C[6] * d[0] + C[7] * d[1] + C[8] * d[2]], o)) out.push({ x: o[0], y: o[1], slope: q.slope });
  }
  return out;
}

/** 球面上给一组方向配一个小圆. c0: 圆心初值; rad: 半径 (度), fixed = false 时半径也放开. 返回 { c, rad, res: 每点的残差 (度), rms } */
function fitCircle(dirs, c0, rad, fixed) {
  let c = c0.slice(), res = null;
  for (let it = 0; it < 8; it++) {
    const a = Math.abs(c[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], t1 = unit(cross(a, c)), t2 = cross(c, t1);
    // 残差 r = ∠(c, d) − rad;  圆心沿切向挪 (u, v) 时 ∠ 减少 d 在切平面上的单位投影 · (u, v)
    let a11 = 0, a12 = 0, a13 = 0, a22 = 0, a23 = 0, a33 = 0, b1 = 0, b2 = 0, b3 = 0;
    for (const q of dirs) {
      const ang = Math.acos(Math.max(-1, Math.min(1, dot(c, q)))) / D2R, u = dot(q, t1), v = dot(q, t2), l = Math.hypot(u, v) || 1, j1 = -u / l, j2 = -v / l, j3 = fixed ? 0 : -1, r = ang - rad;
      a11 += j1 * j1; a12 += j1 * j2; a13 += j1 * j3; a22 += j2 * j2; a23 += j2 * j3; a33 += j3 * j3; b1 -= j1 * r; b2 -= j2 * r; b3 -= j3 * r;
    }
    let dx, dy, dr = 0;
    if (fixed) { const det = a11 * a22 - a12 * a12; if (Math.abs(det) < 1e-12) break; dx = (b1 * a22 - b2 * a12) / det; dy = (a11 * b2 - a12 * b1) / det; }
    else {
      const det = a11 * (a22 * a33 - a23 * a23) - a12 * (a12 * a33 - a23 * a13) + a13 * (a12 * a23 - a22 * a13); if (Math.abs(det) < 1e-12) break;
      dx = (b1 * (a22 * a33 - a23 * a23) - a12 * (b2 * a33 - a23 * b3) + a13 * (b2 * a23 - a22 * b3)) / det;
      dy = (a11 * (b2 * a33 - a23 * b3) - b1 * (a12 * a33 - a23 * a13) + a13 * (a12 * b3 - b2 * a13)) / det;
      dr = (a11 * (a22 * b3 - b2 * a23) - a12 * (a12 * b3 - b2 * a13) + b1 * (a12 * a23 - a22 * a13)) / det;
    }
    const lim = 3, sc = Math.max(1, Math.hypot(dx, dy) / lim);
    c = unit([c[0] + D2R * (dx * t1[0] + dy * t2[0]) / sc, c[1] + D2R * (dx * t1[1] + dy * t2[1]) / sc, c[2] + D2R * (dx * t1[2] + dy * t2[2]) / sc]); rad += dr / sc;
    if (Math.hypot(dx, dy, dr) < 1e-5) break;
  }
  res = dirs.map(q => Math.acos(Math.max(-1, Math.min(1, dot(c, q)))) / D2R - rad);
  return { c, rad, res, rms: Math.sqrt(res.reduce((x, y) => x + y * y, 0) / Math.max(1, res.length)) };
}
/** 一组点绕圆心铺开了多大的角 (度): 360 − 最大的空档. pts: 像素点; (cx, cy): 圆心的像素 */
function spanAround(pts, cx, cy) {
  const al = pts.map(q => Math.atan2(q.x - cx, cy - q.y)).sort((a, b) => a - b);
  let gap = 2 * Math.PI - (al[al.length - 1] - al[0]);
  for (let i = 1; i < al.length; i++) gap = Math.max(gap, al[i] - al[i - 1]);
  return 360 - gap / D2R;
}

/**
 * 用 22° 晕定镜头的尺度. frames: [{ k, cx, cy (圆心初值的像素: 太阳亮斑), pts: frameRingPts 的结果 }].
 *   正确的镜头下, 每帧的内缘点都在一个半径 RING_EDGE 的圆上 (圆心每帧自己配). 尺度不对 → 圆的大小不对;
 *   镜头公式不对 → 太阳偏在画面一侧的帧里圆不圆. lenses: 一并比较的镜头公式 (第一个 = 现在的).
 * 返回 null (没有清楚的晕) 或 { lens, scale, rms (度), frames, pts, before (现在的镜头下的 rms), radius (现在的镜头下量到的半径中位数),
 *   sharp (尺度差 ±3% 时 rms 是最低处的几倍), byLens: { 镜头: { scale, rms } }, used: [{ k, c (相机坐标里的圆心), n }] }
 */
export function ringLens(frames, cam, w, h, lenses = [cam.lens], dbg = null) {
  const o = [0, 0, 0], raysOf = (c, f) => { const ray = rayFn(c, w, h), out = []; for (const q of f.pts) if (ray(q.x, q.y, o)) out.push(o.slice()); return out; };
  const centre = (c, f) => { const ray = rayFn(c, w, h); return ray(f.cx, f.cy, o) ? o.slice() : [0, 0, 1]; };
  // 现在的镜头下先放开半径配圆, 剔掉不在圆上的点 (云边、别的弧、幻日的内缘)
  const good = [], radii = [];
  for (const f of frames) {
    if (!f.pts || f.pts.length < 8) continue;
    let pts = f.pts, fit = null;
    {
      // 淡的晕: 有些方向量到的不是晕 (云边、切弧、屋顶), 偏出好几度 — 先取「离亮斑差不多一样远」的那一多半 (±0.8°), 再配圆
      const g = { cx: f.cx, cy: f.cy, pts }, d = raysOf(cam, g), c0 = centre(cam, g);
      if (d.length !== pts.length) continue;
      const ang = d.map(q => Math.acos(Math.max(-1, Math.min(1, dot(c0, q)))) / D2R), srt = ang.slice().sort((a, b) => a - b);
      let bn = 0, bc = 0;
      for (let i = 0, j = 0; i < srt.length; i++) { while (j < srt.length && srt[j] - srt[i] <= 1.6) j++; if (j - i > bn) { bn = j - i; bc = 0.5 * (srt[i] + srt[j - 1]); } }
      if (bn < 8 || bn < 0.5 * pts.length) { if (dbg) dbg.push({ k: f.k, n0: pts.length, n: bn, rad: bc, rms: NaN, span: 0 }); continue; }
      pts = pts.filter((_, i) => Math.abs(ang[i] - bc) <= 0.8 + 1e-9);
    }
    for (let it = 0; it < 3 && pts.length >= 8; it++) {
      const g = { cx: f.cx, cy: f.cy, pts }, d = raysOf(cam, g);
      if (d.length !== pts.length) { pts = []; break; }
      fit = fitCircle(d, centre(cam, g), RING_EDGE, false);
      const lim = Math.max(0.3, 2.5 * 1.4826 * median(fit.res.map(Math.abs))), keep = pts.filter((_, i) => Math.abs(fit.res[i]) <= lim);
      if (keep.length === pts.length) break;
      pts = keep; fit = null;
    }
    if (dbg) dbg.push({ k: f.k, n0: f.pts.length, n: pts.length, rad: fit ? fit.rad : NaN, rms: fit ? fit.rms : NaN, span: pts.length ? spanAround(pts, f.cx, f.cy) : 0 });
    if (!fit || pts.length < 8 || fit.rms > 0.35 || fit.rad < 17 || fit.rad > 27 || spanAround(pts, f.cx, f.cy) < 150) continue;
    good.push({ k: f.k, cx: f.cx, cy: f.cy, pts }); radii.push(fit.rad);
  }
  const nPts = good.reduce((a, f) => a + f.pts.length, 0);
  if (good.length < 3 || nPts < 36) return null;
  const cost = c => { let s = 0; for (const f of good) { const r = fitCircle(raysOf(c, f), centre(c, f), RING_EDGE, true); s += r.rms * r.rms * f.pts.length; } return Math.sqrt(s / nPts); };
  const best = lens => {
    let lo = Math.log(cam.scale / 1.3), hi = Math.log(cam.scale * 1.3); const g = 0.381966, f = x => cost({ lens, scale: Math.exp(x) });
    let x1 = lo + g * (hi - lo), x2 = hi - g * (hi - lo), f1 = f(x1), f2 = f(x2);
    for (let it = 0; it < 22; it++) { if (f1 < f2) { hi = x2; x2 = x1; f2 = f1; x1 = lo + g * (hi - lo); f1 = f(x1); } else { lo = x1; x1 = x2; f1 = f2; x2 = hi - g * (hi - lo); f2 = f(x2); } }
    return f1 < f2 ? { scale: Math.exp(x1), rms: f1 } : { scale: Math.exp(x2), rms: f2 };
  };
  const byLens = {}; let pick = null;
  for (const lens of lenses) { if (!LENS[lens] || !LENS[lens].g) continue; const b = best(lens); byLens[lens] = b; if (!pick) pick = { lens, ...b }; else if (b.rms < 0.6 * pick.rms) pick = { lens, ...b }; }
  const c1 = { lens: pick.lens, scale: pick.scale };
  const used = good.map(f => ({ k: f.k, n: f.pts.length, c: fitCircle(raysOf(c1, f), centre(c1, f), RING_EDGE, true).c }));
  return { lens: pick.lens, scale: pick.scale, rms: pick.rms, frames: good.length, pts: nPts, before: cost(cam), radius: median(radii),
    sharp: 0.5 * (cost({ lens: pick.lens, scale: pick.scale * 1.03 }) + cost({ lens: pick.lens, scale: pick.scale / 1.03 })) / Math.max(1e-6, pick.rms), byLens, used };
}

/**
 * 内缘点 → 朝向的约束: 第 k 帧里的像素点, 换成相机坐标里的方向 v; 解朝向时要求 ∠(Cᵀ·v, S) = rad.
 * frames: [{ k, pts }]; C[k]: 现在的朝向; S: 太阳 (镜头坐标系). rad 不给 = 各点现在量到的角距的中位数 (镜头尺度没用晕校过时不硬套 21.7°).
 * 每帧单独找与同一圆心相容的点，排除屋檐、幻日等干扰。返回 { unary: [{ k, v, S, ang (弧度), sigma (弧度) }], rad, frames, pts }
 */
export function ringUnary(frames, C, cam, w, h, S, rad = null, sigmaDeg = 0.12) {
  const ray = rayFn(cam, w, h), o = [0, 0, 0], all = [];
  for (const f of frames) {
    if (!C[f.k] || !f.pts || f.pts.length < 4) continue;
    const vs = []; for (const q of f.pts) if (ray(q.x, q.y, o)) vs.push(o.slice());
    const Ck = C[f.k], sc = [Ck[0] * S[0] + Ck[1] * S[1] + Ck[2] * S[2], Ck[3] * S[0] + Ck[4] * S[1] + Ck[5] * S[2], Ck[6] * S[0] + Ck[7] * S[1] + Ck[8] * S[2]];
    all.push({ k: f.k, vs, ang: vs.map(v => Math.acos(Math.max(-1, Math.min(1, dot(v, sc)))) / D2R), sc });
  }
  if (rad == null) { const a = []; for (const f of all) for (const x of f.ang) if (Math.abs(x - RING_EDGE) <= 2) a.push(x); if (a.length < 12) return { unary: [], rad: RING_EDGE, frames: 0, pts: 0 }; rad = median(a); }
  const unary = []; let nf = 0;
  for (const f of all) {
    const vs = f.vs.filter((_, i) => Math.abs(f.ang[i] - rad) <= 2.5);
    if (vs.length < 4) continue;
    // 固定半径时两点就能定圆心。枚举点对，避免先用全部点拟合时少数强边缘拉偏圆心、同时撑大离群门槛。
    const cr = Math.cos(rad * D2R), near = Math.cos(2.5 * D2R);
    let best = null;
    for (let i = 0; i < vs.length; i++) for (let j = 0; j < i; j++) {
      const a = vs[i], b = vs[j], ab = dot(a, b), t = cr / (1 + ab);
      const z2 = 1 - 2 * cr * t;
      if (z2 < 0 || ab > 0.999999) continue;
      const normal = unit(cross(a, b)), z = Math.sqrt(z2) * (dot(normal, f.sc) < 0 ? -1 : 1);
      const c = a.map((x, k) => t * (x + b[k]) + z * normal[k]);
      if (dot(c, f.sc) < near) continue;
      const keep = vs.filter(v => Math.abs(Math.acos(Math.min(1, dot(c, v))) / D2R - rad) <= 0.5);
      if (keep.length < 4 || keep.length * 2 < vs.length || (best && keep.length < best.n)) continue;
      const fit = fitCircle(keep, c, rad, true);
      if (dot(fit.c, f.sc) < near || fit.rms > 0.32) continue;
      if (!best || keep.length > best.n || fit.rms < best.rms) best = { ...fit, n: keep.length };
    }
    if (!best) continue;
    const keep = vs.filter(v => Math.abs(Math.acos(Math.min(1, dot(best.c, v))) / D2R - rad) <= 0.5);
    if (keep.length < 4) continue;
    nf++;
    for (const v of keep) unary.push({ k: f.k, v, S, ang: rad * D2R, sigma: sigmaDeg * D2R });
  }
  return { unary, rad, frames: nf, pts: unary.length };
}

// ── 天顶: 左右对称轴 + 幻日环 ─────────────────────────────────────────────

/**
 * 晕的左右对称轴 (过太阳的竖直大圆). 绕太阳转 ρ, 使 (θ, ρ + α) 与 (θ, ρ − α) 最像.
 * 只在先验上方 ±range 里找. 返回 { rho (度), corr (峰值相关), z (比别处高出多少个离散), n (两侧都有数据的面积), curve }
 */
export function mirrorAxis(M, range = 25, tMin = 6, tMax = 70) {
  const { nT, nP, dT, dP } = SKY, half = Math.round(range / dP), t0 = Math.round(tMin / dT), t1 = Math.min(nT, Math.round(tMax / dT)), curve = [];
  // 先去掉圆对称的成分 (每一圈减去这一圈的平均): 22° 晕是圆的, 绕太阳怎么转都「对称」, 不能让它说了算
  const v = new Float32Array(M.v.length);
  for (let t = t0; t < t1; t++) { let a = 0, n = 0; for (let p = 0; p < nP; p++) if (M.ok[t * nP + p]) { a += M.v[t * nP + p]; n++; } const m = n ? a / n : 0; for (let p = 0; p < nP; p++) v[t * nP + p] = M.v[t * nP + p] - m; }
  // 轴可以落在格点上, 也可以落在两格之间: 步长 0.5·dP
  for (let r2 = -2 * half; r2 <= 2 * half; r2++) {
    let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
    for (let t = t0; t < t1; t++) {
      const wgt = Math.sin((t + 0.5) * dT * D2R), row = t * nP;
      for (let a2 = 1; a2 < nP; a2 += 2) {            // a2 = 2·α/dP (奇偶与 r2 相同才落在格点上)
        const k2 = (r2 & 1) ? a2 : a2 + 1;
        if (k2 >= nP) break;
        const j1 = (((r2 + k2) >> 1) % nP + nP) % nP, j2 = (((r2 - k2) >> 1) % nP + nP) % nP;
        if (!(M.ok[row + j1] & M.ok[row + j2])) continue;
        const x = v[row + j1], y = v[row + j2];
        n += wgt; sa += wgt * x; sb += wgt * y; saa += wgt * x * x; sbb += wgt * y * y; sab += wgt * x * y;
      }
    }
    const c = n > 50 ? (sab - sa * sb / n) / Math.sqrt((saa - sa * sa / n) * (sbb - sb * sb / n) + 1e-12) : NaN;
    curve.push([r2 * dP / 2, c, n]);
  }
  let k = -1; for (let i = 0; i < curve.length; i++) if (Number.isFinite(curve[i][1]) && (k < 0 || curve[i][1] > curve[k][1])) k = i;
  if (k < 0) return null;
  const vals = curve.filter(c => Number.isFinite(c[1])).map(c => c[1]), med = median(vals), mad = 1.4826 * median(vals.map(x => Math.abs(x - med))) + 1e-6;
  let rho = curve[k][0];
  if (k > 0 && k < curve.length - 1 && Number.isFinite(curve[k - 1][1]) && Number.isFinite(curve[k + 1][1])) {
    const a = curve[k - 1][1], b = curve[k][1], c = curve[k + 1][1], den = a - 2 * b + c;
    if (Math.abs(den) > 1e-12) rho += 0.5 * (a - c) / den * dP / 2;
  }
  return { rho, corr: curve[k][1], med, z: (curve[k][1] - med) / mad, n: curve[k][2], atEdge: k === 0 || k === curve.length - 1, curve };
}

/** 天顶方向: 从太阳朝方位角 ρ (度) 走 c (度) */
export function zenithAt(M, rho, c) {
  const cr = Math.cos(rho * D2R), sr = Math.sin(rho * D2R), cc = Math.cos(c * D2R), sc = Math.sin(c * D2R), { S, e1, e2 } = M;
  return [cc * S[0] + sc * (cr * e1[0] + sr * e2[0]), cc * S[1] + sc * (cr * e1[1] + sr * e2[1]), cc * S[2] + sc * (cr * e1[2] + sr * e2[2])];
}

/**
 * 幻日环模板: 天顶在 (ρ, 太阳高度 h) 时, 沿「过太阳、绕天顶」的圆取天空图的值.
 * 幻日环是一条细线: 圆上的平均值减去上下各偏 2° 的两个圆的平均值 (ridge) 才算数 — 地平线上方那种宽的亮带不算.
 * 太阳周围 10° 不看 (眩光). 返回 { ridge (八段稳健平均), total (原始差分), mean, n (每点 0.5° 弧长), span (方位范围), support (连续亮弧的总长度, 度) }
 */
export function parhelicScore(M, rho, h) {
  const Z = zenithAt(M, rho, 90 - h), { S, e1, e2 } = M, sh0 = Math.sin(h * D2R);
  // 圆上的点 P(ψ) = sin h'·Z + cos h'·(cos ψ·u + sin ψ·v), u = 太阳的水平方向, v = Z × u; h' = h, h ± 2°
  const u = unit([S[0] - sh0 * Z[0], S[1] - sh0 * Z[1], S[2] - sh0 * Z[2]]), v = cross(Z, u);
  const dpsi = 0.5 / Math.max(0.2, Math.cos(h * D2R)), near = Math.cos(10 * D2R);
  const hs = [h, h + 2, h - 2].map(x => [Math.sin(x * D2R), Math.cos(x * D2R)]);
  let s = 0, side = 0, n = 0, first = 0, prev = 0, gap = 0;
  let support = 0, run = 0, last = -Infinity;
  const os = [0, 0, 0, 0, 0, 0, 0, 0], on = [0, 0, 0, 0, 0, 0, 0, 0];      // 按方位分八段
  for (let psi = -180 + dpsi / 2; psi < 180; psi += dpsi) {
    const cp = Math.cos(psi * D2R), sp = Math.sin(psi * D2R), w0 = cp * u[0] + sp * v[0], w1 = cp * u[1] + sp * v[1], w2 = cp * u[2] + sp * v[2];
    let ok = true; const val = [0, 0, 0];
    for (let q = 0; q < 3 && ok; q++) {
      const P = [hs[q][0] * Z[0] + hs[q][1] * w0, hs[q][0] * Z[1] + hs[q][1] * w1, hs[q][0] * Z[2] + hs[q][1] * w2], ct = dot(P, S);
      if (q === 0 && ct > near) { ok = false; break; }
      val[q] = skyAt(M, Math.acos(ct > 1 ? 1 : ct < -1 ? -1 : ct) / D2R, Math.atan2(dot(P, e2), dot(P, e1)) / D2R);
      if (val[q] !== val[q]) ok = false;
    }
    if (!ok) continue;
    const bg = 0.5 * (val[1] + val[2]);
    s += val[0]; side += bg;
    if (n) gap = Math.max(gap, psi - prev); else first = psi;
    prev = psi; n++;
    // 一侧碰到屋檐、电线的暗边也会让差分很大。看亮带本身和两侧的反差，限制个别强边缘的票数。
    const ridge = Math.min(1.5 * val[0], val[0] - bg - 0.25 * Math.abs(val[1] - val[2]));
    if (ridge >= 0.6 && val[0] > Math.max(val[1], val[2])) {
      if (psi - last > 2.1 * dpsi) run = 0;
      last = psi;
      // 至少连续 4°，中间允许缺一个采样点。只累计有信号的弧长。
      if (++run >= 8) support += run === 8 ? 4 : 0.5;
    }
    const o = Math.min(7, ((psi + 180) / 45) | 0); os[o] += Math.max(-2, Math.min(6, ridge)); on[o]++;
  }
  // 各段的中位数: 真的幻日环整圈都在; 只在一小段上贴着别的亮线 (比如地平线) 的假圆, 多数段是 0
  const parts = []; for (let o = 0; o < 8; o++) if (on[o] >= 12) parts.push(os[o] / on[o]);
  const span = n ? 360 - Math.max(gap, 360 + first - prev) : 0; // 跨过 ±180° 的一小段仍是一小段
  const ridge = parts.length >= 3 ? 0.5 * (median(parts) + parts.reduce((a, b) => a + b, 0) / parts.length) : 0;
  return { ridge, total: n ? (s - side) / n : 0, mean: n ? s / n : 0, n, span, support, parts: parts.length };
}

/**
 * 找幻日环: 在 (ρ0 ± rhoRange, h) 里扫, 取 ridge × √弧长 × weight 最大的.
 * weight(rho, h) ∈ (0, 1]: 这个候选有多合乎先验 (不给 = 一视同仁).
 * 返回 { rho, h, ridge, mean, arc (度), span, z (比其它候选高出多少个离散), rival (离它 6° 以外最好的候选是它的几成, 不加权), atEdge } 或 null.
 */
export function findParhelic(M, rho0 = 0, rhoRange = 25, weight = null, hLo = 1, hHi = 66) {
  const raw = r => (r.n >= 60 ? r.ridge * Math.sqrt(r.n) : -Infinity), all = [], cand = [];
  let best = null;
  for (let rho = rho0 - rhoRange; rho <= rho0 + rhoRange + 1e-9; rho += 1) for (let h = hLo; h <= hHi + 1e-9; h += 1) {
    const r = parhelicScore(M, rho, h), v = raw(r);
    if (v === -Infinity) continue;
    const sc = v * (weight ? weight(rho, h) : 1);
    all.push(sc); cand.push([rho, h, v]);
    if (!best || sc > best.sc) best = { rho, h, sc, v, r };
  }
  if (!best || all.length < 50) return null;
  const coarse = { rho: best.rho, h: best.h, sc: best.sc };
  // 逐级加密. 权重只管「选哪个峰」; 峰选定以后不再加权, 否则峰的位置会被往先验那边拉偏零点几度
  for (const step of [0.25, 0.05]) {
    const c = { rho: best.rho, h: best.h };
    for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) {
      const rho = c.rho + i * step, h = c.h + j * step; if (h < 0.2 || h > 80) continue;
      const r = parhelicScore(M, rho, h), v = raw(r);
      if (v > best.v) best = { rho, h, sc: v, v, r };
    }
  }
  const med = median(all), mad = 1.4826 * median(all.map(x => Math.abs(x - med))) + 1e-9;
  // 对手: 天顶离它 6° 以外的候选里, 不加权的分数最高的 (ρ 是绕太阳转的角, 换算到天顶的位移要乘 cos h)
  let rival = 0;
  const ch = Math.cos(best.h * D2R);
  for (const [rho, h, v] of cand) if (Math.hypot((rho - best.rho) * ch, h - best.h) > 6 && v > rival) rival = v;
  return { rho: best.rho, h: best.h, ridge: best.r.ridge, mean: best.r.mean, arc: best.r.n * 0.5, span: best.r.span, support: best.r.support, z: (coarse.sc - med) / mad, rival: best.v > 0 ? rival / best.v : 1,
    atEdge: rhoRange >= 5 && Math.abs(coarse.rho - rho0) >= rhoRange - 0.5 };
}

/** 幻日到太阳的角距 (度) ↔ 太阳高度 h (度). n = 1.31 */
export function parhelionDist(h, n = 1.31) {
  const sh = Math.sin(h * D2R), ch = Math.cos(h * D2R), k = Math.sqrt(n * n - sh * sh) / ch * 0.5;
  if (k >= 1) return NaN;
  const dA = 2 * Math.asin(k) - 60 * D2R;
  return Math.acos(sh * sh + ch * ch * Math.cos(dA)) / D2R;
}

/**
 * 找 22° 幻日: 太阳左右两侧、离太阳 21.5°–34° 的最亮的紧凑亮点 (天空图上).
 * rho: 竖直方向 (对称轴). 返回 { left, right: { dist, pa (相对 ρ 的方位角), v } 或 null }
 */
export function findParhelia(M, rho) {
  const side = sgn => {
    let best = null;
    for (let th = 21.5; th <= 34; th += 0.5) for (let pa = 60; pa <= 100; pa += 1) {
      // 3 × 3 邻域平均
      let s = 0, n = 0;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const val = skyAt(M, th + a * 0.5, rho + sgn * (pa + b)); if (val === val) { s += val; n++; } }
      if (n < 6) continue;
      const m = s / n;
      if (!best || m > best.v) best = { dist: th, pa, v: m };
    }
    return best && best.v >= 4 ? best : null;
  };
  return { right: side(1), left: side(-1) };
}

/** 对称轴算数的门槛 (去掉圆对称成分以后的相关) */
const MIRROR_OK = 0.35;

/**
 * 综合: 给定归一好的天空图 M 和先验, 定出天顶.
 * 返回 { Z, h (太阳高度, 度), rho, how: { rho: 'parhelic' | 'mirror' | 'level', h: 'parhelic' | 'parhelia' | 'level' | 'given' }, conf ∈ [0, 1], detail }
 *   conf: 1 = 有幻日环, 天顶定到零点几度; 0.6 上下 = 对称轴 + 幻日; 0.3 = 全靠「画面端平」的先验.
 */
export function solveZenith(M, prior, { hFixed = null } = {}) {
  const c0 = Math.acos(Math.max(-1, Math.min(1, dot(prior.Z, M.S)))) / D2R, h0 = 90 - c0, detail = { h0 };
  let rho = 0, h = Math.max(0.5, Math.min(75, h0)), how = { rho: 'level', h: 'level' }, conf = 0.3 * prior.flat;
  const mir = mirrorAxis(M);
  detail.mirror = mir && { rho: mir.rho, corr: mir.corr, med: mir.med, z: mir.z, n: mir.n, atEdge: mir.atEdge };
  const mirOK = !!mir && !mir.atEdge && mir.corr >= MIRROR_OK;
  const strong = p => !!p && !p.atEdge && p.arc >= 40 && p.span >= 60 && p.z >= 7 && p.support >= 20 &&
    (p.ridge >= 1.5 || (p.ridge >= 0.9 && p.support >= 80 && p.support >= 0.5 * p.arc && p.rival < 0.75));
  // 手持拍的视频多半是端平的: 候选的天顶离「画面端平」的估计越远越不可信 (各帧说法一致时按 8° 的尺度, 不一致时放宽到 25°).
  // 没有这一条, 过太阳又贴着屋顶线、电线的斜圆会和真的幻日环打成平手, 视场差 1% 就换一个胜出
  const sig = prior.flat >= 0.5 ? 8 : 25;
  const weight = (r, hh) => { const Zc = zenithAt(M, r, 90 - hh), d = Math.acos(Math.max(-1, Math.min(1, dot(Zc, prior.Z)))) / D2R; return Math.exp(-0.5 * (d / sig) * (d / sig)); };
  // 幻日环: 对称轴可信时只在它左右 2.5° 里找 (两者应当一致; 大范围去找容易被过太阳又贴着地平线的斜圆骗), 否则在先验左右 25° 里找
  // (太阳高度已经定了 (hFixed) 也照样全范围找: 幻日环给出朝哪边是上, 高度用定好的)
  const pc = mirOK ? findParhelic(M, mir.rho, 2.5, weight) : findParhelic(M, 0, 25, weight);
  if (mirOK) { rho = mir.rho; how.rho = 'mirror'; conf = Math.max(conf, 0.5); }
  detail.parhelic = pc;
  const long = pc && pc.arc >= 40 && pc.span >= 60;
  if (strong(pc)) {
    rho = pc.rho; h = hFixed != null ? hFixed : pc.h; how = { rho: 'parhelic', h: hFixed != null ? 'given' : 'parhelic' }; conf = mirOK ? 1 : 0.9;
    // 低太阳时地平线也能投票。连续亮带不足可见弧长的一半，或没有对称轴且存在强对手时，提示用户核对。
    if ((!mirOK && pc.rival >= 0.75) || (pc.h < 10 && pc.support < pc.arc / 2)) conf = 0.6;
  } else if (long && mirOK && pc.support >= 15 && pc.z >= 6 && pc.ridge >= 0.6 && Math.abs(pc.h - h0) <= 4 && prior.flat >= 0.5) {
    // 淡的幻日环: 单看不够, 但它与对称轴 (左右 2.5° 内)、与「画面端平」的估计 (4° 内) 都对得上 → 采用
    rho = pc.rho; h = hFixed != null ? hFixed : pc.h; how = { rho: 'parhelic', h: hFixed != null ? 'given' : 'parhelic' }; conf = 0.8;
  } else if (hFixed != null) { h = hFixed; how.h = 'given'; } else {
    const ph = findParhelia(M, rho);
    detail.parhelia = ph;
    const ds = [ph.left, ph.right].filter(Boolean).map(p => p.dist);
    if (ph.left && ph.right && Math.abs(ph.left.dist - ph.right.dist) <= 1.5) {
      // 幻日到太阳的角距随太阳高度单调增 → 反解. 低太阳时很不灵敏 (角距差 0.13° ≈ 太阳高度差 1°), 所以按灵敏度与先验加权
      const d = 0.5 * (ds[0] + ds[1]);
      let lo = 0, hi = 60;
      for (let it = 0; it < 40; it++) { const mid = 0.5 * (lo + hi), v = parhelionDist(mid); if (v !== v || v > d) hi = mid; else lo = mid; }
      const hp = 0.5 * (lo + hi), slope = Math.max(0.02, (parhelionDist(Math.min(59, hp + 1)) - parhelionDist(Math.max(0, hp - 1))) / 2);
      const sP = 0.6 / slope, s0 = prior.flat >= 0.5 ? 3 : 15, wP = 1 / (sP * sP), w0 = 1 / (s0 * s0);
      detail.hParhelia = hp;
      h = (wP * hp + w0 * h) / (wP + w0);
      if (wP >= w0) { how.h = 'parhelia'; conf = Math.max(conf, mirOK ? 0.7 : 0.5); }
    }
  }
  return { Z: zenithAt(M, rho, 90 - h), h, rho, how, conf, detail };
}

/** 镜头坐标系 → 世界 (x 朝太阳方位, y 在太阳左边, z 天顶) 的转动矩阵 (行 = 世界的三根轴在镜头坐标系里的样子) */
export function worldFrom(S, Z) {
  const z = unit(Z), x = unit([S[0] - dot(S, z) * z[0], S[1] - dot(S, z) * z[1], S[2] - dot(S, z) * z[2]]), y = cross(z, x);
  return [x[0], x[1], x[2], y[0], y[1], y[2], z[0], z[1], z[2]];
}
