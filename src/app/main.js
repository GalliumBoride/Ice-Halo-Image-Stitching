// 冰晕图像拼接 — 主程序: 状态、读照片、对齐手势、放上天球、全景视图、遮罩、导出、项目保存.
// 思路: 每张照片都是一台相机 (镜头 + 视场 + 方位 / 仰角 / 旋转), 方位从太阳算起.
//   对齐时画面就是这张照片自己的相机 → 照片永远居中不动, 被拖动的是辅助线 (也就是在调这台相机).
//   全景视图是另一台可以随便摆的相机; 屏幕预览和导出走同一个着色器.

import {
  D2R, R2D, clamp, wrap180, dirAE, aeOf, dot, LENS, PHOTO_LENSES, VIEW_LENSES, photoK, makeMap, project, unproject,
  photoMap, aspectOf, viewMap, parhelionDaz, fovFrom35, f35FromFov, smallCircle, almucantar, meridian, aimAt, screenMove,
  photoScale, fovOfScale, scaleOfFov, scaleRange, f35OfScale, scaleOfF35,
} from './geom.js';
import { Renderer } from './gl.js';
import { ARC_PRESETS, canComplete, customSpecs } from '../presets.js';
import { parsePath } from '../paths.js';
import { bakedTable } from '../baked.js';
import { readExif, exifUtc, sunPosition } from './exif.js';
import { computeMatch, luminanceOf } from './gains.js';
import { describe } from './describe.js';
import { USM_DEFAULT } from './proc.js';
import { t, tMap, setLang, detectLang, applyI18n, LANGS, lang, has } from './i18n.js';
import { SAMPLES, SAMPLE_SUN, renderSample } from './samples.js';
import { createTour } from './tour.js';
import { createVideoTool } from './video.js';
import { createAuto } from './auto.js';
import { createScanFx } from './scanfx.js';
import { guideSnapshot, photoRecord, projectData, referencedVideos } from './project.js';

/* global WORKER_SRC, VID_WORKER_SRC, BAKED_INDEX, BAKED_B64 */
const STORE = 'ice-halo-image-stitching.v1', STORE_LANG = 'ice-halo-image-stitching.lang', STORE_TOUR = 'ice-halo-image-stitching.tour', STORE_FX = 'ice-halo-image-stitching.fx';
const $ = id => document.getElementById(id);

// ---------------------------------------------------------------- 触屏与手机
// 触屏设备: 主要的指点是手指 (或手机 / 平板的浏览器标识). 网址 #touch / #mouse 可以强制.
// 手势照样按每次触摸的 pointerType 处理, 这里只决定界面上的说法 (点 / 双指…) 和「辅助线 / 放大」开关.
const HASH = new Set(location.hash.slice(1).split(/[,&+]/).filter(Boolean));
const IS_TOUCH = HASH.has('touch') ? true : HASH.has('mouse') ? false
  : matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints > 0 && matchMedia('(hover: none)').matches) || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
document.documentElement.classList.toggle('touch', IS_TOUCH);
const phoneMQ = matchMedia('(max-width: 760px)');
const isPhone = () => phoneMQ.matches;
/** 触屏版的说法: 有「键名 + T」就用它 */
const tx = (key, vars) => (IS_TOUCH && has(key + 'T') ? t(key + 'T', vars) : t(key, vars));
/** 换语言后的整页文字; 触屏时把有触屏版的静态文字换掉 */
function applyTexts() {
  applyI18n();
  if (!IS_TOUCH) return;
  for (const el of document.querySelectorAll('[data-i18n]')) {
    const k = el.dataset.i18n;
    if (!has(k + 'T')) continue;
    const s = t(k + 'T');
    if (s.includes('<')) el.innerHTML = s; else el.textContent = s;
  }
}

// ---------------------------------------------------------------- 辅助线目录
const GUIDES = [   // [id, 颜色, 图例样式, 常用 (否则收在「更多」里)]
  ['parhelia', '#5eead4', 'dot', true], ['phc', '#67d4ff', 'line', true], ['horizon', '#b4e04a', 'line', true], ['sun', '#ffb020', 'dot', true],
  ['p120', '#99f6e4', 'dot'], ['anthelion', '#ddd6fe', 'dot'], ['subsun', '#fdba74', 'dot'], ['subparhelia', '#86efac', 'dot'],
  ['sub120', '#bef264', 'dot'], ['subphc', '#93c5fd', 'line'], ['alt', '#f3e3a0', 'line'], ['azl', '#cfd4db', 'line'],
];
const ARCS = [     // [id, 颜色, 常用]
  ['tangent', '#fde047', true], ['cza', '#c4b5fd', true], ['supralateral', '#4ade80', true], ['parry', '#ff7849', true],
  ['cha', '#f0abfc'], ['infralateral', '#22d3ee'], ['lowitz', '#e2e8f0'], ['wegener', '#fca5a5'],
  ['helic', '#fdba74'], ['subhelic', '#a5b4fc'], ['subanthelic', '#f9a8d4'], ['tricker', '#fcd34d'],
  ['greenler', '#6ee7b7'], ['trankle', '#fda4af'],
  ['tape14', '#5eead4'], ['tape15', '#67e8f9'], ['tape41', '#d9f99d'], ['tape51', '#fda4af'],
];
const HALO_COLORS = ['#ffa62b', '#f472b6', '#f5d0fe', '#fde68a', '#a5f3fc', '#fecaca', '#bbf7d0'];
const CUSTOM_COLORS = ['#e879f9', '#34d399', '#facc15', '#60a5fa', '#f87171', '#a3e635'];
const colorOf = id => (GUIDES.find(g => g[0] === id) || ARCS.find(a => a[0] === id) || [])[1];

// ---------------------------------------------------------------- 状态
const S = {
  sun: { alt: 20, locked: false, touched: false },
  guides: {
    show: true, on: { parhelia: true, phc: true, horizon: true, sun: true }, radii: [22, 46],
    altVals: [10, 20, 30, 45, 60], azVals: [-90, -45, 45, 90, 180], arcs: {}, custom: [], width: 1.6, opacity: 1,
  },
  photos: [], cur: -1, mode: 'align', lastLens: 'linear',
  view: { lens: 'equalarea', fov: 180, az: 0, el: 90, roll: 0 },
  zoom: 1, panX: 0, panY: 0,              // 对齐视图的放大 / 平移 (只是看, 不改相机)
  pz: { z: 1, x: 0, y: 0 },                // 全景视图的放大 / 平移 (只是看, 导出范围不变)
  aids: { opacity: 1, enhance: false, showPlaced: true, peek: false },
  tool: 'move', brush: 48, pickSun: false, space: false, moveMode: 'sky', touchTarget: 'guides', fovEdge: 'long',
  exp: { aspect: '1:1', size: 4096, blend: 'feather', feather: 0.3, exposure: true, wb: true, lines: false, fmt: 'png', quality: 95 },
  // 图片处理 (proc.js): 先 USM, 再 B−R; 只改画面和导出, 不改照片
  proc: { usm: false, amount: USM_DEFAULT.amount, radius: USM_DEFAULT.radius, br: false, brMode: 'scr' },
};
let remembered = {};                    // 照片标识 → 上次的相机 (自动保存 / 项目文件), 再次添加同一张照片时套用
const videos = new Map();               // 一次拆帧一条记录，只含可序列化的来源和诊断
let R = null;                           // GPU 渲染器
let SW = 800, SH = 600, DPR = 1;
let photoSeq = 0;
const arcData = {};                     // 辅助线 id → { sun, lines }
let exported = null;                    // 最近一次导出 { blob, name, text, txtName, url }

const cur = () => S.photos[S.cur] || null;
const placedList = () => S.photos.filter(p => p.placed);
const panoList = () => S.photos.filter(p => p.placed && p.visible);
const gainOf = p => (S.exp.exposure ? (p.autoGain || 1) : 1) * Math.pow(2, p.ev || 0);
const tintOf = p => (S.exp.wb && p.autoTint) || null;          // 白平衡 [红, 绿, 蓝]; null = 不改
const procOf = () => ({ usm: S.proc.usm ? { amount: S.proc.amount, radius: S.proc.radius } : null, br: S.proc.br ? S.proc.brMode : null });
const keyOf = (name, w, h) => `${name}|${w}x${h}`;
// 用户可能给不同视频设了相同的帧文件名前缀。用来源和取帧时刻区分，仍能读旧的按文件名存的项目。
function recordKey(name, w, h, frame) {
  const key = keyOf(name, w, h), v = videos.get(frame?.videoId);
  if (!v) return key;
  // 同名同一时刻在不同的选帧方案里可能对应不同的跟踪帧和锚点。
  const { fromSec, toSec, everySec, autoRequested, fixedFovDeg, denseTracking } = v.selection || {};
  const parts = [key, v.name, v.sizeBytes, frame.timeSec, fromSec, toSec, everySec, autoRequested];
  if (fixedFovDeg || denseTracking) parts.push(fixedFovDeg || null, !!denseTracking);
  return JSON.stringify(parts);
}

// ---------------------------------------------------------------- 小工具: 只在值变了时才写 DOM
const cache = new WeakMap();
function put(el, prop, v) {
  let c = cache.get(el);
  if (!c) cache.set(el, c = {});
  if (c[prop] === v) return false;
  c[prop] = v; return true;
}
const txt = (el, s) => { if (put(el, 'text', s)) el.textContent = s; };
const html = (el, s) => { if (put(el, 'html', s)) el.innerHTML = s; };
const hid = (el, on) => { if (put(el, 'hidden', !!on)) el.hidden = !!on; };
const dis = (el, on) => { if (put(el, 'disabled', !!on)) el.disabled = !!on; };
const cls = (el, name, on) => { if (put(el, 'c:' + name, !!on)) el.classList.toggle(name, !!on); };
const attr = (el, name, v) => { if (put(el, 'a:' + name, v)) el.setAttribute(name, v); };
const val = (el, v) => { if (document.activeElement !== el && put(el, 'value', String(v))) el.value = v; };
const chk = (el, on) => { if (el.checked !== !!on) el.checked = !!on; };
const numList = s => String(s).split(/[,，;\s]+/).map(Number).filter(v => Number.isFinite(v));
const fmtSigned = (v, n = 1) => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(n);

// ---------------------------------------------------------------- 画面映射
function alignMapFor(P, cam = P) {
  const m = isPhone() ? 10 : 34, fit = Math.min((SW - 2 * m) / P.w, (SH - 2 * m) / P.h), s = Math.max(1e-4, fit * S.zoom);
  const cx = SW / 2 + S.panX, cy = SH / 2 + S.panY;
  const M = makeMap(P.lens, cam, cx, cy, photoK(P) * s);
  M.rect = [cx - P.w * s / 2, cy - P.h * s / 2, P.w * s, P.h * s];
  return M;
}
function frameRect(W = SW, H = SH, margin = 26) {
  const [aw, ah] = aspectOf(S.exp.aspect), sc = Math.max(1e-3, Math.min((W - 2 * margin) / aw, (H - 2 * margin) / ah));
  return [(W - aw * sc) / 2, (H - ah * sc) / 2, aw * sc, ah * sc];
}
/** 全景视图里导出画幅在屏幕上的位置: 放大 / 平移只改这个, 不改全景相机 (导出范围不变) */
function panoFrame() {
  const [x, y, w, h] = frameRect(), cx = SW / 2, cy = SH / 2, z = S.pz.z;
  return [cx + (x - cx) * z + S.pz.x, cy + (y - cy) * z + S.pz.y, w * z, h * z];
}
const panoMap = () => viewMap(S.view, panoFrame());
const curMap = () => (S.mode === 'align' && cur() ? alignMapFor(cur()) : panoMap());

/** 开着的处理, 按做的先后: 'USM + B−R' / 'USM' / 'B−R' / '' */
const procWhat = () => [S.proc.usm ? 'USM' : '', S.proc.br ? 'B−R' : ''].filter(Boolean).join(' + ');
function exportDims() {
  const [aw, ah] = aspectOf(S.exp.aspect), long = S.exp.size;
  return aw >= ah ? [long, Math.round(long * ah / aw)] : [Math.round(long * aw / ah), long];
}

// ---------------------------------------------------------------- 辅助线几何
let guideCache = { key: '' };
function guideGeom() {
  const G = S.guides, h = S.sun.alt, key = JSON.stringify([h, G.on, G.radii, G.altVals, G.azVals]);
  if (guideCache.key === key) return guideCache;
  const lines = [], marks = [], Sd = dirAE(0, h);
  G.radii.forEach((r, i) => { if (r > 0 && r < 180) lines.push({ c: HALO_COLORS[i % HALO_COLORS.length], pts: smallCircle(Sd, r) }); });
  if (G.on.phc) lines.push({ c: colorOf('phc'), pts: almucantar(h), dash: [7, 5] });
  if (G.on.subphc) lines.push({ c: colorOf('subphc'), pts: almucantar(-h), dash: [7, 5] });
  if (G.on.horizon) lines.push({ c: colorOf('horizon'), pts: almucantar(0) });
  if (G.on.alt) for (const v of G.altVals) if (Math.abs(v) < 90) lines.push({ c: colorOf('alt'), pts: almucantar(v), dash: [2, 4] });
  if (G.on.azl) for (const v of G.azVals) lines.push({ c: colorOf('azl'), pts: meridian(v, 0, 90), dash: [2, 4] });
  if (G.on.parhelia) { const dp = parhelionDaz(h); if (dp != null) for (const s of [-1, 1]) marks.push({ c: colorOf('parhelia'), d: dirAE(s * dp, h), kind: 'ring' }); }
  if (G.on.p120) for (const s of [-1, 1]) marks.push({ c: colorOf('p120'), d: dirAE(s * 120, h), kind: 'ring' });
  if (G.on.anthelion) marks.push({ c: colorOf('anthelion'), d: dirAE(180, h), kind: 'ring' });
  if (G.on.subsun) marks.push({ c: colorOf('subsun'), d: dirAE(0, -h), kind: 'ring' });
  if (G.on.subparhelia) { const dp = parhelionDaz(h); if (dp != null) for (const s of [-1, 1]) marks.push({ c: colorOf('subparhelia'), d: dirAE(s * dp, -h), kind: 'ring' }); }
  if (G.on.sub120) for (const s of [-1, 1]) marks.push({ c: colorOf('sub120'), d: dirAE(s * 120, -h), kind: 'ring' });
  if (G.on.sun) marks.push({ c: colorOf('sun'), d: Sd, kind: 'sun' });
  guideCache = { key, lines, marks };
  return guideCache;
}
/**
 * 某条辅助线在当前太阳高度下的线 (还没算好 → null).
 * Worker 用引擎精确算好的优先; 二自由度的预设在那之前先用预烘焙表 (立即有; 0.1° 格点上就是引擎的结果, 两格之间插值).
 */
