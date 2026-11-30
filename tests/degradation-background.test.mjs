import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../server.mjs';
import { createDegradationRunner } from '../lib/degradation-runner.mjs';

async function until(check, message) {
  for (let i = 0; i < 150; i++) { if (await check()) return; await delay(30); }
  throw new Error(message);
}

test('后台记录保存失败时显示故障并释放任务状态', async () => {
  let busy = false;
  const runner = createDegradationRunner({
    checkRound: async (input, providers, signal, save) => { await save({ answer: '23' }); },
    saveSample: async () => { throw new Error('磁盘写入失败'); },
    isBusy: () => busy,
    setBusy: value => { busy = value; }
  });
  runner.start({ providerIds: ['test'], rounds: 2, intervalMs: 1000, startAt: new Date().toISOString() }, []);
  await until(() => !busy, '保存失败后任务未释放');
  assert.equal(runner.snapshot().status, 'error');
  assert.equal(runner.snapshot().error, '磁盘写入失败');
  assert.equal(runner.snapshot().completedRounds, 0);
});

test('后台运行开关校验、保存与重启恢复', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'background-settings-'));
  let app, url;
  const close = async () => { app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); };
  t.after(async () => { await close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  app = await createApp({ dataDir }); url = await app.listen();
  const state = () => fetch(url + '/api/state').then(r => r.json());
  const save = value => fetch(url + '/api/settings', { method: 'POST', headers: { 'X-Local-Token': app.token }, body: JSON.stringify({ degradationBackgroundEnabled: value }) });
  assert.equal((await state()).degradationBackgroundEnabled, false);
  for (const value of ['true', null, 1, {}, []]) assert.equal((await save(value)).status, 400);
  assert.equal((await save(true)).status, 200);
  assert.equal(JSON.parse(await fs.readFile(path.join(dataDir, 'config.json'), 'utf8')).degradationBackgroundEnabled, true);
  await close(); app = await createApp({ dataDir }); url = await app.listen();
  assert.equal((await state()).degradationBackgroundEnabled, true);
  assert.equal((await state()).capabilities.degradationBackground, true);
  assert.equal((await save(false)).status, 200);
});

