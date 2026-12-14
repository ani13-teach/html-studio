import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';
import { endpoint, cleanHTML } from '../lib/providers.mjs';
import { PRESETS } from '../lib/presets.mjs';
import { resultFilename, nextGenerationNumber } from '../lib/filenames.mjs';

test('接口地址与 HTML 校验', () => {
  assert.equal(endpoint({ type: 'openai', baseUrl: 'https://example.com' }), 'https://example.com/v1/chat/completions');
  assert.equal(endpoint({ type: 'anthropic', baseUrl: 'https://example.com/v1/messages' }), 'https://example.com/v1/messages');
  assert.equal(endpoint({ type: 'responses', baseUrl: 'https://example.com/v1' }), 'https://example.com/v1/responses');
  assert.equal(endpoint({ type: 'gemini', baseUrl: 'https://example.com', model: 'gemini-test' }), 'https://example.com/v1beta/models/gemini-test:streamGenerateContent?alt=sse');
  assert.equal(cleanHTML('```html\n<!DOCTYPE html><html>你好</html>\n```'), '<!DOCTYPE html><html>你好</html>');
  assert.throws(() => cleanHTML('<html>unfinished'));
});

test('文件名只使用供应商名称和累计次数', () => {
  assert.equal(resultFilename('哈尔', 3), '哈尔-3.html');
  assert.equal(resultFilename('另一家', 1), '另一家-1.html');
  assert.equal(resultFilename(null, 1), '手动编辑-1.html');
  assert.equal(resultFilename('../非法/名称:*? .', 2), '..非法名称-2.html');
  assert.equal(resultFilename(' /:*? ', 1), '手动编辑-1.html');
  const provider = { id: 'supplier-1', name: '哈尔', model: 'test-model' };
  const legacy = [{ providerId: provider.id }, { providerName: '哈尔', model: 'test-model' }, { providerId: 'other' }];
  assert.equal(nextGenerationNumber(legacy, provider), 3);
  assert.equal(nextGenerationNumber([...legacy, { providerId: provider.id, generationNumber: 8 }], provider), 9);
});

test('更新期间仍提供同一套页面资源，重启后才加载新版', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'html-studio-assets-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const publicDir = path.join(temp, 'public');
  await fs.cp(new URL('../public/', import.meta.url), publicDir, { recursive: true });
  const options = { publicDir, dataDir: path.join(temp, 'data') };
  const assets = [['/', 'index.html'], ['/app.js', 'app.js'], ['/styles.css', 'styles.css']];
  const app = await createApp(options);
  t.after(() => app.shutdown());
  const url = await app.listen();
  for (const [route, file] of assets) {
    const original = await fs.readFile(path.join(publicDir, file), 'utf8');
    await fs.writeFile(path.join(publicDir, file), 'updated ' + file);
    const response = await fetch(url + route);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), original);
  }
  await app.shutdown();
  const restartedApp = await createApp(options);
  t.after(() => restartedApp.shutdown());
  const restartedURL = await restartedApp.listen();
  for (const [route, file] of assets) {
    assert.equal(await fetch(restartedURL + route).then(r => r.text()), 'updated ' + file);
  }
});

