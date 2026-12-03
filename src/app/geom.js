// 几何核心: 太阳固定坐标、相机、镜头公式、画面映射. 浏览器与 Node 测试共用 (无 DOM).
//
// 世界系 (与光点引擎相同): x 指向太阳所在方位的地平方向, z 指向天顶, y 指向太阳左侧.
//   方位 az 从太阳算起, 向右为正;  dir(az, el) = (cos el · cos az, −cos el · sin az, sin el)
// 相机: { az, el, roll } (度) + 镜头 lens + 视场. 每张照片就是一台相机; 全景视图也是一台相机.
//   roll > 0: 画面里的景物顺时针转 (相机本身逆时针歪).

export const D2R = Math.PI / 180, R2D = 180 / Math.PI;
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const wrap180 = a => ((a % 360) + 540) % 360 - 180;
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export function normz(a) { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }

export function dirAE(az, el) {
  az *= D2R; el *= D2R;
  const c = Math.cos(el);
  return [c * Math.cos(az), -c * Math.sin(az), Math.sin(el)];
}
/** 方向 → [方位, 高度] (度) */
export function aeOf(d) { return [Math.atan2(-d[1], d[0]) * R2D, Math.asin(clamp(d[2], -1, 1)) * R2D]; }

/** 相机的右 / 上 / 前 三个单位向量 */
export function basis(c) {
  const f = dirAE(c.az, c.el), a = c.az * D2R;
  const r0 = [-Math.sin(a), -Math.cos(a), 0], u0 = cross(r0, f);
  const q = (c.roll || 0) * D2R, cq = Math.cos(q), sq = Math.sin(q);
  return {
    r: [r0[0] * cq + u0[0] * sq, r0[1] * cq + u0[1] * sq, r0[2] * cq + u0[2] * sq],
    u: [u0[0] * cq - r0[0] * sq, u0[1] * cq - r0[1] * sq, u0[2] * cq - r0[2] * sq],
    f,
  };
}

/** 镜头公式 r = f·g(θ).  id 与着色器里的编号一致. max = 能成像的最大 θ; fovMax = 视场上限 (度) */
export const LENS = {
  linear:    { id: 0, g: t => Math.tan(t), gi: r => Math.atan(r), max: 88 * D2R, fovMax: 150, formula: 'r = f·tan θ' },
  equidist:  { id: 1, g: t => t, gi: r => r, max: Math.PI, fovMax: 360, formula: 'r = f·θ' },
  equalarea: { id: 2, g: t => 2 * Math.sin(t / 2), gi: r => (r > 2 ? NaN : 2 * Math.asin(r / 2)), max: Math.PI, fovMax: 360, formula: 'r = 2f·sin(θ/2)' },
  stereo:    { id: 3, g: t => 2 * Math.tan(t / 2), gi: r => 2 * Math.atan(r / 2), max: 172 * D2R, fovMax: 330, formula: 'r = 2f·tan(θ/2)' },
  ortho:     { id: 4, g: t => Math.sin(t), gi: r => (r > 1 ? NaN : Math.asin(r)), max: 90 * D2R, fovMax: 180, formula: 'r = f·sin θ' },
  equirect:  { id: 5, max: Math.PI, fovMax: 360, formula: 'x = f·az,  y = f·el' },
};
export const PHOTO_LENSES = ['linear', 'equidist', 'equalarea', 'stereo', 'ortho'];
export const VIEW_LENSES = ['equalarea', 'equidist', 'stereo', 'linear', 'equirect'];

/**
 * 照片的尺度 scale = 长边的一半 / 焦距 (镜头公式 r = f·g(θ) 里长边端点的 g). 与分辨率无关, 也没有上限:
 * 鱼眼的像圈比画面小时 (如 16:9 的全天相机画面, 圆只占满短边), 长边端点在像圈之外, scale > g(最大角), 长边视场无定义.
 * 照片对象存 scale; 旧数据只有长边视场 fov 时由它换算.
 */
