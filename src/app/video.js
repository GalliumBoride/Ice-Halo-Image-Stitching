// 视频拆帧: 选一段视频, 每隔几秒取一帧, 直接加进拼接, 或存进一个文件夹 (浏览器不支持写文件夹时打包成 .zip 下载).
// 解码交给浏览器自己的 <video>: 跳到时刻 → 等 seeked → 画到画布 → 编码成 JPEG / PNG. 视频不离开本机.
//
// 自动对齐时额外提取较密的跟踪小图 (约每 0.25 s 一张, 长边 640)，交给 auto.js 做帧间配准。
// 手动对齐时保留较稀的跟踪小图，以便用户之后手动触发配准。
//
// api (main.js 提供): { t, addVideoFrames(File[], 视频记录, 选帧记录[], 小图组 | null), toast(msg), download(blob, name) }

import { ZipWriter } from './zip.js';

const $ = id => document.getElementById(id);
const MAX_FRAMES = 600, MAX_ADD = 120;
const A_STEP = 0.25, A_MAX = 480, A_BYTES = 160e6, A_LONG = 640;      // 小图: 间隔 (秒)、最多几张、总共占多少内存、长边

export function createVideoTool(api) {
  const { t } = api;
  const dlg = $('dlgVideo'), drop = $('vidDrop');
  let vid = $('vidEl'), file = null, pending = null, loadTimer, fmt = 'jpeg', busy = null;

  const num = id => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : 0; };
  const base = () => ($('vidPrefix').value.trim() || 'frame').replace(/[\\/:*?"<>|]+/g, '_');
  const stamp = sec => { const m = Math.floor(sec / 60), s = sec - 60 * m; return `${String(m).padStart(2, '0')}m${s.toFixed(2).padStart(5, '0')}s`; };
  const nameOf = (sec, i, prefix = base(), format = fmt) => `${prefix}_${String(i + 1).padStart(3, '0')}_${stamp(sec)}.${format === 'png' ? 'png' : 'jpg'}`;

  function selection() {
    const dur = vid.duration, fromSec = Math.max(0, Math.min(num('vidFrom'), dur));
    const toSec = Math.max(fromSec, Math.min(num('vidTo') || dur, dur));
    return { fromSec, toSec, everySec: Math.max(0.04, num('vidEvery')) };
  }
  function times({ fromSec, toSec, everySec } = selection()) {
    if (!file || !Number.isFinite(vid.duration)) return [];
    const out = [];
    for (let x = fromSec; x <= toSec + 1e-6 && out.length < MAX_FRAMES; x += everySec) out.push(Math.min(x, Math.max(0, vid.duration - 0.02)));
    return out;
  }
  const autoOn = () => $('vidAuto').checked;
  const dense = () => autoOn() && $('vidDense').checked;
  const fixedFov = () => autoOn() && $('vidFov').validity.valid ? $('vidFov').valueAsNumber || null : null;
  /**
   * 自动对齐时小图怎么取: 每两张要拼的帧之间均匀插 m − 1 张 (间隔约 A_STEP 秒), 所以第 i 张要拼的帧 = 第 i·m 张小图.
   * 小图 = 整帧等比缩到长边 ≤ 640 后居中裁到 8 的整数倍 (金字塔每级正好减半); kf = 裁完的长边 / 没裁的长边 (换算焦距用).
   */
  function autoPlan(ts = times()) {
    const n = ts.length;
    if (n < 2 || !vid.videoWidth) return null;
    // 十秒左右就扫完一圈的短片，隔 0.25 s 可能已转过半个短边。加密跟踪帧，保留用户选定的成片间隔。
    const step = Math.max(A_STEP / 2, Math.min(A_STEP, (ts[n - 1] - ts[0]) / 64)) / (dense() ? 2 : 1);
    let m = Math.max(1, Math.min(Math.ceil((ts[1] - ts[0]) / step - 1e-9), Math.floor((A_MAX - 1) / (n - 1))));
    // 手动开始也保留跟踪图，之后可直接用标注拼接。尽量只用选帧，长间隔最多补两张，总共最多补 60 张。
    if (!autoOn()) {
      const spacing = Math.ceil((ts[1] - ts[0]) / 0.5 - 1e-9);
      m = Math.min(m, 3, 1 + Math.floor(60 / (n - 1)), Math.max(spacing, Math.ceil(3 / (n - 1))));
    }
    const all = [];
    for (let i = 0; i < n - 1; i++) for (let j = 0; j < m; j++) all.push(ts[i] + (ts[i + 1] - ts[i]) * j / m);
    all.push(ts[n - 1]);
    const vw = vid.videoWidth, vh = vid.videoHeight, asp = Math.max(vw, vh) / Math.min(vw, vh);
    const long = Math.max(256, Math.min(A_LONG, Math.max(vw, vh), Math.floor(Math.sqrt(A_BYTES / (3 * all.length) * asp))));
    const sc = long / Math.max(vw, vh), fw = vw * sc, fh = vh * sc, w = Math.max(8, Math.floor(fw / 8 + 1e-6) * 8), h = Math.max(8, Math.floor(fh / 8 + 1e-6) * 8);
    return { all, m, w, h, fw, fh, kf: Math.max(w, h) / Math.max(fw, fh) };
  }
  function sync() {
    const n = times().length, has = !!file && Number.isFinite(vid.duration);
    drop.hidden = !!file; vid.hidden = !file;
    $('btnVidChange').hidden = $('vidKeep').hidden = !file;
    $('btnVidChange').disabled = !!busy;
    vid.controls = !busy;
    const ap = has && autoOn() ? autoPlan() : null;
    $('vidOptions').hidden = !autoOn();
    $('vidOptionsValue').textContent = [fixedFov() && fixedFov() + '°', dense() && t('vid.denseOn')].filter(Boolean).join(' · ');
    $('vidCount').textContent = has ? t('vid.count', { n }) : '';
    $('vidAutoNote').textContent = ap ? t('vid.autoCount', { m: ap.all.length - n }) : t('vid.autoNote');
    $('vidNameEg').textContent = has ? t('vid.nameEg', { name: nameOf(times()[0] || 0, 0) }) : '';
    $('vidMeta').textContent = has ? `${file.name} · ${vid.videoWidth} × ${vid.videoHeight} · ${vid.duration.toFixed(1)} s` : '';
    for (const b of $('vidFmt').children) b.classList.toggle('on', b.dataset.v === fmt);
    for (const id of ['btnVidAdd', 'btnVidSave']) $(id).disabled = !has || !n || !!busy || !!pending;
    $('vidProg').hidden = !busy;
  }
  // 先单独读取新片源。文件损坏或连续选了几次时，旧预览和取帧设置仍可用。
  function release(v) {
    v.onloadedmetadata = v.ondurationchange = v.onseeked = v.onerror = null;
    if (v.src) URL.revokeObjectURL(v.src);
    v.removeAttribute('src'); v.load();
  }
  function cancelLoad() {
    if (!pending) return;
    clearTimeout(loadTimer);
    release(pending); pending = null;
    $('vidNote').textContent = '';
  }
  function load(f) {
    if (!f || busy) return;
    cancelLoad();
    vid.pause();
    const next = pending = document.createElement('video');
    next.controls = next.muted = next.playsInline = true;
    next.preload = 'auto';
    $('vidNote').textContent = t('vid.loading');
    const fail = () => {
      if (next !== pending) return;
      cancelLoad();
      $('vidNote').textContent = t('vid.cantPlay', { name: f.name });
      sync();
    };
    const ready = () => {
      if (next !== pending) return;
      if (!(next.duration > 0) || !Number.isFinite(next.duration) || !next.videoWidth) { fail(); return; }
      clearTimeout(loadTimer); pending = null;
      next.onloadedmetadata = next.ondurationchange = next.onseeked = next.onerror = null;
      next.id = vid.id;
      vid.replaceWith(next);
      release(vid);
      vid = next; file = f;
      $('vidFov').value = ''; $('vidDense').checked = false;
      $('vidPrefix').value = f.name.replace(/\.[^.]+$/, '');
      $('vidNote').textContent = '';
      $('vidFrom').value = 0; $('vidTo').value = vid.duration.toFixed(1);
      $('vidEvery').value = vid.duration > 120 ? 5 : vid.duration > 30 ? 2 : 1;
      sync();
    };
    next.onloadedmetadata = () => {
      if (Number.isFinite(next.duration)) { ready(); return; }
      // 有些 WebM (屏幕录制、MediaRecorder) 头里没有时长: 跳到很远处让浏览器自己算出来, 再回到开头
      next.ondurationchange = () => {
        if (!Number.isFinite(next.duration)) return;
        next.ondurationchange = null;
        next.onseeked = ready;
        next.currentTime = 0;
      };
      next.currentTime = 1e101;
    };
    next.onerror = fail;
    loadTimer = setTimeout(fail, 30000);
    next.src = URL.createObjectURL(f);
    sync();
  }

  /**
   * 跳到某个时刻, 等那一帧真的显示出来. 只等 seeked 不够: 事件来了, 画面上有时还是上一次跳转的那一帧
   * (取出来的帧就和上一张重复). 所以再等一次「新的一帧已送去显示」(requestVideoFrameCallback);
   * 浏览器没有这个接口, 或者这一帧和上一帧本来就是同一帧 (不会再送), 0.3 s 后照常继续.
   */
  function seek(sec) {
    return new Promise((res, rej) => {
      let seeked = false, painted = !vid.requestVideoFrameCallback, done = false, t2 = 0, callback, mediaTimeSec = null;
      const cleanup = () => {
        done = true; clearTimeout(tm); clearTimeout(t2);
        vid.removeEventListener('seeked', onSeeked);
        if (callback != null) vid.cancelVideoFrameCallback(callback);
      };
      const fin = () => { if (done || !seeked || !painted) return; cleanup(); res(mediaTimeSec); };
      const onSeeked = () => { vid.removeEventListener('seeked', onSeeked); seeked = true; t2 = setTimeout(() => { painted = true; fin(); }, 300); fin(); };
      const tm = setTimeout(() => { cleanup(); rej(new Error('seek timeout')); }, 8000);
      vid.addEventListener('seeked', onSeeked);
      if (vid.requestVideoFrameCallback) callback = vid.requestVideoFrameCallback((_, meta) => {
        callback = null; mediaTimeSec = meta.mediaTime ?? null; painted = true; fin();
      });
      vid.currentTime = sec;
    });
  }
  /**
   * 逐帧取出: 每帧回调 onFrame(blob, name, i, mediaTimeSec). 浏览器没报告帧时间戳时保留 null。
   * small (autoPlan 的结果): 同时取配准用的小图, 填进 small.rgb / small.ks (第几张小图是要拼的帧).
   */
  async function extract(onFrame, small, ts = times()) {
    const prefix = base(), format = fmt, cv = document.createElement('canvas'), g = cv.getContext('2d');
    cv.width = vid.videoWidth; cv.height = vid.videoHeight;
    const all = small ? small.all : ts, m = small ? small.m : 1;
    let sc = null, sg = null;
    if (small) {
      sc = document.createElement('canvas'); sc.width = small.w; sc.height = small.h;
      sg = sc.getContext('2d', { willReadFrequently: true }); sg.imageSmoothingEnabled = true; sg.imageSmoothingQuality = 'high';
      small.rgb = []; small.ks = []; small.times = [];
    }
    vid.pause();
    busy = { stop: false };
    sync();
    try {
      for (let k = 0; k < all.length; k++) {
        if (busy.stop) break;
        const mediaTimeSec = await seek(all[k]);
        g.drawImage(vid, 0, 0, cv.width, cv.height);
        if (small) {
          sg.drawImage(cv, (small.w - small.fw) / 2, (small.h - small.fh) / 2, small.fw, small.fh);
          const d = sg.getImageData(0, 0, small.w, small.h).data, rgb = new Uint8Array(small.w * small.h * 3);
          for (let i = 0, j = 0; j < rgb.length; i += 4, j += 3) { rgb[j] = d[i]; rgb[j + 1] = d[i + 1]; rgb[j + 2] = d[i + 2]; }
          small.rgb.push(rgb); small.times.push(all[k]);
        }
        if (k % m === 0) {
          const i = k / m;
          const blob = await new Promise(r => cv.toBlob(r, format === 'png' ? 'image/png' : 'image/jpeg', 0.94));
          if (small) small.ks.push(k);
          await onFrame(blob, nameOf(ts[i], i, prefix, format), i, mediaTimeSec);
        }
        $('vidBar').style.width = (100 * (k + 1) / all.length).toFixed(1) + '%';
        $('vidProgText').textContent = t('vid.progress', { i: Math.floor(k / m) + 1, n: ts.length });
      }
      return !busy.stop;
    } finally { busy = null; sync(); }
  }

  async function addToStitching() {
    if (autoOn() && !$('vidFov').validity.valid) {
      $('vidOptions').open = true; $('vidFov').reportValidity(); return;
    }
    const range = selection(), ts = times(range), n = ts.length;
    if (n > MAX_ADD) { $('vidNote').textContent = t('vid.tooMany', { n, max: MAX_ADD }); return; }
    const files = [], frames = [], small = autoPlan(ts);
    const video = {
      id: 'v-' + Date.now().toString(36), name: file.name, sizeBytes: file.size,
      width: vid.videoWidth, height: vid.videoHeight, durationSec: vid.duration,
      selection: { ...range, prefix: base(), format: fmt, autoRequested: autoOn(), fixedFovDeg: fixedFov(), denseTracking: dense(), planned: n },
      state: autoOn() ? 'idle' : 'disabled',
    };
    const ok = await extract((blob, name, index, mediaTimeSec) => {
      files.push(new File([blob], name, { type: blob.type }));
      frames.push({ videoId: video.id, index, timeSec: ts[index], mediaTimeSec, trackingIndex: small ? small.ks[index] : null });
    }, small, ts);
    if (!files.length) return;
    video.selection.stopped = !ok;
    video.selection.extracted = files.length;
    if (small) video.tracking = { width: small.w, height: small.h, scaleFactor: small.kf, timesSec: small.times };
    dlg.hidden = true;
    await api.addVideoFrames(files, video, frames, small);
    if (!ok) api.toast(t('vid.stopped', { n: files.length }));
  }

  async function saveToFolder() {
    let dir = null;
    if (window.showDirectoryPicker) {
      try { dir = await window.showDirectoryPicker({ id: 'halo-frames', mode: 'readwrite' }); } catch (e) { if (e && e.name === 'AbortError') return; dir = null; }
    }
    if (dir) {
      let n = 0;
      const ok = await extract(async (blob, name) => {
        const fh = await dir.getFileHandle(name, { create: true }), w = await fh.createWritable();
        await w.write(blob); await w.close(); n++;
      });
      $('vidNote').textContent = t(ok ? 'vid.savedDir' : 'vid.stopped', { n, dir: dir.name });
      return;
    }
    // 不能写文件夹 (Firefox / Safari / 本地文件打开时的部分浏览器): 打包下载
    const zip = new ZipWriter();
    const ok = await extract(async (blob, name) => { zip.add(name, new Uint8Array(await blob.arrayBuffer())); });
    if (!zip.count) return;
    api.download(zip.finish(), `${base()}_frames.zip`);
    $('vidNote').textContent = t(ok ? 'vid.savedZip' : 'vid.stopped', { n: zip.count });
  }

  // ---- 事件
  for (const id of ['btnVidPick', 'btnVidChange']) $(id).addEventListener('click', () => $('fileVideo').click());
  $('fileVideo').addEventListener('change', e => { load(e.target.files[0]); e.target.value = ''; });
  for (const id of ['vidFrom', 'vidTo', 'vidEvery', 'vidPrefix', 'vidFov', 'vidDense']) $(id).addEventListener('input', sync);
  $('vidAuto').addEventListener('change', sync);
  $('vidFromNow').addEventListener('click', () => { $('vidFrom').value = vid.currentTime.toFixed(2); sync(); });
  $('vidToNow').addEventListener('click', () => { $('vidTo').value = vid.currentTime.toFixed(2); sync(); });
  $('vidFmt').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { fmt = b.dataset.v; sync(); } });
  $('btnVidAdd').addEventListener('click', addToStitching);
  $('btnVidSave').addEventListener('click', saveToFolder);
  $('btnVidStop').addEventListener('click', () => { if (busy) busy.stop = true; });
  $('btnCloseVid').addEventListener('click', close);
  dlg.addEventListener('pointerdown', e => { if (e.target === dlg && !busy) close(); });
  let depth = 0;
  function highlight(on) { for (const el of [drop, vid]) el.classList.toggle('dropping', on); }
  dlg.addEventListener('dragenter', e => { e.preventDefault(); if (!busy && ++depth === 1) highlight(true); });
  dlg.addEventListener('dragover', e => { e.preventDefault(); if (busy && e.dataTransfer) e.dataTransfer.dropEffect = 'none'; });
  dlg.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; highlight(false); } });
  dlg.addEventListener('drop', e => {
    e.preventDefault(); e.stopPropagation(); depth = 0; highlight(false);
    const f = [...(e.dataTransfer ? e.dataTransfer.files : [])].find(x => x.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv)$/i.test(x.name));
    if (f) load(f);
  });

  function open(f) { dlg.hidden = false; if (f) load(f); sync(); }
  function close() {
    if (busy) busy.stop = true;
    cancelLoad(); depth = 0; highlight(false);
    vid.pause(); dlg.hidden = true;
  }
  return { open, close, load, get busy() { return !!busy; }, get frames() { return times(); } };
}
