// GPU 渲染: 画面上每个像素 → 天空方向 → 每张照片里的像素. 屏幕预览与导出用的是同一个着色器, 所以所见即所得.
//   累加缓冲 (线性光, 半浮点): 覆盖模式 = 自下而上 alpha 叠放; 羽化模式 = 按「离照片边缘的距离」加权平均.
//   没有浮点渲染目标的设备退回 8 位、只做覆盖.
//   图片处理 (USM、B−R) 开着时, 合成那一步换成 FS_PROC, 前面先在缩小的整幅图上算好模糊和 B−R 的回归参数.

import { LENS, photoK, basis } from './geom.js';
import { scrFit, MIX_FIXED, PROTECT, SCR_HALF_DEG, SCR_PPD } from './proc.js';
const ONE3 = [1, 1, 1];

const VS = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

const COMMON = `
const float PI = 3.141592653589793;
float lensFwd(int l, float th) {
  if (l == 0) return tan(th);
  if (l == 1) return th;
  if (l == 2) return 2.0 * sin(0.5 * th);
  if (l == 3) return 2.0 * tan(0.5 * th);
  return sin(th);
}
float lensInv(int l, float r) {
  if (l == 0) return atan(r);
  if (l == 1) return r;
  if (l == 2) return r > 2.0 ? -1.0 : 2.0 * asin(0.5 * r);
  if (l == 3) return 2.0 * atan(0.5 * r);
  return r > 1.0 ? -1.0 : asin(r);
}
float lensMax(int l) {
  if (l == 0) return 1.535890;
  if (l == 3) return 3.001966;
  if (l == 4) return 1.570796;
  return PI;
}
vec3 toLin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }
vec3 toSrgb(vec3 c) { c = max(c, vec3(0.0)); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
`;

const FS_LAYER = `#version 300 es
precision highp float;
precision highp int;
uniform vec4 uFrag;                 // 画面坐标 p = (fx·uFrag.x + uFrag.y, uFrag.w − fy·uFrag.z), y 向下
uniform int uVLens; uniform float uVK; uniform vec2 uVC; uniform vec3 uVR, uVU, uVF; uniform vec2 uVAE;
uniform int uPLens; uniform float uPK; uniform vec2 uPSize; uniform vec3 uPR, uPU, uPF;
uniform sampler2D uTex, uMask;
uniform float uGain, uAlpha, uFeather, uEnh, uLinear;
uniform vec3 uTint;                 // 白平衡 (红, 绿, 蓝)
uniform int uMode;                  // 0 覆盖, 1 羽化累加
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
${COMMON}
void main() {
  vec2 p = vec2(gl_FragCoord.x * uFrag.x + uFrag.y, uFrag.w - gl_FragCoord.y * uFrag.z);
  bool ok = true;
  vec3 d = uVF;
  if (uVLens == 5) {
    float az = uVAE.x + (p.x - uVC.x) / uVK, el = uVAE.y - (p.y - uVC.y) / uVK;
    if (abs(el) > 0.5 * PI || abs(az - uVAE.x) > PI) ok = false;
    float c = cos(el);
    d = vec3(c * cos(az), -c * sin(az), sin(el));
  } else {
    vec2 q = vec2(p.x - uVC.x, uVC.y - p.y);
    float rho = length(q), th = lensInv(uVLens, rho / uVK);
    if (th < 0.0 || th > lensMax(uVLens)) { ok = false; th = 0.0; }
    vec2 n = rho > 1e-6 ? q / rho : vec2(0.0);
    float s = sin(th);
    d = uVR * (s * n.x) + uVU * (s * n.y) + uVF * cos(th);
  }
  float x = dot(d, uPR), y = dot(d, uPU), z = dot(d, uPF), rho2 = length(vec2(x, y)), rr;
  if (uPLens == 0) {
    if (z < 0.035) { ok = false; z = 1.0; }
    rr = uPK * rho2 / z;
  } else {
    float th = atan(rho2, z);
    if (th > lensMax(uPLens)) { ok = false; th = 0.0; }
    rr = uPK * lensFwd(uPLens, th);
  }
  vec2 n2 = rho2 > 1e-9 ? vec2(x, y) / rho2 : vec2(0.0);
  vec2 uv = vec2(uPSize.x * 0.5 + rr * n2.x, uPSize.y * 0.5 - rr * n2.y) / uPSize;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) ok = false;
  vec2 uvc = clamp(uv, 0.0, 1.0);
  vec3 c = texture(uTex, uvc).rgb;
  float m = texture(uMask, uvc).r * uAlpha;
  if (!ok) discard;
  if (uEnh > 0.0) {
    float l = dot(c, vec3(0.299, 0.587, 0.114));
    c = mix(vec3(l), c, 1.0 + 0.4 * uEnh);
    c = clamp((c - 0.5) * (1.0 + 1.1 * uEnh) + 0.5, 0.0, 1.0);
  }
  if (uLinear > 0.5) c = toLin(c);
  c *= uGain * uTint;
  if (uMode == 0) {
    o0 = vec4(c * m, m);
    o1 = vec4(0.0);
  } else {
    vec2 e2 = min(uvc, 1.0 - uvc) * 2.0;
    float w = max(smoothstep(0.0, uFeather, min(e2.x, e2.y)), 0.002) * m;
    o0 = vec4(c * w, w);
    o1 = vec4(m, 0.0, 0.0, m);
  }
}`;

