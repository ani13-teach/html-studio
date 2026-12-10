import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { generate } from '../lib/providers.mjs';
import { createProviderFetch } from '../lib/network.mjs';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';

const html = '<!DOCTYPE html><html><body>测试</body></html>';
const provider = { type: 'openai', model: 'test', baseUrl: 'http://127.0.0.1', maxTokens: 4096 };
const sse = value => 'data: ' + JSON.stringify(value) + '\n\n';
const thought = 'private-reasoning-secret';
const reply = type => type === 'openai' ? { choices: [{ delta: { content: html } }] }
  : type === 'responses' ? { type: 'response.output_text.delta', delta: html }
  : type === 'anthropic' ? { type: 'content_block_delta', delta: { type: 'text_delta', text: html } }
  : { candidates: [{ content: { parts: [{ text: html }] } }] };
const reasoning = type => type === 'openai' ? { choices: [{ delta: { reasoning_content: thought } }] }
  : type === 'responses' ? { type: 'response.reasoning_summary_text.delta', delta: thought }
  : type === 'anthropic' ? { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: thought } }
  : { candidates: [{ content: { parts: [{ text: thought, thought: true }] } }] };
const finished = type => type === 'openai' ? { choices: [{ finish_reason: 'stop', delta: {} }] }
  : type === 'responses' ? { type: 'response.completed', response: { status: 'completed', output: [{ content: [{ type: 'output_text', text: html }] }] } }
  : type === 'anthropic' ? { type: 'message_stop' } : { candidates: [{ finishReason: 'STOP' }] };

test('四种接口显示思考阶段、计时和字节数，思考内容不进入代码或进度记录，完成事件无需等待断开', async () => {
  for (const type of ['openai', 'responses', 'anthropic', 'gemini']) {
    const progress = []; let code = '', cancelled = false;
    const raw = sse(reasoning(type)) + sse(reply(type)) + sse(finished(type));
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(raw)); }, cancel() { cancelled = true; } });
    await generate({ ...provider, type }, 'key', 'test', new AbortController().signal, text => { code += text; },
      async () => new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }), { onProgress: value => progress.push(value), totalTimeoutMs: 1000 });
    assert.equal(code, html, type); assert.equal(cancelled, true, type);
    assert.deepEqual([...new Set(progress.map(value => value.phase))], ['connecting', 'waiting', 'thinking', 'generating', 'saving'], type);
    const last = progress.at(-1);
    for (const name of ['headerMs', 'firstByteMs', 'firstTextMs']) assert.ok(last[name] >= 0, type + name);
    assert.equal(last.receivedBytes, Buffer.byteLength(raw));
    assert.equal(last.reasoningCharacters, thought.length); assert.equal(last.outputCharacters, html.length);
    assert.ok(last.lastByteAt); assert.ok(!JSON.stringify(progress).includes(thought));
  }
});

test('DONE 结束事件在连接保持打开时立即结束，Responses 仅最终事件携带正文也可生成', async () => {
  for (const type of ['openai', 'responses']) {
    let code = '';
    const raw = type === 'openai' ? sse(reply(type)) + 'data: [DONE]\n\n' : sse(finished(type));
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(raw)); } });
    await generate({ ...provider, type }, 'key', 'test', new AbortController().signal, text => { code += text; },
      async () => new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }), { totalTimeoutMs: 1000 });
    assert.equal(code, html);
  }
});

test('非流式响应也记录实际收包和首字', async () => {
  const events = []; let code = '';
  const raw = JSON.stringify({ choices: [{ message: { content: html } }] });
  await generate(provider, 'key', 'test', new AbortController().signal, text => { code += text; },
    async () => new Response(raw), { onProgress: value => events.push(value) });
  assert.equal(code, html); assert.equal(events.at(-1).receivedBytes, Buffer.byteLength(raw));
  assert.ok(events.at(-1).firstTextAt);
});

test('响应流中断显示中文报错，保留已收到的正文', async () => {
  let code = '', controller;
  const stream = new ReadableStream({ start(value) { controller = value; controller.enqueue(new TextEncoder().encode(sse(reply('openai')))); } });
  const running = generate(provider, 'key', 'test', new AbortController().signal, text => { code += text; queueMicrotask(() => controller.error(new Error('aborted'))); },
    async () => new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }));
  await assert.rejects(running, /供应商响应流中断/); assert.equal(code, html);
});

