import assert from 'node:assert/strict';
import { test } from 'node:test';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../server.mjs';
import {
  normalizeModelId, modelCandidates, probeBaseUrl, probeTarget, resolveModelMatch,
  validateProbeRequest, summarizeFingerprint, summarizeIdentity, summarizeDowngrade, overallVerdict,
  buildFingerprintArgs, buildDowngradeArgs
} from '../lib/probe.mjs';

test('模型 ID 清洗与候选生成', () => {
  assert.equal(normalizeModelId('  [特价纯血] Gemini-4_Hydrogen '), 'gemini-4-hydrogen');
  assert.equal(normalizeModelId('models/GPT-6.2-SOL'), 'gpt-6.2-sol');
  assert.equal(normalizeModelId('【渠道】gpt-6.2-sol'), 'gpt-6.2-sol');
  assert.deepEqual(modelCandidates('[特价纯血]gpt-6.2-sol-2026-05-01'), ['gpt-6.2-sol-2026-05-01', 'gpt-6.2-sol']);
  assert.deepEqual(modelCandidates('gemini-4-hydrogen'), ['gemini-4-hydrogen']);
  assert.deepEqual(modelCandidates('deepseek-v4.1-flash-1214'), ['deepseek-v4.1-flash-1214']);
});

test('协议与地址映射', () => {
  assert.deepEqual(probeTarget({ type: 'openai', baseUrl: 'https://relay.example' }), { protocol: 'openai', lmfpdApi: 'chatcompletion', ccfpApi: 'openai', baseUrl: 'https://relay.example/v1' });
  assert.equal(probeBaseUrl({ type: 'responses', baseUrl: 'https://api.relaycore.cn' }), 'https://api.relaycore.cn/v1');
  assert.equal(probeBaseUrl({ type: 'responses', baseUrl: 'https://api.relaycore.cn/v1/responses' }), 'https://api.relaycore.cn/v1');
  assert.equal(probeBaseUrl({ type: 'anthropic', baseUrl: 'https://api.example/v1/messages' }), 'https://api.example/v1');
  assert.equal(probeBaseUrl({ type: 'gemini', baseUrl: 'https://api.example' }), 'https://api.example');
  assert.equal(probeBaseUrl({ type: 'gemini', baseUrl: 'https://api.example/v1beta/models/gemini-x' }), 'https://api.example/v1beta');
});

test('模型匹配优先级：手动 > 身份表 > 供应商列表 > 指纹库', async () => {
  const known = { 'gpt-6.2-sol': { known: true, id: 'gpt-6.2-sol', label: 'GPT-6.2', class: { frontier: true, reasoning: true } } };
  const lookupIdentity = async id => known[id] || { known: false, id };
  const byRaw = await resolveModelMatch({ rawModel: 'gpt-6.2-sol', lookupIdentity });
  assert.equal(byRaw.matchedModel, 'gpt-6.2-sol'); assert.equal(byRaw.matchedBy, 'auto'); assert.equal(byRaw.matchedLabel, 'GPT-6.2');
  const byClean = await resolveModelMatch({ rawModel: '[特价纯血]gpt-6.2-sol', lookupIdentity });
  assert.equal(byClean.matchedModel, 'gpt-6.2-sol'); assert.equal(byClean.matchedBy, 'normalized');
  const manual = await resolveModelMatch({ rawModel: 'gpt-6.2-sol', manualModel: 'gpt-6.2-sol', lookupIdentity });
  assert.equal(manual.matchedBy, 'manual');
  const viaList = await resolveModelMatch({ rawModel: 'channel-alias-x', providerModels: [{ id: 'channel-alias-x', displayName: 'GPT-6.2 Sol' }], lookupIdentity });
  assert.equal(viaList.listedByProvider, true); assert.equal(viaList.matchedModel, 'gpt-6.2-sol'); assert.equal(viaList.matchedBy, 'provider-list');
  const viaBank = await resolveModelMatch({ rawModel: 'channel-alias-y', bankModels: [{ id: 'gemini-4-hydrogen', display_name: 'Gemini 4 Hydrogen' }], lookupIdentity });
  assert.equal(viaBank.matchedBy, 'none');
  const bankHit = await resolveModelMatch({ rawModel: 'gemini-4-hydrogen', bankModels: [{ id: 'gemini-4-hydrogen', display_name: 'Gemini 4 Hydrogen' }], lookupIdentity });
  assert.equal(bankHit.matchedBy, 'bank'); assert.equal(bankHit.matchedModel, 'gemini-4-hydrogen');
  const none = await resolveModelMatch({ rawModel: 'unknown-x', lookupIdentity });
  assert.equal(none.matchedModel, null); assert.equal(none.matchedBy, 'none');
});

