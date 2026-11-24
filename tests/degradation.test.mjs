import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createApp } from '../server.mjs';
import { COIN_PROMPT, COIN_QUESTION, gradeAnswer, validateCheck } from '../lib/degradation.mjs';

test('解析模式比较最后一次明确标注的最终答案', () => {
  for (const answer of [
    '最终答案：23',
    '最终答案：23。32 不成立，因为会漏掉宋代铁币。',
    '最终答案：23，也可能是32。',

    '**最终答案：**\n\n23 枚',
    '最终答案为 23 枚'
  ]) {
    const grade = gradeAnswer(answer, 23, 'analysis');
    assert.equal(grade.status, 'pass', answer);
    assert.equal(grade.extracted, 23, answer);
  }
  for (const [answer, extracted] of [
    ['最终答案：25', 25],
    ['最终答案：230', 230],
    ['最终答案：23.5', 23.5],
    ['最终答案：-23', -23],
    ['推导中出现32和99。最终答案：23。最终答案：32', 32]
  ]) {
    const grade = gradeAnswer(answer, 23, 'analysis');
    assert.equal(grade.status, 'fail', answer);
    assert.equal(grade.extracted, extracted, answer);
  }
  assert.equal(gradeAnswer('最终答案：25', 25, 'analysis').status, 'pass');
  assert.deepEqual(gradeAnswer('最终答案：32。最终答案：23', 23, 'analysis'), { status: 'pass', reason: '最终答案与参考答案一致。', extracted: 23 });
  const negatedMarker = '取7枚铜币和16枚铁币即可保证成功：16枚铁币中必同时有唐币和宋币，7枚铜币中必有唐币或宋币，因此必能配对；7和16是分材质的取币数量，并非最终答案。22枚及更少不能保证。最终答案：23';
  assert.deepEqual(gradeAnswer(negatedMarker, 23, 'analysis'), { status: 'pass', reason: '最终答案与参考答案一致。', extracted: 23 });
  for (const answer of [
    '固定取铜币7枚、铁币16枚。申报22枚及以下均不能保证。最终答案：23',
    '取铁币16枚、铜币7枚，共23枚。22枚不能保证。最终答案：23',
    '取铜币7枚、铁币16枚即可保证成功。最终答案：23'
  ]) assert.equal(gradeAnswer(answer, 23, 'analysis').status, 'pass', answer);
  assert.equal(gradeAnswer('最终答案：22。复核后，最终答案：23', 23, 'analysis').status, 'pass');
  for (const answer of ['答案可能是23或者32。', '答案：23', '结论：23', '23', '最终答案：无']) {
    assert.equal(gradeAnswer(answer, 23, 'analysis').status, 'review', answer);
  }
  assert.equal(gradeAnswer('23', 23, 'strict').status, 'pass');
  assert.equal(gradeAnswer('答案是23', 23, 'strict').status, 'format');
  assert.equal(gradeAnswer('23，也可能是32', 23, 'strict').status, 'format');
  assert.equal(gradeAnswer('', 23, 'analysis').status, 'review');
});

test('内置题目参考答案固定，检测输入范围受限', () => {
  assert.equal(COIN_QUESTION.expected, 23);
  assert.match(COIN_PROMPT, /铜质.*9.*11.*6/s);
  assert.equal(validateCheck({ providerIds: ['p'], mode: 'analysis', intervalMs: 1000, rounds: 1, maxTokens: 16, questionId: COIN_QUESTION.id }).expected, 23);
  for (const input of [
    { providerIds: [], mode: 'analysis', intervalMs: 1000, rounds: 1, maxTokens: 16 },
    { providerIds: ['p'], mode: 'invalid', intervalMs: 1000, rounds: 1, maxTokens: 16 },
    { providerIds: ['p'], mode: 'analysis', intervalMs: 999, rounds: 1, maxTokens: 16 },
    { providerIds: ['p'], mode: 'analysis', intervalMs: 1000, rounds: 1001, maxTokens: 16 }
  ]) assert.throws(() => validateCheck(input));
});

test('降智检测接口不把参考答案发给模型，逐家判分并保护密钥', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'html-degradation-'));
  let requests = [];
  const mock = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw); requests.push(body);
    const answer = body.model === 'wrong' ? '最终答案：32' : '最终答案：23，也可能是32';
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: answer }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 12 } }));
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const app = await createApp({ dataDir: path.join(temp, 'data') });
  const url = await app.listen();
  t.after(async () => { app.server.closeAllConnections(); mock.closeAllConnections(); await Promise.all([new Promise(r => app.server.close(r)), new Promise(r => mock.close(r))]); await fs.rm(temp, { recursive: true, force: true }); });
  const post = (route, value) => fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': app.token }, body: JSON.stringify(value) });
  const ids = [];
  for (const model of ['correct', 'wrong']) {
    const saved = await post('/api/provider', { name: model, type: 'openai', baseUrl: 'http://127.0.0.1:' + mock.address().port, model, apiKey: 'secret-test-key' }).then(r => r.json());
    ids.push(saved.provider.id);
  }
  const response = await post('/api/degradation-check', { providerIds: ids, mode: 'analysis', intervalMs: 1000, rounds: 1, maxTokens: 256, questionId: COIN_QUESTION.id, expected: 999 });
  assert.equal(response.status, 200);
  const events = (await response.text()).trim().split('\n').filter(Boolean).map(JSON.parse);
  const samples = events.filter(e => e.type === 'result').map(e => e.sample);
  assert.deepEqual(samples.map(x => x.grade.status).sort(), ['fail', 'pass']);
  assert.equal(samples.find(x => x.model === 'correct').grade.extracted, 23);
  assert.ok(requests.every(x => !JSON.stringify(x).includes('999')));
  assert.ok(requests.every(x => x.messages.some(m => m.content.includes(COIN_PROMPT))));
  assert.equal((await fetch(url + '/api/state').then(r => r.json())).degradationBusy, false);
  assert.equal((await post('/api/degradation-check', { providerIds: ['missing'], mode: 'analysis', intervalMs: 1000, rounds: 1, maxTokens: 256, questionId: COIN_QUESTION.id })).status, 400);
});
