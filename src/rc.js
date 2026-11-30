// 自适应二进制区间编码 (与 LZMA 的 range coder 同一种做法), 给预烘焙表用.
// 整数先写成 varint 字节, 每个字节按 8 位二叉树逐位编码; 每种「上下文」(结构 / 新段坐标 / 残差 …, 以及 varint 的第几个字节)
// 各有一套自适应概率. 比 gzip 小得多: 残差大多是 0、±1、±2, 这里能编到每个两三位.

const TOP = 0x1000000, BITS = 11, ONE = 1 << BITS, MOVE = 5;
export const NCTX = 8;                  // 上下文种类数 (见 src/baked.js 的 C_*)
const probsNew = () => { const p = new Uint16Array(NCTX * 3 * 256); p.fill(ONE >> 1); return p; };

export class RangeEncoder {
  constructor() { this.low = 0; this.range = 0xFFFFFFFF; this.cache = 0; this.cacheSize = 1; this.out = []; this.p = probsNew(); }
  shiftLow() {
    if (this.low < 0xFF000000 || this.low >= 0x100000000) {
      const carry = this.low >= 0x100000000 ? 1 : 0;
      let temp = this.cache;
      do { this.out.push((temp + carry) & 0xFF); temp = 0xFF; } while (--this.cacheSize !== 0);
      this.cache = Math.floor(this.low / TOP) & 0xFF;
    }
    this.cacheSize++;
    this.low = (this.low % TOP) * 256;
  }
  bit(i, b) {
    const p = this.p[i], bound = (this.range >>> BITS) * p;
    if (!b) { this.range = bound; this.p[i] = p + ((ONE - p) >> MOVE); }
    else { this.low += bound; this.range -= bound; this.p[i] = p - (p >> MOVE); }
    while (this.range < TOP) { this.range = (this.range * 256) >>> 0; this.shiftLow(); }
  }
  byte(ctx, k, v) { const base = (ctx * 3 + Math.min(k, 2)) * 256; let m = 1; for (let s = 7; s >= 0; s--) { const b = (v >> s) & 1; this.bit(base + m, b); m = (m << 1) | b; } }
  /** 无符号整数 */
  u(ctx, v) { let k = 0; while (v >= 0x80) { this.byte(ctx, k++, (v % 0x80) | 0x80); v = Math.floor(v / 0x80); } this.byte(ctx, k, v); }
  /** 有符号整数 (zigzag) */
  s(ctx, v) { this.u(ctx, v < 0 ? -2 * v - 1 : 2 * v); }
  finish() { for (let i = 0; i < 5; i++) this.shiftLow(); return Uint8Array.from(this.out); }
}

export class RangeDecoder {
  constructor(bytes) {
    this.b = bytes; this.i = 0; this.range = 0xFFFFFFFF; this.code = 0; this.p = probsNew();
    for (let k = 0; k < 5; k++) this.code = ((this.code * 256) + this.next()) >>> 0;
  }
  next() { return this.i < this.b.length ? this.b[this.i++] : 0; }
  bit(i) {
    const p = this.p[i], bound = (this.range >>> BITS) * p;
    let b;
    if (this.code < bound) { this.range = bound; this.p[i] = p + ((ONE - p) >> MOVE); b = 0; }
    else { this.code -= bound; this.range -= bound; this.p[i] = p - (p >> MOVE); b = 1; }
    while (this.range < TOP) { this.range = (this.range * 256) >>> 0; this.code = ((this.code * 256) + this.next()) >>> 0; }
    return b;
  }
  byte(ctx, k) { const base = (ctx * 3 + Math.min(k, 2)) * 256; let m = 1; for (let s = 0; s < 8; s++) m = (m << 1) | this.bit(base + m); return m & 0xFF; }
  u(ctx) { let v = 0, sc = 1, k = 0, c; do { c = this.byte(ctx, k++); v += (c & 0x7f) * sc; sc *= 128; } while (c & 0x80); return v; }
  s(ctx) { const v = this.u(ctx); return v % 2 ? -(v + 1) / 2 : v / 2; }
}
