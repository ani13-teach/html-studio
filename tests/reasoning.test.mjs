import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createApp } from '../server.mjs';
import { generate } from '../lib/providers.mjs';
import { auditPayload } from '../lib/cache-audit.mjs';

const types = ['openai', 'responses', 'anthropic', 'gemini'];
const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
function effort(type, payload) {
  if (type === 'responses') return payload.reasoning?.effort;
  if (type === 'anthropic') return payload.output_config?.effort;
  if (type === 'gemini') return payload.generationConfig?.thinkingConfig?.thinkingLevel;
  return payload.reasoning_effort;
}
function expected(type, level) { return type === 'gemini' ? (level === 'max' ? 'xhigh' : level).toUpperCase() : level; }
function reply(type, text) {
  if (type === 'responses') return { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }] };
  if (type === 'anthropic') return { content: [{ type: 'text', text }], stop_reason: 'end_turn' };
  if (type === 'gemini') return { candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] };
  return { choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }] };
}

test('生成和审计的四种接口发送所选五档推理等级，缺省 high，Gemini max 映射 xhigh', async () => {
  for (const type of types) for (const level of [undefined, ...levels]) {
    const p = { type, model: 'test-model', maxTokens: 4096, baseUrl: 'http://127.0.0.1', reasoningLevel: level };
    let sent;
    await generate(p, 'test-key', 'test', new AbortController().signal, () => {}, async (_url, options) => {
      sent = JSON.parse(options.body);
      return Response.json(reply(type, '<!DOCTYPE html><html></html>'));
    });
    assert.equal(effort(type, sent), expected(type, level || 'high'), `${type} generation ${level}`);
    const audit = auditPayload(p, [{ role: 'user', content: 'test' }], 512);
    assert.equal(effort(type, audit), expected(type, level || 'high'), `${type} audit ${level}`);
    assert.equal(sent.max_tokens ?? sent.max_output_tokens ?? sent.generationConfig?.maxOutputTokens, 4096);
  }
});

test('全局设置默认 high、保存重启保留，生成/缓存审计/降智检测均采用所选等级', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'html-reasoning-'));
  let app, captures = [];
  const mock = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const payload = JSON.parse(raw);
    const type = req.url.includes('/responses') ? 'responses' : req.url.includes('/messages') ? 'anthropic' : /generatecontent/i.test(req.url) ? 'gemini' : 'openai';
    captures.push({ type, payload });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(reply(type, payload.stream ? '<!DOCTYPE html><html><body>OK</body></html>' : '最终答案：23')));
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  t.after(async () => { if (app) { app.server.closeAllConnections(); await new Promise(r => app.server.close(r)); } mock.closeAllConnections(); await new Promise(r => mock.close(r)); await fs.rm(temp, { recursive: true, force: true }); });
  const dataDir = path.join(temp, 'data');
  app = await createApp({ dataDir, outputDir: path.join(temp, 'results') }); let url = await app.listen();
  const post = (route, value) => fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': app.token }, body: JSON.stringify(value) });
  const state = () => fetch(url + '/api/state').then(r => r.json());
  assert.equal((await state()).reasoningLevel, 'high');
  const ids = [];
  for (const type of types) {
    const response = await post('/api/provider', { name: type, type, baseUrl: 'http://127.0.0.1:' + mock.address().port, model: 'test-model', apiKey: 'test-reasoning-secret' });
    assert.equal(response.status, 200); ids.push((await response.json()).provider.id);
  }
  const initial = await post('/api/generate', { providerIds: ids, prompt: '测试默认等级' }); await initial.text();
  assert.equal(captures.length, 4); captures.forEach(({ type, payload }) => assert.equal(effort(type, payload), expected(type, 'high')));
  for (const level of levels) {
    const save = await post('/api/settings', { reasoningLevel: level }); assert.equal(save.status, 200); assert.equal((await save.json()).reasoningLevel, level);
  }
  assert.equal((await post('/api/settings', { reasoningLevel: 'extreme' })).status, 400);
  assert.equal((await state()).reasoningLevel, 'max');
  app.server.closeAllConnections(); await new Promise(r => app.server.close(r));
  app = await createApp({ dataDir }); url = await app.listen();
  assert.equal((await state()).reasoningLevel, 'max');
  const routes = [
    ['/api/generate', { providerIds: ids, prompt: '测试最高等级' }],
    ['/api/cache-audit', { providerIds: ids, rounds: 2, intervalMs: 0, maxTokens: 256, contentLength: 1000, appendLength: 128 }],
    ['/api/degradation-check', { providerIds: ids, questionId: 'coin-blind-touch', mode: 'analysis', rounds: 1, intervalMs: 1000, maxTokens: 256 }]
  ];
  for (const [route, value] of routes) {
    captures = [];
    const response = await post(route, value); assert.equal(response.status, 200, route); await response.text();
    assert.equal(captures.length, route.includes('cache-audit') ? 8 : 4, route);
    captures.forEach(({ type, payload }) => assert.equal(effort(type, payload), expected(type, 'max'), route + ' ' + type));
  }
});
