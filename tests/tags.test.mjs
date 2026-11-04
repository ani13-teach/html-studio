import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';

test('供应商多标签管理、校验、旧配置兼容与持久化', { timeout: 30000 }, async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'html-studio-tags-'));
  const dataDir = path.join(temp, 'data'), configFile = path.join(dataDir, 'config.json');
  let app, url;
  const start = async () => { app = await createApp({ dataDir, outputDir: path.join(temp, 'results') }); url = await app.listen(); };
  const stop = async () => { app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); };
  t.after(async () => { if (app?.server.listening) await stop(); await fs.rm(temp, { recursive: true, force: true }); });
  const post = (route, data, token = app.token) => fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': token }, body: JSON.stringify(data) });
  const state = () => fetch(url + '/api/state').then(r => r.json());
  const ok = async (route, data) => { const response = await post(route, data); const result = await response.json(); assert.equal(response.status, 200, result.error); return result; };
  await start();
  let p = (await ok('/api/provider', { name: '标签测试', type: 'openai', baseUrl: 'http://127.0.0.1:1', model: 'test-model', apiKey: 'tag-test-secret' })).provider;
  await t.test('没有标签的旧配置仍可读取和保存', async () => {
    await stop();
    const legacy = JSON.parse(await fs.readFile(configFile, 'utf8'));
    delete legacy.tags; delete legacy.providers[0].tagIds;
    await fs.writeFile(configFile, JSON.stringify(legacy));
    await start();
    assert.deepEqual((await state()).tags, []); assert.deepEqual((await state()).providers[0].tagIds, []);
    p = (await ok('/api/provider', { ...p, name: '兼容旧配置' })).provider;
    assert.deepEqual(p.tagIds, []);
  });
  let first, second;
  await t.test('新增、重复名称及非法名称校验', async () => {
    assert.equal((await post('/api/tag', { name: '无权限' }, 'invalid')).status, 403);
    for (const name of ['', '   ', 'a'.repeat(51), null, 3]) assert.equal((await post('/api/tag', { name })).status, 400);
    first = (await ok('/api/tag', { name: ' 常用 ' })).tag;
    second = (await ok('/api/tag', { name: 'Backup' })).tag;
    assert.equal(first.name, '常用');
    assert.equal((await post('/api/tag', { name: '常用' })).status, 400);
    assert.equal((await post('/api/tag', { name: 'backup' })).status, 400);
    assert.equal((await post('/api/tag', { id: 'missing', name: '不存在' })).status, 400);
  });
  let encryptedKey;
  await t.test('多标签去重，省略时保留，空数组可清空', async () => {
    p = (await ok('/api/provider', { ...p, tagIds: [first.id, second.id, first.id] })).provider;
    assert.deepEqual(p.tagIds, [first.id, second.id]);
    const { tagIds, ...withoutTags } = p;
    p = (await ok('/api/provider', { ...withoutTags, model: 'updated-model' })).provider;
    assert.deepEqual(p.tagIds, tagIds);
    for (const value of [null, 'all', [first.id, 'missing'], [false]]) assert.equal((await post('/api/provider', { ...p, tagIds: value })).status, 400);
    assert.deepEqual((await state()).providers[0].tagIds, tagIds);
    p = (await ok('/api/provider', { ...p, tagIds: [] })).provider; assert.deepEqual(p.tagIds, []);
    p = (await ok('/api/provider', { ...p, tagIds })).provider;
    encryptedKey = JSON.parse(await fs.readFile(configFile, 'utf8')).providers[0].encryptedKey;
    assert.ok(encryptedKey); assert.ok(!JSON.stringify(await state()).includes('tag-test-secret'));
  });
  await t.test('重命名不改变归属，重复改名失败不改数据', async () => {
    assert.equal((await post('/api/tag', { id: first.id, name: 'BACKUP' })).status, 400);
    first = (await ok('/api/tag', { id: first.id, name: '主力' })).tag;
    assert.equal((await state()).tags.find(tag => tag.id === first.id).name, '主力');
    assert.deepEqual((await state()).providers[0].tagIds, [first.id, second.id]);
  });
  await t.test('重启后保留标签及关联', async () => {
    await stop(); await start();
    const saved = await state(); assert.deepEqual(saved.tags, [first, second]);
    assert.deepEqual(saved.providers[0].tagIds, [first.id, second.id]);
  });
  await t.test('删除仅移除指定标签，不影响供应商、密钥和其他标签', async () => {
    assert.equal((await post('/api/tag/delete', { id: first.id }, 'invalid')).status, 403);
    assert.equal((await post('/api/tag/delete', { id: 'missing' })).status, 400);
    await ok('/api/tag/delete', { id: first.id });
    let saved = await state(); assert.deepEqual(saved.tags, [second]); assert.equal(saved.providers.length, 1);
    assert.deepEqual(saved.providers[0].tagIds, [second.id]); assert.equal(saved.providers[0].model, 'updated-model');
    assert.equal(saved.selectedProviderId, p.id);
    assert.equal(JSON.parse(await fs.readFile(configFile, 'utf8')).providers[0].encryptedKey, encryptedKey);
    assert.equal((await post('/api/provider', { ...p, tagIds: [first.id] })).status, 400);
    await ok('/api/tag/delete', { id: second.id }); await stop(); await start();
    saved = await state(); assert.deepEqual(saved.tags, []); assert.deepEqual(saved.providers[0].tagIds, []);
  });
  await t.test('并发修改保留所有新增标签', async () => {
    const results = await Promise.all(['A', 'B', 'C'].map(name => ok('/api/tag', { name })));
    assert.equal((await state()).tags.length, results.length);
    const duplicates = await Promise.all([post('/api/tag', { name: 'D' }), post('/api/tag', { name: 'D' })]);
    assert.deepEqual(duplicates.map(r => r.status).sort(), [200, 400]);
  });
});
