// 两份语言文件的键必须完全相同: node tools/check-locales.mjs
import en from '../src/app/locales/en.js';
import zh from '../src/app/locales/zh-CN.js';
import fs from 'node:fs';
const a = Object.keys(en.ui), b = Object.keys(zh.ui);
const onlyEn = a.filter(k => !(k in zh.ui)), onlyZh = b.filter(k => !(k in en.ui));
const html = fs.readFileSync(new URL('../src/app/index.html', import.meta.url), 'utf8');
const used = [...html.matchAll(/data-i18n(?:-title|-aria|-ph)?="([^"]+)"/g)].map(m => m[1]);
const missing = [...new Set(used)].filter(k => !(k in en.ui));
if (onlyEn.length) console.log('only in en:', onlyEn.join(', '));
if (onlyZh.length) console.log('only in zh-CN:', onlyZh.join(', '));
if (missing.length) console.log('used in index.html but not defined:', missing.join(', '));
const bad = onlyEn.length + onlyZh.length + missing.length;
console.log(bad ? 'locales: ' + bad + ' problem(s)' : 'locales ok: ' + a.length + ' keys');
process.exit(bad ? 1 : 0);
