// 视频自动对齐: 用户亲手对好一帧 (镜头、太阳高度、朝向都由这一帧定), 其余帧靠帧与帧之间的配准自动带过去.
//   「组」= 一次从视频里取出的帧: 要拼的那些 (照片) + 之间更密的小图 (只用来配准, 约每 0.25 s 一张).
//   用户把组里任意一帧放上天球 → 配准全部小图 (Worker 并行) → 以放好的帧为锚点整体求解 → 其余照片自动放上.
//   剪辑过的视频: 接不到锚点的那一段留着不动, 用户再对好其中一帧, 那一段就跟着放上 (配准结果留着, 不用重算).
//
//   画面上固定不动的台标 / 字幕条: 配准时不参与, 并且自动从这组照片里擦掉 (用的就是「擦除」那张遮罩, 可以用「恢复」改回).
//
// api (main.js 提供): { S, t, toast, refresh, save, setMode, scheduleGains, eraseFixed(照片, 小图掩膜, 组) }

import { basis, camFromBasis } from './geom.js';
import { staticMask } from '../vid/feat.js';
import { solvePoses } from '../vid/graph.js';
import { fovShortDeg, chainOf, longPairs, assemble } from '../vid/plan.js';
import { I3 } from '../vid/rot.js';

/* global VID_WORKER_SRC */
const CAP = 30;                         // 与 vidworker.js 相同
const POOL = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 2) - 1));

