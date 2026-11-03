import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { createApp } from '../server.mjs';
import { normalizeNetwork, resolveProxy, systemProxyFor, createProviderFetch, systemProxyStatus } from '../lib/network.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const certFile = path.join(root, 'tests/fixtures/proxy-test-cert.pem');
async function listen(server) { await new Promise(r => server.listen(0, '127.0.0.1', r)); return server.address().port; }
function track(server) {
  const sockets = new Set(); server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  return async () => { for (const socket of sockets) socket.destroy(); await new Promise(r => server.close(r)); };
}
function mockProxy(server, connections, upstreamPort) {
  server.on('connect', (req, downstream, head) => {
    connections.push({ authority: req.url, headers: req.headers });
    const port = upstreamPort || Number(req.url.slice(req.url.lastIndexOf(':') + 1));
    const upstream = net.connect(port, '127.0.0.1');
    upstream.on('connect', () => { downstream.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head.length) upstream.write(head); downstream.pipe(upstream); upstream.pipe(downstream); });
    upstream.on('error', () => downstream.destroy()); downstream.on('error', () => upstream.destroy());
    downstream.on('close', () => upstream.destroy()); upstream.on('close', () => downstream.destroy());
  });
}
test('代理设置、系统格式与本地绕过', () => {
  assert.deepEqual(normalizeNetwork(), { mode: 'system', url: '' });
  assert.deepEqual(normalizeNetwork({ mode: 'manual', url: 'http://127.0.0.1:7890/' }), { mode: 'manual', url: 'http://127.0.0.1:7890' });
  for (const url of ['', 'socks5://127.0.0.1:7890', 'http://user:secret@localhost:7890', 'http://localhost/path', 'http://localhost?q=1']) assert.throws(() => normalizeNetwork({ mode: 'manual', url }));
  assert.throws(() => normalizeNetwork({ mode: 'unknown' }));
  const system = { ProxyEnable: 1, ProxyServer: 'http=127.0.0.1:7890;https=127.0.0.1:7891', ProxyOverride: '<local>;*.internal;10.*;provider.test:8080' };
  assert.equal(systemProxyFor(system, 'https:'), 'http://127.0.0.1:7891');
  assert.equal(systemProxyFor({ ProxyEnable: 0 }), null);
  assert.throws(() => systemProxyFor({ ProxyEnable: 0, AutoConfigURL: 'http://pac.test/file' }), /自动代理脚本/);
  assert.throws(() => systemProxyFor({ ProxyEnable: 1, ProxyServer: 'socks=127.0.0.1:7890' }), /HTTP/);
  for (const host of ['localhost', '127.0.0.1', '[::1]', 'intranet', 'a.internal', '10.2.3.4', 'provider.test:8080']) assert.equal(resolveProxy('http://' + host, { mode: 'system' }, system), null, host);
  assert.equal(resolveProxy('https://provider.test', { mode: 'system' }, system), 'http://127.0.0.1:7891');
  assert.equal(resolveProxy('https://127.evil.test', { mode: 'system' }, system), 'http://127.0.0.1:7891');
  assert.equal(resolveProxy('http://localhost:3210', { mode: 'manual', url: 'http://bad.test:1234' }), null);
  assert.equal(resolveProxy('https://provider.test', { mode: 'direct' }), null);
});

