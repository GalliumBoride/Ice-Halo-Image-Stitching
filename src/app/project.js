// 项目 v2. 与存档共用相机和放置记录。只有显式下载才展开原图坐标、天球方向和遮罩。
import { aeOf, basis, dirAE, fovOfScale, photoMap, photoPixel, unproject } from './geom.js';
import { angleDeg, mul, tr } from '../vid/rot.js';

// 当时的值单独保存。之后解锁太阳、换一组辅助线或按手动镜头重算时，不能回写旧记录。
export function guideSnapshot(S, guides, arcs, arcLines, labels) {
  const G = S.guides;
  const status = id => {
    const lines = arcLines(id);
    return !lines ? 'pending' : lines.length ? 'ready' : 'unavailable';
  };
  return {
    shown: G.show && !S.aids.peek, width: G.width, opacity: G.opacity, labels, radii: G.radii.slice(),
    on: guides.filter(([id]) => G.on[id]).map(([id]) => id),
    altVals: G.on.alt ? G.altVals.slice() : [], azVals: G.on.azl ? G.azVals.slice() : [],
    arcs: arcs.filter(([id]) => G.arcs[id]).map(([id]) => ({ id, status: status(id) })),
    custom: G.custom.filter(c => c.on !== false).map(c => ({
      mode: c.mode, path: c.path, complete: !!c.complete, status: status(c.id),
    })),
  };
}

export function cameraRecord(p) {
  const fov = fovOfScale(p.lens, p.scale);
  return { lens: p.lens, scale: p.scale, fov: Number.isFinite(fov) ? fov : null, az: p.az, el: p.el, roll: p.roll };
}

// 与「原图 + 辅助线」使用同样的尺寸和投影。鱼眼像圈外的角没有天球方向。
function skyOf(p) {
  const { width: w, height: h, sunAlt } = p, original = { ...p, w, h }, M = photoMap(original);
  const edge = n => {
    const fov = fovOfScale(p.lens, n / (2 * M.K));
    return Number.isFinite(fov) ? fov : null;
  };
  const cornersAzEl = [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => {
    const d = unproject(x, y, M);
    return d && aeOf(d);
  });
  const sky = {
    focalPx: M.K, horizontalFov: edge(w), verticalFov: edge(h), basis: M.B, cornersAzEl,
    sunPx: photoPixel(dirAE(0, sunAlt), original, M), zenithPx: photoPixel([0, 0, 1], original, M),
  };
  if (p.autoPose) {
    const rows = b => [...b.r, ...b.u, ...b.f];
    sky.rotationFromAutoDeg = angleDeg(mul(rows(M.B), tr(rows(basis(p.autoPose)))));
  }
  return sky;
}

export function photoRecord(p, sunAlt, full = false) {
  const record = {
    name: p.name, width: p.ow, height: p.oh, ...cameraRecord(p),
    placed: p.placed, visible: p.visible, ev: p.ev, sunAlt,
    frame: p.frame, observation: p.observation || undefined,
    placement: p.placed ? p.placement || { method: 'restored' } : { method: 'unplaced' },
    autoPose: p.autoPose,
  };
  if (full) {
    record.sky = p.placed ? skyOf(record) : null;
    if (p.masked && p.mask) record.mask = p.mask.canvas.toDataURL('image/png');
  }
  return record;
}

// 只摘取标量诊断，不保存解码图像、Worker、特征、逐像素天空图和整张配准图。
export function recordRegistration(g) {
  const v = g.video;
  if (!v) return;
  const counts = {};
  for (const l of g.links) counts[l.kind] = (counts[l.kind] || 0) + 1;
  v.registration = { lens: g.cam.lens, scale: g.cam.scale, links: counts, cutsAfter: g.cuts,
    pixelOffsets: g.offsets, pixelChecks: g.checks, fixedFraction: g.fixed };
  for (const p of g.photos) if (p.frame) p.frame.component = g.comp[p.vk];
  // 手动改视场会重新配准，仍保留第一次全自动估计及当时的分段。
  const a = g.auto;
  if (!a) return;
  const sizes = new Map();
  for (const c of g.comp) sizes.set(c, (sizes.get(c) || 0) + 1);
  const shots = [...sizes].map(([component, frames]) => {
    const shot = a.shots.find(s => s.comp === component);
    if (!shot) return { component, frames, sun: null, zenith: null };
    const { sun, zen, cover, ring, prior } = shot;
    return {
      component, frames, cover, balance: shot.balance,
      sun: { frames: sun.frames, score: sun.score, shift: sun.shift, ringRadius: sun.ringRadius, halo: sun.halo },
      sunPick: a.sunPick?.get(component) ?? null,
      ring: ring && { edge: ring.edge, spread: ring.spread, n: ring.n },
      zenith: { how: zen.how, confidence: zen.conf, sunAlt: zen.h, rho: zen.rho, flat: prior.flat, detail: zen.detail },
    };
  });
  v.automatic = {
    sunAlt: a.h, fixedSunAlt: g.hFixed, confidence: a.conf, registration: v.registration,
    calibration: a.calib, ringSeen: a.ringSeen, ringCal: a.ringCal, ringFix: a.ringFix,
    ringPose: a.ringPose, loopFix: a.loopFix, parhelicConstraints: a.phc, shots,
  };
  for (const p of g.photos) if (p.frame) p.frame.autoComponent = g.comp[p.vk];
}

export function referencedVideos(photos, videos) {
  const ids = new Set(photos.map(p => p?.frame?.videoId));
  return [...ids].map(id => videos.get(id)).filter(Boolean);
}

export function projectData(S, settings, guides, videos) {
  const photos = S.photos.map(p => photoRecord(p, S.sun.alt, true));
  const methods = {};
  for (const { placement } of photos) methods[placement.method] = (methods[placement.method] || 0) + 1;
  return {
    app: 'ice-halo-image-stitching', version: 2, saved: new Date().toISOString(),
    ...settings, sun: { alt: S.sun.alt, locked: S.sun.locked },
    analysis: {
      selectedGuides: guides, countsByMethod: methods,
      coordinates: {
        angles: 'degrees', az: '0 at sun azimuth, positive right', el: 'positive above horizon',
        roll: 'positive clockwise image rotation', worldXYZ: ['horizon toward sun azimuth', 'left', 'zenith'],
        basis: 'world unit vectors r = image right, u = image up, f = optical axis',
        pixels: 'original image, origin top left, x right, y down, center [width/2, height/2]', cornersAzEl: 'TL, TR, BR, BL',
        scale: 'half long edge / focalPx', frameIndex: 'zero-based within selection, independent of layer order',
      },
    },
    videos: referencedVideos(photos, videos), photos,
  };
}
