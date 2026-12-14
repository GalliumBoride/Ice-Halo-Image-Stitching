// 视频自动对齐 — 配哪些帧对、哪些结果可信、各给多大权重.
//   相邻的分析帧 (约 0.25 s 一帧) 只当「弱」约束: 两帧位移太小时, 画面上固定不动的东西 (压缩块、暗角、台标) 会把结果往「没动」拉.
//   主约束 = 转过约 0.18 / 0.36 个短边视场的两帧直接配准 (位移大, 固定图案拉不住).
// 无 DOM, 浏览器 / Worker / Node 共用.

import { LENS } from '../app/geom.js';
import { mul, tr, angleDeg, I3 } from './rot.js';

const D2R = Math.PI / 180;
export const TH = { strong: 0.9, accept: 0.7, weak: 0.5, minOv: 0.2 };

/** 短边视场 (度); 短边在像圈之外时取镜头能成像的最大角 */
export function fovShortDeg(cam, w, h) {
  const L = LENS[cam.lens], t = L.gi((Math.min(w, h) / Math.max(w, h)) * cam.scale);
  return 2 * (Number.isFinite(t) ? Math.min(t, L.max) : L.max) / D2R;
}

/** 配准结果够不够当约束 */
export const accepted = (r, need = TH.accept) => !!r && r.c1 >= need && r.ov >= TH.minOv;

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
 * 相邻帧: 相关很高 (≥ 0.9) 直接收; 一般 (≥ 0.5) 的要有一条跨过它的远距离配准与接力对得上才收 —
 *   叠化 (两个镜头叠在一起的那几帧) 两头都「配得上一点」, 但跨过去的配不上, 这样就不会把两个镜头接错.
 * 返回 { links: [{ a, b, R, sigma, kind }], cuts: [断开处的帧号 i (i 与 i+1 之间)] }
 */
export function assemble(n, adj, long, fovShort) {
  const links = [], okLong = long.filter(l => accepted(l.res));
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
  for (let i = 0; i < n - 1; i++) {
    const r = adj[i];
    if (!(accepted(r, TH.strong) || (accepted(r, TH.weak) && support[i]))) continue;
    links.push({ a: i, b: i + 1, R: r.R, sigma: (angleDeg(r.R) >= half ? 0.07 : 0.25) * D2R, kind: 'adj' });
  }
  for (const l of okLong) links.push({ a: l.a, b: l.b, R: l.res.R, sigma: (l.cls === 1 ? 0.05 : 0.07) * D2R, kind: 'long' });
  // 断开处: i 与 i+1 之间没有任何约束跨过
  const cover = new Uint8Array(Math.max(0, n - 1));
  for (const l of links) for (let i = l.a; i < l.b; i++) cover[i] = 1;
  const cuts = [];
  for (let i = 0; i < n - 1; i++) if (!cover[i]) cuts.push(i);
  return { links, cuts };
}
