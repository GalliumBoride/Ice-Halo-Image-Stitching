// 视频自动对齐 Worker: 主线程发来要用的帧号 (没见过的帧附上小图), 这里算特征再做事, 回 { id, res }.
//   帧的特征留在这里 (最近用过的 CAP 帧); 主线程按同样的规则记着这个 Worker 手里有哪些帧.
//   做的事 (kind): reg 配准一对帧 / coarse 标称镜头下粗配一对 / cost 一对帧在若干镜头下各配得多好 / ringPts 每帧自己的 22° 晕内缘点
//                 / sky 把若干帧摊到以太阳为中心的天空图上 / ring 若干帧里以太阳为心的径向剖面
import { features } from './vid/feat.js';
import { register, registerRobust } from './vid/register.js';
import { accepted } from './vid/plan.js';
import { NOMINAL, registerCoarse, pairCost } from './vid/calib.js';
import { newSky, splatSky, newRing, ringProfile, frameRingPts } from './vid/anchor.js';

const CAP = 30;
let W = 0, H = 0, skip = null;
const store = new Map();               // 帧号 → { rgb | F }; Map 的顺序 = 最近使用的顺序

onmessage = e => {
  const m = e.data;
  if (m.t === 'init') { W = m.w; H = m.h; skip = m.skip || null; store.clear(); return; }
  if (m.t !== 'job') return;
  const fresh = new Map((m.frames || []).map(f => [f.k, new Uint8Array(f.rgb)]));
  for (const k of m.ks) {
    const o = store.get(k) || { rgb: fresh.get(k) };
    store.delete(k); store.set(k, o);
  }
  while (store.size > CAP) store.delete(store.keys().next().value);
  const F = k => { const o = store.get(k); if (!o.F) { o.F = features(o.rgb, W, H, skip); o.rgb = null; } return o.F; };
  let res = null, transfer = [];
  try {
    if (m.kind === 'reg') {
      const A = F(m.a), B = F(m.b);
      if (m.robust) res = registerRobust(A, B, m.cam, m.inits);
      else { res = register(A, B, m.cam, m.inits[0]); if (!accepted(res)) res = registerRobust(A, B, m.cam, m.inits); }
    } else if (m.kind === 'coarse') res = registerCoarse(F(m.a), F(m.b), NOMINAL, m.inits);
    else if (m.kind === 'cost') { const A = F(m.a), B = F(m.b); res = m.cams.map(cam => pairCost(A, B, cam, m.R0, m.fine)); }
    else if (m.kind === 'sky') {
      const sky = newSky(m.S, m.Zp);
      for (const it of m.items) splatSky(sky, F(it.k), it.C, m.cam, m.lev == null ? 1 : m.lev);
      res = { sum: sky.sum, wt: sky.wt }; transfer = [sky.sum.buffer, sky.wt.buffer];
    } else if (m.kind === 'ringPts') res = m.items.map(it => ({ k: it.k, pts: frameRingPts(F(it.k), it.C, m.cam, it.S, it.Zp, m.wide) }));
    else if (m.kind === 'ring') {
      const acc = newRing();
      for (const it of m.items) ringProfile(acc, F(it.k), m.cam, it.x, it.y);
      res = acc;
    }
  } catch (err) { res = null; }
  postMessage({ id: m.id, res }, transfer);
};
