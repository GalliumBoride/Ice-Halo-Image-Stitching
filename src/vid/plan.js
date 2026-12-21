// 视频自动对齐 — 配哪些帧对、哪些结果可信、各给多大权重.
//   相邻的分析帧 (约 0.25 s 一帧) 只当「弱」约束: 两帧位移太小时, 画面上固定不动的东西 (压缩块、暗角、台标) 会把结果往「没动」拉.
//   主约束 = 转过约 0.18 / 0.36 个短边视场的两帧直接配准 (位移大, 固定图案拉不住).
// 无 DOM, 浏览器 / Worker / Node 共用.

import { LENS } from '../app/geom.js';
import { mul, tr, angleDeg, I3, exp, log } from './rot.js';
import { rescale } from './calib.js';
import { rayFn } from './anchor.js';

const D2R = Math.PI / 180;
export const TH = { strong: 0.9, accept: 0.7, weak: 0.5, minOv: 0.2 };

/** 短边视场 (度); 短边在像圈之外时取镜头能成像的最大角 */
export function fovShortDeg(cam, w, h) {
  const L = LENS[cam.lens], t = L.gi((Math.min(w, h) / Math.max(w, h)) * cam.scale);
  return 2 * (Number.isFinite(t) ? Math.min(t, L.max) : L.max) / D2R;
}

/** 配准结果够不够当约束 */
export const accepted = (r, need = TH.accept) => !!r && r.c1 >= need && r.ov >= TH.minOv;

/** 平滑快扫偶尔会沿一条光带滑错位置。在两边各找一步一致的运动，只用来给图像配准另一个初值。 */
export function retryPairs(adj, fovShort) {
  const out = [];
  for (let i = 0; i < adj.length; i++) {
    const r = adj[i];
    if (accepted(r, 0.96)) continue;
    let best = null;
    for (let a = i - 1; a >= Math.max(0, i - 3); a--) for (let b = i + 1; b <= Math.min(adj.length - 1, i + 3); b++) {
      if (!accepted(adj[a]) || !accepted(adj[b])) continue;
      const A = adj[a].R, B = adj[b].R, speed = (angleDeg(A) + angleDeg(B)) / 2;
      if (speed < 0.06 * fovShort || angleDeg(mul(A, tr(B))) > 0.4 * speed) continue;
      if (best && best.gap <= b - a) continue;
      const u = log(A), v = log(B);
      best = { R: exp(u.map((x, k) => (x * (b - i) + v[k] * (i - a)) / (b - a))), speed, gap: b - a };
    }
    if (best && (!accepted(r, TH.weak) || angleDeg(mul(r.R, tr(best.R))) > 0.55 * best.speed)) {
      out.push({ a: i, b: i + 1, inits: [best.R], robust: false, speed: best.speed });
    }
  }
  return out;
}

/**
 * 相邻帧配准 → 接力用的每一步转动. adj[i] = 第 i → i+1 帧的结果 (或 null).
 * 配不上的那一步先用前后的匀速外推顶着 (只给远距离配准当初值用, 不当约束).
 */
export function chainOf(adj) {
  const n = adj.length, R = new Array(n), good = new Array(n);
  for (let i = 0; i < n; i++) { good[i] = accepted(adj[i], TH.weak); if (good[i]) R[i] = adj[i].R; }
  for (let i = 0; i < n; i++) if (!good[i]) {
    let j = i - 1; while (j >= 0 && !good[j]) j--;
    let k = i + 1; while (k < n && !good[k]) k++;
    R[i] = j >= 0 && i - j <= 3 ? adj[j].R : k < n && k - i <= 3 ? adj[k].R : I3();
  }
  return { R, good };
}

/** 接力: 从第 a 帧到第 b 帧 (b > a) 的转动 */
export function chained(chainR, a, b) { let R = I3(); for (let i = a; i < b; i++) R = mul(chainR[i], R); return R; }

