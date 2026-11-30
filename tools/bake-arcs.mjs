// 预烘焙晕弧辅助线: 用 Light-Point-Trace 的引擎 (src/arcs.js) 把每个预设在 −10° … 90° 每 0.1° 太阳高度的线都算好,
// 写成 src/baked/arcs.bin + arcs.json (构建时内联进页面). 页面里预设弧不再现算 (Worker 只算用户自填的光路).
//   node tools/bake-arcs.mjs            全部 (多线程, 几分钟)
//   node tools/bake-arcs.mjs tangent    只重烘一个预设 (其余从现有表里抄)
// 每帧: 引擎的线 → 去掉重合的部分 → 在尖角处断开 → 每段沿弧长等分 K 个点 (两头是引擎给的精确端点),
// K 取「样条连起来离引擎的线 ≤ TOL」的最小值; 能接上上一帧同一段时沿用它的 K, 只存帧间变化 (见 src/baked.js).
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import os from 'node:os';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const H0 = -10, DH = 0.1, NF = 1001;
const TOL = 0.02;               // 样条离引擎的线最多差多少 (度)
const PRE = 0.002;              // 引擎的线先按这个容差抽稀 (只为省内存)
const DUP = 0.02;               // 视为重合的距离 (度; 去掉的重合部分离留下的线不超过这个)
const CORNER = 35;              // 转角超过这个 (度) 就在那里断开 (尖点 / 两条线的接点)
const FRESH = +(process.env.FRESH || 0.7);   // 新段按 FRESH·TOL 取点数 (留余量, 下一帧才接得上)
const R2D = 180 / Math.PI, D2R = Math.PI / 180;

const angOf = (a, b) => Math.atan2(Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]), a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) * R2D;
/** 点 p 到大圆弧 a–b 的距离 (度) */
function distArc(p, a, b) {
  let nx = a[1] * b[2] - a[2] * b[1], ny = a[2] * b[0] - a[0] * b[2], nz = a[0] * b[1] - a[1] * b[0];
  const nl = Math.hypot(nx, ny, nz);
  if (nl < 1e-12) return angOf(p, a);
  nx /= nl; ny /= nl; nz /= nl;
  const s = p[0] * nx + p[1] * ny + p[2] * nz;
  const fx = p[0] - s * nx, fy = p[1] - s * ny, fz = p[2] - s * nz;
  const inA = (a[1] * fz - a[2] * fy) * nx + (a[2] * fx - a[0] * fz) * ny + (a[0] * fy - a[1] * fx) * nz;
  const inB = (fy * b[2] - fz * b[1]) * nx + (fz * b[0] - fx * b[2]) * ny + (fx * b[1] - fy * b[0]) * nz;
  if (inA >= 0 && inB >= 0) return Math.asin(Math.min(1, Math.abs(s))) * R2D;
  return Math.min(angOf(p, a), angOf(p, b));
}
function simplify(P, tol) {
  const n = P.length, keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const st = [[0, n - 1]];
  while (st.length) {
    const [i, j] = st.pop();
    if (j - i < 2) continue;
    let w = -1, wd = 0;
    for (let k = i + 1; k < j; k++) { const d = distArc(P[k], P[i], P[j]); if (d > wd) { wd = d; w = k; } }
    if (wd > tol || angOf(P[i], P[j]) > 30) { const m = wd > tol ? w : (i + j) >> 1; keep[m] = 1; st.push([i, m], [m, j]); }
  }
  return P.filter((_, k) => keep[k]);
}
class SkyGrid {
  constructor(cellDeg) { this.c = cellDeg * D2R; this.m = new Map(); }
  key(x, y, z) { return `${Math.floor(x / this.c)},${Math.floor(y / this.c)},${Math.floor(z / this.c)}`; }
  addSeg(a, b) {
    const steps = Math.max(1, Math.ceil(angOf(a, b) * D2R / this.c)), seen = new Set();
    for (let s = 0; s <= steps; s++) {
      const t = s / steps, k = this.key(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
      if (seen.has(k)) continue; seen.add(k);
      (this.m.get(k) || this.m.set(k, []).get(k)).push([a, b]);
    }
  }
  near(p, tol) {
    const c = this.c, ix = Math.floor(p[0] / c), iy = Math.floor(p[1] / c), iz = Math.floor(p[2] / c);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const L = this.m.get(`${ix + dx},${iy + dy},${iz + dz}`);
      if (L) for (const [a, b] of L) if (distArc(p, a, b) < tol) return true;
    }
    return false;
  }
}

