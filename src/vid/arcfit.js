// 没有可靠幻日环时，在以太阳为中心的天空图上匹配晕弧。只读图上的亮度，
// 不把界面上勾选的辅助线当作观测。角度单位均为度。
import { skyAt, zenithAt, SKY } from './anchor.js';
import { D2R, R2D, dirAE, cross, normz, dot } from '../app/geom.js';

// 画面边缘的太阳可能比幻日更暗。检查上切弧顶点和同高幻日是否共同指向唯一候选。
export function matchSunGroup(candidates, Zp, scores) {
  const ang = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) * R2D;
  const matches = [];
  for (const [i, b] of candidates.entries()) {
    if (b.frames < 3 || b.score < 0.4 * candidates[0].score || scores[i].r22.n < 3) continue;
    const z = ang(Zp, b.S);
    if (z > 98 || z < 40) continue;
    const apex = candidates.findIndex(u => u.frames >= 3 && Math.abs(ang(b.S, u.S) - 22.2) < 1.5 && ang(Zp, u.S) < z - 20);
    const parhelion = candidates.findIndex(d => d.frames >= 3 && Math.abs(ang(b.S, d.S) - 23) < 3 && Math.abs(ang(Zp, d.S) - z) < 5);
    if (apex >= 0 && parhelion >= 0) matches.push({ sun: i, apex, parhelion });
  }
  return matches.length === 1 ? matches[0] : null;
}

// 板晶的 90° 棱镜弧是等高度线，入射面 / 出射面的临界条件给出端点。
function plateArc(h, upper) {
  const b = 1.31 ** 2 - 1, v = Math.sin(h * D2R) ** 2 + (upper ? b : -b);
  if (v <= 0 || v >= 1) return [];
  const el = Math.asin(Math.sqrt(v)) * R2D;
  const end = Math.asin(Math.sqrt(b) / Math.cos(Math.min(el, h) * D2R)) * R2D;
  const line = [];
  for (let a = -end; a <= end; a += 0.25) line.push(...dirAE(a, el));
  return [line];
}

// 在太阳坐标系中，改变天顶绕日的角度 ρ 只需平移天空图的方位。
// 沿曲线约每 0.8° 取一点，两侧各偏离 2° 作背景。避开地景、22° 和 46° 圆晕。
export function arcTemplates(table, h) {
  const c = Math.cos(h * D2R), s = Math.sin(h * D2R);
  const polar = (x, y, z) => [Math.acos(Math.max(-1, Math.min(1, c * x + s * z))) * R2D, Math.atan2(-y, c * z - s * x) * R2D];
  const C = Math.cos(2 * D2R), S = Math.sin(2 * D2R);
  const out = [];
  for (const id of ['tangent', 'supralateral', 'infralateral', 'cza', 'cha']) {
    const lines = id === 'cza' || id === 'cha' ? plateArc(h, id === 'cza') : table.lines(id, h);
    const samples = [];
    for (const l of lines || []) {
      let last = -1, gap = true;
      for (let i = 3; i < l.length - 3; i += 3) {
        const x = l[i], y = l[i + 1], z = l[i + 2];
        if (last >= 0 && Math.hypot(x - l[last], y - l[last + 1], z - l[last + 2]) < 0.8 * D2R) continue;
        last = i;
        const [th, ph] = polar(x, y, z);
        if (z < 0.05 || th < 23.3 || Math.abs(th - 45.8) < 1.25) { gap = true; continue; }
        const n = normz(cross([x, y, z], [l[i + 3] - l[i - 3], l[i + 4] - l[i - 2], l[i + 5] - l[i - 1]]));
        const side = d => polar(C * x + d * n[0], C * y + d * n[1], C * z + d * n[2]);
        samples.push({ th, ph, a: side(S), b: side(-S), gap, dir: [x, y, z], normal: n });
        gap = false;
      }
    }
    if (samples.length >= 8) out.push({ id, samples });
  }
  return out;
}

// 圆晕的亮度与绕日方位无关。减去同一角距上的背景，免得把一段圆晕认成切弧。
function removeRings(M) {
  const v = new Float32Array(M.v.length), { nP, dT } = SKY;
  for (let t = 0; t < 80 / dT; t++) {
    const start = t * nP, row = [];
    for (let i = start; i < start + nP; i++) if (M.ok[i]) row.push(M.v[i]);
    if (!row.length) continue;
    const mid = row.sort((a, b) => a - b)[row.length >> 1];
    for (let i = start; i < start + nP; i++) v[i] = M.v[i] - mid;
  }
  return { ...M, v };
}

