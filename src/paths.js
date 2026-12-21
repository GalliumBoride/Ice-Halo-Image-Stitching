// UI 和 Worker 共用。13–18 和 23–28 是锥面，已存在的单面写法不能拆开。
export function parsePath(s) {
  const text = String(s ?? '').normalize('NFKC').trim();
  const face = x => x >= 1 && x <= 8 || x >= 13 && x <= 18 || x >= 23 && x <= 28;
  const tokens = /^[1-8]+$/.test(text) && !face(Number(text)) ? [...text] : text.split(/[-‐‑–—−→,\s]+/);
  if (tokens.length > 12 || !tokens.every(x => /^\d{1,2}$/.test(x) && face(Number(x)))) return null;
  return tokens.map(Number);
}

// 水平柱晶的等价光路。基面反射与柱面反射可交换，柱面可同时换号或左右镜像。
export function diffuseFamily(faces) {
  if (!faces || ![4, 6].includes(faces.length) || faces[0] < 3 || faces.at(-1) < 3) return null;
  const side = faces.filter(f => f !== 1 && f !== 2);
  if (side.length !== faces.length - 1 || side.some(f => f < 3 || f > 8)) return null;
  const delta = side.map(f => (f - side[0] + 6) % 6).join('');
  if (delta === '02340' || delta === '04320') return 'greenler';
  if (delta === '024' || delta === '042') return 'trankle';
  return null;
}