export function photoScale(P) {
  if (Number.isFinite(P.scale) && P.scale > 0) return P.scale;
  const L = LENS[P.lens];
  return L.g(Math.min(P.fov / 2 * D2R, L.max));
}
/** 照片相机的焦距 (像素) */
export function photoK(P) { return (Math.max(P.w, P.h) / 2) / photoScale(P); }
/** scale (或某条边的 scale) → 那条边的视场 (度); 边在像圈之外 → NaN */
export function fovOfScale(lens, s) {
  const L = LENS[lens], t = L.gi(s);
  return Number.isFinite(t) && t <= L.max + 1e-12 ? 2 * t * R2D : NaN;
}
/** 视场 (度) → scale */
export function scaleOfFov(lens, fov) { const L = LENS[lens]; return L.g(Math.min(fov / 2 * D2R, L.max)); }
/**
 * scale 的范围: 下限 = 长边视场 5°; 上限: 线性镜头 = 长边视场上限 (没有像圈);
 * 鱼眼 = 像圈直径缩到长边的 1/8 (像圈 = 镜头能成像的最大角 / 视场上限对应的圆).
 */
export function scaleRange(lens) {
  const L = LENS[lens], edge = L.g(Math.min(L.fovMax / 2 * D2R, L.max));
  return [L.g(2.5 * D2R), lens === 'linear' ? edge : 8 * edge];
}
/** 35 mm 等效焦距 (mm) ↔ scale: 等效焦距按照片对角线 = 43.27 mm 换算, 对所有镜头公式都成立 */
export function f35OfScale(s, w, h) { return 43.2666 * (Math.max(w, h) / 2) / (s * Math.hypot(w, h)); }
export function scaleOfF35(f35, w, h) { return 43.2666 * (Math.max(w, h) / 2) / (f35 * Math.hypot(w, h)); }

/**
 * 照片的长边视场 ↔ 短边视场 (度). 同一个镜头公式 r = f·g(θ): 两条边的半长之比 = g(θ短/2) / g(θ长/2).
 * ratio = 短边 / 长边 (≤ 1). 短边 → 长边时超出镜头能成像的范围返回 NaN (调用方夹到 fovMax).
 */
export function shortFovOf(lens, fovLong, ratio) {
  const L = LENS[lens];
  return 2 * L.gi(ratio * L.g(Math.min(fovLong / 2 * D2R, L.max))) * R2D;
}
export function longFovOf(lens, fovShort, ratio) {
  const L = LENS[lens], t = L.gi(L.g(Math.min(fovShort / 2 * D2R, L.max)) / ratio);
  return Number.isFinite(t) && t <= L.max + 1e-12 ? 2 * t * R2D : NaN;
}

/**
 * 画面映射 M = { lens, cam, B, cx, cy, K }: 画面像素 (x 右, y 下) ↔ 天空方向.
 * 鱼眼 / 线性: 离画面中心的距离 = K·g(θ);  等距柱状: K = 像素 / 弧度.
 */
export function makeMap(lens, cam, cx, cy, K) {
  return { lens, cam: { az: cam.az, el: cam.el, roll: cam.roll || 0 }, B: basis(cam), cx, cy, K };
}
export function project(d, M) {
  if (M.lens === 'equirect') {
    const [a, e] = aeOf(d);
    return [M.cx + wrap180(a - M.cam.az) * D2R * M.K, M.cy - (e - M.cam.el) * D2R * M.K];
  }
  const B = M.B, x = dot(d, B.r), y = dot(d, B.u), z = dot(d, B.f);
  const rho = Math.hypot(x, y), th = Math.atan2(rho, z), L = LENS[M.lens];
  if (th > L.max) return null;
  if (rho < 1e-12) return [M.cx, M.cy];
  const rr = M.K * L.g(th);
  return [M.cx + rr * x / rho, M.cy - rr * y / rho];
}
export function unproject(sx, sy, M) {
  if (M.lens === 'equirect') {
    const az = M.cam.az + (sx - M.cx) / M.K * R2D, el = M.cam.el - (sy - M.cy) / M.K * R2D;
    if (el > 90 || el < -90) return null;
    return dirAE(az, el);
  }
  const dx = sx - M.cx, dy = M.cy - sy, rho = Math.hypot(dx, dy), L = LENS[M.lens];
  const th = L.gi(rho / M.K);
  if (!(th <= L.max)) return null;
  const s = Math.sin(th), c = Math.cos(th), B = M.B;
  const lx = rho > 1e-9 ? s * dx / rho : 0, ly = rho > 1e-9 ? s * dy / rho : 0;
  return [B.r[0] * lx + B.u[0] * ly + B.f[0] * c, B.r[1] * lx + B.u[1] * ly + B.f[1] * c, B.r[2] * lx + B.u[2] * ly + B.f[2] * c];
}

