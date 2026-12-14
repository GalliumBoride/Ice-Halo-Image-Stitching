// 视频自动对齐 Worker: 主线程发来两帧的编号 (没见过的帧附上小图), 这里算特征、配准, 回 { id, res }.
//   帧的特征留在这里 (最近用过的 CAP 帧); 主线程按同样的规则记着这个 Worker 手里有哪些帧.
import { features } from './vid/feat.js';
import { register, registerRobust } from './vid/register.js';
import { accepted } from './vid/plan.js';

const CAP = 30;
let cam = null, W = 0, H = 0, skip = null;
const store = new Map();               // 帧号 → { rgb | F }; Map 的顺序 = 最近使用的顺序

onmessage = e => {
  const m = e.data;
  if (m.t === 'init') { cam = m.cam; W = m.w; H = m.h; skip = m.skip || null; store.clear(); return; }
  if (m.t !== 'job') return;
  const fresh = new Map((m.frames || []).map(f => [f.k, new Uint8Array(f.rgb)]));
  for (const k of [m.a, m.b]) {
    const o = store.get(k) || { rgb: fresh.get(k) };
    store.delete(k); store.set(k, o);
  }
  while (store.size > CAP) store.delete(store.keys().next().value);
  const F = k => { const o = store.get(k); if (!o.F) { o.F = features(o.rgb, W, H, skip); o.rgb = null; } return o.F; };
  let res = null;
  try {
    const A = F(m.a), B = F(m.b);
    if (m.robust) res = registerRobust(A, B, cam, m.inits);
    else { res = register(A, B, cam, m.inits[0]); if (!accepted(res)) res = registerRobust(A, B, cam, m.inits); }
  } catch (err) { res = null; }
  postMessage({ id: m.id, res });
};
