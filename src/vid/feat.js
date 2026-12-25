// 视频自动对齐 — 特征: 一帧小图 (RGB) → 四级金字塔, 每级 = 带通后的亮度对数 / 红蓝比对数 + 有效掩膜.
//   带通用「归一化卷积」: 过曝处、画面边缘、固定的台标不参与, 也不会渗到旁边.
//   第 0 级 = 小图本身 (长边 640), 每级缩一半. 精配用 0 级, 粗配用 1 级, 大范围搜索用 3、2 级.
// 无 DOM, 浏览器 / Worker / Node 共用.

/** 各级的带通 (σ 小, σ 大), 单位 = 该级的像素 */
export const BANDS = [[1.2, 10], [1.5, 12.5], [1.5, 12.5], [1.2, 10]];
/**
 * 各级里一个像素要算「有效」, 大 σ 那次模糊的窗口里至少要有这么大比例的有效像素.
 * 精配用的 0、1 级要求 92% (离画面边缘、过曝区、台标约 1.3σ 以内的都不要): 窗口被边缘切掉一截时,
 * 带通的结果里混进一个跟着画面走、不跟着天空走的成分, 会把配准往「没动」拉 (合成天空上少算转角 0.15–0.3%).
 * 只用来大范围搜索的 2、3 级画面小, 保持 45%.
 */
export const FULL = [0.92, 0.92, 0.45, 0.45];
const SAT = 236;                         // 三色平均 ≥ 236 当过曝 (转播信号的白只到 244 左右)

function boxPass(src, dst, w, h, r, horizontal) {
  const inv = 1 / (2 * r + 1);
  if (horizontal) {
    for (let y = 0; y < h; y++) {
      const o = y * w;
      let s = 0;
      for (let x = 0; x <= r && x < w; x++) s += src[o + x];
      for (let x = 0; x < w; x++) {
        dst[o + x] = s * inv;
        const a = x + r + 1, b = x - r;
        if (a < w) s += src[o + a];
        if (b >= 0) s -= src[o + b];
      }
    }
  } else {
    const col = new Float64Array(w);
    for (let y = 0; y <= r && y < h; y++) { const o = y * w; for (let x = 0; x < w; x++) col[x] += src[o + x]; }
    for (let y = 0; y < h; y++) {
      const o = y * w, a = y + r + 1, b = y - r;
      for (let x = 0; x < w; x++) dst[o + x] = col[x] * inv;
      if (a < h) { const oa = a * w; for (let x = 0; x < w; x++) col[x] += src[oa + x]; }
      if (b >= 0) { const ob = b * w; for (let x = 0; x < w; x++) col[x] -= src[ob + x]; }
    }
  }
}
function kernelPass(src, dst, w, h, k, horizontal) {
  const r = (k.length - 1) / 2;
  if (horizontal) {
    for (let y = 0; y < h; y++) {
      const o = y * w;
      for (let x = 0; x < w; x++) {
        let s = 0;
        const a = Math.max(0, x - r), b = Math.min(w - 1, x + r);
        for (let i = a; i <= b; i++) s += src[o + i] * k[i - x + r];
        dst[o + x] = s;
      }
    }
  } else {
    for (let y = 0; y < h; y++) {
      const a = Math.max(0, y - r), b = Math.min(h - 1, y + r), o = y * w;
      for (let x = 0; x < w; x++) dst[o + x] = 0;
      for (let i = a; i <= b; i++) { const kk = k[i - y + r], oi = i * w; for (let x = 0; x < w; x++) dst[o + x] += src[oi + x] * kk; }
    }
  }
}
/**
 * 高斯模糊, 画面外当 0 (配合归一化卷积). σ < 2.5 用精确核, 更大用三次方框近似 (误差约 3%).
 * 返回新数组; src 不变.
 */
export function blur(src, w, h, sigma) {
  const a = new Float32Array(w * h), b = new Float32Array(w * h);
  if (sigma < 2.5) {
    const r = Math.max(1, Math.ceil(3 * sigma)), k = new Float64Array(2 * r + 1);
    let s = 0;
    for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-i * i / (2 * sigma * sigma)); s += k[i + r]; }
    for (let i = 0; i < k.length; i++) k[i] /= s;
    kernelPass(src, a, w, h, k, true); kernelPass(a, b, w, h, k, false);
    return b;
  }
  // 三个方框的宽度 (Kutskir 的取法): 总方差 = σ²
  const n = 3, wi = Math.sqrt(12 * sigma * sigma / n + 1);
  let wl = Math.floor(wi); if (wl % 2 === 0) wl--;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  let cur = src;
  for (let i = 0; i < n; i++) {
    const r = ((i < m ? wl : wl + 2) - 1) / 2;
    boxPass(cur, a, w, h, r, true); boxPass(a, b, w, h, r, false);
    cur = b;
  }
  return b;
}

