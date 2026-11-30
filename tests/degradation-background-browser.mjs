import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createApp } from '../server.mjs';

const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'degradation-background-browser-'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, message) {
  for (let i = 0; i < 150; i++) { if (await check()) return; await sleep(100); }
  throw new Error(message);
}
let app, chrome, ws, mock, calls = 0;
try {
  mock = http.createServer(async (req, res) => {
    for await (const chunk of req) { void chunk; }
    calls++;
    const timer = setTimeout(() => {
      if (res.destroyed) return;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: '最終回答：23' } }] }));
    }, 200);
    res.on('close', () => clearTimeout(timer));
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  app = await createApp({ dataDir: path.join(temp, 'data'), outputDir: path.join(temp, 'results') });
  const url = await app.listen();
  const post = (route, value) => fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': app.token }, body: JSON.stringify(value) });
  await post('/api/provider', { name: '后台检测测试', type: 'openai', baseUrl: 'http://127.0.0.1:' + mock.address().port, model: 'mock-model', apiKey: 'browser-background-secret' });
  const serverPlan = () => fetch(url + '/api/degradation-plan').then(r => r.json());
  let browser;
  for (const file of ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']) {
    try { await fs.access(file); browser = file; break; } catch {}
  }
  if (!browser) throw new Error('没有可用的 Chrome 或 Edge。');
  const profile = path.join(temp, 'profile');
  chrome = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
  await until(async () => { try { await fs.access(path.join(profile, 'DevToolsActivePort')); return true; } catch { return false; } }, '浏览器未启动');
  const port = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0];
  const version = await fetch('http://127.0.0.1:' + port + '/json/version').then(r => r.json());
  ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  let id = 0, sessionId, targetId;
  const pending = new Map(), errors = [];
  ws.addEventListener('message', e => {
    const message = JSON.parse(e.data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
    if (message.id && pending.has(message.id)) {
      const p = pending.get(message.id); pending.delete(message.id); clearTimeout(p.timer);
      message.error ? p.reject(new Error(message.error.message)) : p.resolve(message.result);
    }
  });
  const call = (method, params = {}, browserCall = false) => new Promise((resolve, reject) => {
    const n = ++id;
    const timer = setTimeout(() => { pending.delete(n); reject(new Error('CDP 超时：' + method)); }, 20000);
    pending.set(n, { resolve, reject, timer });
    ws.send(JSON.stringify({ id: n, method, params, ...(!browserCall && sessionId ? { sessionId } : {}) }));
  });
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result?.value;
  };
  const click = id => evaluate('document.getElementById(' + JSON.stringify(id) + ').click()');
  const shot = async name => {
    const result = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await fs.mkdir('.test-output', { recursive: true });
    await fs.writeFile(path.resolve('.test-output', name + '.png'), Buffer.from(result.data, 'base64'));
  };
  async function openPage() {
    ({ targetId } = await call('Target.createTarget', { url: 'about:blank' }, true));
    ({ sessionId } = await call('Target.attachToTarget', { targetId, flatten: true }, true));
    await call('Page.enable'); await call('Runtime.enable');
    await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await call('Page.navigate', { url });
    await until(() => evaluate('Boolean(window.studioState?.token)'), '页面未就绪');
    await click('degradation-nav');
  }
  async function start(rounds) {
    await evaluate(`
      document.querySelector('#degradation-provider-list input').checked = true;
      document.querySelector('#degradation-provider-list input').dispatchEvent(new Event('change', { bubbles: true }));
      const now = new Date();
      document.getElementById('degradation-start').value = new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      document.getElementById('degradation-rounds').value = '${rounds}';
      document.getElementById('degradation-interval').value = '0.017';
      document.getElementById('degradation-form').requestSubmit();
    `);
  }
  await openPage();
  await click('settings-button'); await click('background-settings-tab');
  assert.equal(await evaluate('document.getElementById("degradation-background-enabled").value'), 'false');
  await evaluate('document.getElementById("degradation-background-enabled").value="true"; document.getElementById("background-form").requestSubmit()');
  await until(() => evaluate('document.getElementById("background-saved-status").textContent.includes("已开启")'), '开启设置未保存');
  await shot('background-settings-desktop');
  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await sleep(100);
  assert.equal(await evaluate('document.getElementById("settings-dialog").scrollWidth <= document.getElementById("settings-dialog").clientWidth'), true);
  assert.equal(await evaluate('(()=>{const r=document.getElementById("save-background").getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight})()'), true);
  await shot('background-settings-mobile');
  await click('close-settings');
  await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await start(3);
  await until(async () => (await serverPlan()).plan?.active, '后台计划未启动');
  await until(() => calls > 0, '供应商请求未开始');
  await call('Target.closeTarget', { targetId }, true);
  await until(async () => (await serverPlan()).plan.status === 'completed', '关闭网页后后台计划中断');
  assert.equal(calls, 3);
  assert.equal((await serverPlan()).records.length, 3);
  await openPage();
  await until(() => evaluate('document.querySelectorAll(".degradation-record").length === 3'), '重开网页后记录未恢复');
  assert.equal(await evaluate('window.studioState.degradationBackgroundEnabled'), true);
  assert.match(await evaluate('document.getElementById("degradation-status").textContent'), /已完成/);
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("html-studio-degradation-records")).length'), 3);
  await start(5);
  await until(() => evaluate('document.getElementById("degradation-status").textContent.includes("后台运行中")'), '后台运行状态缺失');
  assert.match(await evaluate('document.getElementById("degradation-run-hint").textContent'), /关闭网页后继续检测/);
  await shot('background-plan-desktop');
  await call('Target.closeTarget', { targetId }, true);
  await openPage();
  await until(() => evaluate('!document.getElementById("degradation-stop").hidden'), '重开网页后未恢复停止按钮');
  await click('settings-button'); await click('background-settings-tab');
  await evaluate('document.getElementById("degradation-background-enabled").value="false"; document.getElementById("background-form").requestSubmit()');
  await until(() => evaluate('document.getElementById("settings-error").textContent.includes("请先停止") && !document.getElementById("save-background").disabled'), '运行期间修改设置未反馈错误');
  assert.equal(await evaluate('window.studioState.degradationBackgroundEnabled'), true);
  await evaluate('document.getElementById("degradation-background-enabled").value="true"');
  await click('close-settings');
  await click('degradation-stop');
  await until(async () => (await serverPlan()).plan.status === 'stopped', '重开网页后停止无效');
  const afterStop = calls; await sleep(1300); assert.equal(calls, afterStop);
  const dialogHandler = e => {
    if (JSON.parse(e.data).method === 'Page.javascriptDialogOpening') void call('Page.handleJavaScriptDialog', { accept: true });
  };
  ws.addEventListener('message', dialogHandler);
  await click('degradation-clear');
  await until(async () => (await serverPlan()).records.length === 0, '清空未同步后台记录');
  await sleep(1200);
  assert.equal(await evaluate('document.querySelectorAll(".degradation-record").length'), 0);
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("html-studio-degradation-records")).length'), 0);
  ws.removeEventListener('message', dialogHandler);
  await click('settings-button'); await click('background-settings-tab');
  await evaluate('document.getElementById("degradation-background-enabled").value="false"; document.getElementById("background-form").requestSubmit()');
  await until(() => evaluate('document.getElementById("background-saved-status").textContent.includes("已关闭")'), '关闭设置未保存');
  await click('close-settings');
  const beforeForeground = calls;
  await start(3);
  await until(() => calls > beforeForeground, '前台请求未开始');
  await call('Target.closeTarget', { targetId }, true);
  await sleep(1500);
  assert.equal(calls, beforeForeground + 1, '关闭后台运行后关闭网页仍继续检测');
  assert.deepEqual(errors, []);
  console.log('浏览器检查通过：开关保存、桌面与窄屏布局、请求期间关闭网页后完成3轮检测、重开恢复记录与运行状态、重开后停止、关闭开关后关页停止。');
} finally {
  if (ws) { try { ws.send(JSON.stringify({ id: 999999, method: 'Browser.close' })); } catch {} ws.close(); }
  if (chrome && chrome.exitCode === null) await new Promise(resolve => execFile('taskkill.exe', ['/pid', String(chrome.pid), '/T', '/F'], () => resolve()));
  if (app) { app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); }
  if (mock) { mock.closeAllConnections(); await new Promise(resolve => mock.close(resolve)); }
  await sleep(100);
  await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
}
