// 「分析过程的画面」的浏览器检查 (无头 Chrome), 需要一段真实视频 (不随仓库发布; 截图在 tools/shots, 同样不提交):
//   VIDEO=<视频路径> [EVERY=1] [UILANG=en|zh-CN] [W=1400 H=860] [TOGGLE=1] [SHOTS=0] [NOFX=1] node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-fx.mjs
// SHOTS=0: 不截图, 只计时 (截图本身会拖慢); NOFX=1: 关掉这层画面 (#nofx), 用来对比用时.
// 全自动跑一遍: 画面每换一个阶段 (或每隔 1.5 s) 截一张图, 最后看结果有没有照常放上、有没有报错.
// TOGGLE=1: 中途点「隐藏过程」再点「显示过程」, 看两边都不出错.
export default async function (t) {
  const VIDEO = process.env.VIDEO;
  if (!VIDEO) { console.log('set VIDEO=<path to a video> to run this test'); return; }
  const EVERY = +(process.env.EVERY || 1), tag = process.env.TAG || 'fx', SHOTS = process.env.SHOTS !== '0';
  const fsx = await import('node:fs');
  const snapTo = async name => { if (!SHOTS) return; const r = await t.raw('Page.captureScreenshot', { format: 'png' }); fsx.writeFileSync(name, Buffer.from(r.result.data, 'base64')); };
  if (process.env.W) await t.size(+process.env.W, +(process.env.H || 860));
  await t.ev(`localStorage.clear(); localStorage.setItem('ice-halo-image-stitching.lang', '${process.env.UILANG || 'en'}'); location.hash = '#fresh,notour${process.env.NOFX ? ',nofx' : ''}'; location.reload(); 1`); await t.sleep(1500);
  const until = async (expr, ms, what) => { const t0 = Date.now(); for (;;) { if (await t.ev(expr)) return Date.now() - t0; if (Date.now() - t0 > ms) throw new Error('timeout: ' + what); await t.sleep(200); } };
  await t.ev(`document.getElementById('btnVideo').click(); 1`);
  await t.files('#fileVideo', [VIDEO]);
  await until(`Number.isFinite(document.getElementById('vidEl').duration) && document.getElementById('vidMeta').textContent.length > 0`, 20000, 'video metadata');
  await t.ev(`(() => { const e = document.getElementById('vidEvery'); e.value = ${EVERY}; e.dispatchEvent(new Event('input')); })(); 1`);
  await t.ev(`document.getElementById('btnVidAdd').click(); 1`);
  await until(`document.getElementById('dlgVideo').hidden && __stitch.S.photos.length > 1 && __stitch.auto.groups.length > 0`, 240000, 'frame extraction');
  const state = async () => JSON.parse(await t.ev(`JSON.stringify((() => { const s = __stitch, g = s.auto.running(), f = s.fx, st = f && f.state; return { run: !!g, stage: g ? g.stage : '', p: g ? g.progress : 1, showing: !!(f && f.showing()), canvas: !document.getElementById('fx').hidden, view: st ? st.view : '', fin: st && st.final ? Math.round(performance.now() - st.final.t0) : -1, log: st ? st.log.length : 0, bar: document.getElementById('autoText').textContent, cancel: document.getElementById('autoCancel').textContent, fxBtn: document.getElementById('autoFx').textContent, toast: document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent.slice(0, 60) }; })())`));
  let last = '', lastAt = 0, n = 0, toggled = 0;
  const t0 = Date.now(), seen = [];
  for (;;) {
    const s = await state();
    if (!s.run) break;
    const key = `${s.stage}|${s.view}|${s.fin < 0 ? '' : Math.floor(s.fin / 450)}`;
    if (key !== last || Date.now() - lastAt > 1500) {
      last = key; lastAt = Date.now(); n++;
      seen.push(`${((Date.now() - t0) / 1000).toFixed(1)}s ${s.stage}/${s.view}${s.fin >= 0 ? '/' + s.fin : ''} ${Math.round(100 * s.p)}% [${s.bar} | ${s.cancel} | ${s.fxBtn}]${s.toast ? ' toast: ' + s.toast : ''}`);
      await snapTo(`tools/shots/${tag}-${String(n).padStart(2, '0')}-${s.stage}-${s.view}.png`);
    }
    if (process.env.TOGGLE && !toggled && s.stage === 'long') { toggled = 1; await t.ev(`document.getElementById('autoFx').click(); 1`); await t.sleep(400); const a = await state(); await t.ev(`document.getElementById('autoFx').click(); 1`); await t.sleep(400); const b = await state(); console.log(`toggle: hidden → showing ${a.showing}, canvas ${a.canvas}, button "${a.fxBtn}"; shown again → showing ${b.showing}, canvas ${b.canvas}, button "${b.fxBtn}"`); }
    if (Date.now() - t0 > 900000) throw new Error('timeout: automatic alignment');
    await t.sleep(SHOTS ? 120 : 250);
  }
  const ta = Date.now() - t0;
  console.log(`analysis + presentation: ${(ta / 1000).toFixed(1)} s, ${SHOTS ? n + ' screenshots' : 'no screenshots'}`);
  if (SHOTS) for (const l of seen) console.log('  ' + l); else { const firstOf = name => seen.find(l => l.includes(' ' + name + '/')); console.log('  stage starts: ' + ['coarse', 'cost', 'ringpts', 'adj', 'long', 'loop', 'sky', 'ring', 'show'].map(nm => { const l = firstOf(nm); return l ? nm + ' ' + l.split(' ')[0] : null; }).filter(Boolean).join(', ')); }
  for (let i = 0; i < 4; i++) { await snapTo(`tools/shots/${tag}-land-${i}.png`); await t.sleep(350); }
  await t.sleep(1500);
  const end = JSON.parse(await t.ev(`JSON.stringify((() => { const s = __stitch, g = s.auto.groups[0], a = g.auto; return { state: g.state, placed: s.S.photos.filter(p => p.placed).length, n: s.S.photos.length, mode: s.S.mode, fxCanvasHidden: document.getElementById('fx').hidden, fxOn: document.getElementById('plot').classList.contains('fx-on'), landing: s.S.photos.filter(p => p.landAt).length, motion: a && a.calib && +a.calib.scale.toFixed(4), ring: a && a.ringSeen && { scale: +a.ringSeen.scale.toFixed(4), rms: +a.ringSeen.rms.toFixed(3), frames: a.ringSeen.frames, used: !!a.ringCal }, loops: a && a.loopFix && +a.loopFix.kappa.toFixed(4), sunPick: a && a.sunPick && [...a.sunPick.values()].map(p => ({ pick: p.pick, byHalo: p.byHalo, c: p.scores.map(q => q.frames + 'fr ' + q.off.toFixed(1) + 'deg 22:' + q.n22 + '/' + q.of22 + '@' + (q.th22 || 0).toFixed(2) + ' 46:' + q.n46 + '/' + q.of46) })), ringPose: a && a.ringPose && { frames: a.ringPose.frames, moved: +a.ringPose.moved.toFixed(2), max: +a.ringPose.movedMax.toFixed(2) }, h: a && a.h, conf: a && a.conf, scale: g.cam && g.cam.scale, toast: document.getElementById('toast').textContent }; })())`));
  console.log('end:', JSON.stringify(end));
  if (SHOTS) await t.shot(`tools/shots/${tag}-end.png`);
}