test('探针请求校验与参数拼装', () => {
  const input = validateProbeRequest({ providerIds: ['a', 'b'], suites: ['downgrade', 'fingerprint', 'identity', 'fingerprint'], iqLevel: 'quick', concurrency: 3 });
  assert.deepEqual(input.suites, ['fingerprint', 'identity', 'downgrade']); assert.equal(input.concurrency, 3); assert.equal(input.tokenizer, true);
  assert.equal(validateProbeRequest({ providerIds: ['a'], suites: ['identity'] }).concurrency, 4);
  assert.throws(() => validateProbeRequest({ providerIds: ['a', 'a'], suites: ['identity'] }), /不能重复/);
  assert.throws(() => validateProbeRequest({ providerIds: ['a'], suites: [] }), /检测项目/);
  assert.throws(() => validateProbeRequest({ providerIds: ['a'], suites: ['identity'], concurrency: 9 }), /并行供应商数/);
  const target = probeTarget({ type: 'responses', baseUrl: 'https://api.relaycore.cn' });
  const args = buildFingerprintArgs({ target, model: 'gpt-6.2-sol' });
  assert.ok(args.includes('--tokenizer') && args.includes('responses') && args.includes('gpt-6.2-sol'));
  assert.ok(buildDowngradeArgs({ target, model: 'gpt-6.2-sol', reportPath: 'r.json', outputPath: 'o.md', level: 'quick' }).includes('quick'));
});

test('工具输出汇总与综合判定', () => {
  const fp = summarizeFingerprint({ analysis: { prediction: 'gpt-6.2-sol', probability: 0.999, used_outputs: 3, results: [{ model: 'gpt-6.2-sol', score: 3.5 }, { model: 'gpt-6.2-astra', score: 2 }] }, tokenizer: { verdict: { kind: 'exact', top: { id: 'o200k', exact: 0.99, matched: 11, compared: 11 }, confidence: 0.99, claim: { expected: ['o200k'], vendor: 'OpenAI', status: 'consistent' } }, labs: [{ lab_name: 'OpenAI', total: 1 }] }, bank: { models: 83 } });
  assert.equal(fp.prediction, 'gpt-6.2-sol'); assert.equal(fp.tokenizer.className, 'o200k'); assert.equal(fp.tokenizer.claimStatus, 'consistent');
  const identity = summarizeIdentity({ level: 'trustworthy', conclusion: '可信 / trustworthy', confidence: 100, capability: { ratio: 1, label: '能力正常', downgrade: false, failed: [] }, knowledge: { latest_known: '2026-05', earliest_unknown: '2026-06', fabricated: [] }, api: { calls: 39, errors: 0, returnedModels: [{ value: 'gpt-6.2-sol', count: 39 }], modelMismatch: false }, flags: [] });
  const downgrade = summarizeDowngrade({ verdict: 'trustworthy', label: '未见降智', score: 100, pass_rate: { easy: 1, medium: 1, hard: 1 }, flags: [] });
  const steps = { fingerprint: { status: 'ok', summary: fp }, identity: { status: 'ok', summary: identity }, downgrade: { status: 'ok', summary: downgrade } };
  const match = { matchedModel: 'gpt-6.2-sol' };
  assert.equal(overallVerdict(steps, match).level, 'pass');
  const wrong = overallVerdict({ ...steps, fingerprint: { status: 'ok', summary: { ...fp, prediction: 'gpt-6.2-astra' } } }, match);
  assert.equal(wrong.level, 'fail');
  const missing = overallVerdict({ identity: { status: 'error', error: '网络失败' } }, null);
  assert.equal(missing.level, 'fail');
});

