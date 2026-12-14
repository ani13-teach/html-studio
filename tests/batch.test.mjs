import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await sleep(30); }
  throw new Error('等待任务状态超时');
}

test('多供应商批量生成', { timeout: 120000 }, async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'html-studio-batch-'));
  let mode = 'normal', captured = [], waiting = [], active = new Set(), closed = [];
  const html = model => '<!DOCTYPE html><html><body>' + model + '</body></html>';
  const mock = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const payload = JSON.parse(raw), model = payload.model;
    captured.push(payload); active.add(model);
    res.on('close', () => { active.delete(model); closed.push(model); });
    const finish = () => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: html(model) }, finish_reason: 'stop' }] }));
    };
    if (model === 'failed-model') { res.writeHead(503); return res.end(JSON.stringify({ error: { message: 'bad batch-secret' } })); }
    if (mode === 'barrier') {
      waiting.push(finish);
      // Both upstream requests must arrive before either is allowed to finish.
      if (waiting.length === 2) { const release = waiting; waiting = []; release.forEach(fn => fn()); }
      return;
    }
    if (mode === 'slow' || (mode === 'partial-stop' && model === 'second-model')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '<!DOCTYPE html><html><body>' + model } }] }) + '\n\n');
      const timer = setInterval(() => res.write(': heartbeat\n\n'), 100);
      res.on('close', () => clearInterval(timer)); return;
    }
    finish();
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const app = await createApp({ dataDir: path.join(temp, 'data'), outputDir: path.join(temp, 'results') });
  const url = await app.listen();
  t.after(async () => {
    app.server.closeAllConnections(); mock.closeAllConnections();
    await Promise.all([new Promise(resolve => app.server.close(resolve)), new Promise(resolve => mock.close(resolve))]);
    await fs.rm(temp, { recursive: true, force: true });
  });
  const post = (route, data, extra = {}) => fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': app.token }, body: JSON.stringify(data), ...extra });
  const getState = () => fetch(url + '/api/state').then(r => r.json());
  const events = data => post('/api/generate', data).then(async r => { assert.equal(r.status, 200); return (await r.text()).trim().split('\n').map(JSON.parse); });
  const providers = [];
  for (const model of ['first-model', 'second-model', 'failed-model']) {
    const response = await post('/api/provider', { name: model, type: 'openai', baseUrl: 'http://127.0.0.1:' + mock.address().port, model, apiKey: 'batch-secret' });
    assert.equal(response.status, 200); providers.push((await response.json()).provider);
  }
  assert.equal((await getState()).capabilities.batchGeneration, true);
  const ids = providers.slice(0, 2).map(p => p.id);
  await t.test('无效选择在调用供应商前被拒绝', async () => {
    for (const providerIds of [[], null, 'all', [ids[0], 'missing'], [null]]) {
      const response = await post('/api/generate', { providerIds, prompt: '批量需求' });
      assert.equal(response.status, 400);
    }
    assert.equal((await post('/api/generate', { providerIds: ids, prompt: ' ' })).status, 400);
    assert.equal(captured.length, 0);
  });
  await t.test('同一提示词真正并行、结果分别保存且不丢历史', async () => {
    mode = 'barrier'; captured = [];
    const result = await events({ providerIds: ids, prompt: '同一条需求', presetId: 'solar' });
    assert.deepEqual(result.at(-1), { type: 'batch_done', total: 2, succeeded: 2, failed: 0 });
    const done = result.filter(e => e.type === 'done'); assert.equal(done.length, 2);
    assert.equal(new Set(done.map(e => e.record.path)).size, 2);
    for (const p of providers.slice(0, 2)) {
      const task = done.find(e => e.providerId === p.id);
      assert.equal(task.record.providerId, p.id); assert.equal(task.record.model, p.model);
      assert.equal(task.record.prompt, '同一条需求'); assert.equal(task.record.presetId, 'solar');
      assert.equal(task.code, html(p.model)); assert.equal(await fs.readFile(task.record.path, 'utf8'), html(p.model));
      assert.equal(task.record.filename, p.name + '-1.html');
      assert.equal(task.record.generationNumber, 1);
      const metrics = result.filter(e => e.type === 'metrics' && e.providerId === p.id);
      assert.equal(metrics.length, 2);
      assert.equal(metrics[0].metrics.firstTextMs, null);
      assert.ok(metrics[0].metrics.firstPacketBytes > 0);
      assert.ok(metrics[1].metrics.firstTextMs >= metrics[0].metrics.firstPacketMs);
      assert.deepEqual(task.record.responseMetrics, metrics[1].metrics);
      assert.ok(result.indexOf(metrics[1]) < result.findIndex(e => e.type === 'delta' && e.providerId === p.id));
      const restored = await fetch(url + '/api/result?id=' + task.record.id).then(r => r.json());
      assert.deepEqual(restored.record.responseMetrics, metrics[1].metrics);
    }
    assert.equal((await getState()).history.length, 2);
    assert.deepEqual(captured.map(p => p.messages.at(-1).content), ['同一条需求', '同一条需求']);
    mode = 'normal';
  });
  await t.test('重复选择只生成一份，兼容只选择一家', async () => {
    captured = [];
    const result = await events({ providerIds: [ids[0], ids[0]], prompt: '重复选择' });
    assert.equal(captured.length, 1); assert.equal(result.at(-1).total, 1);
    assert.equal(result.filter(e => e.type === 'done').length, 1);
  });
  await t.test('部分失败不打断其他供应商，错误不泄露密钥', async () => {
    const result = await events({ providerIds: [providers[2].id, ...ids], prompt: '部分失败' });
    assert.deepEqual(result.at(-1), { type: 'batch_done', total: 3, succeeded: 2, failed: 1 });
    const failure = result.find(e => e.type === 'error');
    assert.equal(failure.providerId, providers[2].id); assert.match(failure.error, /503/);
    assert.ok(!JSON.stringify(result).includes('batch-secret'));
    assert.equal(result.filter(e => e.type === 'done').length, 2);
  });
  await t.test('未完成代码另存时保留当前结果的供应商', async () => {
    const result = await post('/api/save', { code: html('手动补全'), providerId: ids[1], prompt: '补全结果', presetId: 'timer' }).then(r => r.json());
    assert.equal(result.record.providerId, ids[1]); assert.equal(result.record.model, 'second-model');
    assert.equal(result.record.filename, 'second-model-' + result.record.generationNumber + '.html');
  });
  await t.test('停止同时中断所有未完成任务，批量期间禁止重复生成和修改代理', async () => {
    mode = 'slow'; closed = [];
    const before = (await getState()).history.length;
    const controller = new AbortController();
    const response = await post('/api/generate', { providerIds: ids, prompt: '全部停止' }, { signal: controller.signal });
    const reader = response.body.getReader(); await reader.read();
    await until(() => ids.length === active.size);
    assert.equal((await post('/api/generate', { providerId: ids[0], prompt: '重复' })).status, 409);
    assert.equal((await post('/api/generate', { providerIds: ids, prompt: '重复' })).status, 409);
    assert.equal((await post('/api/settings', { network: { mode: 'direct' } })).status, 400);
    controller.abort(); await reader.cancel().catch(() => {});
    await until(() => closed.includes('first-model') && closed.includes('second-model'));
    await until(async () => !(await getState()).busy);
    assert.equal((await getState()).history.length, before);
    mode = 'normal';
  });
  await t.test('部分完成后停止，已保存作品仍可读取，服务可继续生成', async () => {
    mode = 'partial-stop';
    const before = (await getState()).history.length, controller = new AbortController();
    const response = await post('/api/generate', { providerIds: ids, prompt: '部分完成' }, { signal: controller.signal });
    const reader = response.body.getReader();
    await until(async () => (await getState()).history.length === before + 1);
    controller.abort(); await reader.cancel().catch(() => {});
    await until(async () => active.size === 0 && !(await getState()).busy);
    const run = (await fetch(url + '/api/generation-runs').then(r => r.json())).runs[0];
    assert.equal(run.tasks.find(task => task.providerId === ids[0]).phase, 'done');
    assert.equal(run.tasks.find(task => task.providerId === ids[1]).phase, 'stopped');
    const saved = (await getState()).history[0]; assert.equal(saved.providerId, ids[0]);
    assert.equal((await fetch(url + '/api/result?id=' + saved.id).then(r => r.json())).code, html('first-model'));
    mode = 'normal';
    const result = await events({ providerIds: ids, prompt: '恢复生成' });
    assert.equal(result.at(-1).succeeded, 2);
  });
});
