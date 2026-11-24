import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createApp } from '../server.mjs';
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'degradation-browser-'));
let app, chrome, ws;
const sleep = ms => new Promise(r => setTimeout(r, ms));
try {
  app = await createApp({ dataDir: path.join(temp, 'data') }); const url = await app.listen();
  const browserPath = ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'];
  let browser; for (const file of browserPath) { try { await fs.access(file); browser = file; break; } catch {} }
  if (!browser) throw new Error('没有可用的 Chrome 或 Edge。');
  const profile = path.join(temp, 'profile');
  chrome = spawn(browser, ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'], { stdio:'ignore', windowsHide:true });
  for (let i=0;i<100;i++) { try { await fs.access(path.join(profile,'DevToolsActivePort')); break; } catch { await sleep(100); } }
  const port=(await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];
  const version=await fetch('http://127.0.0.1:'+port+'/json/version').then(r=>r.json()); ws=new WebSocket(version.webSocketDebuggerUrl); await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve);ws.addEventListener('error',reject)});
  let id=0; const pending=new Map(); ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result)}});
  const call=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject});ws.send(JSON.stringify({id:n,method,params}))});
  const {targetId}=await call('Target.createTarget',{url:'about:blank'}); const {sessionId}=await call('Target.attachToTarget',{targetId,flatten:true});
  const sessionCall=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject});ws.send(JSON.stringify({id:n,method,params,sessionId}))});
  const evaluate=async expression=>{const result=await sessionCall('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);return result.result?.value};
  await sessionCall('Page.enable'); await sessionCall('Runtime.enable');
  await sessionCall('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false}); await sessionCall('Page.navigate',{url});
  for(let i=0;i<100;i++){if(await evaluate('Boolean(window.studioState?.token && document.getElementById("degradation-nav"))'))break;await sleep(100)}
  await evaluate('document.getElementById("degradation-nav").click()'); await sleep(300);
  assert.equal(await evaluate('document.getElementById("degradation-view").hidden'),false);
  assert.equal(await evaluate('document.getElementById("degradation-mode").value'),'analysis');
  assert.ok(await evaluate('document.getElementById("degradation-start").value'),'默认开始时间应已填写');
  const outputDir=path.resolve('.test-output'); await fs.mkdir(outputDir,{recursive:true});
  const shot=async name=>{const result=await sessionCall('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await fs.writeFile(path.join(outputDir,name+'.png'),Buffer.from(result.data,'base64'))};
  await shot('degradation-desktop');
  await sessionCall('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false}); await sleep(150);
  assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'),true,'手机宽度不应出现横向溢出'); await shot('degradation-mobile');
  await sessionCall('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await evaluate('document.getElementById("settings-button").click(); document.getElementById("reasoning-settings-tab").click()');
  assert.equal(await evaluate('document.getElementById("reasoning-level").value'), 'high');
  assert.deepEqual(await evaluate('Array.from(document.getElementById("reasoning-level").options, option => option.value)'), ['low', 'medium', 'high', 'xhigh', 'max']);
  await shot('reasoning-desktop');
  await evaluate('document.getElementById("reasoning-level").value="max"; document.getElementById("reasoning-form").requestSubmit()');
  for(let i=0;i<100;i++){if(await evaluate('document.getElementById("reasoning-saved-status").textContent.includes("max")'))break;await sleep(50)}
  assert.equal((await fetch(url + '/api/state').then(r=>r.json())).reasoningLevel, 'max');
  await evaluate('document.getElementById("close-settings").click(); document.getElementById("settings-button").click(); document.getElementById("reasoning-settings-tab").click()');
  assert.equal(await evaluate('document.getElementById("reasoning-level").value'), 'max');
  await sessionCall('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false}); await sleep(150);
  assert.equal(await evaluate('document.getElementById("settings-dialog").scrollWidth <= document.getElementById("settings-dialog").clientWidth'),true);
  await shot('reasoning-mobile');
  await evaluate('document.getElementById("close-settings").click()'); await sessionCall('Page.reload');
  for(let i=0;i<100;i++){if(await evaluate('Boolean(window.studioState?.token)'))break;await sleep(100)}
  await evaluate('document.getElementById("settings-button").click(); document.getElementById("reasoning-settings-tab").click()');
  assert.equal(await evaluate('document.getElementById("reasoning-level").value'), 'max');
  console.log('浏览器检查通过：降智检测页、默认推理等级 high、五档选择、保存、重新打开、刷新后保留和手机布局。截图：.test-output/reasoning-desktop.png、.test-output/reasoning-mobile.png');
} finally {
  if(ws) { try {ws.send(JSON.stringify({id:999999,method:'Browser.close'}));} catch {} ws.close(); }
  if(chrome&&chrome.exitCode===null) await new Promise(resolve=>execFile('taskkill.exe',['/pid',String(chrome.pid),'/T','/F'],()=>resolve()));
  if(app){app.server.closeAllConnections();await new Promise(r=>app.server.close(r));}
  await fs.rm(temp,{recursive:true,force:true}).catch(()=>{});
}
