// 探针检测：模型 ID 匹配、工具参数与结果汇总。
export const PROBE_SUITES = Object.freeze(['fingerprint', 'identity', 'downgrade']);
export const IQ_LEVELS = Object.freeze(['quick', 'standard', 'full']);
export const CCFP_KEY_ENV = 'HTML_STUDIO_PROBE_KEY';
export const SUITE_LABELS = Object.freeze({ fingerprint: '随机数指纹', identity: '身份与能力探针', downgrade: '降智检测' });

export function toolSpecs() {
  return {
    lmfpd: process.env.HTML_STUDIO_LMFPD_SPEC || 'lmfpd@latest',
    ccfp: process.env.HTML_STUDIO_CCFP_SPEC || 'github:HoneyMeta/ccfingerprint',
    ccfpFallback: process.env.HTML_STUDIO_CCFP_FALLBACK_SPEC || 'git+https://gitee.com/honeymeta/ccfingerprint.git'
  };
}

const PROTOCOL_MAP = Object.freeze({
  openai: { lmfpd: 'chatcompletion', ccfp: 'openai' },
  responses: { lmfpd: 'responses', ccfp: 'responses' },
  anthropic: { lmfpd: 'message', ccfp: 'anthropic' },
  gemini: { lmfpd: 'gemini', ccfp: 'gemini' }
});

