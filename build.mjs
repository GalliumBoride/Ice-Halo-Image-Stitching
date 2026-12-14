// 构建: src/ → dist/IceHaloImageStitching.html (单文件, 内联 CSS + JS + Worker; 双击即可离线运行, 任何系统),
//       另拷一份到 docs/index.html 供 GitHub Pages 发布.
//   node build.mjs           一次构建
//   node build.mjs --watch   改动 src/ 自动重建
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const src = p => path.join(root, 'src', p);
const outFile = path.join(root, 'dist', 'IceHaloImageStitching.html');

async function bundle(entry, extra = {}) {
  const r = await esbuild.build({
    entryPoints: [entry], bundle: true, write: false, minify: true,
    format: 'iife', target: ['es2020'], legalComments: 'none', charset: 'utf8', ...extra,
  });
  return r.outputFiles[0].text;
}

async function build() {
  const t0 = Date.now();
  const worker = await bundle(src('worker.js'));
  const vidWorker = await bundle(src('vidworker.js'));            // 视频自动对齐的配准 Worker
  // 预烘焙的晕弧表 (tools/bake-arcs.mjs; 已是区间编码, 再压不小): base64 内联
  const bakedBin = fs.readFileSync(path.join(root, 'src', 'baked', 'arcs.bin'));
  const bakedB64 = bakedBin.toString('base64');
  const bakedIndex = fs.readFileSync(path.join(root, 'src', 'baked', 'arcs.json'), 'utf8');
  const main = await bundle(src('app/main.js'), { define: { WORKER_SRC: JSON.stringify(worker), VID_WORKER_SRC: JSON.stringify(vidWorker), BAKED_INDEX: bakedIndex, BAKED_B64: JSON.stringify(bakedB64) } });
  const css = (await esbuild.build({
    entryPoints: [src('app/style.css')], bundle: true, write: false, minify: true, charset: 'utf8',
  })).outputFiles[0].text;
  let html = fs.readFileSync(src('app/index.html'), 'utf8');
  html = html.replace('/*__CSS__*/', () => css)
             .replace('/*__JS__*/', () => main.replace(/<\/script/gi, '<\\/script'));
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, html);
  // GitHub Pages 从 docs/ 发布: 同一个文件再放一份当首页
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'index.html'), html);
  console.log(`built ${path.relative(root, outFile)}  ${(html.length / 1024).toFixed(0)} KB (baked arcs ${(bakedB64.length / 1024).toFixed(0)} KB)  ${Date.now() - t0} ms`);
}

await build();
if (process.argv.includes('--watch')) {
  let timer = 0;
  fs.watch(path.join(root, 'src'), { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => build().catch(e => console.error(e.message)), 80);
  });
  console.log('watching src/ …');
}