test('手动代理、压缩、失败不降级与取消', async t => {
  let received = 0, closed = false;
  const upstream = http.createServer(async (req, res) => {
    received++;
    if (req.url === '/slow') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('data: hello\n\n'); const timer = setInterval(() => res.write(': beat\n\n'), 30); res.on('close', () => { clearInterval(timer); closed = true; }); return; }
    if (req.url === '/redirect') { res.writeHead(302, { Location: 'https://other.test' }); return res.end(); }
    if (req.method === 'HEAD' || req.url === '/empty') { res.writeHead(req.url === '/empty' ? 204 : 200, { 'Content-Encoding': 'br' }); return res.end(); }
    let body = ''; for await (const c of req) body += c;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
    res.end(gzipSync(JSON.stringify({ body, host: req.headers.host, authorization: req.headers.authorization })));
  });
  const closeUpstream = track(upstream), port = await listen(upstream), connections = [];
  const proxy = http.createServer(); mockProxy(proxy, connections, port); const closeProxy = track(proxy), proxyPort = await listen(proxy);
  t.after(async () => { await closeProxy(); await closeUpstream(); });
  const request = createProviderFetch(() => ({ mode: 'manual', url: 'http://127.0.0.1:' + proxyPort }));
  const url = 'http://provider.test:' + port;
  const result = await request(url + '/data', { method: 'POST', headers: { Authorization: 'Bearer test-secret', 'Content-Type': 'text/plain' }, body: '你好', signal: AbortSignal.timeout(10000) });
  assert.deepEqual(await result.json(), { body: '你好', host: 'provider.test:' + port, authorization: 'Bearer test-secret' });
  assert.ok(connections.length > 0); assert.ok(!JSON.stringify(connections).includes('test-secret'));
  assert.equal((await request(url, { method: 'HEAD' })).status, 200);
  assert.equal((await request(url + '/empty')).status, 204);
  await assert.rejects(request(url + '/redirect'), /重定向/);
  const controller = new AbortController(); const slow = await request(url + '/slow', { signal: controller.signal });
  const reader = slow.body.getReader(); await reader.read(); controller.abort(); await reader.cancel().catch(() => {});
  for (let i = 0; i < 40 && !closed; i++) await new Promise(r => setTimeout(r, 25)); assert.ok(closed);
  const unavailable = http.createServer(); const unavailablePort = await listen(unavailable); await new Promise(r => unavailable.close(r));
  const before = received;
  const broken = createProviderFetch(() => ({ mode: 'manual', url: 'http://127.0.0.1:' + unavailablePort }));
  await assert.rejects(broken(url, { signal: AbortSignal.timeout(2000) }), /代理/); assert.equal(received, before);
  const rejectProxy = http.createServer(); rejectProxy.on('connect', (_req, socket) => socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'));
  const closeReject = track(rejectProxy), rejectPort = await listen(rejectProxy);
  try { await assert.rejects(createProviderFetch(() => ({ mode: 'manual', url: 'http://127.0.0.1:' + rejectPort }))(url, { signal: AbortSignal.timeout(2000) }), /407/); } finally { await closeReject(); }
});

test('HTTPS 供应商、HTTPS 代理与证书验证', async t => {
  const credentials = { key: await fs.readFile(path.join(root, 'tests/fixtures/proxy-test-key.pem')), cert: await fs.readFile(certFile) };
  const upstream = https.createServer(credentials, (req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ secure: true, path: req.url })); });
  const closeUpstream = track(upstream), port = await listen(upstream), connections = [];
  const proxy = http.createServer(), secureProxy = https.createServer(credentials);
  mockProxy(proxy, connections, port); mockProxy(secureProxy, connections, port);
  const closeProxy = track(proxy), closeSecure = track(secureProxy), proxyPort = await listen(proxy), securePort = await listen(secureProxy);
  t.after(async () => { await closeProxy(); await closeSecure(); await closeUpstream(); });
  const script = `import assert from 'node:assert/strict'; import {createProviderFetch} from './lib/network.mjs';
    for (const proxy of ['http://127.0.0.1:${proxyPort}','https://127.0.0.1:${securePort}']) {
      const request=createProviderFetch(()=>({mode:'manual',url:proxy}));
      const response=await request('https://provider.test:${port}/secure',{signal:AbortSignal.timeout(5000)});
      assert.deepEqual(await response.json(),{secure:true,path:'/secure'});
      await assert.rejects(request('https://untrusted.test:${port}',{signal:AbortSignal.timeout(5000)}),/HTTPS/);
    } console.log('HTTPS verified');`;
  const output = await new Promise((resolve, reject) => execFile(process.execPath, ['--input-type=module', '-e', script], { cwd: root, env: { ...process.env, NODE_EXTRA_CA_CERTS: certFile }, encoding: 'utf8', timeout: 25000 }, (e, stdout, stderr) => e ? reject(new Error(stderr || e.message)) : resolve(stdout)));
  assert.match(output, /HTTPS verified/); assert.equal(connections.length, 4);
});

