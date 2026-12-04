'use strict';
const CacheAuditAnalysis = (() => {
  const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
  const valid = sample => !sample.error && sample.usage?.status === 'reported' && positiveInteger(sample.usage.inputTokens) && Number.isSafeInteger(sample.usage.cachedTokens) && sample.usage.cachedTokens >= 0 && sample.usage.cachedTokens <= sample.usage.inputTokens;
  const rate = samples => samples.length ? samples.reduce((sum, sample) => sum + sample.usage.cachedTokens, 0) / samples.reduce((sum, sample) => sum + sample.usage.inputTokens, 0) : null;
  const rules = '仅比较相邻且请求字节数、消息条数都增加的轮次。下降至少 10% 且减少至少 512 Token，或增加至少 25%、至少 1024 Token 且 Token 增长倍数达到请求字节增长倍数的 1.5 倍时提示。';
  function comparisons(samples) {
    const results = [];
    for (let i = 1; i < samples.length; i++) {
      const previous = samples[i - 1], current = samples[i];
      if (previous.error || current.error || previous.usage?.status === 'invalid' || current.usage?.status === 'invalid'
        || current.round !== previous.round + 1 || !positiveInteger(previous.usage?.inputTokens) || !positiveInteger(current.usage?.inputTokens)
        || !positiveInteger(previous.requestBytes) || !positiveInteger(current.requestBytes) || current.requestBytes <= previous.requestBytes
        || !positiveInteger(previous.messageCount) || !positiveInteger(current.messageCount) || current.messageCount <= previous.messageCount) continue;
      const before = previous.usage.inputTokens, after = current.usage.inputTokens;
      const change = (after - before) / before;
      const decrease = (before - after) * 10 >= before && before - after >= 512;
      const increase = (after - before) * 4 >= before && after - before >= 1024 && after * previous.requestBytes * 2 >= before * current.requestBytes * 3;
      results.push({ round: current.round, previousRound: previous.round, before, after, change,
        previousBytes: previous.requestBytes, requestBytes: current.requestBytes, kind: decrease ? 'decrease' : increase ? 'increase' : null });
    }
    return results;
  }
  const anomalies = samples => comparisons(samples).filter(item => item.kind);
  function summarize(samples) {
    const measured = samples.filter(valid), followups = samples.filter(sample => sample.round > 1);
    const followupMeasured = followups.filter(valid);
    const missing = samples.filter(sample => !sample.error && sample.usage?.status === 'missing');
    const invalid = samples.filter(sample => !sample.error && (sample.usage?.status === 'invalid' || sample.usage?.status === 'reported' && !valid(sample)));
    return { measured: measured.length, completed: samples.length, hitRate: rate(measured), followupHitRate: rate(followupMeasured),
      followupMeasured: followupMeasured.length, followupCompleted: followups.length,
      missing: missing.length, missingFirstOnly: missing.length === 1 && missing[0].round === 1,
      invalid: invalid.length, failed: samples.filter(sample => sample.error).length, comparisonCount: comparisons(samples).length, anomalies: anomalies(samples) };
  }
  function missingFields(type, raw = {}) {
    const fields = type === 'gemini' ? [['promptTokenCount', raw.promptTokenCount], ['cachedContentTokenCount', raw.cachedContentTokenCount]]
      : type === 'anthropic' ? [['input_tokens', raw.input_tokens], ['cache_read_input_tokens', raw.cache_read_input_tokens], ['cache_creation_input_tokens', raw.cache_creation_input_tokens]]
      : type === 'responses' ? [['input_tokens', raw.input_tokens], ['input_tokens_details.cached_tokens', raw.input_tokens_details?.cached_tokens]]
      : [['prompt_tokens', raw.prompt_tokens], ['prompt_tokens_details.cached_tokens', raw.prompt_tokens_details?.cached_tokens ?? raw.prompt_cache_hit_tokens]];
    return fields.filter(([, value]) => value === undefined).map(([name]) => name);
  }
  return { summarize, anomalies, missingFields, rules };
})();
