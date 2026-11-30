import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createApp } from '../server.mjs';

const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'degradation-settings-browser-'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, message) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await sleep(100); }
  throw new Error(message);
}
let app, chrome, ws;
try {
  const dataDir = path.join(temp, 'data');
  app = await createApp({ dataDir, outputDir: path.join(temp, 'results') });
  const url = await app.listen();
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
  let id = 0, sessionId;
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
  const { targetId } = await call('Target.createTarget', { url: 'about:blank' }, true);
  ({ sessionId } = await call('Target.attachToTarget', { targetId, flatten: true }, true));
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result?.value;
  };
  const click = id => evaluate('document.getElementById(' + JSON.stringify(id) + ').click()');
  const records = () => evaluate('JSON.parse(localStorage.getItem("html-studio-degradation-records") || "[]")');
  const count = () => evaluate('document.querySelectorAll(".degradation-record").length');
  const serverLimit = () => fetch(url + '/api/state').then(r => r.json()).then(s => s.degradationRecordLimit);
  async function confirmAction(expression, accept) {
    let message;
    const handler = e => {
      const event = JSON.parse(e.data);
      if (event.method === 'Page.javascriptDialogOpening') { message = event.params.message; call('Page.handleJavaScriptDialog', { accept }).catch(() => {}); }
    };
    ws.addEventListener('message', handler);
    try { await evaluate(expression); } finally { ws.removeEventListener('message', handler); }
    assert.ok(message, '应弹出确认框');
    return message;
  }
  async function reload() {
    await call('Page.reload');
    await until(() => evaluate('performance.getEntriesByType("navigation")[0]?.type === "reload" && document.readyState === "complete" && Boolean(window.studioState?.token)'), '刷新未完成');
  }
  async function seed(amount) {
    await evaluate('localStorage.setItem("html-studio-degradation-records", JSON.stringify(Array.from({length:' + amount + '}, (_, i) => ({providerName:"供应商"+i, model:"test", createdAt:new Date(Date.parse("2026-01-01T18:00:00Z")-i*1000).toISOString(), answer:String(i), grade:{status:"pass",reason:"通过"}}))))');
  }
  async function openRecords() { await click('settings-button'); await click('records-settings-tab'); }
  async function save(limit, confirm = false) {
    await evaluate('document.getElementById("degradation-record-limit").value=' + JSON.stringify(String(limit)));
    if (confirm) await confirmAction('document.getElementById("records-form").requestSubmit()', true);
    else await evaluate('document.getElementById("records-form").requestSubmit()');
    await until(() => evaluate('document.getElementById("records-saved-status").textContent === ' + JSON.stringify('已保存：最多保留 ' + limit + ' 条')), '记录设置未保存');
    assert.equal(await serverLimit(), limit);
    assert.equal(JSON.parse(await fs.readFile(path.join(dataDir, 'config.json'), 'utf8')).degradationRecordLimit, limit);
  }
  await call('Page.enable'); await call('Runtime.enable');
  await call('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
  await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await call('Page.navigate', { url });
  await until(() => evaluate('Boolean(window.studioState?.token)'), '页面未就绪');
  await openRecords();
  assert.equal(await evaluate('document.getElementById("degradation-record-limit").value'), '500');
  for (const value of ['', '0', '-1', '1.5', '9007199254740992']) {
    assert.equal(await evaluate('document.getElementById("degradation-record-limit").value=' + JSON.stringify(value) + '; document.getElementById("degradation-record-limit").checkValidity()'), false, value);
  }
  await evaluate('document.getElementById("degradation-record-limit").value="500"');
  const outputDir = path.resolve('.test-output'); await fs.mkdir(outputDir, { recursive: true });
  const shot = async name => {
    const result = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await fs.writeFile(path.join(outputDir, name + '.png'), Buffer.from(result.data, 'base64'));
  };
  await shot('records-settings-desktop');
  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await sleep(150);
  assert.equal(await evaluate('document.getElementById("settings-dialog").scrollWidth <= document.getElementById("settings-dialog").clientWidth'), true);
  assert.equal(await evaluate('(()=>{const r=document.getElementById("save-records").getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight})()'), true);
  await shot('records-settings-mobile');
  await click('close-settings');
  await seed(525); await reload();
  assert.equal(await evaluate('document.querySelector(".degradation-record time").textContent'), '2026-01-02 02:00:00（北京时间）');
  assert.equal((await records())[0].createdAt, '2026-01-02T02:00:00.000+08:00');
  assert.equal(await count(), 500); assert.equal((await records()).length, 500);
  assert.equal((await records()).at(-1).answer, '499');
  await openRecords(); await save(800); await click('close-settings');
  await seed(650); await reload();
  assert.equal(await count(), 650, '读取配置前应保留完整记录，避免先按默认500条截断');
  assert.equal((await records()).length, 650);
  await openRecords(); assert.equal(await evaluate('document.getElementById("degradation-record-limit").value'), '800'); await click('close-settings');
  await evaluate(`
    window.studioState.providers = [{ id: 'test-provider', name: '新增供应商', model: 'test', hasKey: true }];
    document.dispatchEvent(new Event('studio-state-change'));
    document.querySelector('#degradation-provider-list input').checked = true;
    window.originalFetch = window.fetch;
    window.fetch = (url, options) => url !== '/api/degradation-check' ? window.originalFetch(url, options) : Promise.resolve(new Response(JSON.stringify({ type: 'result', sample: { providerName: '新增供应商', model: 'test', answer: 'new', createdAt: new Date().toISOString(), grade: { status: 'pass', reason: '通过' } } }) + '\\n'));
    document.getElementById('degradation-start').value = '2026-01-01T00:00';
    document.getElementById('degradation-rounds').value = '1';
    document.getElementById('degradation-form').requestSubmit();
  `);
  await until(async () => await count() === 651 && await evaluate('!document.getElementById("degradation-start-button").disabled'), '新增记录未使用自定义上限');
  assert.equal((await records()).length, 651);
  assert.equal((await records())[0].answer, 'new');
  await evaluate('window.fetch = window.originalFetch');
  await openRecords();
  await evaluate('document.getElementById("degradation-record-limit").value="3"');
  await confirmAction('document.getElementById("records-form").requestSubmit()', false);
  assert.equal(await serverLimit(), 800); assert.equal((await records()).length, 651);
  await save(3, true);
  assert.deepEqual((await records()).map(r => r.answer), ['new', '0', '1']);
  assert.equal(await count(), 3);
  await evaluate('document.getElementById("degradation-record-limit").value="1000"; window.originalFetch = window.fetch; window.fetch=(url, options) => url === "/api/settings" ? Promise.resolve(new Response(JSON.stringify({error:"保存失败"}),{status:503})) : window.originalFetch(url, options); document.getElementById("records-form").requestSubmit()');
  await until(() => evaluate('document.getElementById("settings-error").textContent === "保存失败" && !document.getElementById("save-records").disabled'), '保存失败未显示错误');
  assert.equal(await serverLimit(), 3);
  assert.equal(await evaluate('document.getElementById("records-saved-status").textContent'), '');
  await evaluate('window.fetch = window.originalFetch; document.getElementById("degradation-record-limit").value="3"');
  await click('close-settings');
  await evaluate(`
    window.originalCreateObjectURL = URL.createObjectURL;
    URL.createObjectURL = blob => { window.exportedRecords = blob; return window.originalCreateObjectURL(blob); };
    HTMLAnchorElement.prototype.click = function() { window.exportedFilename = this.download; };
    window.originalDateNow = Date.now;
    Date.now = () => Date.parse('2026-01-01T18:00:00Z');
    document.getElementById('degradation-export').click();
  `);
  assert.deepEqual(await evaluate('window.exportedRecords.text().then(JSON.parse).then(records=>records.map(r=>r.answer))'), ['new', '0', '1']);
  assert.equal(await evaluate('window.exportedFilename'), '降智检测记录-2026-01-02.json');
  assert.equal(await evaluate('window.exportedRecords.text().then(JSON.parse).then(records=>records.every(r=>r.createdAt.endsWith("+08:00")))'), true);
  await evaluate('Date.now = window.originalDateNow');
  await reload(); assert.equal(await count(), 3);
  await openRecords();
  assert.equal(await evaluate('document.getElementById("degradation-record-limit").value'), '3');
  await evaluate('document.getElementById("degradation-record-limit").value="4"');
  assert.match(await confirmAction('document.getElementById("reasoning-settings-tab").click()', false), /尚未保存/);
  assert.equal(await evaluate('document.getElementById("records-settings").hidden'), false);
  await confirmAction('document.getElementById("reasoning-settings-tab").click()', true);
  await click('records-settings-tab');
  assert.equal(await evaluate('document.getElementById("degradation-record-limit").value'), '3');
  await click('close-settings');
  await evaluate(`
    window.studioState.providers = [{ id: 'test-provider', name: '时区测试', model: 'test', hasKey: true }];
    window.studioState.degradationBackgroundEnabled = true;
    document.dispatchEvent(new Event('studio-state-change'));
    document.querySelector('#degradation-provider-list input').checked = true;
    window.originalFetch = window.fetch;
    window.fetch = (url, options) => {
      if (url !== '/api/degradation-plan' || options?.method !== 'POST') return window.originalFetch(url, options);
      window.submittedPlan = JSON.parse(options.body);
      return Promise.resolve(new Response(JSON.stringify({ plan: { active: false, status: 'completed' } })));
    };
    document.getElementById('degradation-start').value = '2026-01-02T02:00';
    document.getElementById('degradation-form').requestSubmit();
  `);
  await until(() => evaluate('Boolean(window.submittedPlan)'), '计划未提交');
  assert.equal(await evaluate('window.submittedPlan.startAt'), '2026-01-02T02:00:00.000+08:00');
  await evaluate('window.fetch = window.originalFetch');
  assert.deepEqual(errors, []);
  console.log('浏览器检查通过：默认500、输入校验、配置落盘、刷新保留650条、追加记录、降低上限确认及裁剪、保存失败反馈、导出和手机布局。');
} finally {
  if (ws) { try { ws.send(JSON.stringify({ id: 999999, method: 'Browser.close' })); } catch {} ws.close(); }
  if (chrome && chrome.exitCode === null) await new Promise(resolve => execFile('taskkill.exe', ['/pid', String(chrome.pid), '/T', '/F'], () => resolve()));
  if (app) { app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); }
  await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
}
