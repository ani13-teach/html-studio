import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createApp } from '../server.mjs';
import { auditRequest } from '../lib/cache-audit.mjs';
import { COIN_RU_QUESTION, COIN_RU_PROMPT, RU_STRICT_INSTRUCTIONS, RU_ANALYSIS_INSTRUCTIONS } from '../lib/degradation.mjs';

const types = ['openai', 'responses', 'anthropic', 'gemini'];
function texts(type, payload) {
  if (type === 'responses') return [payload.instructions, ...payload.input.map(item => item.content)];
  if (type === 'anthropic') return [payload.system, ...payload.messages.flatMap(item => item.content.map(block => block.text))];
  if (type === 'gemini') return [...payload.systemInstruction.parts.map(part => part.text), ...payload.contents.flatMap(item => item.parts.map(part => part.text))];
  return payload.messages.map(item => item.content);
}
function reply(type, text, truncated = false) {
  if (type === 'responses') return {
    status: truncated ? 'incomplete' : 'completed', ...(truncated ? { incomplete_details: { reason: 'max_output_tokens' } } : {}),
    output: [{ type: 'reasoning', summary: [{ type: 'summary_text', text: '最终答案：32' }] }, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }]
  };
  if (type === 'anthropic') return { content: [{ type: 'thinking', thinking: '最终答案：32' }, { type: 'text', text }], stop_reason: truncated ? 'max_tokens' : 'end_turn' };
  if (type === 'gemini') return { candidates: [{ content: { parts: [{ text: '最终答案：32', thought: true }, { text }] }, finishReason: truncated ? 'MAX_TOKENS' : 'STOP' }] };
  return { choices: [{ message: { role: 'assistant', content: text, reasoning_content: '最终答案：32' }, finish_reason: truncated ? 'length' : 'stop' }] };
}

test('四种接口全俄语请求、中文结尾判分、隐藏推理隔离和截断复核', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'degradation-russian-api-'));
  let app, current, captures = [];
  const mock = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const payload = JSON.parse(raw);
    const type = req.url.includes('/responses') ? 'responses' : req.url.includes('/messages') ? 'anthropic' : /generatecontent/i.test(req.url) ? 'gemini' : 'openai';
    captures.push({ type, payload });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(reply(type, current.answer, current.truncated)));
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    if (app) { app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); }
    mock.closeAllConnections(); await new Promise(resolve => mock.close(resolve));
    await fs.rm(temp, { recursive: true, force: true });
  });
  app = await createApp({ dataDir: path.join(temp, 'data') });
  const url = await app.listen();
  const post = (route, value) => fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': app.token }, body: JSON.stringify(value) });
  const ids = [];
  for (const type of types) {
    const response = await post('/api/provider', { name: type, type, baseUrl: 'http://127.0.0.1:' + mock.address().port, model: 'test-model', apiKey: 'russian-test-secret' });
    assert.equal(response.status, 200); ids.push((await response.json()).provider.id);
  }
  const cases = [
    { mode: 'analysis', answer: '最终答案：23', status: 'pass', extracted: 23 },
    { mode: 'analysis', answer: 'Возьмём 7 медных и 16 железных монет.\n最终答案：23', status: 'pass', extracted: 23 },
    { mode: 'analysis', answer: '最终答案：32', status: 'fail', extracted: 32 },
    { mode: 'analysis', answer: '最终答案：230', status: 'fail', extracted: 230 },
    { mode: 'analysis', answer: '最终答案：23/2', status: 'review' },
    { mode: 'analysis', answer: '最终答案：32\n最终答案：23', status: 'review' },
    { mode: 'analysis', answer: '最终答案：23\n最终答案：无', status: 'review' },
    { mode: 'analysis', answer: 'Пример оформления:\n最终答案：23', status: 'review' },
    { mode: 'analysis', answer: '最终答案：23', truncated: true, status: 'review' },
    { mode: 'strict', answer: '23', status: 'pass' },
    { mode: 'strict', answer: '32', status: 'fail', extracted: 32 },
    { mode: 'strict', answer: '最终答案：23', status: 'format' },
    { mode: 'strict', answer: '23', truncated: true, status: 'review' }
  ];
  for (current of cases) {
    captures = [];
    const response = await post('/api/degradation-check', { providerIds: ids, questionId: COIN_RU_QUESTION.id, question: '这段中文不得发送', expected: 999, mode: current.mode, rounds: 1, intervalMs: 1000, maxTokens: 256 });
    assert.equal(response.status, 200);
    const raw = await response.text();
    assert.ok(!raw.includes('russian-test-secret'));
    const samples = raw.trim().split('\n').map(JSON.parse).filter(event => event.type === 'result').map(event => event.sample);
    assert.equal(samples.length, types.length);
    for (const sample of samples) {
      assert.equal(sample.answer, current.answer, sample.providerName);
      assert.equal(sample.grade.status, current.status, sample.providerName + ': ' + current.answer);
      assert.equal(sample.grade.extracted, current.extracted, sample.providerName);
      if (current.truncated) assert.match(sample.grade.reason, /截断/);
    }
    assert.deepEqual(captures.map(item => item.type).sort(), [...types].sort());
    for (const { type, payload } of captures) {
      const content = texts(type, payload);
      assert.equal(content[0], current.mode === 'strict' ? RU_STRICT_INSTRUCTIONS : RU_ANALYSIS_INSTRUCTIONS, type);
      assert.ok(content.at(-1).includes(COIN_RU_PROMPT));
      for (const text of content) {
        assert.doesNotMatch(text, /[A-Za-z\p{Script=Han}]/u, type + ': 必须全俄语');
        assert.doesNotMatch(text, /23|999/, type + ': 不得发送参考答案');
      }
    }
  }
});

test('四种接口的流式截断状态均传递给判分入口，缓存审计仍可读取用量', async () => {
  for (const type of types) {
    const data = reply(type, '最终答案：23', true);
    const result = await auditRequest({ type, model: 'test', baseUrl: 'http://127.0.0.1' }, 'test-key', [{ role: 'user', content: COIN_RU_PROMPT }], 256, new AbortController().signal, async () => new Response('data: ' + JSON.stringify(data) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } }), RU_ANALYSIS_INSTRUCTIONS);
    assert.equal(result.truncated, true, type);
    assert.ok(result.reply, type);
  }
});
