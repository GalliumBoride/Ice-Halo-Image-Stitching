// 视频自动对齐自检: 一片合成的天空 (太阳、22° 晕、幻日环、云、地面), 相机扫过去拍成两个镜头 (中间一刀剪辑),
// 画面上有一块固定不动的台标. 每帧的真实朝向已知 → 走一遍网页里的整条流程, 与真值比.
//   node tools/test-vid.mjs            (BIG=1: 按网页里的 640 宽帧跑; RING=0: 全自动那一步不用 22° 晕定视场、约束朝向, 作对照;
//                                        DECOY=0: 不放那个假太阳; SUNPICK=0: 太阳只按亮斑定, 不看身边有没有晕 — 这时应当认错)
import { makeMap, unproject, basis, camFromBasis, aeOf, dirAE, R2D, D2R } from '../src/app/geom.js';
import { features, staticMask } from '../src/vid/feat.js';
import { registerRobust, register } from '../src/vid/register.js';
import { solvePoses } from '../src/vid/graph.js';
import { fovShortDeg, chainOf, longPairs, assemble, accepted } from '../src/vid/plan.js';
import { I3, mul, tr, angleDeg } from '../src/vid/rot.js';
import { computeMatch } from '../src/app/gains.js';
import { autoAlign, worldPose } from '../src/vid/pilot.js';
import { localBackend } from '../src/vid/local.js';

let bad = 0;
const check = (name, ok, text) => { if (!ok) bad++; console.log(`${ok ? 'ok ' : 'BAD'} ${name}: ${text}`); };
let seed = 11;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

