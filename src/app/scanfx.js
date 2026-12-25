// 分析过程的画面: 视频自动对齐在算的时候盖在舞台上, 把正在处理的那一帧和从它身上量到的东西画出来.
//   画的都是真的中间结果 (auto.js / pilot.js 边算边发来的「事件」), 不另造好看的东西:
//     配准      当前这对帧: 取样点 + 每个点从上一帧挪到这一帧的位移; 隔得远的两帧再画出另一帧的画面范围
//     定视场    各种镜头 / 焦距下帧对配得多好 (曲线随着帧对算完逐步收敛)
//     找太阳    各帧的过曝亮斑 (圆的才算); 候选不止一个时, 每个候选在拼好的天空上以它为心摊开 (横 = 绕它的方位, 竖 = 到它的角距),
//               22° / 46° 晕的内缘测点和径向剖面 — 一整圈晕绕着的那个 = 太阳
//     天空图    所有帧按配准结果叠到以太阳为中心的一张图上 (带通亮度), 上面是 22° 晕内缘的测点、对称轴、幻日环、天顶
//   右边一列是每一步的数值结果 (新的在下), 底下一条时间线: 相邻帧配得好不好、哪些帧直接配上了、哪里断开.
//   只负责看; 关掉 (或系统设了「减少动态效果」) 不影响计算, 结果一样.

import { LENS } from './geom.js';
import { rayFn, finishSky, mirrorAxis, parhelicScore, skyAt, SKY, RING_EDGE, RING46_EDGE } from '../vid/anchor.js';
import { angleDeg, mv, tr } from '../vid/rot.js';
import { arcTemplates } from '../vid/arcfit.js';

const D2R = Math.PI / 180;
const INK = [226, 232, 240], DIM = [148, 163, 184], CY = [103, 215, 232], AM = [245, 176, 65], GR = [95, 211, 141], RD = [239, 122, 122], VI = [167, 139, 250];
const col = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const pad = (k, n = 3) => String(k).padStart(n, '0');
const MONO = 'ui-monospace, "SF Mono", "Cascadia Mono", Consolas, Menlo, monospace';
const LENS_COL = { linear: CY, stereo: VI, equidist: AM };
/** 相机坐标 (右, 上, 前) → 像素中心坐标 (与 register.js 的投影相同). 画不出来返回 false */
function projector(cam, w, h) {
  const L = LENS[cam.lens], K = (Math.max(w, h) / 2) / cam.scale, cx = w / 2, cy = h / 2, lin = cam.lens === 'linear';
  return (x, y, z, o) => {
    if (lin) { if (z < 0.12) return false; o[0] = cx + K * x / z; o[1] = cy - K * y / z; return true; }
    const rho = Math.hypot(x, y), th = Math.atan2(rho, z);
    if (th > L.max) return false;
    const rr = rho > 1e-12 ? K * L.g(th) / rho : 0;
    o[0] = cx + rr * x; o[1] = cy - rr * y; return true;
  };
}
/** 35 mm 等效焦距 (长边 36 mm) */
const f35 = cam => 18 / cam.scale;
const fovLong = cam => { const v = 2 * LENS[cam.lens].gi(cam.scale) / D2R; return Number.isFinite(v) ? v : NaN; };

/**
 * canvas: 盖在舞台上的那张画布; t: 翻译; onChange(): 显示 / 隐藏变了 (让界面同步按钮).
 * 返回 { begin, ev, finish, skip, end, toggle, on (用户要不要看), showing() }
 */
