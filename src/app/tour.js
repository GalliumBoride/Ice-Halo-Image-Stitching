// 新手教程: 用三张示例照片带着访客把整个流程做一遍. 每一步把界面上的一样东西圈出来 (其余变暗, 不挡点击),
// 旁边一张卡片说「它是干什么的 → 现在请你做什么」; 要动手的步骤等访客自己做完 (或点「替我做」) 就自动进下一步.
// 引擎同 Light-Point-Trace 的 tour.js; 文字在 locales 的 tour.* 里. 第一次来自动弹出欢迎卡, 顶栏「教程」随时重来.
//
// api (main.js 提供): { S, t, cur, addSamples, place, setMode, setOpen, preset, doExport, refresh, setSun, aimSun(P), selectPhoto(i),
//                       exported(), closeDialogs(), markSeen() }

import { SAMPLES, SAMPLE_SUN } from './samples.js';

const $ = id => document.getElementById(id);

function steps(api) {
  const { S } = api;
  const samples = () => S.photos.filter(p => p.sample);
  const truthOf = P => (SAMPLES.find(s => s.name === P.name) || {}).truth;
  const sampleAt = i => S.photos.find(p => p.sample && p.name === SAMPLES[i].name);
  const near = (P, tr, tol = 1.5) => P && tr && Math.abs(P.az - tr.az) < tol && Math.abs(P.el - tr.el) < tol;
  /** 对齐某一张示例照片: 选中它 (还没放上的话) */
  const focus = i => {
    const P = sampleAt(i);
    if (!P) return null;
    if (S.mode !== 'align') api.setMode('align');
    const k = S.photos.indexOf(P);
    if (S.cur !== k) api.selectPhoto(k);
    api.setOpen('step3', true);
    return P;
  };
  /** 示例的太阳高度是 24°; 访客上下拖过以后放回去 (还没锁的时候) */
  const fixSun = () => { if (!S.sun.locked && Math.abs(S.sun.alt - SAMPLE_SUN) > 1e-6) api.setSun(SAMPLE_SUN); };
  const alignTruth = (i, placeIt) => {
    const P = focus(i), tr = P && truthOf(P);
    if (!P) return;
    if (P.placed) return;
    fixSun();
    Object.assign(P, { az: tr.az, el: tr.el, roll: tr.roll, touched: true });
    if (placeIt) api.place(); else api.refresh();
  };
  let az0 = 0, view0 = '';
  return [
    { id: 'welcome', target: () => null, welcome: true },
    { id: 'samples', target: () => (S.photos.length ? $('film') : $('btnSampleE')),
      enter: () => { if (S.mode !== 'align') api.setMode('align'); },
      wait: () => samples().length >= SAMPLES.length, doIt: () => api.addSamples() },
    { id: 'film', target: () => $('film') },
    { id: 'guides', target: () => $('guideChips').parentElement,
      enter: () => { api.setMode('align'); api.setOpen('step1', true); $('setup').scrollTo({ top: 0, behavior: 'smooth' }); },
      wait: () => !!S.guides.arcs.tangent, doIt: () => { S.guides.arcs.tangent = true; api.requestArcs(); api.refresh(); } },
    { id: 'more', target: () => $('moreGuides'), enter: () => { $('moreGuides').open = true; } },
    { id: 'sun', target: () => $('step2'),
      enter: () => { $('moreGuides').open = false; api.setOpen('step2', true); } },
    { id: 'photo', target: () => $('phPanel'), enter: () => { focus(0); } },
    { id: 'drag', target: () => $('plot'),
      enter: () => { const P = focus(0); az0 = P ? P.az : 0; },
      wait: () => { const P = sampleAt(0); return !!P && (Math.abs(P.az - az0) > 2 || P.placed); },
      doIt: () => { const P = focus(0); if (P && !P.placed) { P.az = az0 - 12; P.touched = true; api.refresh(); } } },
    { id: 'sunclick', target: () => $('btnPickSun'),
      enter: () => { focus(0); fixSun(); },
      wait: () => { const P = sampleAt(0); return !!P && (P.placed || near(P, truthOf(P))); },
      doIt: () => { const P = focus(0), tr = P && truthOf(P); if (P && !P.placed) { fixSun(); Object.assign(P, { az: tr.az, el: tr.el, touched: true }); api.refresh(); } } },
    { id: 'rotate', target: () => $('plot'),
      enter: () => focus(0),
      wait: () => { const P = sampleAt(0); return !!P && (P.placed || Math.abs(P.roll - truthOf(P).roll) < 0.5); },
      doIt: () => alignTruth(0, false) },
    { id: 'check', target: () => $('plot') },
    { id: 'touchmode', touch: true, target: () => $('touchSeg'), enter: () => focus(0) },
    { id: 'move', target: () => (api.isPhone() ? $('moveSeg2') : $('moveSeg')), enter: () => { if (api.isPhone()) api.setOpen('step3', true); } },
    { id: 'place', target: () => $('btnPlace'),
      enter: () => focus(0),
      wait: () => { const P = sampleAt(0); return !!P && P.placed; },
      doIt: () => alignTruth(0, true) },
    { id: 'second', target: () => $('plot'),
      enter: () => focus(1),
      wait: () => { const P = sampleAt(1); return !!P && P.placed; },
      doIt: () => alignTruth(1, true) },
    { id: 'third', target: () => $('plot'),
      enter: () => focus(2),
      wait: () => samples().every(p => p.placed),
      doIt: () => alignTruth(2, true) },
    { id: 'pano', target: () => $('plot'), enter: () => { if (S.mode !== 'pano' && S.photos.some(p => p.placed)) api.setMode('pano'); } },
    { id: 'presets', target: () => document.querySelector('[data-preset="zenith"]').parentElement,
      enter: () => { if (S.mode !== 'pano') api.setMode('pano'); api.setOpen('step4', true); view0 = JSON.stringify(S.view); },
      wait: () => JSON.stringify(S.view) !== view0, doIt: () => api.preset('equi') },
    { id: 'selected', target: () => ($('selPanel').hidden ? $('step4') : $('selPanel')),
      enter: () => { if (S.mode !== 'pano') api.setMode('pano'); const P = sampleAt(1); if (P && P.placed) api.selectPhoto(S.photos.indexOf(P)); } },
    { id: 'export', target: () => $('btnExport'),
      enter: () => { if (S.mode !== 'pano') api.setMode('pano'); api.setOpen('step5', true); $('btnExport').scrollIntoView({ block: 'nearest' }); },
      wait: () => !!api.exported() && !$('dlgExport').hidden, doIt: () => api.doExport() },
    { id: 'describe', target: () => ($('dlgExport').hidden ? null : $('expText')) },
    { id: 'project', target: () => (api.isPhone() ? $('btnMore') : $('btnSave')), enter: () => api.closeDialogs() },
    { id: 'video', target: () => (api.isPhone() ? $('btnMore') : $('btnVideo')) },
    { id: 'limits', target: () => null, last: true },
  ].filter(st => !st.touch || api.isTouch);
}