async function setupApp(t, probeTools) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'probe-test-'));
  const app = await createApp({ dataDir, outputDir: path.join(dataDir, 'out'), probeTools });
  const url = await app.listen();
  t.after(async () => { app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); await fs.rm(dataDir, { recursive: true, force: true }); });
  const post = (route, data) => fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': app.token }, body: JSON.stringify(data ?? {}) });
  return { app, url, dataDir, post };
}

test('多供应商同模型并行检测：密钥、地址、结果与产物互不串用', { timeout: 60000 }, async t => {
  const expectedKeys = {};
  const calls = [];
  let active = 0, maxActive = 0, releaseFirstPair;
  const firstPair = new Promise(resolve => { releaseFirstPair = resolve; });
  const fake = {
    async info() { return { installed: true, toolsDir: 'fake', lmfpd: { version: '0.0.1', bankModels: 83 }, ccfp: { version: '2.9.0', dataset: '2.8.0', models: 124 } }; },
    async update() { return this.info(); },
    async resolveModel({ provider, key, manualModel }) {
      await delay(15);
      assert.equal(expectedKeys[provider.id], key, '匹配阶段密钥串用');
      calls.push({ kind: 'resolve', providerId: provider.id, key, manualModel });
      return { requestModel: provider.model, normalized: provider.model, matchedModel: 'gemini-4-hydrogen', matchedLabel: 'Gemini 4 Hydrogen', matchedBy: manualModel ? 'manual' : 'auto', identity: { known: true, label: 'Gemini 4 Hydrogen' }, listedByProvider: false, providerListedId: null, bankModel: null, candidates: [provider.model] };
    },
    async runStep({ step, provider, key, target, reportDir, options }) {
      active++; maxActive = Math.max(maxActive, active);
      try {
        assert.equal(expectedKeys[provider.id], key, '检测阶段密钥串用：' + step);
        calls.push({ kind: 'step', step, providerId: provider.id, key, baseUrl: target.baseUrl, model: provider.model, reportDir, options: { ...options } });
        // The Windows key helper can stagger worker startup; wait for actual overlap.
        if (active >= 2) releaseFirstPair();
        await firstPair;
        if (step === 'fingerprint') return { summary: { prediction: provider.model, probability: 0.99, usedSamples: 3, top: [{ model: provider.model, score: 3 }], tokenizer: { className: provider.id + '-tok', claimStatus: 'consistent' } }, artifacts: [path.join(reportDir, provider.id + '-fp.json')] };
        if (step === 'identity') return { summary: { level: 'trustworthy', conclusion: provider.name + ' 可信', confidence: 100 + calls.filter(c => c.providerId === provider.id && c.step === 'identity').length * 0, capability: { ratio: 1, label: '能力正常', downgrade: false, failed: [] }, knowledge: { latestKnown: '2026-05', earliestUnknown: '2026-06', fabricated: [] }, api: { protocol: target.protocol, requested: provider.model, calls: 3, errors: 0, returnedModels: [{ value: provider.id + '-ret', count: 3 }], modelMismatch: false, mixedRouting: false, mixedReasons: [], tokenDrift: [], canaryTokens: 11, thinkLeak: false }, claimed: { modelId: provider.name, provider: 'OpenAI', knowledgeCutoff: '2026-05' }, flags: [] }, artifacts: [path.join(reportDir, provider.id + '-id.json')] };
        return { summary: { verdict: 'trustworthy', label: provider.name + ' 未见降智', score: 100, passRate: { easy: 1, medium: 1, hard: 1 }, flags: [] }, artifacts: [path.join(reportDir, provider.id + '-iq.json')] };
      } finally { active--; }
    }
  };
  const { url, dataDir, post } = await setupApp(t, fake);
  const ids = [], names = ['relay-a', 'relay-b', 'relay-c'];
  for (const [i, name] of names.entries()) {
    const r = await post('/api/provider', { name, type: 'responses', baseUrl: 'https://' + name + '.example', model: 'gemini-4-hydrogen', maxTokens: 64000, apiKey: 'key-' + name });
    assert.equal(r.status, 200, await r.clone().text());
    const p = (await r.json()).provider; ids.push(p.id); expectedKeys[p.id] = 'key-' + name;
  }
  const state = await fetch(url + '/api/state').then(r => r.json());
  assert.equal(state.capabilities.probeCheck, true); assert.equal(state.capabilities.probeUpdate, true); assert.equal(state.probeBusy, false);

  // 校验失败不启动任务
  assert.equal((await post('/api/probe/check', { providerIds: ids, suites: [] })).status, 400);
  assert.equal((await post('/api/probe/check', { providerIds: [ids[0], ids[0]], suites: ['identity'] })).status, 400);
  assert.equal((await post('/api/probe/check', { providerIds: ids, suites: ['identity'], concurrency: 9 })).status, 400);

  const timer = setTimeout(releaseFirstPair, 10_000);
  t.after(() => clearTimeout(timer));
  const response = await post('/api/probe/check', { providerIds: ids, suites: ['fingerprint', 'identity', 'downgrade'], concurrency: 2, iqLevel: 'standard', tokenizer: true });
  assert.equal(response.status, 200);
  const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
  clearTimeout(timer);
  const start = events.find(e => e.type === 'start');
  assert.equal(start.providers.length, 3);
  const dones = events.filter(e => e.type === 'provider_done');
  assert.equal(dones.length, 3);
  assert.equal(new Set(dones.map(e => e.providerId)).size, 3);
  for (const done of dones) {
    const result = done.result;
    const index = ids.indexOf(result.providerId);
    assert.ok(index >= 0);
    assert.equal(result.providerName, names[index]);
    assert.equal(result.model, 'gemini-4-hydrogen');
    assert.equal(result.match.requestModel, 'gemini-4-hydrogen');
    assert.equal(result.match.matchedModel, 'gemini-4-hydrogen');
    assert.equal(result.steps.identity.summary.conclusion, names[index] + ' 可信');
    assert.equal(result.steps.identity.summary.claimed.modelId, names[index]);
    assert.equal(result.steps.identity.summary.api.returnedModels[0].value, result.providerId + '-ret');
    assert.equal(result.steps.downgrade.summary.label, names[index] + ' 未见降智');
    assert.equal(result.steps.fingerprint.summary.tokenizer.className, result.providerId + '-tok');
    assert.equal(result.verdict.level, 'pass');
    for (const other of names.filter(name => name !== names[index])) {
      assert.ok(!JSON.stringify(result.steps).includes(other + ' '), '结果混入了其他供应商内容');
      assert.ok(!JSON.stringify(result.steps).includes('key-' + other));
    }
    for (const step of ['fingerprint', 'identity', 'downgrade']) {
      assert.equal(result.steps[step].status, 'ok');
      assert.equal(result.steps[step].artifacts.length, 1);
      assert.ok(result.steps[step].artifacts[0].includes(result.providerId.replace(/[^a-zA-Z0-9_-]/g, '_')));
    }
  }
  const stepCalls = calls.filter(c => c.kind === 'step');
  assert.equal(stepCalls.length, 9);
  assert.equal(new Set(stepCalls.map(c => c.reportDir)).size, 9, '不同供应商或步骤共用产物目录');
  for (const call of stepCalls) {
    const index = ids.indexOf(call.providerId);
    assert.equal(call.key, 'key-' + names[index]);
    assert.equal(call.baseUrl, 'https://' + names[index] + '.example/v1');
    assert.equal(call.model, 'gemini-4-hydrogen');
  }
  const resolveCalls = calls.filter(c => c.kind === 'resolve');
  assert.equal(resolveCalls.length, 3);
  for (const call of resolveCalls) assert.equal(call.key, expectedKeys[call.providerId]);
  assert.ok(maxActive >= 2 && maxActive <= 2, '并行数应受 concurrency 限制，实际峰值 ' + maxActive);
  const seq = events.filter(e => e.type === 'provider_start').map(e => e.providerId);
  assert.equal(seq.length, 3);

  const after = await fetch(url + '/api/state').then(r => r.json());
  assert.equal(after.probeBusy, false);

  // 手动映射只作用于指定供应商
  assert.equal((await post('/api/probe/mapping', { providerId: ids[1], modelId: 'gpt-6.2-sol' })).status, 200);
  const mapped = await fetch(url + '/api/state').then(r => r.json());
  assert.deepEqual(mapped.probeModelMap, { [ids[1]]: 'gpt-6.2-sol' });
  const resolved = await post('/api/probe/resolve', { providerIds: ids });
  assert.equal(resolved.status, 200);
  const resolvedBody = await resolved.json();
  assert.equal(resolvedBody.providers.length, 3);
  const resolveByProvider = new Map(resolvedBody.providers.map(p => [p.providerId, p]));
  assert.equal(resolveByProvider.get(ids[1]).matchedBy, 'manual');
  assert.equal(resolveByProvider.get(ids[0]).matchedBy, 'auto');
  assert.equal(resolveByProvider.get(ids[2]).matchedBy, 'auto');
  assert.equal(resolveByProvider.get(ids[0]).matchedLabel, 'Gemini 4 Hydrogen');
  const savedConfig = JSON.parse(await fs.readFile(path.join(dataDir, 'config.json'), 'utf8'));
  assert.deepEqual(savedConfig.probeModelMap, { [ids[1]]: 'gpt-6.2-sol' });
});

