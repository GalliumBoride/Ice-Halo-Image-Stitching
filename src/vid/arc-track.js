// 已定位的晕弧在不同帧里应当重合。只约束横跨弧线的方向，不假定弧上有可跟踪的固定点。
import { arcTemplates } from './arcfit.js';
import { pixFn } from './anchor.js';
import { D2R, R2D, clamp, dot, normz } from '../app/geom.js';
import { mul, mv, tr } from './rot.js';

const step = 0.25, side = 6, half = 17;
const angles = Array.from({ length: 2 * half + 1 }, (_, i) => {
  const t = (i - half) * step * D2R;
  return [Math.cos(t), Math.sin(t)];
});
const shift = (d, n, x, y) => [x * d[0] + y * n[0], x * d[1] + y * n[1], x * d[2] + y * n[2]];

// 在法线方向测亮带，红蓝差可增强蓝天背景上的彩色弧。过曝、掩膜和画面外不参与。
function value(rgb, k) {
  const r = rgb[3 * k], g = rgb[3 * k + 1], b = rgb[3 * k + 2], v = (r + 2 * g + b) / 4;
  return v > 40 && v < 246 ? v + 0.6 * (r - b) : NaN;
}

function ridge(B, rgb, pix, d, n) {
  const { w, h, skip } = B, xy = [];
  if (!pix(d, xy) || xy[0] < 0 || xy[0] >= w || xy[1] < 0 || xy[1] >= h) return null;
  const profile = new Float64Array(angles.length).fill(NaN);
  for (let i = 0; i < profile.length; i++) {
    const [x, y] = angles[i];
    if (!pix(shift(d, n, x, y), xy)) continue;
    const ix = Math.floor(xy[0] - 0.5), iy = Math.floor(xy[1] - 0.5);
    if (ix < 1 || iy < 1 || ix >= w - 1 || iy >= h - 1) continue;
    const k = iy * w + ix;
    if (skip && (skip[k] || skip[k + 1] || skip[k + w] || skip[k + w + 1])) continue;
    const fx = xy[0] - ix - 0.5, fy = xy[1] - iy - 0.5;
    profile[i] = (1 - fy) * ((1 - fx) * value(rgb, k) + fx * value(rgb, k + 1)) +
      fy * ((1 - fx) * value(rgb, k + w) + fx * value(rgb, k + w + 1));
  }
  const mean = i => (profile[i - 1] + 2 * profile[i] + profile[i + 1]) / 4;
  const contrast = i => mean(i) - (mean(i - side) + mean(i + side)) / 2;
  let peak = -1, best = 0;
  for (let i = side + 2; i < profile.length - side - 2; i++) {
    const b = contrast(i);
    if (!(b >= 3 && b >= contrast(i - 1) && b > contrast(i + 1))) continue;
    if (mean(i) < Math.max(mean(i - side), mean(i + side)) + 0.2 * b) continue;
    const score = Math.min(25, b) / (1 + ((i - half) * step / 2) ** 2);
    if (score > best) { peak = i; best = score; }
  }
  if (peak < 0) return null;
  const a = contrast(peak - 1), b = contrast(peak), c = contrast(peak + 1);
  const offset = step * (peak - half + (a - c) / (2 * (2 * b - a - c)));
  return { offset, contrast: b, v: normz(shift(d, n, Math.cos(offset * D2R), Math.sin(offset * D2R))) };
}

const median = a => a.sort((x, y) => x - y)[a.length >> 1];

// 一个模板点在不同帧上的亮峰未必处处落在理论线上。以重复观测的中位位置为准，
// 避免把色散、弧宽和太阳高度的共同偏差写入每帧的转动。
export async function arcObservations(B, cam, C, comp, shots, table) {
  const groups = new Map(), pix = pixFn(cam, B.w, B.h), observations = [];
  let last = performance.now();
  for (const s of shots) {
    if (!table || s.zen.how.rho !== 'arcs' || !s.zen.detail.arcFit?.accepted) continue;
    const h = s.zen.h, Wt = tr(s.W);
    if (!groups.has(h)) groups.set(h, arcTemplates(table, h).map(t => ({ ...t, bins: t.samples.map(() => []) })));
    const curves = groups.get(h).filter(t => s.zen.detail.arcFit.arcs.some(a => a.id === t.id));
    for (let k = 0; k < C.length; k++) {
      if (!C[k] || comp[k] !== s.comp) continue;
      if (performance.now() - last > 35) {
        await new Promise(resolve => setTimeout(resolve, 0));
        if (!B.live()) return null;
        last = performance.now();
      }
      const pose = mul(C[k], Wt), rgb = B.rgb(k);
      for (const { samples, bins } of curves) {
        const run = [];
        for (let i = 0; i < samples.length; i++) {
          const q = samples[i], m = ridge(B, rgb, pix, mv(pose, q.dir), mv(pose, q.normal));
          if (q.gap || !m || (run.length && Math.abs(m.offset - run[run.length - 1].offset) > 0.6)) run.length = 0;
          if (!m) continue;
          // 连续五个样点才形成一段，记录中心点以避开不稳定的端点。
          run.push(m);
          if (run.length >= 5) bins[i - 2].push({ ...run[run.length - 3], k, S: mv(Wt, samples[i - 2].normal) });
        }
      }
    }
  }
  for (const templates of groups.values()) for (const { id, bins } of templates) {
    for (let i = 0; i < bins.length; i++) {
      const bin = bins[i];
      if (bin.length < 4) continue;
      const center = median(bin.map(m => m.offset));
      const spread = median(bin.map(m => Math.abs(m.offset - center)));
      if (Math.abs(center) > 1.5 || spread > 0.6) continue;
      for (const { k, v, S, offset, contrast } of bin) {
        if (Math.abs(offset - center) > 1.5) continue;
        observations.push({ k, v, S, id, ang: Math.PI / 2 - center * D2R,
          sigma: D2R * (0.14 + 0.2 * spread + 0.6 / contrast), test: i % 3 === 1 });
      }
    }
  }
  // 对同一帧的密集观测限权，独立留出约三分之一的位置用于验收。
  const counts = new Map();
  for (const m of observations) if (!m.test) counts.set(m.k, (counts.get(m.k) || 0) + 1);
  return observations.filter(m => counts.get(m.k) >= 4).map(m => ({
    ...m, sigma: m.sigma * Math.sqrt(Math.max(1, counts.get(m.k) / 10)),
  }));
}

export function arcError(C, pts) {
  let sum = 0;
  for (const p of pts) sum += Math.abs(Math.acos(clamp(dot(p.v, mv(C[p.k], p.S)), -1, 1)) - p.ang);
  return pts.length ? sum * R2D / pts.length : null;
}