export function createTour(api) {
  const { t } = api;
  let list = null, idx = -1, root = null, spot = null, card = null, raf = 0, doneAt = 0, armed = true, lastRect = '';

  function build() {
    root = document.createElement('div');
    root.className = 'tour';
    root.innerHTML = '<div class="tour-spot"></div><div class="tour-card" role="dialog" aria-modal="false"></div>';
    document.body.append(root);
    spot = root.querySelector('.tour-spot');
    card = root.querySelector('.tour-card');
    document.addEventListener('keydown', e => { if (idx >= 0 && e.key === 'Escape') close(); });
  }
  const bodyKey = id => {
    const base = `tour.${id}.b`;
    if (api.isPhone() && api.has(base + 'P')) return base + 'P';
    if (api.isTouch && api.has(base + 'T')) return base + 'T';
    return base;
  };
  const btn = (cls, label, fn) => {
    const b = document.createElement('button');
    b.className = 'btn ' + cls; b.textContent = label;
    b.addEventListener('click', fn);
    return b;
  };

  function render() {
    const st = list[idx], n = list.length;
    card.textContent = '';
    card.classList.toggle('center', !st.target());
    if (!st.welcome && !st.last) {
      const meta = document.createElement('div');
      meta.className = 'tour-meta';
      meta.innerHTML = `<span>${t('tour.step', { i: idx, n: n - 2 })}</span>`;
      const bar = document.createElement('i'); bar.style.width = (100 * idx / (n - 2)).toFixed(1) + '%';
      const track = document.createElement('b'); track.append(bar);
      meta.append(track);
      card.append(meta);
    }
    const h = document.createElement('h4'); h.textContent = t(api.isTouch && api.has(`tour.${st.id}.tT`) ? `tour.${st.id}.tT` : `tour.${st.id}.t`);
    const p = document.createElement('div'); p.className = 'tour-body'; p.innerHTML = t(bodyKey(st.id));
    card.append(h, p);
    if (st.wait) {
      const ok = document.createElement('div');
      ok.className = 'tour-ok'; ok.textContent = t('tour.ok'); ok.hidden = !st.wait();
      card.append(ok);
    }
    const row = document.createElement('div'); row.className = 'tour-btns';
    if (st.welcome) {
      row.append(btn('ghost', t('tour.later'), () => close()), btn('primary', t('tour.start'), () => go(1)));
    } else if (st.last) {
      row.append(btn('ghost', t('tour.back'), () => go(idx - 1)), btn('primary', t('tour.finish'), () => close()));
    } else {
      const skip = btn('link', t('tour.skip'), () => close());
      skip.classList.add('tour-skip');
      row.append(skip, btn('ghost', t('tour.back'), () => go(idx - 1)));
      if (st.doIt && !st.wait()) row.append(btn('ghost', t('tour.doIt'), () => { st.doIt(); }));
      row.append(btn('primary', t('tour.next'), () => go(idx + 1)));
    }
    card.append(row);
    place(true);
  }

  /** 圈出目标, 卡片放在它旁边空得最多的一侧 (放不下就叠在目标里靠角) */
  function place(force) {
    const st = list[idx], el = st.target();
    const vw = window.innerWidth, vh = window.innerHeight, pad = 6, gap = 12, cw = Math.min(360, vw - 24);
    const r = el && el.getClientRects().length ? el.getBoundingClientRect() : null;
    const key = [r ? r.left : -1, r ? r.top : -1, r ? r.width : 0, r ? r.height : 0, vw, vh].map(Math.round).join(',');
    if (!force && key === lastRect) return;
    lastRect = key;
    if (vw <= 760) { placePhone(r, vw, vh); return; }
    card.style.width = cw + 'px';
    const ch = card.offsetHeight;
    if (!r) {
      spot.style.cssText = `left:${vw / 2}px;top:${vh / 2}px;width:0;height:0`;
      card.style.left = Math.round((vw - cw) / 2) + 'px';
      card.style.top = Math.round(Math.max(12, (vh - ch) / 2)) + 'px';
      return;
    }
    const L = Math.max(4, r.left - pad), T = Math.max(4, r.top - pad);
    const W = Math.min(vw - 4, r.right + pad) - L, H = Math.min(vh - 4, r.bottom + pad) - T;
    spot.style.cssText = `left:${L}px;top:${T}px;width:${W}px;height:${H}px`;
    const room = { right: vw - (L + W) - gap - 4, left: L - gap - 4, bottom: vh - (T + H) - gap, top: T - gap };
    let x, y, w = cw, h = ch;
    const narrow = side => { w = Math.floor(room[side]); card.style.width = w + 'px'; h = card.offsetHeight; return h <= vh - 24; };
    if (room.right >= cw) { x = L + W + gap; y = T; }
    else if (room.left >= cw) { x = L - gap - cw; y = T; }
    else if (room.bottom >= ch) { x = L; y = T + H + gap; }
    else if (room.top >= ch) { x = L; y = T - gap - ch; }
    else if (room.right >= 260 && room.right >= room.left && narrow('right')) { x = L + W + gap; y = T; }
    else if (room.left >= 260 && narrow('left')) { x = L - gap - w; y = T; }
    else { w = cw; card.style.width = cw + 'px'; h = card.offsetHeight; x = L + W - cw - 16; y = T + 16; }    // 目标太大 (整张画面): 叠在它右上角
    x = Math.max(12, Math.min(vw - w - 12, x));
    y = Math.max(12, Math.min(vh - h - 12, y));
    card.style.left = Math.round(x) + 'px';
    card.style.top = Math.round(y) + 'px';
  }

  function placePhone(r, vw, vh) {
    card.style.width = (vw - 16) + 'px';
    card.style.left = '8px';
    const ch = card.offsetHeight;
    if (!r) { spot.style.cssText = `left:${vw / 2}px;top:${vh / 2}px;width:0;height:0`; card.style.top = Math.round(Math.max(8, (vh - ch) / 2)) + 'px'; return; }
    const L = Math.max(2, r.left - 4), T = Math.max(2, r.top - 4), W = Math.min(vw - 2, r.right + 4) - L, H = Math.min(vh - 2, r.bottom + 4) - T;
    spot.style.cssText = `left:${L}px;top:${T}px;width:${W}px;height:${H}px`;
    let y;
    if (T + H + 8 + ch <= vh - 8) y = T + H + 8;                 // 目标下面放得下
    else if (T - 8 - ch >= 8) y = T - 8 - ch;                    // 上面放得下
    else y = vh - ch - 8;                                        // 都放不下 (目标很大): 贴着屏幕底边
    card.style.top = Math.round(Math.max(8, y)) + 'px';
  }

  function tick() {
    raf = requestAnimationFrame(tick);
    if (idx < 0) return;
    const st = list[idx];
    place(false);
    const ok = !!(st.wait && st.wait());
    if (ok && !doneAt) { doneAt = performance.now(); render(); }                     // 做到了: 打勾, 稍停一下自动下一步
    else if (!ok && doneAt) { doneAt = 0; armed = true; render(); }                  // 又改回去了: 重新等
    if (doneAt && armed && performance.now() - doneAt > 1100) { doneAt = 0; go(idx + 1); }
  }

  function go(i) {
    if (!list || i < 0 || i >= list.length) return;
    idx = i; doneAt = 0; lastRect = '';
    const st = list[i];
    try { if (st.enter) st.enter(); } catch (e) { console.error(e); }
    armed = !(st.wait && st.wait());                                                  // 进来时就已经做到: 只打勾, 不自动往下跳
    if (!armed) doneAt = performance.now();
    const el = st.target();
    if (el && el.scrollIntoView) {
      if (api.isPhone()) { if (!el.closest('.bar, .modal')) el.scrollIntoView({ block: el.id === 'plot' ? 'start' : 'center', behavior: 'smooth' }); }
      else if (el.closest('.panel')) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    render();
  }

  function open(at = 0) {
    if (!root) build();
    list = steps(api);
    root.hidden = false;
    if (!raf) tick();
    go(at);
  }
  function close() {
    idx = -1;
    if (root) root.hidden = true;
    cancelAnimationFrame(raf); raf = 0;
    api.markSeen();
  }
  return { open, close, get active() { return idx >= 0; }, get step() { return list && idx >= 0 ? list[idx].id : null; }, relocalize() { if (idx >= 0) render(); } };
}