const lenOf = S => { let L = 0; for (let i = 1; i < S.length; i++) L += angOf(S[i - 1], S[i]); return L; };
/** 在尖角 / 折返处断开 (引擎的一条线有时走到头再原路返回: 对称的两支取向) */
function splitCorners(S) {
  const out = [];
  let s0 = 0;
  for (let k = 1; k + 1 < S.length; k++) {
    const u = [S[k][0] - S[k - 1][0], S[k][1] - S[k - 1][1], S[k][2] - S[k - 1][2]], v = [S[k + 1][0] - S[k][0], S[k + 1][1] - S[k][1], S[k + 1][2] - S[k][2]];
    if (Math.hypot(...u) > 1e-12 && Math.hypot(...v) > 1e-12 && angOf(u, v) > CORNER) { out.push(S.slice(s0, k + 1)); s0 = k; }
  }
  out.push(S.slice(s0));
  return out;
}
/** 引擎的线 → 不重合、无尖角的段 (每段: 点数组, 已抽稀到 PRE) */
export let DEBUG_STAGES = null;
export const debugStages = on => { DEBUG_STAGES = on ? [] : null; return () => DEBUG_STAGES; };
/** 只留 y ≤ 0 那半边 (方位 ≥ 0); 跨过太阳所在竖直面的地方切在 y = 0 上 (左右对称的晕, 另一半在页面里镜像出来) */
function clipHalf(P) {
  const out = [];
  let cur = null;
  const cut = (a, b) => { const t = a[1] / (a[1] - b[1]), x = a[0] + (b[0] - a[0]) * t, z = a[2] + (b[2] - a[2]) * t, l = Math.hypot(x, z); return [x / l, 0, z / l]; };
  for (let k = 0; k < P.length; k++) {
    const p = P[k], inside = p[1] <= 1e-9;
    if (inside) {
      if (!cur) { cur = []; if (k > 0 && P[k - 1][1] > 1e-9) cur.push(cut(P[k - 1], p)); }
      cur.push(p);
    } else if (cur) { cur.push(cut(P[k - 1], p)); out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out.filter(S => S.length >= 2);
}
export function piecesOf(lines, half = false) {
  const grid = new SkyGrid(0.05), out = [];
  const subs = [];
  // 先加密到相邻点 ≤ 0.04° (缓存里的线已抽稀, 长的小段两头都挨着别的线时, 只看顶点会把中间鼓出去的部分当成重合扔掉)
  const dense = P => {
    const out = [P[0]];
    for (let k = 1; k < P.length; k++) {
      const a = P[k - 1], b = P[k], m = Math.ceil(angOf(a, b) / 0.04);
      for (let t = 1; t < m; t++) { const x = a[0] + (b[0] - a[0]) * t / m, y = a[1] + (b[1] - a[1]) * t / m, z = a[2] + (b[2] - a[2]) * t / m, l = Math.hypot(x, y, z); out.push([x / l, y / l, z / l]); }
      out.push(b);
    }
    return out;
  };
  // 只存半边时先切到 y ≤ 0 再去重 (反过来的话, 竖直面两侧互为镜像的两小截会互相当成重合, 再被切掉, 两边都没了)
  const src = half ? lines.flatMap(clipHalf) : lines;
  for (const P of src) if (P.length >= 2) subs.push(...splitCorners(P).map(dense));
  for (const P of subs) {
    if (P.length < 2) continue;
    const dup = P.map(p => grid.near(p, DUP));
    let i = 0;
    while (i < P.length) {
      if (dup[i]) { i++; continue; }
      let j = i; while (j + 1 < P.length && !dup[j + 1]) j++;
      const a = Math.max(0, i - 1), b = Math.min(P.length - 1, j + 1);
      if (b > a) out.push(simplify(P.slice(a, b + 1), PRE));
      i = j + 1;
    }
    for (let k = 1; k < P.length; k++) grid.addSeg(P[k - 1], P[k]);
  }
  const s0 = out.filter(S => S.length >= 2 && lenOf(S) > TOL), s1 = joinPieces(s0), s2 = overlapJoin(s1), s3 = joinPieces(s2);
  if (DEBUG_STAGES) DEBUG_STAGES.push({ subs, out, s0, s1, s2, s3 });
  return canonical(s3);
}

/**
 * 交叠着接力的段接成一条: 引擎有时把一段弧拆成几条互相交叠零点几度的根链 (两支对称取向轮流出现).
 * X 的尾巴与 Y 的开头在 ≤ 1.5° 的一段上重合 (彼此离得 < 1.5·DUP), 走向一致 → X 剪到 Y 开头那点, 接上 Y.
 */
function overlapJoin(P) {
  const OV = 1.5, NEAR = 1.5 * DUP;
  const tailIdx = S => { let L = 0, k = S.length - 1; while (k > 0 && L < OV) { L += angOf(S[k - 1], S[k]); k--; } return k; };
  const headIdx = S => { let L = 0, k = 0; while (k < S.length - 1 && L < OV) { L += angOf(S[k], S[k + 1]); k++; } return k; };
  const dirAt = (S, k) => { const a = S[Math.max(0, k - 1)], b = S[Math.min(S.length - 1, k + 1)]; return [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; };
  for (let changed = true; changed;) {
    changed = false;
    search: for (let i = 0; i < P.length; i++) for (const ri of [false, true]) {
      const X = ri ? P[i].slice().reverse() : P[i], t0 = tailIdx(X), xe = X[X.length - 1];
      for (let j = 0; j < P.length; j++) {
        if (j === i) continue;
        for (const rj of [false, true]) {
          const Y = rj ? P[j].slice().reverse() : P[j], h1 = headIdx(Y), y0 = Y[0];
          if (angOf(xe, y0) > 2 * OV) continue;
          // Y 的头落在 X 的尾巴上
          let dk = Infinity, kk = -1;
          for (let k = t0; k + 1 < X.length; k++) { const d = distArc(y0, X[k], X[k + 1]); if (d < dk) { dk = d; kk = k; } }
          if (!(dk < NEAR)) continue;
          // X 的尾端落在 Y 的开头上 (Y 确实往 X 之外延伸)
          let de = Infinity;
          for (let k = 0; k < h1; k++) de = Math.min(de, distArc(xe, Y[k], Y[k + 1]));
          if (!(de < NEAR)) continue;
          if (angOf(dirAt(X, kk), dirAt(Y, 1)) > CORNER) continue;
          if (kk < 1 && X.length > 2) continue;
          // 剪掉的那截 (X 在 kk 之后的部分) 必须整个落在 Y 上, 否则会把真实的小弯 (如尖点附近) 剪没
          let lost = false;
          for (let k = kk + 1; k < X.length && !lost; k++) {
            let dm = Infinity;
            for (let m = 0; m + 1 < Y.length && m <= h1 + 1; m++) dm = Math.min(dm, distArc(X[k], Y[m], Y[m + 1]));
            if (dm > NEAR) lost = true;
          }
          if (lost) continue;
          const M = X.slice(0, kk + 1).concat(Y);
          P = P.filter((_, k) => k !== i && k !== j);
          P.push(M);
          changed = true;
          break search;
        }
      }
    }
  }
  return P;
}

/**
 * 首尾相接、拐得不急的段接成一条 (引擎的根链从哪里起头每帧不同; 接起来之后段的边界只剩真正的端点、尖角和三岔口,
 * 相邻两帧才对得上). 同一处有好几个段头时, 只接彼此「最顺」的那一对 (转角最小, 且互为最小).
 */
function joinPieces(P) {
  const JOIN = 0.01;
  // 段头处朝外的方向 (用离端点 ≥ 0.05° 的点, 免得被端点附近的密点带偏)
  const outDir = (S, head) => {
    const n = S.length, e = head ? S[0] : S[n - 1];
    let q = head ? S[1] : S[n - 2];
    for (let k = 1; k < n; k++) { const c = head ? S[k] : S[n - 1 - k]; q = c; if (angOf(c, e) >= 0.05) break; }
    return [e[0] - q[0], e[1] - q[1], e[2] - q[2]];
  };
  for (let changed = true; changed;) {
    changed = false;
    const E = [];
    P.forEach((S, i) => { E.push({ i, head: true, p: S[0], d: outDir(S, true) }, { i, head: false, p: S[S.length - 1], d: outDir(S, false) }); });
    // 两个段头 a、b 接起来的转角: a 朝外的方向与 b 朝里的方向之差
    const turn = (a, b) => angOf(a.d, [-b.d[0], -b.d[1], -b.d[2]]);
    const bestOf = a => { let m = null, mt = CORNER; E.forEach((b, k) => { if (b === a || b.i === a.i || angOf(a.p, b.p) >= JOIN) return; const t = turn(a, b); if (t < mt) { mt = t; m = b; } }); return m; };
    for (const A of E) {
      const B = bestOf(A);
      if (!B || bestOf(B) !== A) continue;
      // 接成 X → Y: A 是 X 的尾, B 是 Y 的头 (需要时倒过来)
      let X = P[A.i], Y = P[B.i];
      if (A.head) X = X.slice().reverse();
      if (!B.head) Y = Y.slice().reverse();
      const M = X.concat(Y.slice(1));
      P = P.filter((_, k) => k !== A.i && k !== B.i);
      P.push(M);
      changed = true;
      break;
    }
  }
  return P;
}
/** 段的走向固定下来: 闭合的从最低点起、沿方位增大的方向走; 不闭合的从方位 (再看高度) 小的那头起 */
function canonical(P) {
  const az = p => Math.atan2(-p[1], p[0]) * R2D, el = p => Math.asin(Math.max(-1, Math.min(1, p[2]))) * R2D;
  return P.map(S => {
    const n = S.length;
    if (n > 3 && angOf(S[0], S[n - 1]) < 0.005) {
      let k = 0; for (let i = 1; i < n - 1; i++) if (el(S[i]) < el(S[k])) k = i;
      let L = S.slice(k, n - 1).concat(S.slice(0, k + 1));
      let da = az(L[1]) - az(L[0]); if (da > 180) da -= 360; else if (da < -180) da += 360;
      if (da < 0) L = L.reverse();
      return L;
    }
    const a0 = az(S[0]), a1 = az(S[n - 1]);
    return a0 > a1 + 1e-6 || (Math.abs(a0 - a1) <= 1e-6 && el(S[0]) > el(S[n - 1])) ? S.slice().reverse() : S;
  });
}

// ------------------------------------------------------------------ Worker: 一批太阳高度
if (!isMainThread) {
  const { traceArcs, ARC_PRESETS } = await import('../src/arcs.js');
  const ids = workerData.ids;
  parentPort.on('message', fi => {
    const h = +(H0 + fi * DH).toFixed(1), res = {};
    for (const id of ids) {
      let lines = [];
      try { lines = traceArcs(ARC_PRESETS[id], h); } catch (e) { lines = []; }
      // 引擎的线只抽稀 (省内存); 去重 / 断开 / 接合在主线程做 (tools/.bake-cache 存的就是这一步的结果)
      res[id] = lines.map(f => { const P = []; for (let i = 0; i < f.length; i += 3) { const l = Math.hypot(f[i], f[i + 1], f[i + 2]); if (l > 0 && Number.isFinite(l)) P.push([f[i] / l, f[i + 1] / l, f[i + 2] / l]); } return P; })
        .filter(P => P.length >= 2).map(P => Float32Array.from(simplify(P, PRE).flat()));
    }
    parentPort.postMessage({ fi, res });
  });
}

// ------------------------------------------------------------------ 主线程
if (isMainThread && process.argv[1] && fileURLToPath(import.meta.url) === fileURLToPath('file:///' + process.argv[1].replace(/\\/g, '/'))) {
  const { Q, wrapQ, splineOf, decodePreset, frameOf, toLocal, C_N, C_REF, C_K, C_POLE, C_KL, C_KA, C_RL, C_RA } = await import('../src/baked.js');
  const { RangeEncoder } = await import('../src/rc.js');
  const { ARC_PRESETS } = await import('../src/presets.js');
  const only = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2].split(',') : null;
  const { BAKED_IDS } = await import('../src/presets.js');
  const ids = only || BAKED_IDS;
  const t0 = Date.now();

  // 1) 引擎: 多线程按太阳高度分 (结果缓存在 tools/.bake-cache; 只调编码时加 --cache 直接读)
  const CACHE = 'tools/.bake-cache', useCache = process.argv.includes('--cache');
  const frames = Object.fromEntries(ids.map(id => [id, new Array(NF)]));
  const cached = useCache && ids.every(id => fs.existsSync(`${CACHE}/${id}.json`));
  if (cached) for (const id of ids) frames[id] = JSON.parse(fs.readFileSync(`${CACHE}/${id}.json`, 'utf8'));
  else await new Promise(resolve => {
    const nW = Math.max(1, Math.min(14, os.cpus().length - 1));
    let next = 0, done = 0;
    for (let w = 0; w < nW; w++) {
      const W = new Worker(new URL(import.meta.url), { workerData: { ids } });
      const feed = () => { if (next < NF) W.postMessage(next++); else W.terminate(); };
      W.on('message', ({ fi, res }) => {
        for (const id of ids) frames[id][fi] = res[id].map(f => { const P = []; for (let i = 0; i < f.length; i += 3) P.push([f[i], f[i + 1], f[i + 2]]); return P; });
        if (++done % 50 === 0) process.stdout.write(`\r  engine ${done}/${NF}  ${((Date.now() - t0) / 1000).toFixed(0)} s`);
        if (done === NF) resolve();
        feed();
      });
      feed();
    }
  });
  if (!cached) {
    fs.mkdirSync(CACHE, { recursive: true });
    for (const id of ids) fs.writeFileSync(`${CACHE}/${id}.json`, JSON.stringify(frames[id].map(fr => fr.map(S => S.map(p => p.map(v => +v.toFixed(8)))))));
  }
  console.log(`\n  engine ${cached ? 'read from cache' : 'done'} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);

  // 2) 去重 / 断开 / 接合
  // 只存一半的预设: 每条光路都带 mirror (traceArc 把镜像一并画出, 左右严格对称). 不带的 (切弧、上下侧弧) 靠引擎自己对称,
  // 引擎的输出在个别地方左右不完全一样 (一边多一小截连线、一边画到端点另一边差一点), 镜像会凭空多出或少掉线 → 全存, 与引擎一模一样.
  const sym = {};
  for (const id of ids) {
    let worst = 0;
    for (const fi of [60, 200, 340, 500, 650, 800, 950]) {
      const fr = frames[id][fi], grid = new SkyGrid(0.05);
      for (const P of fr) for (let k = 1; k < P.length; k++) grid.addSeg(P[k - 1], P[k]);
      for (const P of fr) for (const p of P) if (!grid.near([p[0], -p[1], p[2]], DUP)) worst++;
    }
    sym[id] = ARC_PRESETS[id].every(sp => sp.mirror);
    console.log(`  ${id}: ${sym[id] ? 'mirrored paths, storing one half' : `storing all (engine output ${worst ? `not exactly symmetric: ${worst} mirrored points > ${DUP}° off` : 'symmetric at the checked steps, but not by construction'})`}`);
  }
  for (const id of ids) frames[id] = frames[id].map(fr => piecesOf(fr, sym[id]));
  console.log(`  pieces done in ${((Date.now() - t0) / 1000).toFixed(0)} s`);

  // 3) 采样 + 编码 (每个预设按太阳高度顺序)
  const cumLen = S => { const c = [0]; for (let i = 1; i < S.length; i++) c.push(c[i - 1] + angOf(S[i - 1], S[i])); return c; };
  /** 沿线 5% 处的点 (闭合圈定走向用) */
  const at5 = T5 => { const cc = cumLen(T5), tgt = 0.05 * cc[cc.length - 1]; let k = 0; while (k + 1 < T5.length && cc[k] < tgt) k++; return T5[k]; };
  // 采样用的「加权弧长」: 每小段的长度 + LAMBDA × 两头顶点转角的一半 → 拐得急的地方点密, 而且随太阳高度平滑地变
  const LAMBDA = +(process.env.LAMBDA ?? 0.15);
  const cum = S => {
    const n = S.length, tau = new Float64Array(n), c = [0];
    for (let k = 1; k + 1 < n; k++) {
      const u = [S[k][0] - S[k - 1][0], S[k][1] - S[k - 1][1], S[k][2] - S[k - 1][2]], v = [S[k + 1][0] - S[k][0], S[k + 1][1] - S[k][1], S[k + 1][2] - S[k][2]];
      tau[k] = Math.hypot(...u) > 1e-12 && Math.hypot(...v) > 1e-12 ? angOf(u, v) : 0;
    }
    for (let i = 1; i < n; i++) c.push(c[i - 1] + angOf(S[i - 1], S[i]) + LAMBDA * 0.5 * (tau[i - 1] + tau[i]));
    return c;
  };
  /** 按加权弧长等分 K 个点 (两头精确) */
  function resample(S, c, K) {
    const L = c[c.length - 1], out = [];
    let j = 0;
    for (let i = 0; i < K; i++) {
      if (i === 0) { out.push(S[0]); continue; }
      if (i === K - 1) { out.push(S[S.length - 1]); continue; }
      const s = L * i / (K - 1);
      while (j + 2 < c.length && c[j + 1] < s) j++;
      const t = c[j + 1] > c[j] ? (s - c[j]) / (c[j + 1] - c[j]) : 0, a = S[j], b = S[j + 1];
      const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t, z = a[2] + (b[2] - a[2]) * t, l = Math.hypot(x, y, z);
      out.push([x / l, y / l, z / l]);
    }
    return out;
  }
  /** 样条 (由量化后的点画出) 与原线的双向最大距离 */
  function errOf(S, F, lo, la) {
    const sp = splineOf(F, lo, la), n = sp.length / 3, Sp = [];
    for (let i = 0; i < n; i++) Sp.push([sp[3 * i], sp[3 * i + 1], sp[3 * i + 2]]);
    // A 的每个点到折线 B 的距离 (两条线都按弧长走: 只看 B 上按弧长比例附近的小段, 指针单调前进)
    const oneWay = (A, cA, B2, cB) => {
      const LA = cA[cA.length - 1] || 1, LB = cB[cB.length - 1] || 1, win = Math.max(1.5, 0.08 * LB);
      let k0 = 0, e = 0;
      for (let i = 0; i < A.length; i++) {
        const target = cA[i] / LA * LB;
        while (k0 + 2 < B2.length && cB[k0 + 1] < target - win) k0++;
        let best = Infinity;
        for (let k = k0; k + 1 < B2.length && cB[k] <= target + win; k++) { const d = distArc(A[i], B2[k], B2[k + 1]); if (d < best) best = d; }
        if (B2.length === 1) best = angOf(A[i], B2[0]);
        if (best > e) e = best;
      }
      return e;
    };
    const cS = cumLen(S), cP = cumLen(Sp);
    return Math.max(oneWay(S, cS, Sp, cP), oneWay(Sp, cP, S, cS));
  }
  /** 新段的极: 段的「面积向量」Σ pᵢ × pᵢ₊₁ (大圆弧 → 它的法向; 绕某点的圈 → 圈的轴), 量化 */
  function poleOf(S) {
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i + 1 < S.length; i++) { const a = S[i], b = S[i + 1]; nx += a[1] * b[2] - a[2] * b[1]; ny += a[2] * b[0] - a[0] * b[2]; nz += a[0] * b[1] - a[1] * b[0]; }
    let l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) {                                            // 几乎一点: 任取一个与它垂直的方向
      const p = S[0], t = Math.abs(p[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      nx = p[1] * t[2] - p[2] * t[1]; ny = p[2] * t[0] - p[0] * t[2]; nz = p[0] * t[1] - p[1] * t[0]; l = Math.hypot(nx, ny, nz);
    }
    nx /= l; ny /= l; nz /= l;
    return [Math.round(Math.atan2(-ny, nx) * R2D / Q), Math.round(Math.asin(Math.max(-1, Math.min(1, nz))) * R2D / Q)];
  }

  const index = { v: 2, h0: H0, dh: DH, nf: NF, q: Q, tol: TOL, presets: {}, half: {} };
  const old = only && fs.existsSync('src/baked/arcs.json') ? { idx: JSON.parse(fs.readFileSync('src/baked/arcs.json', 'utf8')), bin: fs.readFileSync('src/baked/arcs.bin') } : null;
  const chunks = {};
  for (const id of ids) {
    const enc = new RangeEncoder(), recon = [];       // recon: 编码端重建的值 (自检用)
    let prev = [];                  // 上一帧的段: { F, lo, la (重建值), prev, S0, S1 (两头), L }
    let nKey = 0, nRef = 0, nPts = 0, worst = 0;
    const why = { nomatch: 0, fit: 0 };
    for (let f = 0; f < NF; f++) {
      const pieces = frames[id][f], cur = [], used = new Set();
      enc.u(C_N, pieces.length);
      for (let S of pieces) {
        let c = cum(S);
        const L = c[c.length - 1], closed = S.length > 3 && angOf(S[0], S[S.length - 1]) < 0.005;
        // 找上一帧里接得上的那段 (两头都近, 长度相近; 方向反了就把这段倒过来).
        // 闭合的圈只和闭合的圈配: 起点挪到离上一帧起点最近的那个点, 走向也跟上一帧一样 (否则「最低点」两处差不多高时起点会跳)
        let best = null, bd = Infinity, rev = false, rot = 0;
        prev.forEach((p, j) => {
          if (used.has(j) || closed !== p.closed || L < 0.5 * p.L || L > 2 * p.L + 0.5) return;
          const tol = Math.min(3, 0.6 + 0.1 * p.L);
          if (closed) {
            let k0 = 0, dk = Infinity;
            for (let k = 0; k < S.length - 1; k++) { const d = angOf(S[k], p.S0); if (d < dk) { dk = d; k0 = k; } }
            if (dk < tol && dk < bd) { bd = dk; best = j; rot = k0; }
            return;
          }
          const d1 = Math.max(angOf(S[0], p.S0), angOf(S[S.length - 1], p.S1)), d2 = Math.max(angOf(S[0], p.S1), angOf(S[S.length - 1], p.S0));
          if (d1 < tol && d1 < bd) { bd = d1; best = j; rev = false; }
          if (d2 < tol && d2 < bd) { bd = d2; best = j; rev = true; }
        });
        if (best !== null && closed) {
          const p = prev[best];
          S = S.slice(rot, S.length - 1).concat(S.slice(0, rot + 1));
          // 走向: 两种走法里, 离起点约 5% 处的点离上一帧同一位置近的那个
          const Sr = S.slice().reverse();
          if (angOf(at5(Sr), p.D5) < angOf(at5(S), p.D5)) S = Sr;
          c = cum(S);
        } else if (best !== null && rev) { S = S.slice().reverse(); c = cum(S); }
        const fit = (K, F) => {
          const R = resample(S, c, K), lo = new Int32Array(K), la = new Int32Array(K);
          for (let i = 0; i < K; i++) [lo[i], la[i]] = toLocal(F, R[i]);
          return { lo, la, e: errOf(S, F, lo, la) };
        };
        // 沿用上一帧那段的极和 K (帧间接续); 不够准就改成新段
        let ref = -1, T = null, F = null, pole = null;
        if (best !== null) {
          const p = prev[best]; T = fit(p.lo.length, p.F);
          if (T.e > TOL) why.fit++; else { ref = best; F = p.F; }
        } else why.nomatch++;
        if (ref < 0) {
          pole = poleOf(S); F = frameOf(pole[0], pole[1]);
          let K = Math.max(2, Math.min(4000, best !== null ? prev[best].lo.length : Math.ceil(L / 4) + 2));
          const NEW = FRESH * TOL;        // 新段留余量: 刚好够准的话下一帧几乎必然超差, 又得重开
          T = fit(K, F);
          while (T.e > NEW && K < 4000) { K = Math.min(4000, Math.ceil(K * 1.25) + 1); T = fit(K, F); }
          // 往回找满足余量的最少 K (二分)
          let a = 2, b = K;
          while (b - a > 1) { const m = (a + b) >> 1, Tm = fit(m, F); if (Tm.e <= NEW) { b = m; T = Tm; } else a = m; }
          if (T.lo.length !== b) T = fit(b, F);
        }
        worst = Math.max(worst, T.e);
        const K = T.lo.length, lo = new Int32Array(K), la = new Int32Array(K);
        if (ref >= 0) {
          used.add(ref); nRef++;
          enc.u(C_REF, ref + 1);
          const p1 = prev[ref], p2 = p1.prev && p1.prev.lo.length === K ? p1.prev : null;
          let ra0 = 0, re0 = 0;
          for (let i = 0; i < K; i++) {
            const pa = p2 ? p1.lo[i] + wrapQ(p1.lo[i] - p2.lo[i]) : p1.lo[i], pe = p2 ? 2 * p1.la[i] - p2.la[i] : p1.la[i];
            const ra = wrapQ(T.lo[i] - pa), re = T.la[i] - pe;
            enc.s(C_RL, ra - ra0); enc.s(C_RA, re - re0);            // 残差再沿段差分
            ra0 = ra; re0 = re;
            lo[i] = pa + ra; la[i] = pe + re;
          }
          cur.push({ F, lo, la, prev: p1, S0: S[0], S1: S[S.length - 1], L, closed, D5: at5(S) });
        } else {
          nKey++;
          enc.u(C_REF, 0); enc.u(C_K, K); enc.s(C_POLE, pole[0]); enc.s(C_POLE, pole[1]);
          for (let i = 0; i < K; i++) {
            // 沿段: 第 0、1 点差分, 之后二阶预测
            const pa = i === 0 ? 0 : i === 1 ? lo[0] : lo[i - 1] + wrapQ(lo[i - 1] - lo[i - 2]), pe = i === 0 ? 0 : i === 1 ? la[0] : 2 * la[i - 1] - la[i - 2];
            const da = i === 0 ? T.lo[0] : wrapQ(T.lo[i] - pa), de = T.la[i] - pe;
            enc.s(C_KL, da); enc.s(C_KA, de);
            lo[i] = pa + da; la[i] = pe + de;
          }
          cur.push({ F, lo, la, prev: null, S0: S[0], S1: S[S.length - 1], L, closed, D5: at5(S) });
        }
        nPts += K;
      }
      recon.push(cur.map(s => [Array.from(s.lo), Array.from(s.la)]));
      for (const p of prev) p.prev = null;          // 只留一层 (二阶预测用)
      prev = cur;
    }
    chunks[id] = enc.finish();
    // 自检: 解码出来的每个采样点 = 编码端重建的值
    const dec = decodePreset(chunks[id], NF);
    for (let f = 0; f < NF; f++) {
      if (dec[f].length !== recon[f].length) throw new Error(`${id}: frame ${f} piece count mismatch`);
      dec[f].forEach((s, j) => { const [lo, la] = recon[f][j]; for (let i = 0; i < lo.length; i++) if (s.lo[i] !== lo[i] || s.la[i] !== la[i]) throw new Error(`${id}: frame ${f} piece ${j} sample ${i} mismatch`); });
    }
    console.log(`  ${id.padEnd(13)} ${(chunks[id].length / 1024).toFixed(1).padStart(7)} KB  new pieces ${nKey} (no match ${why.nomatch}, fit ${why.fit}), continued ${nRef}, samples ${nPts}, worst fit ${worst.toFixed(4)}°  (decode check ok)`);
  }
  // 只重烘一部分时: 其余从旧表里抄
  if (old) for (const [id, [o, n]] of Object.entries(old.idx.presets)) if (!chunks[id]) chunks[id] = old.bin.subarray(o, o + n);
  const order = BAKED_IDS.filter(id => chunks[id]);
  let off = 0;
  for (const id of order) { index.presets[id] = [off, chunks[id].length]; off += chunks[id].length; }
  for (const id of order) index.half[id] = old && !ids.includes(id) ? !!(old.idx.half || {})[id] : !!sym[id];
  const bin = Buffer.concat(order.map(id => Buffer.from(chunks[id])));
  fs.mkdirSync('src/baked', { recursive: true });
  fs.writeFileSync('src/baked/arcs.bin', bin);
  fs.writeFileSync('src/baked/arcs.json', JSON.stringify(index));
  console.log(`wrote src/baked/arcs.bin  ${(bin.length / 1024).toFixed(0)} KB (${(Math.ceil(bin.length / 3) * 4 / 1024).toFixed(0)} KB as base64 in the page)  (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
}
