import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'html-studio-desktop-'));
const screenshot = process.env.HTML_STUDIO_TEST_SCREENSHOT;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, message) {
  for (let i = 0; i < 150; i++) { try { if (await check()) return; } catch {} await sleep(100); }
  throw new Error(message);
}
let shell, ws, mock, backendPID;
const pending = new Map(); let serial = 0;
let generated = 0;
try {
  mock = http.createServer(async (req, res) => {
    if (req.method === 'GET') { res.setHeader('Content-Type','application/json'); res.end(JSON.stringify({data:[{id:'mock-desktop'}]})); return; }
    for await (const chunk of req) { void chunk; }
    generated++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const content = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>桌面测试</title></head><body><h1>桌面预览正常</h1><button id="test">测试</button><script>document.getElementById("test").onclick=()=>document.body.dataset.clicked="yes";window.previewReady=true;try{parent.document.body.dataset.escaped="yes"}catch{window.parentBlocked=true}</script></body></html>';
    res.end('data: ' + JSON.stringify({choices:[{delta:{content}}]}) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const probe = net.createServer(); await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const debugPort = probe.address().port; await new Promise(resolve => probe.close(resolve));
  await fs.mkdir(path.join(temp, 'data'));
  await fs.writeFile(path.join(temp, 'data', 'config.json'), JSON.stringify({ providers: [], outputDir: path.join(temp, 'results'), network: { mode: 'direct', url: '' } }));
  // The loader clears debugging environment variables. Instrument only a temporary
  // dependency copy; the production executable and installed modules stay unchanged.
  const moduleDir = execFileSync('go', ['list', '-m', '-f', '{{.Dir}}', 'github.com/wailsapp/go-webview2'], { cwd: path.join(root, 'HtmlStudioShell'), encoding:'utf8' }).trim();
  const testDependency = path.join(temp, 'webview2');
  await fs.cp(moduleDir, testDependency, {recursive:true});
  const chromium = path.join(testDependency, 'pkg', 'edge', 'chromium.go');
  await fs.chmod(chromium, 0o600);
  const source = await fs.readFile(chromium, 'utf8');
  const anchor = 'browserArgs := strings.Join(e.AdditionalBrowserArgs, " ")';
  assert.ok(source.includes(anchor));
  await fs.writeFile(chromium, source.replace(anchor, anchor + ' + " --remote-debugging-address=127.0.0.1 --remote-debugging-port=' + debugPort + '"'));
  const modfile = path.join(temp, 'desktop.mod');
  await fs.copyFile(path.join(root,'HtmlStudioShell','go.mod'), modfile);
  await fs.copyFile(path.join(root,'HtmlStudioShell','go.sum'), path.join(temp,'desktop.sum'));
  execFileSync('go', ['mod','edit','-modfile',modfile,'-replace=github.com/wailsapp/go-webview2='+testDependency], {cwd:path.join(root,'HtmlStudioShell')});
  const executable = path.join(temp, 'DesktopTest.exe');
  execFileSync('go', ['build', '-tags', 'production', '-modfile', modfile, '-o', executable, '.'], {cwd:path.join(root,'HtmlStudioShell'),stdio:'pipe'});
  shell = spawn(executable, [], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HTML_STUDIO_ROOT: root, HTML_STUDIO_DATA_DIR: path.join(temp, 'data'), WEBVIEW2_USER_DATA_FOLDER: path.join(temp, 'profile'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + debugPort },
  });
  shell.stdout.on('data', chunk => process.stdout.write(chunk));
  shell.stderr.on('data', chunk => process.stderr.write(chunk));
  let target, lastTargets = [];
  await until(async () => {
    if (shell.exitCode !== null) throw new Error('程序退出：' + shell.exitCode);
    const targets = await fetch('http://127.0.0.1:' + debugPort + '/json/list').then(r => r.json());
    lastTargets = targets.map(t => ({type:t.type,url:t.url}));
    target = targets.find(t => t.type === 'page' && t.url.startsWith('http://wails.localhost'));
    return target;
  }, '桌面窗口没有加载 Wails 页面').catch(error => { throw new Error(error.message + '；退出码=' + shell.exitCode + '；页面=' + JSON.stringify(lastTargets)); });
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, {once:true}); ws.addEventListener('error', reject, {once:true}); });
  const errors = [], failed = [];
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) { const p = pending.get(message.id); pending.delete(message.id); clearTimeout(p.timer); message.error ? p.reject(new Error(message.error.message)) : p.resolve(message.result); }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Network.responseReceived' && message.params.response.status >= 400) failed.push({url: message.params.response.url, status: message.params.response.status});
  });
  const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => {pending.delete(id); reject(new Error(method + ' 超时'));}, 15000);
    pending.set(id, {resolve,reject,timer}); ws.send(JSON.stringify({id,method,params,...(sessionId ? {sessionId} : {})}));
  });
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate', {expression,returnByValue:true,awaitPromise:true});
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  await call('Runtime.enable'); await call('Network.enable'); await call('Page.enable');
  await until(() => evaluate('Boolean(document.getElementById("generate-button") && window.studioState?.token)'), '桌面首页未就绪');
  const boot = await evaluate('({title:document.title,origin:location.origin,buttons:document.querySelectorAll("button").length,body:document.body.innerText.slice(0,100),runtime:typeof window.runtime?.Quit})');
  console.log('首页：' + JSON.stringify(boot));
  assert.equal(boot.origin, 'http://wails.localhost');
  assert.ok(boot.buttons > 20);
  const service = await evaluate('fetch("/api/state").then(r=>r.json()).then(s=>({pid:s.processId}))'); backendPID = service.pid;
  const fill = (id,value) => evaluate('(()=>{const e=document.getElementById(' + JSON.stringify(id) + ');e.value=' + JSON.stringify(value) + ';e.dispatchEvent(new Event("input",{bubbles:true}));})()');
  const click = id => evaluate('document.getElementById(' + JSON.stringify(id) + ').click()');
  await click('settings-button');
  await fill('provider-name', '桌面本地测试'); await fill('provider-base', 'http://127.0.0.1:' + mock.address().port);
  await fill('provider-key', 'desktop-test-secret'); await fill('provider-model', 'mock-desktop');
  await evaluate('document.getElementById("provider-form").requestSubmit()');
  await until(() => evaluate('window.studioState.providers.length === 1'), '桌面配置保存失败');
  await click('close-settings'); await fill('prompt', '生成桌面预览测试'); await click('generate-button');
  await until(() => evaluate('Boolean(document.getElementById("preview-frame").src && !window.studioState.busy && document.getElementById("document-status").innerText.includes("已保存"))'), '桌面生成或预览失败');
  assert.match(await evaluate('document.getElementById("generation-detail").textContent'), /首包.*首字/);
  assert.equal(await evaluate('state.generationProgress.phase'), 'done');
  assert.equal(generated, 1);
  let preview;
  await until(async () => { const targets = await call('Target.getTargets'); preview = targets.targetInfos.find(t => t.type === 'iframe' && t.url.includes('/preview/')); return preview; }, '预览子页面未加载');
  const {sessionId: previewSession} = await call('Target.attachToTarget', {targetId:preview.targetId, flatten:true});
  const check = await call('Runtime.evaluate', { expression: '({heading:document.querySelector("h1")?.innerText, sandboxed:(()=>{try{parent.document;return false}catch{return true}})()})', returnByValue:true }, previewSession);
  assert.equal(check.result.value.heading, '桌面预览正常'); assert.equal(check.result.value.sandboxed, true);
  for (const id of ['history-nav','audit-nav','degradation-nav','workspace-nav']) await click(id);
  if (screenshot) {
    const shot = await call('Page.captureScreenshot', {format:'png'}); await fs.writeFile(screenshot, Buffer.from(shot.data,'base64'));
    console.log('截图：' + screenshot);
  }
  await call('Page.reload');
  await until(() => evaluate('window.studioState?.providers.length === 1'), '刷新后配置丢失');
  assert.deepEqual(failed, [], '桌面请求出现错误'); assert.deepEqual(errors, [], '桌面脚本报错');
  assert.equal(await evaluate('typeof window.runtime?.Quit'), 'function');
  await evaluate('setTimeout(()=>window.runtime.Quit(),100)');
  await until(() => shell.exitCode !== null, '桌面关闭后壳进程仍在运行');
  await until(async () => {
    try { process.kill(backendPID, 0); return false; } catch { return true; }
  }, '桌面关闭后 Node 服务仍在运行');
  console.log('通过：首页、配置保存、生成、预览隔离、导航、刷新恢复、正常关闭及 Node 退出。');
} finally {
  if (ws) ws.close();
  for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('测试结束')); } pending.clear();
  if (shell && shell.exitCode === null) {
    await new Promise(resolve => { const child = spawn('taskkill', ['/PID', String(shell.pid), '/T', '/F'], {stdio:'ignore'}); child.once('exit', resolve); child.once('error', resolve); });
  }
  if (mock) { mock.closeAllConnections(); await new Promise(resolve => mock.close(resolve)); }
  await fs.rm(temp, { recursive:true, force:true, maxRetries:20, retryDelay:200 });
}