/**
 * 远距离配准的帧对. 对每个 i: 往后找第一个转过 ≥ th1 的帧, 再找第一个转过 ≥ th2 的帧 (最多隔 span1 / span2 帧).
 * 转得太多 (重叠不够) 的不配. 返回 [{ a, b, R0, cls, shaky }]: R0 = 接力给的初值, shaky = 中间有配不上的相邻步.
 */
export function longPairs(n, chain, fovShort, { span1 = 12, span2 = 24 } = {}) {
  const th1 = 0.18 * fovShort, th2 = 0.36 * fovShort, tooFar = 0.62 * fovShort, out = [], seen = new Set();
  for (let a = 0; a < n - 2; a++) {
    let R = chain.R[a], shaky = !chain.good[a], cls = 1;
    for (let b = a + 2; b < n && b - a <= span2; b++) {
      R = mul(chain.R[b - 1], R); shaky = shaky || !chain.good[b - 1];
      const ang = angleDeg(R), last = b === n - 1;
      if (ang > tooFar) break;
      const hit = cls === 1 ? (ang >= th1 || b - a === span1 || (last && b - a < span1)) : (ang >= th2 || b - a === span2 || last);
      if (!hit) continue;
      const key = a * 100000 + b;
      if (!seen.has(key)) { seen.add(key); out.push({ a, b, R0: R, cls, shaky }); }
      if (cls === 2) break;
      cls = 2;
    }
  }
  return out;
}

/**
 * 把配准结果变成约束. adj[i]: 相邻; long: [{ a, b, cls, res }].
 * 相邻帧: 相关很高 (≥ 0.9) 直接收; 一般 (≥ 0.5) 的要有一条跨过它的远距离配准与接力对得上，或有连续快速转动支持 —
 *   叠化 (两个镜头叠在一起的那几帧) 两头都「配得上一点」, 但跨过去的配不上, 这样就不会把两个镜头接错.
 * 返回 { links: [{ a, b, R, sigma, kind }], cuts: [断开处的帧号 i (i 与 i+1 之间)] }
 */
export function assemble(n, adj, long, fovShort) {
  const links = [], okLong = long.filter(l => accepted(l.res) && (l.shaky || !l.R0 ||
    angleDeg(mul(l.R0, tr(l.res.R))) < 2 + 0.2 * angleDeg(l.R0)));
  const support = new Uint8Array(Math.max(0, n - 1));
  for (const l of okLong) {
    let all = true;
    for (let i = l.a; i < l.b; i++) if (!accepted(adj[i], TH.weak)) { all = false; break; }
    if (!all) continue;
    let P = I3(); for (let i = l.a; i < l.b; i++) P = mul(adj[i].R, P);
    const off = angleDeg(mul(P, tr(l.res.R)));
    if (off <= 1 + 0.1 * angleDeg(l.res.R)) for (let i = l.a; i < l.b; i++) support[i] = 1;
  }
  const half = 0.09 * fovShort;
  // 快扫时隔两帧往往已经没有足够的重叠。必须有实际配准，且邻近两步的轴、方向和转速都与它相符。
  // 不用外推去填缺帧，剪辑点两侧各自的运动也不能替跨剪辑点的配准投票。
  const steady = i => {
    const r = adj[i];
    if (!accepted(r, 0.6) || angleDeg(r.R) < half) return false;
    const tol = 0.45 * angleDeg(r.R);
    const agrees = j => accepted(adj[j]) && angleDeg(mul(adj[j].R, tr(r.R))) < tol;
    return (agrees(i - 1) && agrees(i + 1)) ||
      (accepted(r, 0.8) && (i === 0 || i === n - 2) && (agrees(i + 1) || agrees(i - 1) || agrees(i - 2) || agrees(i + 2))) ||
      (accepted(r) && ((agrees(i - 1) && agrees(i - 2)) || (agrees(i + 1) && agrees(i + 2))));
  };
  for (let i = 0; i < n - 1; i++) {
    const r = adj[i];
    // 同一片天的跳剪也可能匹配得很好。没有跨帧佐证，且位移远超前后两步时，保留剪辑点。
    if (!support[i] && r && r.ov < 0.4 && accepted(adj[i - 1]) && accepted(adj[i + 1]) &&
        angleDeg(r.R) > Math.max(0.55 * fovShort, 3 * angleDeg(adj[i - 1].R), 3 * angleDeg(adj[i + 1].R))) continue;
    const supported = accepted(r, TH.strong) || (accepted(r, TH.weak) && support[i]);
    if (!supported && !steady(i)) continue;
    links.push({ a: i, b: i + 1, R: r.R, sigma: (supported && angleDeg(r.R) >= half ? 0.07 : 0.25) * D2R, kind: 'adj' });
  }
  for (const l of okLong) links.push({ a: l.a, b: l.b, R: l.res.R, sigma: (l.cls === 1 ? 0.05 : 0.07) * D2R, kind: 'long' });
  // 断开处: i 与 i+1 之间没有任何约束跨过
  const cover = new Uint8Array(Math.max(0, n - 1));
  for (const l of links) for (let i = l.a; i < l.b; i++) cover[i] = 1;
  const cuts = [];
  for (let i = 0; i < n - 1; i++) if (!cover[i]) cuts.push(i);
  return { links, cuts };
}

