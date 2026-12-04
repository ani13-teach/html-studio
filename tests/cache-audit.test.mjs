import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';
import { normalizeUsage, summarizeSamples, validateAudit, auditPrefix, auditFollowup, auditPayload, auditRequest } from '../lib/cache-audit.mjs';

const parameters = { rounds: 3, intervalMs: 0, maxTokens: 64, contentLength: 1000, appendLength: 512, content: '' };
const fixtures = {
  openai: { prompt_tokens: 10000, prompt_tokens_details: { cached_tokens: 8000 }, completion_tokens: 2 },
  responses: { input_tokens: 10000, input_tokens_details: { cached_tokens: 8000 }, output_tokens: 2 },
  anthropic: { input_tokens: 1000, cache_read_input_tokens: 8000, cache_creation_input_tokens: 1000, output_tokens: 2 },
  gemini: { promptTokenCount: 10000, cachedContentTokenCount: 8000, candidatesTokenCount: 2 }
};
test('四种接口的用量口径一致，缓存写入不当作读取', () => {
  for (const [type, fixture] of Object.entries(fixtures)) {
    const usage = normalizeUsage(type, fixture);
    assert.equal(usage.inputTokens, 10000); assert.equal(usage.cachedTokens, 8000); assert.equal(usage.hitRate, 8000 / 10000);
    assert.equal(usage.status, 'reported'); assert.deepEqual(usage.raw, fixture);
  }
  const cold = normalizeUsage('anthropic', { input_tokens: 100, cache_creation_input_tokens: 900, cache_read_input_tokens: 0 });
  assert.equal(cold.inputTokens, 1000); assert.equal(cold.hitRate, 0);
  assert.equal(normalizeUsage('openai', { prompt_tokens: 1000, prompt_cache_hit_tokens: 500 }).cachedTokens, 500);
});
test('缺失、零值和异常数据分别处理', () => {
  for (const type of Object.keys(fixtures)) {
    assert.equal(normalizeUsage(type, null).status, 'missing');
    assert.equal(normalizeUsage(type, {}).hitRate, null);
  }
  const absent = normalizeUsage('openai', { prompt_tokens: 1000 });
  assert.equal(absent.cachedTokens, null); assert.equal(absent.status, 'missing');
  assert.equal(normalizeUsage('anthropic', { input_tokens: 10, cache_read_input_tokens: 900 }).inputTokens, null);
  for (const cached of [-1, 1.1, '200', null, true, 1001, Number.MAX_SAFE_INTEGER + 1]) {
    const u = normalizeUsage('openai', { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: cached } });
    assert.equal(u.status, 'invalid'); assert.equal(u.hitRate, null);
  }
  assert.equal(normalizeUsage('responses', { input_tokens: 1000, input_tokens_details: { cached_tokens: 800, cache_write_tokens: 400 } }).status, 'invalid');
  assert.equal(normalizeUsage('gemini', { promptTokenCount: 0, cachedContentTokenCount: 0 }).hitRate, null);
  assert.equal(normalizeUsage('openai', { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 0 } }).hitRate, 0);
});
test('汇总使用成对有效数据加权，后续轮次排除首轮', () => {
  const sample = (round, input, cached) => ({ round, usage: normalizeUsage('openai', { prompt_tokens: input, prompt_tokens_details: { cached_tokens: cached } }) });
  const s = summarizeSamples([sample(1, 1000, 0), sample(2, 2000, 1000), { round: 3, usage: normalizeUsage('openai', { prompt_tokens: 999999 }) }, { round: 4, error: 'error' }]);
  assert.equal(s.hitRate, 1000 / 3000); assert.equal(s.followupHitRate, 1000 / 2000); assert.equal(s.measured, 2); assert.equal(s.failed, 1);
  assert.equal(summarizeSamples([]).hitRate, null);
});
test('首轮内容和追加内容可复现，参数有开销上限', () => {
  const input = { ...parameters, providerIds: ['x', 'x'] };
  assert.deepEqual(validateAudit(input).providerIds, ['x']);
  for (const changes of [{ rounds: 1 }, { rounds: 21 }, { intervalMs: -1 }, { maxTokens: 4097 }, { contentLength: 999 }, { appendLength: 127 }, { appendLength: 12001 }, { providerIds: [] }, { providerIds: Array(21).fill('x') }, { content: 'x'.repeat(120001) }]) assert.throws(() => validateAudit({ ...input, ...changes }));
  const prefix = auditPrefix('run-a', input);
  assert.equal(prefix, auditPrefix('run-a', input)); assert.notEqual(prefix, auditPrefix('run-b', input));
  assert.ok(prefix.endsWith(auditPrefix('run-b', input).split('\n').slice(1).join('\n')));
  assert.notEqual(auditFollowup(2, 512), auditFollowup(3, 512));
  for (const type of Object.keys(fixtures)) {
    const p = auditPayload({ type, model: 'm', tokenParameter: 'max_completion_tokens' }, [{ role: 'user', content: prefix }], 64);
    assert.equal(p.max_tokens ?? p.max_output_tokens ?? p.max_completion_tokens ?? p.generationConfig.maxOutputTokens, 64);
    assert.equal(JSON.stringify(p).includes('HTML 创作工具'), false);
    if (type === 'anthropic') assert.deepEqual(p.messages[0].content[0].cache_control, { type: 'ephemeral' });
  }
});
test('兼容流式用量，拒绝中断、错误与非 JSON 响应', async () => {
  const run = (type, raw, stream = true) => auditRequest({ type, model: 'm', baseUrl: 'http://127.0.0.1' }, 'test-key', [{ role: 'user', content: 'prefix' }], 64, new AbortController().signal,
    async () => new Response(raw, { headers: { 'Content-Type': stream ? 'text/event-stream' : 'application/json' } }));
  const sse = items => items.map(j => 'data: ' + JSON.stringify(j) + '\r\n\r\n').join('');
  assert.equal((await run('openai', sse([{ choices: [{ delta: { content: 'answer' }, finish_reason: 'length' }], usage: fixtures.openai }]))).usage.hitRate, 8000 / 10000);
  assert.equal((await run('anthropic', sse([{ type: 'message_start', message: { usage: fixtures.anthropic } }, { type: 'message_delta', usage: { output_tokens: 3 } }, { type: 'message_stop' }]))).usage.outputTokens, 3);
  assert.equal((await run('responses', sse([{ type: 'response.in_progress', response: { status: 'in_progress' } }, { type: 'response.completed', response: { status: 'completed', usage: fixtures.responses } }]))).usage.hitRate, 8000 / 10000);
  assert.equal((await run('gemini', sse([{ candidates: [{ finishReason: 'STOP' }], usageMetadata: fixtures.gemini }]))).usage.hitRate, 8000 / 10000);
  const chat = await run('openai', sse([{ choices: [{ delta: { content: 'First ', reasoning_content: 'reason' } }] }, { choices: [{ delta: { content: 'answer' }, finish_reason: 'stop' }], usage: fixtures.openai }]));
  assert.deepEqual(chat.reply, [{ role: 'assistant', content: 'First answer', reasoning_content: 'reason' }]);
  const claude = await run('anthropic', sse([{ type: 'message_start', message: { usage: fixtures.anthropic } }, { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'thought' } }, { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } }, { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'answer' } }, { type: 'message_stop' }]));
  assert.deepEqual(claude.reply[0].content, [{ type: 'thinking', thinking: 'thought', signature: 'sig' }, { type: 'text', text: 'answer' }]);
  const responseItem = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'answer' }] };
  const responses = await run('responses', sse([{ type: 'response.created', response: { output: [] } }, { type: 'response.output_item.done', output_index: 0, item: responseItem }, { type: 'response.completed', response: { status: 'completed', usage: fixtures.responses } }]));
  assert.deepEqual(responses.reply, [responseItem]);
  const gemini = await run('gemini', sse([{ candidates: [{ content: { parts: [{ text: 'First' }] } }] }, { candidates: [{ content: { parts: [{ text: ' answer', thoughtSignature: 'sig' }] }, finishReason: 'STOP' }], usageMetadata: fixtures.gemini }]));
  assert.deepEqual(gemini.reply[0], { role: 'model', parts: [{ text: 'First' }, { text: ' answer', thoughtSignature: 'sig' }] });
  await assert.rejects(run('openai', sse([{ usage: fixtures.openai }])), /中断/);
  await assert.rejects(run('openai', 'data: bad\n\n'), /解析/);
  await assert.rejects(run('openai', '<html>error</html>', false), /解析/);
  await assert.rejects(run('responses', JSON.stringify({ status: 'failed', usage: fixtures.responses }), false), /未完成/);
  await assert.rejects(run('responses', JSON.stringify({ status: 'incomplete', incomplete_details: { reason: 'content_filter' }, usage: fixtures.responses }), false), /未完成/);
  assert.equal((await run('responses', JSON.stringify({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage: fixtures.responses }), false)).usage.hitRate, 8000 / 10000);
  await assert.rejects(run('openai', JSON.stringify({ error: { message: 'vendor error' } }), false), /vendor error/);
  await assert.rejects(run('gemini', JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }), false), /未接受/);
  await assert.rejects(run('openai', 'x'.repeat(2 * 1024 * 1024 + 1), false), /2 MB/);
});