// ---------------------------------------------------------------- 合成天空
// 默认用 320 × 176 的小帧 (快). 网页里的配准帧是 640 宽: BIG=1 node tools/test-vid.mjs 按那个尺寸跑 (约一分钟).
//   门槛按像素大小给: 带通滤波是在画面上做的 (σ 固定为若干像素), 线性投影下它在天球上略微歪向画面中心,
//   造成的偏差 ∝ (σ / 焦距)², 小帧上是 640 帧的 4 倍 — 320 帧转 172° 后约 0.35°, 640 帧约 0.1°.
const BIG = !!process.env.BIG, W = BIG ? 640 : 320, H = BIG ? 352 : 176, PX = 90 / W;      // PX = 画面中心一个像素是多少度
const CAM = { lens: 'linear', scale: 1.0 };                                // 长边视场 90°
const SUN = dirAE(0, 20);
// 一个比太阳还大、还常被拍到的过曝圆斑 (像路灯、窗户或雪地的反光), 固定在天上 — 只看亮斑会把它当成太阳. DECOY=0 不放
const DECOY = process.env.DECOY === '0' ? null : dirAE(28, 9);
const waves = Array.from({ length: 24 }, (_, i) => {
  const f = 6 + 34 * rnd(), a = rnd() * 2 * Math.PI, b = Math.acos(2 * rnd() - 1);
  return { k: [f * Math.sin(b) * Math.cos(a), f * Math.sin(b) * Math.sin(a), f * Math.cos(b)], ph: rnd() * 6.283, amp: (i < 12 ? 0.05 : 0.03) * (0.5 + rnd()) };          // 合起来标准差约 0.15
});
function sky(d) {
  const [az, el] = aeOf(d), th = Math.acos(Math.max(-1, Math.min(1, d[0] * SUN[0] + d[1] * SUN[1] + d[2] * SUN[2]))) * R2D;
  let tex = 0;
  for (const w of waves) tex += w.amp * Math.sin(w.k[0] * d[0] + w.k[1] * d[1] + w.k[2] * d[2] + w.ph);
  if (el < -3 + 2 * Math.sin(az * D2R * 5)) {                              // 地面: 雪 + 石头
    const g = 0.45 + 1.1 * tex;
    return [g * 0.95, g * 0.97, g * 1.0];
  }
  const dd = DECOY ? Math.acos(Math.max(-1, Math.min(1, d[0] * DECOY[0] + d[1] * DECOY[1] + d[2] * DECOY[2]))) * R2D : 180;
  if (dd < 4) return [2.5, 2.5, 2.5];
  let r = 0.20 + 0.08 * Math.cos(el * D2R) + 0.4 * Math.exp(-dd / 1.5), g = 0.30 + 0.08 * Math.cos(el * D2R) + 0.4 * Math.exp(-dd / 1.5), b = 0.48 + 0.4 * Math.exp(-dd / 1.5);
  // 22° 晕照真的样子画: 亮度升得最陡处在绿光的最小偏向角附近 (21.9°), 峰在 22.3°, 外侧拖着长尾巴; 内缘偏红 (红光 21.6°).
  // (全自动那一步拿这条内缘当尺子定镜头的视场. 它量的是带通滤波后的画面, 读数比亮度本身最陡处靠里约 0.2° —
  //  anchor.js 的 RING_EDGE = 21.7° 是在真实视频上对出来的读数; 这里的晕按物理位置画, 所以也顺带检验这个数.)
  const glow = 0.9 * Math.exp(-th / 6), ring = th < 22.3 ? Math.exp(-((th - 22.3) ** 2) / (2 * 0.4 ** 2)) : Math.exp(-(th - 22.3) / 3);
  const red = Math.exp(-((th - 21.6) ** 2) / (2 * 0.3 ** 2)), pc = 0.22 * Math.exp(-((el - 20) ** 2) / (2 * 0.5 ** 2));
  const cl = 0.3 * tex;                                                    // 云: 淡淡的明暗
  r += glow + 0.12 * ring + 0.08 * red + 0.6 * pc + cl; g += glow + 0.12 * ring + 0.6 * pc + cl; b += glow + 0.13 * ring - 0.03 * red + 0.6 * pc + cl;
  return [r, g, b];
}
const toByte = v => { v = Math.max(0, Math.min(1, v)); return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)); };
const LOGO = { x0: W * 18 / 320, y0: H * 12 / 176, x1: W * 92 / 320, y1: H * 40 / 176 }, LS = W / 320;
/** 相机 cam → 一帧 RGB. gain / tint: 这一帧的曝光和偏色 (模拟自动曝光、自动白平衡) */
function render(cam, gain = 1, tint = [1, 1, 1]) {
  const M = makeMap(CAM.lens, cam, W / 2, H / 2, (W / 2) / CAM.scale), rgb = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const c = sky(unproject(x + 0.5, y + 0.5, M)), n = (rnd() - 0.5) * 0.012, o = 3 * (y * W + x);
    rgb[o] = toByte(c[0] * gain * tint[0] + n); rgb[o + 1] = toByte(c[1] * gain * tint[1] + n); rgb[o + 2] = toByte(c[2] * gain * tint[2] + n);
    if (x >= LOGO.x0 && x < LOGO.x1 && y >= LOGO.y0 && y < LOGO.y1) {      // 台标: 红底白字
      const on = (((x - LOGO.x0) / LS) >> 2) % 3 === 0 && Math.floor((y - LOGO.y0) / LS) % 9 > 2;
      rgb[o] = on ? 245 : 190; rgb[o + 1] = on ? 245 : 20; rgb[o + 2] = on ? 245 : 30;
    }
  }
  return rgb;
}
const matOf = cam => { const B = basis(cam); return [...B.r, ...B.u, ...B.f]; };

// 两个镜头: ① 44 帧, 从太阳左边扫到背后; ② 24 帧, 从另一个方向接着扫 (剪辑)
const cams = [], gainsTrue = [], tintsTrue = [];
for (let i = 0; i < 44; i++) cams.push({ az: -20 + 4 * i, el: 14 + 8 * Math.sin(i / 7), roll: 4 * Math.sin(i / 5) });
for (let i = 0; i < 24; i++) cams.push({ az: 205 + 3.5 * i, el: 22 - 6 * Math.sin(i / 6), roll: -3 + 3 * Math.cos(i / 4) });
const N = cams.length, CUT = 43;
for (let i = 0; i < N; i++) { gainsTrue.push(1 + 0.25 * Math.sin(i / 9)); const s = 0.10 * Math.sin(i / 6); tintsTrue.push([1 + s, 1, 1 - s]); }
let t0 = Date.now();
const frames = cams.map((c, i) => render(c, gainsTrue[i], tintsTrue[i])), truth = cams.map(matOf);
console.log(`rendered ${N} frames of ${W} × ${H} in ${Date.now() - t0} ms (one pixel = ${PX.toFixed(2)}° at the centre)`);

