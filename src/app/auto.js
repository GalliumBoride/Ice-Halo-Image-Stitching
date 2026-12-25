// 视频自动对齐.
//   「组」= 一次从视频里取出的帧: 要拼的那些 (照片) + 之间更密的小图 (只用来配准, 约每 0.25 s 一张).
//   全自动 (start): 帧一加进来就开始 — 从画面自身的转动定视场, 配准全部小图, 再从画面里找太阳、天顶、太阳高度,
//     把每个镜头 (剪辑点之间的一段) 定到天上. 整条流程在 ../vid/pilot.js (与 Node 测试共用), 这里只管 Worker 池和把结果写进照片.
//   亲手对一帧 (onPlaced): 保留原始标注；启用全自动时按此快速传播，手动模式等待用户选择拼接。
//   主动拼接 (refine): 将手动朝向作为较强软约束，与自动解和帧间配准联合求解。
//     视场没改 → 配准结果留着, 立刻重解; 改了 → 按用户的镜头重新配准.
//
//   画面上固定不动的台标 / 字幕条: 配准时不参与, 并且自动从这组照片里擦掉 (用的就是「擦除」那张遮罩, 可以用「恢复」改回).
//
// api (main.js 提供): { S, t, toast, refresh, save, setMode, scheduleGains, eraseFixed(照片, 小图掩膜, 组),
//                       sunFixed(组) → 别的照片已经定下的太阳高度或 null, setSun(度),
//                       fx (可缺) = 分析过程的画面 (scanfx.js), land(照片[]) (可缺) = 刚放上的照片依次出现 }

import { basis, camFromBasis, LENS, scaleOfFov } from './geom.js';
import { cameraRecord, recordRegistration } from './project.js';
import { staticMask } from '../vid/feat.js';
import { refineManual, storedReference } from '../vid/manual.js';
import { autoAlign, worldPose } from '../vid/pilot.js';
import { newSky, newRing } from '../vid/anchor.js';
import { NOMINAL } from '../vid/calib.js';
import { I3, tr } from '../vid/rot.js';

/* global VID_WORKER_SRC */
const CAP = 30;                         // 与 vidworker.js 相同
const POOL = Math.max(1, Math.min(6, (globalThis.navigator?.hardwareConcurrency || 2) - 1));
// 进度条: 每个阶段占「剩下的」多少
const SHARE = { coarse: 0.04, cost: 0.1, ringpts: 0.06, suncand: 0.15, adj: 0.25, long: 0.55, loop: 0.25, sky: 0.6, ring: 0.5 };

