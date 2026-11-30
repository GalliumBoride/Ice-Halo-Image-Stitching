// 读 JPEG 里的 EXIF: 等效焦距 (定视场初值)、拍摄时间与 GPS (算太阳高度)、相机型号. 读不到的项为 null.

export function readExif(buf) {
  const out = { f35: null, focal: null, make: null, model: null, time: null, offset: null, lat: null, lon: null, gpsUtc: null };
  try {
    const v = new DataView(buf);
    if (v.byteLength < 12 || v.getUint16(0) !== 0xFFD8) return out;
    let o = 2;
    while (o + 4 < v.byteLength) {
      const marker = v.getUint16(o), len = v.getUint16(o + 2);
      if ((marker & 0xFF00) !== 0xFF00) break;
      if (marker === 0xFFE1 && v.getUint32(o + 4) === 0x45786966) { parseTiff(v, o + 10, out); break; }
      if (marker === 0xFFDA) break;
      o += 2 + len;
    }
  } catch (e) { /* 残缺的 EXIF: 能读多少算多少 */ }
  return out;
}

const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];

function parseTiff(v, t, out) {
  const le = v.getUint16(t) === 0x4949;
  const u16 = p => v.getUint16(p, le), u32 = p => v.getUint32(p, le);
  const str = (p, n) => { let s = ''; for (let i = 0; i < n; i++) { const c = v.getUint8(p + i); if (!c) break; s += String.fromCharCode(c); } return s.trim(); };
  const rat = p => { const d = u32(p + 4); return d ? u32(p) / d : NaN; };
  const each = (ifd, cb) => {
    const n = u16(ifd);
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + 12 * i, tag = u16(e), type = u16(e + 2), count = u32(e + 4);
      const size = (TYPE_SIZE[type] || 1) * count;
      cb(tag, type, count, size > 4 ? t + u32(e + 8) : e + 8);
    }
  };
  let exifIfd = 0, gpsIfd = 0;
  each(t + u32(t + 4), (tag, type, count, p) => {
    if (tag === 0x010F) out.make = str(p, count);
    else if (tag === 0x0110) out.model = str(p, count);
    else if (tag === 0x8769) exifIfd = t + u32(p);
    else if (tag === 0x8825) gpsIfd = t + u32(p);
  });
  if (exifIfd) each(exifIfd, (tag, type, count, p) => {
    if (tag === 0x9003) out.time = str(p, count);
    else if (tag === 0x9011) out.offset = str(p, count);
    else if (tag === 0x920A) out.focal = rat(p);
    else if (tag === 0xA405) { const f = type === 3 ? u16(p) : u32(p); if (f > 0) out.f35 = f; }
  });
  if (gpsIfd) {
    let latRef = 'N', lonRef = 'E', lat = null, lon = null, hms = null, date = null;
    const dms = p => rat(p) + rat(p + 8) / 60 + rat(p + 16) / 3600;
    each(gpsIfd, (tag, type, count, p) => {
      if (tag === 1) latRef = str(p, count);
      else if (tag === 2 && count === 3) lat = dms(p);
      else if (tag === 3) lonRef = str(p, count);
      else if (tag === 4 && count === 3) lon = dms(p);
      else if (tag === 7 && count === 3) hms = [rat(p), rat(p + 8), rat(p + 16)];
      else if (tag === 29) date = str(p, count);
    });
    if (Number.isFinite(lat) && Number.isFinite(lon) && (lat !== 0 || lon !== 0)) { out.lat = latRef === 'S' ? -lat : lat; out.lon = lonRef === 'W' ? -lon : lon; }
    const m = date && /^(\d{4}):(\d{2}):(\d{2})/.exec(date);
    if (m && hms && hms.every(Number.isFinite)) out.gpsUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], hms[0], hms[1], 0) + Math.round(hms[2] * 1000);
  }
}

/** 拍摄时刻 (UTC 毫秒): 优先用相机时间 + 时区偏移, 没有偏移时用 GPS 的 UTC 时间. 都没有 → null */
export function exifUtc(x) {
  const m = x.time && /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(x.time);
  const z = x.offset && /^([+-])(\d{2}):(\d{2})/.exec(x.offset);
  if (m && z) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - (z[1] === '-' ? -1 : 1) * (+z[2] * 60 + +z[3]) * 60000;
  return x.gpsUtc;
}

/**
 * 太阳的视高度 (度, 含大气折射) 与方位 (从北顺时针). NOAA 太阳位置算法, 精度约 0.01°.
 * utcMs: UTC 毫秒; lat / lon: 度 (北纬、东经为正).
 */
export function sunPosition(utcMs, lat, lon) {
  const rad = Math.PI / 180, sin = x => Math.sin(x * rad), cos = x => Math.cos(x * rad), tan = x => Math.tan(x * rad);
  const jd = utcMs / 86400000 + 2440587.5, T = (jd - 2451545) / 36525;
  const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = sin(M) * (1.914602 - T * (0.004817 + 0.000014 * T)) + sin(2 * M) * (0.019993 - 0.000101 * T) + sin(3 * M) * 0.000289;
  const omega = 125.04 - 1934.136 * T, lambda = L0 + C - 0.00569 - 0.00478 * sin(omega);
  const eps = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60 + 0.00256 * cos(omega);
  const decl = Math.asin(sin(eps) * sin(lambda)) / rad;
  const y = tan(eps / 2) * tan(eps / 2);
  const eqTime = 4 / rad * (y * sin(2 * L0) - 2 * e * sin(M) + 4 * e * y * sin(M) * cos(2 * L0) - 0.5 * y * y * sin(4 * L0) - 1.25 * e * e * sin(2 * M));
  const dayMin = ((utcMs % 86400000) + 86400000) % 86400000 / 60000;
  const tst = (((dayMin + eqTime + 4 * lon) % 1440) + 1440) % 1440;
  const ha = tst / 4 - 180;
  const cosZen = Math.max(-1, Math.min(1, sin(lat) * sin(decl) + cos(lat) * cos(decl) * cos(ha)));
  const el = 90 - Math.acos(cosZen) / rad;
  let refr = 0;                                   // 角秒
  if (el <= 85) {
    const te = tan(el);
    if (el > 5) refr = 58.1 / te - 0.07 / (te * te * te) + 0.000086 / (te * te * te * te * te);
    else if (el > -0.575) refr = 1735 + el * (-518.2 + el * (103.4 + el * (-12.79 + el * 0.711)));
    else refr = -20.774 / te;
  }
  const az = (Math.atan2(sin(ha), cos(ha) * sin(lat) - tan(decl) * cos(lat)) / rad + 180 + 360) % 360;
  return { elevation: el + refr / 3600, azimuth: az };
}