test('独立审计 API：四协议、隔离、失败、取消与配置保留', { timeout: 120000 }, async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'html-studio-audit-'));
  let mode = 'normal', captured = [], closed = false, slowCount = 0, closedCount = 0, peakActive = 0, perProviderPeak = 0, barrierTimeout = false, slowStarted = null;
  const active = new Map(), waiting = [];
  const mock = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const payload = JSON.parse(raw); captured.push({ url: req.url, payload, headers: req.headers, type: payload.model || 'gemini' });
    const type = payload.model || 'gemini';
    active.set(type, (active.get(type) || 0) + 1);
    perProviderPeak = Math.max(perProviderPeak, active.get(type));
    peakActive = Math.max(peakActive, [...active.values()].reduce((sum, n) => sum + n, 0));
    res.once('close', () => active.set(type, active.get(type) - 1));
    if (mode === 'parallel') await new Promise(resolve => {
      const timer = setTimeout(() => { barrierTimeout = true; resolve(); }, 10000);
      waiting.push(() => { clearTimeout(timer); resolve(); });
      if (waiting.length === 4) waiting.splice(0).forEach(release => release());
    });
    if (mode === 'error' || (mode === 'partial' && payload.model === 'responses')) { res.writeHead(401); return res.end(JSON.stringify({ error: { message: 'bad audit-secret-key' } })); }
    if (mode === 'slow') {
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.write('{');
      res.on('close', () => { closed = true; closedCount++; });
      slowCount++; if (slowCount === Object.keys(fixtures).length) slowStarted?.(); return;
    }
    const history = payload.messages || payload.input || payload.contents;
    const round = history.filter(item => item.role === 'user').length;
    const inputTokens = 10000 + (round - 1) * 1000, cached = round === 1 ? 0 : inputTokens - 2000;
    let usage = structuredClone(fixtures[type]);
    if (type === 'anthropic') { usage.input_tokens = 1000; usage.cache_read_input_tokens = cached; usage.cache_creation_input_tokens = inputTokens - cached - 1000; }
    else if (type === 'gemini') { usage.promptTokenCount = inputTokens; usage.cachedContentTokenCount = cached; }
    else if (type === 'responses') { usage.input_tokens = inputTokens; usage.input_tokens_details.cached_tokens = cached; }
    else { usage.prompt_tokens = inputTokens; usage.prompt_tokens_details.cached_tokens = cached; }
    if (mode === 'missing') usage = type === 'gemini' ? { promptTokenCount: 10000 } : { prompt_tokens: 10000 };
    if (mode === 'echo') usage.echo = { 'audit-secret-key': 'audit-secret-key' };
    res.setHeader('Content-Type', 'application/json');
    const answer = 'reply-' + type + '-' + round;
    const result = type === 'gemini' ? { usageMetadata: usage, candidates: [{ content: { role: 'model', parts: [{ text: answer, thoughtSignature: 'gemini-signature-' + round }] }, finishReason: 'STOP' }] }
      : type === 'anthropic' ? { usage, content: [{ type: 'thinking', thinking: 'reason-' + round, signature: 'claude-signature-' + round }, { type: 'text', text: answer }], stop_reason: 'end_turn' }
      : type === 'responses' ? { usage, status: 'completed', output: [{ type: 'reasoning', id: 'rs-' + round, encrypted_content: 'encrypted-' + round, summary: [] }, { type: 'message', id: 'msg-' + round, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: answer, annotations: [] }] }] }
      : { usage, choices: [{ message: { role: 'assistant', content: answer, reasoning_content: 'reason-' + round }, finish_reason: 'stop' }] };
    if (mode === 'no-reply') { delete result.choices; delete result.output; delete result.content; delete result.candidates; }
    res.end(JSON.stringify(result));
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  const app = await createApp({ dataDir: path.join(temp, 'data'), outputDir: path.join(temp, 'results') });
  const url = await app.listen();
  t.after(async () => { app.server.closeAllConnections(); mock.closeAllConnections(); await Promise.all([new Promise(r => app.server.close(r)), new Promise(r => mock.close(r))]); await fs.rm(temp, { recursive: true, force: true }); });
  const post = (route, data, extra = {}) => fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': app.token }, body: JSON.stringify(data), ...extra });
  const getState = () => fetch(url + '/api/state').then(r => r.json());
  const tag = await post('/api/tag', { name: '审计分组' }).then(r => r.json());
  const ids = [];
  for (const type of Object.keys(fixtures)) {
    const saved = await post('/api/provider', { name: type, type, model: type, baseUrl: 'http://127.0.0.1:' + mock.address().port, apiKey: 'audit-secret-key', tagIds: [tag.tag.id] }).then(r => r.json());
    ids.push(saved.provider.id);
  }
  const configBefore = await fs.readFile(path.join(temp, 'data', 'config.json'), 'utf8');
  const events = text => text.trim().split('\n').filter(Boolean).map(s => JSON.parse(s));
  const input = { ...parameters, providerIds: ids };
  await t.test('无凭证或非法参数不会发起供应商请求', async () => {
    assert.equal((await post('/api/cache-audit', input, { headers: {} })).status, 403);
    for (const changes of [{ rounds: 100 }, { providerIds: ['missing'] }, { intervalMs: -1 }]) assert.equal((await post('/api/cache-audit', { ...input, ...changes })).status, 400);
    assert.equal(captured.length, 0);
  });
  await t.test('供应商间并行，每家逐轮串行叠加并保留真实回复，不修改配置', async () => {
    mode = 'parallel';
    const response = await post('/api/cache-audit', input); assert.equal(response.status, 200);
    const result = events(await response.text());
    assert.equal(result[0].type, 'start'); assert.equal(result.at(-1).type, 'done');
    assert.equal(result.filter(e => e.type === 'sample').length, ids.length * input.rounds);
    for (const id of ids) {
      const samples = result.filter(e => e.type === 'sample' && e.providerId === id);
      assert.equal(samples[0].sample.usage.hitRate, 0); assert.equal(samples[1].sample.usage.hitRate, 9000 / 11000);
      assert.deepEqual(samples.map(s => s.sample.messageCount), [1, 3, 5]);
      assert.ok(samples[1].sample.requestBytes > samples[0].sample.requestBytes);
      assert.ok(samples[2].sample.requestBytes > samples[1].sample.requestBytes);
      const summary = result.find(e => e.type === 'provider_done' && e.providerId === id).summary;
      assert.equal(summary.hitRate, 19000 / 33000); assert.equal(summary.followupHitRate, 19000 / 23000);
    }
    assert.equal(barrierTimeout, false, '不同供应商应同时推进每一轮');
    assert.equal(peakActive, ids.length); assert.equal(perProviderPeak, 1);
    for (const type of Object.keys(fixtures)) {
      const requests = captured.filter(r => r.type === type).map(r => r.payload);
      const history = payload => type === 'gemini' ? payload.contents : type === 'responses' ? payload.input : payload.messages.slice(type === 'openai' ? 1 : 0);
      const text = payload => JSON.stringify(history(payload));
      for (let i = 1; i < requests.length; i++) {
        const previous = structuredClone(history(requests[i - 1])), next = structuredClone(history(requests[i]));
        if (type === 'anthropic') {
          for (const message of [...previous, ...next]) for (const block of message.content) delete block.cache_control;
          assert.deepEqual(requests[i].messages.at(-1).content.at(-1).cache_control, { type: 'ephemeral' });
        }
        assert.deepEqual(next.slice(0, previous.length), previous);
        assert.ok(text(requests[i]).includes('reply-' + type + '-' + i));
        for (const other of Object.keys(fixtures).filter(other => other !== type)) assert.equal(text(requests[i]).includes('reply-' + other), false);
      }
      if (type === 'responses') assert.ok(text(requests[2]).includes('encrypted-1'));
      if (type === 'anthropic') assert.ok(text(requests[2]).includes('claude-signature-1'));
      if (type === 'gemini') assert.ok(text(requests[2]).includes('gemini-signature-1'));
      if (type === 'openai') assert.ok(text(requests[2]).includes('reason-1'));
    }
    mode = 'normal';
    assert.ok(captured.some(r => r.url.includes(':generateContent') && !r.url.includes('alt=sse')));
    assert.equal(captured.find(r => r.url.endsWith('/messages')).headers['x-api-key'], 'audit-secret-key');
    assert.equal((await getState()).history.length, 0);
    assert.equal(await fs.readFile(path.join(temp, 'data', 'config.json'), 'utf8'), configBefore);
    await assert.rejects(fs.access(path.join(temp, 'results')));
    assert.equal((await getState()).auditBusy, false);
    const firstPrefix = captured.find(r => r.payload.model === 'openai').payload.messages[1].content;
    captured = []; await post('/api/cache-audit', { ...input, providerIds: [ids[0]] }).then(r => r.text());
    assert.notEqual(captured[0].payload.messages[1].content, firstPrefix);
  });
  await t.test('连续五轮完整叠加九条消息', async () => {
    const result = events(await post('/api/cache-audit', { ...input, providerIds: [ids[0]], rounds: 5 }).then(r => r.text()));
    assert.deepEqual(result.filter(e => e.type === 'sample').map(e => e.sample.messageCount), [1, 3, 5, 7, 9]);
  });
  await t.test('供应商部分失败仍继续其他家，错误隐藏密钥', async () => {
    mode = 'partial'; const raw = await post('/api/cache-audit', { ...input, providerIds: [ids[1], ids[0]] }).then(r => r.text());
    assert.equal(raw.includes('audit-secret-key'), false);
    const result = events(raw); assert.ok(result.some(e => e.sample?.error)); assert.ok(result.some(e => e.providerId === ids[0] && e.sample?.usage)); assert.equal(result.at(-1).type, 'done');
    mode = 'echo'; const echo = await post('/api/cache-audit', { ...input, providerIds: [ids[0]] }).then(r => r.text());
    assert.equal(echo.includes('audit-secret-key'), false); assert.ok(echo.includes('[密钥]'));
  });
  await t.test('未返回字段不会被计成零命中', async () => {
    mode = 'missing'; const result = events(await post('/api/cache-audit', { ...input, providerIds: [ids[0]] }).then(r => r.text()));
    const sample = result.find(e => e.type === 'sample').sample;
    assert.equal(sample.usage.cachedTokens, null); assert.equal(sample.usage.hitRate, null);
    assert.equal(result.find(e => e.type === 'provider_done').summary.measured, 0);
  });
  await t.test('缺少真实回复时保留本轮用量并停止该供应商，不伪造对话', async () => {
    mode = 'no-reply';
    const result = events(await post('/api/cache-audit', { ...input, providerIds: [ids[0]] }).then(r => r.text()));
    const samples = result.filter(e => e.type === 'sample');
    assert.equal(samples.length, 1); assert.match(samples[0].sample.continuationError, /可续接/);
    assert.equal(samples[0].sample.usage.hitRate, 0);
  });
  await t.test('运行互斥，断开请求会取消上游并释放任务', async () => {
    mode = 'slow'; closed = false; slowCount = 0; closedCount = 0;
    const started = new Promise(resolve => slowStarted = resolve);
    const controller = new AbortController();
    const response = await post('/api/cache-audit', input, { signal: controller.signal });
    assert.equal(response.status, 200); await response.body.getReader().read();
    assert.equal((await getState()).auditBusy, true);
    const duplicate = await createApp({ dataDir: path.join(temp, 'data') });
    await assert.rejects(duplicate.listen(Number(new URL(url).port)), { code: 'EADDRINUSE' });
    const activeRuns = await fetch(url + '/api/cache-audit/runs').then(r => r.json());
    assert.equal(activeRuns.runs[0].status, 'running', '重复启动服务不得把运行中的审计标记为中断');
    assert.equal((await post('/api/cache-audit', input)).status, 409);
    assert.equal((await post('/api/generate', { providerId: ids[0], prompt: 'test' })).status, 409);
    assert.equal((await post('/api/settings', { network: { mode: 'direct' } })).status, 400);
    await started;
    controller.abort();
    mode = 'normal';
    for (let i = 0; i < 100 && (await getState()).auditBusy; i++) await new Promise(r => setTimeout(r, 20));
    assert.equal((await getState()).auditBusy, false);
    for (let i = 0; i < 100 && closedCount < ids.length; i++) await new Promise(r => setTimeout(r, 20));
    assert.equal(closed, true);
    assert.equal(closedCount, ids.length);
    mode = 'normal'; const retry = await post('/api/cache-audit', { ...input, providerIds: [ids[0]] }); assert.equal(retry.status, 200); await retry.text();
  });
  await t.test('等待间隔中也可以停止', async () => {
    const controller = new AbortController();
    const response = await post('/api/cache-audit', { ...input, providerIds: [ids[0]], intervalMs: 60000 }, { signal: controller.signal });
    const reader = response.body.getReader(); let text = '';
    while (!text.includes('"type":"sample"')) {
      const chunk = await reader.read(); assert.equal(chunk.done, false, '应先收到本轮数据');
      text += new TextDecoder().decode(chunk.value);
    }
    controller.abort();
    for (let i = 0; i < 100 && (await getState()).auditBusy; i++) await new Promise(r => setTimeout(r, 20));
    assert.equal((await getState()).auditBusy, false);
  });
  await t.test('历史批次可读取和导出，保留失败、停止、缺失字段并隐藏密钥', async () => {
    const list = await fetch(url + '/api/cache-audit/runs').then(r => r.json());
    assert.ok(list.runs.length >= 8);
    assert.ok(list.runs.some(run => run.status === 'stopped'));
    assert.ok(list.runs.some(run => run.status === 'partial'));
    assert.ok(list.runs.some(run => run.status === 'done'));
    for (const summary of list.runs) {
      const result = await fetch(url + '/api/cache-audit/runs?id=' + summary.id).then(r => r.json());
      assert.equal(result.run.id, summary.id);
      assert.equal(result.run.tasks.reduce((count, task) => count + task.samples.length, 0), summary.sampleCount);
      assert.equal(JSON.stringify(result).includes('audit-secret-key'), false);
      assert.equal(result.run.parameters.content, undefined);
      const json = await fetch(url + '/api/cache-audit/runs?id=' + summary.id + '&format=json');
      assert.match(json.headers.get('content-disposition'), /attachment/);
      assert.deepEqual(await json.json(), result.run);
      const csv = await fetch(url + '/api/cache-audit/runs?id=' + summary.id + '&format=csv');
      assert.match(csv.headers.get('content-type'), /text\/csv/);
      const bytes = Buffer.from(await csv.arrayBuffer());
      assert.deepEqual([...bytes.subarray(0, 3)], [239, 187, 191]);
      assert.ok(bytes.toString('utf8').includes('原始用量'));
      assert.equal(bytes.toString('utf8').includes('audit-secret-key'), false);
      const disk = await fs.readFile(path.join(temp, 'data', 'cache-audits', summary.id + '.json'), 'utf8');
      assert.equal(disk.includes('audit-secret-key'), false);
    }
    assert.equal((await fetch(url + '/api/cache-audit/runs?id=..%2Fconfig')).status, 400);
    assert.equal((await fetch(url + '/api/cache-audit/runs?id=' + list.runs[0].id + '&format=xlsx')).status, 400);
    assert.equal((await fetch(url + '/api/cache-audit/runs', { headers: { Origin: 'https://outside.example' } })).status, 403);
    const restarted = await createApp({ dataDir: path.join(temp, 'data') });
    const restartURL = await restarted.listen();
    try { assert.deepEqual(await fetch(restartURL + '/api/cache-audit/runs').then(r => r.json()), list); }
    finally { await restarted.shutdown(); }
  });
  await t.test('退出服务等待审计结束状态落盘，不丢已保存日志', async () => {
    const service = await createApp({ dataDir: path.join(temp, 'data') });
    const serviceURL = await service.listen();
    try {
      mode = 'slow';
      const response = await fetch(serviceURL + '/api/cache-audit', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': service.token }, body: JSON.stringify({ ...input, providerIds: [ids[0]] }) });
      const reader = response.body.getReader();
      const first = await reader.read(), raw = new TextDecoder().decode(first.value);
      const start = events(raw).find(event => event.type === 'start'); assert.ok(start?.runId);
      await service.shutdown();
      const saved = JSON.parse(await fs.readFile(path.join(temp, 'data', 'cache-audits', start.runId + '.json'), 'utf8'));
      assert.equal(saved.status, 'stopped'); assert.equal(saved.events.at(-1).type, 'stopped');
      await reader.cancel().catch(() => {});
    } finally { mode = 'normal'; await service.shutdown(); }
  });
});
