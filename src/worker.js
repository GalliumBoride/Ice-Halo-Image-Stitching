// 晕弧 Worker: 主线程发来 { job, sun, n, items: [{ id, preset | specs }] }, 逐条回 { job, id, sun, lines }.
import { traceArcs, ARC_PRESETS } from './arcs.js';

onmessage = e => {
  const { job, sun, n, items } = e.data;
  for (const it of items) {
    let lines = [];
    try { lines = traceArcs(it.preset ? ARC_PRESETS[it.preset] : it.specs, sun, n || 1.31); } catch (err) { lines = []; }
    postMessage({ job, id: it.id, sun, lines }, lines.map(l => l.buffer));
  }
  postMessage({ job, done: true });
};
