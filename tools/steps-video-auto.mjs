// 视频自动对齐的浏览器测试 (无头 Chrome), 需要一段真实视频 (不随仓库发布):
//   VIDEO=<视频路径> [TRUTH=<真值 json>] [EVERY=1] [ANCHOR=0] [NOFX=1 不显示分析画面] node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-video-auto.mjs
// 真值 json (可选): { frames: [视频帧号], Q: [世界 → 相机 (右, 下, 前) 的 3×3, 行优先], F: 焦距 (像素, 原始宽度下), HS: 太阳高度, fps }
//   ① 全自动: 帧加进来就自己开始 (定视场、配准、找太阳和天顶), 完成后看放上了多少帧; 有真值就逐帧比.
//   ② 亲手对一帧 (只在有真值时): 把第 ANCHOR 帧拿下来, 设成真值 (镜头也用真值的) 再放上 → 按用户的镜头重新配准, 再逐帧比.
//   ③ CANCEL=1 (要有真值): 全自动跑到一半点「取消」, 再亲手对一帧 → 走「亲手对一帧, 其余跟上」的老流程.
import fs from 'node:fs';
import { basis, camFromBasis } from '../src/app/geom.js';
import { worldPose } from '../src/vid/pilot.js';
import { angleDeg, mul, tr } from '../src/vid/rot.js';

