// 预设晕弧的光路表. 不 import 引擎: 主线程 (按光路分给几个 Worker) 和 arcs.js 都用它.
import { parsePath, diffuseFamily } from './paths.js';

// 60° 棱镜的全部进出面组合 (Parry 弧由不同的面对产生; 一自由度, 便宜, 全算)
const WEDGE60 = [[3, 5], [5, 3], [3, 7], [7, 3], [4, 6], [6, 4], [4, 8], [8, 4], [5, 7], [7, 5], [6, 8], [8, 6]];

/**
 * 预设晕弧. 面号: 1 / 2 基面, 3–8 柱面 (与 Light-Point-Trace 相同).
 * Parry 取向按 Light-Point-Trace 的约定: roll 90° = 面 3 朝上; Lowitz roll 270° (经典轴). mirror: 再画一份左右镜像 (方位取反) —
 * 晶体群体左右对称, 镜像光路 (面 4↔8, 5↔7) 画出的正是镜像的那半边.
 * 名字与光路取自 336 弧表 (ArcData.cs) 和 HaloCam 词表; 每组都用 Light-Point-Trace 的 classify.js 核对过
 * 「同一片晕」的全部光路 = 这里的光路 + 镜像 + 晶体自身对称 (取向里自动包含).
 */
const P90 = (path, extra) => ({ path, mode: 'parry', fixed: 90, mirror: true, ...extra });
const COL = (path, extra) => ({ path, mode: 'column', fixed: 90, mirror: true, ...extra });
const LOW = path => ({ path, mode: 'lowitz', fixed: 270, mirror: true });
export const ARC_PRESETS = {
  greenler:     [COL([3, 1, 5, 6, 7, 3], { live: true, mirror: false })],
  trankle:      [COL([3, 1, 5, 7], { live: true })],
  tangent:      [{ path: [3, 5], mode: 'column', fixed: 90 }],
  cza:          [{ path: [1, 3], mode: 'plate' }],
  cha:          [{ path: [3, 2], mode: 'plate' }],
  supralateral: [{ path: [3, 1], mode: 'column', fixed: 90 }],
  infralateral: [{ path: [1, 3], mode: 'column', fixed: 90 }],
  parry:        WEDGE60.map(path => ({ path, mode: 'parry', fixed: 90 })),
  // Lowitz 弧: 12 个面对在 Lowitz 取向里分成三类 (classify.js: A = 5-3 7-3 4-6 8-6, B = 3-5 3-7 6-4 6-8, C = 4-8 8-4 5-7 7-5),
  // 每类内部只差镜像与晶体对称 → 每类一条代表光路 + 镜像
  lowitz:       [LOW([3, 5]), LOW([5, 3]), LOW([4, 8])],
  wegener:      [COL([3, 1, 5])],                                   // Wegener 反日弧
  helic:        [P90([3, 4, 5]), P90([3, 5, 7])],                   // 偕日弧 (表: Helic)
  subhelic:     [COL([1, 3, 4, 2]), COL([1, 3, 5, 2])],             // 下日弧 (表: 柱晶 Flip Helic)
  subanthelic:  [P90([3, 1, 4, 5]), P90([3, 1, 5, 7])],             // 对日弧 (表: Parry Flip Anthelic)
  tricker:      [COL([1, 2, 3, 4, 1], { partial: true })],          // Tricker 反日弧 (端面上部分反射)
  // 四条 Tape 弧 (HaloCam 词表: 光路 1-4、1-5、4-1、5-1). 336 表的 Tape A/B 把出射面与它的对面并成一组 (8+5 / 4+7),
  // 在面 3 朝上时不是一条弧 (A 的镜像是 B); 这里按真实的弧分: 出 / 入射面是上斜面 (4, 8) 还是下斜面 (5, 7).
  tape14:       [P90([1, 4])],                                      // 基面进, 上斜面出
  tape15:       [P90([1, 5])],                                      // 基面进, 下斜面出
  tape41:       [P90([4, 1])],                                      // 上斜面进, 基面出 (表: Tape C)
  tape51:       [P90([5, 1])],                                      // 下斜面进, 基面出 (表: Tape D)
};

/** 预先烘焙好的预设 (二自由度: 引擎现算要 0.3–3 s). 其余 (板晶 / Parry, 一自由度) 现算只要几毫秒, 不烘 */
export const BAKED_IDS = Object.keys(ARC_PRESETS).filter(id => ARC_PRESETS[id].some(sp => !sp.live && (sp.mode === 'column' || sp.mode === 'lowitz')));

export function canComplete(mode, faces) {
  return mode === 'parry' && ['3-1-4-5', '3-1-5-7'].includes(faces?.join('-'));
}

export function customSpecs({ mode, path, complete }) {
  const faces = parsePath(path);
  if (!faces) return [];
  if (complete && canComplete(mode, faces)) return ARC_PRESETS.subanthelic;
  const family = mode === 'column' && diffuseFamily(faces);
  return [{ path: faces, mode, fixed: mode === 'lowitz' ? 270 : 90, mirror: family !== 'greenler', live: !!family }];
}