function arcLines(id) {
  const d = arcData[id];
  if (d && Math.abs(d.sun - S.sun.alt) < 0.005) return d.lines;
  return baked && baked.has(id) ? baked.lines(id, S.sun.alt) : null;
}
/** 太阳高度正好在烘焙表的格点上 (那里表就是引擎的结果, 不用再算) */
const onBakedGrid = h => Math.abs(h * 10 - Math.round(h * 10)) < 1e-6;
function arcLineSets() {
  const out = [];
  for (const [id, c] of ARCS) { const l = S.guides.arcs[id] && arcLines(id); if (l) out.push({ c, lines: l }); }
  S.guides.custom.forEach((cu, i) => { const l = cu.on !== false && arcLines(cu.id); if (l) out.push({ c: CUSTOM_COLORS[i % CUSTOM_COLORS.length], lines: l }); });
  return out;
}

function tracePolyline(g, pts, M, jump) {
  let prev = null;
  for (let i = 0; i < pts.length; i += 3) {
    const p = project([pts[i], pts[i + 1], pts[i + 2]], M);
    if (!p) { prev = null; continue; }
    if (prev && Math.abs(p[0] - prev[0]) + Math.abs(p[1] - prev[1]) < jump) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]);
    prev = p;
  }
}
/** 画辅助线. scale: 线宽和标记相对屏幕的倍数 (导出大图时 > 1) */
function drawGuides(g, M, W, H, scale) {
  const { lines, marks } = guideGeom(), arcs = arcLineSets(), jump = (W + H) * 0.3, lw = S.guides.width * scale;
  g.save();
  g.globalAlpha = S.guides.opacity;
  g.lineJoin = 'round'; g.lineCap = 'round';
  for (const pass of [0, 1]) {
    for (const L of lines) {
      g.beginPath(); tracePolyline(g, L.pts, M, jump);
      g.setLineDash(L.dash ? L.dash.map(v => v * scale) : []);
      g.strokeStyle = pass ? L.c : 'rgba(0,0,0,.45)'; g.lineWidth = pass ? lw : lw + 2 * scale; g.stroke();
    }
    g.setLineDash([]);
    for (const A of arcs) {
      g.beginPath();
      for (const l of A.lines) tracePolyline(g, l, M, jump);
      g.strokeStyle = pass ? A.c : 'rgba(0,0,0,.45)'; g.lineWidth = pass ? lw : lw + 2 * scale; g.stroke();
    }
  }
  for (const m of marks) {
    const p = project(m.d, M);
    if (!p) continue;
    if (m.kind === 'ring') {
      g.beginPath(); g.arc(p[0], p[1], 7 * scale, 0, 7);
      g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = lw + 2 * scale; g.stroke();
      g.strokeStyle = m.c; g.lineWidth = lw; g.stroke();
    } else {
      g.beginPath(); g.arc(p[0], p[1], 4.5 * scale, 0, 7); g.fillStyle = m.c; g.fill();
      g.beginPath();
      for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6, c = Math.cos(a), s = Math.sin(a); g.moveTo(p[0] + 7.5 * scale * c, p[1] + 7.5 * scale * s); g.lineTo(p[0] + 12 * scale * c, p[1] + 12 * scale * s); }
      g.strokeStyle = m.c; g.lineWidth = 1.5 * scale; g.stroke();
    }
  }
  g.restore();
}

/** 一张照片的边框在当前画面里的形状 (擦除时标出正在处理哪张) */
function tracePhotoOutline(g, P, M) {
  const pm = photoMap(P), pts = [];
  const edge = (x0, y0, x1, y1) => { for (let i = 0; i <= 48; i++) { const d = unproject(x0 + (x1 - x0) * i / 48, y0 + (y1 - y0) * i / 48, pm); if (d) pts.push(d[0], d[1], d[2]); } };
  edge(0, 0, P.w, 0); edge(P.w, 0, P.w, P.h); edge(P.w, P.h, 0, P.h); edge(0, P.h, 0, 0);
  g.beginPath(); tracePolyline(g, pts, M, (SW + SH) * 0.3);
}

// ---------------------------------------------------------------- 晕弧: 预烘焙表 + Worker
// 二自由度的预设 (切弧、Lowitz…) 用 tools/bake-arcs.mjs 事先以 Light-Point-Trace 的引擎每 0.1° 太阳高度算好, 内联在页面里 (base64),
// 之后任何太阳高度都是查表 (两帧之间插值), 不用等. 一自由度的预设 (几毫秒) 和自填的光路仍由 Worker 现算.
// 表坏了 / 格式不对时全部退回 Worker 现算.
let baked = null;
try {
  const raw = atob(BAKED_B64), bin = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bin[i] = raw.charCodeAt(i);
  baked = bakedTable(BAKED_INDEX, bin);
} catch (err) { console.warn('baked arcs unavailable, computing live', err); }
const POOL = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 2) - 1));
let pool = [], arcJob = 0, arcBusy = false, arcTimer = 0, refineTimer = 0, arcParts = {};
const workerURL = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }));
const costOf = sp => (!sp.live && (sp.mode === 'column' || sp.mode === 'lowitz') ? 100 : 1);
const SLOW = { subhelic: 3, tricker: 3 };   // 整块取向压成一条线的光路, 一维末端点那步最慢 (浏览器里 2–3 s): 先分、各占一个 Worker
function newWorker() {
  const w = new Worker(workerURL);
  w.busy = false;
  w.onmessage = e => {
    const m = e.data;
    if (m.job !== arcJob) return;
    if (m.done) { w.busy = false; arcBusy = pool.some(q => q.busy); refresh(); return; }
    const P = arcParts[m.id];
    if (!P || P.sun !== m.sun) return;
    P.got[m.part] = m.lines; P.ms = Math.max(P.ms, m.ms);
    if (++P.n === P.got.length) { arcData[m.id] = { sun: m.sun, lines: [].concat(...P.got), ms: P.ms }; delete arcParts[m.id]; refresh(); }
  };
  return w;
}
/** 太阳高度 / 勾选变了: 现算的 60 ms 后开始; 表里有的那些的精确重算等太阳停稳 450 ms 再开始 (拖动时不反复起停 Worker) */
function requestArcs() {
  clearTimeout(arcTimer); clearTimeout(refineTimer);
  arcTimer = setTimeout(() => dispatchArcs(false), 60);
  refineTimer = setTimeout(() => dispatchArcs(true), 450);
}
function dispatchArcs(refine) {
  {
    const sun = S.sun.alt, want = [];
    // 表里有的预设: 太阳高度不在 0.1° 格点上时, 后台再用引擎精确算一遍 (算好前先显示表里插值出来的线)
    for (const [id] of ARCS) {
      if (!S.guides.arcs[id] || (arcData[id] && arcData[id].sun === sun)) continue;
      if (baked && baked.has(id) && (onBakedGrid(sun) || !refine)) continue;
      want.push({ id, specs: ARC_PRESETS[id] });
    }
    for (const cu of S.guides.custom) if (cu.on !== false && !(arcData[cu.id] && arcData[cu.id].sun === sun))
      want.push({ id: cu.id, specs: customSpecs(cu) });
    if (!want.length) return;
    // 重的光路 (柱晶 / Lowitz, 二自由度) 一条一份; 一自由度的整条辅助线一份
    const items = [];
    arcParts = {};
    for (const { id, specs } of want) {
      const heavy = specs.some(sp => costOf(sp) > 1), groups = heavy ? specs.map(sp => [sp]) : [specs];
      arcParts[id] = { sun, n: 0, got: new Array(groups.length).fill(null), ms: 0 };
      groups.forEach((g, part) => items.push({ id, part, specs: g, cost: g.reduce((a, sp) => a + costOf(sp), 0) * (SLOW[id] || 1) }));
    }
    pool = pool.map(w => { if (w.busy) { w.terminate(); return newWorker(); } return w; });
    while (pool.length < Math.min(POOL, items.length)) pool.push(newWorker());
    // 贪心: 由重到轻, 每份给眼下最闲的那个
    const load = pool.map(() => 0), parts = pool.map(() => []);
    for (const it of items.sort((a, b) => b.cost - a.cost)) {
      let k = 0; for (let i = 1; i < pool.length; i++) if (load[i] < load[k]) k = i;
      load[k] += it.cost; parts[k].push({ id: it.id, part: it.part, specs: it.specs });
    }
    const job = ++arcJob;
    pool.forEach((w, k) => { if (parts[k].length) { w.busy = true; w.postMessage({ job, sun, n: 1.31, items: parts[k] }); } });
    arcBusy = true;
    refresh();
  }
}

// ---------------------------------------------------------------- 绘制
const plot = $('plot'), glCanvas = $('gl'), ovCanvas = $('ov'), octx = ovCanvas.getContext('2d');
let raf = 0, mouse = null;
function refresh() { if (!raf) raf = requestAnimationFrame(frame); }
function frame() {
  raf = 0;
  const r = plot.getBoundingClientRect();
  SW = Math.max(60, r.width); SH = Math.max(60, r.height); DPR = Math.min(window.devicePixelRatio || 1, 2);
  try {
    if (R && R.ok && !R.lost) for (const p of S.photos) if (p.maskDirty && p.mask) { p.maskTex = R.maskTexture(p.mask.canvas, p.maskTex); p.maskDirty = false; }
    draw();
  } catch (err) { console.error(err); }
  try { syncUI(); } catch (err) { console.error(err); }
}
function sceneNow() {
  const P = cur();
  if (S.mode === 'align' && P) {
    const layers = [];
    if (S.aids.showPlaced) for (const q of S.photos) if (q.placed && q.visible && q !== P) layers.push({ photo: q, gain: gainOf(q), tint: tintOf(q), alpha: 0.92 });
    layers.push({ photo: P, gain: gainOf(P), tint: P.placed ? tintOf(P) : null, alpha: S.aids.opacity, enh: S.aids.enhance ? 1 : 0 });
    return { map: alignMapFor(P), layers, blend: 'over', feather: 0.3, proc: procOf() };
  }
  const now = landing ? performance.now() : 0;
  return { map: panoMap(), layers: panoList().filter(q => !(landing && q.landAt > now)).map(q => ({ photo: q, gain: gainOf(q), tint: tintOf(q) })), blend: S.exp.blend, feather: S.exp.feather, proc: procOf() };
}
/**
 * 视频自动对齐完成: 刚放上的帧按拍摄先后依次出现 (一两秒), 每一帧出现时描一下边.
 * 只影响屏幕上的预览; 导出、曝光匹配照常用全部照片.
 */
