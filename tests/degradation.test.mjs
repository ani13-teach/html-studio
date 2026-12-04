import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createApp } from '../server.mjs';
import { COIN_PROMPT, COIN_QUESTION, COIN_JA_PROMPT, COIN_JA_QUESTION, JA_STRICT_INSTRUCTIONS, JA_ANALYSIS_INSTRUCTIONS, COIN_RU_PROMPT, COIN_RU_QUESTION, RU_STRICT_INSTRUCTIONS, RU_ANALYSIS_INSTRUCTIONS, gradeAnswer, validateCheck } from '../lib/degradation.mjs';

test('解析模式只核对完整、明确且唯一的最终答案', () => {
  for (const answer of [
    '最终答案：23',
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
    ['最终答案：-23', -23]
  ]) {
    const grade = gradeAnswer(answer, 23, 'analysis');
    assert.equal(grade.status, 'fail', answer);
    assert.equal(grade.extracted, extracted, answer);
  }
  assert.equal(gradeAnswer('最终答案：25', 25, 'analysis').status, 'pass');
  assert.equal(gradeAnswer('最终答案：32。最终答案：23', 23, 'analysis').status, 'review');
  const negatedMarker = '取7枚铜币和16枚铁币即可保证成功：16枚铁币中必同时有唐币和宋币，7枚铜币中必有唐币或宋币，因此必能配对；7和16是分材质的取币数量，并非最终答案。22枚及更少不能保证。最终答案：23';
  assert.deepEqual(gradeAnswer(negatedMarker, 23, 'analysis'), { status: 'pass', reason: '最终答案与参考答案一致。', extracted: 23 });
  for (const answer of [
    '固定取铜币7枚、铁币16枚。申报22枚及以下均不能保证。最终答案：23',
    '取铁币16枚、铜币7枚，共23枚。22枚不能保证。最终答案：23',
    '取铜币7枚、铁币16枚即可保证成功。最终答案：23'
  ]) assert.equal(gradeAnswer(answer, 23, 'analysis').status, 'pass', answer);
  assert.equal(gradeAnswer('最终答案：22。复核后，最终答案：23', 23, 'analysis').status, 'review');
  for (const answer of ['答案可能是23或者32。', '答案：23', '结论：23', '23', '最终答案：无']) {
    assert.equal(gradeAnswer(answer, 23, 'analysis').status, 'review', answer);
  }
  assert.equal(gradeAnswer('23', 23, 'strict').status, 'pass');
  assert.equal(gradeAnswer('答案是23', 23, 'strict').status, 'format');
  assert.equal(gradeAnswer('23，也可能是32', 23, 'strict').status, 'format');
  assert.equal(gradeAnswer('', 23, 'analysis').status, 'review');
});

test('日语最终答案按完整数字判分，冲突标记需复核', () => {
  for (const answer of ['最終回答：23', '**最終回答：**\n23 枚', '最終答案: 23', '最終解答は23枚']) {
    assert.equal(gradeAnswer(answer).status, 'pass', answer);
  }
  for (const answer of ['最終回答：32', '最終回答：230', '最終回答：23.5', '最終回答：-23']) {
    assert.equal(gradeAnswer(answer).status, 'fail', answer);
  }
  assert.equal(gradeAnswer('最終回答：32。最终答案：23').status, 'review');
  assert.equal(gradeAnswer('最终答案：23。最終回答：32').status, 'review');
  assert.equal(gradeAnswer('最終回答：不明').status, 'review');
  assert.equal(gradeAnswer('答えは23枚です').status, 'review');
  assert.equal(gradeAnswer('23', 23, 'strict').status, 'pass');
  assert.equal(gradeAnswer('23枚', 23, 'strict').status, 'format');
});

test('内置题目参考答案固定，检测输入范围受限', () => {
  assert.equal(COIN_QUESTION.expected, 23);
  assert.match(COIN_PROMPT, /铜质.*9.*11.*6/s);
  assert.equal(validateCheck({ providerIds: ['p'], mode: 'analysis', intervalMs: 1000, rounds: 1, maxTokens: 16, questionId: COIN_QUESTION.id }).expected, 23);
  assert.match(COIN_JA_PROMPT, /銅製 \| 9 \| 11 \| 6\n鉄製 \| 8 \| 5 \| 7/);
  const japanese = validateCheck({ providerIds: ['p'], mode: 'analysis', intervalMs: 1000, rounds: 1, maxTokens: 16, questionId: COIN_JA_QUESTION.id, question: '替换题目', expected: 999 });
  assert.equal(japanese.question, COIN_JA_PROMPT);
  assert.equal(japanese.expected, 23);
  assert.equal(japanese.questionName, COIN_JA_QUESTION.name);
  const russian = validateCheck({ providerIds: ['p'], mode: 'analysis', intervalMs: 1000, rounds: 1, maxTokens: 16, questionId: COIN_RU_QUESTION.id, question: '替换题目', expected: 999 });
  assert.equal(russian.question, COIN_RU_PROMPT);
  assert.equal(russian.expected, 23);
  assert.equal(russian.questionName, COIN_RU_QUESTION.name);
  assert.match(COIN_RU_PROMPT, /Медь \| 9 \| 11 \| 6\nЖелезо \| 8 \| 5 \| 7/);
  for (const text of [COIN_RU_PROMPT, RU_STRICT_INSTRUCTIONS, RU_ANALYSIS_INSTRUCTIONS]) {
    assert.doesNotMatch(text, /\p{Script=Han}/u);
    assert.match(text, /\p{Script=Cyrillic}/u);
    assert.doesNotMatch(text, /23/);
  }
  assert.match(RU_ANALYSIS_INSTRUCTIONS, /ответ по-китайски строго в одной строке/);
  assert.match(RU_ANALYSIS_INSTRUCTIONS, /полноширинное двоеточие и одно целое число арабскими цифрами/);
  assert.match(RU_ANALYSIS_INSTRUCTIONS, /Не добавляйте.*пояснения, рассуждения/);
  assert.match(RU_ANALYSIS_INSTRUCTIONS, /До и после этой строки ничего не выводите/);
  for (const input of [
    { providerIds: [], mode: 'analysis', intervalMs: 1000, rounds: 1, maxTokens: 16 },
    { providerIds: ['p'], mode: 'invalid', intervalMs: 1000, rounds: 1, maxTokens: 16 },
    { providerIds: ['p'], mode: 'analysis', intervalMs: 999, rounds: 1, maxTokens: 16 },
    { providerIds: ['p'], mode: 'analysis', intervalMs: 1000, rounds: 1001, maxTokens: 16 }
  ]) assert.throws(() => validateCheck(input));
});