export function createAuto(api) {
  const { S, t } = api;
  const groups = [];
  let url = null, seq = 0;
  const alive = P => S.photos.includes(P);
  const camOf = P => ({ lens: P.lens, scale: P.scale });
  const sameCam = (a, b) => !!a && !!b && a.lens === b.lens && Math.abs(a.scale / b.scale - 1) < 2e-4;
  const matOf = P => { const B = basis(P); return [...B.r, ...B.u, ...B.f]; };

  /**
   * 登记一组. photos[i] 对应第 ks[i] 张小图; rgb: 每张小图的 RGB (w × h × 3); times: 每张小图在视频里的时刻 (秒).
   * kf = 小图的长边 / 整帧等比缩小后的长边 (小图是居中裁出来的, 略小): 小图的 scale = 照片的 scale × kf.
   */
  function addGroup({ photos, ks, w, h, kf = 1, fw = w, fh = h, rgb, times }) {
    const g = { id: ++seq, w, h, kf, fw, fh, rgb, times, n: rgb.length, photos, ks, state: 'idle', progress: 0, cam: null, links: null, cuts: null, run: 0, workers: [] };
    photos.forEach((P, i) => { P.vg = g; P.vk = ks[i]; P.vAnchor = false; P.vAuto = false; });
    groups.push(g);
    return g;
  }
  /** 照片删掉以后: 一张不剩的组丢掉 (小图占内存) */
  function prune() {
    for (let i = groups.length - 1; i >= 0; i--) if (!groups[i].photos.some(alive)) { stop(groups[i]); groups[i].rgb = null; groups.splice(i, 1); }
  }
  function stop(g) {
    g.run++;
    for (const w of g.workers) { for (const done of w.pending.values()) done(null); w.terminate(); }
    g.workers = [];
  }
  const running = () => groups.find(g => g.state === 'running') || null;

  function newWorker() {
    if (!url) url = URL.createObjectURL(new Blob([VID_WORKER_SRC], { type: 'text/javascript' }));
    const w = new Worker(url);
    w.have = []; w.pending = new Map();
    w.onmessage = e => { const done = w.pending.get(e.data.id); if (done) { w.pending.delete(e.data.id); done(e.data.res); } };
    w.onerror = () => { for (const done of w.pending.values()) done(null); w.pending.clear(); };
    return w;
  }
  /** 让一个 Worker 配一对帧. 它没见过的帧附上小图 (拷贝) */
  function call(w, g, a, b, inits, robust) {
    const frames = [];
    for (const k of [a, b]) {
      const i = w.have.indexOf(k);
      if (i >= 0) w.have.splice(i, 1); else frames.push({ k, rgb: g.rgb[k].slice().buffer });
      w.have.push(k);
    }
    while (w.have.length > CAP) w.have.shift();
    return new Promise(done => {
      const id = ++seq;
      w.pending.set(id, done);
      w.postMessage({ t: 'job', id, a, b, inits, robust, frames }, frames.map(f => f.rgb));
    });
  }

  /** 配准全部小图 (相邻 → 远距离), 结果留在组里. 中途取消返回 false */
  async function analyse(g, cam) {
    const run = ++g.run, N = g.n, live = () => g.run === run;
    g.state = 'running'; g.progress = 0; g.cam = cam; g.links = null;
    api.refresh();
    await new Promise(r => setTimeout(r, 30));
    // 固定不动的台标 / 字幕条: 从全片各处取约 30 帧来判断
    const pick = [];
    for (let k = 0; k < N; k += Math.max(1, Math.floor(N / 30))) pick.push(g.rgb[k]);
    const skip = staticMask(pick, g.w, g.h);
    if (!live()) return false;
    g.fixed = 0;
    if (skip) { for (let i = 0; i < skip.length; i++) g.fixed += skip[i]; g.fixed /= skip.length; }
    if (g.fixed > 0 && !g.erased) { g.erased = true; for (const P of g.photos) if (alive(P)) api.eraseFixed(P, skip, g); }
    const nw = Math.min(POOL, Math.max(1, N - 1));
    g.workers = Array.from({ length: nw }, newWorker);
    const camS = { lens: cam.lens, scale: cam.scale * g.kf };            // 小图上的镜头
    for (const w of g.workers) w.postMessage({ t: 'init', cam: camS, w: g.w, h: g.h, skip });
    let done = 0, total = 3 * (N - 1);
    const tick = () => { done++; g.progress = Math.min(0.99, done / total); api.refresh(); };
    // ① 相邻帧: 每个 Worker 一段, 段内依次做 (上一步的转动当下一步的初值之一)
    const adj = new Array(N - 1).fill(null);
    await Promise.all(g.workers.map(async (w, wi) => {
      const i0 = Math.floor((N - 1) * wi / nw), i1 = Math.floor((N - 1) * (wi + 1) / nw);
      for (let i = i0; i < i1 && live(); i++) {
        const inits = [I3()];
        if (i > i0 && adj[i - 1]) inits.push(adj[i - 1].R);
        adj[i] = await call(w, g, i, i + 1, inits, true);
        tick();
      }
    }));
    if (!live()) return false;
    // ② 远距离: 由接力给初值
    const fovS = fovShortDeg(camS, g.w, g.h), chain = chainOf(adj), long = longPairs(N, chain, fovS);
    total = N - 1 + long.length; g.progress = done / Math.max(1, total);
    await Promise.all(g.workers.map(async (w, wi) => {
      const i0 = Math.floor(long.length * wi / nw), i1 = Math.floor(long.length * (wi + 1) / nw);
      for (let i = i0; i < i1 && live(); i++) {
        const l = long[i];
        l.res = await call(w, g, l.a, l.b, [l.R0], l.shaky);
        tick();
      }
    }));
    if (!live()) return false;
    stop(g); g.run = run;
    const A = assemble(N, adj, long, fovS);
    g.links = A.links; g.cuts = A.cuts; g.adj = adj; g.long = long; g.fovS = fovS;
    g.state = 'done'; g.progress = 1;
    return true;
  }

  /** 以亲手对好的帧为锚点求解, 把解出来的朝向写进照片. 返回 { placed, left, anchors } */
  function solveAndApply(g) {
    const anchors = new Map(), byK = new Map();
    g.photos.forEach(P => { if (alive(P)) byK.set(P.vk, P); });
    for (const [k, P] of byK) if (P.vAnchor && P.placed) anchors.set(k, matOf(P));
    let placed = 0, left = 0;
    if (!anchors.size || !g.links) return { placed, left: [...byK.values()].filter(P => !P.placed).length, anchors: anchors.size };
    const sol = solvePoses(g.n, g.links, anchors);
    g.sol = sol;
    for (const [k, P] of byK) {
      if (P.vAnchor && P.placed) continue;
      const C = sol.C[k];
      if (!C) { if (!P.placed) left++; continue; }
      P.lens = g.cam.lens; P.scale = g.cam.scale; P.fovSrc = 'set';
      camFromBasis(P, C.slice(0, 3), C.slice(3, 6), C.slice(6, 9));
      if (!P.placed) placed++;
      P.placed = true; P.touched = true; P.vAuto = true;
    }
    return { placed, left, anchors: anchors.size, moved: [...byK.values()].filter(P => P.vAuto).length };
  }

  function report(g, r, fresh) {
    api.scheduleGains(); api.save();
    if (S.mode !== 'pano' && S.photos.some(p => p.placed)) api.setMode('pano');
    if (!r.placed && !r.moved) api.toast(t('auto.none'), 9000);
    else api.toast((r.placed ? t('auto.done', { n: r.placed }) : t('auto.redone', { n: r.moved })) + (r.left ? ' ' + t('auto.partial', { m: r.left }) : '') + (fresh && g.fixed > 0 ? ' ' + t('auto.erased') : ''), r.left ? 14000 : 7000);
    api.refresh();
    return fresh;
  }

  /**
   * 用户把一张照片放上了天球. 是视频组里的帧 → 接手后面的事, 返回 true.
   * 镜头 (公式、视场) 以这一帧为准, 整组照片跟着用.
   */
  function onPlaced(P) {
    const g = P.vg;
    if (!g || !groups.includes(g) || g.state === 'running') return false;
    P.vAnchor = true; P.vAuto = false;
    const cam = camOf(P);
    for (const Q of g.photos) if (alive(Q) && Q !== P) { Q.lens = cam.lens; Q.scale = cam.scale; if (Q.fovSrc === 'guess') Q.fovSrc = 'set'; }
    if (g.state === 'done' && sameCam(g.cam, cam)) { report(g, solveAndApply(g), false); return true; }
    if (g.n < 2) return false;
    if (S.photos.some(p => p.placed)) api.setMode('pano');
    api.toast(t('auto.start', { n: g.photos.filter(alive).length - 1 }), 5000);
    analyse(g, cam).then(ok => {
      if (!ok) return;
      report(g, solveAndApply(g), true);
    }).catch(err => { console.error(err); g.state = 'idle'; stop(g); api.toast(t('auto.none'), 9000); api.refresh(); });
    return true;
  }
  /** 用户把一帧拿下来重新调: 它不再是锚点 (再放上时重新算) */
  function onUnplaced(P) { if (P.vg) { P.vAnchor = false; P.vAuto = false; } }
  function cancel() {
    const g = running();
    if (!g) return;
    stop(g); g.state = g.links ? 'done' : 'idle'; g.progress = 0;
    api.toast(t('auto.cancelled'));
    api.refresh();
  }
  /** 这张照片现在能不能动 (所在的组正在自动对齐时不能) */
  const busy = P => !!(P && P.vg && P.vg.state === 'running');

  return { addGroup, prune, onPlaced, onUnplaced, cancel, busy, running, groups, solveAndApply };
}
