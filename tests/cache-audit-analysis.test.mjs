import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../public/cache-audit-analysis.js', import.meta.url), 'utf8');
const analysis = vm.runInNewContext(source + '\nCacheAuditAnalysis;');
const sample = (round, inputTokens, cachedTokens, requestBytes = 30000 + round * 2500) => ({ round, requestBytes, messageCount: round * 2 - 1,
  usage: { inputTokens, cachedTokens, status: cachedTokens === undefined ? 'missing' : 'reported' } });

test('首轮缺字段与后续缓存表现分别统计，原始样本保持不变', () => {
  const samples = [sample(1, 9655), sample(2, 10087, 9472), sample(3, 10512, 9984), sample(4, 10931, 10368), sample(5, 11353, 10752)];
  const original = structuredClone(samples), result = analysis.summarize(samples);
  assert.equal(result.measured, 4); assert.equal(result.completed, 5);
  assert.equal(result.missingFirstOnly, true); assert.equal(result.missing, 1);
  assert.equal(result.followupMeasured, 4); assert.equal(result.followupCompleted, 4);
  assert.equal(result.followupHitRate, (9472 + 9984 + 10368 + 10752) / (10087 + 10512 + 10931 + 11353));
  assert.equal(result.anomalies.length, 0); assert.equal(result.comparisonCount, 4);
  assert.deepEqual(samples, original);
});
test('零命中、全缺字段、失败与无后续数据分别保留', () => {
  assert.equal(analysis.summarize([sample(1, 6000, 0), sample(2, 6500, 0)]).followupHitRate, 0);
  const missing = analysis.summarize([sample(1, 6000), sample(2, 6500)]);
  assert.equal(missing.followupHitRate, null); assert.equal(missing.missing, 2); assert.equal(missing.missingFirstOnly, false);
  const failed = analysis.summarize([{ round: 1, error: 'HTTP 403' }]);
  assert.equal(failed.failed, 1); assert.equal(failed.missing, 0); assert.equal(failed.measured, 0);
  assert.equal(analysis.summarize([sample(1, 1000, 900)]).followupHitRate, null);
  assert.equal(analysis.summarize([]).comparisonCount, 0);
});
test('异常用量不参与缓存命中率，也不用于突变判断', () => {
  const invalid = sample(1, 6000, 9999); invalid.usage.status = 'invalid';
  const zero = sample(2, 0, 0);
  const result = analysis.summarize([invalid, zero]);
  assert.equal(result.invalid, 2); assert.equal(result.measured, 0); assert.equal(result.hitRate, null);
  assert.equal(result.anomalies.length, 0);
});
test('内容增长时捕获云渡下降与 xoras 跃升，缓存字段缺失也能判断输入计数', () => {
  const decrease = analysis.anomalies([sample(1, 9656, undefined, 30561), sample(2, 5869, undefined, 32940)]);
  assert.equal(decrease.length, 1); assert.equal(decrease[0].kind, 'decrease');
  assert.equal(decrease[0].before, 9656); assert.equal(decrease[0].after, 5869);
  assert.equal(decrease[0].previousRound, 1); assert.equal(decrease[0].round, 2);
  const increase = analysis.anomalies([sample(3, 7449, 0, 35689), sample(4, 17388, 0, 38323)]);
  assert.equal(increase.length, 1); assert.equal(increase[0].kind, 'increase');
});
test('正常追加、大幅增加请求内容和小幅计数波动不提示突变', () => {
  for (const samples of [[sample(1, 10000, 0), sample(2, 11000, 8000)],
    [sample(1, 10000, 0, 30000), sample(2, 20000, 16000, 60000)],
    [sample(1, 10000, 0), sample(2, 9500, 8000)],
    [sample(1, 2000, 0), sample(2, 1600, 1000)]]) assert.equal(analysis.anomalies(samples).length, 0);
});
test('阈值边界：10% 且 512 Token 下降，或不成比例的跃升', () => {
  assert.equal(analysis.anomalies([sample(1, 5120, 0), sample(2, 4608, 0)]).length, 1);
  assert.equal(analysis.anomalies([sample(1, 5110, 0), sample(2, 4599, 0)]).length, 0);
  assert.equal(analysis.anomalies([sample(1, 6000, 0, 30000), sample(2, 9000, 0, 31000)]).length, 0);
  assert.equal(analysis.anomalies([sample(1, 6000, 0, 30000), sample(2, 9300, 0, 31000)]).length, 1);
});
test('请求未增长、缺大小、缺轮次、出错或计数缺失时不作突变判断', () => {
  const first = sample(1, 10000, 0), next = sample(2, 6000, 0);
  for (const changes of [{ requestBytes: first.requestBytes }, { requestBytes: undefined }, { messageCount: first.messageCount }, { round: 3 }, { error: 'error' }, { usage: { status: 'missing' } }]) {
    const result = analysis.summarize([first, { ...next, ...changes }]);
    assert.equal(result.comparisonCount, 0); assert.equal(result.anomalies.length, 0);
  }
});
test('多轮异常逐次记录，正常轮次不产生额外记录', () => {
  const result = analysis.anomalies([sample(1, 10000, 0), sample(2, 6000, 0), sample(3, 6500, 0), sample(4, 17000, 0), sample(5, 17500, 0)]);
  assert.deepEqual(Array.from(result, item => item.round), [2, 4]);
});
test('精确列出各接口缺失字段，显式零值和兼容字段保持有效', () => {
  assert.deepEqual(Array.from(analysis.missingFields('openai', { prompt_tokens: 1000 })), ['prompt_tokens_details.cached_tokens']);
  assert.equal(analysis.missingFields('openai', { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 0 } }).length, 0);
  assert.equal(analysis.missingFields('openai', { prompt_tokens: 1000, prompt_cache_hit_tokens: 0 }).length, 0);
  assert.deepEqual(Array.from(analysis.missingFields('gemini', { promptTokenCount: 1000 })), ['cachedContentTokenCount']);
  assert.deepEqual(Array.from(analysis.missingFields('responses', {})), ['input_tokens', 'input_tokens_details.cached_tokens']);
  assert.deepEqual(Array.from(analysis.missingFields('anthropic', { input_tokens: 1000 })), ['cache_read_input_tokens', 'cache_creation_input_tokens']);
});