/** 照片自己的映射 (照片像素坐标, 原点在左上角) */
export function photoMap(P) { return makeMap(P.lens, P, P.w / 2, P.h / 2, photoK(P)); }
/** 天空方向落在照片的哪个像素; 不在照片里返回 null */
export function photoPixel(d, P, M = photoMap(P)) {
  const p = project(d, M);
  if (!p || p[0] < 0 || p[1] < 0 || p[0] > P.w || p[1] > P.h) return null;
  return p;
}

/** 画幅 "3:2" → [3, 2] */
export function aspectOf(a) { const m = /^(\d+):(\d+)$/.exec(a || ''); return m ? [+m[1], +m[2]] : [1, 1]; }

/**
 * 全景视图的映射. 视场 fov = 画幅左右两边之间的角度 (等距柱状 = 经度跨度).
 * frame = [x, y, w, h] 是画幅在画面里的位置.
 */
export function viewMap(V, frame) {
  const [fx, fy, fw, fh] = frame, cx = fx + fw / 2, cy = fy + fh / 2;
  if (V.lens === 'equirect') return makeMap('equirect', { az: V.az, el: V.el, roll: 0 }, cx, cy, fw / (V.fov * D2R));
  const L = LENS[V.lens];
  return makeMap(V.lens, V, cx, cy, (fw / 2) / L.g(Math.min(V.fov / 2 * D2R, L.max)));
}

/** 22° 幻日相对太阳的方位差 (Bravais 斜射折射率), 太阳太高时没有幻日 → null */
export function parhelionDaz(h, n = 1.31, wedge = 60) {
  const sh = Math.sin(h * D2R), ch = Math.cos(h * D2R);
  if (ch < 1e-9) return null;
  const np = Math.sqrt(n * n - sh * sh) / ch, x = np * Math.sin(wedge / 2 * D2R);
  return x >= 1 ? null : (2 * Math.asin(x) - wedge * D2R) * R2D;
}

/** 35 mm 等效焦距 ↔ 长边视场 (度). aspect = 长边 / 短边 */
export function fovFrom35(f35, aspect) {
  const longMm = 43.2666 * aspect / Math.hypot(1, aspect);
  return 2 * Math.atan(longMm / 2 / f35) * R2D;
}
export function f35FromFov(fov, aspect) {
  const longMm = 43.2666 * aspect / Math.hypot(1, aspect);
  return longMm / 2 / Math.tan(fov / 2 * D2R);
}

/** 以方向 c 为心、角半径 R 的小圆上的点 (n 段) */
export function smallCircle(c, R, n = 360) {
  const up = Math.abs(c[2]) > 0.999 ? [1, 0, 0] : [0, 0, 1];
  const e1 = normz(cross(c, up)), e2 = cross(e1, c), cr = Math.cos(R * D2R), sr = Math.sin(R * D2R), out = new Float32Array(3 * (n + 1));
  for (let i = 0; i <= n; i++) {
    const t = 2 * Math.PI * i / n, ct = Math.cos(t), st = Math.sin(t);
    out[3 * i] = cr * c[0] + sr * (ct * e1[0] + st * e2[0]);
    out[3 * i + 1] = cr * c[1] + sr * (ct * e1[1] + st * e2[1]);
    out[3 * i + 2] = cr * c[2] + sr * (ct * e1[2] + st * e2[2]);
  }
  return out;
}
/** 高度圈 (等高度线, 整圈) */
export function almucantar(el, n = 360) {
  const out = new Float32Array(3 * (n + 1));
  for (let i = 0; i <= n; i++) { const d = dirAE(-180 + 360 * i / n, el); out[3 * i] = d[0]; out[3 * i + 1] = d[1]; out[3 * i + 2] = d[2]; }
  return out;
}
/** 方位线 (地平到天顶) */
export function meridian(az, e0 = 0, e1 = 90, n = 180) {
  const out = new Float32Array(3 * (n + 1));
  for (let i = 0; i <= n; i++) { const d = dirAE(az, e0 + (e1 - e0) * i / n); out[3 * i] = d[0]; out[3 * i + 1] = d[1]; out[3 * i + 2] = d[2]; }
  return out;
}

