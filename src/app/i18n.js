// 界面语言: 英文与简体中文 (中国用户默认中文, 见 detectLang). 文字都在 locales/*.js, 两份的键完全相同 (tools/check-locales.mjs 检查).
// t('键', {变量}) 取当前语言. HTML 里带 data-i18n / data-i18n-title / -aria / -ph 的元素由 applyI18n 换字.

import zhCN from './locales/zh-CN.js';
import en from './locales/en.js';

export const LANGS = [
  { code: 'en', label: 'English', dict: en },
  { code: 'zh-CN', label: '中文', dict: zhCN },
];
let cur = LANGS[0];

/**
 * 打开时用哪种语言: 访客自己选过的优先 (记在本机); 否则中国用户默认中文, 其余英文.
 * 中国用户 = 浏览器的首选语言是中文, 或者时区在中国 (英文界面的浏览器、人在国内也算).
 */
export function detectLang(saved) {
  if (saved && LANGS.some(l => l.code === saved)) return saved;
  return prefersChinese() ? 'zh-CN' : 'en';
}
function prefersChinese() {
  try {
    const first = (navigator.languages && navigator.languages[0]) || navigator.language || '';
    if (/^zh\b/i.test(first)) return true;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    return tz === 'PRC' || /^Asia\/(Shanghai|Chongqing|Chungking|Harbin|Urumqi|Kashgar)$/.test(tz);
  } catch (e) { return false; }
}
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