let landing = null;
function land(list) {
  if (document.hidden || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
  const t0 = performance.now() + 250, dt = Math.min(70, 1500 / list.length);
  list.forEach((P, i) => { P.landAt = t0 + i * dt; });
  landing = { list, until: t0 + list.length * dt + 450 };
  refresh();
}
function draw() {
  const sc = sceneNow();
  if (R && R.ok && !R.lost) R.render(sc, SW, SH, DPR);
  const w = Math.round(SW * DPR), h = Math.round(SH * DPR);
  if (ovCanvas.width !== w || ovCanvas.height !== h) { ovCanvas.width = w; ovCanvas.height = h; }
  const g = octx;
  g.setTransform(DPR, 0, 0, DPR, 0, 0);
  g.clearRect(0, 0, SW, SH);
  const P = cur();
  if (!P) return;
  const M = sc.map, showG = S.guides.show && !S.aids.peek;
  if (S.mode === 'align') {
    g.strokeStyle = P.placed ? 'rgba(74,222,128,.85)' : 'rgba(255,255,255,.28)'; g.lineWidth = 1;
    g.strokeRect(M.rect[0] - 0.5, M.rect[1] - 0.5, M.rect[2] + 1, M.rect[3] + 1);
    if (showG) drawGuides(g, M, SW, SH, 1);
    if (S.pickSun && mouse) {
      g.strokeStyle = '#ffb020'; g.lineWidth = 1.5; g.beginPath();
      g.moveTo(mouse[0] - 16, mouse[1]); g.lineTo(mouse[0] - 4, mouse[1]); g.moveTo(mouse[0] + 4, mouse[1]); g.lineTo(mouse[0] + 16, mouse[1]);
      g.moveTo(mouse[0], mouse[1] - 16); g.lineTo(mouse[0], mouse[1] - 4); g.moveTo(mouse[0], mouse[1] + 4); g.lineTo(mouse[0], mouse[1] + 16); g.stroke();
    }
  } else {
    const [fx, fy, fw, fh] = panoFrame();
    g.fillStyle = 'rgba(9,11,15,.62)';
    g.fillRect(0, 0, SW, fy); g.fillRect(0, fy + fh, SW, SH - fy - fh); g.fillRect(0, fy, fx, fh); g.fillRect(fx + fw, fy, SW - fx - fw, fh);
    if (showG) drawGuides(g, M, SW, SH, 1);
    if (S.tool !== 'move' && P.placed) { tracePhotoOutline(g, P, M); g.strokeStyle = 'rgba(96,165,250,.95)'; g.lineWidth = 1.5; g.setLineDash([6, 4]); g.stroke(); g.setLineDash([]); }
    g.strokeStyle = 'rgba(255,255,255,.5)'; g.lineWidth = 1; g.setLineDash([5, 5]); g.strokeRect(fx + 0.5, fy + 0.5, fw - 1, fh - 1); g.setLineDash([]);
    if (S.tool !== 'move' && mouse) { g.beginPath(); g.arc(mouse[0], mouse[1], S.brush / 2, 0, 7); g.strokeStyle = S.tool === 'erase' ? '#f87171' : '#4ade80'; g.lineWidth = 1.5; g.stroke(); }
    if (landing) {
      const now = performance.now();
      for (const q of landing.list) { const age = now - q.landAt; if (age >= 0 && age < 420 && q.placed && q.visible) { tracePhotoOutline(g, q, M); g.strokeStyle = `rgba(103,215,232,${(0.9 * (1 - age / 420)).toFixed(3)})`; g.lineWidth = 1.25; g.stroke(); } }
      if (now < landing.until) refresh(); else { for (const q of landing.list) delete q.landAt; landing = null; }
    }
  }
}

// ---------------------------------------------------------------- 提示条 / 状态
let toastTimer = 0;
function toast(msg, ms = 4200) {
  const el = $('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}
let statusMsg = null;
function setStatus(msg) { statusMsg = msg; refresh(); }

// ---------------------------------------------------------------- 读照片
function exposureGains() {
  const list = panoList(), m = list.length > 1 ? computeMatch(list) : null;
  for (const p of S.photos) { p.autoGain = 1; p.autoTint = null; }
  if (m) list.forEach((p, i) => { p.autoGain = m.gains[i]; p.autoTint = m.tints[i]; });
}
let gainTimer = 0;
function scheduleGains() { clearTimeout(gainTimer); gainTimer = setTimeout(() => { exposureGains(); refresh(); }, 40); }

function makePhoto(name, source, ow, oh, ex, keep) {
  const w = source.width, h = source.height, aspect = Math.max(w, h) / Math.min(w, h);
  const tc = document.createElement('canvas'), ts = 240 / Math.max(w, h);
  tc.width = Math.max(1, Math.round(w * ts)); tc.height = Math.max(1, Math.round(h * ts));
  tc.getContext('2d').drawImage(source, 0, 0, tc.width, tc.height);
  const lc = document.createElement('canvas'), ls = 160 / Math.max(w, h);
  lc.width = Math.max(1, Math.round(w * ls)); lc.height = Math.max(1, Math.round(h * ls));
  const lg = lc.getContext('2d', { willReadFrequently: true });
  lg.drawImage(source, 0, 0, lc.width, lc.height);
  const P = {
    id: ++photoSeq, name, key: keyOf(name, ow, oh), w, h, ow, oh, tex: R.photoTexture(source), thumb: tc.toDataURL('image/jpeg', 0.82),
    lum: luminanceOf(lg.getImageData(0, 0, lc.width, lc.height)),
    lens: S.lastLens, scale: scaleOfFov(S.lastLens, 67), fovSrc: 'guess', f35: ex.f35 || null, az: 0, el: S.sun.alt, roll: 0,
    placed: false, visible: true, ev: 0, autoGain: 1, touched: false, mask: null, maskTex: null, masked: false, maskDirty: false, sunCalc: null,
    keep,                                         // 显卡上下文丢了以后重新上传纹理用: 原文件 (File / Blob) 或画布
  };
  withFov(P);
  const sib = S.photos.find(q => q.w === w && q.h === h && q.f35 === P.f35 && (q.placed || q.touched));
  if (sib) { P.lens = sib.lens; P.scale = sib.scale; P.fovSrc = sib.fovSrc === 'guess' ? 'set' : sib.fovSrc; }
  else if (ex.f35) { P.scale = clampScale(P.lens, scaleOfF35(ex.f35, w, h)); P.fovSrc = 'exif'; }   // 等效焦距对任何镜头公式都成立 (不只是线性)
  const ref = cur();
  if (ref) { P.az = ref.az; P.el = ref.el; P.roll = ref.roll; }
  const utc = exifUtc(ex);
  if (utc && ex.lat != null) { const sp = sunPosition(utc, ex.lat, ex.lon); P.sunCalc = { el: Math.round(sp.elevation * 100) / 100, utc }; }
  return P;
}

/**
 * 照片的 fov (长边视场) 由 scale 算出: 读 = 长边视场 (长边在像圈之外时 NaN), 写 = 按当前镜头换成 scale.
 * 尺度只由 scale 决定, 与照片的分辨率无关, 也不被长边视场的上限卡住.
 */
function withFov(P) {
  Object.defineProperty(P, 'fov', {
    enumerable: true, configurable: true,
    get() { return fovOfScale(this.lens, this.scale); },
    set(v) { if (Number.isFinite(v)) this.scale = clampScale(this.lens, scaleOfFov(this.lens, v)); },
  });
  return P;
}
function clampScale(lens, s) { const [a, b] = scaleRange(lens); return clamp(s, a, b); }
/** 照片某条边的视场 (度); 那条边在像圈之外 → NaN */
function edgeFov(P, edge) { return fovOfScale(P.lens, P.scale * (edge === 'short' ? Math.min(P.w, P.h) / Math.max(P.w, P.h) : 1)); }

async function decodeImage(file) {
  let bmp = await createImageBitmap(file);
  const ow = bmp.width, oh = bmp.height, cap = Math.min(R.maxTex, 4096);
  if (Math.max(ow, oh) > cap) {
    const s = cap / Math.max(ow, oh), b2 = await createImageBitmap(bmp, { resizeWidth: Math.round(ow * s), resizeHeight: Math.round(oh * s), resizeQuality: 'high' });
    bmp.close(); bmp = b2;
  }
  return { bmp, ow, oh };
}
async function loadFile(file) {
  const ex = readExif(await file.slice(0, 262144).arrayBuffer());
  const { bmp, ow, oh } = await decodeImage(file);
  const P = makePhoto(file.name, bmp, ow, oh, ex, file);
  bmp.close();
  return P;
}
/** 显卡上下文恢复以后: 重新上传全部照片和遮罩 */
async function reuploadAll() {
  for (const P of S.photos) {
    try {
      if (P.keep instanceof Blob) { const { bmp } = await decodeImage(P.keep); P.tex = R.photoTexture(bmp); bmp.close(); }
      else if (P.keep) P.tex = R.photoTexture(P.keep);
      P.maskTex = null; if (P.mask) P.maskDirty = true;
    } catch (e) { console.error(e); }
  }
  setStatus(null); refresh();
}

/** 套用记住的相机 (自动保存或项目文件). 返回是否直接放回了天球 */
function applySaved(P) {
  const key = keyOf(P.name, P.ow, P.oh);
  let sv = remembered[P.key] || remembered[key];
  if (!sv && !P.frame) {
    // 另存成照片再添加时，只有来源唯一才恢复视频信息。
    const matches = Object.values(remembered).filter(r => r?.frame && keyOf(r.name, r.width, r.height) === key);
    if (matches.length === 1) sv = matches[0];
  }
  if (!sv) return false;
  if (sv.frame && videos.has(sv.frame.videoId)) {
    if (!P.frame) {
      P.frame = { ...sv.frame };
      P.key = recordKey(P.name, P.ow, P.oh, P.frame);
    } else {
      const v = videos.get(P.frame.videoId), old = videos.get(sv.frame.videoId);
      P.frame.component = sv.frame.component; P.frame.autoComponent = sv.frame.autoComponent;
      v.registration = old.registration; v.automatic = old.automatic; v.reanalysis = old.reanalysis;
    }
  }
  P.observation = typeof sv.observation === 'string' ? sv.observation.slice(0, 500) : undefined;
  P.autoPose = sv.autoPose && ['az', 'el', 'roll'].every(k => Number.isFinite(sv.autoPose[k])) ? sv.autoPose : undefined;
  if (LENS[sv.lens] && sv.lens !== 'equirect') P.lens = sv.lens;
  if (Number.isFinite(sv.scale) && sv.scale > 0) P.scale = clampScale(P.lens, sv.scale); else if (Number.isFinite(sv.fov)) P.fov = sv.fov;
  for (const k of ['az', 'el', 'roll', 'ev']) if (Number.isFinite(sv[k])) P[k] = sv[k];
  P.fovSrc = 'set'; P.touched = true; P.visible = sv.visible !== false;
  if (sv.mask) {
    const im = new Image();
    im.onload = () => { ensureMask(P); P.mask.ctx.drawImage(im, 0, 0, P.mask.canvas.width, P.mask.canvas.height); P.masked = true; P.maskDirty = true; refresh(); };
    im.src = sv.mask;
  }
  if (!sv.placed || !Number.isFinite(sv.sunAlt)) return false;
  if (!S.sun.locked && !placedList().length) { S.sun.alt = sv.sunAlt; S.sun.locked = true; guideCache.key = ''; requestArcs(); }
  if (Math.abs(S.sun.alt - sv.sunAlt) > 0.051) return false;
  P.placed = true;
  P.placement = ['manual', 'anchor', 'auto', 'propagated'].includes(sv.placement?.method) ? sv.placement : { method: 'restored' };
  return true;
}

const batches = new WeakMap();
function afterAdd(newOnes) {
  if (!newOnes.length) return;
  const batch = {};
  for (const p of newOnes) if (!p.frame) batches.set(p, batch);
  let restored = 0;
  for (const P of newOnes) { if (applySaved(P)) restored++; S.photos.push(P); }
  // 太阳高度: 第一张带时间和 GPS 的照片可以直接算出来
  const withSun = newOnes.find(p => p.sunCalc);
  let autoMsg = '';
  if (withSun && !S.sun.locked && !S.sun.touched && !placedList().length) {
    S.sun.alt = clamp(withSun.sunCalc.el, -10, 90); S.sun.touched = true;
    for (const p of S.photos) if (!p.touched && !p.placed) p.el = S.sun.alt;
    autoMsg = ' ' + t('s2.auto', { el: S.sun.alt.toFixed(1) });
    requestArcs();
  }
  // 正在对齐的那张不换; 否则跳到第一张还没放上的
  const firstTodo = S.photos.findIndex(p => !p.placed);
  if (S.cur < 0 || (S.mode === 'align' && cur().placed)) { S.cur = firstTodo >= 0 ? firstTodo : 0; S.zoom = 1; S.panX = S.panY = 0; }
  if (restored) { scheduleGains(); if (!S.photos.some(p => !p.placed)) setMode('pano'); }
  toast((restored ? t('toast.restored', { n: restored }) : t('toast.added', { n: newOnes.length })) + autoMsg);
  save(); refresh();
}

async function addFiles(fileList, frames) {
  if (!R || !R.ok) { toast(t('toast.noGL'), 9000); return []; }
  const files = [...fileList].filter(f => f.type.startsWith('image/') || /\.(jpe?g|png|webp|avif|bmp|gif)$/i.test(f.name));
  const out = [];
  let i = 0;
  for (const f of files) {
    setStatus(t('status.loading', { i: ++i, n: files.length }));
    try {
      const p = await loadFile(f);
      if (frames) {
        p.frame = frames[i - 1];
        p.key = recordKey(p.name, p.ow, p.oh, p.frame);
      }
      out.push(p);
    } catch (e) { toast(t('toast.failed', { name: f.name })); }
  }
  setStatus(null);
  afterAdd(out);
  return out;
}

// 关掉自动对齐、只取一帧、或从存档恢复时也要保留来源。按拆帧序号关联，解码失败不影响后续帧。
async function addVideoFrames(files, video, frames, grp) {
  videos.set(video.id, video);
  const photos = await addFiles(files, frames);
  if (!photos.length) { videos.delete(video.id); return; }
  const restored = photos.every(p => p.placed);
  if (restored) video.state = 'restored';
  if (video.selection.fixedFovDeg) for (const p of photos) if (!p.touched) {
    p.lens = 'linear'; p.scale = scaleOfFov(p.lens, video.selection.fixedFovDeg); p.fovSrc = 'set';
  }
  if (!grp || photos.length < 2 || !auto) return;
  const g = auto.addGroup({ ...grp, video, photos, ks: photos.map(p => p.frame.trackingIndex) });
  if (restored) { refresh(); return; }
  const first = S.photos.indexOf(photos.find(p => !p.placed));
  if (S.mode === 'align' && first >= 0) { S.cur = first; S.zoom = 1; S.panX = S.panY = 0; }
  // 整组都来自保存过的解时，保留用户留下的待对齐帧。下次放置锚帧才重新配准。
  if (video.registration && photos.every(p => p.touched)) { video.state = 'restored'; refresh(); return; }
  if (!video.selection.autoRequested) { refresh(); return; }
  // 全自动: 不用先对一帧. 帧太少 (起不来) 才退回「对好一帧, 其余跟上」
  if (auto.start(g)) { if (!(fx && fx.on)) toast(t('auto.startFull', { n: photos.length }), 9000); }      // 开着「分析过程」时画面上自己会说在做什么
  else toast(tx('auto.hint', { n: photos.length - 1 }), 12000);
  refresh();
}

async function addSamples() {
  if (!R || !R.ok) { toast(t('toast.noGL'), 9000); return; }
  const out = [];
  let i = 0;
  for (const sp of SAMPLES) {
    setStatus(t('status.loading', { i: ++i, n: SAMPLES.length }));
    await new Promise(r => setTimeout(r, 20));
    const cv = renderSample(sp);
    const P = makePhoto(sp.name, cv, cv.width, cv.height, { f35: sp.f35 }, cv);
    P.sample = true;
    out.push(P);
  }
  setStatus(null);
  if (!S.sun.locked && !placedList().length) { S.sun.alt = SAMPLE_SUN; S.sun.touched = true; for (const p of out) p.el = SAMPLE_SUN; requestArcs(); }
  afterAdd(out);
  toast(t('toast.samples'), 6000);
}

// ---------------------------------------------------------------- 流程
function selectPhoto(i) {
  if (i < 0 || i >= S.photos.length) return;
  S.cur = i; S.pickSun = false;
  if (S.mode === 'align') { S.zoom = 1; S.panX = S.panY = 0; }
  if (S.mode === 'pano' && !S.photos[i].placed) { setMode('align'); return; }
  refresh();
}
function go(step) { if (S.photos.length) selectPhoto((S.cur + step + S.photos.length) % S.photos.length); }

function place() {
  const P = cur();
  if (!P || P.placed || S.mode !== 'align') return;
  if (auto.busy(P)) { toast(t('auto.busy')); return; }
  P.placed = true; P.touched = true; S.pickSun = false;
  P.placement = { method: P.vg ? 'anchor' : 'manual', sunAlt: S.sun.alt, guides: currentGuides() };
  let msg = t('toast.placed');
  if (!S.sun.locked) { S.sun.locked = true; msg += ' ' + t('toast.sunLocked'); setOpen('step2', false); }
  // 视频里的帧: 这一帧当锚点, 同组其余的帧自动对齐 (提示和切到全景都由 auto 管)
  if (P.vg && auto.onPlaced(P)) { scheduleGains(); save(); refresh(); return; }
  // 同一台相机、同样焦距的其它照片: 用这张校准过的视场
  for (const q of S.photos) if (q !== P && !q.placed && !q.touched && q.vg === P.vg && q.w === P.w && q.h === P.h && q.f35 === P.f35) { q.lens = P.lens; q.scale = P.scale; if (q.fovSrc === 'guess') q.fovSrc = 'set'; }
  const n = S.photos.length, order = S.photos.map((_, i) => (S.cur + 1 + i) % n), next = order.find(i => !S.photos[i].placed);
  scheduleGains();
  if (next !== undefined) {
    const N = S.photos[next];
    if (!N.touched) { N.az = P.az; N.el = P.el; N.roll = P.roll; }
    S.cur = next; S.zoom = 1; S.panX = S.panY = 0;
    toast(msg + ' ' + t('toast.next'));
  } else {
    setMode('pano');
    toast(msg + ' ' + t('toast.allDone'), 6000);
  }
  save(); refresh();
}
function unplace() {
  const P = cur();
  if (!P || !P.placed) return;
  if (auto.busy(P)) { toast(t('auto.busy')); return; }
  P.placed = false; P.placement = null; auto.onUnplaced(P);
  if (S.mode !== 'align') { const i = S.cur; setMode('align'); S.cur = i; S.zoom = 1; S.panX = S.panY = 0; }
  scheduleGains();
  toast(t('toast.canAdjust'));
  save(); refresh();
}
function removePhoto() {
  const P = cur();
  if (!P) return;
  if (auto.busy(P)) { toast(t('auto.busy')); return; }
  R.deleteTexture(P.tex); R.deleteTexture(P.maskTex);
  S.photos.splice(S.cur, 1);
  auto.prune();
  S.cur = Math.min(S.cur, S.photos.length - 1);
  if (!placedList().length && S.mode === 'pano') setMode('align');
  if (!S.photos.length) { S.sun.locked = false; }
  scheduleGains(); save(); refresh();
}
function setMode(m) {
  if (m === 'pano' && !placedList().length) { toast(t('toast.needPlaced')); return; }
  if (m === 'align' && !S.photos.length) m = 'align';
  S.mode = m; S.pickSun = false; S.tool = 'move';
  if (m === 'pano' && cur() && !cur().placed) S.cur = S.photos.findIndex(p => p.placed);
  const open = m === 'align' ? ['step1', 'step2', 'step3'] : ['step4', 'step5'];
  for (const id of ['step1', 'step2', 'step3', 'step4', 'step5']) setOpen(id, open.includes(id));
  refresh();
}
function setOpen(id, on) {
  const el = $(id);
  el.classList.toggle('open', on);
  el.querySelector('.step-head').setAttribute('aria-expanded', on);
}
function preset(k) {
  const V = S.view, h = S.sun.alt;
  if (k === 'zenith') { Object.assign(V, { lens: 'equalarea', fov: 180, az: 0, el: 90, roll: 0 }); S.exp.aspect = '1:1'; }
  if (k === 'sun') { Object.assign(V, { lens: 'equalarea', fov: 150, az: 0, el: h, roll: 0 }); S.exp.aspect = '1:1'; }
  if (k === 'wide') { Object.assign(V, { lens: 'stereo', fov: 150, az: 0, el: h, roll: 0 }); S.exp.aspect = '3:2'; }
  if (k === 'equi') { Object.assign(V, { lens: 'equirect', fov: 360, az: 0, el: 0, roll: 0 }); S.exp.aspect = '2:1'; }
  save(); refresh();
}
function setSun(v, fromUser = true) {   // 拖动中连续调用: requestArcs / save 都有防抖
  if (S.sun.locked || !Number.isFinite(v)) return;
  const old = S.sun.alt;
  S.sun.alt = clamp(Math.round(v * 100) / 100, -10, 90);
  if (fromUser) S.sun.touched = true;
  // 还没动过的照片跟着太阳走, 保持「太阳标记在画面中心」
  for (const p of S.photos) if (!p.touched && !p.placed && Math.abs(p.el - old) < 1e-6 && Math.abs(p.az) < 1e-6) p.el = S.sun.alt;
  requestArcs(); save(); refresh();
}

// ---------------------------------------------------------------- 遮罩 (擦除 / 恢复)
function ensureMask(P) {
  if (P.mask) return;
  const s = Math.min(1, 1280 / Math.max(P.w, P.h)), c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(P.w * s)); c.height = Math.max(1, Math.round(P.h * s));
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  P.mask = { canvas: c, ctx: g, s };
}
function stamp(P, p) {
  const M = panoMap(), d = unproject(p[0], p[1], M), d2 = unproject(p[0] + S.brush / 2, p[1], M) || unproject(p[0] - S.brush / 2, p[1], M);
  if (!d || !d2) return;
  const pm = photoMap(P), a = project(d, pm), b = project(d2, pm);
  if (!a || !b) return;
  const k = P.mask.s, r = Math.max(1.5, Math.hypot(b[0] - a[0], b[1] - a[1]) * k), x = a[0] * k, y = a[1] * k, c = P.mask.canvas;
  if (x < -r || y < -r || x > c.width + r || y > c.height + r) return;
  const g = P.mask.ctx, col = S.tool === 'erase' ? '0,0,0' : '255,255,255', grad = g.createRadialGradient(x, y, r * 0.55, x, y, r);
  grad.addColorStop(0, `rgba(${col},1)`); grad.addColorStop(1, `rgba(${col},0)`);
  g.fillStyle = grad; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
  P.maskDirty = true; if (S.tool === 'erase') P.masked = true;
}
function paint(from, to) {
  const P = cur();
  if (!P || !P.placed) { toast(t('toast.pickPhoto')); return; }
  ensureMask(P);
  const dist = Math.hypot(to[0] - from[0], to[1] - from[1]), n = Math.max(1, Math.ceil(dist / Math.max(2, S.brush / 6)));
  for (let i = 1; i <= n; i++) stamp(P, [from[0] + (to[0] - from[0]) * i / n, from[1] + (to[1] - from[1]) * i / n]);
}
/**
 * 视频里固定不动的台标 / 字幕条: 从这张照片里擦掉. skip = 配准小图上的掩膜 (1 = 台标), g = { w, h, fw, fh }:
 * 小图是整帧等比缩到 fw × fh 后居中裁出的 w × h. 边缘由缩放时的平滑自然过渡.
 */
function eraseFixed(P, skip, g) {
  ensureMask(P);
  const c = document.createElement('canvas'); c.width = g.w; c.height = g.h;
  const cg = c.getContext('2d'), im = cg.createImageData(g.w, g.h);
  for (let i = 0; i < skip.length; i++) if (skip[i]) im.data[4 * i + 3] = 255;       // 黑色, 不透明
  cg.putImageData(im, 0, 0);
  const M = P.mask.canvas, sx = M.width / g.fw, sy = M.height / g.fh;
  P.mask.ctx.imageSmoothingEnabled = true;
  P.mask.ctx.drawImage(c, (g.fw - g.w) / 2 * sx, (g.fh - g.h) / 2 * sy, g.w * sx, g.h * sy);
  P.masked = true; P.maskDirty = true;
}
function clearMask() {
  const P = cur();
  if (!P || !P.mask) return;
  R.deleteTexture(P.maskTex);
  P.mask = null; P.maskTex = null; P.masked = false; P.maskDirty = false;
  save(); refresh();
}

// ---------------------------------------------------------------- 指针与键盘
// 对齐时 (照片不动, 动的是辅助线):
//   左键拖  太阳高度没锁: 左右 = 移动, 上下 = 太阳高度;  锁定以后: 移动
//   左右键一起拖 = 移动;  右键拖 = 绕画面中心转;  左键按住 + 滚轮 = 快速改视场;  Shift + 滚轮 = 细调视场;  滚轮 = 放大
//   移动有两种: 天球 (只改方位和仰角, 地平线不歪) / 屏幕 (绕画面自己的轴转, 抓住的点始终跟着鼠标)
// 全景时: 左键 / 左右键拖 = 移动视角, 右键拖 = 转, 滚轮 = 视场
let drag = null;
const pointers = new Map();
let pinch = null, heldButtons = 0;
const camNow = () => (S.mode === 'align' ? cur() : S.view);
const mapForCam = cam => (S.mode === 'align' ? alignMapFor(cur(), cam) : viewMap({ ...S.view, ...cam }, panoFrame()));
function localXY(e) { const r = plot.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
function touchCam(cam) { if (S.mode === 'align') { cam.touched = true; if (cam.fovSrc === 'guess') cam.fovSrc = 'set'; } }
function fovLimit(cam) { return LENS[cam.lens].fovMax; }
function scaleFov(cam, factor) {
  if (cam === S.view) cam.fov = clamp(cam.fov * factor, 5, fovLimit(cam));
  else cam.scale = clampScale(cam.lens, cam.scale * factor);     // 照片: 天空相对照片整体缩放
}
/** 放大 / 缩小 (以屏幕上的点 p 为不动点). 对齐视图: 0.3–32 倍; 全景视图: 1–64 倍 (1 = 导出画幅正好放得下) */
function zoomAt(p, factor) {
  const pano = S.mode !== 'align', z0 = pano ? S.pz.z : S.zoom, z1 = clamp(z0 * factor, pano ? 1 : 0.3, pano ? 64 : 32), cx = SW / 2, cy = SH / 2;
  const px = pano ? S.pz.x : S.panX, py = pano ? S.pz.y : S.panY;
  const qx = (p[0] - cx - px) / z0, qy = (p[1] - cy - py) / z0, nx = p[0] - cx - qx * z1, ny = p[1] - cy - qy * z1;
  if (pano) S.pz = { z: z1, x: z1 === 1 ? 0 : nx, y: z1 === 1 ? 0 : ny };
  else { S.zoom = z1; S.panX = nx; S.panY = ny; }
}
function panBy(dx, dy) { if (S.mode === 'align') { S.panX += dx; S.panY += dy; } else if (S.pz.z > 1) { S.pz.x += dx; S.pz.y += dy; } }
function resetZoom() { if (S.mode === 'align') { S.zoom = 1; S.panX = S.panY = 0; } else S.pz = { z: 1, x: 0, y: 0 }; }
const zoomOf = () => (S.mode === 'align' ? S.zoom : S.pz.z);
const isZoomed = () => (S.mode === 'align' ? S.zoom !== 1 || !!S.panX || !!S.panY : S.pz.z !== 1 || !!S.pz.x || !!S.pz.y);
/** 这张照片已经放上天球: 不让改, 并让「重新调整」按钮闪一下 */
function editable() {
  const P = cur();
  if (S.mode === 'align' && auto.busy(P)) { toast(t('auto.busy')); return false; }
  if (S.mode === 'align' && P && P.placed) {
    const a = $('actions');
    a.classList.remove('nudge'); void a.offsetWidth; a.classList.add('nudge');
    return false;
  }
  return true;
}
/** 画面上 a 处的天空挪到 b 处 (按当前的移动方式) */
function moveBy(cam, a, b) {
  const M = mapForCam(cam);
  if (S.moveMode === 'screen') screenMove(cam, a, b, M, mapForCam);
  else { const d = unproject(a[0], a[1], M); if (d) aimAt(cam, d, b[0], b[1], mapForCam); }
}
/** 太阳高度还没锁时的左键: 左右照常移动, 上下改太阳高度 (辅助线整体跟着太阳上下走, 地平线不动) */
function moveSunBy(cam, a, b) {
  const M = mapForCam(cam);
  if (S.moveMode === 'screen') screenMove(cam, a, [b[0], a[1]], M, mapForCam);
  else {
    const d0 = unproject(a[0], a[1], M), d1 = unproject(b[0], a[1], M);
    if (d0 && d1) cam.az = wrap180(cam.az + wrap180(aeOf(d0)[0] - aeOf(d1)[0]));
  }
  const degPerPx = R2D / M.K;                                     // 画面中心处每像素多少度 (各镜头 g'(0) = 1)
  if (b[1] !== a[1]) setSun(S.sun.alt - (b[1] - a[1]) * degPerPx, true, false);
}
function rollBy(cam, a, b, M) {
  if (cam.lens === 'equirect' || Math.hypot(a[0] - M.cx, a[1] - M.cy) < 14 || Math.hypot(b[0] - M.cx, b[1] - M.cy) < 14) return;
  cam.roll = wrap180(cam.roll + wrap180((Math.atan2(b[1] - M.cy, b[0] - M.cx) - Math.atan2(a[1] - M.cy, a[0] - M.cx)) * R2D));
}
/** 当前按着的键 → 要做的事 */
function actionOf(buttons, e) {
  if (e.pointerType === 'touch' && S.touchTarget === 'view') return buttons ? 'pan' : null;
  if (S.mode === 'align') {
    if ((buttons & 4) || ((buttons & 1) && S.space)) return 'pan';
    if ((buttons & 3) === 3) return 'move';
    if (buttons & 2) return 'roll';
    if (buttons & 1) return e.shiftKey ? 'roll' : (S.sun.locked ? 'move' : 'moveSun');
    return null;
  }
  if ((buttons & 4) || ((buttons & 1) && S.space)) return 'pan';
  if ((buttons & 3) === 3) return 'move';
  if (buttons & 2) return 'roll';
  if (buttons & 1) return S.tool !== 'move' ? 'paint' : e.shiftKey ? 'roll' : 'move';
  return null;
}

glCanvas.addEventListener('contextmenu', e => e.preventDefault());
glCanvas.addEventListener('pointerdown', e => {
  const P = cur();
  if (!P) return;
  const p = localXY(e);
  glCanvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, p);
  heldButtons = e.buttons || (e.pointerType === 'touch' ? 1 : 0);
  if (pointers.size >= 2) {                          // 第二根手指: 进入双指手势
    pinch = pinchOf(); drag = null; return;
  }
  if (S.mode === 'align' && S.pickSun && e.button === 0) {
    if (editable()) { aimAt(P, dirAE(0, S.sun.alt), p[0], p[1], cam => alignMapFor(P, cam)); touchCam(P); toast(tx('toast.sunPicked'), 6000); save(); }
    S.pickSun = false; refresh(); return;
  }
  const act = actionOf(heldButtons, e);
  if (act && act !== 'pan' && act !== 'paint' && S.mode === 'align' && !editable()) { drag = { last: p, blocked: true }; return; }
  if (act === 'paint') paint(p, p);
  drag = { last: p };
  refresh();
});
glCanvas.addEventListener('pointermove', e => {
  const p = localXY(e);
  if (e.pointerType !== 'touch') mouse = p;
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);
  if (pinch && pointers.size >= 2) { twoFinger(pinchOf()); return; }
  if (e.pointerType !== 'touch') heldButtons = e.buttons;     // 鼠标按下第二个键不会再来 pointerdown, 只看 buttons
  if (!drag) { readout(p); if (S.pickSun || (S.mode === 'pano' && S.tool !== 'move')) refresh(); return; }
  const act = actionOf(heldButtons || (e.pointerType === 'touch' ? 1 : 0), e), cam = camNow(), a = drag.last;
  if (!act) { drag = null; save(); refresh(); return; }
  if (drag.quiet) { drag.last = p; return; }
  if (act !== 'pan' && act !== 'paint' && S.mode === 'align' && cur().placed) {
    if (!drag.blocked) { editable(); drag.blocked = true; }
  } else if (act === 'move') { moveBy(cam, a, p); touchCam(cam); }
  else if (act === 'moveSun') { moveSunBy(cam, a, p); touchCam(cam); }
  else if (act === 'roll') { rollBy(cam, a, p, curMap()); touchCam(cam); }
  else if (act === 'pan') panBy(p[0] - a[0], p[1] - a[1]);
  else if (act === 'paint') paint(a, p);
  drag.last = p;
  readout(p); refresh();
});
function endPointer(e) {
  pointers.delete(e.pointerId);
  if (pinch && pointers.size < 2) {                  // 双指松开一根: 剩下那根不再算单指拖动, 直到也松开
    pinch = null; save();
    if (pointers.size === 1) { drag = { last: [...pointers.values()][0], blocked: true, quiet: true }; return; }
  }
  heldButtons = e.pointerType === 'touch' ? (pointers.size ? 1 : 0) : (e.buttons || 0);
  if (drag && !heldButtons) { drag = null; save(); requestArcs(); refresh(); }
}
/** 前两根手指: 中点、距离、角度 */
function pinchOf() {
  const [a, b] = [...pointers.values()];
  return { mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], d: Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1])), ang: Math.atan2(b[1] - a[1], b[0] - a[0]) };
}
/** 双指: 对齐 (辅助线) 与全景 = 中点移动 + 捏合改视场 + 扭转旋转; 对齐 (放大) = 捏合放大 + 中点平移 */
function twoFinger(g) {
  const p = pinch, cam = camNow(), k = g.d / p.d, dAng = wrap180((g.ang - p.ang) * R2D);
  if (S.touchTarget === 'view') {
    zoomAt(p.mid, k); panBy(g.mid[0] - p.mid[0], g.mid[1] - p.mid[1]);
  } else if (S.mode === 'align' && cur().placed) {
    if (!p.blocked) editable();
    g.blocked = true;
  } else {
    moveBy(cam, p.mid, g.mid);
    scaleFov(cam, 1 / k);
    if (cam.lens !== 'equirect') cam.roll = wrap180(cam.roll + dAng);
    touchCam(cam);
  }
  pinch = g; refresh();
}
glCanvas.addEventListener('pointerup', endPointer);
glCanvas.addEventListener('pointercancel', endPointer);
glCanvas.addEventListener('pointerleave', () => { mouse = null; txt($('readout'), ''); refresh(); });
glCanvas.addEventListener('wheel', e => {
  e.preventDefault();
  const P = cur();
  if (!P) return;
  const p = localXY(e), dy = (e.deltaMode === 1 ? 32 : 1) * (e.deltaY || e.deltaX), left = !!((e.buttons | heldButtons) & 1);
  if (S.mode === 'align') {
    if (left || e.shiftKey) {                                  // 左键按住 + 滚轮: 快速; Shift + 滚轮: 细调
      if (!editable()) return;
      scaleFov(P, Math.exp(dy * (left ? 0.0004 : 0.00005))); touchCam(P); save();
    } else zoomAt(p, Math.exp(-dy * 0.0016));
  } else if (left || e.shiftKey) { scaleFov(S.view, Math.exp(dy * (left ? 0.0009 : 0.00015))); save(); }
  else zoomAt(p, Math.exp(-dy * 0.0016));
  readout(p); refresh();
}, { passive: false });

