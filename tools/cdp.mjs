// 极简 CDP 驱动: node cdp.mjs <html> <steps.mjs>
import { spawn } from 'child_process'; import fs from 'fs'; import path from 'path'; import { pathToFileURL } from 'url';
const [,, html, stepsFile] = process.argv;
const port = 9333 + Math.floor(Math.random() * 500);
const prof = path.resolve('tools/chrome-prof'); fs.mkdirSync(prof, { recursive: true });
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--window-size=1400,860', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let tgt; for (let i = 0; i < 60; i++) { try { tgt = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page'); if (tgt) break; } catch {} await sleep(200); }
const ws = new WebSocket(tgt.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let id = 0; const pend = new Map(); const logs = [];
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } else if (d.method === 'Runtime.exceptionThrown') logs.push('EXC ' + JSON.stringify(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text)); else if (d.method === 'Runtime.consoleAPICalled') logs.push(d.params.type + ' ' + d.params.args.map(a => a.value ?? a.description).join(' ')); };
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Runtime.enable'); await send('Page.enable');
const api = {
  sleep,
  async size(w, h) { await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await sleep(300); },
  async ev(expr) { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text)); return r.result.result.value; },
  async shot(name) { await sleep(450); const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(name, Buffer.from(r.result.data, 'base64')); console.log('shot', name); },
  async mouse(type, x, y, button = 'left', mods = 0) { await send('Input.dispatchMouseEvent', { type, x, y, button, buttons: type === 'mouseReleased' ? 0 : (button === 'left' ? 1 : button === 'right' ? 2 : 4), clickCount: 1, modifiers: mods }); },
  async drag(x0, y0, x1, y1, button = 'left', steps = 12) { await this.mouse('mouseMoved', x0, y0, 'none'); await this.mouse('mousePressed', x0, y0, button); for (let i = 1; i <= steps; i++) await this.mouse('mouseMoved', x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps, button); await this.mouse('mouseReleased', x1, y1, button); await sleep(250); },
  async key(key, code, vk) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk }); },
  async files(sel, paths) { const doc = await send('DOM.getDocument'); const q = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: sel }); await send('DOM.setFileInputFiles', { nodeId: q.result.nodeId, files: paths }); },
  async raw(method, params) { return send(method, params); },
  logs,
};
await api.size(1400, 860);
await send('Page.navigate', { url: pathToFileURL(path.resolve(html)).href }); await sleep(2500);
try { const steps = await import(pathToFileURL(path.resolve(stepsFile)).href); await steps.default(api); }
catch (e) { console.log('STEP ERROR', e.message); }
console.log('--- console/exceptions:'); console.log(logs.join('\n') || '(none)');
ws.close(); chrome.kill();