test('后台计划脱离连接执行，保存记录并支持恢复、停止和互斥', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'background-plan-'));
  let calls = 0, slow = false, requestClosed = false;
  const mock = http.createServer(async (req, res) => {
    for await (const chunk of req) { void chunk; }
    calls++;
    res.on('close', () => { if (!res.writableEnded) requestClosed = true; });
    const reply = () => { if (!res.destroyed) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: '最終回答：23' } }], usage: { prompt_tokens: 10 } })); } };
    if (slow) { const timer = setTimeout(reply, 3000); res.on('close', () => clearTimeout(timer)); } else reply();
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  let app = await createApp({ dataDir }), url = await app.listen();
  const close = async () => { app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); await delay(50); };
  t.after(async () => { await close(); mock.closeAllConnections(); await new Promise(resolve => mock.close(resolve)); await fs.rm(dataDir, { recursive: true, force: true }); });
  const post = (route, value) => fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': app.token }, body: JSON.stringify(value) });
  const get = () => fetch(url + '/api/degradation-plan').then(r => r.json());
  const state = () => fetch(url + '/api/state').then(r => r.json());
  const saved = await post('/api/provider', { name: '后台测试', type: 'openai', baseUrl: 'http://127.0.0.1:' + mock.address().port, model: 'mock', apiKey: 'background-secret' }).then(r => r.json());
  const input = { providerIds: [saved.provider.id], questionId: 'coin-blind-touch-ja', mode: 'analysis', intervalMs: 1000, rounds: 2, maxTokens: 256 };
  assert.equal((await post('/api/degradation-plan', input)).status, 400, '关闭时拒绝后台启动');
  await post('/api/settings', { degradationBackgroundEnabled: true });
  const first = await post('/api/degradation-plan', { ...input, startAt: new Date(Date.now() + 300).toISOString() });
  assert.equal(first.status, 202); await first.body.cancel();
  assert.equal((await state()).degradationBusy, true, '等待开始期间也占用任务');
  assert.equal((await post('/api/degradation-plan', input)).status, 409);
  assert.equal((await post('/api/degradation-check', input)).status, 409);
  assert.equal((await post('/api/settings', { network: { mode: 'direct' } })).status, 400);
  assert.equal((await post('/api/settings', { degradationBackgroundEnabled: false })).status, 400);
  await until(async () => (await get()).plan.status === 'completed', '关闭启动连接后计划未完成');
  const done = await get();
  assert.equal(calls, 2); assert.equal(done.plan.completedRounds, 2);
  const unchanged = await fetch(url + '/api/degradation-plan?recordsRevision=' + encodeURIComponent(done.recordsRevision)).then(r => r.json());
  assert.equal(unchanged.records, undefined, '未变化的记录无需重复传输');
  assert.equal(unchanged.plan.status, 'completed');
  assert.equal(done.records.length, 2); assert.ok(done.records.every(r => r.id && r.planId && r.grade.status === 'pass'));
  assert.ok(done.records.every(r => /\+08:00$/.test(r.createdAt)));
  assert.match(done.plan.startAt, /\+08:00$/);
  assert.match(done.plan.endedAt, /\+08:00$/);
  assert.deepEqual(done.records.map(r => r.round), [2, 1]);
  assert.equal(JSON.stringify(done).includes('background-secret'), false);
  assert.equal((await state()).degradationBusy, false);
  assert.equal(JSON.parse(await fs.readFile(path.join(dataDir, 'degradation-records.json'), 'utf8')).length, 2);
  await close(); app = await createApp({ dataDir }); url = await app.listen();
  assert.equal((await get()).records.length, 2, '服务重启后记录保留');
  assert.equal((await get()).plan, null, '关闭服务后计划停止，重启不自动重复执行');
  await post('/api/settings', { degradationRecordLimit: 1 });
  assert.equal((await get()).records.length, 1);
  await post('/api/degradation-plan', { ...input, startAt: new Date(Date.now() + 2000).toISOString() });
  assert.equal((await post('/api/degradation-plan/stop', {})).status, 200);
  await delay(100); assert.equal(calls, 2); assert.equal((await get()).plan.status, 'stopped');
  slow = true;
  await post('/api/degradation-plan', input);
  await until(() => calls === 3, '请求没有开始');
  await post('/api/degradation-plan/stop', {});
  await until(() => requestClosed, '停止后供应商连接仍然打开');
  assert.equal((await state()).degradationBusy, false);
  slow = false;
  const concurrent = await Promise.all([post('/api/degradation-plan', input), post('/api/degradation-plan', input)]);
  assert.deepEqual(concurrent.map(r => r.status).sort(), [202, 409]);
  await until(async () => (await get()).plan.status === 'waiting', '未进入轮次间隔');
  await post('/api/degradation-plan/stop', {});
  const before = calls; await delay(1100); assert.equal(calls, before, '停止后仍发出了下一轮请求');
  await post('/api/degradation-records/clear', {}); assert.equal((await get()).records.length, 0);
  await post('/api/degradation-plan', { ...input, startAt: new Date(Date.now() + 600).toISOString() });
  await close(); await delay(800); assert.equal(calls, before, '关闭后台服务后计划仍然运行');
  app = await createApp({ dataDir }); url = await app.listen();
  const unauth = await fetch(url + '/api/degradation-plan/stop', { method: 'POST', body: '{}' });
  assert.equal(unauth.status, 403);
  assert.equal((await post('/api/degradation-plan', { ...input, startAt: 'invalid' })).status, 400);
  await post('/api/settings', { degradationBackgroundEnabled: false });
  const foreground = await post('/api/degradation-check', input);
  assert.equal(foreground.status, 200);
  await foreground.body.cancel();
  await until(async () => !(await state()).degradationBusy, '前台模式关闭连接后未停止');
});
