// 晕弧 Worker: 主线程发来 { job, sun, n, items: [{ id, part, specs }] }, 逐份回 { job, id, part, sun, lines, ms }.
import { traceArcs } from './arcs.js';

onmessage = e => {
  const { job, sun, n, items } = e.data;
  for (const it of items) {
    let lines = [];
    const t0 = performance.now();
    try { lines = traceArcs(it.specs, sun, n || 1.31); } catch (err) { lines = []; }
    postMessage({ job, id: it.id, part: it.part, sun, lines, ms: performance.now() - t0 }, lines.map(l => l.buffer));
  }
  postMessage({ job, done: true });
};