// ---------------------------------------------------------------- ① 固定的台标
const skip = staticMask(frames.filter((_, i) => i % 2 === 0), W, H);
{
  let inBox = 0, box = 0, out = 0;
  if (skip) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const m = skip[y * W + x], b = x >= LOGO.x0 && x < LOGO.x1 && y >= LOGO.y0 && y < LOGO.y1;
    if (b) { box++; inBox += m; } else out += m;
  }
  check('static logo found', !!skip && inBox / box > 0.97 && out / (W * H) < 0.06, skip ? `${(100 * inBox / box).toFixed(1)}% of the logo masked, ${(100 * out / (W * H)).toFixed(1)}% of the frame masked outside it` : 'no mask');
}

// ---------------------------------------------------------------- ② 相邻帧 → 远距离 → 约束
t0 = Date.now();
const F = frames.map(f => features(f, W, H, skip));
const tFeat = Date.now() - t0; t0 = Date.now();
const adj = [];
for (let i = 0; i < N - 1; i++) {
  const inits = [I3()];
  if (i > 0 && adj[i - 1]) inits.push(adj[i - 1].R);
  adj.push(registerRobust(F[i], F[i + 1], CAM, inits));
}
const tAdj = Date.now() - t0; t0 = Date.now();
const relTruth = (a, b) => mul(truth[b], tr(truth[a]));
{
  const e = [];
  for (let i = 0; i < N - 1; i++) if (i !== CUT && adj[i]) e.push(angleDeg(mul(adj[i].R, tr(relTruth(i, i + 1)))));
  e.sort((a, b) => a - b);
  check('adjacent frames', e.length === N - 2 && e[e.length >> 1] < 0.25 * PX && e[e.length - 1] < 1.2 * PX, `median ${e[e.length >> 1].toFixed(3)}°, max ${e[e.length - 1].toFixed(3)}° over ${e.length} pairs`);
  check('the cut does not register', !accepted(adj[CUT], 0.9), `correlation ${adj[CUT] ? adj[CUT].c1.toFixed(2) : 'none'} across the cut`);
}
const fovS = fovShortDeg(CAM, W, H), chain = chainOf(adj), long = longPairs(N, chain, fovS);
for (const l of long) { l.res = l.shaky ? registerRobust(F[l.a], F[l.b], CAM, [l.R0]) : register(F[l.a], F[l.b], CAM, l.R0); if (!l.shaky && !accepted(l.res)) l.res = registerRobust(F[l.a], F[l.b], CAM, [l.R0]); }
const tLong = Date.now() - t0;
{
  const e = [];
  for (const l of long) if (accepted(l.res) && (l.a > CUT) === (l.b > CUT)) e.push(angleDeg(mul(l.res.R, tr(relTruth(l.a, l.b)))));
  e.sort((a, b) => a - b);
  check('long-baseline pairs', e.length > N && e[e.length >> 1] < 0.5 * PX && e[e.length - 1] < 2.5 * PX, `median ${e[e.length >> 1].toFixed(3)}°, max ${e[e.length - 1].toFixed(3)}° over ${e.length} pairs`);
}
const A = assemble(N, adj, long, fovS);
check('cut detected', A.cuts.length === 1 && A.cuts[0] === CUT && !A.links.some(l => (l.a > CUT) !== (l.b > CUT)), `breaks after frames ${JSON.stringify(A.cuts)} (expect [${CUT}]); ${A.links.length} constraints`);
console.log(`   features ${tFeat} ms, adjacent ${tAdj} ms, long ${tLong} ms (${long.length} pairs)`);