test('探针任务运行中互斥，停止后释放', { timeout: 60000 }, async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const fake = {
    async info() { return { installed: true }; },
    async update() { return { installed: true }; },
    async resolveModel({ provider }) { return { requestModel: provider.model, matchedModel: null, matchedBy: 'none', candidates: [] }; },
    async runStep({ provider }) { await gate; return { summary: { verdict: 'trustworthy', label: '未见降智', score: 100, flags: [] }, artifacts: [] }; }
  };
  const { url, post } = await setupApp(t, fake);
  const providerIds = [];
  for (const name of ['p1', 'p2']) {
    const p = (await (await post('/api/provider', { name, type: 'openai', baseUrl: 'https://' + name + '.example', model: 'gpt-6.2-sol', maxTokens: 64000, apiKey: 'key-' + name })).json()).provider;
    providerIds.push(p.id);
  }
  const responsePromise = post('/api/probe/check', { providerIds, suites: ['downgrade'], concurrency: 2 });
  const response = await responsePromise;
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const first = await reader.read();
  assert.ok(new TextDecoder().decode(first.value).includes('start'));
  await delay(60);
  assert.equal((await post('/api/probe/check', { providerIds, suites: ['downgrade'] })).status, 409);
  assert.equal((await post('/api/generate', { providerId: providerIds[0], prompt: '测试' })).status, 409);
  assert.equal((await post('/api/probe/update', {})).status, 409);
  assert.equal((await post('/api/cache-audit', { providerIds, rounds: 2, intervalMs: 0, prefixLength: 1000, appendLength: 128, maxTokens: 16 })).status, 409);
  assert.equal((await post('/api/degradation-check', { providerIds, questionId: 'coin-blind-touch', question: '', expected: 23, mode: 'analysis', intervalMs: 1000, rounds: 1, maxTokens: 256 })).status, 409);
  release();
  while (!(await reader.read()).done) {}
  await delay(30);
  const state = await fetch(url + '/api/state').then(r => r.json());
  assert.equal(state.probeBusy, false);
});