test('系统代理读取与更改即时生效', async t => {
  const upstream = http.createServer((_req, res) => res.end('ok')); const closeUpstream = track(upstream), port = await listen(upstream);
  const a = [], b = [], first = http.createServer(), second = http.createServer(); mockProxy(first, a, port); mockProxy(second, b, port);
  const closeFirst = track(first), closeSecond = track(second), firstPort = await listen(first), secondPort = await listen(second);
  t.after(async () => { await closeFirst(); await closeSecond(); await closeUpstream(); });
  let system = { ProxyEnable: 1, ProxyServer: '127.0.0.1:' + firstPort };
  const request = createProviderFetch(() => ({ mode: 'system' }), async () => system);
  assert.equal(await (await request('http://provider.test')).text(), 'ok');
  system = { ...system, ProxyServer: '127.0.0.1:' + secondPort };
  assert.equal(await (await request('http://provider.test')).text(), 'ok');
  assert.equal(a.length, 1); assert.equal(b.length, 1);
  const failRead = createProviderFetch(() => ({ mode: 'system' }), async () => { throw new Error('read failed'); });
  assert.equal(await (await failRead('http://127.0.0.1:' + port)).text(), 'ok');
  await assert.rejects(failRead('http://provider.test'), /read failed/);
  assert.deepEqual(await systemProxyStatus(async () => ({ ProxyEnable: 0 })), { http: null, https: null, error: null });
});

test('网络设置 API、持久化与供应商请求转发', { timeout: 30000 }, async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-network-'));
  const html = '<!DOCTYPE html><html><body>代理测试</body></html>';
  const upstream = http.createServer(async (req, res) => {
    if (req.method === 'GET') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ data: [{ id: 'test-model' }] })); }
    for await (const _ of req) {}
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: html } }] }) + '\n\ndata: [DONE]\n\n');
  });
  const closeUpstream = track(upstream), port = await listen(upstream), connections = [], proxy = http.createServer(); mockProxy(proxy, connections, port);
  const closeProxy = track(proxy), proxyPort = await listen(proxy);
  const read = async () => ({ ProxyEnable: 1, ProxyServer: '127.0.0.1:' + proxyPort });
  const app = await createApp({ dataDir: path.join(temp, 'data'), outputDir: path.join(temp, 'results'), readSystemProxy: read }), url = await app.listen();
  const post = (route, data) => fetch(url + route, { method: 'POST', headers: { 'X-Local-Token': app.token, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  t.after(async () => { app.server.closeAllConnections(); await new Promise(r => app.server.close(r)); await closeProxy(); await closeUpstream(); await fs.rm(temp, { recursive: true, force: true }); });
  const p = await post('/api/provider', { name: '代理测试', type: 'openai', baseUrl: 'http://provider.test', model: 'test-model', maxTokens: 1024, apiKey: 'test-key' }).then(r => r.json());
  const initial = await fetch(url + '/api/state').then(r => r.json()); assert.equal(initial.network.mode, 'system');
  assert.equal((await fetch(url + '/api/network').then(r => r.json())).system.http, 'http://127.0.0.1:' + proxyPort);
  assert.equal((await post('/api/models', { id: p.provider.id })).status, 200);
  const generation = await post('/api/generate', { providerId: p.provider.id, prompt: '测试' }).then(r => r.text());
  assert.equal(JSON.parse(generation.trim().split('\n').at(-1)).type, 'done'); assert.equal(connections.length, 2);
  for (const type of ['responses', 'anthropic', 'gemini']) {
    const q = await post('/api/provider', { name: type, type, baseUrl: 'http://provider.test', model: 'test-model', maxTokens: 1024, apiKey: 'test-key' }).then(r => r.json());
    assert.equal((await post('/api/models', { id: q.provider.id })).status, 200);
  }
  assert.equal((await post('/api/settings', { network: { mode: 'manual', url: 'socks5://localhost:7890' } })).status, 400);
  assert.equal((await post('/api/settings', { network: { mode: 'manual', url: 'http://127.0.0.1:' + proxyPort } })).status, 200);
  const saved = JSON.parse(await fs.readFile(path.join(temp, 'data/config.json'), 'utf8')); assert.equal(saved.network.mode, 'manual');
  assert.equal(saved.providers.length, 4); assert.equal(saved.outputDir, path.join(temp, 'results'));
  const restored = await createApp({ dataDir: path.join(temp, 'data'), readSystemProxy: read }), restoredUrl = await restored.listen();
  try { assert.deepEqual((await fetch(restoredUrl + '/api/state').then(r => r.json())).network, saved.network); }
  finally { restored.server.closeAllConnections(); await new Promise(r => restored.server.close(r)); }
});