// ---------------------------------------------------------------- ③ 一个锚点 → 第一个镜头; 再一个 → 第二个镜头
const errOf = (C, i) => angleDeg(mul(C, tr(truth[i])));
{
  const sol = solvePoses(N, A.links, new Map([[0, truth[0]]]));
  const e = [];
  for (let i = 1; i <= CUT; i++) e.push(sol.C[i] ? errOf(sol.C[i], i) : 99);
  e.sort((a, b) => a - b);
  check('shot 1 from one fitted frame', e[e.length >> 1] < 1.6 * PX && e[e.length - 1] < 2.2 * PX, `median ${e[e.length >> 1].toFixed(3)}°, max ${e[e.length - 1].toFixed(3)}° after turning ${4 * CUT}°`);
  check('shot 2 left alone', sol.C.slice(CUT + 1).every(c => c === null), `${sol.C.slice(CUT + 1).filter(Boolean).length} frames of the other shot placed (expect 0)`);
  const sol2 = solvePoses(N, A.links, new Map([[0, truth[0]], [50, truth[50]]]));
  const e2 = [];
  for (let i = CUT + 1; i < N; i++) if (i !== 50) e2.push(sol2.C[i] ? errOf(sol2.C[i], i) : 99);
  e2.sort((a, b) => a - b);
  check('shot 2 from a second fitted frame', e2[e2.length >> 1] < 1.6 * PX && e2[e2.length - 1] < 2.2 * PX, `median ${e2[e2.length >> 1].toFixed(3)}°, max ${e2[e2.length - 1].toFixed(3)}°`);
  // 解出来的矩阵 → 网页里的相机 (方位、仰角、旋转)
  let worst = 0;
  for (let i = 0; i < N; i++) { const C = sol2.C[i]; if (!C) { worst = 99; continue; } const c = camFromBasis({ az: 0, el: 0, roll: 0 }, C.slice(0, 3), C.slice(3, 6), C.slice(6, 9)); worst = Math.max(worst, angleDeg(mul(matOf(c), tr(C)))); }
  check('matrix → azimuth / elevation / rotation', worst < 1e-6, `worst round trip ${worst.toExponential(1)}°`);
}

// ---------------------------------------------------------------- ④ 曝光和白平衡匹配
{
  const lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const idx = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20];
  const photos = idx.map(i => {
    const n = W * H, r = new Float32Array(n), g = new Float32Array(n), b = new Float32Array(n), data = new Float32Array(n), f = frames[i];
    for (let k = 0; k < n; k++) { r[k] = lin(f[3 * k]); g[k] = lin(f[3 * k + 1]); b[k] = lin(f[3 * k + 2]); data[k] = 0.2126 * r[k] + 0.7152 * g[k] + 0.0722 * b[k]; }
    return { w: W, h: H, lens: CAM.lens, scale: CAM.scale, ...cams[i], lum: { w: W, h: H, data, r, g, b } };
  });
  const m = computeMatch(photos);
  // 校正后各帧应当一致: 增益 × 真实曝光 ≈ 常数; 白平衡 × 真实偏色 ≈ 常数 (红蓝比)
  const eg = idx.map((i, k) => m.gains[k] * gainsTrue[i]), rb = idx.map((i, k) => (m.tints[k][0] * tintsTrue[i][0]) / (m.tints[k][2] * tintsTrue[i][2]));
  const spread = a => Math.max(...a) / Math.min(...a) - 1, before = spread(idx.map(i => gainsTrue[i])), rbBefore = spread(idx.map(i => tintsTrue[i][0] / tintsTrue[i][2]));
  check('exposure matched', spread(eg) < 0.4 * before, `brightness spread ${(100 * before).toFixed(0)}% → ${(100 * spread(eg)).toFixed(0)}%`);
  check('white balance matched', spread(rb) < 0.4 * rbBefore, `red/blue spread ${(100 * rbBefore).toFixed(0)}% → ${(100 * spread(rb)).toFixed(0)}%`);
}