/**
 * 转回原处的帧对 (闭环): 时间上隔得远 (中间没有直接约束), 但按现在的解两帧朝着差不多同一处.
 * C: 每帧的朝向 (null = 没解出); comp: 连通块; 返回 [{ a, b, R0 }], 每个 a 至多一对, 全片均匀取最多 max 对.
 * 镜头没定准时转一圈会差出几度, 所以配准要带大范围搜索 (registerRobust).
 */
export function revisitPairs(C, comp, fovShort, { minGap = 30, max = 32 } = {}) {
  const n = C.length, lim = Math.cos(0.4 * fovShort * D2R), all = [];
  for (let a = 0; a < n; a++) {
    if (!C[a]) continue;
    let best = -1, bd = lim;
    for (let b = a + minGap; b < n; b++) {
      if (!C[b] || comp[b] !== comp[a]) continue;
      const d = C[a][6] * C[b][6] + C[a][7] * C[b][7] + C[a][8] * C[b][8];
      if (d > bd) { bd = d; best = b; }
    }
    if (best >= 0) all.push({ a, b: best, R0: mul(C[best], tr(C[a])) });
  }
  if (all.length <= max) return all;
  const out = [];
  for (let k = 0; k < max; k++) out.push(all[Math.floor((k + 0.5) * all.length / max)]);
  return out;
}

/**
 * 再次看到太阳的帧对: 前后两段都拍到一个圆的过曝亮斑, 中间转开过 → 这两段一定重叠.
 * 初值不靠接力 (镜头没定准时转一圈能差出十几度), 而是「把亮斑从 A 里的位置转到 B 里的位置」的最小转动.
 * blobs[k]: brightBlobs 的结果. 是不是真对得上由配准说了算. 返回 [{ a, b, R0 }], 最多 max 对.
 */
export function sunPairs(blobs, cam, w, h, { minGap = 16, max = 12 } = {}) {
  const ray = rayFn(cam, w, h), n = blobs.length;
  const main = blobs.map(bs => (bs || []).find(b => b.round >= 0.5 && b.aspect >= 0.4 && b.aspect <= 2.5 && b.area >= 40 && !b.edge) || null);
  const runs = [];
  for (let k = 0; k < n; k++) {
    if (!main[k]) continue;
    const cur = runs[runs.length - 1];
    if (cur && k - cur[cur.length - 1] <= 2) cur.push(k); else runs.push([k]);
  }
  const all = [];
  for (let i = 0; i < runs.length; i++) for (let j = i + 1; j < runs.length; j++) {
    if (runs[j][0] - runs[i][runs[i].length - 1] < minGap) continue;
    const step = Math.max(1, Math.ceil(runs[i].length / 6));
    for (let q = 0; q < runs[i].length; q += step) {
      const a = runs[i][q], A = main[a];
      let b = -1, bd = Infinity;
      for (const k of runs[j]) { const B = main[k], r = B.area / A.area; if (r < 0.25 || r > 4) continue; const d = Math.hypot(B.x - A.x, B.y - A.y); if (d < bd) { bd = d; b = k; } }
      if (b < 0) continue;
      const u = [0, 0, 0], v = [0, 0, 0];
      if (!ray(A.x, A.y, u) || !ray(main[b].x, main[b].y, v)) continue;
      const ax = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], sn = Math.hypot(ax[0], ax[1], ax[2]), ang = Math.atan2(sn, u[0] * v[0] + u[1] * v[1] + u[2] * v[2]);
      all.push({ a, b, R0: sn > 1e-9 ? exp([ax[0] / sn * ang, ax[1] / sn * ang, ax[2] / sn * ang]) : I3() });
    }
  }
  if (all.length <= max) return all;
  const out = [];
  for (let k = 0; k < max; k++) out.push(all[Math.floor((k + 0.5) * all.length / max)]);
  return out;
}