function readout(p) {
  const el = $('readout');
  if (!cur() || !p) { txt(el, ''); return; }
  const d = unproject(p[0], p[1], curMap());
  if (!d) { txt(el, ''); return; }
  const [a, e] = aeOf(d), sd = Math.acos(clamp(dot(d, dirAE(0, S.sun.alt)), -1, 1)) * R2D;
  html(el, `${t('read.el')} <b>${e.toFixed(2)}°</b>   ${t('read.az')} <b>${fmtSigned(a, 2)}°</b>\n${t('read.sun')} <b>${sd.toFixed(2)}°</b>`);
}

document.addEventListener('keydown', e => {
  const tgt = e.target;
  if (tgt.closest && tgt.closest('input, select, textarea, [contenteditable]')) return;
  if (e.key === 'Escape') { S.pickSun = false; closeDialogs(); refresh(); return; }
  if ([...document.querySelectorAll('.modal')].some(m => !m.hidden)) return;
  // 焦点在按钮上时, 回车 / 空格是「按这个按钮」, 不能再当快捷键 (否则一次回车放上两张)
  if ((e.key === 'Enter' || e.key === ' ') && tgt.closest && tgt.closest('button, a, summary, [role="button"]')) return;
  if (e.key === ' ') { S.space = true; e.preventDefault(); return; }
  if (e.key === 'q' || e.key === 'Q') { if (!S.aids.peek) { S.aids.peek = true; refresh(); } return; }
  const cam = camNow();
  if (!cur() || !cam || e.ctrlKey || e.metaKey || e.altKey) return;
  const st = (S.mode === 'align' ? 0.05 : 0.5) * (e.shiftKey ? 10 : 1);
  const nudge = fn => { e.preventDefault(); if (!editable()) return; fn(); touchCam(cam); save(); refresh(); };
  // 方向键: 画面上的辅助线 (全景时是天空) 朝箭头方向走 st 度 (画面中心处)
  const shift = (dx, dy) => nudge(() => {
    const M = mapForCam(cam), k = M.K * D2R * st;
    moveBy(cam, [M.cx, M.cy], [M.cx + dx * k, M.cy + dy * k]);
  });
  if (e.key === 'ArrowLeft') shift(-1, 0);
  else if (e.key === 'ArrowRight') shift(1, 0);
  else if (e.key === 'ArrowUp') shift(0, -1);
  else if (e.key === 'ArrowDown') shift(0, 1);
  else if (e.key === '[') nudge(() => { if (cam.lens !== 'equirect') cam.roll = wrap180(cam.roll - st); });
  else if (e.key === ']') nudge(() => { if (cam.lens !== 'equirect') cam.roll = wrap180(cam.roll + st); });
  else if (e.key === '-' || e.key === '_') nudge(() => scaleFov(cam, 1 + 0.001 * (e.shiftKey ? 10 : 1)));
  else if (e.key === '=' || e.key === '+') nudge(() => scaleFov(cam, 1 - 0.001 * (e.shiftKey ? 10 : 1)));
  else if (e.key === '0') { resetZoom(); refresh(); }
  else if ((e.key === 's' || e.key === 'S') && S.mode === 'align') { if (editable()) { S.pickSun = !S.pickSun; refresh(); } }
  else if (e.key === 'Enter' && S.mode === 'align') { e.preventDefault(); place(); }
  else if (e.key === 'PageDown') { e.preventDefault(); go(1); }
  else if (e.key === 'PageUp') { e.preventDefault(); go(-1); }
});
document.addEventListener('keyup', e => {
  if (e.key === ' ') S.space = false;
  if (e.key === 'q' || e.key === 'Q') { S.aids.peek = false; refresh(); }
});
window.addEventListener('blur', () => { S.space = false; heldButtons = 0; if (S.aids.peek) { S.aids.peek = false; refresh(); } });

