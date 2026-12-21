// 水平柱晶 Greenler (3-1-5-6-7-3) / Tränkle (3-1-5-7) 的全反射临界边界。
// J=0 在这里主要映到反日点与对日点，不能用它描出弥散弧。
import { BETA, Chain3, valid3 } from './engine/lp.js';

export function diffuseEdges(P, om, sun, n, family) {
  const deg = Math.PI / 180, h = sun * deg, ch = Math.cos(h), sh = Math.sin(h);
  const k = Math.sqrt(n * n - 1), zeta = Math.PI / 2;
  const side = P.faces.filter(f => f >= 3), beta = BETA[side[0]];
  const sign = Math.sign(Math.sin(BETA[side[1]] - beta)), end = P.faces.includes(1) ? -1 : 1;
  const both = family === 'greenler', lines = [];
  // d 为太阳沿 c 轴的分量。其垂直分量长 r，x 是该分量沿入射面切向的投影。
  // 以实际光路逐点验算，保留连续合法段。包括临界交点，避免把两段隔空连起来。
  function point(a, phi) {
    const roll = Math.atan2(sh, -ch * Math.sin(a)) - beta - phi;
    const c = Chain3(a, roll, om, zeta, P);
    return valid3(c, 1e-8) ? [c.Dx, c.Dy, c.Dz] : null;
  }
  function arc(lo, hi, at) {
    const steps = Math.max(1, Math.ceil(Math.abs(hi - lo) / (0.06 * deg)));
    let line = [];
    const flush = () => { if (line.length >= 6) lines.push(line); line = []; };
    for (let i = 0; i <= steps; i++) {
      const v = at(lo + (hi - lo) * i / steps);
      if (v) line.push(...v); else flush();
    }
    flush();
  }
  // 柱面全反射临界方程 √(k²+r²−x²) ± √3 x = 2k，取满足入射条件的根。
  const limit = r => (Math.sqrt(3) * k - r) / 2;
  for (const hand of [-1, 1]) {
    if (k <= ch + 1e-12) {
      // 基面临界 |d| = k。两支是过反日点的两个小圆的一部分，须再按柱面截断。
      const a = hand * Math.acos(end * Math.min(1, k / ch)), r = Math.sqrt(Math.max(0, 1 - k * k));
      const t = Math.min(limit(r), r), other = both ? t : Math.min(r, Math.hypot(k, r) / 2);
      if (r > 0 && t + other > 0) arc(-Math.asin(t / r), Math.asin(other / r), phi => point(a, sign * phi));
    }
    // 柱面临界。Greenler 的第一、三次柱面反射等价，第二次反射给另一支。
    const maxD = Math.min(k, ch, Math.sqrt(Math.max(0, 1 - k * k / 3)));
    if (maxD <= 1e-10) continue;
    const a1 = Math.acos(end * maxD / ch);
    for (const s of (both ? [-sign, sign] : [-sign])) {
      arc(Math.PI / 2, a1, a => {
        const r = Math.hypot(sh, ch * Math.sin(a));
        return point(hand * a, s * Math.asin(Math.min(1, limit(r) / r)));
      });
    }
  }
  return lines;
}