/** 同一次回转的多对帧，闭合差在镜头坐标系里应当接近。排除把太阳和幻日等相似亮点对在一起的孤立错配。 */
export function consistentLoops(C, comp, loops) {
  const drift = loops.map(l => mul(tr(C[l.b]), mul(l.res.R, C[l.a])));
  return loops.filter((l, i) => {
    const near = [];
    for (let j = 0; j < loops.length; j++) {
      const p = loops[j];
      if (comp[l.a] === comp[p.a] && Math.abs(l.a - p.a) <= 20 && Math.abs(l.b - p.b) <= 20) near.push(j);
    }
    if (near.length < 4) return true;
    const agrees = (a, b) => angleDeg(mul(drift[a], tr(drift[b]))) <= 4;
    if (near.some(j => j !== i && agrees(i, j))) return true;
    return !near.some(j => near.filter(k => agrees(j, k)).length > near.length / 2);
  });
}

/**
 * 闭环定尺度. 镜头的尺度 (视场) 设大了, 每一步都多转一点, 转一圈回来就对不上.
 * C: 不含闭环约束时解出的朝向; loops: [{ a, b, R }] 直接配出来的「转回原处」. 尺度乘 κ 时每一步的俯仰 / 偏航跟着乘 κ (rescale).
 * 返回 { kappa, before, after (闭合差的均方根, 度), n } 或 null (没有可用的环).
 */
export function loopScale(C, comp, loops) {
  const use = loops.filter(l => { if (comp[l.a] !== comp[l.b]) return false; for (let i = l.a; i <= l.b; i++) if (!C[i] || comp[i] !== comp[l.a]) return false; return true; });
  if (!use.length) return null;
  const lo0 = Math.min(...use.map(l => l.a)), hi0 = Math.max(...use.map(l => l.b)), D = [];
  for (let i = lo0; i < hi0; i++) D[i] = C[i] && C[i + 1] ? mul(C[i + 1], tr(C[i])) : null;
  const err = k => {
    const Dk = []; for (let i = lo0; i < hi0; i++) Dk[i] = D[i] ? rescale(D[i], 1, k) : null;
    let s = 0;
    for (const l of use) { let R = I3(); for (let i = l.a; i < l.b; i++) R = mul(Dk[i], R); const e = angleDeg(mul(rescale(l.R, 1, k), tr(R))); s += e * e; }
    return Math.sqrt(s / use.length);
  };
  let lo = 0.8, hi = 1.25; const g = 0.381966;
  let x1 = lo + g * (hi - lo), x2 = hi - g * (hi - lo), f1 = err(x1), f2 = err(x2);
  for (let it = 0; it < 26; it++) { if (f1 < f2) { hi = x2; x2 = x1; f2 = f1; x1 = lo + g * (hi - lo); f1 = err(x1); } else { lo = x1; x1 = x2; f1 = f2; x2 = hi - g * (hi - lo); f2 = err(x2); } }
  const kappa = f1 < f2 ? x1 : x2;
  return { kappa, before: err(1), after: Math.min(f1, f2), n: use.length };
}

