import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const shots = path.join(root, '.test-output'); await fs.mkdir(shots, { recursive: true });
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'html-studio-browser-'));
let app, mock, chrome, cdp;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(check, message, timeout = 20000) { const end = Date.now() + timeout; while (Date.now() < end) { if (await check()) return; await sleep(100); } throw new Error(message); }
class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.errors = [];
    ws.addEventListener('message', e => {
      const msg = JSON.parse(e.data);
      if (msg.id) { const p = this.pending.get(msg.id); if (!p) return; this.pending.delete(msg.id); clearTimeout(p.timer); msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result); }
      if (msg.method === 'Runtime.exceptionThrown') this.errors.push(msg.params.exceptionDetails.text);
    });
  }
  call(method, params = {}, sessionId) { return new Promise((resolve, reject) => { const id = ++this.id; const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP 超时：' + method)); }, 30000); this.pending.set(id, { resolve, reject, timer }); this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); }); }
  async evaluate(expression, sessionId) { const r = await this.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sessionId); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; }
}
try {
  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>轨道动画</title><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;background:#111e28;color:#eef2e8;font-family:Arial,"Microsoft YaHei",sans-serif;display:grid;place-items:center}.stage{width:100%;padding:30px;text-align:center}h1{font-size:26px;font-weight:500}p{font-size:13px;color:#93aaa5}canvas{max-width:100%;margin:10px auto}button{background:#d8874d;border:0;color:#11212b;border-radius:6px;padding:10px 25px;cursor:pointer}</style></head><body><div class="stage"><h1>交互式轨道动画</h1><p>行星沿轨道运行 · 点击按钮暂停</p><canvas width="650" height="300" id="canvas"></canvas><div><button id="toggle">暂停动画</button></div></div><script>const ctx=document.getElementById('canvas').getContext('2d');let tick=0,running=true;function draw(){ctx.clearRect(0,0,650,300);ctx.strokeStyle='#304751';for(let r=60;r<=220;r+=55){ctx.beginPath();ctx.ellipse(325,150,r,r*.48,0,0,Math.PI*2);ctx.stroke()}ctx.fillStyle='#e7b058';ctx.beginPath();ctx.arc(325,150,23,0,Math.PI*2);ctx.fill();['#bd7a5c','#70b5a1','#98b8d1','#d9a265'].forEach((c,i)=>{const r=60+i*55;ctx.fillStyle=c;ctx.beginPath();ctx.arc(325+Math.cos(tick/(1+i*.5)+i)*r,150+Math.sin(tick/(1+i*.5)+i)*r*.48,7+i*2,0,Math.PI*2);ctx.fill()});if(running)tick+=.012;requestAnimationFrame(draw)}draw();document.getElementById('toggle').onclick=()=>{running=!running;document.getElementById('toggle').textContent=running?'暂停动画':'继续动画'};window.animationReady=true;try{window.parent.document.body.dataset.compromised='yes'}catch(e){window.parentBlocked=true}fetch('/api/state').then(()=>window.networkBlocked=false).catch(()=>window.networkBlocked=true);</script></body></html>`;
  let mode = 'normal';
  mock = http.createServer(async (req, res) => {
    if (req.method === 'GET') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ data: [{ id: 'studio-model' }, { id: 'another-model' }] })); }
    for await (const _ of req) {}
    if (mode === 'error') { res.writeHead(503); return res.end('{}'); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (mode === 'slow') {
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '<!DOCTYPE html><html>' } }] }) + '\n\n');
      const timer = setInterval(() => res.write(': heartbeat\n\n'), 200); res.on('close', () => clearInterval(timer)); return;
    }
    const chunks = html.match(/[\s\S]{1,120}/g); let i = 0;
    const timer = setInterval(() => {
      if (i >= chunks.length) { clearInterval(timer); res.end('data: [DONE]\n\n'); return; }
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: chunks[i++] } }] }) + '\n\n');
    }, 15); res.on('close', () => clearInterval(timer));
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  app = await createApp({ dataDir: path.join(temp, 'data'), outputDir: path.join(temp, 'results'), readSystemProxy: async () => ({ ProxyEnable: 1, ProxyServer: '127.0.0.1:7890' }) }); const url = await app.listen();
  const browsers = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'];
  let browser; for (const b of browsers) { try { await fs.access(b); browser = b; break; } catch {} } if (!browser) throw new Error('没有可用的 Chrome 或 Edge。');
  const profile = path.join(temp, 'browser');
  chrome = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
  await until(async () => { try { await fs.access(path.join(profile, 'DevToolsActivePort')); return true; } catch { return false; } }, '浏览器未启动');
  const port = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0];
  const version = await fetch('http://127.0.0.1:' + port + '/json/version').then(r => r.json());
  const ws = new WebSocket(version.webSocketDebuggerUrl); await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); }); cdp = new CDP(ws);
  const { targetId } = await cdp.call('Target.createTarget', { url: 'about:blank' }); const { sessionId } = await cdp.call('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params = {}) => cdp.call(method, params, sessionId); const evaluate = expression => cdp.evaluate(expression, sessionId);
  await call('Page.enable'); await call('Runtime.enable');
  async function size(width, height) { await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }); }
  async function screenshot(name) { await sleep(200); const r = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); await fs.writeFile(path.join(shots, name + '.png'), Buffer.from(r.data, 'base64')); }
  async function click(id) { await evaluate(`document.getElementById(${JSON.stringify(id)}).click()`); }
  async function fill(id, value, event = 'input') { await evaluate(`(()=>{const el=document.getElementById(${JSON.stringify(id)});el.value=${JSON.stringify(value)};el.dispatchEvent(new Event(${JSON.stringify(event)},{bubbles:true}));})()`); }
  await size(1440, 900); await call('Page.navigate', { url });
  await until(() => evaluate('document.getElementById("generate-button") && !document.getElementById("generate-button").disabled'), '首页未就绪');
  await screenshot('desktop-empty');
  assert.ok(await evaluate('document.getElementById("output-path").getBoundingClientRect().bottom <= window.innerHeight'), '桌面首屏应能看到保存位置');
  await click('settings-button');
  assert.equal(await evaluate('document.getElementById("provider-tokens").value'), '64000');
  await fill('provider-name', '本地测试供应商'); await fill('provider-base', 'http://127.0.0.1:' + mock.address().port); await fill('provider-key', 'browser-test-key'); await fill('provider-model', 'studio-model');
  await evaluate('document.getElementById("provider-form").requestSubmit()');
  await until(() => evaluate('document.getElementById("provider-id").value.length > 0'), '供应商未保存');
  assert.equal(await evaluate('document.getElementById("provider-key").value'), '');
  await screenshot('settings');
  await size(390, 844); await screenshot('mobile-settings');
  assert.equal(await evaluate('document.getElementById("settings-dialog").scrollWidth <= document.getElementById("settings-dialog").clientWidth'), true);
  await size(1440, 900);
  await click('settings-load-models'); await until(() => evaluate('document.getElementById("settings-models").options.length === 2'), '模型未读取');
  await click('storage-settings-tab'); await fill('storage-path', path.join(temp, 'custom-results'));
  await evaluate('document.getElementById("storage-form").requestSubmit()');
  await until(() => evaluate('document.getElementById("output-path").textContent.includes("custom-results")'), '保存位置未更新');
  await click('network-settings-tab');
  await until(() => evaluate('document.getElementById("system-proxy-status").textContent.includes("7890")'), '系统代理未显示');
  await screenshot('network-system');
  await fill('network-mode', 'manual', 'change'); await fill('network-url', 'socks5://127.0.0.1:7890');
  await evaluate('document.getElementById("network-form").requestSubmit()');
  await until(() => evaluate('!document.getElementById("settings-error").hidden'), '非法代理未被拒绝');
  await fill('network-url', 'http://127.0.0.1:7890'); await evaluate('document.getElementById("network-form").requestSubmit()');
  await until(() => evaluate('document.getElementById("network-saved-status").textContent.includes("手动代理")'), '手动代理未保存');
  await screenshot('network-manual'); await size(390, 844); await screenshot('network-mobile');
  assert.equal(await evaluate('document.getElementById("settings-dialog").scrollWidth <= document.getElementById("settings-dialog").clientWidth'), true);
  await size(1440, 900);
  await fill('network-mode', 'direct', 'change'); await evaluate('document.getElementById("network-form").requestSubmit()');
  await until(() => evaluate('document.getElementById("network-saved-status").textContent.includes("直连")'), '直连未保存');
  await fill('network-mode', 'system', 'change'); await evaluate('document.getElementById("network-form").requestSubmit()');
  await until(() => evaluate('document.getElementById("network-saved-status").textContent.includes("跟随系统代理")'), '系统代理未保存');
  await click('providers-settings-tab');
  const firstProviderId = await evaluate('document.getElementById("provider-id").value');
  await click('add-provider');
  await fill('provider-name', '备用供应商'); await fill('provider-base', 'http://127.0.0.1:' + mock.address().port); await fill('provider-key', 'browser-test-key-2'); await fill('provider-model', 'another-model');
  await evaluate('document.getElementById("provider-form").requestSubmit()');
  await until(() => evaluate('document.getElementById("provider-id").value !== ' + JSON.stringify(firstProviderId) + ' && document.getElementById("provider-id").value.length > 0'), '备用供应商未保存');
  const secondProviderId = await evaluate('document.getElementById("provider-id").value');
  await click('close-settings');
  await fill('provider-select', secondProviderId, 'change');
  await until(() => evaluate('document.getElementById("model-input").value === "another-model"'), '供应商未切换');
  await fill('provider-select', firstProviderId, 'change');
  await until(() => evaluate('document.getElementById("model-input").value === "studio-model"'), '供应商未切回');
  await click('load-models');
  await until(() => evaluate('document.getElementById("workspace-models").options.length === 2'), '创作台模型列表未读取');
  await evaluate('document.querySelector("[data-example=solar]").click()'); await click('generate-button');
  await until(() => evaluate('document.getElementById("status-text").textContent.includes("生成完成") && !document.getElementById("generate-button").disabled'), '生成未完成');
  await until(() => evaluate('!document.getElementById("preview-frame").hidden'), '预览未显示');
  assert.match(await evaluate('document.getElementById("document-status").textContent'), /交互式太阳系-\d{2}月\d{2}日\d{2}时\.html/);
  assert.equal(await evaluate('document.body.dataset.compromised'), undefined);
  const targets = (await cdp.call('Target.getTargets')).targetInfos;
  const frame = targets.find(x => x.type === 'iframe' && x.url.includes('/preview/'));
  assert.ok(frame, '应有隔离的预览框架');
  const frameSession = (await cdp.call('Target.attachToTarget', { targetId: frame.targetId, flatten: true })).sessionId;
  await until(() => cdp.evaluate('window.animationReady && window.parentBlocked && window.networkBlocked', frameSession), '动画未运行或预览隔离失败');
  await cdp.evaluate('document.getElementById("toggle").click()', frameSession);
  assert.equal(await cdp.evaluate('document.getElementById("toggle").textContent', frameSession), '继续动画');
  await screenshot('desktop-preview');
  await click('code-tab');
  assert.equal(await evaluate('document.getElementById("code-editor").value'), html);
  await fill('code-editor', html.replace('交互式轨道动画', '已编辑的轨道动画'));
  assert.equal(await evaluate('document.getElementById("document-status").textContent'), '有未保存的修改');
  await click('save-button');
  await until(() => evaluate('document.getElementById("history-count").textContent === "2" && document.getElementById("document-status").textContent.startsWith("已保存")'), '编辑副本未保存');
  assert.match(await evaluate('document.getElementById("document-status").textContent'), /交互式太阳系-\d{2}月\d{2}日\d{2}时(?:-\d+)?\.html/);
  await screenshot('desktop-code');
  await cdp.call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: path.join(temp, 'downloads') }); await click('download-button');
  await until(async () => { try { return (await fs.readdir(path.join(temp, 'downloads'))).some(x => x.endsWith('.html')); } catch { return false; } }, 'HTML 未下载');
  const downloads = await fs.readdir(path.join(temp, 'downloads')); assert.match(await fs.readFile(path.join(temp, 'downloads', downloads.find(x => x.endsWith('.html'))), 'utf8'), /已编辑的轨道动画/);
  await click('copy-button'); await until(() => evaluate('document.getElementById("toast").textContent === "代码已复制"'), '复制未完成');
  await click('history-nav'); assert.equal(await evaluate('document.querySelectorAll(".history-row").length'), 2); await screenshot('history');
  await fill('history-search', '没有这项内容'); assert.equal(await evaluate('document.querySelectorAll(".history-row").length'), 0);
  await fill('history-search', ''); await evaluate('document.querySelector(".history-row button").click()');
  await until(() => evaluate('document.getElementById("status-text").textContent.includes("已打开")'), '历史未打开');
  await size(900, 760); await screenshot('narrow-desktop');
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  await size(390, 844); await screenshot('mobile-top');
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  await evaluate('document.getElementById("preview-panel").scrollIntoView()'); await screenshot('mobile-preview');
  await size(1440, 900); await evaluate('window.scrollTo(0,0)');
  mode = 'error'; await click('generate-button');
  await until(() => evaluate('!document.getElementById("error-banner").hidden && !document.getElementById("generate-button").disabled'), '错误未显示');
  assert.match(await evaluate('document.getElementById("error-message").textContent'), /503/);
  mode = 'slow'; await click('generate-button');
  await until(() => evaluate('document.getElementById("code-editor").value.includes("<!DOCTYPE html>")'), '流式代码未显示');
  await click('stop-button');
  await until(() => evaluate('document.getElementById("status-text").textContent.includes("已停止") && !document.getElementById("generate-button").disabled'), '未停止');
  assert.equal(await evaluate('document.getElementById("code-editor").value'), '<!DOCTYPE html><html>');
  assert.equal(await evaluate('document.getElementById("history-count").textContent'), '2');
  assert.deepEqual(cdp.errors, []);
  console.log('浏览器验收通过：配置、模型列表、保存目录、流式生成、动画交互、预览隔离、编辑副本、复制、下载、历史、错误与停止。');
  console.log('截图：' + shots);
} finally {
  if (cdp) { await cdp.call('Browser.close').catch(() => {}); cdp.ws.close(); }
  if (chrome && chrome.exitCode === null) await new Promise(resolve => execFile('taskkill.exe', ['/pid', String(chrome.pid), '/T', '/F'], () => resolve()));
  if (app) { app.server.closeAllConnections(); await new Promise(r => app.server.close(r)); }
  if (mock) { mock.closeAllConnections(); await new Promise(r => mock.close(r)); }
  await sleep(400); await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
}