/** 由相机的右 / 上 / 前三个向量求方位、仰角、旋转 (basis 的反函数). 正对天顶或天底时保留原来的方位 */
export function camFromBasis(cam, r, u, f) {
  const el = Math.asin(clamp(f[2], -1, 1)) * R2D;
  const az = Math.hypot(f[0], f[1]) > 1e-9 ? Math.atan2(-f[1], f[0]) * R2D : cam.az;
  const a = az * D2R, r0 = [-Math.sin(a), -Math.cos(a), 0], u0 = cross(r0, dirAE(az, el));
  cam.az = wrap180(az); cam.el = el; cam.roll = Math.atan2(dot(r, u0), dot(r, r0)) * R2D;
  return cam;
}

/**
 * 「屏幕」方式移动: 把相机绕自身转, 让画面点 a 处的天空落到画面点 b 上 (最短的那一转, 旋转跟着变).
 * M 是相机当前的映射. 等距柱状没有「屏幕」可言, 退回天球方式.
 */
export function screenMove(cam, a, b, M, mapOf) {
  if (M.lens === 'equirect') { const d = unproject(a[0], a[1], M); return d ? aimAt(cam, d, b[0], b[1], mapOf) : false; }
  const da = unproject(a[0], a[1], M), db = unproject(b[0], b[1], M);
  if (!da || !db) return false;
  const B = M.B, toCam = d => [dot(d, B.r), dot(d, B.u), dot(d, B.f)];
  const c0 = toCam(da), c1 = toCam(db), k = cross(c1, c0), s = Math.hypot(k[0], k[1], k[2]), c = clamp(dot(c1, c0), -1, 1);
  if (s < 1e-12) return true;
  const n = [k[0] / s, k[1] / s, k[2] / s], th = Math.atan2(s, c), ct = Math.cos(th), st = Math.sin(th);
  const rot = v => { const kv = cross(n, v), kd = dot(n, v) * (1 - ct); return [v[0] * ct + kv[0] * st + n[0] * kd, v[1] * ct + kv[1] * st + n[1] * kd, v[2] * ct + kv[2] * st + n[2] * kd]; };
  const W = v => [B.r[0] * v[0] + B.u[0] * v[1] + B.f[0] * v[2], B.r[1] * v[0] + B.u[1] * v[1] + B.f[1] * v[2], B.r[2] * v[0] + B.u[2] * v[1] + B.f[2] * v[2]];
  camFromBasis(cam, W(rot([1, 0, 0])), W(rot([0, 1, 0])), W(rot([0, 0, 1])));
  return true;
}

/**
 * 把视图相机挪一下, 让天空方向 d 落到画面点 (sx, sy) 上 (只改方位和仰角, 不改旋转).
 * 用于「抓住辅助线拖动」和「点出太阳位置」. mapOf(cam) 给出相机对应的映射.
 */
export function aimAt(cam, d, sx, sy, mapOf, iters = 24) {
  const [a0, e0] = aeOf(d);
  for (let i = 0; i < iters; i++) {
    const g = unproject(sx, sy, mapOf(cam));
    if (!g) return false;
    const [a, e] = aeOf(g);
    const da = wrap180(a0 - a), de = e0 - e;
    cam.az = wrap180(cam.az + da);
    cam.el = clamp(cam.el + de, -90, 90);
    if (Math.abs(da) + Math.abs(de) < 1e-9) break;
  }
  return true;
}