function measure(M, curves, rho) {
  let score = 0, support = 0, left = 0, right = 0;
  const arcs = [];
  for (const { id, samples } of curves) {
    let run = 0, points = 0, sum = 0, neg = 0, pos = 0, visible = 0, strength = 0;
    for (const q of samples) {
      if (q.gap) run = 0;
      const v = skyAt(M, q.th, q.ph + rho);
      if (!(v > 0.6)) { run = 0; if (Number.isFinite(v)) visible++; continue; }
      const a = skyAt(M, q.a[0], q.a[1] + rho), b = skyAt(M, q.b[0], q.b[1] + rho);
      const ridge = Math.min(v, v - Math.max(a, b));
      visible++;
      if (!(ridge > 0.55)) { run = 0; continue; }
      if (!run) strength = 0;
      strength += Math.min(ridge, 4);
      if (++run < 4) continue;
      const n = run === 4 ? 4 : 1;
      points += n; sum += strength; strength = 0;
      if (q.ph < -3) neg += n;
      if (q.ph > 3) pos += n;
    }
    // 同一条弧的两翼都要看得见，防止把两段无关的云边拼成一个解。
    if (points < 12 || points < 0.22 * visible || Math.min(neg, pos) < 5) continue;
    arcs.push({ id, points, visible, contrast: sum / points });
    score += sum / Math.sqrt(visible + 12);
    left += neg; right += pos; support += points;
  }
  return { score, support, left, right, arcs };
}

/** 只在弧形、两翼和太阳高度共同指向一个解时采用。固定的高度优先。 */
export function refineWithArcs(M, prior, zen, table, hFixed = null) {
  if (!table || !(M.cover > 0.01) || (hFixed != null && (hFixed < 0 || hFixed > 80))) return zen;
  // 低太阳时地平线和屋顶也可能像一小段幻日环。长而连续的幻日环始终优先。
  const pc = zen.how.rho === 'parhelic' && zen.detail.parhelic;
  if (pc && (pc.support >= 70 || (pc.h >= 12 && zen.conf >= 0.7))) return zen;
  const sky = removeRings(M), trials = [];
  const h0 = zen.detail.h0, range = prior.flat >= 0.5 ? 15 : 35;
  const lo = hFixed ?? Math.max(1, Math.floor(h0 - range)), hi = hFixed ?? Math.min(80, Math.ceil(h0 + range));
  let best = null;
  const scan = (h, min, max, step) => {
    const curves = arcTemplates(table, h);
    for (let rho = min; rho <= max + 1e-6; rho += step) {
      const m = measure(sky, curves, rho);
      if (!m.score) continue;
      const result = { h, rho, ...m };
      trials.push(result);
      if (!best || m.score > best.score) best = result;
    }
  };
  for (let h = lo; h <= hi; h++) scan(h, -25, 25, 1);
  if (!best) return zen;
  const peak = best;
  for (let k = -5; k <= 5; k++) {
    const h = peak.h + k * 0.2;
    if (h >= lo && h <= hi) scan(h, peak.rho - 1, peak.rho + 1, 0.2);
  }
  let rival = 0;
  for (const r of trials) if (Math.hypot(r.h - best.h, (r.rho - best.rho) * Math.cos(best.h * D2R)) >= 4)
    rival = Math.max(rival, r.score / best.score);
  const edge = Math.abs(best.rho) >= 25 || (hFixed == null && (best.h <= lo || best.h >= hi));
  const corroborated = best.arcs.length >= 2 && best.support >= 50 && best.score >= 14 && rival < 0.55;
  const accepted = !edge && best.score >= 6 && best.support >= 24 && Math.min(best.left, best.right) >= 7 && rival < 0.75 && (!pc || corroborated);
  const detail = { ...zen.detail, arcFit: { ...best, rival, accepted } };
  if (!accepted) return { ...zen, detail };
  const { h, rho } = best;
  return { h, rho, Z: zenithAt(M, rho, 90 - h), how: { rho: 'arcs', h: hFixed == null ? 'arcs' : 'given' },
    conf: corroborated ? 0.8 : 0.65, detail };
}
