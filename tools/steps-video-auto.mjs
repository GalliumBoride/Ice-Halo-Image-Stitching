// 视频自动对齐的浏览器测试 (无头 Chrome), 需要一段真实视频 (不随仓库发布):
//   VIDEO=<视频路径> [TRUTH=<真值 json>] [EVERY=1] [ANCHOR=0] node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-video-auto.mjs
// 真值 json (可选): { frames: [视频帧号], Q: [世界 → 相机 (右, 下, 前) 的 3×3, 行优先], F: 焦距 (像素, 原始宽度下), HS: 太阳高度, fps }
//   有真值: 把锚点帧设成真值再放上天球, 其余帧自动对齐后逐帧与真值比.  没有真值: 锚点帧原样放上, 只看流程走不走得通.
import fs from 'node:fs';
import { camFromBasis } from '../src/app/geom.js';

export default async function (t) {
  const VIDEO = process.env.VIDEO, TRUTH = process.env.TRUTH ? JSON.parse(fs.readFileSync(process.env.TRUTH, 'utf8')) : null;
  if (!VIDEO) { console.log('set VIDEO=<path to a video> to run this test'); return; }
  const EVERY = +(process.env.EVERY || 1), ANCHOR = +(process.env.ANCHOR || 0), fps = (TRUTH && TRUTH.fps) || 24;
  await t.ev(`localStorage.clear(); localStorage.setItem('ice-halo-image-stitching.lang', '${process.env.UILANG || 'en'}'); location.hash = '#fresh,notour'; location.reload(); 1`); await t.sleep(1500);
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
  if (TRUTH) {
    const n0 = [0, 1, -1].map(d => frameOf(g.times[ANCHOR]) + d).find(n => idx.has(n)), c = camOfQ(TRUTH.Q[idx.get(n0)]);
    const w = await t.ev(`__stitch.S.photos[${ANCHOR}].ow`), scale = (w / 2) / TRUTH.F;
    await t.ev(`(() => { const s = __stitch, P = s.S.photos[${ANCHOR}]; s.S.sun.alt = ${TRUTH.HS}; s.S.cur = ${ANCHOR}; P.lens = 'linear'; P.scale = ${scale}; Object.assign(P, ${JSON.stringify(c)}); s.requestArcs(); s.refresh(); })(); 1`);
    await t.sleep(600);
    await t.shot('tools/shots/va-03-anchor-fitted.png');
  } else await t.ev(`__stitch.S.cur = ${ANCHOR}; __stitch.refresh(); 1`);
  await t.ev(`__stitch.place(); 1`); await t.sleep(700);
  console.log('after placing the anchor:', await t.ev(`JSON.stringify({ mode: __stitch.S.mode, running: !!__stitch.auto.running(), bar: document.getElementById('autoBar').hidden ? null : document.getElementById('autoText').textContent, status: document.getElementById('statusText').textContent })`));
  await t.shot('tools/shots/va-04-running.png');
  const ta = await until(`!__stitch.auto.running()`, 600000, 'automatic alignment');
  await t.sleep(800);
  const st = JSON.parse(await t.ev(`JSON.stringify((() => { const s = __stitch, g = s.auto.groups[0]; return { state: g.state, links: g.links ? [g.links.filter(l => l.kind === 'adj').length, g.links.filter(l => l.kind === 'long').length] : null, cuts: g.cuts, placed: s.S.photos.map(p => p.placed), auto: s.S.photos.map(p => !!p.vAuto), poses: s.S.photos.map(p => [p.az, p.el, p.roll, p.scale]), gains: s.S.photos.map(p => +(p.autoGain || 1).toFixed(3)), toast: document.getElementById('toast').textContent, mode: s.S.mode }; })())`));
  console.log(`aligned in ${(ta / 1000).toFixed(1)} s: state ${st.state}, links ${st.links}, breaks after tracking frames ${JSON.stringify(st.cuts)}, placed ${st.placed.filter(Boolean).length} of ${st.placed.length}, mode ${st.mode}`);
  console.log('toast:', st.toast);
  await t.shot('tools/shots/va-05-pano.png');
  const d2r = Math.PI / 180;
  const basisOf = c => { const a = c.az * d2r, e = c.el * d2r, f = [Math.cos(e) * Math.cos(a), -Math.cos(e) * Math.sin(a), Math.sin(e)], r0 = [-Math.sin(a), -Math.cos(a), 0], u0 = [r0[1] * f[2] - r0[2] * f[1], r0[2] * f[0] - r0[0] * f[2], r0[0] * f[1] - r0[1] * f[0]], q = c.roll * d2r, cq = Math.cos(q), sq = Math.sin(q); return [r0.map((v, i) => v * cq + u0[i] * sq), u0.map((v, i) => v * cq - r0[i] * sq), f]; };
  const ang = (A, B) => { let tr = 0; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) tr += A[i][j] * B[i][j]; return Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2))) / d2r; };
  if (TRUTH) {
    // 逐帧与真值比 (浏览器按时刻取帧, 不保证正好是第几帧: 与前后 3 帧里最接近的比, 后面的 +1 / −2 是差了几帧)
    const errs = [], rows = [];
    st.poses.forEach((p, i) => {
      if (!st.placed[i] || i === ANCHOR) return;
      const n = frameOf(g.times[i]); let best = Infinity, off = 0;
      for (const d of [-3, -2, -1, 0, 1, 2, 3]) if (idx.has(n + d)) { const Q = TRUTH.Q[idx.get(n + d)], T = [[Q[0], Q[1], Q[2]], [-Q[3], -Q[4], -Q[5]], [Q[6], Q[7], Q[8]]], e = ang(basisOf({ az: p[0], el: p[1], roll: p[2] }), T); if (e < best) { best = e; off = d; } }
      if (Number.isFinite(best)) { errs.push(best); rows.push(`${g.times[i].toFixed(1)}s:${best.toFixed(2)}${off ? (off > 0 ? '+' : '') + off : ''}`); }
    });
    const s = [...errs].sort((a, b) => a - b), q = p => s[Math.min(s.length - 1, Math.floor(p * s.length))];
    console.log(`vs truth (${errs.length} frames): median ${q(0.5).toFixed(2)}°, 90% ${q(0.9).toFixed(2)}°, max ${s[s.length - 1].toFixed(2)}°`);
    console.log('  per frame:', rows.join(' '));
    console.log('  not placed:', st.placed.map((p, i) => (p ? null : g.times[i].toFixed(1) + 's')).filter(Boolean).join(' ') || 'none');
  }
  console.log('gains:', JSON.stringify(st.gains));
  await t.ev(`__stitch.preset('zenith'); 1`); await t.sleep(900); await t.shot('tools/shots/va-06-zenith.png');
  // 第二个镜头: 把没跟上的第一帧设成真值再放上 → 那一段立刻跟上 (配准结果是留着的)
  const todo = st.placed.findIndex(p => !p);
  if (TRUTH && todo >= 0) {
    const cand = st.placed.map((p, i) => (p ? -1 : i)).filter(i => i >= 0), pick = cand[Math.min(cand.length - 1, 3)];
    const n0 = [0, 1, -1].map(d => frameOf(g.times[pick]) + d).find(n => idx.has(n));
    if (n0 !== undefined) {
      const c = camOfQ(TRUTH.Q[idx.get(n0)]);
      await t.ev(`(() => { const s = __stitch; s.setMode('align'); s.S.cur = ${pick}; Object.assign(s.S.photos[${pick}], ${JSON.stringify(c)}); s.refresh(); })(); 1`); await t.sleep(300);
      await t.ev(`__stitch.place(); 1`); await t.sleep(1500);
      const s2 = JSON.parse(await t.ev(`JSON.stringify({ placed: __stitch.S.photos.map(p => p.placed), running: !!__stitch.auto.running(), toast: document.getElementById('toast').textContent, poses: __stitch.S.photos.map(p => [p.az, p.el, p.roll]) })`));
      console.log(`second anchor = photo ${pick} (${g.times[pick].toFixed(1)} s): placed ${s2.placed.filter(Boolean).length} of ${s2.placed.length}, re-analysing: ${s2.running}`); console.log('toast:', s2.toast);
      const e2 = [];
      s2.poses.forEach((p, i) => {
        if (st.placed[i] || !s2.placed[i] || i === pick) return;
        const n = frameOf(g.times[i]); let best = Infinity;
        for (const d of [-3, -2, -1, 0, 1, 2, 3]) if (idx.has(n + d)) { const Q = TRUTH.Q[idx.get(n + d)], T = [[Q[0], Q[1], Q[2]], [-Q[3], -Q[4], -Q[5]], [Q[6], Q[7], Q[8]]]; best = Math.min(best, ang(basisOf({ az: p[0], el: p[1], roll: p[2] }), T)); }
        if (Number.isFinite(best)) e2.push(best);
      });
      const z = [...e2].sort((a, b) => a - b);
      if (z.length) console.log(`  second part vs truth (${z.length} frames): median ${z[Math.floor(z.length / 2)].toFixed(2)}°, max ${z[z.length - 1].toFixed(2)}°`);
      console.log('  masks:', await t.ev(`JSON.stringify(__stitch.S.photos.map(p => p.masked ? 1 : 0)).replace(/,/g, '')`));
      await t.ev(`__stitch.preset('zenith'); 1`); await t.sleep(900); await t.shot('tools/shots/va-07-both-shots.png');
    }
  }
}