const FS_RESOLVE = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uAcc0, uAcc1;
uniform int uMode;
uniform float uLinear, uStraight;
uniform vec3 uBg;
out vec4 o;
${COMMON}
void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  vec4 a0 = texelFetch(uAcc0, ip, 0);
  float a = uMode == 0 ? clamp(a0.a, 0.0, 1.0) : clamp(texelFetch(uAcc1, ip, 0).r, 0.0, 1.0);
  vec3 c = a0.a > 1e-6 ? a0.rgb / a0.a : vec3(0.0);
  if (uLinear > 0.5) c = toSrgb(c);
  c = clamp(c, 0.0, 1.0);
  o = uStraight > 0.5 ? vec4(c, a) : vec4(mix(uBg, c, a), 1.0);
}`;

// ---------------------------------------------------------------- 图片处理 (proc.js 有来历): 先 USM, 再 B−R, 都在 sRGB 上做
// 累加缓冲 → 预乘的 sRGB (缩小的图, 给模糊用)
const FS_PREP = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uAcc0, uAcc1;
uniform int uMode;
uniform float uLinear;
out vec4 o;
${COMMON}
void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  vec4 a0 = texelFetch(uAcc0, ip, 0);
  float a = uMode == 0 ? clamp(a0.a, 0.0, 1.0) : clamp(texelFetch(uAcc1, ip, 0).r, 0.0, 1.0);
  vec3 c = a0.a > 1e-6 ? a0.rgb / a0.a : vec3(0.0);
  if (uLinear > 0.5) c = toSrgb(c);
  o = vec4(clamp(c, 0.0, 1.0) * a, a);
}`;

