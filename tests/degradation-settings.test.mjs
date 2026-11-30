import assert from 'node:assert/strict';
import { test } from 'node:test';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createApp } from '../server.mjs';

test('检测记录默认500条，保存到配置文件且重启后保留，其他设置不覆盖', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'degradation-settings-'));
  const dataDir = path.join(temp, 'data');
  let app;
  const close = async () => { if (app) { app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); app = null; } };
  t.after(async () => { await close(); await fs.rm(temp, { recursive: true, force: true }); });
  app = await createApp({ dataDir, outputDir: path.join(temp, 'results') });
  let url = await app.listen();
  const state = () => fetch(url + '/api/state').then(r => r.json());
  const post = value => fetch(url + '/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': app.token }, body: JSON.stringify(value) });
  assert.equal((await state()).degradationRecordLimit, 500);
  for (const limit of [1, 500, 1200, Number.MAX_SAFE_INTEGER, 800]) {
    const response = await post({ degradationRecordLimit: limit });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).degradationRecordLimit, limit);
    assert.equal(JSON.parse(await fs.readFile(path.join(dataDir, 'config.json'), 'utf8')).degradationRecordLimit, limit);
  }
  for (const value of [0, -1, 1.5, null, '', '500', true, {}, [], Number.MAX_SAFE_INTEGER + 1]) {
    const response = await post({ degradationRecordLimit: value });
    assert.equal(response.status, 400, JSON.stringify(value));
    assert.match((await response.json()).error, /正整数/);
    assert.equal((await state()).degradationRecordLimit, 800);
  }
  assert.equal((await post({ reasoningLevel: 'max' })).status, 200);
  assert.equal((await state()).degradationRecordLimit, 800);
  await close();
  app = await createApp({ dataDir }); url = await app.listen();
  assert.equal((await state()).degradationRecordLimit, 800);
  assert.equal((await state()).reasoningLevel, 'max');
});

test('旧配置和无效的检测记录数量使用默认500条', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'degradation-default-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  for (const value of [undefined, 0, -1, 1.5, null, '800']) {
    await fs.writeFile(path.join(temp, 'config.json'), JSON.stringify({ providers: [], outputDir: path.join(temp, 'results'), degradationRecordLimit: value }));
    const app = await createApp({ dataDir: temp });
    try {
      const url = await app.listen();
      assert.equal((await fetch(url + '/api/state').then(r => r.json())).degradationRecordLimit, 500);
    } finally { app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); }
  }
});
