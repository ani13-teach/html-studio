import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';

test('供应商累计编号兼容历史、重启、目录切换和并发保存', { timeout: 120000 }, async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'html-studio-filenames-'));
  const dataDir = path.join(temp, 'data'), outputDir = path.join(temp, 'results');
  const html = '<!DOCTYPE html><html><body>命名测试</body></html>';
  let fail = false, app, url;
  const mock = http.createServer((req, res) => {
    req.resume();
    if (fail) { res.writeHead(503); res.end('{}'); return; }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: html }, finish_reason: 'stop' }] }));
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const start = async () => { app = await createApp({ dataDir, outputDir }); url = await app.listen(); };
  const stop = async () => { app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); };
  t.after(async () => {
    if (app?.server.listening) await stop();
    mock.closeAllConnections(); await new Promise(resolve => mock.close(resolve));
    await fs.rm(temp, { recursive: true, force: true });
  });
  await start();
  const post = (route, data) => fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': app.token }, body: JSON.stringify(data) });
  const state = () => fetch(url + '/api/state').then(r => r.json());
  const addProvider = async name => {
    const response = await post('/api/provider', { name, type: 'openai', baseUrl: 'http://127.0.0.1:' + mock.address().port, model: 'test-model', apiKey: 'filename-test-key' });
    assert.equal(response.status, 200);
    return (await response.json()).provider;
  };
  const p = await addProvider('哈尔');
  const generate = async (prompt = '任意提示词', presetId) => {
    const response = await post('/api/generate', { providerId: p.id, prompt, presetId });
    assert.equal(response.status, 200);
    return (await response.text()).trim().split('\n').map(JSON.parse).at(-1);
  };
  await stop();
  await fs.mkdir(outputDir, { recursive: true });
  const legacy = [
    { id: 'old-1', providerId: p.id, providerName: p.name, model: p.model, filename: '旧提示词-日期.html', createdAt: '2025-01-01T00:00:00.000Z' },
    { id: 'old-2', providerName: p.name, model: p.model, filename: '另一提示词-日期.html', createdAt: '2025-01-02T00:00:00.000Z' }
  ];
  for (const record of legacy) { record.path = path.join(outputDir, record.filename); await fs.writeFile(record.path, html); }
  await fs.writeFile(path.join(dataDir, 'history.json'), JSON.stringify(legacy));
  await start();
  let latest;
  await t.test('历史已有两份，下次为哈尔-3，提示词和预设不参与命名', async () => {
    latest = await generate('番茄钟', 'timer');
    assert.equal(latest.type, 'done');
    assert.equal(latest.record.filename, '哈尔-3.html');
    assert.equal(latest.record.generationNumber, 3);
    latest = await generate('完全不同的需求', 'solar');
    assert.equal(latest.record.filename, '哈尔-4.html');
    for (const record of legacy) assert.equal(await fs.readFile(record.path, 'utf8'), html);
  });
  await t.test('旧版本记录的编辑副本也接着编号，保留原文件', async () => {
    const response = await post('/api/save', { parentId: legacy[1].id, code: html, prompt: '编辑副本' });
    assert.equal(response.status, 200);
    latest = await response.json();
    assert.equal(latest.record.providerId, p.id);
    assert.equal(latest.record.filename, '哈尔-5.html');
    assert.equal(await fs.readFile(legacy[1].path, 'utf8'), html);
    const download = await fetch(url + '/api/download?id=' + latest.record.id);
    assert.ok(download.headers.get('content-disposition').includes(encodeURIComponent('哈尔-5.html')));
    assert.equal(await download.text(), html);
  });
  await t.test('不同供应商各自计数，切换目录继续编号', async () => {
    const other = await addProvider('另一家');
    const response = await post('/api/save', { providerId: other.id, code: html });
    assert.equal((await response.json()).record.filename, '另一家-1.html');
    const output = path.join(temp, 'new-results');
    assert.equal((await post('/api/settings', { outputDir: output })).status, 200);
    latest = await generate();
    assert.equal(latest.record.filename, '哈尔-6.html');
    assert.equal(path.dirname(latest.record.path), output);
  });
  await t.test('重启后继续编号，文件被移走也不重用编号', async () => {
    const previous = latest.record;
    await fs.unlink(previous.path);
    await stop(); await start();
    latest = await generate();
    assert.equal(latest.record.generationNumber, previous.generationNumber + 1);
    assert.equal(latest.record.filename, '哈尔-' + latest.record.generationNumber + '.html');
  });
  await t.test('遇到同名文件顺延且不覆盖，顺延编号在重启后保留', async () => {
    const previous = latest.record.generationNumber;
    const collision = path.join(path.dirname(latest.record.path), '哈尔-' + (previous + 1) + '.html');
    await fs.writeFile(collision, '保留内容');
    latest = await generate();
    assert.equal(latest.record.generationNumber, previous + 2);
    assert.equal(await fs.readFile(collision, 'utf8'), '保留内容');
    const sequence = latest.record.generationNumber;
    await stop(); await start();
    latest = await generate();
    assert.equal(latest.record.generationNumber, sequence + 1);
  });
  await t.test('同时保存多个副本不会重复编号', async () => {
    const previous = latest.record.generationNumber;
    const responses = await Promise.all(Array.from({ length: 3 }, () => post('/api/save', { providerId: p.id, code: html })));
    const records = await Promise.all(responses.map(async response => { assert.equal(response.status, 200); return (await response.json()).record; }));
    assert.deepEqual(records.map(r => r.generationNumber).sort((a, b) => a - b), [previous + 1, previous + 2, previous + 3]);
    assert.equal(new Set(records.map(r => r.filename)).size, records.length);
    for (const r of records) assert.equal(await fs.readFile(r.path, 'utf8'), html);
    latest = { record: records.reduce((a, b) => a.generationNumber > b.generationNumber ? a : b) };
  });
  await t.test('失败不增加保存次数', async () => {
    const before = await state(), previous = latest.record.generationNumber;
    fail = true;
    assert.equal((await generate()).type, 'error');
    assert.equal((await state()).history.length, before.history.length);
    fail = false;
    latest = await generate();
    assert.equal(latest.record.generationNumber, previous + 1);
  });
});