// 一维高斯 (预乘的颜色和 alpha 一起模糊; 图外的格子当没有照片: 取的时候再除以模糊后的 alpha)
const FS_BLUR = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uSrc;
uniform ivec2 uDir;
uniform float uSig;
uniform int uR;
out vec4 o;
void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy), sz = textureSize(uSrc, 0);
  vec4 s = vec4(0.0); float ws = 0.0;
  for (int k = -uR; k <= uR; k++) {
    float w = exp(-0.5 * float(k * k) / (uSig * uSig));
    ws += w;
    ivec2 q = ip + uDir * k;
    if (q.x < 0 || q.y < 0 || q.x >= sz.x || q.y >= sz.y) continue;
    s += w * texelFetch(uSrc, q, 0);
  }
  o = s / ws;
}`;

// 合成 + USM + 色噪保护 + B−R.  模糊图和回归参数都铺在整幅图上, 按片元在整幅图里的位置去取 (分块导出没有接缝)
const FS_PROC = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uAcc0, uAcc1, uBlur, uScr;
uniform int uMode, uBR;             // uBR: 0 不做, 1 固定权重, 2 按天空回归
uniform float uLinear, uStraight, uAmt, uProt;
uniform vec3 uBg;
uniform vec4 uFrag, uMix;
uniform vec2 uMapSize;
out vec4 o;
${COMMON}
const vec3 LUM = vec3(0.2126, 0.7152, 0.0722);
vec2 mapUV(vec2 fc) {
  vec2 p = vec2(fc.x * uFrag.x + uFrag.y, uFrag.w - fc.y * uFrag.z);
  return vec2(p.x / uMapSize.x, 1.0 - p.y / uMapSize.y);
}
vec4 at(ivec2 ip) {
  ip = clamp(ip, ivec2(0), textureSize(uAcc0, 0) - 1);
  vec4 a0 = texelFetch(uAcc0, ip, 0);
  float a = uMode == 0 ? clamp(a0.a, 0.0, 1.0) : clamp(texelFetch(uAcc1, ip, 0).r, 0.0, 1.0);
  vec3 c = a0.a > 1e-6 ? a0.rgb / a0.a : vec3(0.0);
  if (uLinear > 0.5) c = toSrgb(c);
  c = clamp(c, 0.0, 1.0);
  if (uAmt > 0.0) {
    vec4 b = texture(uBlur, mapUV(vec2(ip) + 0.5));
    if (b.a > 1e-3) c = clamp(c + uAmt * (c - b.rgb / b.a), 0.0, 1.0);
  }
  return vec4(c, a);
}
void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  vec4 x = at(ip);
  vec3 c = x.rgb;
  if (uBR > 0) {
    if (uProt > 0.0) {
      float l = dot(c, LUM); vec3 ch = vec3(0.0); float ws = 0.0;
      for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
        float w = (i == 0 ? 1.0 : 0.45783) * (j == 0 ? 1.0 : 0.45783);      // σ 0.8 px
        vec3 q = i == 0 && j == 0 ? c : at(ip + ivec2(i, j)).rgb;
        ch += w * (q - dot(q, LUM)); ws += w;
      }
      c = clamp(l + (c - l) * (1.0 - uProt) + (ch / ws) * uProt, 0.0, 1.0);
    }
    float g;
    if (uBR == 1) g = dot(uMix.xyz, c) + uMix.w;
    else { vec4 s = texture(uScr, mapUV(gl_FragCoord.xy)); g = 2.5 * (s.x * c.b - c.r) + s.y * c.g + s.z; }
    c = vec3(clamp(g, 0.0, 1.0));
  }
  o = uStraight > 0.5 ? vec4(c, x.a) : vec4(mix(uBg, c, x.a), 1.0);
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader compile failed');
  return s;
}
function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'aPos');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'program link failed');
  const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name] = gl.getUniformLocation(p, info.name); }
  return { p, u };
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
    this.gl = gl;
    this.ok = !!gl;
    this.lost = false;
    this.onLost = null; this.onRestore = null;
    if (!gl) return;
    this._init();
    // 显存不够等原因被浏览器收回上下文: 停画, 恢复后重建着色器, 由 onRestore 重新上传照片
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.lost = true; if (this.onLost) this.onLost(); });
    canvas.addEventListener('webglcontextrestored', () => { this._init(); this.lost = false; if (this.onRestore) this.onRestore(); });
  }

  _init() {
    const gl = this.gl;
    this.float = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    this.maxTex = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 8192);
    this.layer = program(gl, VS, FS_LAYER);
    this.resolve = program(gl, VS, FS_RESOLVE);
    this.prep = program(gl, VS, FS_PREP);
    this.blurP = program(gl, VS, FS_BLUR);
    this.procP = program(gl, VS, FS_PROC);
    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.white = this._tex1(255);
    this.accs = {};       // 累加缓冲, 按用途: full (画面 / 导出的一块), s1 (模糊用的小图), s2 (回归用的小图) → { fb, t0, t1, w, h }
    this.rts = {};        // 处理用的单张目标: bA, bB (模糊, 来回), sOut (回归的小图, 8 位)
    this.scrTex = {};     // 回归参数 (半浮点, 线性插值), 按前缀: '' 屏幕, 'x' 导出
    // (导出分块之间页面还会刷新屏幕: 导出用自己的一套 (前缀 x), 不然屏幕会把导出的模糊图和回归参数换掉)
    this.out = null;      // 导出用的 8 位目标 { fb, t, w, h }
  }

  _tex1(v) {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([v]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return t;
  }

  /** 照片纹理 (带多级渐远, 缩小时不闪) */
  photoTexture(source) {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(this.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    return t;
  }

  /** 遮罩纹理: 取画布的红色通道 (白 = 保留, 黑 = 擦掉) */
  maskTexture(canvas, tex) {
    const gl = this.gl, t = tex || gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, canvas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  deleteTexture(t) { if (t) this.gl.deleteTexture(t); }

  _target(w, h, key = 'full') {
    const gl = this.gl, A = this.accs[key];
    if (A && A.w === w && A.h === h) return A;
    if (A) { gl.deleteFramebuffer(A.fb); gl.deleteTexture(A.t0); gl.deleteTexture(A.t1); }
    const mk = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      if (this.float) gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h); else gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      return t;
    };
    const fb = gl.createFramebuffer(), t0 = mk(), t1 = this.float ? mk() : null;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t0, 0);
    if (t1) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, t1, 0);
    gl.drawBuffers(t1 ? [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1] : [gl.COLOR_ATTACHMENT0]);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && this.float) {   // 说有浮点扩展却建不起来: 退回 8 位
      gl.deleteFramebuffer(fb); gl.deleteTexture(t0); gl.deleteTexture(t1);
      this.float = false; this.accs[key] = null;
      return this._target(w, h, key);
    }
    return (this.accs[key] = { fb, t0, t1, w, h });
  }

  /** 处理用的单张渲染目标 (float: 半浮点, 否则 8 位; 线性插值, 边上夹住) */
  _rt(key, w, h, float) {
    const gl = this.gl, A = this.rts[key];
    if (A && A.w === w && A.h === h) return A;
    if (A) { gl.deleteFramebuffer(A.fb); gl.deleteTexture(A.t); }
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, float && this.float ? gl.RGBA16F : gl.RGBA8, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return (this.rts[key] = { fb, t, w, h });
  }

  /**
   * 累加所有图层.  scene = { map, layers: [{ photo, gain, alpha, enh }], blend: 'over' | 'feather', feather }
   * frag = [sx, ox, sy, oy] 把片元坐标换成画面坐标 (见着色器).
   */
  _accumulate(scene, w, h, frag, key) {
    const gl = this.gl, T = this._target(w, h, key), L = this.layer, u = L.u, M = scene.map;
    const feather = scene.blend === 'feather' && this.float;
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.fb);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    if (feather) gl.blendFunc(gl.ONE, gl.ONE); else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(L.p);
    gl.uniform4f(u.uFrag, frag[0], frag[1], frag[2], frag[3]);
    gl.uniform1i(u.uVLens, LENS[M.lens].id);
    gl.uniform1f(u.uVK, M.K);
    gl.uniform2f(u.uVC, M.cx, M.cy);
    if (M.B) { gl.uniform3fv(u.uVR, M.B.r); gl.uniform3fv(u.uVU, M.B.u); gl.uniform3fv(u.uVF, M.B.f); }
    gl.uniform2f(u.uVAE, M.cam.az * Math.PI / 180, M.cam.el * Math.PI / 180);
    gl.uniform1i(u.uMode, feather ? 1 : 0);
    gl.uniform1f(u.uFeather, Math.max(0.01, scene.feather || 0.25));
    gl.uniform1f(u.uLinear, this.float ? 1 : 0);
    gl.uniform1i(u.uTex, 0);
    gl.uniform1i(u.uMask, 1);
    for (const ly of scene.layers) {
      const P = ly.photo;
      if (!P.tex) continue;
      const B = basis(P);
      gl.uniform1i(u.uPLens, LENS[P.lens].id);
      gl.uniform1f(u.uPK, photoK(P));
      gl.uniform2f(u.uPSize, P.w, P.h);
      gl.uniform3fv(u.uPR, B.r); gl.uniform3fv(u.uPU, B.u); gl.uniform3fv(u.uPF, B.f);
      gl.uniform1f(u.uGain, ly.gain === undefined ? 1 : ly.gain);
      gl.uniform3fv(u.uTint, ly.tint || ONE3);
      gl.uniform1f(u.uAlpha, ly.alpha === undefined ? 1 : ly.alpha);
      gl.uniform1f(u.uEnh, ly.enh || 0);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, P.tex);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, P.maskTex || this.white);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.BLEND);
    return { T, feather };
  }

  _resolve(T, feather, straight, bg) {
    const gl = this.gl, R = this.resolve, u = R.u;
    gl.useProgram(R.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.t0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, T.t1 || this.white);
    gl.uniform1i(u.uAcc0, 0); gl.uniform1i(u.uAcc1, 1);
    gl.uniform1i(u.uMode, feather ? 1 : 0);
    gl.uniform1f(u.uLinear, this.float ? 1 : 0);
    gl.uniform1f(u.uStraight, straight ? 1 : 0);
    gl.uniform3f(u.uBg, bg[0], bg[1], bg[2]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /**
   * 图片处理的准备: 整幅图 (画面坐标 W × H, 设备像素 w × h) 缩小后算 USM 的模糊和 B−R 的回归参数.
   * scene.proc = { usm: { amount (%), radius (度) } | null, br: 'scr' | 'fixed' | null }.  不用处理时返回 null.
   * 半径按画面中心每度多少像素换算 (各种投影在中心 dρ/dθ = K).
   */
  _procPrep(scene, W, H, w, h, pre = '') {
    const P = scene.proc;
    if (!P || (!P.usm && !P.br)) return null;
    const gl = this.gl, M = scene.map, ppd = M.K * Math.PI / 180 * (w / W);   // 设备像素 / 度
    const st = { amt: 0, br: P.br === 'fixed' ? 1 : P.br === 'scr' ? 2 : 0, blur: null, scr: null, W, H };
    const full = (ws, hs) => [W / ws, 0, H / hs, H];
    // USM 的模糊: σ (设备像素) = 半径 × 每度像素; 缩小 f 倍 (σ/3), 在小图上模糊, 取的时候线性插值放大
    if (P.usm && P.usm.amount > 0) {
      const sig = P.usm.radius * ppd;
      if (sig >= 0.3) {
        const f = Math.max(1, Math.floor(sig / 3), Math.ceil(Math.max(w, h) / 4096));
        const ws = Math.max(4, Math.ceil(w / f)), hs = Math.max(4, Math.ceil(h / f)), ss = sig * ws / w;
        const { T, feather } = this._accumulate(scene, ws, hs, full(ws, hs), pre + 's1');
        const A = this._rt(pre + 'bA', ws, hs, true), B = this._rt(pre + 'bB', ws, hs, true);
        gl.bindFramebuffer(gl.FRAMEBUFFER, A.fb); gl.viewport(0, 0, ws, hs);
        let u = this.prep.u; gl.useProgram(this.prep.p);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.t0);
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, T.t1 || this.white);
        gl.uniform1i(u.uAcc0, 0); gl.uniform1i(u.uAcc1, 1); gl.uniform1i(u.uMode, feather ? 1 : 0); gl.uniform1f(u.uLinear, this.float ? 1 : 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        u = this.blurP.u; gl.useProgram(this.blurP.p);
        gl.uniform1i(u.uSrc, 0); gl.uniform1f(u.uSig, ss); gl.uniform1i(u.uR, Math.ceil(3 * ss));
        gl.activeTexture(gl.TEXTURE0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, B.fb); gl.bindTexture(gl.TEXTURE_2D, A.t); gl.uniform2i(u.uDir, 1, 0); gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindFramebuffer(gl.FRAMEBUFFER, A.fb); gl.bindTexture(gl.TEXTURE_2D, B.t); gl.uniform2i(u.uDir, 0, 1); gl.drawArrays(gl.TRIANGLES, 0, 3);
        st.amt = P.usm.amount / 100; st.blur = A.t;
      }
    }
    // B−R 按天空回归: 每度约 1 像素的小图 (先做好 USM), 读回来拟合, 参数铺成一张纹理
    if (st.br === 2) {
      const f = Math.max(1, Math.round(ppd / SCR_PPD), Math.ceil(Math.max(w, h) / 400));
      const ws = Math.max(2, Math.ceil(w / f)), hs = Math.max(2, Math.ceil(h / f));
      const { T, feather } = this._accumulate(scene, ws, hs, full(ws, hs), pre + 's2');
      const O = this._rt(pre + 'sOut', ws, hs, false);
      gl.bindFramebuffer(gl.FRAMEBUFFER, O.fb); gl.viewport(0, 0, ws, hs);
      this._proc(T, feather, { ...st, br: 0 }, full(ws, hs), true, [0, 0, 0]);
      const px = new Uint8Array(ws * hs * 4);
      gl.readPixels(0, 0, ws, hs, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const fit = scrFit(px, ws, hs, Math.max(1, Math.round(SCR_HALF_DEG * ppd * ws / w)));
      let tex = this.scrTex[pre];
      if (!tex) {
        tex = this.scrTex[pre] = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      }
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      if (fit) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, ws, hs, 0, gl.RGBA, gl.FLOAT, fit);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 1, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array([1, 1, 0, 1]));
      st.scr = tex;
      (this.lastScr || (this.lastScr = {}))[pre || 'screen'] = { w: ws, h: hs, f, half: Math.max(1, Math.round(SCR_HALF_DEG * ppd * ws / w)), ppd, ok: !!fit };
    }
    return st;
  }

  /** 合成 + 处理, 画到当前绑定的目标. frag = 这块目标的片元 → 画面坐标 */
  _proc(T, feather, st, frag, straight, bg) {
    const gl = this.gl, u = this.procP.u;
    gl.useProgram(this.procP.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, T.t0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, T.t1 || this.white);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, st.blur || this.white);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, st.scr || this.white);
    gl.uniform1i(u.uAcc0, 0); gl.uniform1i(u.uAcc1, 1); gl.uniform1i(u.uBlur, 2); gl.uniform1i(u.uScr, 3);
    gl.uniform1i(u.uMode, feather ? 1 : 0);
    gl.uniform1i(u.uBR, st.br === 2 && !st.scr ? 0 : st.br);
    gl.uniform1f(u.uLinear, this.float ? 1 : 0);
    gl.uniform1f(u.uStraight, straight ? 1 : 0);
    gl.uniform1f(u.uAmt, st.blur ? st.amt : 0);
    gl.uniform1f(u.uProt, PROTECT);
    gl.uniform3f(u.uBg, bg[0], bg[1], bg[2]);
    gl.uniform4f(u.uFrag, frag[0], frag[1], frag[2], frag[3]);
    gl.uniform4f(u.uMix, MIX_FIXED[0], MIX_FIXED[1], MIX_FIXED[2], MIX_FIXED[3]);
    gl.uniform2f(u.uMapSize, st.W, st.H);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** 画到屏幕. W, H = 画面的 CSS 像素尺寸 (scene.map 用的就是这个坐标) */
  render(scene, W, H, dpr, bg = [0.059, 0.075, 0.094]) {
    if (!this.ok || this.lost) return;
    const gl = this.gl, w = Math.max(1, Math.round(W * dpr)), h = Math.max(1, Math.round(H * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    const st = this._procPrep(scene, W, H, w, h);
    const { T, feather } = this._accumulate(scene, w, h, [W / w, 0, H / h, H]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    if (st) this._proc(T, feather, st, [W / w, 0, H / h, H], false, bg);
    else this._resolve(T, feather, false, bg);
  }

  /**
   * 导出: 按 W × H 像素分块渲染, 每块交给 put(ImageData, x, y). scene.map 以导出像素为单位.
   * 返回 Promise; onProgress(0…1).
   */
  async exportTiles(scene, W, H, put, onProgress) {
    const gl = this.gl, tile = Math.min(2048, this.maxTex);
    if (!this.out || this.out.w !== tile) {
      if (this.out) { gl.deleteFramebuffer(this.out.fb); gl.deleteTexture(this.out.t); }
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, tile, tile);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      this.out = { fb, t, w: tile };
    }
    const st = this._procPrep(scene, W, H, W, H, 'x');
    const buf = new Uint8Array(tile * tile * 4);
    const nx = Math.ceil(W / tile), ny = Math.ceil(H / tile);
    let done = 0, covered = false;
    try {
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const tx = i * tile, ty = j * tile, tw = Math.min(tile, W - tx), th = Math.min(tile, H - ty);
        const { T, feather } = this._accumulate(scene, tile, tile, [1, tx, 1, ty + tile], 'xt');
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.out.fb);
        if (gl.isContextLost() || gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
          throw new Error('Export framebuffer unavailable');
        gl.viewport(0, 0, tile, tile);
        if (st) this._proc(T, feather, st, [1, tx, 1, ty + tile], true, [0, 0, 0]);
        else this._resolve(T, feather, true, [0, 0, 0]);
        // 片元 y 向上: 画面第 ty 行在缓冲的最上面一行 (tile − 1), 往下读 th 行
        gl.readPixels(0, tile - th, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw new Error('Export readback failed');
        if (!covered) for (let a = 3; a < tw * th * 4; a += 4) {
          if (buf[a]) { covered = true; break; }
        }
        const img = new ImageData(tw, th), row = tw * 4;
        for (let y = 0; y < th; y++) img.data.set(buf.subarray((th - 1 - y) * row, (th - y) * row), y * row);
        put(img, tx, ty);
        if (onProgress) onProgress(++done / (nx * ny));
        await new Promise(r => setTimeout(r, 0));
      }
      if (!covered) throw new Error('exp.noCoverage');
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const A = this.accs.xt;                        // 导出一块的累加缓冲 (2048², 半浮点两张) 用完就放掉
      if (A) { gl.deleteFramebuffer(A.fb); gl.deleteTexture(A.t0); gl.deleteTexture(A.t1); this.accs.xt = null; }
    }
  }
}
