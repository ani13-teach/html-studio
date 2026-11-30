import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createApp } from '../server.mjs';
import { GEM_IT_PROMPT, GEM_IT_QUESTION, IT_STRICT_INSTRUCTIONS, IT_ANALYSIS_INSTRUCTIONS, QUESTION_PRESETS, validateCheck } from '../lib/degradation.mjs';

test('意大利语宝石题固定原始数据和22参考答案，覆盖客户端替换值', () => {
  assert.ok(QUESTION_PRESETS.includes(GEM_IT_QUESTION));
  assert.match(GEM_IT_PROMPT, /Quadrata \| 8 \| 6 \| 5\nA goccia \| 10 \| 9 \| 7/);
  assert.match(GEM_IT_PROMPT, /scegliere liberamente quante gemme quadrate e quante gemme a goccia/);
  const input = validateCheck({ providerIds: ['p'], questionId: GEM_IT_QUESTION.id, question: '替换题目', expected: 999, mode: 'analysis', intervalMs: 1000, rounds: 1, maxTokens: 256 });
  assert.equal(input.question, GEM_IT_PROMPT);
  assert.equal(input.questionName, GEM_IT_QUESTION.name);
  assert.equal(input.expected, 22);
  for (const text of [GEM_IT_PROMPT, IT_STRICT_INSTRUCTIONS, IT_ANALYSIS_INSTRUCTIONS]) {
    assert.doesNotMatch(text, /[\p{Script=Han}\p{Script=Cyrillic}]/u);
    assert.doesNotMatch(text, /22|23|999/);
  }
  assert.match(IT_ANALYSIS_INSTRUCTIONS, /cinese semplificato di quattro caratteri/);
  assert.match(IT_ANALYSIS_INSTRUCTIONS, /due punti a larghezza piena/);
  assert.match(IT_ANALYSIS_INSTRUCTIONS, /Non scrivere nulla prima o dopo questa riga/);
});

test('穷举所有无配对取法，22颗是按形状选择时的最少保证数量', () => {
  const failures = new Set();
  for (let sr = 0; sr <= 8; sr++) for (let sb = 0; sb <= 6; sb++) for (let sg = 0; sg <= 5; sg++)
    for (let dr = 0; dr <= 10; dr++) for (let db = 0; db <= 9; db++) for (let dg = 0; dg <= 7; dg++) {
      if (!(sr && db) && !(sb && dr)) failures.add((sr + sb + sg) + ',' + (dr + db + dg));
    }
  const safe = [];
  for (let square = 0; square <= 19; square++) for (let drop = 0; drop <= 26; drop++) {
    if (!failures.has(square + ',' + drop)) safe.push({ total: square + drop, square, drop });
  }
  const minimum = Math.min(...safe.map(item => item.total));
  assert.equal(minimum, GEM_IT_QUESTION.expected);
  assert.deepEqual(safe.filter(item => item.total === minimum), [{ total: 22, square: 14, drop: 8 }]);
});

const types = ['openai', 'responses', 'anthropic', 'gemini'];
function texts(type, body) {
  if (type === 'responses') return [body.instructions, ...body.input.map(item => item.content)];
  if (type === 'anthropic') return [body.system, ...body.messages.flatMap(item => item.content.map(block => block.text))];
  if (type === 'gemini') return [...body.systemInstruction.parts.map(part => part.text), ...body.contents.flatMap(item => item.parts.map(part => part.text))];
  return body.messages.map(item => item.content);
}
function reply(type, answer, truncated) {
  if (type === 'responses') return { status: truncated ? 'incomplete' : 'completed', ...(truncated ? { incomplete_details: { reason: 'max_output_tokens' } } : {}), output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] }] };
  if (type === 'anthropic') return { content: [{ type: 'text', text: answer }], stop_reason: truncated ? 'max_tokens' : 'end_turn' };
  if (type === 'gemini') return { candidates: [{ content: { parts: [{ text: answer }] }, finishReason: truncated ? 'MAX_TOKENS' : 'STOP' }] };
  return { choices: [{ message: { role: 'assistant', content: answer }, finish_reason: truncated ? 'length' : 'stop' }] };
}

test('四种接口发送全意大利语宝石题及约束，两种模式按22判分并复核截断', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'degradation-italian-'));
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
    const response = await post('/api/provider', { name: type, type, baseUrl: 'http://127.0.0.1:' + mock.address().port, model: 'test-model', apiKey: 'italian-test-secret' });
    assert.equal(response.status, 200); ids.push((await response.json()).provider.id);
  }
  for (current of [
    { mode: 'analysis', answer: '最终答案：22', status: 'pass' },
    { mode: 'analysis', answer: '最终答案：23', status: 'fail' },
    { mode: 'analysis', answer: '最终答案：220', status: 'fail' },
    { mode: 'analysis', answer: '最终答案：22/2', status: 'review' },
    { mode: 'analysis', answer: '最终答案：23\n最终答案：22', status: 'review' },
    { mode: 'analysis', answer: '最终答案：22', truncated: true, status: 'review' },
    { mode: 'strict', answer: '22', status: 'pass' },
    { mode: 'strict', answer: '23', status: 'fail' },
    { mode: 'strict', answer: '最终答案：22', status: 'format' },
    { mode: 'strict', answer: '22', truncated: true, status: 'review' }
  ]) {
    captures = [];
    const response = await post('/api/degradation-check', { providerIds: ids, questionId: GEM_IT_QUESTION.id, question: '不得发送的中文', expected: 999, mode: current.mode, rounds: 1, intervalMs: 1000, maxTokens: 256 });
    assert.equal(response.status, 200);
    const raw = await response.text();
    assert.ok(!raw.includes('italian-test-secret'));
    const events = raw.trim().split('\n').map(JSON.parse);
    assert.equal(events.find(event => event.type === 'start').question, GEM_IT_QUESTION.name);
    const samples = events.filter(event => event.type === 'result').map(event => event.sample);
    assert.equal(samples.length, types.length);
    for (const sample of samples) {
      assert.equal(sample.answer, current.answer);
      assert.equal(sample.grade.status, current.status, sample.providerName + ': ' + current.answer);
    }
    assert.deepEqual(captures.map(item => item.type).sort(), [...types].sort());
    for (const { type, payload } of captures) {
      const content = texts(type, payload);
      assert.equal(content[0], current.mode === 'strict' ? IT_STRICT_INSTRUCTIONS : IT_ANALYSIS_INSTRUCTIONS);
      assert.ok(content.at(-1).includes(GEM_IT_PROMPT));
      assert.ok(content.at(-1).includes('Problema:'));
      assert.ok(content.at(-1).endsWith('Fornisci la risposta.'));
      for (const text of content) {
        assert.doesNotMatch(text, /[\p{Script=Han}\p{Script=Cyrillic}]/u);
        assert.doesNotMatch(text, /22|23|999/);
      }
    }
  }
});