/** RGB (每像素 3 字节) 缩一半 (2×2 平均); 奇数边丢掉最后一行 / 列 */
export function halve(rgb, w, h) {
  const W = w >> 1, H = h >> 1, out = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (2 * y * w + 2 * x) * 3, j = i + w * 3, o = (y * W + x) * 3;
      for (let c = 0; c < 3; c++) out[o + c] = (rgb[i + c] + rgb[i + 3 + c] + rgb[j + c] + rgb[j + 3 + c] + 2) >> 2;
    }
  return { rgb: out, w: W, h: H };
}
/** 掩膜 (1 = 不要) 缩一半: 2×2 里有一个不要就不要 */
export function halveMask(m, w, h) {
  const W = w >> 1, H = h >> 1, out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = 2 * y * w + 2 * x; out[y * W + x] = m[i] | m[i + 1] | m[i + w] | m[i + w + 1]; }
  return out;
}

/** 一级的特征. skip: 可选的固定掩膜 (1 = 不要, 如台标) */
export function prepLevel(rgb, w, h, s1, s2, skip, full = 0.45) {
  const n = w * h, v = new Float32Array(n), lY = new Float32Array(n), c = new Float32Array(n);
  const long = Math.max(w, h), bd = Math.max(1, Math.round(long * 0.01)), dil = Math.max(1, Math.round(long / 128));
  // 过曝 → 向外扩 dil 个像素
  const sat = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (rgb[3 * i] + rgb[3 * i + 1] + rgb[3 * i + 2] >= 3 * SAT) sat[i] = 1;
  const satH = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    let run = -1e9;                                   // 最近一个过曝像素的位置
    const o = y * w;
    for (let x = 0; x < w; x++) { if (sat[o + x]) run = x; if (x - run <= dil) satH[o + x] = 1; }
    run = 1e9;
    for (let x = w - 1; x >= 0; x--) { if (sat[o + x]) run = x; if (run - x <= dil) satH[o + x] = 1; }
  }
  const satD = new Uint8Array(n);
  for (let x = 0; x < w; x++) {
    let run = -1e9;
    for (let y = 0; y < h; y++) { if (satH[y * w + x]) run = y; if (y - run <= dil) satD[y * w + x] = 1; }
    run = 1e9;
    for (let y = h - 1; y >= 0; y--) { if (satH[y * w + x]) run = y; if (run - y <= dil) satD[y * w + x] = 1; }
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x, r = rgb[3 * i], g = rgb[3 * i + 1], b = rgb[3 * i + 2];
      const ok = !satD[i] && !(skip && skip[i]) && x >= bd && y >= bd && x < w - bd && y < h - bd;
      v[i] = ok ? 1 : 0;
      if (ok) { lY[i] = Math.log(0.299 * r + 0.587 * g + 0.114 * b + 8); c[i] = Math.log((r + 8) / (b + 8)); }
    }
  const w1 = blur(v, w, h, s1), w2 = blur(v, w, h, s2);
  const y1 = blur(lY, w, h, s1), y2 = blur(lY, w, h, s2), c1 = blur(c, w, h, s1), c2 = blur(c, w, h, s2);
  // 存成 16 位整数 (× 8192, 分辨到 0.0001; 相关与整体缩放无关): 一帧的特征约 1.5 MB, Worker 里才放得下几十帧
  const bp = new Int16Array(n), ch = new Int16Array(n), m = new Uint8Array(n), q = x => (x > 3.99 ? 32700 : x < -3.99 ? -32700 : Math.round(x * 8192));
  for (let i = 0; i < n; i++) {
    const a = Math.max(w1[i], 1e-3), b = Math.max(w2[i], 1e-3);
    bp[i] = q(y1[i] / a - y2[i] / b); ch[i] = q(c1[i] / a - c2[i] / b);
    m[i] = v[i] > 0 && w2[i] > full ? 1 : 0;
  }
  return { w, h, bp, ch, m };
}

/**
 * 一帧的全部特征. rgb: Uint8Array (w·h·3), 长边约 640. skip: 可选固定掩膜 (0 级分辨率, 1 = 不要).
 * 返回 { w, h, L: [四级] }.
 */
export function features(rgb, w, h, skip) {
  const L = [];
  let cur = { rgb, w, h }, sk = skip || null;
  for (let k = 0; k < BANDS.length; k++) {
    L.push(prepLevel(cur.rgb, cur.w, cur.h, BANDS[k][0], BANDS[k][1], sk, FULL[k]));
    if (k < BANDS.length - 1) { if (sk) sk = halveMask(sk, cur.w, cur.h); cur = halve(cur.rgb, cur.w, cur.h); }
  }
  return { w, h, L };
}

/**
 * 固定不动的东西 (台标、字幕条、水印框): 镜头在转, 这些像素却几乎不变, 而且里面有清楚的边.
 * frames: 若干帧的 RGB (同尺寸, 取自全片各处). 返回 Uint8Array (1 = 不要), 或 null (帧太少 / 画面基本没动, 判断不了).
 */