// ---------------------------------------------------------------- 导出
function download(blob, name) {
  window.__lastDownload = { name, size: blob.size, blob };          // 测试用
  const a = document.createElement('a'), url = URL.createObjectURL(blob);
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
function stampName() {
  const d = new Date(), z = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`;
}
function selectedGuides() {
  const G = S.guides;
  return [...G.radii.map(r => t('g.halo', { r })), ...GUIDES.filter(g => G.on[g[0]]).map(g => t('g.' + g[0])),
    ...ARCS.filter(a => G.arcs[a[0]]).map(a => t('a.' + a[0])), ...G.custom.filter(c => c.on !== false).map(customLabel)];
}
function currentGuides() { return guideSnapshot(S, GUIDES, ARCS, arcLines, selectedGuides()); }
function originalDescription(P, file, w, h) {
  const facts = [[t('exp.source'), P.name], [t('s3.lens'), tMap('s3.lensNames')[P.lens]],
    [t('s2.title'), S.sun.alt + '°'], ...['az', 'el', 'roll', 'fov'].filter(k => Number.isFinite(P[k])).map(k => [t('s3.' + k), +P[k].toFixed(4) + '°']),
    [t('s1.title'), selectedGuides().join(' · ') || '—']];
  const text = [file, t('s5.dims', { w, h }), ...facts.map(pair => pair.join('  ')), 'K = ' + photoK({ ...P, w, h }).toFixed(4) + ' px', t('exp.originalNote')].join('\n');
  return { text, facts };
}

// 刚添加光路时可能还没到 Worker 的防抖时间。空数组表示已算完但此高度没有该弧。
async function waitForGuides(dlg) {
  const G = S.guides, ids = [...ARCS.filter(([id]) => G.arcs[id]).map(([id]) => id),
    ...G.custom.filter(c => c.on !== false).map(c => c.id)];
  const start = performance.now();
  while (!dlg.hidden && ids.some(id => !arcLines(id))) {
    if (performance.now() - start > 30000) throw new Error('exp.waitFailed');
    await new Promise(r => setTimeout(r, 40));
  }
}

let exporting = false;
async function doExport(kind = 'pano') {
  if (exporting) return;
  const original = kind === 'original', P = original && cur(), list = panoList();
  if (original && !P) return;
  if (!original && !list.length) { toast(t(placedList().length ? 'exp.noVisible' : 'toast.needPlaced')); return; }
  if (!original && S.mode !== 'pano') setMode('pano');
  const [W, H] = original ? [P.ow, P.oh] : exportDims(), dlg = $('dlgExport');
  $('expTitle').textContent = t(original ? 'exp.original' : 'exp.title');
  $('expTextNote').textContent = t(original ? 'exp.originalNote' : 'exp.textNote');
  if (exported) URL.revokeObjectURL(exported.url);
  exported = null;
  $('expImg').removeAttribute('src'); hid($('expBusy'), false); $('expPct').textContent = '0%';
  $('expText').textContent = ''; $('expFacts').textContent = ''; $('expMeta').textContent = t('s5.dims', { w: W, h: H });
  dis($('btnSaveImg'), true); dis($('btnSaveTxt'), true); dis($('btnCopyTxt'), true);
  dlg.hidden = false;
  exporting = true;
  const canvas = document.createElement('canvas');
  try {
    await new Promise(r => setTimeout(r, 30));
    if (original || S.exp.lines) await waitForGuides(dlg);
    if (dlg.hidden) return;
    canvas.width = W; canvas.height = H;
    const g = canvas.getContext('2d'), proc = procOf();
    if (!g || g.isContextLost?.()) throw new Error('exp.failed');
    if (kind === 'color') proc.br = null;
    const map = original ? photoMap({ ...P, w: W, h: H }) : viewMap(S.view, [0, 0, W, H]);
    if (original) {
      // 从原文件按 EXIF 方向解码，不经过 4096 像素的预览纹理、全景投影或 B−R。
      const bitmap = P.keep instanceof Blob ? await createImageBitmap(P.keep) : P.keep;
      try { g.drawImage(bitmap, 0, 0); } finally { if (bitmap !== P.keep) bitmap.close(); }
      drawGuides(g, map, W, H, Math.max(1, Math.max(W, H) / 1200));
    } else {
      exposureGains();
      const scene = { map, layers: list.map(q => ({ photo: q, gain: gainOf(q), tint: tintOf(q) })), blend: S.exp.blend, feather: S.exp.feather, proc };
      await R.exportTiles(scene, W, H, (img, x, y) => {
        if (dlg.hidden) throw new Error('cancelled');
        g.putImageData(img, x, y);
      }, p => { $('expPct').textContent = Math.round(p * 100) + '%'; setStatus(t('status.export', { p: Math.round(p * 100) })); });
      if (S.exp.lines) drawGuides(g, map, W, H, Math.max(1, W / frameRect()[2]));
    }
    const jpeg = !original && S.exp.fmt === 'jpeg';
    const blob = await new Promise(r => canvas.toBlob(r, jpeg ? 'image/jpeg' : 'image/png', S.exp.quality / 100));
    if (!blob || g.isContextLost?.()) throw new Error('exp.failed');
    if (dlg.hidden) return;
    const base = (original ? P.name.replace(/\.[^.]*$/, '') + '-guides-' : 'halo-panorama-') + stampName();
    const file = `${base}.${jpeg ? 'jpg' : 'png'}`;
    const doc = original ? originalDescription(P, file, W, H) : describe({
      file, W, H, sunAlt: S.sun.alt, view: { ...S.view }, date: new Date(), blend: R.float ? S.exp.blend : 'over', feather: S.exp.feather,
      exposure: S.exp.exposure ? 'auto' : 'off', wb: S.exp.wb ? 'auto' : 'off', guides: S.exp.lines,
      proc: { usm: proc.usm ? { ...proc.usm, px: proc.usm.radius * map.K * Math.PI / 180 } : null, br: proc.br },
      photos: list.map(p => ({ name: p.name, lens: p.lens, scale: p.scale, w: p.w, h: p.h, az: p.az, el: p.el, roll: p.roll, gain: S.exp.exposure ? (p.autoGain || 1) : 1, ev: p.ev, masked: p.masked })),
    }, lang() === 'en' ? 'en' : 'zh');
    showExport(blob, file, doc, base, W, H);
  } catch (err) {
    if (!dlg.hidden) {
      dlg.hidden = true;
      console.error('Export', err);
      toast(t(['exp.waitFailed', 'exp.noCoverage'].includes(err.message) ? err.message : 'exp.failed'));
    }
  } finally {
    exporting = false; canvas.width = canvas.height = 0; setStatus(null); refresh();
  }
}
function showExport(blob, file, doc, base, W, H) {
  exported = { blob, name: file, text: doc.text, txtName: `${base}.txt`, url: URL.createObjectURL(blob) };
  $('expImg').src = exported.url;
  $('expText').textContent = doc.text;
  const fl = $('expFacts');
  fl.textContent = '';
  for (const [k, v] of doc.facts) { const dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = k; dd.textContent = v; fl.append(dt, dd); }
  $('expMeta').textContent = `${file} · ${t('s5.dims', { w: W, h: H })} · ${(blob.size / 1048576).toFixed(1)} MB`;
  hid($('expBusy'), true);
  dis($('btnSaveImg'), false); dis($('btnSaveTxt'), false); dis($('btnCopyTxt'), false);
  refresh();
}
function closeDialogs() { $('dlgExport').hidden = true; $('dlgHelp').hidden = true; if (video && !video.busy) video.close(); }

// ---------------------------------------------------------------- 保存 / 项目文件
function settingsData() {
  const G = S.guides;
  return {
    sun: { alt: S.sun.alt }, lastLens: S.lastLens,
    guides: { show: G.show, on: G.on, radii: G.radii, altVals: G.altVals, azVals: G.azVals, arcs: G.arcs, custom: G.custom.map(({ path, mode, complete, on }) => ({ path, mode, complete, on })), width: G.width, opacity: G.opacity },
    view: S.view, exp: S.exp, proc: S.proc, aids: { enhance: S.aids.enhance, showPlaced: S.aids.showPlaced }, moveMode: S.moveMode, fovEdge: S.fovEdge,
  };
}
function applySettings(d) {
  if (!d || typeof d !== 'object') return;
  const G = S.guides, g = d.guides || {};
  if (typeof g.show === 'boolean') G.show = g.show;
  if (Array.isArray(d.videos)) for (const v of d.videos) if (typeof v?.id === 'string') videos.set(v.id, v);
  if (g.on) G.on = { ...g.on };
  if (Array.isArray(g.radii)) G.radii = g.radii.filter(Number.isFinite).slice(0, 12);
  if (Array.isArray(g.altVals)) G.altVals = g.altVals.filter(Number.isFinite).slice(0, 24);
  if (Array.isArray(g.azVals)) G.azVals = g.azVals.filter(Number.isFinite).slice(0, 24);
  if (g.arcs) G.arcs = { ...g.arcs };
  if (Array.isArray(g.custom)) {
    G.custom = [];
    for (const c of g.custom) {
      const faces = typeof c?.path === 'string' && parsePath(c.path);
      if (!faces) continue;
      const mode = ['column', 'plate', 'parry', 'lowitz'].includes(c.mode) ? c.mode : 'column';
      G.custom.push({ id: 'c' + (++customSeq), path: faces.join('-'), mode, complete: !!c.complete && canComplete(mode, faces), on: c.on !== false });
      if (G.custom.length === 12) break;
    }
  }
  if (Number.isFinite(g.width)) G.width = clamp(g.width, 0.6, 4);
  if (Number.isFinite(g.opacity)) G.opacity = clamp(g.opacity, 0.2, 1);
  if (d.view && LENS[d.view.lens]) Object.assign(S.view, { lens: d.view.lens, fov: clamp(+d.view.fov || 180, 10, 360), az: +d.view.az || 0, el: clamp(+d.view.el || 0, -90, 90), roll: +d.view.roll || 0 });
  if (d.exp) for (const k of Object.keys(S.exp)) if (d.exp[k] !== undefined && typeof d.exp[k] === typeof S.exp[k]) S.exp[k] = d.exp[k];
  if (d.proc) {
    const q = d.proc;
    S.proc.usm = !!q.usm; S.proc.br = !!q.br; S.proc.brMode = q.brMode === 'fixed' ? 'fixed' : 'scr';
    if (Number.isFinite(q.amount)) S.proc.amount = clamp(q.amount, 50, 500);
    if (Number.isFinite(q.radius)) S.proc.radius = clamp(q.radius, 0.5, 6);
  }
  if (d.aids) { S.aids.enhance = !!d.aids.enhance; S.aids.showPlaced = d.aids.showPlaced !== false; }
  if (d.lastLens && PHOTO_LENSES.includes(d.lastLens)) S.lastLens = d.lastLens;
  if (d.moveMode === 'sky' || d.moveMode === 'screen') S.moveMode = d.moveMode;
  if (d.fovEdge === 'long' || d.fovEdge === 'short') S.fovEdge = d.fovEdge;
  if (d.sun && Number.isFinite(d.sun.alt) && !S.sun.locked) S.sun.alt = clamp(d.sun.alt, -10, 90);
}
let customSeq = 0, saveTimer = 0;
function saveLocal() {
  clearTimeout(saveTimer);
  for (const p of S.photos) if (p.touched || p.placed || p.observation != null) remembered[p.key] = photoRecord(p, S.sun.alt);
  const keys = Object.keys(remembered);
  if (keys.length > 300) for (const k of keys.slice(0, keys.length - 300)) delete remembered[k];
  try {
    localStorage.setItem(STORE, JSON.stringify({ ...settingsData(), remembered, videos: referencedVideos(Object.values(remembered), videos) }));
  } catch (e) { /* 存不了 (隐私模式等) 就算了 */ }
}
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveLocal, 300);
}
function restore() {
  try {
    const d = JSON.parse(localStorage.getItem(STORE) || 'null');
    if (!d) return;
    applySettings(d);
    if (d.remembered && typeof d.remembered === 'object') remembered = d.remembered;
  } catch (e) { /* 存档坏了: 用默认值 */ }
}
function saveProject() {
  const data = projectData(S, settingsData(), currentGuides(), videos);
  download(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), `halo-stitch-project-${stampName()}.json`);
  toast(t(auto.running() ? 'toast.projPartial' : 'toast.projSaved'));
}
async function openProject(file) {
  let d;
  try { d = JSON.parse(await file.text()); } catch (e) { d = null; }
  if (!d || d.app !== 'ice-halo-image-stitching' || !Array.isArray(d.photos)) { toast(t('toast.projBad')); return; }
  const hadPlaced = placedList().length > 0;
  applySettings(d);
  for (const r of d.photos) if (r && r.name) remembered[recordKey(r.name, r.width, r.height, r.frame)] = { ...r, sunAlt: Number.isFinite(r.sunAlt) ? r.sunAlt : d.sun && d.sun.alt };
  if (!hadPlaced && d.sun && Number.isFinite(d.sun.alt)) { S.sun.alt = d.sun.alt; S.sun.locked = false; }
  let n = 0;
  for (const p of S.photos) if (!p.placed && applySaved(p)) n++;
  guideCache.key = ''; buildChips(); requestArcs(); scheduleGains(); save(); refresh();
  toast(n ? t('toast.restored', { n }) : t('toast.projLoaded'), 7000);
}

// ---------------------------------------------------------------- 界面: 辅助线按钮
function chipHTML(k, id, label, color, kind, on, extra = '') {
  return `<button class="gchip${kind === 'dot' ? ' dot' : ''}" type="button" data-k="${k}" data-id="${id}" aria-pressed="${on}" style="--c:${color}" title="${label}"><i></i><span>${label}</span>${extra}</button>`;
}
function customLabel(c) {
  return c.complete ? t('a.subanthelic') + ' · 3145 + 3157' : `${c.path} · ${t('mode.' + c.mode)}`;
}
function showPathOptions() {
  hid($('rowComplete'), !canComplete($('cMode').value, parsePath($('cPath').value)));
}
function buildChips() {
  const G = S.guides, esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const gch = g => chipHTML('g', g[0], t('g.' + g[0]), g[1], g[2], !!G.on[g[0]]), ach = a => chipHTML('a', a[0], t('a.' + a[0]), a[1], 'line', !!G.arcs[a[0]]);
  $('guideChips').innerHTML = GUIDES.filter(g => g[3]).map(gch).join('');
  $('guideChips2').innerHTML = GUIDES.filter(g => !g[3]).map(gch).join('');
  $('arcChips').innerHTML = ARCS.filter(a => a[2]).map(ach).join('');
  $('arcChips2').innerHTML = ARCS.filter(a => !a[2]).map(ach).join('');
  $('customList').innerHTML = G.custom.map((cu, i) => chipHTML('c', cu.id, esc(customLabel(cu)), CUSTOM_COLORS[i % CUSTOM_COLORS.length], 'line', cu.on !== false, `<span class="x" data-rm="${cu.id}" role="button" aria-label="×">×</span>`)).join('');
  const mode = $('cMode').value || 'column';
  $('cMode').innerHTML = ['column', 'plate', 'parry', 'lowitz'].map(m => `<option value="${m}">${t('mode.' + m)}</option>`).join('');
  $('cMode').value = mode;
  showPathOptions();
  const names = tMap('s3.lensNames');
  $('phLens').innerHTML = PHOTO_LENSES.map(k => `<option value="${k}">${names[k]}</option>`).join('');
  $('vLens').innerHTML = VIEW_LENSES.map(k => `<option value="${k}">${names[k]}</option>`).join('');
  cache.delete($('phLens')); cache.delete($('vLens'));
  $('radii').value = G.radii.join(', '); $('altVals').value = G.altVals.join(', '); $('azVals').value = G.azVals.join(', ');
  $('lineW').value = G.width; $('lineOp').value = G.opacity;
  filmKey = ''; chipCache = null;
}

// ---------------------------------------------------------------- 界面: 同步
let filmKey = '', chipCache = null;
function chipEls() { return chipCache || (chipCache = [...$('step1').querySelectorAll('.gchip')]); }
function renderFilm() {
  const key = [S.cur, S.mode, lang(), ...S.photos.map(p => `${p.id}${p.placed ? 'p' : ''}${p.visible ? '' : 'h'}`)].join(',');
  if (key === filmKey) return;
  filmKey = key;
  const f = $('film');
  f.innerHTML = '';
  S.photos.forEach((P, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'fcard' + (i === S.cur ? ' sel' : '') + (P.placed ? ' placed' : '') + (P.placed && !P.visible ? ' off' : '');
    b.title = `${P.name} · ${t(P.placed ? 's3.placed' : 's3.todo')}`;
    b.innerHTML = `<img alt="" src="${P.thumb}"><span class="idx">${i + 1}</span><span class="st"><svg viewBox="0 0 12 12" width="10" height="10"><path d="M2.5 6.2l2.3 2.3 4.7-5" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span><span class="nm"></span>`;
    b.querySelector('.nm').textContent = P.name;
    b.addEventListener('click', () => selectPhoto(i));
    b.addEventListener('dblclick', () => { if (S.mode !== 'align') { S.cur = i; setMode('align'); } });
    f.appendChild(b);
  });
  if (S.photos.length) {
    const add = document.createElement('button');
    add.type = 'button'; add.className = 'fadd';
    add.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg><span></span>`;
    add.querySelector('span').textContent = t('film.add');
    add.addEventListener('click', () => $('fileIn').click());
    f.appendChild(add);
    const sel = f.querySelector('.sel');
    if (sel) sel.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}
function hintHTML() {
  const P = cur(), K = (k, d) => `<span><kbd>${t(k)}</kbd>${t(d)}</span>`;
  if (!P) return '';
  if (IS_TOUCH) {
    if (S.touchTarget === 'view') return K('k.f1', 'hint.pan') + K('k.pinch', 'hint.zoom');
    if (S.mode === 'align') {
      if (P.placed) return `<span>${t('hint.fixedT')}</span>`;
      return (S.sun.locked ? K('k.f1', 'hint.move') : K('k.f1', 'hint.moveSun')) + K('k.f2', 'hint.move') + K('k.pinch', 'hint.fov') + K('k.twist', 'hint.roll');
    }
    if (S.tool !== 'move') return K('k.f1', S.tool === 'erase' ? 'hint.erase' : 'hint.restore') + K('k.f2', 'hint.dragView') + K('k.pinch', 'hint.viewFov');
    return K('k.f1', 'hint.dragView') + K('k.pinch', 'hint.viewFov') + K('k.twist', 'hint.roll');
  }
  if (S.mode === 'align') {
    if (P.placed) return K('k.wheel', 'hint.zoom') + K('k.space', 'hint.pan');
    return (S.sun.locked ? K('k.drag', 'hint.move') : K('k.drag', 'hint.moveSun')) + K('k.lrdrag', 'hint.move') + K('k.rdrag', 'hint.roll')
      + K('k.lwheel', 'hint.fov') + K('k.wheel', 'hint.zoom') + K('k.q', 'hint.hide');
  }
  if (S.tool !== 'move') return K('k.drag', S.tool === 'erase' ? 'hint.erase' : 'hint.restore') + K('k.rdrag', 'hint.roll') + K('k.wheel', 'hint.zoom') + K('k.lwheel', 'hint.viewFov') + K('k.space', 'hint.pan');
  return K('k.drag', 'hint.dragView') + K('k.rdrag', 'hint.roll') + K('k.wheel', 'hint.zoom') + K('k.lwheel', 'hint.viewFov') + K('k.space', 'hint.pan');
}
// 普通照片只尝试同一批、同尺寸和同镜头的候选，绝不把其他视频或此前的项目混进来。
const marked = p => p.placed && ['manual', 'anchor'].includes(p.placement?.method);
function stillBatch(P) {
  const batch = P && batches.get(P);
  if (!batch || P.vg || P.frame) return [];
  const group = S.photos.filter(p => batches.get(p) === batch && !p.frame && !p.vg && p.keep &&
    p.ow === P.ow && p.oh === P.oh && p.f35 === P.f35 && p.lens === P.lens &&
    Math.abs(p.scale / P.scale - 1) < 0.015);
  return group.length > 1 && group.some(marked) ? group : [];
}

let preparing = false;
async function refineSelection() {
  const P = cur();
  if (preparing || auto.running() || !P) return;
  if (P.vg) { auto.refine(P); return; }
  const photos = stillBatch(P);
  if (!photos.length) return;
  preparing = true;
  const cv = document.createElement('canvas'), rgb = [];
  const ratio = Math.min(1, 640 / Math.max(P.w, P.h), Math.sqrt(150e6 / (3 * photos.length * P.w * P.h)));
  const fw = P.w * ratio, fh = P.h * ratio;
  const w = cv.width = Math.max(8, 8 * Math.floor(fw / 8)), h = cv.height = Math.max(8, 8 * Math.floor(fh / 8));
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  try {
    for (const p of photos) {
      setStatus(t('status.loading', { i: rgb.length + 1, n: photos.length }));
      const src = p.keep instanceof Blob ? await createImageBitmap(p.keep) : p.keep;
      try { ctx.drawImage(src, (w - fw) / 2, (h - fh) / 2, fw, fh); }
      finally { if (src !== p.keep) src.close(); }
      const { data } = ctx.getImageData(0, 0, w, h), img = new Uint8Array(3 * w * h);
      for (let i = 0, j = 0; i < data.length; i += 4) { img[j++] = data[i]; img[j++] = data[i + 1]; img[j++] = data[i + 2]; }
      rgb.push(img);
    }
    const current = stillBatch(P);
    if (auto.running() || current.length !== photos.length || current.some((p, i) => photos[i] !== p)) return;
    auto.addGroup({ photos, ks: photos.map((_, i) => i), w, h, fw, fh, kf: Math.max(w, h) / Math.max(fw, fh), rgb, stills: true });
    auto.refine(P);
  } catch (e) {
    console.error(e); toast(t('auto.stillFailed'));
  } finally {
    cv.width = cv.height = 0; preparing = false; setStatus(null);
  }
}

// 切到全景后，仍可以从缩略图上方复核手动标注和断点。
function syncVideoReview(P, run) {
  const g = P?.vg, box = $('videoReview');
  if (!P || run || preparing) { hid(box, true); return; }
  const reg = g?.video?.registration;
  const present = g && new Set(S.photos);
  const photos = g ? g.photos.filter(p => present.has(p)) : stillBatch(P);
  const marks = photos.filter(marked);
  const conflicts = marks.filter(p => p.placement?.fit?.outlier);
  const can = marks.length > 0 && (!g || auto.canRefine(P));
  hid(box, !can && !reg && g?.video?.selection?.autoRequested !== false);
  if (box.hidden) return;
  const parts = [];
  if (!g) parts.push(t('auto.stillGroup', { n: photos.length }));
  attr($('btnRefine'), 'title', t(g ? 'auto.refineHint' : 'auto.stillHint'));
  if (reg) {
    parts.push(t('auto.summary', { n: photos.filter(p => p.placed).length, total: photos.length }));
    const bridged = reg.pixelOffsets?.filter(o => o.accepted).length;
    if (bridged) parts.push(t('auto.bridged', { n: bridged }));
    if (reg.cutsAfter?.length) parts.push(t('auto.cuts', { n: reg.cutsAfter.length }));
  }
  if (marks.length) parts.push(t('auto.marks', { n: marks.length }));
  if (can && !marks.some(p => p.placement?.fit)) parts.push(t('auto.soft'));
  if (!parts.length) parts.push(t('auto.addMark'));
  // 优先复核标注和未对齐的帧。全部放好后可跳到接回断点附近的选帧。
  let check = conflicts[0] || (reg && photos.find(p => !p.placed));
  let jump = conflicts.length ? t('auto.check') : t('auto.remaining');
  const repair = reg?.pixelOffsets?.find(o => o.sweep?.accepted) ||
    reg?.pixelOffsets?.find(o => o.accepted && o.method === 'window');
  if (!check && repair && !can) {
    const time = g.video.tracking?.timesSec?.[repair.a];
    if (Number.isFinite(time)) {
      check = photos.reduce((best, p) => Math.abs(p.frame.timeSec - time) < Math.abs(best.frame.timeSec - time) ? p : best);
      jump = t('auto.jump', { sec: check.frame.timeSec.toFixed(2) });
    }
  }
  const fit = P.placement?.fit;
  if (fit && Number.isFinite(fit.residualDeg)) parts.push(t('auto.residual', { d: fit.residualDeg.toFixed(2) }));
  txt($('reviewSummary'), parts.join(' · '));
  hid($('btnRefine'), !can);
  hid($('reviewJump'), !check);
  if (check) {
    txt($('reviewJump'), jump);
    $('reviewJump').onclick = () => {
      if (S.mode !== 'align') setMode('align');
      selectPhoto(S.photos.indexOf(check));
    };
  } else $('reviewJump').onclick = null;
}

function syncUI() {
  const P = cur(), n = S.photos.length, nPlaced = placedList().length, G = S.guides, align = S.mode === 'align';
  // 顶栏
  const run = auto.running(), busy = !!statusMsg || arcBusy || !!run;
  cls($('status'), 'busy', busy);
  txt($('statusText'), statusMsg || (run ? t(run.stills ? 'auto.photoStatus' : 'auto.status') : arcBusy ? t('status.arcs') : t('status.ready')));
  hid($('autoBar'), !run);
  if (run) {
    txt($('autoCancel'), t(run.stage === 'show' ? 'auto.skip' : 'auto.cancel'));
    hid($('autoFx'), !fx || run.stage === 'show');
    if (fx) txt($('autoFx'), t(fx.on ? 'auto.fxHide' : 'auto.fxShow'));
  }
  if (run) {
    const stage = { show: 'auto.stShow', coarse: 'auto.stCalib', cost: 'auto.stCalib', ringpts: 'auto.stHalo',
      sky: 'auto.stSky', ring: 'auto.stSky', suncand: 'auto.stSky', balance: 'auto.stBalance' };
    txt($('autoText'), t(stage[run.stage] || 'auto.running', { p: Math.round(run.progress * 100) }));
    const w = (100 * run.progress).toFixed(1) + '%';
    if (put($('autoFill'), 'w', w)) $('autoFill').style.width = w;
  }
  cls($('progress'), 'on', arcBusy);
  dis($('btnExportTop'), !P && !nPlaced);
  txt($('btnExportTop').querySelector('span'), t(align && P ? 's5.originalShort' : 'bar.export'));
  attr($('btnExportTop'), 'title', t(align && P ? 's5.original' : 's5.go'));
  // ① 辅助线
  const fresh = id => !!arcLines(id);
  for (const b of chipEls()) {
    const id = b.dataset.id, k = b.dataset.k;
    if (k === 'g') attr(b, 'aria-pressed', String(!!G.on[id]));
    else {
      const cu = k === 'c' && G.custom.find(c => c.id === id);
      const on = cu ? cu.on !== false : !!G.arcs[id], none = on && fresh(id) && !arcLines(id).length;
      attr(b, 'aria-pressed', String(on)); cls(b, 'busy', on && !fresh(id)); cls(b, 'none', none);
      attr(b, 'title', none ? t('s1.noArc', { h: S.sun.alt.toFixed(1) }) : cu ? customLabel(cu) : t('a.' + id));
    }
  }
  hid($('rowAlt'), !G.on.alt); hid($('rowAz'), !G.on.azl);
  const nMore = GUIDES.filter(g => !g[3] && G.on[g[0]]).length + ARCS.filter(a => !a[2] && G.arcs[a[0]]).length;
  txt($('moreCount'), nMore ? String(nMore) : '');
  txt($('lineWOut'), G.width.toFixed(1)); txt($('lineOpOut'), Math.round(G.opacity * 100) + '%');
  txt($('sum1'), selectedGuides().join(' · '));
  cls($('step1'), 'active', align);
  // ② 太阳
  val($('sunR'), S.sun.alt); val($('sunN'), S.sun.alt.toFixed(1));
  dis($('sunR'), S.sun.locked); dis($('sunN'), S.sun.locked);
  attr($('btnLock'), 'aria-pressed', String(S.sun.locked));
  txt($('lockText'), t(S.sun.locked ? 's2.locked' : 's2.lock'));
  txt($('lockNote'), t(S.sun.locked ? 's2.noteLocked' : 's2.noteFree'));
  txt($('sum2'), `${S.sun.alt.toFixed(1)}°${S.sun.locked ? ' · ' + t('s2.locked') : ''}`);
  cls($('step2'), 'done', S.sun.locked); cls($('step2'), 'active', align && !S.sun.locked);
  const sc = P && P.sunCalc && Math.abs(P.sunCalc.el - S.sun.alt) > 0.05 ? P.sunCalc : null;
  hid($('sunExif'), !sc);
  if (sc) { txt($('sunExifText'), t('s2.exif', { name: P.name, el: sc.el.toFixed(1), when: new Date(sc.utc).toISOString().slice(11, 16) })); dis($('sunExifUse'), S.sun.locked); }
  // ③ 对齐
  hid($('noPhoto'), n > 0); hid($('phPanel'), !P);
  txt($('sum3'), n ? t('s3.sum', { a: nPlaced, n }) : t('s3.none'));
  cls($('step3'), 'done', n > 0 && nPlaced === n); cls($('step3'), 'active', align && nPlaced < n);
  if (P) {
    txt($('phName'), P.name); attr($('phName'), 'title', P.name);
    val($('phObservation'), P.observation || '');
    txt($('phState'), t(P.placed ? 's3.placed' : 's3.todo')); cls($('phState'), 'ok', P.placed); cls($('phState'), 'todo', !P.placed);
    txt($('phCount'), `${S.cur + 1} / ${n}`);
    dis($('btnPrev'), n < 2); dis($('btnNext'), n < 2);
    // 视场框: 相机里存的是长边视场; 选「短边」时按镜头公式换算显示
    const ef = edgeFov(P, S.fovEdge);
    val($('phLens'), P.lens); val($('phFov'), Number.isFinite(ef) ? ef.toFixed(2) : '');
    attr($('phFov'), 'max', String(LENS[P.lens].fovMax));
    attr($('phFov'), 'placeholder', Number.isFinite(ef) ? '' : t('s3.beyondPh'));
    for (const b of $('fovEdgeSeg').children) { cls(b, 'on', b.dataset.v === S.fovEdge); dis(b, false); } val($('phAz'), P.az.toFixed(2)); val($('phEl'), P.el.toFixed(2)); val($('phRoll'), P.roll.toFixed(2));
    const fixed = P.placed || !align;
    for (const id of ['phLens', 'phFov', 'phAz', 'phEl', 'phRoll']) dis($(id), fixed);
    hid($('btnResetPose'), fixed);
    // 等效焦距 (对所有镜头都成立); 这条边在像圈之外时说明一下, 并给出像圈直径占长边多少
    const mm = Math.round(f35OfScale(P.scale, P.w, P.h) * 10) / 10, L = LENS[P.lens];
    const circ = P.lens === 'linear' ? NaN : L.g(Math.PI / 2) / P.scale;    // 180° 圆 (镜头对着天顶时就是地平圈) 的直径 / 长边
    txt($('phFovNote'), Number.isFinite(ef) ? t(P.fovSrc === 'exif' ? 's3.fovExif' : P.fovSrc === 'guess' ? 's3.fovGuess' : 's3.fovSet', { mm: mm >= 10 ? Math.round(mm) : mm })
      : t('s3.beyond', { pct: Math.round(circ * 100), mm: mm >= 10 ? Math.round(mm) : mm }));
    val($('phOp'), S.aids.opacity); chk($('swEnh'), S.aids.enhance); chk($('swPlaced'), S.aids.showPlaced);
    txt($('alignNote'), tx(P.placed ? 's3.notePlaced' : 's3.noteFree'));
  }
  // 画面右下角: 对齐时的两个主要动作
  hid($('actions'), !(P && (align || IS_TOUCH)));
  if (P) {
    hid($('btnPickSun'), !align || P.placed); hid($('btnPlace'), !align || P.placed); hid($('btnUnplace'), !align || !P.placed); hid($('placedBadge'), !align || !P.placed);
    attr($('btnPickSun'), 'aria-pressed', String(S.pickSun));
  }
  hid($('btnUnplace2'), !(P && P.placed));
  syncVideoReview(P, run);
  for (const b of $('moveSeg').children) cls(b, 'on', b.dataset.v === S.moveMode);
  // ④ 全景
  const V = S.view, lensNames = tMap('s3.lensNames');
  val($('vLens'), V.lens); val($('vFov'), Math.round(V.fov)); val($('vAz'), V.az.toFixed(1)); val($('vEl'), V.el.toFixed(1)); val($('vRoll'), V.roll.toFixed(1));
  dis($('vRoll'), V.lens === 'equirect');
  txt($('sum4'), nPlaced ? `${(lensNames[V.lens] || '').replace(/\s*\(.*\)$/, '').replace(/^.*·\s*/, '')} ${Math.round(V.fov)}°` : '');
  for (const b of $('aspSeg').children) cls(b, 'on', b.dataset.v === S.exp.aspect);
  cls($('step4'), 'locked', !nPlaced); cls($('step5'), 'locked', !P && !nPlaced);
  cls($('step4'), 'active', !align); cls($('step5'), 'active', !align);
  const sel = !align && P && P.placed ? P : null;
  txt($('selName'), sel ? sel.name : ''); hid($('selNone'), !!sel); hid($('selPanel'), !sel);
  if (sel) {
    val($('selEv'), sel.ev); txt($('selEvOut'), `${fmtSigned(sel.ev, 2)} EV`);
    chk($('swVisible'), sel.visible);
    for (const b of $('toolSeg').children) cls(b, 'on', b.dataset.v === S.tool);
    hid($('rowBrush'), S.tool === 'move'); txt($('brushOut'), `${S.brush} px`);
    hid($('btnClearMask'), !sel.masked);
    const idx = S.photos.indexOf(sel);
    dis($('btnBack'), idx <= 0); dis($('btnFront'), idx >= n - 1);
  }
  // ⑤ 导出
  const feather = S.exp.blend === 'feather' && (!R || R.float !== false);
  for (const b of $('blendSeg').children) cls(b, 'on', b.dataset.v === S.exp.blend);
  hid($('rowFeather'), !feather); txt($('featherOut'), Math.round(S.exp.feather * 100) + '%'); val($('feather'), Math.round(S.exp.feather * 100));
  chk($('swExposure'), S.exp.exposure); chk($('swWB'), S.exp.wb); chk($('swLines'), S.exp.lines);
  val($('outSize'), S.exp.size);
  const [ew, eh] = exportDims();
  txt($('outDims'), `px · ${t('s5.dims', { w: ew, h: eh })}`);
  for (const b of $('fmtSeg').children) cls(b, 'on', b.dataset.v === S.exp.fmt);
  hid($('rowQuality'), S.exp.fmt !== 'jpeg'); val($('quality'), S.exp.quality);
  dis($('btnExport'), !nPlaced);
  dis($('btnExportOriginal'), !P);
  hid($('panoExport'), !nPlaced); hid($('btnExportColor'), !S.proc.br);
  txt($('originalNote'), P ? t('s5.originalNote', { name: P.name, w: P.ow, h: P.oh }) : '');
  txt($('exportNote'), R && R.ok && !R.float && S.exp.blend === 'feather' ? t('s5.noFloat') : t('s5.note'));
  txt($('sum5'), nPlaced ? `${ew} × ${eh}` : P ? `${P.ow} × ${P.oh}` : '');
  if (S.proc.usm || S.proc.br) html($('exportProc'), t('s5.procOn', { what: procWhat() })); hid($('exportProc'), !(S.proc.usm || S.proc.br));
  // 图片处理
  const Pr = S.proc;
  chk($('swUsm'), Pr.usm); chk($('swBR'), Pr.br);
  hid($('rowUsmAmt'), !Pr.usm); hid($('rowUsmRad'), !Pr.usm); hid($('rowBrMode'), !Pr.br);
  val($('usmAmt'), Pr.amount); txt($('usmAmtOut'), `${Math.round(Pr.amount)}%`);
  val($('usmRad'), Pr.radius); txt($('usmRadOut'), `${Pr.radius.toFixed(1)}°`);
  for (const b of $('brSeg').children) cls(b, 'on', b.dataset.v === Pr.brMode);
  txt($('procNote'), Pr.br ? t(Pr.brMode === 'fixed' ? 'sp.fixedNote' : 'sp.scrNote') : t('sp.intro'));
  txt($('sumProc'), procWhat());
  // 画面
  for (const b of $('modeSeg').children) { cls(b, 'on', b.dataset.v === S.mode); if (b.dataset.v === 'pano') dis(b, !nPlaced); if (b.dataset.v === 'align') dis(b, !n); }
  hid($('empty'), n > 0);
  hid($('zoomCtl'), !P);
  txt($('zoomLevel'), `${zoomOf() >= 10 ? Math.round(zoomOf()) : +zoomOf().toFixed(1)}×`); cls($('zoomLevel'), 'on', isZoomed());
  hid($('btnGuides'), !n); attr($('btnGuides'), 'aria-pressed', String(G.show));
  const hints = hintHTML();
  html($('hints'), hints); if (IS_TOUCH) html($('touchHint'), hints);
  for (const b of $('touchSeg').children) cls(b, 'on', b.dataset.v === S.touchTarget);
  for (const b of $('moveSeg2').children) cls(b, 'on', b.dataset.v === S.moveMode);
  txt($('pickSunText'), tx(S.pickSun ? 's3.pickSunOn' : 's3.pickSun'));
  cls(plot, 'cross', !!P && align && S.pickSun);
  cls(plot, 'brush', !!P && !align && S.tool !== 'move');
  cls(plot, 'grabbing', !!drag && drag.kind !== 'paint');
  cls(plot, 'grab', !!P && !drag && !(align && (S.pickSun || P.placed)) && (align || S.tool === 'move'));
  renderFilm();
}

// ---------------------------------------------------------------- 界面: 事件绑定
function bind() {
  // 语言
  $('selLang').innerHTML = LANGS.map(l => `<option value="${l.code}">${l.label}</option>`).join('');
  $('selLang').value = lang();
  $('selLang').addEventListener('change', e => {
    setLang(e.target.value);
    try { localStorage.setItem(STORE_LANG, e.target.value); } catch (err) { /* 忽略 */ }
    applyTexts(); buildChips(); if (tour) tour.relocalize(); refresh();
  });
  // 步骤折叠
  for (const id of ['step1', 'step2', 'step3', 'step4', 'step5', 'stepProc'])
    $(id).querySelector('.step-head').addEventListener('click', () => {
      if ($(id).classList.contains('locked')) { toast(t('toast.needPlaced')); return; }
      setOpen(id, !$(id).classList.contains('open'));
    });
  // ① 辅助线
  $('step1').addEventListener('click', e => {
    const rm = e.target.closest('[data-rm]'), b = e.target.closest('.gchip');
    if (rm) { S.guides.custom = S.guides.custom.filter(c => c.id !== rm.dataset.rm); delete arcData[rm.dataset.rm]; buildChips(); }
    else if (!b) return;
    else if (b.dataset.k === 'g') S.guides.on[b.dataset.id] = !S.guides.on[b.dataset.id];
    else if (b.dataset.k === 'a') { S.guides.arcs[b.dataset.id] = !S.guides.arcs[b.dataset.id]; requestArcs(); }
    else { const cu = S.guides.custom.find(c => c.id === b.dataset.id); if (cu) cu.on = cu.on === false; requestArcs(); }
    save(); refresh();
  });
  const addCustom = () => {
    const faces = parsePath($('cPath').value), mode = $('cMode').value;
    if (!faces) { toast(t('s1.badPath')); return; }
    const complete = canComplete(mode, faces) && $('cComplete').checked;
    S.guides.custom.push({ id: 'c' + (++customSeq), path: faces.join('-'), mode, complete });
    $('cPath').value = '';
    buildChips(); requestArcs(); save(); refresh();
  };
  $('cAdd').addEventListener('click', addCustom);
  $('cPath').addEventListener('input', showPathOptions);
  $('cMode').addEventListener('change', showPathOptions);
  $('cPath').addEventListener('keydown', e => { if (e.key === 'Enter') addCustom(); });
  $('radii').addEventListener('input', e => { S.guides.radii = numList(e.target.value).filter(v => v > 0 && v < 180).slice(0, 12); save(); refresh(); });
  $('altVals').addEventListener('input', e => { S.guides.altVals = numList(e.target.value).slice(0, 24); save(); refresh(); });
  $('azVals').addEventListener('input', e => { S.guides.azVals = numList(e.target.value).slice(0, 24); save(); refresh(); });
  $('lineW').addEventListener('input', e => { S.guides.width = +e.target.value; save(); refresh(); });
  $('lineOp').addEventListener('input', e => { S.guides.opacity = +e.target.value; save(); refresh(); });
  // ② 太阳
  $('sunR').addEventListener('input', e => setSun(+e.target.value));
  $('sunN').addEventListener('input', e => setSun(parseFloat(e.target.value)));
  $('btnLock').addEventListener('click', () => {
    if (!S.sun.locked) S.sun.locked = true;
    else if (placedList().length) { $('unlockWarn').hidden = false; return; }
    else S.sun.locked = false;
    save(); refresh();
  });
  $('unlockYes').addEventListener('click', () => { S.sun.locked = false; $('unlockWarn').hidden = true; save(); refresh(); });
  $('unlockNo').addEventListener('click', () => { $('unlockWarn').hidden = true; });
  $('sunExifUse').addEventListener('click', () => { const P = cur(); if (P && P.sunCalc) setSun(P.sunCalc.el); });
  // ③ 对齐
  const pickFiles = () => $('fileIn').click();
  for (const id of ['btnAdd3', 'btnAddE']) $(id).addEventListener('click', pickFiles);
  for (const id of ['btnSample3', 'btnSampleE']) $(id).addEventListener('click', addSamples);
  $('fileIn').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
  $('btnPrev').addEventListener('click', () => go(-1));
  $('btnNext').addEventListener('click', () => go(1));
  $('phLens').addEventListener('change', e => {
    const P = cur(); if (!P || P.placed) return;
    const f = P.fov;                                        // 换镜头前的长边视场
    P.lens = e.target.value; S.lastLens = P.lens;
    if (Number.isFinite(f)) P.fov = Math.min(f, LENS[P.lens].fovMax); else P.scale = clampScale(P.lens, P.scale);
    touchCam(P); save(); refresh();
  });
  const num = (id, fn) => $(id).addEventListener('input', e => { const v = parseFloat(e.target.value); if (Number.isFinite(v) && cur()) { fn(v); save(); refresh(); } });
  num('phFov', v => {
    const P = cur(); if (P.placed) return;
    const ratio = Math.min(P.w, P.h) / Math.max(P.w, P.h);
    // 填的是哪条边的视场, 就让那条边对上; 另一条边可以在像圈之外
    const s = scaleOfFov(P.lens, clamp(v, 1, LENS[P.lens].fovMax));
    P.scale = clampScale(P.lens, S.fovEdge === 'short' ? s / ratio : s); touchCam(P);
  });
  $('fovEdgeSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (b && b.dataset.v) { S.fovEdge = b.dataset.v; cache.delete($('phFov')); save(); refresh(); } });
  num('phAz', v => { const P = cur(); if (P.placed) return; P.az = wrap180(v); touchCam(P); });
  num('phEl', v => { const P = cur(); if (P.placed) return; P.el = clamp(v, -90, 90); touchCam(P); });
  num('phRoll', v => { const P = cur(); if (P.placed) return; P.roll = wrap180(v); touchCam(P); });
  $('btnPickSun').addEventListener('click', () => { if (!editable()) return; S.pickSun = !S.pickSun; if (S.pickSun) toast(tx('toast.clickSun')); refresh(); });
  $('btnResetPose').addEventListener('click', () => { const P = cur(); if (!P || P.placed) return; P.az = 0; P.el = S.sun.alt; P.roll = 0; S.zoom = 1; S.panX = S.panY = 0; save(); refresh(); });
  $('phOp').addEventListener('input', e => { S.aids.opacity = +e.target.value; refresh(); });
  $('swEnh').addEventListener('change', e => { S.aids.enhance = e.target.checked; save(); refresh(); });
  $('swPlaced').addEventListener('change', e => { S.aids.showPlaced = e.target.checked; save(); refresh(); });
  $('btnPlace').addEventListener('click', place);
  $('phObservation').addEventListener('input', e => {
    if (cur()) { cur().observation = e.target.value; cache.delete(e.target); save(); }
  });
  $('autoCancel').addEventListener('click', () => auto.cancel());
  $('btnRefine').addEventListener('click', refineSelection);
  $('autoFx').addEventListener('click', () => { if (fx) fx.toggle(); refresh(); });
  $('btnUnplace').addEventListener('click', unplace);
  $('btnUnplace2').addEventListener('click', unplace);
  $('btnRemove').addEventListener('click', removePhoto);
  // ④ 全景
  document.querySelectorAll('[data-preset]').forEach(b => b.addEventListener('click', () => preset(b.dataset.preset)));
  $('vLens').addEventListener('change', e => { const V = S.view; V.lens = e.target.value; V.fov = Math.min(V.fov, LENS[V.lens].fovMax); if (V.lens === 'equirect') V.roll = 0; save(); refresh(); });
  num('vFov', v => { S.view.fov = clamp(v, 10, LENS[S.view.lens].fovMax); });
  num('vAz', v => { S.view.az = wrap180(v); });
  num('vEl', v => { S.view.el = clamp(v, -90, 90); });
  num('vRoll', v => { S.view.roll = wrap180(v); });
  const seg = (id, fn) => $(id).addEventListener('click', e => { const b = e.target.closest('button'); if (b && b.dataset.v) { fn(b.dataset.v); save(); refresh(); } });
  seg('aspSeg', v => { S.exp.aspect = v; });
  seg('toolSeg', v => { S.tool = v; });
  $('selEv').addEventListener('input', e => { const P = cur(); if (P) { P.ev = +e.target.value; save(); refresh(); } });
  $('selEv').addEventListener('dblclick', () => { const P = cur(); if (P) { P.ev = 0; cache.delete($('selEv')); save(); refresh(); } });
  $('swVisible').addEventListener('change', e => { const P = cur(); if (P) { P.visible = e.target.checked; scheduleGains(); save(); refresh(); } });
  const move = step => { const i = S.cur, j = i + step; if (j < 0 || j >= S.photos.length) return; [S.photos[i], S.photos[j]] = [S.photos[j], S.photos[i]]; S.cur = j; refresh(); };
  $('btnBack').addEventListener('click', () => move(-1));
  $('btnFront').addEventListener('click', () => move(1));
  $('brush').addEventListener('input', e => { S.brush = +e.target.value; refresh(); });
  $('btnClearMask').addEventListener('click', clearMask);
  $('btnRealign').addEventListener('click', unplace);
  // ⑤ 导出
  seg('blendSeg', v => { S.exp.blend = v; });
  seg('fmtSeg', v => { S.exp.fmt = v; });
  $('feather').addEventListener('input', e => { S.exp.feather = +e.target.value / 100; cache.delete($('feather')); save(); refresh(); });
  $('swExposure').addEventListener('change', e => { S.exp.exposure = e.target.checked; scheduleGains(); save(); refresh(); });
  $('swWB').addEventListener('change', e => { S.exp.wb = e.target.checked; scheduleGains(); save(); refresh(); });
  $('swLines').addEventListener('change', e => { S.exp.lines = e.target.checked; save(); });
  $('outSize').addEventListener('change', e => { S.exp.size = +e.target.value; save(); refresh(); });
  $('quality').addEventListener('input', e => { const v = parseInt(e.target.value, 10); if (v >= 50 && v <= 100) { S.exp.quality = v; save(); } });
  $('btnExport').addEventListener('click', () => doExport());
  $('btnExportOriginal').addEventListener('click', () => doExport('original'));
  $('btnExportColor').addEventListener('click', () => doExport('color'));
  // 图片处理
  $('swUsm').addEventListener('change', e => { S.proc.usm = e.target.checked; save(); refresh(); });
  $('swBR').addEventListener('change', e => { S.proc.br = e.target.checked; save(); refresh(); });
  $('usmAmt').addEventListener('input', e => { S.proc.amount = +e.target.value; save(); refresh(); });
  $('usmRad').addEventListener('input', e => { S.proc.radius = +e.target.value; save(); refresh(); });
  seg('brSeg', v => { S.proc.brMode = v === 'fixed' ? 'fixed' : 'scr'; });
  $('btnExportTop').addEventListener('click', () => {
    if (S.mode === 'align' && cur()) return doExport('original');
    setOpen('step5', true);
    $('step5').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
  // 画面
  seg('modeSeg', v => setMode(v));
  seg('moveSeg', v => { S.moveMode = v; });
  seg('moveSeg2', v => { S.moveMode = v; });
  seg('touchSeg', v => { S.touchTarget = v; if (v === 'guides') resetZoom(); });
  const menu = $('moreMenu'), openMenu = on => { menu.hidden = !on; $('btnMore').setAttribute('aria-expanded', on); };
  $('btnMore').addEventListener('click', e => { e.stopPropagation(); openMenu(menu.hidden); });
  menu.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    openMenu(false);
    if (b.dataset.go) $(b.dataset.go).click();
    if (b.dataset.lang) { $('selLang').value = b.dataset.lang; $('selLang').dispatchEvent(new Event('change')); }
  });
  document.addEventListener('pointerdown', e => { if (!menu.hidden && !e.target.closest('.more-wrap')) openMenu(false); });
  $('menuLangs').innerHTML = LANGS.map(l => `<button role="menuitem" data-lang="${l.code}">${l.label}</button>`).join('');
  const placeActions = () => { const a = $('actions'), home = isPhone() ? $('stageBar') : plot; if (a.parentElement !== home) home.appendChild(a); refresh(); };
  phoneMQ.addEventListener('change', placeActions);
  placeActions();
  $('zoomLevel').addEventListener('click', () => { resetZoom(); refresh(); });
  $('zoomIn').addEventListener('click', () => { zoomAt([SW / 2, SH / 2], 1.5); refresh(); });
  $('zoomOut').addEventListener('click', () => { zoomAt([SW / 2, SH / 2], 1 / 1.5); refresh(); });
  $('btnGuides').addEventListener('click', () => { S.guides.show = !S.guides.show; save(); refresh(); });
  let dragDepth = 0;
  plot.addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; plot.classList.add('dropping'); });
  plot.addEventListener('dragover', e => e.preventDefault());
  plot.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; plot.classList.remove('dropping'); } });
  plot.addEventListener('drop', e => {
    e.preventDefault(); dragDepth = 0; plot.classList.remove('dropping');
    const files = e.dataTransfer ? [...e.dataTransfer.files] : [];
    const vidFile = files.find(f => f.type.startsWith('video/') || /.(mp4|mov|m4v|webm|mkv)$/i.test(f.name));
    if (vidFile) { video.open(vidFile); return; }                    // 拖进来的是视频: 打开拆帧
    if (files.length) addFiles(files);
  });
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => e.preventDefault());
  // 顶栏 / 对话框
  $('btnHelp').addEventListener('click', () => { $('dlgHelp').hidden = false; });
  $('btnTour').addEventListener('click', () => tour.open(0));
  $('btnVideo').addEventListener('click', () => video.open());
  $('btnCloseHelp').addEventListener('click', closeDialogs);
  $('btnCloseExp').addEventListener('click', closeDialogs);
  for (const id of ['dlgHelp', 'dlgExport']) $(id).addEventListener('pointerdown', e => { if (e.target.id === id) closeDialogs(); });
  $('btnSave').addEventListener('click', saveProject);
  $('btnOpen').addEventListener('click', () => $('fileProject').click());
  $('fileProject').addEventListener('change', e => { if (e.target.files[0]) openProject(e.target.files[0]); e.target.value = ''; });
  $('btnSaveImg').addEventListener('click', () => { if (exported) download(exported.blob, exported.name); });
  $('btnSaveTxt').addEventListener('click', () => { if (exported) download(new Blob(['﻿' + exported.text], { type: 'text/plain;charset=utf-8' }), exported.txtName); });
  $('btnCopyTxt').addEventListener('click', () => {
    if (!exported) return;
    const fallback = () => { const r = document.createRange(); r.selectNodeContents($('expText')); const s = getSelection(); s.removeAllRanges(); s.addRange(r); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(exported.text).then(() => toast(t('toast.copied')), fallback); else fallback();
  });
  new ResizeObserver(refresh).observe(plot);
  window.addEventListener('beforeunload', saveLocal);
}

