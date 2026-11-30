// 界面语言: 英文 (默认) 与简体中文. 文字都在 locales/*.js, 两份的键完全相同 (tools/check-locales.mjs 检查).
// t('键', {变量}) 取当前语言. HTML 里带 data-i18n / data-i18n-title / -aria / -ph 的元素由 applyI18n 换字.

import zhCN from './locales/zh-CN.js';
import en from './locales/en.js';

export const LANGS = [
  { code: 'en', label: 'English', dict: en },
  { code: 'zh-CN', label: '中文', dict: zhCN },
];
let cur = LANGS[0];

/** 访客自己选过的语言; 否则一律英文 (不看浏览器语言) */
export function detectLang(saved) { return saved && LANGS.some(l => l.code === saved) ? saved : 'en'; }
export function setLang(code) {
  cur = LANGS.find(l => l.code === code) || LANGS[0];
  document.documentElement.lang = cur.code;
  return cur.code;
}
export const lang = () => cur.code;
export const has = key => cur.dict.ui[key] !== undefined || en.ui[key] !== undefined;

export function t(key, vars) {
  let s = cur.dict.ui[key];
  if (s === undefined) s = en.ui[key];
  if (s === undefined) return key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m));
  return s;
}

/** 'a:甲|b:乙' → { a: '甲', b: '乙' } */
export function tMap(key) {
  const out = {};
  for (const part of t(key).split('|')) { const i = part.indexOf(':'); if (i > 0) out[part.slice(0, i)] = part.slice(i + 1); }
  return out;
}

export function applyI18n(root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) {
    const s = t(el.dataset.i18n);
    if (s.includes('<')) el.innerHTML = s; else el.textContent = s;
  }
  for (const [attr, name] of [['data-i18n-title', 'title'], ['data-i18n-aria', 'aria-label'], ['data-i18n-ph', 'placeholder']])
    for (const el of root.querySelectorAll(`[${attr}]`)) el.setAttribute(name, t(el.getAttribute(attr)));
}
