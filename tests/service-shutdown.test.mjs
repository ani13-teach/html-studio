import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../server.mjs';

async function until(check, message) {
  for (let i = 0; i < 150; i++) { if (await check()) return; await delay(30); }
  throw new Error(message);
}

async function setup(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-shutdown-'));
  const app = await createApp({ dataDir });
  const url = await app.listen();
  const post = (route, value = {}, headers = {}) => fetch(url + route, { method: 'POST', headers: { 'X-Local-Token': app.token, ...headers }, body: JSON.stringify(value) });
  t.after(async () => { await app.shutdown(); await fs.rm(dataDir, { recursive: true, force: true }); });
  return { app, url, post, dataDir };
}

test('退出后台服务需要本机凭证，GET 和其他网站均无法退出', async t => {
  const { app, url, post } = await setup(t);
  assert.equal((await fetch(url + '/api/service/stop')).status, 404);
  assert.equal((await post('/api/service/stop', {}, { 'X-Local-Token': '' })).status, 403);
  assert.equal((await post('/api/service/stop', {}, { Origin: 'https://example.com' })).status, 403);
  assert.equal((await post('/api/service/stop', {}, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  const state = await fetch(url + '/api/state').then(r => r.json());
  assert.equal(state.capabilities.serviceShutdown, true);
  assert.equal(state.processId, process.pid);
  assert.equal(app.server.listening, true);
});

test('托盘退出取消排定计划，关闭端口且重启后不再继续', async t => {
  const { app, url, post, dataDir } = await setup(t);
  const saved = await post('/api/provider', { name: '测试', type: 'openai', baseUrl: 'http://127.0.0.1:1', model: 'test', apiKey: 'test-key' }).then(r => r.json());
  await post('/api/settings', { degradationBackgroundEnabled: true });
  assert.equal((await post('/api/degradation-plan', { providerIds: [saved.provider.id], questionId: 'coin-blind-touch-ja', mode: 'analysis', rounds: 2, intervalMs: 1000, maxTokens: 256, startAt: new Date(Date.now() + 60000).toISOString() })).status, 202);
  assert.equal((await fetch(url + '/api/state').then(r => r.json())).degradationBusy, true);
  assert.equal((await fetch(url)).status, 200, '运行计划期间网页仍可访问');
  const closed = new Promise(resolve => app.server.once('close', resolve));
  const response = await post('/api/service/stop');
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { ok: true });
  await closed;
  await assert.rejects(fetch(url + '/api/state'));
  await Promise.all([app.shutdown(), app.shutdown()]);
  const restarted = await createApp({ dataDir });
  const nextUrl = await restarted.listen();
  t.after(() => restarted.shutdown());
  const state = await fetch(nextUrl + '/api/state').then(r => r.json());
  assert.equal(state.degradationBusy, false);
  assert.equal(state.degradationPlan, null);
  assert.equal(state.degradationBackgroundEnabled, true);
});

test('退出中断正在等待回答的供应商连接，保留已完成记录', async t => {
  let calls = 0, interrupted = false;
  const mock = http.createServer(async (req, res) => {
    for await (const chunk of req) { void chunk; }
    calls++;
    if (calls === 1) return res.end(JSON.stringify({ choices: [{ message: { content: '最終回答：23' } }] }));
    res.on('close', () => { interrupted = true; });
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  t.after(() => { mock.closeAllConnections(); return new Promise(resolve => mock.close(resolve)); });
  const { app, post, dataDir } = await setup(t);
  const saved = await post('/api/provider', { name: '测试', type: 'openai', baseUrl: 'http://127.0.0.1:' + mock.address().port, model: 'test', apiKey: 'test-key' }).then(r => r.json());
  await post('/api/settings', { degradationBackgroundEnabled: true });
  await post('/api/degradation-plan', { providerIds: [saved.provider.id], questionId: 'coin-blind-touch-ja', mode: 'analysis', rounds: 3, intervalMs: 1000, maxTokens: 256 });
  await until(() => calls === 2, '第二轮请求未开始');
  const closed = new Promise(resolve => app.server.once('close', resolve));
  assert.equal((await post('/api/service/stop')).status, 202);
  await closed;
  await until(() => interrupted, '退出后仍与供应商保持连接');
  const records = JSON.parse(await fs.readFile(path.join(dataDir, 'degradation-records.json'), 'utf8'));
  assert.equal(records.length, 1);
  assert.equal(records[0].grade.status, 'pass');
  assert.equal(calls, 2);
});