// ---------------------------------------------------------------- 启动
let savedLang = null, tourSeen = false;
try { savedLang = localStorage.getItem(STORE_LANG); tourSeen = localStorage.getItem(STORE_TOUR) === '1'; } catch (e) { /* 忽略 */ }
setLang(detectLang(savedLang));
// 网址开关: #fresh 不读上次的存档; #tour 打开教程; #notour 不自动弹教程; #touch / #mouse 强制触屏或鼠标说法 (可以组合, 如 #fresh,notour)
const FLAGS = HASH;
if (!FLAGS.has('fresh')) restore();
applyTexts();
try { R = new Renderer(glCanvas); } catch (e) { R = { ok: false }; console.error(e); }
if (R.ok) {
  R.onLost = () => setStatus(t('status.gpuLost'));
  R.onRestore = () => { reuploadAll(); };
}
// 分析过程的画面 (视频自动对齐时盖在舞台上); #nofx = 不要 (测试用)
const fx = FLAGS.has('nofx') ? null : createScanFx({ canvas: $('fx'), t, arcTable: baked, storeKey: STORE_FX, onChange: vis => { cls(plot, 'fx-on', vis); if (vis) { clearTimeout(toastTimer); $('toast').hidden = true; } refresh(); } });
const auto = createAuto({
  S, t, toast, refresh, save, setMode, scheduleGains, eraseFixed, fx, land,
  arcTable: baked,
  // 尊重用户预先锁定的太阳高度，以及其他照片已经采用的高度。
  sunFixed: g => (S.sun.locked || S.photos.some(p => p.placed && p.vg !== g) ? S.sun.alt : null),
  // 自动认出的太阳高度 (取到 0.1°: 正好落在预先算好的晕弧上)
  setSun: h => { S.sun.alt = clamp(Math.round(h * 10) / 10, -10, 90); S.sun.locked = true; S.sun.touched = true; guideCache.key = ''; requestArcs(); },
});
const video = createVideoTool({ t, addVideoFrames, toast, download });
const tour = createTour({
  S, t, cur, addSamples, place, setMode, setOpen, preset, doExport, refresh, setSun, requestArcs, closeDialogs,
  selectPhoto, exported: () => exported, isTouch: IS_TOUCH, isPhone, has,
  markSeen: () => { try { localStorage.setItem(STORE_TOUR, '1'); } catch (e) { /* 忽略 */ } },
});
bind();
buildChips();
requestArcs();
refresh();
if (!R.ok) toast(t('toast.noGL'), 12000);
else if (FLAGS.has('tour') || (!tourSeen && !FLAGS.has('notour'))) setTimeout(() => tour.open(0), 500);
// 自动测试 / 调试用的入口 (不是公开接口)
window.__stitch = { IS_TOUCH, isPhone, S, refresh, requestArcs, arcLines, get baked() { return baked; }, place, unplace, setMode, addSamples, addFiles, doExport, alignMapFor, panoMap, curMap, arcData, preset, exportDims, tour, video, auto, fx, get R() { return R; }, get exported() { return exported; } };