export function createAuto(api) {
  const { S, t } = api, fx = api.fx || null;
  const groups = [];
  let url = null, seq = 0;
  const alive = P => S.photos.includes(P);
  const camOf = P => ({ lens: P.lens, scale: P.scale });
  const sameCam = (a, b) => !!a && !!b && a.lens === b.lens && Math.abs(a.scale / b.scale - 1) < 2e-4;
  const matOf = P => { const B = basis(P); return [...B.r, ...B.u, ...B.f]; };
  const fovText = cam => { const v = 2 * LENS[cam.lens].gi(cam.scale) * 180 / Math.PI; return Number.isFinite(v) ? v.toFixed(1) : '—'; };

  /**
   * 登记一组. photos[i] 对应第 ks[i] 张小图; rgb: 每张小图的 RGB (w × h × 3); times: 每张小图在视频里的时刻 (秒).
   * kf = 小图的长边 / 整帧等比缩小后的长边 (小图是居中裁出来的, 略小): 小图的 scale = 照片的 scale × kf.
   */
  function addGroup({ photos, ks, w, h, kf = 1, fw = w, fh = h, rgb, times, video, stills = false }) {
    const g = { id: ++seq, video, w, h, kf, fw, fh, rgb, times, n: rgb.length, photos, ks, state: 'idle', progress: 0, stage: '', cam: null, links: null, cuts: null, comp: null, auto: null, run: 0, workers: [] };
    g.stills = stills;
    photos.forEach((P, i) => {
      P.vg = g; P.vk = ks[i];
      P.vAnchor = P.placed && ['manual', 'anchor'].includes(P.placement?.method);
      P.vAuto = P.placed && ['auto', 'propagated'].includes(P.placement?.method);
    });
    groups.push(g);
    return g;
  }
  /** 照片删掉以后: 一张不剩的组丢掉 (小图占内存) */
  function prune() {
    for (let i = groups.length - 1; i >= 0; i--) if (!groups[i].photos.some(alive)) { stop(groups[i]); if (fx) fx.end(groups[i]); groups[i].rgb = null; groups.splice(i, 1); }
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
  /** 让一个 Worker 做一件事 (msg.ks = 要用到的帧). 它没见过的帧附上小图 (拷贝) */
  function call(w, g, msg) {
    const frames = [];
    for (const k of msg.ks) {
      const i = w.have.indexOf(k);
      if (i >= 0) w.have.splice(i, 1); else frames.push({ k, rgb: g.rgb[k].slice().buffer });
      w.have.push(k);
    }
    while (w.have.length > CAP) w.have.shift();
    return new Promise(done => {
      const id = ++seq;
      w.pending.set(id, done);
      w.postMessage({ t: 'job', id, ...msg, frames }, frames.map(f => f.rgb));
    });
  }

  /** pilot.js 要的「后端」: 把活分给 Worker 池 */
  function backend(g, run, skip) {
    const live = () => g.run === run, ws = g.workers, nw = ws.length;
    // 给「分析过程的画面」的中间结果; 只是看的, 不影响计算
    const viz = fx ? e => { if (live()) fx.ev(g, e); } : null;
    let base = 0, span = 0, cnt = 0, tot = 1;
    const stage = (name, count) => { base = g.progress; span = (0.99 - base) * (SHARE[name] || 0.2); cnt = 0; tot = Math.max(1, count); g.stage = name; if (viz) viz({ t: 'stage', name, count }); api.refresh(); };
    const tick = () => { cnt++; g.progress = base + span * Math.min(1, cnt / tot); api.refresh(); };
    // 一批活: 连续的一段交给同一个 Worker (用到的帧多半已在它手里), 段内依次做; make(活, 同段上一件的结果) → 消息;
    // each(活, 结果, 第几个 Worker): 每做完一件告诉画面一声
    const spread = async (jobs, make, each) => {
      const out = new Array(jobs.length).fill(null);
      await Promise.all(ws.map(async (w, wi) => {
        const i0 = Math.floor(jobs.length * wi / nw), i1 = Math.floor(jobs.length * (wi + 1) / nw);
        for (let i = i0; i < i1 && live(); i++) { out[i] = await call(w, g, make(jobs[i], i > i0 ? out[i - 1] : null)); tick(); if (each && viz && live()) each(jobs[i], out[i], wi); }
      }));
      return out;
    };
    const chunks = (items, m) => { const o = []; for (let i = 0; i < items.length; i += m) o.push(items.slice(i, i + m)); return o; };
    return {
      n: g.n, w: g.w, h: g.h, skip, rgb: k => g.rgb[k], live, viz, stills: g.stills,
      reviewStart: n => stage('balance', n), reviewStep: tick,
      seedStart: n => stage('adj', n), seedStep: tick,
      coarse(pairs) {
        stage('coarse', pairs.length);
        return spread(pairs, (p, prev) => ({ kind: 'coarse', ks: [p.a, p.b], a: p.a, b: p.b, inits: prev ? [I3(), prev.R] : [I3()] }),
          (p, r, wi) => viz({ t: 'pair', kind: 'coarse', wi, a: p.a, b: p.b, res: r, cam: NOMINAL }));
      },
      async costs(pairs, cams, fine) {
        stage('cost', pairs.length);
        const sum = new Float64Array(cams.length); let got = 0;
        const r = await spread(pairs, p => ({ kind: 'cost', ks: [p.a, p.b], a: p.a, b: p.b, R0: p.R0, cams, fine }), (p, x, wi) => {
          if (x) { got++; for (let i = 0; i < sum.length; i++) sum[i] += x[i]; }
          viz({ t: 'cost', wi, a: p.a, b: p.b, R0: p.R0, cams, fine, done: got, total: pairs.length, mean: got ? Array.from(sum, v => v / got) : null });
        });
        return cams.map((_, ci) => { let s = 0, m = 0; for (const x of r) if (x) { s += x[ci]; m++; } return m ? s / m : 1; });
      },
      reg(cam, jobs, chained, name) {
        stage(name, jobs.length);
        return spread(jobs, (j, prev) => ({ kind: 'reg', ks: [j.a, j.b], a: j.a, b: j.b, cam, inits: chained && prev ? [...j.inits, prev.R] : j.inits, robust: j.robust }),
          (j, r, wi) => viz({ t: 'pair', kind: name, wi, a: j.a, b: j.b, res: r, cam }));
      },
      // lev: 用特征的第几级 (1 = 默认; 2 = 粗一级, 快四倍, 给太阳候选打分用); name: 进度条上的阶段名 (不是 'sky' 时不往画面上推边算边看的图)
      async sky(cam, Sd, Zp, items, lev = 1, name = 'sky') {
        const cs = chunks(items, 6);
        stage(name, cs.length);
        // 画面上边算边看的那一份单独累加 (到达的先后不定); 真正用的仍按固定顺序合并, 结果与先后无关
        const live = viz && name === 'sky', seen = live ? newSky(Sd, Zp) : null; let got = 0;
        const parts = await spread(cs, c => ({ kind: 'sky', ks: c.map(it => it.k), cam, S: Sd, Zp, items: c, lev }), live ? (c, p) => {
          if (p) for (let i = 0; i < seen.sum.length; i++) { seen.sum[i] += p.sum[i]; seen.wt[i] += p.wt[i]; }
          viz({ t: 'sky', sky: seen, done: ++got, total: cs.length, ks: c.map(it => it.k) });
        } : null), sky = newSky(Sd, Zp);
        for (const p of parts) if (p) for (let i = 0; i < sky.sum.length; i++) { sky.sum[i] += p.sum[i]; sky.wt[i] += p.wt[i]; }
        return sky;
      },
      // 每帧自己的 22° 晕内缘点 (pilot.js: 定镜头的尺度 / 给朝向加约束). 返回与 items 一一对应的 [{ k, pts }]
      async ringPts(cam, items, wide) {
        const cs = chunks(items, 4);
        stage('ringpts', cs.length);
        const parts = await spread(cs, c => ({ kind: 'ringPts', ks: c.map(it => it.k), cam, wide: !!wide, items: c.map(it => ({ k: it.k, C: it.C, S: it.S, Zp: it.Zp })) }),
          (c, p) => { if (p) viz({ t: 'ringPts', cam, items: c.map((it, i) => ({ k: it.k, C: it.C, S: it.S, pts: p[i] ? p[i].pts : [] })) }); });
        const out = [];
        cs.forEach((c, ci) => c.forEach((it, i) => out.push(parts[ci] && parts[ci][i] ? parts[ci][i] : { k: it.k, pts: [] })));
        return out;
      },
      async ring(cam, items) {
        const cs = chunks(items, 6);
        stage('ring', cs.length);
        const parts = await spread(cs, c => ({ kind: 'ring', ks: c.map(it => it.k), cam, items: c })), acc = newRing();
        for (const p of parts) if (p) for (let i = 0; i < acc.sum.length; i++) { acc.sum[i] += p.sum[i]; acc.wt[i] += p.wt[i]; }
        return acc;
      },
    };
  }

  /**
   * 配准全部小图, 结果留在组里. given: 用户定好的镜头 (照片上的) — 没有就全自动 (自己定视场, 还找太阳和天顶).
   * 中途取消返回 false.
   */
  async function analyse(g, given, locate = !given) {
    const run = ++g.run, N = g.n, live = () => g.run === run;
    // 手动锚帧同时给出方向和镜头。只指定视场时仍需自动找太阳和天顶。
    const fov = g.video?.selection?.fixedFovDeg;
    const cam = given || (fov ? { lens: 'linear', scale: scaleOfFov('linear', fov) } : null);
    const smallCam = cam && { lens: cam.lens, scale: cam.scale * g.kf };
    g.state = 'running'; g.progress = 0; g.stage = cam ? 'adj' : 'coarse'; g.links = null; g.auto = null;
    if (g.video) g.video.state = 'running';
    api.refresh();
    await new Promise(r => setTimeout(r, 30));
    if (!live()) return false;
    // 固定不动的台标 / 字幕条: 从全片各处取约 30 帧来判断
    const pick = [];
    for (let k = 0; k < N; k += Math.max(1, Math.floor(N / 30))) pick.push(g.rgb[k]);
    const skip = g.stills ? null : staticMask(pick, g.w, g.h);
    if (!live()) return false;
    g.fixed = 0;
    if (skip) { for (let i = 0; i < skip.length; i++) g.fixed += skip[i]; g.fixed /= skip.length; }
    if (g.fixed > 0 && !g.erased) { g.erased = true; for (const P of g.photos) if (alive(P)) api.eraseFixed(P, skip, g); }
    g.workers = Array.from({ length: Math.min(POOL, Math.max(1, N - 1)) }, newWorker);
    for (const w of g.workers) w.postMessage({ t: 'init', w: g.w, h: g.h, skip });
    if (fx) fx.begin(g, { given: smallCam, locate, skip, workers: g.workers.length });
    g.hFixed = locate ? api.sunFixed(g) : null;
    const res = await autoAlign(backend(g, run, skip), { given: smallCam, locate, hFixed: g.hFixed, arcTable: api.arcTable });
    if (!res || !live()) { if (fx) fx.end(g); return false; }
    stop(g); g.run = run;
    g.cam = given ? { lens: given.lens, scale: given.scale } : { lens: res.cam.lens, scale: res.cam.scale / g.kf };
    g.links = res.links; g.cuts = res.cuts; g.offsets = res.offsets; g.checks = res.checks; g.comp = res.comp; g.fovS = res.fovS;
    g.auto = locate ? res : null;
    g.relative = res.C;
    // 结果已经有了: 画面上把认出的太阳、对称轴、幻日环过一遍 (两三秒; 点「跳过」直接出结果)
    if (fx) {
      g.stage = 'show'; g.progress = 0.995; api.refresh();
      await fx.finish(g, g.auto);
      fx.end(g);
      if (g.run !== run) return false;
    }
    g.state = 'done'; g.progress = 1; g.stage = '';
    if (g.video) g.video.state = 'done';
    // 用户换了镜头重算，最新配准单独保存，不覆盖第一次的自动分析。
    if (g.auto && g.video?.automatic) {
      const video = {};
      recordRegistration({ ...g, video, photos: [] });
      g.video.reanalysis = video.automatic;
      recordRegistration({ ...g, auto: null });
    } else recordRegistration(g);
    return true;
  }

  // 以第一次测得的相机朝向为准。重复点击不会把上次的折中解当成新标注。
  const manualPose = P => {
    const m = P.placement?.manualPose;
    return m && [m.az, m.el, m.roll].every(Number.isFinite) ? m : cameraRecord(P);
  };
  function skyReferences(g, byK) {
    const refs = new Map(), old = g.video?.automatic, cam = old?.registration;
    const scaleChangePct = sameCam(cam, g.cam) ? 0 : cam?.lens === g.cam.lens && cam.scale > 0
      ? (g.cam.scale / cam.scale - 1) * 100 : null;
    for (const s of g.auto?.shots || []) refs.set(s.comp, {
      rotation: tr(s.W), reference: scaleChangePct === 0 ? 'automatic' : 'recalibrated',
      confidence: s.zen?.conf ?? 0.5, scaleChangePct,
    });
    // 重新分析找不到太阳时，尝试用同一视频原来的天球方向。视场差太大的旧定位不参与。
    if (old && Math.abs(old.sunAlt - S.sun?.alt) <= 0.051) for (const c of new Set(g.comp)) {
      if (refs.has(c)) continue;
      const samples = [];
      for (const [k, P] of byK) if (g.comp[k] === c && P.autoPose) samples.push({ k, target: matOf(P.autoPose) });
      const ref = storedReference(g.auto?.C || g.relative, samples, scaleChangePct);
      if (ref) refs.set(c, ref);
    }
    return { refs, scaleChangePct };
  }

  /**
   * 求解, 把朝向写进照片. 锚点: 用户亲手对好的帧; 某个镜头里没有这样的帧而自动定到了天上 → 用自动的结果.
   * 返回 { placed, left, anchors, auto (用了自动结果的镜头数), moved }
   */
  function solveAndApply(g) {
    const anchors = new Map(), byK = new Map();
    g.photos.forEach(P => { if (alive(P)) byK.set(P.vk, P); });
    for (const [k, P] of byK) if (P.vAnchor && P.placed) anchors.set(k, matOf(manualPose(P)));
    const hand = anchors.size, byComponent = new Map();
    // 分别保留每个镜头的标注，不能跨断点套用。
    if (g.links) for (const k of anchors.keys()) {
      const c = g.comp[k];
      if (!byComponent.has(c)) byComponent.set(c, []);
      byComponent.get(c).push(k);
    }
    let placed = 0, left = 0;
    const landed = [];
    const base = g.auto?.C || g.relative;
    if (!base || !g.links) return { placed, left: [...byK.values()].filter(P => !P.placed).length, anchors: hand, auto: 0, moved: 0 };
    const { refs, scaleChangePct } = skyReferences(g, byK);
    const autoUsed = (g.auto?.shots || []).filter(s => !byComponent.has(s.comp)).length;
    const sol = refineManual({ C: base, links: g.links, comp: g.comp }, anchors, refs);
    g.sol = sol;
    let updated = 0;
    for (const [k, P] of byK) {
      const C = sol.C[k];
      if (!C) { if (!P.placed) left++; continue; }
      const mark = P.vAnchor && P.placed ? manualPose(P) : null;
      updated++;
      if (hand && g.auto && !P.autoPose) {
        const raw = worldPose(g.auto, k);
        if (raw) {
          const cam = { ...g.cam, az: P.az };
          camFromBasis(cam, raw.slice(0, 3), raw.slice(3, 6), raw.slice(6, 9));
          P.autoPose = { ...cameraRecord(cam), sunAlt: g.auto.h };
        }
      }
      P.lens = g.cam.lens; P.scale = g.cam.scale; P.fovSrc = 'set';
      camFromBasis(P, C.slice(0, 3), C.slice(3, 6), C.slice(6, 9));
      if (mark) {
        P.placement = { ...P.placement, method: 'anchor', manualPose: mark, fit: { ...sol.fit.get(k), scaleChangePct } };
        continue;
      }
      const anchorTrackingIndices = byComponent.get(g.comp[k]);
      P.placement = anchorTrackingIndices
        ? { method: 'propagated', sunAlt: S.sun?.alt, anchorTrackingIndices }
        : { method: 'auto', sunAlt: S.sun?.alt };
      if (!anchorTrackingIndices && !P.autoPose && g.auto) P.autoPose = { ...cameraRecord(P), sunAlt: g.auto.h };
      if (!P.placed) { placed++; landed.push(P); }
      P.placed = true; P.touched = true; P.vAuto = true;
    }
    if (landed.length > 1 && api.land) api.land(landed.sort((a, b) => a.vk - b.vk));
    return { placed, left, anchors: hand, auto: autoUsed, moved: updated,
      conflicts: hand ? [...sol.fit.values()].filter(m => m.outlier).length : null };
  }

  function report(g, r, fresh) {
    api.scheduleGains(); api.save();
    if (S.mode !== 'pano' && S.photos.some(p => p.placed)) api.setMode('pano');
    const tail = (r.left ? ' ' + t(g.stills ? 'auto.stillPartial' : 'auto.partial', { m: r.left }) : '') + (fresh && g.fixed > 0 ? ' ' + t('auto.erased') : '');
    if (r.conflicts != null) {
      const warning = r.conflicts ? ' ' + t('auto.conflict', { n: r.conflicts }) : '';
      api.toast(t('auto.refined', { n: r.moved, m: r.anchors }) + warning + tail, warning ? 18000 : 9000);
    } else if (fresh && g.auto && r.auto && !r.anchors) {
      // 全自动定到天上: 说清楚依据是什么、有多大把握
      const best = g.auto.shots.slice().sort((a, b) => b.zen.conf - a.zen.conf || b.frames - a.frames)[0], how = best.zen.how;
      const by = how.rho === 'parhelic' ? (best.zen.conf < 0.7 ? 'auto.byParhelicUnsure' : 'auto.byParhelic') : how.rho === 'mirror' ? 'auto.byMirror' : 'auto.byLevel';
      const source = how.rho === 'arcs' ? t('auto.byArcs', { arcs: best.zen.detail.arcFit.arcs.map(a => t('a.' + a.id)).join(' · ') }) : t(by);
      api.toast(t('auto.full', { n: r.placed || r.moved, h: g.auto.h.toFixed(1), fov: fovText(g.cam) }) + ' ' + source + ' ' + t('auto.fixHint') + tail, 20000);
    } else if (!r.placed && !r.moved) api.toast(fresh && g.auto ? t('auto.noSun', { fov: fovText(g.cam) }) : t('auto.none'), 14000);
    else api.toast((r.placed ? t('auto.done', { n: r.placed }) : t('auto.redone', { n: r.moved })) + tail, r.left ? 14000 : 7000);
    api.refresh();
    return fresh;
  }
  const failed = g => err => { console.error(err); g.state = 'idle'; if (g.video) g.video.state = 'failed'; stop(g); if (fx) fx.end(g); api.toast(t('auto.none'), 9000); api.refresh(); };

  /** 全自动: 这组帧不用用户先对一帧. 开始了返回 true */
  function start(g) {
    if (!groups.includes(g) || g.state === 'running' || g.n < 4) return false;
    analyse(g, null).then(ok => {
      if (!ok) return;
      const res = g.auto;
      // 视场: 画面转得够多 (定得出来) 或者被闭环 / 22° 晕校过, 才写进还没放上的照片
      if (res.calib && (res.calib.sharp >= 0.03 || res.loops > 0 || res.ringFix || res.ringCal)) for (const P of g.photos) if (alive(P) && !P.placed) { P.lens = g.cam.lens; P.scale = g.cam.scale; P.fovSrc = 'set'; }
      if (res.shots.length && res.h != null && g.hFixed == null) api.setSun(res.h);
      report(g, solveAndApply(g), true);
    }).catch(failed(g));
    return true;
  }

  /**
   * 用户把一张照片放上了天球. 是视频组里的帧 → 接手后面的事, 返回 true.
   * 镜头 (公式、视场) 以这一帧为准, 整组照片跟着用.
   */
  function onPlaced(P) {
    const g = P.vg;
    if (!g || !groups.includes(g) || g.state === 'running') return false;
    P.vAnchor = true; P.vAuto = false;
    P.placement = { ...P.placement, method: 'anchor', manualPose: cameraRecord(P) };
    const cam = camOf(P);
    for (const Q of g.photos) if (alive(Q) && Q !== P) { Q.lens = cam.lens; Q.scale = cam.scale; if (Q.fovSrc === 'guess') Q.fovSrc = 'set'; }
    if (g.video?.selection?.autoRequested === false) return false;
    if (g.state === 'done' && sameCam(g.cam, cam)) { report(g, solveAndApply(g), false); return true; }
    if (g.n < 2) return false;
    if (S.photos.some(p => p.placed)) api.setMode('pano');
    if (!(fx && fx.on)) api.toast(t('auto.start', { n: g.photos.filter(alive).length - 1 }), 5000);
    analyse(g, cam).then(ok => { if (ok) report(g, solveAndApply(g), true); }).catch(failed(g));
    return true;
  }
  function canRefine(P) {
    const g = P?.vg;
    return !!(g && groups.includes(g) && !running() && g.n >= 2 && g.photos.filter(alive).length >= 2 &&
      g.photos.some(Q => alive(Q) && Q.placed && Q.vAnchor));
  }
  function refine(P) {
    if (!canRefine(P)) return false;
    const g = P.vg, cam = camOf(g.photos.find(Q => alive(Q) && Q.placed && Q.vAnchor));
    // 复用未动过的自动结果。更换镜头、只做过相对配准、从存档重开时，用当前镜头重新定天球。
    if (g.auto && g.state === 'done' && sameCam(g.cam, cam) && Math.abs((g.auto.h ?? S.sun.alt) - S.sun.alt) <= 0.051) {
      report(g, solveAndApply(g), false);
    } else {
      analyse(g, cam, true).then(ok => { if (ok) report(g, solveAndApply(g), true); }).catch(failed(g)).finally(() => {
        // 普通照片的跟踪图按需生成。退出后恢复逐张编辑，保留原标注和拟合记录。
        if (!g.stills) return;
        for (const p of g.photos) if (p.vg === g) {
          delete p.vg; delete p.vk; delete p.vAnchor; delete p.vAuto;
        }
        const i = groups.indexOf(g);
        if (i >= 0) groups.splice(i, 1);
        api.refresh();
      });
    }
    return true;
  }
  /** 用户把一帧拿下来重新调: 它不再是锚点 (再放上时重新算) */
  function onUnplaced(P) { if (P.vg) { P.vAnchor = false; P.vAuto = false; } }
  function cancel() {
    const g = running();
    if (!g) return;
    if (g.stage === 'show' && fx) { fx.skip(); return; }           // 结果已经出来了, 只是在演示: 「跳过」
    stop(g); if (fx) fx.end(g); g.state = g.links ? 'done' : 'idle'; g.progress = 0; g.stage = '';
    if (g.video) g.video.state = 'cancelled';
    api.toast(t('auto.cancelled'));
    api.refresh();
  }
  /** 这张照片现在能不能动 (所在的组正在自动对齐时不能) */
  const busy = P => !!(P && P.vg && P.vg.state === 'running');

  return { addGroup, prune, start, onPlaced, onUnplaced, canRefine, refine, cancel, busy, running, groups, solveAndApply };
}
