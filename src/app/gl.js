// GPU 渲染: 画面上每个像素 → 天空方向 → 每张照片里的像素. 屏幕预览与导出用的是同一个着色器, 所以所见即所得.
//   累加缓冲 (线性光, 半浮点): 覆盖模式 = 自下而上 alpha 叠放; 羽化模式 = 按「离照片边缘的距离」加权平均.
//   没有浮点渲染目标的设备退回 8 位、只做覆盖.

import { LENS, photoK, basis } from './geom.js';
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
    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.white = this._tex1(255);
    this.acc = null;      // { fb, t0, t1, w, h }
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

  _target(w, h) {
    const gl = this.gl;
    if (this.acc && this.acc.w === w && this.acc.h === h) return this.acc;
    if (this.acc) { gl.deleteFramebuffer(this.acc.fb); gl.deleteTexture(this.acc.t0); gl.deleteTexture(this.acc.t1); }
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
      this.float = false; this.acc = null;
      return this._target(w, h);
    }
    this.acc = { fb, t0, t1, w, h };
    return this.acc;
  }

  /**
   * 累加所有图层.  scene = { map, layers: [{ photo, gain, alpha, enh }], blend: 'over' | 'feather', feather }
   * frag = [sx, ox, sy, oy] 把片元坐标换成画面坐标 (见着色器).
   */
  _accumulate(scene, w, h, frag) {
    const gl = this.gl, T = this._target(w, h), L = this.layer, u = L.u, M = scene.map;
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

  /** 画到屏幕. W, H = 画面的 CSS 像素尺寸 (scene.map 用的就是这个坐标) */
  render(scene, W, H, dpr, bg = [0.059, 0.075, 0.094]) {
    if (!this.ok || this.lost) return;
    const gl = this.gl, w = Math.max(1, Math.round(W * dpr)), h = Math.max(1, Math.round(H * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    const { T, feather } = this._accumulate(scene, w, h, [W / w, 0, H / h, H]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    this._resolve(T, feather, false, bg);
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
    const buf = new Uint8Array(tile * tile * 4);
    const nx = Math.ceil(W / tile), ny = Math.ceil(H / tile);
    let done = 0;
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const tx = i * tile, ty = j * tile, tw = Math.min(tile, W - tx), th = Math.min(tile, H - ty);
        const { T, feather } = this._accumulate(scene, tile, tile, [1, tx, 1, ty + tile]);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.out.fb);
        gl.viewport(0, 0, tile, tile);
        this._resolve(T, feather, true, [0, 0, 0]);
        // 片元 y 向上: 画面第 ty 行在缓冲的最上面一行 (tile − 1), 往下读 th 行
        gl.readPixels(0, tile - th, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        const img = new ImageData(tw, th), row = tw * 4;
        for (let y = 0; y < th; y++) img.data.set(buf.subarray((th - 1 - y) * row, (th - y) * row), y * row);
        put(img, tx, ty);
        if (onProgress) onProgress(++done / (nx * ny));
        await new Promise(r => setTimeout(r, 0));
      }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);      // 累加缓冲留着: 下一帧屏幕尺寸不同会自动重建
  }
}