test('真实 HTTP 连接区分未响应、长时间无数据与总时长，心跳和思考持续到达时继续等待', { timeout: 15000 }, async t => {
  let mode = 'no-headers';
  const mock = http.createServer(async (req, res) => {
    for await (const chunk of req) void chunk;
    if (mode === 'no-headers') return;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.flushHeaders();
    if (mode === 'idle') { res.write(sse(reply('openai'))); return; }
    const timer = setInterval(() => res.write(mode === 'thinking' ? sse(reasoning('openai')) : ': heartbeat\n\n'), 20);
    const finish = mode === 'thinking' ? setTimeout(() => res.end(sse(reply('openai')) + 'data: [DONE]\n\n'), 250) : null;
    res.once('close', () => { clearInterval(timer); clearTimeout(finish); });
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  t.after(async () => { mock.closeAllConnections(); await new Promise(resolve => mock.close(resolve)); });
  const fetchProvider = createProviderFetch(() => ({ mode: 'direct', url: '' }));
  const p = { ...provider, baseUrl: 'http://127.0.0.1:' + mock.address().port };
  const limits = { connectTimeoutMs: 200, idleTimeoutMs: 150, totalTimeoutMs: 1200 };
  const run = (onProgress = () => {}, options = {}) => generate(p, 'key', 'test', new AbortController().signal, () => {}, fetchProvider, { ...limits, ...options, onProgress });
  await assert.rejects(run(), /未返回响应/);
  mode = 'idle'; const idleEvents = [];
  await assert.rejects(run(value => idleEvents.push(value)), /未传回数据/);
  assert.equal(idleEvents.at(-1).lastPhase, 'generating'); assert.equal(idleEvents.at(-1).outputCharacters, html.length);
  mode = 'thinking'; const thinkingEvents = [];
  await run(value => thinkingEvents.push(value));
  assert.ok(thinkingEvents.at(-1).firstTextMs >= 200);
  assert.ok(thinkingEvents.some(value => value.phase === 'thinking'));
  mode = 'heartbeat'; await assert.rejects(run(() => {}, { totalTimeoutMs: 300 }), /生成超过/);
});

test('生成 API 实时发送阶段、保存每家计时及故障，日志不含密钥、需求或思考正文', { timeout: 30000 }, async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'html-generation-progress-'));
  const key = 'generation-progress-secret', prompt = 'private-prompt-secret';
  const mock = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const payload = JSON.parse(raw);
    if (payload.model === 'silent') return;
    if (payload.model === 'rejected') { res.writeHead(503); return res.end(JSON.stringify({ error: { message: 'bad ' + key } })); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(sse(reasoning('openai')));
    const timer = setInterval(() => res.write(sse(reasoning('openai'))), 40);
    const finish = setTimeout(() => res.write(sse(reply('openai')) + 'data: [DONE]\n\n'), 250);
    res.once('close', () => { clearInterval(timer); clearTimeout(finish); });
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const dataDir = path.join(temp, 'data');
  const app = await createApp({ dataDir, outputDir: path.join(temp, 'results'), generationLimits: { connectTimeoutMs: 1000, idleTimeoutMs: 500, totalTimeoutMs: 4000 } });
  const url = await app.listen();
  t.after(async () => { await app.shutdown(); mock.closeAllConnections(); await new Promise(resolve => mock.close(resolve)); await fs.rm(temp, { recursive: true, force: true }); });
  const post = (route, data) => fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': app.token }, body: JSON.stringify(data) });
  const ids = [];
  for (const model of ['thinking', 'silent', 'rejected']) {
    const response = await post('/api/provider', { name: model, type: 'openai', model, baseUrl: 'http://127.0.0.1:' + mock.address().port, apiKey: key });
    ids.push((await response.json()).provider.id);
  }
  const response = await post('/api/generate', { providerIds: ids, prompt });
  const events = (await response.text()).trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.at(-1), { type: 'batch_done', total: 3, succeeded: 1, failed: 2 });
  assert.ok(events.some(event => event.type === 'progress' && event.progress.phase === 'thinking'));
  const raw = await fs.readFile(path.join(dataDir, 'generation-runs.json'), 'utf8');
  for (const secret of [key, thought, prompt]) assert.ok(!raw.includes(secret), secret);
  const run = JSON.parse(raw)[0]; assert.ok(run.finishedAt); assert.equal(run.tasks.length, 3);
  const success = run.tasks.find(task => task.providerId === ids[0]);
  assert.equal(success.phase, 'done'); assert.ok(success.firstTextMs >= 200); assert.ok(success.receivedBytes > 0);
  const silent = run.tasks.find(task => task.providerId === ids[1]);
  assert.equal(silent.phase, 'error'); assert.equal(silent.lastPhase, 'connecting'); assert.equal(silent.firstTextAt, null); assert.match(silent.error, /未返回响应/);
  const failure = run.tasks.find(task => task.providerId === ids[2]);
  assert.equal(failure.phase, 'error'); assert.match(failure.error, /503.*\[密钥\]/);
  assert.ok(failure.firstByteAt); assert.ok(failure.receivedBytes > 0);
  const saved = await fetch(url + '/api/generation-runs').then(response => response.json());
  assert.deepEqual(saved.runs[0], run);
  assert.equal((await fetch(url + '/api/state').then(response => response.json())).busy, false);
});
