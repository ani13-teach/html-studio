import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';

test('历史管理只移除记录，保留文件及累计编号', { timeout: 30000 }, async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'html-studio-history-'));
  const dataDir = path.join(temp, 'data'), outputDir = path.join(temp, 'results');
  const historyFile = path.join(dataDir, 'history.json');
  const html = '<!DOCTYPE html><html><body>历史管理测试</body></html>';
  let app, url;
  const start = async () => { app = await createApp({ dataDir, outputDir }); url = await app.listen(); };
  const stop = async () => { app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); };
  t.after(async () => {
    if (app?.server.listening) await stop();
    await fs.rm(temp, { recursive: true, force: true });
  });
  await start();
  const post = (route, value, headers = {}) => fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': app.token, ...headers }, body: JSON.stringify(value) });
  const getState = () => fetch(url + '/api/state').then(r => r.json());
  const save = async prompt => {
    const response = await post('/api/save', { code: html, prompt });
    assert.equal(response.status, 200);
    return (await response.json()).record;
  };
  const remove = ids => post('/api/history/delete', { ids });
  const first = await save('第一条'), second = await save('第二条'), third = await save('第三条');

  await t.test('校验凭证、来源和选择范围，拒绝非法请求', async () => {
    assert.equal((await post('/api/history/delete', { ids: [first.id] }, { 'X-Local-Token': 'invalid' })).status, 403);
    assert.equal((await post('/api/history/delete', { ids: [first.id] }, { Origin: 'https://example.com' })).status, 403);
    for (const value of [{}, { ids: [] }, { ids: first.id }, { ids: [null] }, { ids: [first.id, 1] }, { ids: [' '] }]) {
      assert.equal((await post('/api/history/delete', value)).status, 400);
    }
    assert.equal((await getState()).history.length, 3);
  });
  await t.test('删除单条，只改历史；副本及文件不受影响', async () => {
    const copy = await post('/api/save', { code: html, parentId: first.id });
    assert.equal(copy.status, 200);
    const child = (await copy.json()).record;
    const response = await remove([first.id]);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.deepEqual(result.deletedIds, [first.id]);
    assert.ok(result.history.some(r => r.id === child.id && r.parentId === first.id));
    assert.equal(await fs.readFile(first.path, 'utf8'), html);
    assert.equal((await fetch(url + '/api/result?id=' + first.id)).status, 404);
    assert.equal((await fetch(url + '/api/result?id=' + second.id)).status, 200);
    assert.equal((await fetch(url + '/api/download?id=' + first.id)).status, 404);
  });
  await t.test('批量去重，忽略已移除的记录，不删除其他作品', async () => {
    const result = await (await remove([second.id, third.id, second.id, first.id, 'unknown-id'])).json();
    assert.deepEqual(new Set(result.deletedIds), new Set([second.id, third.id]));
    assert.equal(result.history.length, 1);
    for (const r of [first, second, third]) assert.equal(await fs.readFile(r.path, 'utf8'), html);
    assert.deepEqual((await (await remove([second.id])).json()).deletedIds, []);
  });
  await t.test('文件已移动也可以移除历史', async () => {
    const record = await save('已移动');
    const moved = path.join(temp, 'moved.html');
    await fs.rename(record.path, moved);
    assert.equal((await remove([record.id])).status, 200);
    assert.equal(await fs.readFile(moved, 'utf8'), html);
    assert.ok(!(await getState()).history.some(r => r.id === record.id));
  });
  await t.test('写入失败时保留记录，可以重试', async () => {
    const record = await save('删除失败重试');
    const backup = historyFile + '.backup';
    await fs.rename(historyFile, backup); await fs.mkdir(historyFile);
    try {
      assert.equal((await remove([record.id])).status, 400);
      assert.ok((await getState()).history.some(r => r.id === record.id));
      assert.equal(await fs.readFile(record.path, 'utf8'), html);
    } finally {
      await fs.rmdir(historyFile); await fs.rename(backup, historyFile);
    }
    assert.equal((await remove([record.id])).status, 200);
  });
  await t.test('并发保存和删除不会丢失新记录', async () => {
    const before = (await getState()).history;
    const removedIds = before.map(r => r.id);
    const results = await Promise.all([
      ...Array.from({ length: 5 }, (_, i) => save('并发作品 ' + i)),
      remove(removedIds),
      remove(removedIds)
    ]);
    for (const response of results.slice(5)) assert.equal(response.status, 200);
    const after = (await getState()).history;
    assert.deepEqual(new Set(after.map(r => r.id)), new Set(results.slice(0, 5).map(r => r.id)));
    assert.equal(new Set(after.map(r => r.filename)).size, after.length);
  });
  await t.test('清空后重启仍为空，切换目录继续累计编号', async () => {
    const before = (await getState()).history;
    const highest = Math.max(...before.map(r => r.generationNumber));
    assert.equal((await remove(before.map(r => r.id))).status, 200);
    assert.deepEqual(JSON.parse(await fs.readFile(historyFile, 'utf8')), []);
    for (const r of before) assert.equal(await fs.readFile(r.path, 'utf8'), html);
    await stop(); await start();
    assert.deepEqual((await getState()).history, []);
    assert.equal((await post('/api/settings', { outputDir: path.join(temp, 'new-results') })).status, 200);
    const next = await save('清空后继续');
    assert.equal(next.generationNumber, highest + 1);
    assert.equal(next.filename, '手动编辑-' + (highest + 1) + '.html');
  });
});