export function createScanFx({ canvas, t, arcTable, storeKey, onChange }) {
  const ctx = canvas.getContext('2d');
  let G = null, st = null, raf = 0, lastDraw = 0, SW = 0, SH = 0, on = true;
  const reduced = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  // 没选过: 开着; 系统设了「减少动态效果」则默认关 (画面一直在换帧)
  try { const v = localStorage.getItem(storeKey); on = v === null ? !reduced() : v !== '0'; } catch (e) { /* 忽略 */ }
  const UI = (() => { try { return getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif'; } catch (e) { return 'system-ui, sans-serif'; } })();
  const showing = () => !!G && on;

  // ── 状态 ──────────────────────────────────────────────────────────────
  function begin(g, info) {
    G = g;
    st = {
      locate: info.locate, skip: info.skip || null, workers: info.workers || 1,
      stage: info.given ? 'adj' : 'coarse', count: 0, done: 0, cam: info.given || null, lens: null,
      adj: new Float32Array(Math.max(0, g.n - 1)).fill(NaN), arcs: [], loops: [], cuts: [], cursors: [],
      latest: [], follow: 0, shown: null, shownAt: 0, seq: 0,
      log: [], cost: null, blobs: null, suns: null, C: null, comp: null,
      view: 'frame', sun: null, live: null, disc: null, shots: new Map(), cur: -1, final: null,
      halo: null, byRing: false, cands: null,
    };
    frameKey = -1; skipCv = null;
    if (st.skip) { let m = 0; for (let i = 0; i < st.skip.length; i++) m += st.skip[i]; if (m) say('mask', t('fx.lgMask', { p: (100 * m / st.skip.length).toFixed(1) })); }
    sync();
  }
  function end(g) {
    if (g && g !== G) return;
    if (st && st.final && st.final.done) { const d = st.final.done; st.final.done = null; clearTimeout(st.final.timer); d(); }
    G = null; st = null; frameKey = -1; skipCv = null;
    sync();
  }
  function sync() {
    const vis = showing();
    if (canvas.hidden === vis) { canvas.hidden = !vis; if (onChange) onChange(vis); }
    if (vis && !raf) raf = requestAnimationFrame(loop);
  }
  function toggle() {
    on = !on;
    try { localStorage.setItem(storeKey, on ? '1' : '0'); } catch (e) { /* 忽略 */ }
    if (!on) skip();
    sync();
    if (onChange) onChange(showing());
  }
  function say(tag, txt, bad = false) { st.log.push({ tag, txt, bad }); if (st.log.length > 80) st.log.splice(0, st.log.length - 80); }

  /** 一条中间结果 */
  function ev(g, e) {
    if (g !== G || !st) return;
    switch (e.t) {
      case 'stage':
        st.stage = e.name; st.count = e.count; st.done = 0; st.latest = [];
        if (e.name === 'adj') { st.adj.fill(NaN); st.arcs = []; st.loops = []; st.cursors = []; }
        if (e.name === 'loop') st.loops = [];
        if (e.name === 'coarse' || e.name === 'cost' || e.name === 'adj' || e.name === 'long' || e.name === 'loop') st.view = 'frame';
        if (e.name === 'ringpts') { st.halo = { queue: [], shown: null, at: 0, early: !st.C, n: 0, pts: 0 }; st.view = 'halo'; }
        break;
      case 'pair': {
        const r = e.res, ok = !!r && r.c1 >= 0.7 && r.ov >= 0.2;
        st.done++; st.cursors[e.wi] = e.b;
        if (G.stills && e.kind === 'adj' && Math.abs(e.b - e.a) > 1) {
          if (e.a < e.b) st.arcs.push({ a: e.a, b: e.b, ok });
        }
        else if (e.kind === 'adj' || e.kind === 'coarse') st.adj[Math.min(e.a, e.b)] = r ? r.c1 : -1;
        else if (e.kind === 'long') st.arcs.push({ a: e.a, b: e.b, ok });
        else st.loops.push({ a: e.a, b: e.b, ok });
        st.latest[e.wi] = { seq: ++st.seq, wi: e.wi, kind: e.kind, a: e.a, b: e.b, R: r && r.R, c1: r ? r.c1 : NaN, ok, cam: e.cam };
        say(e.kind, `${pad(e.a)} ${e.kind === 'adj' || e.kind === 'coarse' ? '→' : '⇄'} ${pad(e.b)}  ${r ? angleDeg(r.R).toFixed(2).padStart(6) + '°' : '      —'}  ${r ? r.c1.toFixed(3) : '—'}${ok || e.kind === 'coarse' || e.kind === 'adj' ? '' : '  ✗'}`, !(ok || ((e.kind === 'coarse' || e.kind === 'adj') && r && r.c1 >= 0.5)));
        break;
      }
      case 'cost': {
        const c = st.cost || (st.cost = { coarse: null, fine: [] });
        st.done++; st.cursors[e.wi] = e.b;
        st.latest[e.wi] = { seq: ++st.seq, wi: e.wi, kind: 'cost', a: e.a, b: e.b, R: e.R0, c1: NaN, ok: true, cam: { lens: 'linear', scale: 0.8 } };
        if (!e.mean) break;
        if (!e.fine) c.coarse = { cams: e.cams, mean: e.mean, done: e.done, total: e.total };
        else { let r = c.fine[c.fine.length - 1]; if (!r || r.cams !== e.cams) { r = { cams: e.cams }; c.fine.push(r); } r.mean = e.mean; }
        if (e.done === e.total) { let k = 0; for (let i = 1; i < e.mean.length; i++) if (e.mean[i] < e.mean[k]) k = i; say('lens', `${e.cams[k].lens.padEnd(8)} f ${f35(e.cams[k]).toFixed(1).padStart(5)} mm  ${e.mean[k].toFixed(4)}`); }
        break;
      }
      case 'lens':
        st.lens = e.cam; st.cam = e.cam; if (e.ring) st.byRing = true;
        say('lens', `${e.cam.lens}  f ${f35(e.cam).toFixed(1)} mm  ${fovLong(e.cam).toFixed(1)}°${e.refit ? '  ↻' : ''}${e.ring ? '  ◎' : ''}`);
        break;
      // 每帧自己的 22° 晕内缘点: 排着队一帧帧给人看
      case 'ringPts': { const H = st.halo; if (!H) break; for (const it of e.items) { H.queue.push({ ...it, cam: e.cam }); H.n++; H.pts += it.pts.length; } if (H.queue.length > 24) H.queue.splice(0, H.queue.length - 24); break; }
      case 'ringLens': say('ring', e.ok ? `◎ ${e.rl.frames} ${t('fx.frames')}  ±${e.rl.rms.toFixed(2)}°  f ${f35({ lens: e.rl.lens, scale: e.rl.scale }).toFixed(1)} mm${e.agree ? '  ✓' : ''}` : t('fx.lgNoRing'), !e.ok); break;
      case 'ringPose': say('ring', `${e.frames} ${t('fx.frames')}  ${e.pts} ${t('fx.pts')}  ↔ ${e.moved.toFixed(2)}°`); break;
      case 'shots':
        st.C = e.C; st.comp = e.comp; st.cuts = e.cuts || []; st.cam = e.cam;
        break;
      case 'balance': {
        st.repaired = e.offsets.filter(o => o.accepted);
        if (e.offsets.length || e.cuts.length)
          say('bridge', t('fx.lgBridge', { n: e.offsets.filter(o => o.accepted).length, m: e.cuts.length }));
        const used = e.checks.filter(c => c.applied);
        say('balance', t('fx.lgBalance', { n: e.checks.length, up: used.filter(c => c.weight > 1).length,
          down: used.filter(c => c.weight < 1).length }));
        for (const { balance: b } of e.shots) if (b?.accepted && b.checkPoints)
          say('arcs', t('fx.lgArcCheck', { n: b.arcFrames, a: b.beforeDeg.toFixed(2), b: b.afterDeg.toFixed(2) }));
        break;
      }
      case 'loopFix': say('loop', `× ${e.kappa.toFixed(4)}  ${e.before.toFixed(2)}° → ${e.after.toFixed(2)}°`); break;
      case 'ringFix': say('ring', `× ${e.factor.toFixed(4)}  (${e.edge.toFixed(2)}°)`); break;
      case 'blobs': st.blobs = e.blobs; break;
      case 'suns': {
        st.suns = e.suns; st.C = e.C; st.comp = e.comp; st.cam = e.cam;
        let best = null;
        let no = 0;
        for (const [c, s] of e.suns) { say('sun', e.suns.size > 1 ? t('fx.lgSunShot', { n: s.frames, c: ++no }) : t('fx.lgSun', { n: s.frames })); if (!best || s.score > best.score) best = { ...s, comp: c }; }
        if (!best) { say('sun', t('fx.lgNoSun'), true); break; }
        const frames = [...new Set(best.members.map(m => m.k))].sort((a, b) => a - b);
        st.sun = { S: best.S, comp: best.comp, frames, members: new Map(best.members.map(m => [m.k, m])), since: performance.now() };
        if (st.view !== 'cands') st.view = 'sun';                   // 正在看候选的展开图: 看完再切 (draw 里)
        break;
      }
      // 太阳的候选: 以它为心摊开的天空图
      case 'sunCand': {
        let K = st.cands;
        if (!K || K.comp !== e.comp) K = st.cands = { comp: e.comp, n: e.n, list: [], pick: -1, byHalo: false, doneAt: 0 };
        K.list[e.i] = { q: e.q, cand: e.cand, cv: unwrapCanvas(e.M), prof: radialProfile(e.M) };
        st.view = 'cands';
        say('sun', `#${e.i + 1}  22° ${e.q.r22.n}/${e.q.r22.of}  46° ${e.q.r46.n}/${e.q.r46.of}`);
        break;
      }
      case 'sunPick': {
        const K = st.cands; if (K && K.comp === e.comp) { K.pick = e.pick; K.byHalo = e.byHalo || e.apex != null; K.same = e.same || []; K.doneAt = performance.now(); }
        say('sun', e.apex != null ? t('fx.lgPickApex', { i: e.pick + 1 }) : e.byHalo ? t('fx.lgPick', { i: e.pick + 1 }) : t('fx.lgPickBlob'), !e.byHalo && e.apex == null);
        break;
      }
      case 'sunHalo': say('ring', `22° ${e.q.r22.n}/${e.q.r22.of}  46° ${e.q.r46.n}/${e.q.r46.of}`); break;
      case 'sky': st.live = { sky: e.sky, done: e.done, total: e.total, dirty: true }; break;
      case 'skyMap': {
        const sh = st.shots.get(e.comp) || {}; sh.M = e.M; sh.S = e.S; st.shots.set(e.comp, sh);
        st.cur = e.comp; st.live = null; st.disc = { M: e.M, dirty: true, thMax: st.disc ? st.disc.thMax : 0 };
        if (e.moved) say('sun', t('fx.lgMoved', { d: e.moved.toFixed(2) }));
        break;
      }
      case 'ringCentre': {
        const sh = st.shots.get(e.comp); if (!sh) break;
        sh.rc = e.rc;
        if (!e.again) say('ring', e.rc ? `${e.rc.n}/24  r ${e.rc.radius.toFixed(2)}°  ±${e.rc.rms.toFixed(2)}` : t('fx.lgNoRing'), !e.rc);
        break;
      }
      case 'ring': if (e.ring) say('ring', `${e.ring.edge.toFixed(2)}° ±${e.ring.spread.toFixed(2)}  ${e.ring.n}/12`); break;
      case 'zenith': { const sh = st.shots.get(e.comp); if (sh) sh.zen = e.zen; break; }
      default:
    }
  }

  // ── 结尾: 把认出的东西过一遍 ─────────────────────────────────────────
  /** res = pilot 的结果 (没找到太阳 / 用户自己定了镜头时没什么可演示的). 返回演示完的 Promise */
  function finish(g, res) {
    if (g !== G || !st || !showing() || reduced() || document.hidden || !res || !res.shots || !res.shots.length) return Promise.resolve();
    const best = res.shots.slice().sort((a, b) => b.zen.conf - a.zen.conf || b.frames - a.frames)[0], sh = st.shots.get(best.comp), M = sh && sh.M;
    if (!M) return Promise.resolve();
    const zen = best.zen, h = zen.h, Z = unit(zen.Z), S = M.S;
    const mir = mirrorAxis(M), hs = [];
    for (let x = 1; x <= 66; x++) { const r = parhelicScore(M, zen.rho, x); hs.push([x, r.n >= 60 ? r.ridge * Math.sqrt(r.n) : NaN]); }
    // 幻日环上的点: 圆上每 2° 一个, 连同那里「比上下 2° 亮多少」
    const sh0 = Math.sin(h * D2R), u = unit([S[0] - sh0 * Z[0], S[1] - sh0 * Z[1], S[2] - sh0 * Z[2]]), v = cross(Z, u), ring = [];
    const at = (hh, psi) => { const s = Math.sin(hh * D2R), c = Math.cos(hh * D2R), cp = Math.cos(psi * D2R), sp = Math.sin(psi * D2R); return [s * Z[0] + c * (cp * u[0] + sp * v[0]), s * Z[1] + c * (cp * u[1] + sp * v[1]), s * Z[2] + c * (cp * u[2] + sp * v[2])]; };
    const val = P => { const ct = Math.max(-1, Math.min(1, dot(P, S))); return skyAt(M, Math.acos(ct) / D2R, Math.atan2(dot(P, M.e2), dot(P, M.e1)) / D2R); };
    for (let psi = -180; psi < 180; psi += 2) { const P = at(h, psi), a = val(P), b = val(at(h + 2, psi)), c = val(at(h - 2, psi)); ring.push({ P, ridge: a === a && b === b && c === c ? a - 0.5 * (b + c) : NaN }); }
    // 最后在几帧原图上看一眼: 太阳最靠画面中间的一帧, 再加均匀取的三帧
    const idx = []; for (let k = 0; k < res.C.length; k++) if (res.C[k] && res.comp[k] === best.comp) idx.push(k);
    let k0 = idx[0]; for (const k of idx) if (dot(res.C[k].slice(6, 9), S) > dot(res.C[k0].slice(6, 9), S)) k0 = k;
    const frames = [k0]; for (let i = 1; i <= 3; i++) { const k = idx[Math.min(idx.length - 1, Math.round(i * idx.length / 4))]; if (!frames.includes(k)) frames.push(k); }
    const parh = zen.how.rho === 'parhelic';
    // 只展示实际采用的晕弧。由识别时的理论曲线回到该镜头的参考系，断开的线段分开画。
    const guides = [];
    if (arcTable && zen.how.rho === 'arcs' && zen.detail?.arcFit?.accepted) {
      const Wt = tr(best.W);
      for (const curve of arcTemplates(arcTable, h)) {
        const support = zen.detail.arcFit.arcs.find(a => a.id === curve.id);
        if (!support) continue;
        const lines = [];
        for (const p of curve.samples) {
          if (p.gap || !lines.length) lines.push([]);
          lines[lines.length - 1].push(mv(Wt, p.dir));
        }
        guides.push({ ...support, lines, color: [CY, VI, GR, AM, INK][guides.length] });
      }
      const strong = best.balance?.frames?.slice().sort((a, b) => b.arcPoints - a.arcPoints)[0];
      if (strong && !frames.includes(strong.k)) frames.splice(1, 0, strong.k);
    }
    const steps = [['mirror', 550], ['shape', parh || guides.length ? 850 : 0], ['lock', 500], ['frames', 240 * frames.length]];
    let total = 0; for (const s of steps) { s.push(total); total += s[1]; }
    say('axis', mir ? `ρ ${mir.rho.toFixed(2)}°  r ${mir.corr.toFixed(3)}${zen.how.rho === 'level' && mir.corr < 0.35 ? '  ✗' : ''}` : '—', !mir);
    const pc = zen.detail && zen.detail.parhelic;
    if (parh && pc) say('circle', t('fx.lgArc', { a: pc.arc.toFixed(0) }));
    for (const a of guides) say('arcs', t('a.' + a.id) + '  ' + a.points + '/' + a.visible);
    say('zenith', `h ${h.toFixed(2)}°  ρ ${zen.rho.toFixed(2)}°  ${t('fx.lgConf', { c: zen.conf.toFixed(2) })}`);
    st.view = 'final';
    st.disc = { M, dirty: true, thMax: 0 };
    return new Promise(done => {
      st.final = { t0: performance.now(), steps, total, best, M, zen, Z, S, mir, hs, ring, frames, res, parh, guides, rc: sh.rc, done };
      st.final.timer = setTimeout(skip, total + 500);
    });
  }
  function skip() {
    if (!st || !st.final || !st.final.done) return;
    const d = st.final.done; st.final.done = null; clearTimeout(st.final.timer); d();
  }

  // ── 画 ────────────────────────────────────────────────────────────────
  function loop(ts) {
    raf = 0;
    if (!showing()) return;
    if (ts - lastDraw >= 30) { lastDraw = ts; try { draw(performance.now()); } catch (err) { console.error(err); } }
    raf = requestAnimationFrame(loop);
  }

  // 一帧小图 → 画布
  const fcv = document.createElement('canvas'), fctx = fcv.getContext('2d');
  let frameKey = -1, fimg = null, skipCv = null;
  function frameCanvas(k) {
    const rgb = G.rgb && G.rgb[k]; if (!rgb) return null;
    if (frameKey === k) return fcv;
    const { w, h } = G;
    if (fcv.width !== w || fcv.height !== h || !fimg) { fcv.width = w; fcv.height = h; fimg = fctx.createImageData(w, h); }
    const d = fimg.data;
    for (let i = 0, j = 0; j < rgb.length; i += 4, j += 3) { d[i] = rgb[j]; d[i + 1] = rgb[j + 1]; d[i + 2] = rgb[j + 2]; d[i + 3] = 255; }
    fctx.putImageData(fimg, 0, 0); frameKey = k;
    return fcv;
  }
  function skipCanvas() {
    if (skipCv || !st.skip) return skipCv;
    const { w, h } = G; skipCv = document.createElement('canvas'); skipCv.width = w; skipCv.height = h;
    const g2 = skipCv.getContext('2d'), im = g2.createImageData(w, h), d = im.data;
    for (let i = 0; i < w * h; i++) if (st.skip[i]) { d[4 * i] = RD[0]; d[4 * i + 1] = RD[1]; d[4 * i + 2] = RD[2]; d[4 * i + 3] = ((i % w) + ((i / w) | 0)) % 4 < 2 ? 150 : 60; }
    g2.putImageData(im, 0, 0);
    return skipCv;
  }
  /** 把第 k 帧画进 R 里 (等比), 返回 { x0, y0, s }: 像素中心坐标 → 屏幕 */
  function drawFrame(g2, R, k) {
    const { w, h } = G, s = Math.min(R.w / w, R.h / h), fw = w * s, fh = h * s, x0 = R.x + (R.w - fw) / 2, y0 = R.y + (R.h - fh) / 2, im = frameCanvas(k);
    if (im) { g2.imageSmoothingQuality = 'high'; g2.drawImage(im, x0, y0, fw, fh); }
    g2.fillStyle = 'rgba(8,11,16,.2)'; g2.fillRect(x0, y0, fw, fh);
    const sk = skipCanvas(); if (sk) g2.drawImage(sk, x0, y0, fw, fh);
    g2.strokeStyle = 'rgba(255,255,255,.2)'; g2.lineWidth = 1; g2.strokeRect(x0 - 0.5, y0 - 0.5, fw + 1, fh + 1);
    return { x0, y0, s, fw, fh };
  }
  const label = (g2, txt, x, y, c = INK, a = 0.95, align = 'left') => {
    g2.font = `11px ${UI}`; g2.textAlign = align; g2.textBaseline = 'middle';
    g2.lineWidth = 3; g2.strokeStyle = 'rgba(8,11,16,.85)'; g2.lineJoin = 'round'; g2.strokeText(txt, x, y);
    g2.fillStyle = col(c, a); g2.fillText(txt, x, y);
  };
  /** 帧下方的一行读数 */
  function caption(g2, T, parts) {
    g2.font = `12px ${MONO}`; g2.textBaseline = 'middle'; g2.textAlign = 'left';
    const txt = parts.join('   '), wTxt = g2.measureText(txt).width + 16, x = T.x0 + 8, y = T.y0 + T.fh - 8 - 22;
    if (wTxt > T.fw - 16) return;
    g2.fillStyle = 'rgba(8,11,16,.72)'; g2.fillRect(x, y, wTxt, 22);
    g2.fillStyle = col(INK, 0.95); g2.fillText(txt, x + 8, y + 11.5);
  }

  /** 配准的一对帧: 取样点和位移; 隔得远的两帧再画 A 帧的画面范围 */
  function drawPair(g2, T, e) {
    const { w, h } = G, cam = e.cam, R = e.R;
    if (!R || !cam) return;
    const ray = rayFn(cam, w, h), proj = projector(cam, w, h), o = [0, 0, 0], q = [0, 0], far = e.kind === 'long' || e.kind === 'loop' || e.kind === 'cost';
    const nx = far ? 14 : 22, sx = w / nx, ny = Math.max(1, Math.round(h / sx)), sy = h / ny, rgb = G.rgb[e.b], skip = st.skip, c = e.ok || e.kind === 'coarse' ? CY : AM;
    const X = px => T.x0 + px * T.s, Y = py => T.y0 + py * T.s;
    g2.save(); g2.beginPath(); g2.rect(T.x0, T.y0, T.fw, T.fh); g2.clip();
    const heads = [], outs = [];
    g2.beginPath();
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const px = (i + 0.5) * sx, py = (j + 0.5) * sy, ix = px | 0, iy = py | 0, p3 = 3 * (iy * w + ix);
      if (skip && skip[iy * w + ix]) continue;
      if (rgb && rgb[p3] + rgb[p3 + 1] + rgb[p3 + 2] >= 708) continue;                 // 过曝: 配准时不用
      if (!ray(px, py, o)) continue;
      const x = R[0] * o[0] + R[3] * o[1] + R[6] * o[2], y = R[1] * o[0] + R[4] * o[1] + R[7] * o[2], z = R[2] * o[0] + R[5] * o[1] + R[8] * o[2];   // Rᵀ·r_B
      if (proj(x, y, z, q) && q[0] >= 0 && q[0] <= w && q[1] >= 0 && q[1] <= h) { g2.moveTo(X(q[0]), Y(q[1])); g2.lineTo(X(px), Y(py)); heads.push(X(px), Y(py)); } else outs.push(X(px), Y(py));
    }
    g2.strokeStyle = col(c, far ? 0.4 : 0.75); g2.lineWidth = 1; g2.stroke();
    g2.fillStyle = col(c, 0.95); for (let i = 0; i < heads.length; i += 2) g2.fillRect(heads[i] - 1.5, heads[i + 1] - 1.5, 3, 3);
    g2.fillStyle = col(DIM, 0.4); for (let i = 0; i < outs.length; i += 2) g2.fillRect(outs[i] - 1, outs[i + 1] - 1, 2, 2);
    if (far) {
      // A 帧的四条边在 B 帧里的样子
      g2.beginPath();
      let pen = false;
      const edge = (x0, y0, x1, y1) => { for (let i = 0; i <= 16; i++) { const ax = x0 + (x1 - x0) * i / 16, ay = y0 + (y1 - y0) * i / 16; if (!ray(ax, ay, o)) { pen = false; continue; } const x = R[0] * o[0] + R[1] * o[1] + R[2] * o[2], y = R[3] * o[0] + R[4] * o[1] + R[5] * o[2], z = R[6] * o[0] + R[7] * o[1] + R[8] * o[2]; if (!proj(x, y, z, q)) { pen = false; continue; } if (pen) g2.lineTo(X(q[0]), Y(q[1])); else g2.moveTo(X(q[0]), Y(q[1])); pen = true; } };
      edge(0, 0, w, 0); edge(w, 0, w, h); edge(w, h, 0, h); edge(0, h, 0, 0);
      g2.setLineDash([6, 4]); g2.strokeStyle = col(c, 0.9); g2.lineWidth = 1.25; g2.stroke(); g2.setLineDash([]);
    }
    g2.restore();
  }

  /** 方向 (镜头坐标系) → 第 k 帧里的屏幕坐标 */
  function framePt(T, C, proj, d, q) {
    if (!proj(C[0] * d[0] + C[1] * d[1] + C[2] * d[2], C[3] * d[0] + C[4] * d[1] + C[5] * d[2], C[6] * d[0] + C[7] * d[1] + C[8] * d[2], q)) return false;
    q[0] = T.x0 + q[0] * T.s; q[1] = T.y0 + q[1] * T.s; return true;
  }
  /** 镜头坐标系里的一串方向 → 帧上的折线 (跳得太远就断开) */
  function frameLine(g2, T, C, proj, dirs) {
    const q = [0, 0]; let pen = false, lx = 0, ly = 0;
    g2.beginPath();
    for (const d of dirs) {
      if (!framePt(T, C, proj, d, q) || (pen && Math.hypot(q[0] - lx, q[1] - ly) > 0.5 * (T.fw + T.fh))) { pen = false; continue; }
      if (pen) g2.lineTo(q[0], q[1]); else g2.moveTo(q[0], q[1]);
      pen = true; lx = q[0]; ly = q[1];
    }
  }
  /** 以 S 为心、角半径 r 度的圆 */
  function circleAbout(S, r) {
    let e1 = cross(S, Math.abs(S[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]); e1 = unit(e1); const e2 = cross(S, e1), c = Math.cos(r * D2R), s = Math.sin(r * D2R), out = [];
    for (let a = 0; a <= 360; a += 4) { const ca = Math.cos(a * D2R), sa = Math.sin(a * D2R); out.push([c * S[0] + s * (ca * e1[0] + sa * e2[0]), c * S[1] + s * (ca * e1[1] + sa * e2[1]), c * S[2] + s * (ca * e1[2] + sa * e2[2])]); }
    return out;
  }
  const inFrame = (T, q) => q[0] >= T.x0 && q[0] <= T.x0 + T.fw && q[1] >= T.y0 && q[1] <= T.y0 + T.fh;
  function sunMark(g2, T, C, proj, S, withRing) {
    const q = [0, 0];
    g2.save(); g2.beginPath(); g2.rect(T.x0, T.y0, T.fw, T.fh); g2.clip();
    if (withRing) { frameLine(g2, T, C, proj, circleAbout(S, RING_EDGE)); g2.setLineDash([5, 4]); g2.strokeStyle = col(AM, 0.75); g2.lineWidth = 1.25; g2.stroke(); g2.setLineDash([]); }
    if (framePt(T, C, proj, S, q)) {
      g2.strokeStyle = col(AM, 1); g2.lineWidth = 1.5; g2.beginPath();
      g2.moveTo(q[0] - 15, q[1]); g2.lineTo(q[0] - 5, q[1]); g2.moveTo(q[0] + 5, q[1]); g2.lineTo(q[0] + 15, q[1]); g2.moveTo(q[0], q[1] - 15); g2.lineTo(q[0], q[1] - 5); g2.moveTo(q[0], q[1] + 5); g2.lineTo(q[0], q[1] + 15); g2.stroke();
      if (inFrame(T, q)) label(g2, t('fx.lSun'), q[0] + 18, q[1] - 12, AM);
    }
    g2.restore();
  }

  /** 量晕: 这一帧里 22° 晕的内缘点 (每 15° 一个方向), 太阳的位置, 和现在的镜头下 21.7° 该在的那个圆 */
  function drawHalo(g2, R, now) {
    const H = st.halo;
    if (H.queue.length && (!H.shown || now - H.at >= 110)) { H.shown = H.queue.shift(); H.at = now; }
    const e = H.shown, T = drawFrame(g2, R, e ? e.k : 0);
    if (!e) return;
    const proj = projector(e.cam, G.w, G.h), X = px => T.x0 + px * T.s, Y = py => T.y0 + py * T.s;
    sunMark(g2, T, e.C, proj, e.S, true);
    g2.save(); g2.beginPath(); g2.rect(T.x0, T.y0, T.fw, T.fh); g2.clip();
    const q = [0, 0], has = framePt(T, e.C, proj, e.S, q);
    g2.strokeStyle = col(CY, 0.35); g2.lineWidth = 1; g2.beginPath();
    if (has) for (const p of e.pts) { const dx = X(p.x) - q[0], dy = Y(p.y) - q[1], l = Math.hypot(dx, dy) || 1; g2.moveTo(X(p.x) - 9 * dx / l, Y(p.y) - 9 * dy / l); g2.lineTo(X(p.x) + 9 * dx / l, Y(p.y) + 9 * dy / l); }
    g2.stroke();
    g2.fillStyle = col(CY, 1); for (const p of e.pts) g2.fillRect(X(p.x) - 2, Y(p.y) - 2, 4, 4);
    g2.restore();
    caption(g2, T, [`${t('fx.frame')} ${pad(e.k)}`, t('fx.edgeIn', { n: e.pts.length })]);
  }

  // 候选的展开图 (横 = 绕它的方位 0–360°, 竖 = 到它的角距 0–60°), 与天空圆盘同一套灰度
  const UNW = 60;
  function unwrapCanvas(M) {
    const { nP, dT } = SKY, H = Math.round(UNW / dT), cv = document.createElement('canvas'); cv.width = nP; cv.height = H;
    const g = cv.getContext('2d'), im = g.createImageData(nP, H), d = im.data;
    for (let t = 0; t < H; t++) for (let p = 0; p < nP; p++) {
      const q = t * nP + p, o = 4 * q; if (!M.ok[q]) continue;
      const c = Math.pow(Math.max(0, Math.min(1, (M.v[q] + 1.5) / 7)), 0.8);
      d[o] = 20 + 212 * c; d[o + 1] = 26 + 218 * c; d[o + 2] = 36 + 219 * c; d[o + 3] = 255;
    }
    g.putImageData(im, 0, 0); return cv;
  }
  /** 径向剖面: 每个角距上各方位的中位数 (带通亮度; 晕 = 一个鼓包) */
  function radialProfile(M) {
    const { nP, dT } = SKY, H = Math.round(UNW / dT), out = new Float32Array(H).fill(NaN), v = [];
    for (let t = 0; t < H; t++) { v.length = 0; for (let p = 0; p < nP; p++) if (M.ok[t * nP + p]) v.push(M.v[t * nP + p]); if (v.length >= 20) { v.sort((a, b) => a - b); out[t] = v[v.length >> 1]; } }
    return out;
  }
  /** 找太阳: 每个候选一条展开图 + 右边的径向剖面; 晕的内缘测点 (青 = 落在同一个半径上的, 灰 = 别的) */
  function drawCands(g2, R) {
    const K = st.cands, N = Math.max(1, K.n), gap = 10, rowH = Math.min(150, (R.h - gap * (N - 1)) / N), profW = R.w >= 520 ? Math.min(210, Math.round(R.w * 0.28)) : 0;
    const sw = R.w - (profW ? profW + 12 : 0), ih = rowH - 18, Yof = (iy, th) => iy + ih * th / UNW;
    let y = R.y + Math.max(0, (R.h - (rowH * N + gap * (N - 1))) / 2);
    for (let i = 0; i < N; i++, y += rowH + gap) {
      const it = K.list[i], win = K.pick === i && K.byHalo, same = !!(K.same && K.same[i]), lose = K.pick >= 0 && !win && !same, iy = y + 16, x = R.x;
      g2.font = `11px ${UI}`; g2.textBaseline = 'middle'; g2.textAlign = 'left'; g2.fillStyle = col(win ? AM : INK, lose ? 0.55 : 0.95);
      g2.fillText(`${t('fx.cand', { i: i + 1 })}${it ? ' · ' + t('fx.lgSun', { n: it.cand.frames }) : ''}${win ? '  → ' + t('fx.lSun') : same ? '  · ' + t('fx.candSame', { i: K.pick + 1 }) : ''}`, x, y + 7);
      if (it) { g2.font = `11px ${MONO}`; g2.textAlign = 'right'; g2.fillText(`22° ${it.q.r22.n}/${it.q.r22.of}   46° ${it.q.r46.n}/${it.q.r46.of}`, x + sw, y + 7); }
      g2.fillStyle = 'rgba(255,255,255,.04)'; g2.fillRect(x, iy, sw, ih);
      if (it) { g2.imageSmoothingEnabled = true; g2.imageSmoothingQuality = 'high'; g2.drawImage(it.cv, x, iy, sw, ih); }
      else { g2.font = `11px ${MONO}`; g2.textAlign = 'center'; g2.fillStyle = col(DIM, 0.8); g2.fillText('…', x + sw / 2, iy + ih / 2); }
      // 22° / 46° 内缘该在的位置
      g2.setLineDash([5, 4]); g2.lineWidth = 1;
      for (const [th, lab] of [[RING_EDGE, '22°'], [RING46_EDGE, '46°']]) {
        const Y = Yof(iy, th); g2.strokeStyle = col(AM, 0.55); g2.beginPath(); g2.moveTo(x, Y + 0.5); g2.lineTo(x + sw, Y + 0.5); g2.stroke();
        label(g2, lab, x + 4, Y - 7, AM, 0.9);
      }
      g2.setLineDash([]);
      if (it) {
        const X = phi => x + sw * (((phi / D2R) % 360 + 360) % 360 + 0.5) / 360;
        // 找到的那一圈 22° 晕 (圆心不一定正好在候选上: 摊开后是一条波浪线)
        const cl = it.q.r22.cl, R = it.q.r22.th;
        if (cl && R === R) {
          g2.beginPath();
          for (let a = 0; a <= 360; a += 3) {
            const cp = Math.cos(a * D2R), sp = Math.sin(a * D2R); let lo = 0, hi = UNW;
            for (let k = 0; k < 24; k++) { const m = 0.5 * (lo + hi), st2 = Math.sin(m * D2R), d = Math.acos(Math.max(-1, Math.min(1, st2 * cp * cl[0] + st2 * sp * cl[1] + Math.cos(m * D2R) * cl[2]))) / D2R; if (d < R) lo = m; else hi = m; }
            const X0 = x + sw * (a + 0.5) / 360, Y0 = Yof(iy, 0.5 * (lo + hi)); if (a) g2.lineTo(X0, Y0); else g2.moveTo(X0, Y0);
          }
          g2.strokeStyle = col(CY, 0.55); g2.lineWidth = 1.25; g2.stroke();
        }
        for (const r of [it.q.r22, it.q.r46]) {
          const hit = new Set(r.pts.map(p => p.phi));
          for (const p of r.all) { const on = hit.has(p.phi); g2.fillStyle = on ? col(CY, 1) : col(DIM, 0.75); const s = on ? 4 : 3; g2.fillRect(X(p.phi) - s / 2, Yof(iy, p.th) - s / 2, s, s); }
        }
      }
      g2.strokeStyle = win ? col(AM, 1) : 'rgba(255,255,255,.18)'; g2.lineWidth = win ? 1.5 : 1; g2.strokeRect(x - 0.5, iy - 0.5, sw + 1, ih + 1);
      if (lose) { g2.fillStyle = 'rgba(11,14,19,.45)'; g2.fillRect(x, iy, sw, ih); }
      // 径向剖面
      if (profW && it) {
        const px = x + sw + 12, P = it.prof, lo0 = Math.round(4 / SKY.dT);
        let lo = Infinity, hi = -Infinity; for (let k = lo0; k < P.length; k++) if (P[k] === P[k]) { lo = Math.min(lo, P[k]); hi = Math.max(hi, P[k]); }
        g2.fillStyle = 'rgba(8,11,16,.78)'; g2.fillRect(px, iy, profW, ih); g2.strokeStyle = 'rgba(255,255,255,.12)'; g2.strokeRect(px + 0.5, iy + 0.5, profW - 1, ih - 1);
        if (hi > lo) {
          const PX = th => px + 6 + (profW - 12) * th / UNW, PY = v => iy + ih - 14 - (ih - 22) * (v - lo) / (hi - lo);
          g2.setLineDash([3, 3]); g2.strokeStyle = col(AM, 0.6);
          for (const th of [RING_EDGE, RING46_EDGE]) { g2.beginPath(); g2.moveTo(PX(th) + 0.5, iy + 4); g2.lineTo(PX(th) + 0.5, iy + ih - 12); g2.stroke(); }
          g2.setLineDash([]);
          g2.beginPath(); let pen = false;
          for (let k = lo0; k < P.length; k++) { const v = P[k]; if (v !== v) { pen = false; continue; } const X0 = PX((k + 0.5) * SKY.dT), Y0 = PY(v); if (pen) g2.lineTo(X0, Y0); else g2.moveTo(X0, Y0); pen = true; }
          g2.strokeStyle = col(lose ? DIM : CY, 0.95); g2.lineWidth = 1.25; g2.stroke();
          g2.font = `10px ${MONO}`; g2.textAlign = 'center'; g2.fillStyle = col(DIM, 0.9);
          for (const th of [0, 22, 46]) g2.fillText(th + '°', PX(th) + (th ? 0 : 6), iy + ih - 5);
        }
      }
    }
  }

  /** 找太阳: 这一帧的过曝亮斑 */
  function drawSun(g2, R, now) {
    const s = st.sun, i = Math.floor((now - s.since) / 170) % s.frames.length, k = s.frames[i], T = drawFrame(g2, R, k), m = s.members.get(k);
    const X = px => T.x0 + px * T.s, Y = py => T.y0 + py * T.s;
    for (const b of (st.blobs && st.blobs[k]) || []) {
      const mine = m && Math.abs(b.x - m.x) < 1 && Math.abs(b.y - m.y) < 1, round = b.round >= 0.5 && b.aspect >= 0.4 && b.aspect <= 2.5, r = Math.max(5, Math.sqrt(b.area / Math.PI) * T.s + 3);
      g2.beginPath(); g2.arc(X(b.x), Y(b.y), r, 0, 7);
      g2.strokeStyle = mine ? col(AM, 1) : round ? col(INK, 0.6) : col(DIM, 0.5); g2.lineWidth = mine ? 1.75 : 1; if (!round) g2.setLineDash([3, 3]); g2.stroke(); g2.setLineDash([]);
      if (!mine) label(g2, round ? t('fx.lOther') : t('fx.lNotRound'), X(b.x) + r + 5, Y(b.y), DIM, 0.9);
    }
    if (st.C && st.C[k] && st.cam) sunMark(g2, T, st.C[k], projector(st.cam, G.w, G.h), s.S, true);
    caption(g2, T, [`${t('fx.frame')} ${pad(k)}`, m ? `(${m.x.toFixed(0)}, ${m.y.toFixed(0)})` : '', t('fx.sunIn', { n: s.frames.length })].filter(Boolean));
  }

  // 天空图 (以太阳为中心, 等距) → 画布
  // 半径 ∝ (到太阳的角距)^0.6: 中间放大, 22° 晕看得清; 外圈压缩, 整圈幻日环也放得下
  const DS = 520, RPOW = 0.6, dcv = document.createElement('canvas'), dctx = dcv.getContext('2d');
  function renderDisc(D) {
    const M = D.M, { nT, nP, dT } = SKY;
    let far = 0;
    for (let ti = nT - 1; ti >= 0; ti--) { let c = 0; for (let p = 0; p < nP; p += 4) c += M.ok[ti * nP + p]; if (c >= 8) { far = ti; break; } }
    D.thMax = Math.max(D.thMax || 0, Math.max(40, Math.min(180, Math.ceil(((far + 1) * dT + 4) / 10) * 10)));
    dcv.width = dcv.height = DS;
    const im = dctx.createImageData(DS, DS), d = im.data, R = DS / 2;
    for (let j = 0; j < DS; j++) for (let i = 0; i < DS; i++) {
      const dx = (i + 0.5 - R) / R, dy = (j + 0.5 - R) / R, r = Math.hypot(dx, dy);
      if (r >= 1) continue;
      const ti = (Math.pow(r, 1 / RPOW) * D.thMax / dT) | 0; if (ti >= nT) continue;
      let p = Math.round(Math.atan2(dx, -dy) / D2R); if (p < 0) p += 360; if (p >= 360) p -= 360;
      const q = ti * nP + p; if (!M.ok[q]) continue;
      const c = Math.pow(Math.max(0, Math.min(1, (M.v[q] + 1.5) / 7)), 0.8), o = 4 * (j * DS + i);
      d[o] = 20 + 212 * c; d[o + 1] = 26 + 218 * c; d[o + 2] = 36 + 219 * c; d[o + 3] = 255;
    }
    dctx.putImageData(im, 0, 0); D.dirty = false;
  }
  /** 小折线图: pts = [[x, y]…] (y 可为 NaN), mark = 竖线处的 x */
  function chart(g2, x, y, w, h, title, pts, { mark = null, c = CY, upto = 1, note = '', unit = '°' } = {}) {
    g2.fillStyle = 'rgba(8,11,16,.78)'; g2.fillRect(x, y, w, h); g2.strokeStyle = 'rgba(255,255,255,.12)'; g2.lineWidth = 1; g2.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    g2.font = `11px ${UI}`; g2.textAlign = 'left'; g2.textBaseline = 'middle'; g2.fillStyle = col(DIM, 1); g2.fillText(title, x + 8, y + 12);
    const ok = pts.filter(p => p[1] === p[1]); if (ok.length < 2) return;
    const x0 = pts[0][0], x1 = pts[pts.length - 1][0]; let lo = Infinity, hi = -Infinity; for (const p of ok) { if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1]; }
    if (hi - lo < 1e-9) hi = lo + 1;
    const px = v => x + 8 + (w - 16) * (v - x0) / (x1 - x0), py = v => y + h - 20 - (h - 46) * (v - lo) / (hi - lo), n = Math.max(2, Math.round(pts.length * upto));
    g2.strokeStyle = 'rgba(255,255,255,.14)'; g2.beginPath(); g2.moveTo(x + 8, y + h - 18.5); g2.lineTo(x + w - 8, y + h - 18.5); g2.stroke();
    g2.font = `10px ${MONO}`; g2.fillStyle = col(DIM, 0.9); g2.textAlign = 'left'; g2.fillText(`${x0}${unit}`, x + 8, y + h - 9); g2.textAlign = 'right'; g2.fillText(`${x1}${unit}`, x + w - 8, y + h - 9);
    g2.beginPath(); let pen = false;
    for (let i = 0; i < n; i++) { const p = pts[i]; if (p[1] !== p[1]) { pen = false; continue; } if (pen) g2.lineTo(px(p[0]), py(p[1])); else g2.moveTo(px(p[0]), py(p[1])); pen = true; }
    g2.strokeStyle = col(c, 0.95); g2.lineWidth = 1.5; g2.stroke();
    if (mark != null && upto >= 1) { g2.strokeStyle = col(INK, 0.7); g2.lineWidth = 1; g2.setLineDash([3, 3]); g2.beginPath(); g2.moveTo(px(mark), y + 24); g2.lineTo(px(mark), y + h - 19); g2.stroke(); g2.setLineDash([]); }
    if (note && upto >= 1) { g2.font = `11px ${MONO}`; g2.textAlign = 'right'; g2.fillStyle = col(INK, 0.95); g2.fillText(note, x + w - 8, y + 12); }
  }

  function drawDisc(g2, R, now) {
    const D = st.disc, F = st.view === 'final' ? st.final : null;
    if (D.dirty) renderDisc(D);
    const M = D.M, rad = Math.max(40, Math.min(R.w, R.h - 26) / 2 - 4), cx = R.x + R.w / 2, cy = R.y + 26 + (R.h - 26) / 2, rof = th => rad * Math.pow(Math.max(0, th) / D.thMax, RPOW);
    g2.save(); g2.beginPath(); g2.arc(cx, cy, rad, 0, 7); g2.fillStyle = '#10151c'; g2.fill(); g2.clip();
    g2.imageSmoothingQuality = 'high'; g2.drawImage(dcv, cx - rad, cy - rad, 2 * rad, 2 * rad);
    g2.strokeStyle = 'rgba(255,255,255,.1)'; g2.lineWidth = 1;
    for (let a = 30; a < D.thMax; a += 30) { g2.beginPath(); g2.arc(cx, cy, rof(a), 0, 7); g2.stroke(); }
    const xy = (th, phDeg) => [cx + rof(th) * Math.sin(phDeg * D2R), cy - rof(th) * Math.cos(phDeg * D2R)];
    const ofDir = P => { const ct = Math.max(-1, Math.min(1, dot(P, M.S))); return xy(Math.acos(ct) / D2R, Math.atan2(dot(P, M.e2), dot(P, M.e1)) / D2R); };
    const sh = st.shots.get(st.cur), rc = F ? F.rc : sh && sh.rc, { step, k, past } = stepNow(now);
    // 22° 晕: 内缘的测点 + 拟合的圆
    if (rc && rc.pts) {
      g2.beginPath(); for (let a = 0; a <= 360; a += 3) { const p = xy(rc.c[0] + rc.c[1] * Math.cos(a * D2R) + rc.c[2] * Math.sin(a * D2R), a); if (a) g2.lineTo(p[0], p[1]); else g2.moveTo(p[0], p[1]); }
      g2.strokeStyle = col(AM, 0.85); g2.lineWidth = 1.25; g2.stroke();
      g2.fillStyle = col(AM, 1); for (const q of rc.pts) { const p = xy(q.th, q.phi / D2R); g2.fillRect(p[0] - 2, p[1] - 2, 4, 4); }
    }
    if (F) {
      const zen = F.zen;
      // 对称轴
      if (F.mir) {
        const good = zen.how.rho !== 'level', a = xy(D.thMax, zen.rho), b = xy(D.thMax, zen.rho + 180);
        g2.beginPath(); g2.moveTo(a[0], a[1]); g2.lineTo(b[0], b[1]); if (!good) g2.setLineDash([4, 4]);
        g2.strokeStyle = col(good ? GR : DIM, 0.85); g2.lineWidth = 1.25; g2.stroke(); g2.setLineDash([]);
      }
      if (past('shape')) for (const guide of F.guides) {
        g2.beginPath();
        for (const line of guide.lines) {
          const n = Math.round(line.length * (step[0] === 'shape' ? k : 1));
          for (let i = 0; i < n; i++) {
            const [x, y] = ofDir(line[i]);
            if (i) g2.lineTo(x, y); else g2.moveTo(x, y);
          }
        }
        g2.strokeStyle = col(guide.color, 0.9); g2.lineWidth = 1.5; g2.stroke();
      }
      if (F.parh && past('shape')) {
        const kk = step[0] === 'shape' ? k : 1, n = Math.round(F.ring.length * kk);
        g2.beginPath(); let pen = false, lp = null;
        for (let i = 0; i < n; i++) { const p = ofDir(F.ring[i].P); if (lp && Math.hypot(p[0] - lp[0], p[1] - lp[1]) > rad * 0.5) pen = false; if (pen) g2.lineTo(p[0], p[1]); else g2.moveTo(p[0], p[1]); pen = true; lp = p; }
        g2.strokeStyle = col(CY, 0.55); g2.lineWidth = 1; g2.stroke();
        for (let i = 0; i < n; i++) { const r = F.ring[i].ridge; if (!(r >= 1)) continue; const p = ofDir(F.ring[i].P); g2.fillStyle = col(CY, F.parh ? 1 : 0.6); g2.fillRect(p[0] - 1.5, p[1] - 1.5, 3, 3); }
      }
      // 天顶 + 地平线
      if (past('lock')) {
        g2.beginPath(); let pen = false, lp = null;
        const u = unit(cross(F.Z, Math.abs(F.Z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), v = cross(F.Z, u);
        for (let a = 0; a <= 360; a += 3) { const p = ofDir([Math.cos(a * D2R) * u[0] + Math.sin(a * D2R) * v[0], Math.cos(a * D2R) * u[1] + Math.sin(a * D2R) * v[1], Math.cos(a * D2R) * u[2] + Math.sin(a * D2R) * v[2]]); if (lp && Math.hypot(p[0] - lp[0], p[1] - lp[1]) > rad * 0.5) pen = false; if (pen) g2.lineTo(p[0], p[1]); else g2.moveTo(p[0], p[1]); pen = true; lp = p; }
        g2.setLineDash([7, 5]); g2.strokeStyle = col(INK, 0.6); g2.lineWidth = 1; g2.stroke(); g2.setLineDash([]);
      }
    }
    // 太阳
    g2.fillStyle = col(AM, 1); g2.beginPath(); g2.arc(cx, cy, 3, 0, 7); g2.fill();
    g2.restore();
    g2.strokeStyle = 'rgba(255,255,255,.2)'; g2.lineWidth = 1; g2.beginPath(); g2.arc(cx, cy, rad, 0, 7); g2.stroke();
    // 文字
    label(g2, t('fx.lSun'), cx + 8, cy + 10, AM);
    if (rc && rc.pts) { const p = xy(rc.c[0], 135); label(g2, '22°', p[0] + 6, p[1] + 6, AM); }
    for (let a = 30; a < D.thMax; a += 30) label(g2, a + '°', cx + 4, cy + rof(a) - 7, DIM, 0.7);
    label(g2, t('fx.discEdge', { a: D.thMax }), R.x + 2, R.y + 10, DIM, 0.95);
    if (F && past('lock')) {
      const z = ofDir(F.Z);
      if (Math.hypot(z[0] - cx, z[1] - cy) <= rad - 4) { g2.strokeStyle = col(INK, 1); g2.lineWidth = 1.5; g2.beginPath(); g2.moveTo(z[0] - 6, z[1]); g2.lineTo(z[0] + 6, z[1]); g2.moveTo(z[0], z[1] - 6); g2.lineTo(z[0], z[1] + 6); g2.stroke(); label(g2, t('fx.lZenith'), z[0] + 9, z[1] - 9); }
      const hz = ofDir(unit([F.S[0] - dot(F.S, F.Z) * F.Z[0], F.S[1] - dot(F.S, F.Z) * F.Z[1], F.S[2] - dot(F.S, F.Z) * F.Z[2]]));
      label(g2, t('fx.lHorizon'), hz[0] + 8, hz[1] + 9, INK, 0.85);
    }
    if (F && F.parh && past('shape')) { for (const off of [100, -100, 140, -140, 60, -60]) { const P = F.ring[Math.round(F.ring.length * (0.5 + off / 360)) % F.ring.length]; if (!(P.ridge === P.ridge)) continue; const p = ofDir(P.P); if (Math.hypot(p[0] - cx, p[1] - cy) <= rad - 40) { label(g2, t('fx.lParhelic'), p[0] + 8, p[1] - 10, CY); break; } } }
    if (!F && st.live && st.live.total) label(g2, `${st.live.done} / ${st.live.total}`, R.x + R.w - 2, R.y + 10, DIM, 0.95, 'right');
  }
  /** 结尾演示到哪一步了: { step: [名字, 时长, 开始], k (这一步走了几成), past(名字) } */
  function stepNow(now) {
    const F = st.view === 'final' ? st.final : null;
    if (!F) return { step: null, k: 0, past: () => false };
    const e = now - F.t0, step = F.steps.filter(s => e >= s[2]).pop() || F.steps[0];
    return { step, k: Math.min(1, (e - step[2]) / step[1]), past: name => e >= F.steps.find(s => s[0] === name)[2] };
  }
  /** 结尾的两张小图: 对称程度随倾斜角 / 幻日环随太阳高度 */
  function drawFinalCharts(g2, x, y, w, h, now) {
    const F = st.final, { step, k, past } = stepNow(now);
    if (F.mir) chart(g2, x, y, w, h, t('fx.chMirror'), F.mir.curve.map(c => [c[0], c[1]]), { mark: F.zen.how.rho === 'level' ? null : F.zen.rho, c: GR, upto: step[0] === 'mirror' ? k : 1, note: `ρ ${F.mir.rho.toFixed(1)}°` });
    if (!past('shape')) return;
    if (F.parh) chart(g2, x, y + h + 8, w, h, t('fx.chParhelic'), F.hs, { mark: F.zen.h, c: CY, upto: step[0] === 'shape' ? k : 1, note: `h ${F.zen.h.toFixed(1)}°` });
    if (F.guides.length) {
      const top = y + h + 8, row = Math.min(22, (h - 20) / F.guides.length);
      g2.font = `11px ${UI}`; g2.textBaseline = 'middle'; g2.textAlign = 'left';
      g2.fillStyle = col(DIM); g2.fillText(t('fx.chArcs'), x + 8, top + 10, w - 16);
      F.guides.forEach((a, i) => {
        const yy = top + 20 + (i + 0.5) * row;
        g2.fillStyle = col(a.color); g2.textAlign = 'left';
        g2.fillText(t('a.' + a.id), x + 8, yy, w - 80);
        g2.textAlign = 'right'; g2.fillText(a.points + '/' + a.visible, x + w - 8, yy);
      });
    }
  }

  /** 结尾: 在原图上画认出的太阳、22° 晕、幻日环、地平线 */
  function drawFinalFrame(g2, R, now) {
    const F = st.final, s = F.steps[3], i = Math.min(F.frames.length - 1, Math.max(0, Math.floor((now - F.t0 - s[2]) / 240))), k = F.frames[i], C = F.res.C[k], T = drawFrame(g2, R, k);
    const proj = projector(F.res.cam, G.w, G.h), q = [0, 0];
    g2.save(); g2.beginPath(); g2.rect(T.x0, T.y0, T.fw, T.fh); g2.clip();
    const u = unit(cross(F.Z, Math.abs(F.Z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), v = cross(F.Z, u), hor = [];
    for (let a = 0; a <= 360; a += 3) hor.push([Math.cos(a * D2R) * u[0] + Math.sin(a * D2R) * v[0], Math.cos(a * D2R) * u[1] + Math.sin(a * D2R) * v[1], Math.cos(a * D2R) * u[2] + Math.sin(a * D2R) * v[2]]);
    frameLine(g2, T, C, proj, hor); g2.setLineDash([7, 5]); g2.strokeStyle = col(INK, 0.75); g2.lineWidth = 1; g2.stroke(); g2.setLineDash([]);
    // 名字标在线上离画面右边 1/4 处最近的那一点
    const tagLine = (dirs, txt, c) => { let best = null, bd = Infinity; for (const d of dirs) { if (!framePt(T, C, proj, d, q) || q[0] < T.x0 + 40 || q[0] > T.x0 + T.fw - 70 || q[1] < T.y0 + 16 || q[1] > T.y0 + T.fh - 44) continue; const dd = Math.abs(q[0] - (T.x0 + 0.75 * T.fw)); if (dd < bd) { bd = dd; best = [q[0], q[1]]; } } if (best) label(g2, txt, best[0], best[1] - 10, c); };
    tagLine(hor, t('fx.lHorizon'), INK);
    for (const a of F.guides) for (const line of a.lines) {
      frameLine(g2, T, C, proj, line);
      g2.strokeStyle = col(a.color, 0.85); g2.lineWidth = 1.3; g2.stroke();
    }
    if (F.parh) tagLine(F.ring.map(r => r.P), t('fx.lParhelic'), CY);
    if (F.parh) {
      frameLine(g2, T, C, proj, F.ring.map(r => r.P).concat([F.ring[0].P])); g2.strokeStyle = col(CY, 0.7); g2.lineWidth = 1; g2.stroke();
      g2.fillStyle = col(CY, 1); for (const r of F.ring) if (r.ridge >= 1 && framePt(T, C, proj, r.P, q)) g2.fillRect(q[0] - 2, q[1] - 2, 4, 4);
    }
    if (F.rc && F.rc.pts) { g2.fillStyle = col(AM, 1); for (const p of F.rc.pts) { const c = Math.cos(p.th * D2R), sn = Math.sin(p.th * D2R), cp = Math.cos(p.phi), sp = Math.sin(p.phi), M = F.M; if (framePt(T, C, proj, [c * M.S[0] + sn * (cp * M.e1[0] + sp * M.e2[0]), c * M.S[1] + sn * (cp * M.e1[1] + sp * M.e2[1]), c * M.S[2] + sn * (cp * M.e1[2] + sp * M.e2[2])], q)) g2.fillRect(q[0] - 2, q[1] - 2, 4, 4); } }
    g2.restore();
    sunMark(g2, T, C, proj, F.S, true);
    if (framePt(T, C, proj, F.Z, q) && inFrame(T, q)) { g2.strokeStyle = col(INK, 1); g2.lineWidth = 1.5; g2.beginPath(); g2.moveTo(q[0] - 6, q[1]); g2.lineTo(q[0] + 6, q[1]); g2.moveTo(q[0], q[1] - 6); g2.lineTo(q[0], q[1] + 6); g2.stroke(); label(g2, t('fx.lZenith'), q[0] + 9, q[1] - 9); }
    caption(g2, T, [`${t('fx.frame')} ${pad(k)}`, t('fx.sunH', { h: F.zen.h.toFixed(1) })]);
  }

  /** 定视场: 各镜头、各焦距下的不吻合程度 */
  function drawCost(g2, x, y, w, h) {
    const c = st.cost; if (!c || !c.coarse) return;
    g2.fillStyle = 'rgba(8,11,16,.8)'; g2.fillRect(x, y, w, h); g2.strokeStyle = 'rgba(255,255,255,.12)'; g2.lineWidth = 1; g2.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    g2.font = `11px ${UI}`; g2.textAlign = 'left'; g2.textBaseline = 'middle'; g2.fillStyle = col(DIM, 1); g2.fillText(t('fx.chCost'), x + 8, y + 12);
    const all = [], by = {};
    c.coarse.cams.forEach((cam, i) => { (by[cam.lens] || (by[cam.lens] = [])).push([Math.log(f35(cam)), c.coarse.mean[i]]); all.push(c.coarse.mean[i]); });
    let lo = Math.min(...all), hi = Math.max(...all); if (!(hi - lo > 1e-9)) hi = lo + 1;
    const x0 = Math.log(18 / 2.2), x1 = Math.log(18 / 0.3), px = v => x + 10 + (w - 20) * (v - x0) / (x1 - x0), py = v => y + h - 24 - (h - 68) * (v - lo) / (hi - lo);
    g2.strokeStyle = 'rgba(255,255,255,.14)'; g2.beginPath(); g2.moveTo(x + 10, y + h - 20.5); g2.lineTo(x + w - 10, y + h - 20.5); g2.stroke();
    g2.font = `10px ${MONO}`; g2.textAlign = 'center'; g2.fillStyle = col(DIM, 0.9);
    for (const f of [10, 14, 20, 28, 40, 56]) { const X = px(Math.log(f)); g2.fillText(f === 56 ? '56 mm' : String(f), X - (f === 56 ? 8 : 0), y + h - 10); g2.fillRect(X - 0.5, y + h - 22, 1, 3); }
    let lx = x + 8;
    for (const lens of Object.keys(by)) {
      const cc = LENS_COL[lens] || INK, pts = by[lens].sort((a, b) => a[0] - b[0]);
      g2.beginPath(); pts.forEach((p, i) => { if (i) g2.lineTo(px(p[0]), py(p[1])); else g2.moveTo(px(p[0]), py(p[1])); });
      g2.strokeStyle = col(cc, 0.9); g2.lineWidth = 1.5; g2.stroke();
      g2.font = `10.5px ${UI}`; g2.textAlign = 'left'; const name = t('fx.lens.' + lens), tw = g2.measureText(name).width;
      g2.fillStyle = col(cc, 1); g2.fillRect(lx, y + 27.5, 9, 3); g2.fillStyle = col(INK, 0.9); g2.fillText(name, lx + 13, y + 29); lx += tw + 25;
    }
    // (最低点附近再用细一级的画面加密找: 那一级的数值与这里的曲线不是同一把尺, 不画在一起, 只标出最后定下的位置)
    if (st.lens) {
      const X = px(Math.log(f35(st.lens))); g2.strokeStyle = col(INK, 0.8); g2.setLineDash([3, 3]); g2.beginPath(); g2.moveTo(X, y + 40); g2.lineTo(X, y + h - 21); g2.stroke(); g2.setLineDash([]);
      const left = X > x + w - (st.byRing ? 150 : 80); label(g2, `${f35(st.lens).toFixed(1)} mm${st.byRing ? ' · ' + t('fx.byRing') : ''}`, X + (left ? -5 : 5), y + 47, INK, 0.95, left ? 'right' : 'left');
    }
  }

  /** 时间线: 相邻帧配得多好 (色条) / 直接配上的远距离帧对 (上方的弧) / 闭环 (下方的弧) / 断开处 */
  function drawTimeline(g2, x, y, w, h) {
    const n = G.n, X = k => x + (k + 0.5) / n * w, base = y + h - 26;
    g2.fillStyle = 'rgba(255,255,255,.07)'; g2.fillRect(x, base - 1.5, w, 3);
    for (let i = 0; i < n - 1; i++) {
      const c = st.adj[i]; if (c !== c) continue;
      g2.fillStyle = c >= 0.9 ? col(CY, 0.9) : c >= 0.5 ? col(AM, 0.95) : col(RD, 1);
      g2.fillRect(X(i), base - 1.5, Math.max(1, X(i + 1) - X(i) + 0.5), 3);
    }
    const arcs = (list, up, c) => {
      for (const pass of [false, true]) {
        g2.beginPath();
        for (const a of list) { if (a.ok !== pass) continue; const xa = X(a.a), xb = X(a.b), hh = Math.min(up ? h - 30 : 10, 3 + 0.35 * (xb - xa)); g2.moveTo(xa, base + (up ? -2 : 2)); g2.quadraticCurveTo((xa + xb) / 2, base + (up ? -2 - 2 * hh : 2 + 2 * hh), xb, base + (up ? -2 : 2)); }
        g2.strokeStyle = pass ? col(c, up ? 0.45 : 0.95) : col(RD, 0.5); g2.lineWidth = 1; g2.stroke();
      }
    };
    arcs(st.arcs, true, CY); arcs(st.loops, false, GR);
    for (const { a } of st.repaired || []) {
      g2.fillStyle = col(VI); g2.fillRect(X(a + 0.5) - 1.5, base - 8, 3, 16);
    }
    g2.fillStyle = col(RD, 1); for (const c of st.cuts) g2.fillRect(X(c + 0.5) - 1, base - 9, 2, 18);
    g2.fillStyle = col(INK, 0.55); for (const k of G.ks) g2.fillRect(X(k) - 0.5, base + 3, 1, 3);
    if (st.view === 'frame') { g2.fillStyle = col(INK, 0.95); for (const k of st.cursors) if (k != null) { const cx = X(k); g2.beginPath(); g2.moveTo(cx, base - 3); g2.lineTo(cx - 3.5, base - 9); g2.lineTo(cx + 3.5, base - 9); g2.closePath(); g2.fill(); } }
    g2.font = `10px ${MONO}`; g2.textBaseline = 'middle'; g2.fillStyle = col(DIM, 0.9);
    const tm = G.times || [];
    g2.textAlign = 'left'; g2.fillText(G.stills ? '#1' : `${(tm[0] || 0).toFixed(1)} s`, x, y + h - 4);
    g2.textAlign = 'right'; g2.fillText(G.stills ? '#' + n : `${(tm[n - 1] || 0).toFixed(1)} s`, x + w, y + h - 4);
    const key = st.repaired?.length ? 'fx.tlRepaired' : 'fx.tlNote';
    g2.textAlign = 'center'; g2.fillText(t(w >= 640 ? key : 'fx.tlShort', { n }), x + w / 2, y + h - 4, Math.max(1, w - 96));
  }

  function drawLog(g2, x, y, w, h) {
    g2.fillStyle = 'rgba(255,255,255,.03)'; g2.fillRect(x, y, w, h); g2.strokeStyle = 'rgba(255,255,255,.09)'; g2.lineWidth = 1; g2.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    g2.save(); g2.beginPath(); g2.rect(x + 1, y + 1, w - 2, h - 2); g2.clip();
    g2.font = `11px ${MONO}`; g2.textBaseline = 'middle'; g2.textAlign = 'left';
    const lh = 16, rows = Math.max(1, Math.floor((h - 10) / lh)), from = Math.max(0, st.log.length - rows);
    for (let i = from; i < st.log.length; i++) {
      const L = st.log[i], yy = y + h - 8 - (st.log.length - 1 - i) * lh - lh / 2, a = Math.max(0.25, 1 - (st.log.length - 1 - i) / rows);
      g2.fillStyle = col(DIM, a); g2.fillText(t('fx.tag.' + L.tag), x + 8, yy);
      g2.fillStyle = col(L.bad ? RD : INK, a); g2.fillText(L.txt, x + 58, yy);
    }
    g2.restore();
  }

  /** 现在到第几步、叫什么 */
  function headline(now) {
    const F = st.view === 'final' ? st.final : null, full = st.locate;
    if (F) {
      const e = now - F.t0, s = F.steps.filter(x => e >= x[2]).pop() || F.steps[0];
      const txt = s[0] === 'mirror' ? t('fx.hMirror') : s[0] === 'shape' ? t(F.guides.length ? 'fx.hArcs' : 'fx.hParhelic') : t('fx.hLock', { h: F.zen.h.toFixed(1), how: t('fx.how.' + F.zen.how.rho) }) + (F.zen.conf < 0.7 ? t('fx.unsure') : '');
      return ['5/5', txt];
    }
    if (st.stage === 'balance') return [full ? '5/5' : '2/2', t('fx.hBalance')];
    if (st.view === 'cands') return ['4/5', t('fx.hCands')];
    if (st.view === 'sun') return ['4/5', t('fx.hSun')];
    const s = st.stage;
    if (st.view === 'sky' && s !== 'ringpts') return ['4/5', t('fx.hSky')];
    if (s === 'coarse') return ['1/5', t('fx.hCoarse')];
    if (s === 'cost') return ['1/5', t('fx.hCost')];
    if (s === 'ringpts') return st.halo && st.halo.early ? ['1/5', t('fx.hRingLens')] : ['4/5', t('fx.hRingPose')];
    if (s === 'long') return [full ? '2/5' : '1/2', t('fx.hLong')];
    if (s === 'loop') return [full ? '3/5' : '2/2', t('fx.hLoop')];
    if (s === 'sky' || s === 'ring') return ['4/5', t('fx.hSky')];
    return [full ? '2/5' : '1/2', t('fx.hAdj')];
  }

  function draw(now) {
    const r = canvas.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
    SW = Math.max(60, r.width); SH = Math.max(60, r.height);
    const cw = Math.round(SW * dpr), ch = Math.round(SH * dpr);
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    const g2 = ctx;
    g2.setTransform(dpr, 0, 0, dpr, 0, 0);
    g2.fillStyle = '#0b0e13'; g2.fillRect(0, 0, SW, SH);
    if (!st || !G) return;
    // 版面: 上 = 标题; 中 = 画面 (+ 右边的结果列); 下 = 时间线, 再下面是进度条 (界面自己的)
    const wide = SW >= 820, logW = wide ? Math.min(280, Math.round(SW * 0.27)) : 0, top = 44, barH = 62, tlH = SH >= 360 ? 56 : 0;
    const R = { x: 14, y: top, w: SW - 28 - (logW ? logW + 10 : 0), h: SH - top - barH - tlH - 8 };
    if (R.w < 40 || R.h < 40) return;
    // 该看哪个画面
    if (st.view === 'cands' && st.cands && st.cands.doneAt && now - st.cands.doneAt >= 1600) { st.view = st.sun ? 'sun' : 'frame'; if (st.sun) st.sun.since = now; }
    if (st.view === 'sun' && st.live && now - st.sun.since >= 800) st.view = 'sky';
    if ((st.view === 'frame' || st.view === 'halo') && (st.stage === 'sky' || st.stage === 'ring') && st.live) st.view = 'sky';
    if (st.view === 'sky' && st.live && st.live.dirty && (!st.disc || now - (st.disc.at || 0) > 140)) { st.disc = { M: finishSky(st.live.sky), dirty: true, thMax: st.disc ? st.disc.thMax : 0, at: now }; st.live.dirty = false; }
    if (st.final && st.final.done && now - st.final.t0 >= st.final.total) skip();
    // 标题
    const [no, title] = headline(now);
    g2.font = `600 12px ${MONO}`; g2.textBaseline = 'middle'; g2.textAlign = 'left'; g2.fillStyle = col(DIM, 1); g2.fillText(no, 16, 23);
    g2.font = `600 13.5px ${UI}`; g2.fillStyle = col(INK, 1); g2.fillText(title, 16 + 34, 23, SW - 70);
    // 画面
    const F = st.final, inFrames = st.view === 'final' && F && now - F.t0 >= F.steps[3][2];
    if (inFrames) drawFinalFrame(g2, R, now);
    else if ((st.view === 'sky' || st.view === 'final') && st.disc) drawDisc(g2, R, now);
    else if (st.view === 'cands' && st.cands) drawCands(g2, R);
    else if (st.view === 'halo' && st.halo) drawHalo(g2, R, now);
    else if (st.view === 'sun' && st.sun) drawSun(g2, R, now);
    else {
      // 跟着一个 Worker 看 (它手里是连续的一段, 看起来就是视频在往前走); 它没新结果了再换一个
      if (!st.shown || now - st.shownAt >= 90) {
        let c = st.latest[st.follow];
        if (!c || (st.shown && c.seq <= st.shown.seq)) { c = null; for (const e of st.latest) if (e && (!st.shown || e.seq > st.shown.seq) && (!c || e.seq > c.seq)) c = e; }
        if (c) { st.shown = c; st.shownAt = now; st.follow = c.wi; }
      }
      const e = st.shown, T = drawFrame(g2, R, e ? e.b : 0);
      if (e) {
        drawPair(g2, T, e);
        const far = e.kind !== 'adj' && e.kind !== 'coarse';
        caption(g2, T, [`${t('fx.frame')} ${pad(e.a)} ${far ? '⇄' : '→'} ${pad(e.b)}`, e.R ? `${t('fx.turn')} ${angleDeg(e.R).toFixed(2)}°` : '', e.c1 === e.c1 ? `${t('fx.match')} ${e.c1.toFixed(3)}` : ''].filter(Boolean));
      }
      // 窄屏没有右边那一列: 定视场的图只在定视场时叠在画面上
      if (!logW && st.cost && st.stage === 'cost' && R.w >= 240 && R.h >= 230) drawCost(g2, R.x + 8, R.y + 8, Math.min(280, R.w - 16), 140);
    }
    if (logW) {
      const x = R.x + R.w + 10; let y = top;
      if (st.view === 'final' && F && R.h >= 330) { const hh = Math.min(118, (R.h - 120) / 2); drawFinalCharts(g2, x, y, logW, hh, now); y += 2 * hh + 16; }
      else if (st.cost && st.cost.coarse && R.h >= 300) { drawCost(g2, x, y, logW, 146); y += 154; }
      drawLog(g2, x, y, logW, top + R.h - y);
    }
    if (tlH) drawTimeline(g2, 14, top + R.h + 8, SW - 28, tlH - 6);
  }

  return { begin, ev, finish, skip, end, toggle, showing, get on() { return on; }, get active() { return !!G; }, get state() { return st; } };
}
