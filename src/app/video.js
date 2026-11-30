// 视频拆帧: 选一段视频, 每隔几秒取一帧, 直接加进拼接, 或存进一个文件夹 (浏览器不支持写文件夹时打包成 .zip 下载).
// 解码交给浏览器自己的 <video>: 跳到时刻 → 等 seeked → 画到画布 → 编码成 JPEG / PNG. 视频不离开本机.
//
// api (main.js 提供): { t, addFiles(File[]), toast(msg), download(blob, name) }

import { ZipWriter } from './zip.js';

const $ = id => document.getElementById(id);
const MAX_FRAMES = 600, MAX_ADD = 120;

export function createVideoTool(api) {
  const { t } = api;
  const dlg = $('dlgVideo'), vid = $('vidEl'), drop = $('vidDrop');
  let file = null, url = null, fmt = 'jpeg', busy = null;

  const num = id => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : 0; };
  const base = () => ($('vidPrefix').value.trim() || 'frame').replace(/[\\/:*?"<>|]+/g, '_');
  const stamp = sec => { const m = Math.floor(sec / 60), s = sec - 60 * m; return `${String(m).padStart(2, '0')}m${s.toFixed(2).padStart(5, '0')}s`; };
  const nameOf = (sec, i) => `${base()}_${String(i + 1).padStart(3, '0')}_${stamp(sec)}.${fmt === 'png' ? 'png' : 'jpg'}`;

  function times() {
    if (!file || !Number.isFinite(vid.duration)) return [];
    const dur = vid.duration, a = Math.max(0, Math.min(num('vidFrom'), dur)), b = Math.max(a, Math.min(num('vidTo') || dur, dur)), step = Math.max(0.04, num('vidEvery'));
    const out = [];
    for (let x = a; x <= b + 1e-6 && out.length < MAX_FRAMES; x += step) out.push(Math.min(x, Math.max(0, dur - 0.02)));
    return out;
  }
  function sync() {
    const n = times().length, has = !!file && Number.isFinite(vid.duration);
    drop.hidden = !!file; vid.hidden = !file;
    $('vidCount').textContent = has ? t('vid.count', { n }) : '';
    $('vidNameEg').textContent = has ? t('vid.nameEg', { name: nameOf(times()[0] || 0, 0) }) : '';
    $('vidMeta').textContent = has ? `${file.name} · ${vid.videoWidth} × ${vid.videoHeight} · ${vid.duration.toFixed(1)} s` : '';
    for (const b of $('vidFmt').children) b.classList.toggle('on', b.dataset.v === fmt);
    for (const id of ['btnVidAdd', 'btnVidSave']) $(id).disabled = !has || !n || !!busy;
    $('vidProg').hidden = !busy;
  }
  function load(f) {
    if (!f) return;
    if (url) URL.revokeObjectURL(url);
    file = f; url = URL.createObjectURL(f);
    $('vidPrefix').value = f.name.replace(/\.[^.]+$/, '');
    $('vidNote').textContent = '';
    vid.src = url;
    const ready = () => {
      $('vidFrom').value = 0; $('vidTo').value = vid.duration.toFixed(1);
      const every = vid.duration > 120 ? 5 : vid.duration > 30 ? 2 : 1;
      $('vidEvery').value = every;
      sync();
    };
    vid.onloadedmetadata = () => {
      if (Number.isFinite(vid.duration)) { ready(); return; }
      // 有些 WebM (屏幕录制、MediaRecorder) 头里没有时长: 跳到很远处让浏览器自己算出来, 再回到开头
      const fix = () => {
        if (!Number.isFinite(vid.duration)) return;
        vid.removeEventListener('durationchange', fix);
        vid.addEventListener('seeked', () => ready(), { once: true });
        vid.currentTime = 0;
      };
      vid.addEventListener('durationchange', fix);
      vid.currentTime = 1e101;
    };
    vid.onerror = () => { $('vidNote').textContent = t('vid.cantPlay', { name: f.name }); file = null; sync(); };
    sync();
  }

  function seek(sec) {
    return new Promise((res, rej) => {
      const done = () => { clearTimeout(tm); vid.removeEventListener('seeked', done); res(); };
      const tm = setTimeout(() => { vid.removeEventListener('seeked', done); rej(new Error('seek timeout')); }, 8000);
      vid.addEventListener('seeked', done);
      vid.currentTime = sec;
    });
  }
  /** 逐帧取出: 每帧回调 onFrame(blob, name, i, n) */
  async function extract(onFrame) {
    const ts = times(), cv = document.createElement('canvas'), g = cv.getContext('2d');
    cv.width = vid.videoWidth; cv.height = vid.videoHeight;
    vid.pause();
    busy = { stop: false };
    sync();
    try {
      for (let i = 0; i < ts.length; i++) {
        if (busy.stop) break;
        await seek(ts[i]);
        g.drawImage(vid, 0, 0, cv.width, cv.height);
        const blob = await new Promise(r => cv.toBlob(r, fmt === 'png' ? 'image/png' : 'image/jpeg', 0.94));
        await onFrame(blob, nameOf(ts[i], i), i, ts.length);
        $('vidBar').style.width = (100 * (i + 1) / ts.length).toFixed(1) + '%';
        $('vidProgText').textContent = t('vid.progress', { i: i + 1, n: ts.length });
      }
      return !busy.stop;
    } finally { busy = null; sync(); }
  }

  async function addToStitching() {
    const n = times().length;
    if (n > MAX_ADD) { $('vidNote').textContent = t('vid.tooMany', { n, max: MAX_ADD }); return; }
    const files = [];
    const ok = await extract(async (blob, name) => { files.push(new File([blob], name, { type: blob.type, lastModified: Date.now() })); });
    if (!files.length) return;
    dlg.hidden = true;
    await api.addFiles(files);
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
  $('btnVidPick').addEventListener('click', () => $('fileVideo').click());
  $('fileVideo').addEventListener('change', e => { load(e.target.files[0]); e.target.value = ''; });
  for (const id of ['vidFrom', 'vidTo', 'vidEvery', 'vidPrefix']) $(id).addEventListener('input', sync);
  $('vidFromNow').addEventListener('click', () => { $('vidFrom').value = vid.currentTime.toFixed(2); sync(); });
  $('vidToNow').addEventListener('click', () => { $('vidTo').value = vid.currentTime.toFixed(2); sync(); });
  $('vidFmt').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { fmt = b.dataset.v; sync(); } });
  $('btnVidAdd').addEventListener('click', addToStitching);
  $('btnVidSave').addEventListener('click', saveToFolder);
  $('btnVidStop').addEventListener('click', () => { if (busy) busy.stop = true; });
  $('btnCloseVid').addEventListener('click', close);
  dlg.addEventListener('pointerdown', e => { if (e.target === dlg && !busy) close(); });
  let depth = 0;
  dlg.addEventListener('dragenter', e => { e.preventDefault(); depth++; drop.classList.add('dropping'); });
  dlg.addEventListener('dragover', e => e.preventDefault());
  dlg.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; drop.classList.remove('dropping'); } });
  dlg.addEventListener('drop', e => {
    e.preventDefault(); e.stopPropagation(); depth = 0; drop.classList.remove('dropping');
    const f = [...(e.dataTransfer ? e.dataTransfer.files : [])].find(x => x.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv)$/i.test(x.name));
    if (f) load(f);
  });

  function open(f) { dlg.hidden = false; if (f) load(f); sync(); }
  function close() { if (busy) busy.stop = true; vid.pause(); dlg.hidden = true; }
  return { open, close, load, get busy() { return !!busy; }, get frames() { return times(); } };
}
