// 视频自动对齐 — 单线程后端 (Node 测试用; 与网页里 Worker 池做的是同一套计算, 见 pilot.js 开头的接口说明).
import { features } from './feat.js';
import { register, registerRobust } from './register.js';
import { accepted } from './plan.js';
import { NOMINAL, registerCoarse, meanCost } from './calib.js';
import { newSky, splatSky, newRing, ringProfile, frameRingPts } from './anchor.js';
import { I3 } from './rot.js';

/** frames: 每帧的 RGB (Uint8Array, w × h × 3); skip: 固定掩膜或 null */
export function localBackend(frames, w, h, skip = null) {
  const F = new Array(frames.length), feat = k => F[k] || (F[k] = features(frames[k], w, h, skip));
  return {
    n: frames.length, w, h, skip, rgb: k => frames[k], live: () => true, feat,
    async coarse(pairs) {
      const out = [];
      pairs.forEach((p, i) => { const inits = [I3()]; if (i && out[i - 1]) inits.push(out[i - 1].R); out.push(registerCoarse(feat(p.a), feat(p.b), NOMINAL, inits)); });
      return out;
    },
    async costs(pairs, cams, fine) { for (const p of pairs) { feat(p.a); feat(p.b); } return cams.map(cam => meanCost(F, pairs, cam, fine)); },
    async reg(cam, jobs, chained) {
      const out = [];
      jobs.forEach((j, i) => {
        const inits = j.inits.slice(); if (chained && i && out[i - 1]) inits.push(out[i - 1].R);
        const A = feat(j.a), Bf = feat(j.b);
        let r;
        if (j.robust) r = registerRobust(A, Bf, cam, inits); else { r = register(A, Bf, cam, inits[0]); if (!accepted(r)) r = registerRobust(A, Bf, cam, inits); }
        out.push(r);
      });
      return out;
    },
    async sky(cam, S, Zp, items, lev = 1) { const sky = newSky(S, Zp); for (const it of items) splatSky(sky, feat(it.k), it.C, cam, lev); return sky; },
    async ring(cam, items) { const acc = newRing(); for (const it of items) ringProfile(acc, feat(it.k), cam, it.x, it.y); return acc; },
    async ringPts(cam, items, wide) { return items.map(it => ({ k: it.k, pts: frameRingPts(feat(it.k), it.C, cam, it.S, it.Zp, wide) })); },
  };
}
