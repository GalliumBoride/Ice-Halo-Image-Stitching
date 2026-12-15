// 图片处理 (USM、B−R) 的浏览器测试: node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-proc.mjs
//   用三张示例照片放到真值, 太阳居中的鱼眼导出 2048 × 2048: 原样 / USM / USM + B−R (按天空) / USM + B−R (固定), 逐项检查;
//   再按 6144 导出 (3 × 3 块) 看块与块之间有没有接缝. 设置要记住, 项目文件里要有.
//   OUT=<文件夹>: 把四张导出图存成 PNG (和 HaloCam 的 Python 原版对账用, 见 README)
import fs from 'fs';
import path from 'path';
let bad = 0;
const ok = (name, cond, info = '') => { if (!cond) bad++; console.log(`${cond ? 'ok ' : 'BAD'} ${name}${info ? '  ' + info : ''}`); };
const TRUTH = [{ az: -31, el: 21.5, roll: 1.8 }, { az: 1.5, el: 24.5, roll: -1.2 }, { az: 33, el: 19.5, roll: 2.4 }];

export default async function (t) {
  await t.ev(`localStorage.clear(); localStorage.setItem('ice-halo-image-stitching.lang','en'); location.hash = '#fresh,notour'; location.reload(); 1`);
  await t.sleep(2000);
  await t.ev(`__stitch.addSamples(); 1`); await t.sleep(5000);
  for (let i = 0; i < 3; i++) { await t.ev(`Object.assign(__stitch.S.photos[${i}], ${JSON.stringify(TRUTH[i])}); __stitch.S.cur = ${i}; __stitch.place(); 1`); await t.sleep(300); }
  await t.ev(`__stitch.setMode('pano'); __stitch.preset('sun'); __stitch.S.exp.size = 2048; __stitch.refresh(); 1`); await t.sleep(600);
  // 页面里: 导出一张, 解码, 回传统计 (以及 PNG 的 base64, OUT 时用)
  const grab = async (proc, keep) => {
    await t.ev(`Object.assign(__stitch.S.proc, ${JSON.stringify(proc)}); __stitch.refresh(); window.__g = null; __stitch.doExport().then(() => { window.__g = 1; }); 1`);
    for (let i = 0; i < 120 && !(await t.ev(`!!window.__g`)); i++) await t.sleep(250);
    return JSON.parse(await t.ev(`(async () => {
      const E = __stitch.exported, bmp = await createImageBitmap(E.blob), W = bmp.width, H = bmp.height;
      const cv = new OffscreenCanvas(W, H), g = cv.getContext('2d'); g.drawImage(bmp, 0, 0);
      const d = g.getImageData(0, 0, W, H).data;
      let n = 0, grey = 0, sum = 0, hp = 0, white = 0; const vals = [];
      // 统计: 有照片的像素; 「是不是灰度」; 中位亮度; 细节 (和右边、下面一格之差的均方根); 纯白的比例; 块边上的跳变
      for (let y = 0; y < H - 1; y += 1) for (let x = 0; x < W - 1; x += 1) {
        const o = 4 * (y * W + x); if (d[o + 3] < 250 || d[o + 4 + 3] < 250 || d[o + 4 * W + 3] < 250) continue;
        n++; if (d[o] === d[o + 1] && d[o + 1] === d[o + 2]) grey++;
        const l = (d[o] + d[o + 1] + d[o + 2]) / 3; sum += l; if (l >= 254) white++;
        if ((x & 7) === 0 && (y & 7) === 0) vals.push(l);
        const dx = l - (d[o + 4] + d[o + 5] + d[o + 6]) / 3, dy = l - (d[o + 4 * W] + d[o + 4 * W + 1] + d[o + 4 * W + 2]) / 3; hp += dx * dx + dy * dy;
      }
      vals.sort((a, b) => a - b);
      // 块边: 2048 的整数倍处的列 / 行, 和相邻的列 / 行比
      const seam = (k, vert) => { let s = 0, s2 = 0, m = 0; const L = vert ? H : W;
        for (let i = 0; i < L; i++) { const at = (a) => { const o = 4 * (vert ? i * W + a : a * W + i); return d[o + 3] < 250 ? NaN : (d[o] + d[o + 1] + d[o + 2]) / 3; };
          const a = at(k - 2), b = at(k - 1), c = at(k), e = at(k + 1); if ([a, b, c, e].some(Number.isNaN)) continue;
          s += Math.abs(c - b); s2 += (Math.abs(b - a) + Math.abs(e - c)) / 2; m++; }
        return m ? { across: s / m, beside: s2 / m } : null; };
      const seams = []; for (let k = 2048; k < W; k += 2048) { seams.push(seam(k, true)); seams.push(seam(k, false)); }
      let b64 = null;
      if (${!!keep}) { const buf = new Uint8Array(await E.blob.arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 32768) s += String.fromCharCode.apply(null, buf.subarray(i, i + 32768)); b64 = btoa(s); }
      return JSON.stringify({ W, H, n, grey: grey / n, mean: sum / n, median: vals[vals.length >> 1], detail: Math.sqrt(hp / n), white: white / n, seams, text: E.text, b64,
        scr: (__stitch.R.lastScr || {}).x || null });
    })()`));
  };
  const OUT = process.env.OUT, keep = !!OUT;
  const save = (name, r) => { if (OUT && r.b64) { fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, name), Buffer.from(r.b64, 'base64')); } };
  const plain = await grab({ usm: false, br: false }, keep); save('plain.png', plain);
  const usm = await grab({ usm: true, amount: 500, radius: 2, br: false }, keep); save('usm.png', usm);
  const scr = await grab({ usm: true, br: true, brMode: 'scr' }, keep); save('usm_br_scr.png', scr);
  const fixed = await grab({ usm: true, br: true, brMode: 'fixed' }, keep); save('usm_br_fixed.png', fixed);
  const f = r => `mean ${r.mean.toFixed(1)}, median ${r.median.toFixed(0)}, detail ${r.detail.toFixed(2)}, grey ${(100 * r.grey).toFixed(1)} %, white ${(100 * r.white).toFixed(1)} %`;
  console.log(`plain:      ${f(plain)}\nUSM:        ${f(usm)}\nUSM+B−R sky:   ${f(scr)}  (regression on ${scr.scr && scr.scr.w}×${scr.scr && scr.scr.h} = 1/${scr.scr && scr.scr.f}, window ±${scr.scr && scr.scr.half} px, ${scr.scr && scr.scr.ppd.toFixed(3)} px/deg)\nUSM+B−R fixed: ${f(fixed)}`);
  ok('plain export is colour (not processed)', plain.grey < 0.5);
  ok('USM: more fine detail, same brightness', usm.detail > 1.5 * plain.detail && Math.abs(usm.mean - plain.mean) < 12, `${plain.detail.toFixed(2)} → ${usm.detail.toFixed(2)}`);
  ok('B−R from the sky: a grey picture, sky about mid-grey', scr.grey > 0.999 && scr.median > 100 && scr.median < 156 && scr.white < 0.02, `median ${scr.median.toFixed(0)}, white ${(100 * scr.white).toFixed(2)} %`);
  ok('B−R fixed: a grey picture', fixed.grey > 0.999);
  ok('the export description says what was done', /USM sharpening: amount 500 %/.test(scr.text) && /Sky-Color/.test(scr.text) && /IceHaloStacker's fixed/.test(fixed.text) && !/USM/.test(plain.text));
  // 分块: 6144 = 3 × 3 块 (每块 2048); 块边的跳变不应比旁边的大
  await t.ev(`__stitch.S.exp.size = 6144; 1`);
  const big = await grab({ usm: true, br: true, brMode: 'scr' }, false);
  const worst = big.seams.filter(Boolean).map(s => s.across / Math.max(0.3, s.beside));
  ok('tiled export (6144 = 3 × 3 tiles): no seams at the tile edges', big.W === 6144 && worst.length >= 2 && Math.max(...worst) < 1.6,
    big.seams.map(s => s ? `${s.across.toFixed(2)} vs ${s.beside.toFixed(2)}` : '—').join('; '));
  // 屏幕上的画面: 截图 (自己看), 不出错
  await t.ev(`document.querySelector('#dlgExport').hidden = true; Object.assign(__stitch.S.proc, { usm: true, br: true, brMode: 'scr' }); __stitch.S.exp.size = 4096; document.querySelector('#stepProc .step-head').click(); __stitch.refresh(); 1`); await t.sleep(800);
  if (fs.existsSync('tools/shots')) await t.shot('tools/shots/proc-pano.png');
  await t.ev(`__stitch.setMode('align'); __stitch.refresh(); 1`); await t.sleep(600);
  if (fs.existsSync('tools/shots')) await t.shot('tools/shots/proc-align.png');
  // 左栏: 开关和数值
  const ui = JSON.parse(await t.ev(`JSON.stringify({ usm: document.getElementById('swUsm').checked, br: document.getElementById('swBR').checked, amt: document.getElementById('usmAmtOut').textContent, rad: document.getElementById('usmRadOut').textContent, sum: document.getElementById('sumProc').textContent, rows: ['rowUsmAmt','rowUsmRad','rowBrMode'].map(id => document.getElementById(id).hidden), note: document.getElementById('procNote').textContent })`));
  ok('left panel shows the settings', ui.usm && ui.br && ui.amt === '500%' && ui.rad === '2.0°' && ui.sum === 'USM + B−R' && ui.rows.every(h => !h) && /Sky-Color/.test(ui.note), JSON.stringify(ui));
  // 记住: 刷新后还在
  await t.ev(`__stitch.S.proc.radius = 3.4; __stitch.S.proc.brMode = 'fixed'; document.getElementById('usmRad').dispatchEvent(new Event('input')); 1`);
  await t.ev(`{ const el = document.getElementById('usmRad'); el.value = '3.4'; el.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#brSeg [data-v=fixed]').click(); } 1`); await t.sleep(1500);
  await t.ev(`location.hash = '#notour'; location.reload(); 1`); await t.sleep(3000);
  const kept = JSON.parse(await t.ev(`JSON.stringify(__stitch.S.proc)`));
  ok('settings remembered after a reload', kept.usm && kept.br && kept.brMode === 'fixed' && Math.abs(kept.radius - 3.4) < 1e-9, JSON.stringify(kept));
  await t.ev(`localStorage.clear(); 1`);
  console.log(bad ? `\n${bad} FAILED` : '\nall processing checks passed');
}