test('本地服务完整流程', { timeout: 120000 }, async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'html-studio-test-'));
  const html = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>测试作品</title></head><body>孙悟空大战杨戬<script>window.demo=1</script></body></html>';
  let mode = 'normal', captured = [], slowClosed = false;
  const mock = http.createServer(async (req, res) => {
    if (req.method === 'GET') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ data: [{ id: 'test-model' }] })); }
    let raw = ''; for await (const c of req) raw += c;
    const payload = JSON.parse(raw); captured.push({ path: req.url, payload, headers: req.headers });
    if (mode === 'fail') { res.writeHead(401); return res.end(JSON.stringify({ error: { message: 'bad test-secret-key' } })); }
    if (mode === 'json') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify(req.url.includes('/responses') ? { status: 'completed', output: [{ content: [{ type: 'output_text', text: html }] }] }
        : req.url.includes('/messages') ? { content: [{ type: 'text', text: html }], stop_reason: 'end_turn' }
        : req.url.includes('streamGenerateContent') ? { candidates: [{ content: { parts: [{ text: html }] }, finishReason: 'STOP' }] }
        : { choices: [{ message: { content: html }, finish_reason: 'stop' }] }));
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (mode === 'slow') {
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '<!DOCTYPE html>' } }] }) + '\n\n');
      const timer = setInterval(() => res.write(': heartbeat\n\n'), 50);
      res.on('close', () => { clearInterval(timer); slowClosed = true; }); return;
    }
    const chunks = [html.slice(0, 40), html.slice(40)];
    for (const text of chunks) {
      const j = req.url.includes('/responses') ? { type: 'response.output_text.delta', delta: text }
        : req.url.includes('/messages') ? { type: 'content_block_delta', delta: { type: 'text_delta', text } }
        : req.url.includes('streamGenerateContent') ? { candidates: [{ content: { parts: [{ text }] } }] }
        : { choices: [{ delta: { content: text } }] };
      // Split UTF-8 bytes to exercise streaming decoding.
      const b = Buffer.from('data: ' + JSON.stringify(j) + '\r\n\r\n');
      res.write(b.subarray(0, b.length - 5)); res.write(b.subarray(b.length - 5));
    }
    if (mode === 'length') res.write('data: ' + JSON.stringify({ choices: [{ finish_reason: 'length', delta: {} }] }) + '\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const mockUrl = 'http://127.0.0.1:' + mock.address().port;
  const app = await createApp({ dataDir: path.join(temp, 'data'), outputDir: path.join(temp, 'results') });
  const url = await app.listen();
  t.after(async () => { app.server.closeAllConnections(); mock.closeAllConnections(); await Promise.all([new Promise(r => app.server.close(r)), new Promise(r => mock.close(r))]); await fs.rm(temp, { recursive: true, force: true }); });
  async function post(route, data, extra = {}) {
    return fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': app.token }, body: JSON.stringify(data), ...extra });
  }
  let state = await fetch(url + '/api/state').then(r => r.json()), ids = [], records = [];
  assert.equal(state.providers.length, 0);
  await t.test('本机边界与请求保护', async () => {
    assert.equal((await fetch(url + '/api/state', { headers: { Origin: 'null' } })).status, 403);
    const wrongHost = await new Promise((resolve, reject) => { const req = http.get(url + '/api/state', { headers: { Host: 'evil.example' } }, r => { r.resume(); resolve(r.statusCode); }); req.on('error', reject); });
    assert.equal(wrongHost, 403);
    assert.equal((await fetch(url + '/api/settings', { method: 'POST', body: '{}' })).status, 403);
    assert.equal((await post('/api/settings', {}, { headers: { 'X-Local-Token': app.token, Origin: 'http://evil.example' } })).status, 403);
    assert.equal((await fetch(url + '/data/config.json')).status, 404);
  });
  await t.test('未保存配置可获取模型，不写入配置', async () => {
    const before = await fetch(url + '/api/state').then(r => r.json());
    for (const type of ['openai', 'responses', 'anthropic', 'gemini']) {
      const result = await post('/api/models', { type, baseUrl: mockUrl, apiKey: 'draft-test-key' });
      assert.equal(result.status, 200); assert.deepEqual((await result.json()).models, ['test-model']);
    }
    assert.equal((await post('/api/models', { type: 'openai', baseUrl: mockUrl })).status, 400);
    assert.equal((await post('/api/models', { type: 'openai', baseUrl: 'file:///tmp', apiKey: 'draft-test-key' })).status, 400);
    const after = await fetch(url + '/api/state').then(r => r.json());
    assert.deepEqual(after.providers, before.providers); assert.equal(after.selectedProviderId, before.selectedProviderId);
    for (const resource of ['/model-picker.js', '/model-picker.css']) assert.equal((await fetch(url + resource)).status, 200);
  });
  for (const type of ['openai', 'responses', 'anthropic', 'gemini']) {
    await t.test(type + ' 配置、模型与生成', async () => {
      const r = await post('/api/provider', { name: type, type, baseUrl: mockUrl, model: 'test-model', maxTokens: 16384, apiKey: 'test-secret-key' });
      assert.equal(r.status, 200, await r.clone().text());
      const p = (await r.json()).provider; ids.push(p.id); assert.equal(p.hasKey, true); assert.equal(p.apiKey, undefined); assert.equal(p.encryptedKey, undefined);
      const modelList = await post('/api/models', { id: p.id }).then(r => r.json()); assert.deepEqual(modelList.models, ['test-model']);
      const response = await post('/api/generate', { providerId: p.id, prompt: '制作孙悟空大战杨戬动画' });
      const events = (await response.text()).trim().split('\n').map(JSON.parse);
      assert.equal(events.at(-1).type, 'done', JSON.stringify(events));
      const done = events.at(-1); records.push(done.record);
      assert.equal(done.record.providerId, p.id);
      assert.equal(done.record.filename, p.name + '-1.html');
      assert.equal(done.record.generationNumber, 1);
      assert.equal(await fs.readFile(done.record.path, 'utf8'), html);
      const cap = captured.at(-1), sent = JSON.stringify(cap.payload);
      assert.ok(!sent.includes(temp)); assert.ok(!('tools' in cap.payload)); assert.ok(!('functions' in cap.payload));
      assert.ok(cap.headers.authorization || cap.headers['x-api-key'] || cap.headers['x-goog-api-key']);
      if (type === 'openai') assert.equal(cap.payload.max_tokens, 16384);
    });
  }
  await t.test('编辑配置时可复用已保存密钥获取模型', async () => {
    const before = await fetch(url + '/api/state').then(r => r.json());
    const result = await post('/api/models', { id: ids[0], type: 'responses', baseUrl: mockUrl + '/v1' });
    assert.equal(result.status, 200); assert.deepEqual((await result.json()).models, ['test-model']);
    assert.deepEqual((await fetch(url + '/api/state').then(r => r.json())).providers, before.providers);
  });
  await t.test('本地密钥保护、配置持久化与切换', async () => {
    const raw = await fs.readFile(path.join(temp, 'data/config.json'), 'utf8'); assert.ok(!raw.includes('test-secret-key')); assert.ok(raw.includes('encryptedKey'));
    const p = (await fetch(url + '/api/state').then(r => r.json())).providers[0];
    const res = await post('/api/provider', { ...p, name: '更新名称', apiKey: '' }); assert.equal(res.status, 200);
    assert.equal((await post('/api/settings', { selectedProviderId: ids[1], outputDir: path.join(temp, 'custom') })).status, 200);
    assert.equal((await post('/api/settings', { outputDir: 'relative' })).status, 400);
    const restarted = await createApp({ dataDir: path.join(temp, 'data') });
    const restoredUrl = await restarted.listen();
    try { const s = await fetch(restoredUrl + '/api/state').then(r => r.json()); assert.equal(s.selectedProviderId, ids[1]); assert.equal(s.history.length, 4); assert.equal(s.outputDir, path.join(temp, 'custom')); }
    finally { restarted.server.closeAllConnections(); await new Promise(r => restarted.server.close(r)); }
  });
  await t.test('预览独立安全策略与临时内容', async () => {
    const result = await post('/api/preview', { code: html }).then(r => r.json());
    const response = await fetch(url + result.url);
    assert.equal(await response.text(), html);
    const csp = response.headers.get('content-security-policy');
    assert.match(csp, /sandbox allow-scripts/); assert.match(csp, /connect-src 'none'/); assert.match(csp, /script-src 'unsafe-inline'/); assert.ok(!csp.includes('allow-same-origin'));
    assert.equal((await fetch(url + '/preview/not-a-preview')).status, 404);
    assert.equal((await fetch(url + result.url, { headers: { Origin: 'null' } })).status, 403);
  });
  await t.test('读取、下载、编辑另存与路径校验', async () => {
    const original = records[0];
    const r = await fetch(url + '/api/result?id=' + original.id).then(r => r.json()); assert.equal(r.code, html);
    const download = await fetch(url + '/api/download?id=' + original.id); assert.match(download.headers.get('content-disposition'), /attachment/); assert.equal(await download.text(), html);
    const save = await post('/api/save', { code: html.replace('测试作品', '编辑后'), parentId: original.id, prompt: '修订版' }).then(r => r.json());
    assert.equal(save.record.providerId, original.providerId);
    assert.equal(save.record.filename, original.providerName + '-2.html');
    assert.equal(save.record.generationNumber, original.generationNumber + 1);
    assert.equal(save.record.parentId, original.id); assert.equal(path.dirname(save.record.path), path.join(temp, 'custom')); assert.equal(await fs.readFile(original.path, 'utf8'), html);
    assert.equal((await fetch(url + '/api/result?id=../../config.json')).status, 404);
    assert.equal((await post('/api/save', { code: '<html>partial' })).status, 400);
  });
  await t.test('预设不参与命名、重复生成与编辑副本连续编号且不覆盖', async () => {
    const events = await post('/api/generate', { providerId: ids[0], prompt: PRESETS[0].prompt, presetId: 'battle' }).then(r => r.text());
    const result = JSON.parse(events.trim().split('\n').at(-1)); assert.equal(result.type, 'done');
    const first = result.record;
    assert.equal(first.filename, '更新名称-' + first.generationNumber + '.html'); assert.equal(first.title, '孙悟空大战杨戬'); assert.equal(first.presetId, 'battle');
    assert.ok(!JSON.stringify(captured.at(-1).payload).includes('presetId'));
    const events2 = await post('/api/generate', { providerId: ids[0], prompt: PRESETS[0].prompt, presetId: 'battle' }).then(r => r.text());
    const second = JSON.parse(events2.trim().split('\n').at(-1)).record;
    assert.equal(second.generationNumber, first.generationNumber + 1);
    assert.equal(second.filename, '更新名称-' + second.generationNumber + '.html');
    const copy = await post('/api/save', { parentId: first.id, prompt: first.prompt, code: html.replace('测试作品', '预设编辑版') }).then(r => r.json());
    assert.equal(copy.record.providerId, ids[0]);
    assert.equal(copy.record.generationNumber, second.generationNumber + 1);
    assert.equal(copy.record.filename, '更新名称-' + copy.record.generationNumber + '.html');
    assert.equal(copy.record.presetName, '孙悟空大战杨戬'); assert.notEqual(copy.record.path, first.path); assert.notEqual(copy.record.path, second.path);
    assert.equal(await fs.readFile(first.path, 'utf8'), html); assert.equal(await fs.readFile(second.path, 'utf8'), html);
    assert.equal((await post('/api/generate', { providerId: ids[0], prompt: 'test', presetId: '../invalid' })).status, 400);
  });
  await t.test('所有预设共用命名规则，不同供应商保留各自 ID', async () => {
    for (const preset of PRESETS) {
      const text = await post('/api/generate', { providerId: ids[1], prompt: preset.prompt, presetId: preset.id }).then(r => r.text());
      const done = JSON.parse(text.trim().split('\n').at(-1));
      assert.equal(done.type, 'done');
      assert.equal(done.record.filename, 'responses-' + done.record.generationNumber + '.html');
      assert.equal(done.record.providerId, ids[1]);
      const download = await fetch(url + '/api/download?id=' + done.record.id);
      assert.ok(download.headers.get('content-disposition').includes(encodeURIComponent(done.record.filename)));
    }
    const manual = await post('/api/save', { code: html, presetId: 'timer' }).then(r => r.json());
    assert.equal(manual.record.providerId, ids[1]);
    assert.equal(manual.record.filename, 'responses-' + manual.record.generationNumber + '.html');
  });
  await t.test('新增默认输出 64000，已有配置不改写', async () => {
    const result = await post('/api/provider', { name: '默认输出检查', type: 'openai', baseUrl: mockUrl, model: 'test-model', apiKey: 'test-default-key' }).then(r => r.json());
    assert.equal(result.provider.maxTokens, 64000);
    const old = (await fetch(url + '/api/state').then(r => r.json())).providers.find(p => p.id === ids[0]); assert.equal(old.maxTokens, 16384);
    const { maxTokens, ...withoutTokens } = old;
    const updated = await post('/api/provider', { ...withoutTokens, name: '保留原输出上限' }).then(r => r.json()); assert.equal(updated.provider.maxTokens, 16384);
  });
  await t.test('错误隐藏密钥，截断输出不保存', async () => {
    const before = (await fetch(url + '/api/state').then(r => r.json())).history.length;
    mode = 'fail'; let result = await post('/api/generate', { providerId: ids[0], prompt: 'test' }).then(r => r.text());
    assert.ok(!result.includes('test-secret-key')); assert.ok(result.includes('HTTP 401'));
    mode = 'length'; result = await post('/api/generate', { providerId: ids[0], prompt: 'test' }).then(r => r.text());
    assert.ok(result.includes('输出达到上限')); assert.equal((await fetch(url + '/api/state').then(r => r.json())).history.length, before); mode = 'normal';
  });
  await t.test('非流式响应兼容与新模型输出参数', async () => {
    mode = 'json';
    for (const id of ids) {
      const text = await post('/api/generate', { providerId: id, prompt: '非流式兼容' }).then(r => r.text());
      assert.equal(JSON.parse(text.trim().split('\n').at(-1)).type, 'done');
    }
    const p = (await fetch(url + '/api/state').then(r => r.json())).providers.find(p => p.id === ids[0]);
    assert.equal((await post('/api/provider', { ...p, tokenParameter: 'max_completion_tokens' })).status, 200);
    await post('/api/generate', { providerId: ids[0], prompt: '新模型输出参数' }).then(r => r.text());
    assert.equal(captured.at(-1).payload.max_completion_tokens, 16384); assert.equal(captured.at(-1).payload.max_tokens, undefined);
    mode = 'normal';
  });
  await t.test('停止生成与忙碌状态', async () => {
    mode = 'slow'; const controller = new AbortController();
    const response = await post('/api/generate', { providerId: ids[0], prompt: 'test' }, { signal: controller.signal });
    const reader = response.body.getReader(); await reader.read();
    assert.equal((await post('/api/generate', { providerId: ids[0], prompt: 'test' })).status, 409);
    controller.abort(); await reader.cancel().catch(() => {});
    for (let i = 0; i < 50 && !slowClosed; i++) await new Promise(r => setTimeout(r, 50));
    assert.ok(slowClosed); mode = 'normal';
  });
});