export function staticMask(frames, w, h) {
  const n = w * h;
  // 先挑出彼此差别够大的帧 (镜头确实转开了): 与上一张入选的平均差 ≥ 6 级
  const lum = f => { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = 0.299 * f[3 * i] + 0.587 * f[3 * i + 1] + 0.114 * f[3 * i + 2]; return o; };
  const pick = [];
  for (const f of frames) {
    const l = lum(f);
    if (pick.length) { const p = pick[pick.length - 1]; let d = 0; for (let i = 0; i < n; i += 7) d += Math.abs(l[i] - p[i]); if (d / (n / 7) < 6) continue; }
    pick.push(l);
  }
  if (pick.length < 6) return null;
  // 每个像素: 各帧亮度的中位数与离散度 (到中位数的平均距离)
  const K = pick.length, med = new Float32Array(n), dev = new Float32Array(n), col = new Float32Array(K);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < K; k++) col[k] = pick[k][i];
    const s = col.slice().sort(), m = K % 2 ? s[(K - 1) / 2] : 0.5 * (s[K / 2 - 1] + s[K / 2]);
    let d = 0; for (let k = 0; k < K; k++) d += Math.abs(col[k] - m);
    med[i] = m; dev[i] = d / K;
  }
  // 「不动」: 离散度 < 3 级;  「有边」: 中位数图的梯度 ≥ 12 级. 两者都满足的像素为种子
  const seed = new Uint8Array(n), still = new Uint8Array(n);
  let nSeed = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = med[i + 1] - med[i - 1], gy = med[i + w] - med[i - w];
      if (dev[i] < 3) {
        still[i] = 1;
        if (Math.abs(gx) + Math.abs(gy) >= 12) { seed[i] = 1; nSeed++; }
      } else if (K >= 8 && Math.abs(gx) + Math.abs(gy) >= 24) {
        // 半透明台标会随底图变亮变暗，但同一位置的笔画边缘方向保持不变。
        const len = Math.hypot(gx, gy);
        let consistent = 0;
        for (const l of pick) {
          const dx = l[i + 1] - l[i - 1], dy = l[i + w] - l[i - w];
          if (gx * dx + gy * dy > len * Math.max(10, 0.75 * Math.hypot(dx, dy))) consistent++;
        }
        if (consistent >= 0.85 * K) { seed[i] = 1; nSeed++; }
      }
    }
  if (nSeed < 12) return new Uint8Array(n);
  // 种子向外扩 (在「不动」的范围内多扩一些: 台标框的底色也算进去), 最后再整体扩一圈
  const grow = (src, r, within) => {
    const a = new Uint8Array(n), b = new Uint8Array(n);
    for (let y = 0; y < h; y++) { const o = y * w; let run = -1e9; for (let x = 0; x < w; x++) { if (src[o + x]) run = x; if (x - run <= r) a[o + x] = 1; } run = 1e9; for (let x = w - 1; x >= 0; x--) { if (src[o + x]) run = x; if (run - x <= r) a[o + x] = 1; } }
    for (let x = 0; x < w; x++) { let run = -1e9; for (let y = 0; y < h; y++) { if (a[y * w + x]) run = y; if (y - run <= r) b[y * w + x] = 1; } run = 1e9; for (let y = h - 1; y >= 0; y--) { if (a[y * w + x]) run = y; if (run - y <= r) b[y * w + x] = 1; } }
    if (within) for (let i = 0; i < n; i++) if (!within[i] && !src[i]) b[i] = 0;
    return b;
  };
  const long = Math.max(w, h), pad = Math.max(2, Math.round(long / 64));
  // 先在「不动」的范围内扩 (台标的底色), 再无条件扩一小圈 (半透明底框上的字: 一个个字母连成一片)
  const m = grow(grow(seed, Math.round(long / 40), still), Math.max(2, Math.round(long / 100)), null);
  // 台标 / 字幕条多半是方框: 每个连通块换成它的外接矩形 (向外留 pad 个像素)
  const lab = new Int32Array(n), out = new Uint8Array(n), stack = [];
  let nl = 0;
  for (let i0 = 0; i0 < n; i0++) {
    if (!m[i0] || lab[i0]) continue;
    nl++; lab[i0] = nl; stack.push(i0);
    let x0 = w, x1 = 0, y0 = h, y1 = 0, area = 0;
    while (stack.length) {
      const i = stack.pop(), x = i % w, y = (i - x) / w;
      area++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && m[i - 1] && !lab[i - 1]) { lab[i - 1] = nl; stack.push(i - 1); }
      if (x < w - 1 && m[i + 1] && !lab[i + 1]) { lab[i + 1] = nl; stack.push(i + 1); }
      if (y > 0 && m[i - w] && !lab[i - w]) { lab[i - w] = nl; stack.push(i - w); }
      if (y < h - 1 && m[i + w] && !lab[i + w]) { lab[i + w] = nl; stack.push(i + w); }
    }
    if (area < 20) continue;                          // 零星的几个像素不算
    for (let y = Math.max(0, y0 - pad); y <= Math.min(h - 1, y1 + pad); y++) for (let x = Math.max(0, x0 - pad); x <= Math.min(w - 1, x1 + pad); x++) out[y * w + x] = 1;
  }
  let cnt = 0; for (let i = 0; i < n; i++) cnt += out[i];
  return cnt > 0.35 * n ? null : out;               // 遮掉太多: 多半是画面本来就没怎么动, 不可信
}