// ── 全自动: 不给镜头, 也不给任何一帧的朝向 ──
//   第一个镜头拍到了太阳 → 应该自己定出视场、太阳高度 (真值 20°) 和每帧的朝向; 第二个镜头没拍到太阳 → 应该留着不放.
{
  t0 = Date.now();
  const res = await autoAlign(localBackend(frames, W, H, skip), { ring: process.env.RING !== '0', halo: process.env.SUNPICK !== '0' });      // RING=0: 不拿 22° 晕当尺子 (对照)
  console.log(`fully automatic: ${Date.now() - t0} ms; self-calibrated ${res.calib.lens} × ${res.calib.scale.toFixed(4)} (sharpness ${res.calib.sharp.toFixed(3)})` + (res.loopFix ? `, loops × ${res.loopFix.kappa.toFixed(4)}` : '') + (res.ringFix ? `, 22° ring × ${res.ringFix.factor.toFixed(4)}` : '') + (res.ringSeen ? `; 22° halo as a ruler says ${res.ringSeen.lens} × ${res.ringSeen.scale.toFixed(4)} (±${res.ringSeen.rms.toFixed(3)}° over ${res.ringSeen.frames} frames) — ${res.ringCal ? 'used instead' : 'agrees, lens kept'}` : '; no clear 22° halo to check the lens with') + (res.ringPose ? `; halo constraints on ${res.ringPose.frames} frames, moved median ${res.ringPose.moved.toFixed(3)}°` : ''));
  check('auto: lens found', res.cam.lens === CAM.lens && Math.abs(res.cam.scale / CAM.scale - 1) < 0.03, `${res.cam.lens}, scale ${res.cam.scale.toFixed(4)} (truth ${CAM.lens} ${CAM.scale.toFixed(4)}: ${(100 * (res.cam.scale / CAM.scale - 1)).toFixed(2)}% off)`);
  // 22° 晕这把尺子自己量到的视场 (合成天空里转动定的本来就准, 所以它只是印证, 不会被采用)
  check('auto: the 22° halo as a ruler', process.env.RING === '0' || (!!res.ringSeen && Math.abs(res.ringSeen.scale / CAM.scale - 1) < 0.008 && !res.ringCal && !!res.ringPose), process.env.RING === '0' ? 'switched off' : res.ringSeen ? `${res.ringSeen.lens} × ${res.ringSeen.scale.toFixed(4)} (${(100 * (res.ringSeen.scale / CAM.scale - 1)).toFixed(2)}% off the truth), ${res.ringCal ? 'used' : 'agrees with the motion value, which is kept'}; ${res.ringPose ? res.ringPose.frames + ' frames held to their own halo' : 'no frame held to its halo'}` : 'no halo found');
  if (DECOY && process.env.SUNPICK !== '0') {
    const sp = res.sunPick && res.sunPick.get(res.comp[0]);
    check('auto: the sun told apart from a brighter spot by its halo', !!sp && sp.byHalo && sp.pick !== 0, sp ? `candidate ${sp.pick + 1} of ${sp.scores.length} picked (the brightest was candidate 1); 22° halo edge in ${sp.scores.map(q => q.n22 + '/' + q.of22).join(', ')} directions, 46° in ${sp.scores.map(q => q.n46 + '/' + q.of46).join(', ')}; bright spots seen in ${sp.scores.map(q => q.frames + ' frames (' + q.blob.toFixed(0) + ')').join(', ')}` : 'only one candidate');
  }
  const s1 = res.shots.find(s => s.comp === res.comp[0]);
  check('auto: sun found in shot 1 only', res.shots.length === 1 && !!s1, `${res.shots.length} shot(s) located; shot 1 ${s1 ? 'located, sun seen in ' + s1.sun.frames + ' frames' + (s1.sun.shift != null ? ', moved ' + s1.sun.shift.toFixed(2) + '° to the centre of the 22° ring' : '') : 'not located'}`);
  if (s1) {
    check('auto: sun height', Math.abs(res.h - 20) < 0.5, `${res.h.toFixed(2)}° (truth 20°), zenith from ${s1.zen.how.rho} / ${s1.zen.how.h}, confidence ${s1.zen.conf.toFixed(2)}`);
    const e = [];
    for (let k = 0; k <= CUT; k++) { const C = worldPose(res, k); if (C) e.push(errOf(C, k)); }
    e.sort((a, b) => a - b);
    check('auto: shot 1 placed on the sky', e.length === CUT + 1 && e[e.length >> 1] < 1.0 && e[e.length - 1] < 2.5, `${e.length} frames, error median ${e[e.length >> 1].toFixed(3)}°, max ${e[e.length - 1].toFixed(3)}° (turning ${(4 * CUT)}°)`);
  }
  let other = 0; for (let k = CUT + 1; k < N; k++) if (worldPose(res, k)) other++;
  check('auto: shot 2 (no sun) left for a hand fit', other === 0, `${other} frames of the other shot placed (expect 0)`);
}

console.log(bad ? `\n${bad} video check(s) FAILED` : '\nall video checks passed');
process.exit(bad ? 1 : 0);