test('降智检测输出上限最大值和页面默认值均为 64000', async () => {
  const input = { providerIds: ['p'], mode: 'analysis', intervalMs: 1000, rounds: 1, questionId: COIN_QUESTION.id };
  for (const maxTokens of [16, 8192, 64000]) assert.equal(validateCheck({ ...input, maxTokens }).maxTokens, maxTokens);
  for (const maxTokens of [15, 64001, 64000.5]) assert.throws(() => validateCheck({ ...input, maxTokens }), /16–64000 Token/);
  const html = await fs.readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="degradation-tokens"[^>]*max="64000"[^>]*value="64000"/);
});

test('降智检测接口不把参考答案发给模型，逐家判分并保护密钥', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'html-degradation-'));
  let requests = [];
  const mock = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw); requests.push(body);
    const prompt = body.messages.map(m => m.content).join('\n');
    const number = body.model === 'wrong' ? '32' : '23';
    const answer = prompt.includes(JA_STRICT_INSTRUCTIONS) || prompt.includes(RU_STRICT_INSTRUCTIONS) ? number
      : prompt.includes(JA_ANALYSIS_INSTRUCTIONS) ? '最終回答：' + number
      : prompt.includes(RU_ANALYSIS_INSTRUCTIONS) ? '最终答案：' + number
      : '最终答案：' + number;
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
  const response = await post('/api/degradation-check', { providerIds: ids, mode: 'analysis', intervalMs: 1000, rounds: 1, maxTokens: 64000, questionId: COIN_QUESTION.id, expected: 999 });
  assert.equal(response.status, 200);
  const events = (await response.text()).trim().split('\n').filter(Boolean).map(JSON.parse);
  const samples = events.filter(e => e.type === 'result').map(e => e.sample);
  assert.deepEqual(samples.map(x => x.grade.status).sort(), ['fail', 'pass']);
  assert.equal(samples.find(x => x.model === 'correct').grade.extracted, 23);
  assert.ok(requests.every(x => !JSON.stringify(x).includes('999')));
  assert.ok(requests.every(x => x.max_tokens === 64000));
  assert.ok(requests.every(x => x.messages.some(m => m.content.includes(COIN_PROMPT))));
  for (const preset of [COIN_JA_QUESTION, COIN_RU_QUESTION]) for (const mode of ['analysis', 'strict']) {
    requests = [];
    const russian = preset.id === COIN_RU_QUESTION.id;
    const instructions = russian ? (mode === 'strict' ? RU_STRICT_INSTRUCTIONS : RU_ANALYSIS_INSTRUCTIONS) : (mode === 'strict' ? JA_STRICT_INSTRUCTIONS : JA_ANALYSIS_INSTRUCTIONS);
    const response = await post('/api/degradation-check', { providerIds: ids, mode, intervalMs: 1000, rounds: 1, maxTokens: 256, questionId: preset.id, question: '不得外发的中文题目', expected: 999 });
    assert.equal(response.status, 200);
    const events = (await response.text()).trim().split('\n').filter(Boolean).map(JSON.parse);
    assert.equal(events.find(e => e.type === 'start').question, preset.name);
    const samples = events.filter(e => e.type === 'result').map(e => e.sample);
    assert.deepEqual(samples.map(x => x.grade.status).sort(), ['fail', 'pass']);
    assert.equal(requests.length, ids.length);
    assert.ok(requests.every(x => x.messages.some(m => m.content.includes(preset.prompt))));
    assert.ok(requests.every(x => x.messages.some(m => m.content.includes(instructions))));
    if (russian) assert.ok(requests.every(x => x.messages.every(m => !/[A-Za-z\p{Script=Han}]/u.test(m.content))), '俄语请求的系统指令和题目必须全俄语');

    assert.ok(requests.every(x => !JSON.stringify(x).includes('999')));
    assert.ok(requests.every(x => !JSON.stringify(x).includes('23')));
  }
  assert.equal((await fetch(url + '/api/state').then(r => r.json())).degradationBusy, false);
  assert.equal((await post('/api/degradation-check', { providerIds: ['missing'], mode: 'analysis', intervalMs: 1000, rounds: 1, maxTokens: 256, questionId: COIN_QUESTION.id })).status, 400);
});