export function probeBaseUrl(provider) {
  const raw = String(provider?.baseUrl || '').trim().replace(/\/+$/, '');
  let url;
  try { url = new URL(raw); } catch { throw new Error('请输入有效的接口地址。'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('接口地址只支持 HTTP 或 HTTPS。');
  if (provider.type === 'gemini') return raw.replace(/\/models(?:\/.*)?$/, '');
  const base = raw.replace(/\/(?:chat\/completions|responses|messages|models)$/, '');
  return url.pathname === '' || url.pathname === '/' ? base + '/v1' : base;
}

export function probeTarget(provider) {
  const map = PROTOCOL_MAP[provider?.type];
  if (!map) throw new Error('请选择有效的接口类型。');
  return { protocol: provider.type, lmfpdApi: map.lmfpd, ccfpApi: map.ccfp, baseUrl: probeBaseUrl(provider) };
}

// 请求始终发送配置里填写的模型 ID；这里只生成用于比对的候选写法。
export function normalizeModelId(raw) {
  let s = String(raw ?? '').trim().replace(/^[\x60'"\s]+|[\x60'"\s]+$/g, '');
  for (let i = 0; i < 3; i++) {
    const next = s.replace(/^(?:\[[^\]]*\]|【[^】]*】)\s*/, '').trim();
    if (next === s) break;
    s = next;
  }
  s = s.replace(/^models\//i, '');
  return s.normalize('NFKC').toLowerCase().replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
}

export function modelCandidates(raw) {
  const out = [], seen = new Set();
  const push = value => { if (value && !seen.has(value)) { seen.add(value); out.push(value); } };
  const normalized = normalizeModelId(raw);
  push(normalized);
  push(normalized.replace(/[-@](20\d{2}[-_]?\d{2}[-_]?\d{2})$/i, '').replace(/[-@]latest$/i, ''));
  return out;
}

function identitySummary(resolved) {
  if (!resolved?.known) return null;
  return {
    known: true,
    id: resolved.id || null,
    label: resolved.label || null,
    released: resolved.released || null,
    cutoff: resolved.cutoff || null,
    knowledgeHorizon: resolved.knowledge_horizon || null,
    frontier: resolved.class?.frontier === true,
    reasoning: resolved.class?.reasoning === true
  };
}

// lookupIdentity(id) 返回 ccfp models <id> --json 的结果；providerModels 是 [{ id, displayName }]；bankModels 是 dubias 指纹库模型列表。
export async function resolveModelMatch({ rawModel, manualModel, lookupIdentity, providerModels = [], bankModels = [] }) {
  const requestModel = String(rawModel ?? '').trim();
  const normalized = normalizeModelId(requestModel);
  const base = { requestModel, normalized, candidates: [], matchedModel: null, matchedLabel: null, matchedBy: 'none', identity: null, listedByProvider: false, providerListedId: null, bankModel: null };
  const identityOf = async id => { try { return await lookupIdentity(id); } catch { return null; } };

  if (typeof manualModel === 'string' && manualModel.trim()) {
    const wanted = manualModel.trim();
    const resolved = await identityOf(normalizeModelId(wanted) || wanted);
    return { ...base, candidates: [wanted], matchedModel: normalizeModelId(wanted) || wanted, matchedLabel: resolved?.known ? resolved.label : null, matchedBy: 'manual', identity: identitySummary(resolved) };
  }

  const candidates = modelCandidates(requestModel);
  const listed = providerModels.map(item => typeof item === 'string' ? { id: item, displayName: '' } : item).find(item => candidates.includes(normalizeModelId(item.id)));
  if (listed) { base.listedByProvider = true; base.providerListedId = listed.id || null; }
  if (listed?.displayName) { const name = normalizeModelId(listed.displayName); if (name && !candidates.includes(name)) candidates.push(name); }
  base.candidates = [...candidates];

  for (let i = 0; i < candidates.length; i++) {
    const resolved = await identityOf(candidates[i]);
    if (resolved?.known) {
      const viaProviderName = !modelCandidates(requestModel).includes(candidates[i]);
      const exactRaw = String(rawModel ?? '').trim().toLowerCase() === candidates[i];
      return { ...base, matchedModel: resolved.id || candidates[i], matchedLabel: resolved.label || null, matchedBy: viaProviderName ? 'provider-list' : (exactRaw ? 'auto' : 'normalized'), identity: identitySummary(resolved) };
    }
  }

  const bankHit = bankModels.find(item => {
    const id = normalizeModelId(typeof item === 'string' ? item : item?.id);
    const display = normalizeModelId(typeof item === 'string' ? '' : item?.display_name || item?.displayName || '');
    return candidates.includes(id) || (display && candidates.includes(display));
  });
  if (bankHit) {
    const id = typeof bankHit === 'string' ? bankHit : bankHit.id;
    return { ...base, matchedModel: id, matchedLabel: typeof bankHit === 'string' ? null : (bankHit.display_name || bankHit.displayName || null), matchedBy: 'bank', bankModel: id };
  }
  return base;
}

export function buildFingerprintArgs({ target, model, tokenizer = true, timeout = 90, count = 3, repeat = 1 }) {
  const args = ['-b', target.baseUrl, '-m', model, '-a', target.lmfpdApi, '--count', String(count), '--repeat', String(repeat), '--timeout', String(timeout), '--json'];
  if (tokenizer) args.push('--tokenizer');
  return args;
}

export function buildIdentityArgs({ target, model, reportPath, outputPath, timeout = 90, runs = 1 }) {
  return ['probe', '--base-url', target.baseUrl, '--model', model, '--api', target.ccfpApi, '--api-key-env', CCFP_KEY_ENV, '--runs', String(runs), '--timeout', String(timeout), '--concurrency', '2', '--report', reportPath, '--output', outputPath, '--lang', 'zh', '--json'];
}

export function buildDowngradeArgs({ target, model, reportPath, outputPath, level = 'standard', timeout = 90, rounds = 1 }) {
  return ['iq', '--base-url', target.baseUrl, '--model', model, '--api', target.ccfpApi, '--api-key-env', CCFP_KEY_ENV, '--level', level, '--rounds', String(rounds), '--timeout', String(timeout), '--concurrency', '2', '--report', reportPath, '--output', outputPath, '--lang', 'zh', '--json'];
}

export function validateProbeRequest(input) {
  if (!Array.isArray(input?.providerIds) || !input.providerIds.length || input.providerIds.length > 20 || input.providerIds.some(id => typeof id !== 'string' || !id)) throw new Error('请选择 1–20 个供应商。');
  const providerIds = [...new Set(input.providerIds)];
  if (providerIds.length !== input.providerIds.length) throw new Error('供应商不能重复选择。');
  const suites = Array.isArray(input.suites) ? [...new Set(input.suites)] : [];
  if (!suites.length || suites.some(suite => !PROBE_SUITES.includes(suite))) throw new Error('请选择有效的检测项目。');
  const iqLevel = input.iqLevel ?? 'standard';
  if (!IQ_LEVELS.includes(iqLevel)) throw new Error('请选择有效的降智检测档位。');
  const concurrency = input.concurrency === undefined ? 4 : input.concurrency;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) throw new Error('并行供应商数需在 1–8 之间。');
  return { providerIds, suites: PROBE_SUITES.filter(suite => suites.includes(suite)), iqLevel, concurrency, tokenizer: input.tokenizer !== false };
}

export function summarizeFingerprint(raw) {
  const analysis = raw?.analysis || {};
  const tokenizer = raw?.tokenizer || {};
  const verdict = tokenizer.verdict || {};
  return {
    prediction: analysis.prediction || null,
    probability: analysis.probability ?? null,
    probabilityStatus: analysis.probability_status || null,
    decision: analysis.decision || (analysis.probability != null ? 'scored' : 'partial'),
    usedSamples: analysis.used_outputs ?? null,
    sequenceModelLike: analysis.sequence?.model_like ?? null,
    top: (analysis.results || []).slice(0, 5).map(item => ({ model: item.model, score: item.score })),
    tokenizer: tokenizer.error ? { error: tokenizer.error.message || tokenizer.error.code || '分词器探测失败' } : {
      className: verdict.top?.id || null,
      exact: verdict.top?.exact ?? null,
      matched: verdict.top?.matched ?? null,
      compared: verdict.top?.compared ?? null,
      confidence: verdict.confidence ?? null,
      kind: verdict.kind || null,
      expected: verdict.claim?.expected || null,
      claimedVendor: verdict.claim?.vendor || null,
      claimStatus: verdict.claim?.status || null,
      vendor: tokenizer.labs?.[0]?.lab_name || null,
      vendorProbability: tokenizer.labs?.[0]?.total ?? null,
      unknown: tokenizer.unknown ?? null,
      baselineDrift: tokenizer.baseline_drift === true
    },
    bankModels: raw?.bank?.models ?? null,
    error: raw?.error || null
  };
}

export function summarizeIdentity(verdict) {
  const api = verdict?.api || {};
  return {
    level: verdict?.level || null,
    conclusion: verdict?.conclusion || null,
    confidence: verdict?.confidence ?? null,
    dataset: verdict?.dataset || null,
    probeSet: verdict?.probe_set || null,
    identity: verdict?.identity || null,
    requestedIdentity: verdict?.requested_identity || null,
    identityMismatch: verdict?.identity_mismatch || null,
    requestedIdentityMismatch: verdict?.requested_identity_mismatch || null,
    capability: { ratio: verdict?.capability?.ratio ?? null, label: verdict?.capability?.label || null, downgrade: verdict?.capability?.downgrade === true, failed: verdict?.capability?.failed || [] },
    knowledge: { latestKnown: verdict?.knowledge?.latest_known || null, earliestUnknown: verdict?.knowledge?.earliest_unknown || null, fabricated: verdict?.knowledge?.fabricated || [] },
    api: {
      protocol: api.protocol || null,
      requested: api.requested || null,
      calls: api.calls ?? null,
      errors: api.errors ?? null,
      returnedModels: (api.returnedModels || []).map(item => ({ value: item.value, count: item.count })),
      modelMismatch: api.modelMismatch === true,
      mixedRouting: api.mixedRouting === true,
      mixedReasons: api.mixedReasons || [],
      tokenDrift: api.tokenDrift || [],
      canaryTokens: api.canaryTokens ?? null,
      thinkLeak: api.thinkLeak === true
    },
    claimed: { modelId: verdict?.claimed?.model_id || null, provider: verdict?.claimed?.provider || null, knowledgeCutoff: verdict?.claimed?.knowledge_cutoff || null },
    flags: Array.isArray(verdict?.flags) ? verdict.flags.slice(0, 20) : []
  };
}

export function summarizeDowngrade(verdict) {
  return {
    level: verdict?.level || null,
    model: verdict?.model || null,
    endpoint: verdict?.endpoint || null,
    seed: verdict?.seed ?? null,
    verdict: verdict?.verdict || null,
    label: verdict?.label || null,
    score: verdict?.score ?? null,
    passRate: verdict?.pass_rate || null,
    rounds: verdict?.rounds || null,
    reasoning: verdict?.reasoning || null,
    tokensPerSecond: verdict?.tokens_per_second ?? null,
    context: verdict?.context || null,
    longOutput: verdict?.long_output || null,
    flags: Array.isArray(verdict?.flags) ? verdict.flags.slice(0, 20) : []
  };
}

export function flagText(flag) {
  if (typeof flag === 'string') return flag;
  if (flag && typeof flag === 'object') return String(flag.message || flag.text || flag.note || JSON.stringify(flag));
  return String(flag ?? '');
}

export function overallVerdict(steps, match) {
  const reasons = [];
  let level = 'pass';
  const add = (severity, text) => {
    reasons.push({ severity, text });
    if (severity === 'fail') level = 'fail';
    else if (severity === 'warn' && level === 'pass') level = 'warn';
  };
  const requested = Object.keys(steps).filter(key => steps[key] && steps[key].status !== 'skipped');
  const done = requested.filter(key => steps[key].status === 'ok');
  if (requested.length && !done.length) return { level: 'fail', label: '检测失败 · ' + (SUITE_LABELS[requested[0]] || requested[0]), reasons: requested.map(key => ({ severity: 'fail', text: steps[key].error || '请求失败' })) };

  const fingerprint = steps.fingerprint?.status === 'ok' ? steps.fingerprint.summary : null;
  if (fingerprint) {
    const top = fingerprint.prediction;
    if (fingerprint.probability != null && fingerprint.probability < 0.9) add('warn', '指纹置信度偏低（' + Math.round(fingerprint.probability * 100) + '%），建议补测一轮');
    if (fingerprint.usedSamples != null && fingerprint.usedSamples < 3) add('warn', '有效样本 ' + fingerprint.usedSamples + ' 份，少于 3 份');
    if (top && match?.matchedModel && normalizeModelId(top) !== normalizeModelId(match.matchedModel)) add('fail', '随机数指纹识别为 ' + top + '，与配置匹配的 ' + match.matchedModel + ' 不一致');
    if (fingerprint.tokenizer?.error) add('warn', '分词器探测失败：' + fingerprint.tokenizer.error);
    if (fingerprint.tokenizer?.claimStatus && !['consistent', 'unknown', 'no_claim'].includes(fingerprint.tokenizer.claimStatus)) add('warn', '分词器与声明模型的预期不一致（' + fingerprint.tokenizer.claimStatus + '）');
  }
  const identity = steps.identity?.status === 'ok' ? steps.identity.summary : null;
  if (identity) {
    if (identity.level === 'untrustworthy' || identity.level === 'questionable') add(identity.level === 'untrustworthy' ? 'fail' : 'warn', '身份探针结论：' + (identity.conclusion || identity.level));
    if (identity.capability?.downgrade) add('fail', '能力探针判定疑似降智');
    else if (identity.capability?.failed?.length) add('warn', '能力探针未通过：' + identity.capability.failed.join('、'));
    if (identity.api?.modelMismatch) add('fail', '接口返回的 model 字段与请求模型不一致');
    if (identity.api?.mixedRouting) add('warn', '疑似多条路由混用：' + ((identity.api.mixedReasons || []).join('；') || '接口信号不一致'));
    if (identity.api?.thinkLeak) add('warn', '回答中出现未清理的思考标签');
    if (identity.knowledge?.fabricated?.length) add('warn', '知识边界探针疑似编造：' + identity.knowledge.fabricated.join('、'));
    for (const flag of identity.flags || []) add('warn', flagText(flag));
    if (identity.requestedIdentityMismatch) add('fail', '后端知识比请求的模型旧：' + flagText(identity.requestedIdentityMismatch));
  }
  const downgrade = steps.downgrade?.status === 'ok' ? steps.downgrade.summary : null;
  if (downgrade) {
    if (downgrade.verdict && downgrade.verdict !== 'trustworthy') add(downgrade.verdict === 'downgraded' ? 'fail' : 'warn', '降智检测：' + (downgrade.label || downgrade.verdict));
    for (const flag of downgrade.flags || []) add(flag && flag.strong ? 'fail' : 'warn', flagText(flag));
  }
  for (const key of requested) if (steps[key].status === 'error') add('warn', (SUITE_LABELS[key] || key) + '未完成：' + (steps[key].error || '请求失败'));
  if (!match?.matchedModel) add('warn', '配置的模型 ID 未匹配到官方模型表，结果只按接口行为和指纹比对');
  const label = level === 'pass' ? '一致' : level === 'warn' ? '有疑点' : '不一致';
  return { level, label, reasons };
}