export default async function (t) {
  const VIDEO = process.env.VIDEO, TRUTH = process.env.TRUTH ? JSON.parse(fs.readFileSync(process.env.TRUTH, 'utf8')) : null;
  if (!VIDEO) { console.log('set VIDEO=<path to a video> to run this test'); return; }
  const EVERY = +(process.env.EVERY || 1), ANCHOR = +(process.env.ANCHOR || 0), fps = (TRUTH && TRUTH.fps) || 24;
  await t.ev(`localStorage.clear(); localStorage.setItem('ice-halo-image-stitching.lang', '${process.env.UILANG || 'en'}'); location.hash = '#fresh,notour${process.env.NOFX ? ',nofx' : ''}'; location.reload(); 1`); await t.sleep(1500);
  const until = async (expr, ms, what) => { const t0 = Date.now(); for (;;) { if (await t.ev(expr)) return Date.now() - t0; if (Date.now() - t0 > ms) throw new Error('timeout: ' + what); await t.sleep(250); } };
  await t.ev(`document.getElementById('btnVideo').click(); 1`);
  await t.files('#fileVideo', [VIDEO]);
  await until(`Number.isFinite(document.getElementById('vidEl').duration) && document.getElementById('vidMeta').textContent.length > 0`, 20000, 'video metadata');
  await t.ev(`(() => { const e = document.getElementById('vidEvery'); e.value = ${EVERY}; e.dispatchEvent(new Event('input')); })(); 1`);
  console.log('video:', await t.ev(`document.getElementById('vidMeta').textContent`), '|', await t.ev(`document.getElementById('vidCount').textContent`), '|', await t.ev(`document.getElementById('vidAutoNote').textContent`));
  await t.shot('tools/shots/va-01-dialog.png');
  await t.ev(`document.getElementById('btnVidAdd').click(); 1`);
  const tx = await until(`document.getElementById('dlgVideo').hidden && __stitch.S.photos.length > 1 && __stitch.auto.groups.length > 0`, 240000, 'frame extraction');
  const g = JSON.parse(await t.ev(`JSON.stringify((() => { const g = __stitch.auto.groups[0]; return { n: g.n, w: g.w, h: g.h, kf: g.kf, ks: g.ks, times: g.ks.map(k => g.times[k]), photos: g.photos.length }; })())`));
  console.log(`extracted in ${(tx / 1000).toFixed(1)} s: ${g.photos} photos + ${g.n} tracking frames of ${g.w} × ${g.h} (kf ${g.kf.toFixed(4)})`);
  console.log('toast:', await t.ev(`document.getElementById('toast').textContent`));
  await t.shot('tools/shots/va-02-first-frame.png');
  const frameOf = sec => Math.round(sec * fps);
  const idx = TRUTH ? new Map(TRUTH.frames.map((f, i) => [f, i])) : null;
  const camOfQ = Q => { const c = { az: 0, el: 0, roll: 0 }; camFromBasis(c, [Q[0], Q[1], Q[2]], [-Q[3], -Q[4], -Q[5]], [Q[6], Q[7], Q[8]]); return c; };
  // ① 全自动
  await t.sleep(700);
  console.log('started by itself:', await t.ev(`JSON.stringify({ mode: __stitch.S.mode, running: !!__stitch.auto.running(), bar: document.getElementById('autoBar').hidden ? null : document.getElementById('autoText').textContent })`));
  await t.shot('tools/shots/va-03-running.png');
  if (process.env.CANCEL && TRUTH) {
    // ③ 中途取消, 再亲手对一帧 (CANCEL=1): 取消后帧都留着不放; 对好一帧放上 → 按老办法 (用户的镜头) 配准
    await t.sleep(2000);
    await t.ev(`document.getElementById('autoCancel').click(); 1`); await t.sleep(600);
    console.log('cancelled:', await t.ev(`JSON.stringify({ running: !!__stitch.auto.running(), state: __stitch.auto.groups[0].state, placed: __stitch.S.photos.filter(p => p.placed).length, bar: !document.getElementById('autoBar').hidden, toast: document.getElementById('toast').textContent })`));
    const n0 = [0, 1, -1].map(d => frameOf(g.times[ANCHOR]) + d).find(n => idx.has(n)), c = camOfQ(TRUTH.Q[idx.get(n0)]);
    const w = await t.ev(`__stitch.S.photos[${ANCHOR}].ow`), scale = (w / 2) / TRUTH.F;
    await t.ev(`(() => { const s = __stitch; s.setMode('align'); s.S.sun.alt = ${TRUTH.HS}; s.S.cur = ${ANCHOR}; const P = s.S.photos[${ANCHOR}]; P.lens = 'linear'; P.scale = ${scale}; Object.assign(P, ${JSON.stringify(c)}); s.requestArcs(); s.refresh(); })(); 1`);
    await t.sleep(400);
    await t.ev(`__stitch.place(); 1`); await t.sleep(700);
    const tb = await until(`!__stitch.auto.running()`, 600000, 'alignment from the hand-fitted frame');
    await t.sleep(900);
    const s3 = JSON.parse(await t.ev(`JSON.stringify({ placed: __stitch.S.photos.map(p => p.placed), poses: __stitch.S.photos.map(p => [p.az, p.el, p.roll]), auto: !!__stitch.auto.groups[0].auto, sun: __stitch.S.sun.alt, toast: document.getElementById('toast').textContent })`));
    console.log(`after cancelling, hand-fitted photo ${ANCHOR}: ${(tb / 1000).toFixed(1)} s, placed ${s3.placed.filter(Boolean).length} of ${s3.placed.length}, automatic result kept: ${s3.auto}, sun height still ${s3.sun}°`);
    console.log('toast:', s3.toast);
    const d2r = Math.PI / 180, errs = [];
    const B = c => { const a = c[0] * d2r, e = c[1] * d2r, f = [Math.cos(e) * Math.cos(a), -Math.cos(e) * Math.sin(a), Math.sin(e)], r0 = [-Math.sin(a), -Math.cos(a), 0], u0 = [r0[1] * f[2] - r0[2] * f[1], r0[2] * f[0] - r0[0] * f[2], r0[0] * f[1] - r0[1] * f[0]], q = c[2] * d2r, cq = Math.cos(q), sq = Math.sin(q); return [[0, 1, 2].map(i => cq * r0[i] + sq * u0[i]), [0, 1, 2].map(i => -sq * r0[i] + cq * u0[i]), f]; };
    s3.poses.forEach((p, i) => { if (!s3.placed[i] || i === ANCHOR) return; const n = frameOf(g.times[i]); let best = Infinity; for (const d of [-3, -2, -1, 0, 1, 2, 3]) if (idx.has(n + d)) { const Q = TRUTH.Q[idx.get(n + d)], T = [[Q[0], Q[1], Q[2]], [-Q[3], -Q[4], -Q[5]], [Q[6], Q[7], Q[8]]], A = B(p); let tr = 0; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) tr += A[a][b] * T[a][b]; best = Math.min(best, Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2))) / d2r); } if (Number.isFinite(best)) errs.push(best); });
    errs.sort((a, b) => a - b);
    if (errs.length) console.log(`  vs truth (${errs.length} frames): median ${errs[errs.length >> 1].toFixed(2)}°, max ${errs[errs.length - 1].toFixed(2)}°`);
    return;
  }
  const stages = new Set(), t0 = Date.now();
  for (;;) { const r = await t.ev(`(() => { const g = __stitch.auto.running(); return g ? g.stage : ''; })()`); if (!r) break; stages.add(r); if (Date.now() - t0 > 900000) throw new Error('timeout: automatic alignment'); await t.sleep(200); }
  const ta = Date.now() - t0;
  await t.sleep(900);
  const snap = async () => JSON.parse(await t.ev(`JSON.stringify((() => { const s = __stitch, g = s.auto.groups[0], a = g.auto; return { state: g.state, links: g.links ? [g.links.filter(l => l.kind === 'adj').length, g.links.filter(l => l.kind === 'long').length, g.links.filter(l => l.kind === 'loop').length] : null, cuts: g.cuts, cam: g.cam, sun: s.S.sun, placed: s.S.photos.map(p => p.placed), poses: s.S.photos.map(p => [p.az, p.el, p.roll]), scales: [...new Set(s.S.photos.map(p => p.lens + ' ' + p.scale.toFixed(4)))], mode: s.S.mode, toast: document.getElementById('toast').textContent, gains: s.S.photos.slice(0, 6).map(p => +(p.autoGain || 1).toFixed(3)), auto: a && { calib: a.calib, loops: a.loops, loopFix: a.loopFix, ringFix: a.ringFix, h: a.h, conf: a.conf, shots: a.shots.map(x => ({ comp: x.comp, frames: x.frames, sun: x.sun.frames, ring: x.ring && [x.ring.edge, x.ring.spread, x.ring.n], h: x.zen.h, rho: x.zen.rho, how: x.zen.how, conf: x.zen.conf, h0: x.zen.detail.h0, cover: x.cover })) } }; })())`));
  const st = await snap();
  console.log(`aligned in ${(ta / 1000).toFixed(1)} s (stages ${[...stages].join(' → ')}): state ${st.state}, links adj/long/loop ${st.links}, breaks after tracking frames ${JSON.stringify(st.cuts)}, placed ${st.placed.filter(Boolean).length} of ${st.placed.length}, mode ${st.mode}`);
  console.log('toast:', st.toast);
  if (st.auto) {
    const a = st.auto;
    // 最终照片必须保留逐帧校正，不可在写入时只用第一帧重建整段。
    const res = JSON.parse(await t.ev(`JSON.stringify((() => {
      const a = __stitch.auto.groups[0].auto;
      return { C: a.C, comp: a.comp, shots: a.shots.map(({comp, W}) => ({comp, W})) };
    })())`));
    let worst = 0;
    g.ks.forEach((k, i) => {
      const target = worldPose(res, k);
      if (!!target !== !!st.placed[i]) throw new Error('Unexpected placement of photo ' + i);
      if (!target) return;
      const [az, el, roll] = st.poses[i], b = basis({ az, el, roll });
      worst = Math.max(worst, angleDeg(mul([...b.r, ...b.u, ...b.f], tr(target))));
    });
    if (!(worst < 1e-5)) throw new Error('Photo orientation changed after automatic alignment by ' + worst + '°');
    console.log('maximum change when applying the automatic poses:', worst.toExponential(2) + '°');
    console.log(`lens: self-calibrated ${a.calib.lens} × ${a.calib.scale.toFixed(4)} (sharpness ${a.calib.sharp.toFixed(3)})` + (a.loopFix ? `, loops × ${a.loopFix.kappa.toFixed(4)} (${a.loopFix.before.toFixed(2)}° → ${a.loopFix.after.toFixed(2)}°)` : '') + (a.ringFix ? `, 22° ring × ${a.ringFix.factor.toFixed(4)}` : '') + `; photos now ${st.scales.join(' | ')}; ${a.loops} loop links` + (TRUTH ? `   [truth scale ${((await t.ev(`__stitch.S.photos[0].ow`)) / 2 / TRUTH.F).toFixed(4)}]` : ''));
    console.log(`sun height ${a.h == null ? '—' : a.h.toFixed(2) + '°'} → set to ${st.sun.alt}° (locked ${st.sun.locked})` + (TRUTH ? `   [truth ${TRUTH.HS.toFixed(2)}°]` : '') + `, confidence ${a.conf.toFixed(2)}`);
    for (const x of a.shots) console.log(`  shot ${x.comp}: ${x.frames} tracking frames, sun in ${x.sun}, ring ${x.ring ? x.ring[0].toFixed(2) + '° ±' + x.ring[1].toFixed(2) + ' (' + x.ring[2] + '/12)' : '—'}, level-frame estimate ${x.h0.toFixed(2)}°, sun height ${x.h.toFixed(2)}°, roll ${x.rho.toFixed(2)}° [${x.how.rho}/${x.how.h}] conf ${x.conf.toFixed(2)}, sky covered ${(100 * x.cover).toFixed(0)}%`);
  }
  await t.shot('tools/shots/va-04-pano.png');
  const d2r = Math.PI / 180;
  const basisOf = c => { const a = c.az * d2r, e = c.el * d2r, f = [Math.cos(e) * Math.cos(a), -Math.cos(e) * Math.sin(a), Math.sin(e)], r0 = [-Math.sin(a), -Math.cos(a), 0], u0 = [r0[1] * f[2] - r0[2] * f[1], r0[2] * f[0] - r0[0] * f[2], r0[0] * f[1] - r0[1] * f[0]], q = c.roll * d2r, cq = Math.cos(q), sq = Math.sin(q); return [r0.map((v, i) => v * cq + u0[i] * sq), u0.map((v, i) => v * cq - r0[i] * sq), f]; };
  const ang = (A, B) => { let tr = 0; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) tr += A[i][j] * B[i][j]; return Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2))) / d2r; };
  const versus = (S2, skip, label) => {
    // 逐帧与真值比 (浏览器按时刻取帧, 不保证正好是第几帧: 与前后 3 帧里最接近的比)
    const errs = [], rows = [];
    S2.poses.forEach((p, i) => {
      if (!S2.placed[i] || i === skip) return;
      const n = frameOf(g.times[i]); let best = Infinity;
      for (const d of [-3, -2, -1, 0, 1, 2, 3]) if (idx.has(n + d)) { const Q = TRUTH.Q[idx.get(n + d)], T = [[Q[0], Q[1], Q[2]], [-Q[3], -Q[4], -Q[5]], [Q[6], Q[7], Q[8]]]; best = Math.min(best, ang(basisOf({ az: p[0], el: p[1], roll: p[2] }), T)); }
      if (Number.isFinite(best)) { errs.push(best); rows.push(`${g.times[i].toFixed(1)}s:${best.toFixed(2)}`); }
    });
    const s = [...errs].sort((a, b) => a - b), q = p => s[Math.min(s.length - 1, Math.floor(p * s.length))];
    console.log(`${label} vs truth (${errs.length} frames): median ${q(0.5).toFixed(2)}°, 90% ${q(0.9).toFixed(2)}°, max ${s[s.length - 1].toFixed(2)}°`);
    console.log('  per frame:', rows.join(' '));
    console.log('  not placed:', S2.placed.map((p, i) => (p ? null : g.times[i].toFixed(1) + 's')).filter(Boolean).join(' ') || 'none');
  };
  if (TRUTH) versus(st, -1, 'fully automatic');
  await t.ev(`__stitch.preset('zenith'); 1`); await t.sleep(900); await t.shot('tools/shots/va-05-zenith.png');
  // ② 亲手对一帧: 拿下来, 设成真值 (镜头也是), 再放上 → 视场变了, 按用户的镜头重新配准
  if (TRUTH && st.placed[ANCHOR]) {
    const n0 = [0, 1, -1].map(d => frameOf(g.times[ANCHOR]) + d).find(n => idx.has(n)), c = camOfQ(TRUTH.Q[idx.get(n0)]);
    const w = await t.ev(`__stitch.S.photos[${ANCHOR}].ow`), scale = (w / 2) / TRUTH.F;
    await t.ev(`(() => { const s = __stitch; s.S.cur = ${ANCHOR}; s.unplace(); const P = s.S.photos[${ANCHOR}]; P.lens = 'linear'; P.scale = ${scale}; Object.assign(P, ${JSON.stringify(c)}); s.refresh(); })(); 1`);
    await t.sleep(400);
    await t.ev(`__stitch.place(); 1`); await t.sleep(700);
    const again = await t.ev(`!!__stitch.auto.running()`);
    const tb = await until(`!__stitch.auto.running()`, 600000, 'alignment from the hand-fitted frame');
    await t.sleep(900);
    const s2 = await snap();
    console.log(`hand-fitted photo ${ANCHOR} with the truth lens: re-analysed ${again} (${(tb / 1000).toFixed(1)} s), links adj/long/loop ${s2.links}, placed ${s2.placed.filter(Boolean).length} of ${s2.placed.length}; photos now ${s2.scales.join(' | ')}`);
    console.log('toast:', s2.toast);
    versus(s2, ANCHOR, 'from one hand-fitted frame');
    console.log('  masks:', await t.ev(`JSON.stringify(__stitch.S.photos.map(p => p.masked ? 1 : 0)).replace(/,/g, '')`));
    await t.ev(`__stitch.preset('zenith'); 1`); await t.sleep(900); await t.shot('tools/shots/va-06-hand.png');
  }
  console.log('gains:', JSON.stringify(st.gains));
}
