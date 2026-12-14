import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { seal, unseal } from './lib/vault.mjs';
import { PRESETS, findPreset } from './lib/presets.mjs';
import { resultFilename, nextGenerationNumber } from './lib/filenames.mjs';
import { DEFAULT_NETWORK, normalizeNetwork, createProviderFetch, systemProxyStatus, resolveProxy, readWindowsProxy } from './lib/network.mjs';
import { validateProvider, listModels, listModelEntries, generate, cleanHTML, safeError } from './lib/providers.mjs';
import { createAuditLogStore, auditRunCSV } from './lib/cache-audit-log.mjs';
import { auditRequest, auditPrefix, auditFollowup, summarizeSamples, validateAudit } from './lib/cache-audit.mjs';
import { GEM_IT_QUESTION, IT_STRICT_INSTRUCTIONS, IT_ANALYSIS_INSTRUCTIONS, COIN_JA_QUESTION, COIN_RU_QUESTION, STRICT_INSTRUCTIONS, ANALYSIS_INSTRUCTIONS, JA_STRICT_INSTRUCTIONS, JA_ANALYSIS_INSTRUCTIONS, RU_STRICT_INSTRUCTIONS, RU_ANALYSIS_INSTRUCTIONS, gradeAnswer, validateCheck } from './lib/degradation.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { createDegradationRunner } from './lib/degradation-runner.mjs';
import { probeTarget, validateProbeRequest, SUITE_LABELS, overallVerdict } from './lib/probe.mjs';
import { createProbeTools } from './lib/probe-tools.mjs';
import { toBeijingISO, normalizeDegradationRecord } from './public/beijing-time.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const MAX_CODE = 8 * 1024 * 1024;
const PUBLIC_FILES = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/model-picker.js': ['model-picker.js', 'text/javascript'],
  '/model-picker.css': ['model-picker.css', 'text/css'],
  '/cache-audit-analysis.js': ['cache-audit-analysis.js', 'text/javascript'],
  '/cache-audit.js': ['cache-audit.js', 'text/javascript'],
  '/degradation.js': ['degradation.js', 'text/javascript'],
  '/beijing-time.js': ['beijing-time.js', 'text/javascript'],
  '/degradation.css': ['degradation.css', 'text/css'],
  '/cache-audit.css': ['cache-audit.css', 'text/css'],
  '/probe.js': ['probe.js', 'text/javascript'],
  '/probe.css': ['probe.css', 'text/css'],
  '/styles.css': ['styles.css', 'text/css'],
  '/icon.svg': ['icon.svg', 'image/svg+xml']
};
async function loadPublicFiles(publicDir) {
  return new Map(await Promise.all(Object.entries(PUBLIC_FILES).map(async ([route, [file, mime]]) => {
    const content = await fs.readFile(path.join(publicDir, file))
      .catch(e => { throw new Error('无法读取界面文件：' + file, { cause: e }); });
    return [route, { content, mime }];
  })));
}
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
async function atomic(file, value) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmp, file);
}
async function jsonFile(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return fallback; throw new Error('本地数据无法读取：' + path.basename(file)); }
}
async function body(req) {
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > MAX_CODE + 100000) throw new Error('提交的内容过大。'); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('提交的数据格式不正确。'); }
}
function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data));
}
function publicProvider(p) { const { encryptedKey, ...rest } = p; return { ...rest, tagIds: p.tagIds || [], hasKey: Boolean(encryptedKey) }; }
function publicRecord(r) { return { ...r }; }
function redactUsage(value, key) {
  if (!key) return value;
  if (typeof value === 'string') return value.split(key).join('[密钥]');
  if (Array.isArray(value)) return value.map(item => redactUsage(item, key));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, item]) => [name.split(key).join('[密钥]'), /^(authorization|proxy-authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|encryptedKey|password|secret)$/i.test(name) ? '[密钥]' : redactUsage(item, key)]));
  return value;
}
function runPS(script, timeout = 180000) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + script], { windowsHide: true, encoding: 'utf8', timeout }, (e, stdout) => e ? reject(new Error('无法选择文件夹，可直接填写完整路径。')) : resolve(stdout.trim()));
  });
}
export async function createApp(options = {}) {
  // Keep the running backend, HTML, scripts and styles on the same version during updates.
  const publicFiles = await loadPublicFiles(options.publicDir || path.join(ROOT, 'public'));
  const dataDir = options.dataDir || process.env.HTML_STUDIO_DATA_DIR || path.join(ROOT, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  const configFile = path.join(dataDir, 'config.json'), historyFile = path.join(dataDir, 'history.json');
  let config = await jsonFile(configFile, { providers: [], selectedProviderId: '', outputDir: options.outputDir || path.join(ROOT, 'results') });
  config.network = normalizeNetwork(config.network || DEFAULT_NETWORK);
  if (!['low', 'medium', 'high', 'xhigh', 'max'].includes(config.reasoningLevel)) config.reasoningLevel = 'high';
  if (!Number.isSafeInteger(config.degradationRecordLimit) || config.degradationRecordLimit < 1) config.degradationRecordLimit = 500;
  config.degradationBackgroundEnabled = config.degradationBackgroundEnabled === true;
  if (!config.probeModelMap || typeof config.probeModelMap !== 'object' || Array.isArray(config.probeModelMap)) config.probeModelMap = {};
  for (const [id, value] of Object.entries(config.probeModelMap)) if (typeof value !== 'string' || !value.trim() || value.length > 200) delete config.probeModelMap[id];
  config.tags ??= [];
  const serviceController = new AbortController(), activeControllers = new Set();
  const fetchProvider = createProviderFetch(() => config.network, options.readSystemProxy);
  const providerFetch = (url, init = {}) => fetchProvider(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, serviceController.signal]) : serviceController.signal });
  async function probeProxyUrl(targetUrl) {
    try {
      const network = normalizeNetwork(config.network);
      if (network.mode === 'direct') return null;
      if (network.mode === 'manual') return network.url;
      const system = await (options.readSystemProxy || readWindowsProxy)();
      return resolveProxy(targetUrl, network, system);
    } catch { return null; }
  }
  const probeTools = options.probeTools || createProbeTools({
    dataDir,
    getProxy: probeProxyUrl,
    listProviderModels: (p, key, signal) => listModelEntries({ ...p, reasoningLevel: config.reasoningLevel }, key, signal, providerFetch)
  });
  let stopping = false, shutdownTask, auditFinished = Promise.resolve(), generationFinished = Promise.resolve();
  let history = await jsonFile(historyFile, []);
  const generationRunsFile = path.join(dataDir, 'generation-runs.json');
  let generationRuns = (await jsonFile(generationRunsFile, [])).slice(0, 20);
  const token = randomBytes(32).toString('hex');
  let pending = Promise.resolve(), busy = false, browseBusy = false, auditBusy = false, degradationBusy = false, probeBusy = false;
  const auditLogs = await createAuditLogStore(path.join(dataDir, 'cache-audits'));
  const degradationRecordsFile = path.join(dataDir, 'degradation-records.json');
  const storedDegradationRecords = await jsonFile(degradationRecordsFile, []);
  const normalizedDegradationRecords = storedDegradationRecords.map(normalizeDegradationRecord);
  if (normalizedDegradationRecords.some((record, i) => record !== storedDegradationRecords[i])) await atomic(degradationRecordsFile, normalizedDegradationRecords);
  let degradationRecords = normalizedDegradationRecords.slice(0, config.degradationRecordLimit);
  let degradationRecordsRevision = randomUUID();
  const degradationRunner = createDegradationRunner({
    checkRound: checkDegradationRound,
    isBusy: () => busy || auditBusy || degradationBusy || probeBusy,
    setBusy: value => { degradationBusy = value; },
    saveSample: sample => locked(async () => {
      const next = [sample, ...degradationRecords].slice(0, config.degradationRecordLimit);
      await atomic(degradationRecordsFile, next); degradationRecords = next; degradationRecordsRevision = randomUUID();
    })
  });
  const previews = new Map();
  function locked(work) { const result = pending.then(work); pending = result.catch(() => {}); return result; }
  async function persistConfig(next) { await atomic(configFile, next); config = next; }
  function generationKey(p) { return p?.id ? 'id:' + p.id : JSON.stringify([p?.name || '手动编辑', p?.model || '']); }
  async function saveResult(code, prompt, p, parentId = null, preset = null, signal = null, responseMetrics = null) {
    return locked(async () => {
      if (signal?.aborted) throw new Error('生成已停止。');
      const outputDir = config.outputDir;
      await fs.mkdir(outputDir, { recursive: true });
      const id = randomUUID();
      const localDate = new Date(), date = localDate.toISOString();
      const title = preset?.name || (prompt || '未命名作品').replace(/\s+/g, ' ').slice(0, 60);
      let filename, fullPath, sequence = Math.max(nextGenerationNumber(history, p), (config.generationCounters?.[generationKey(p)] || 0) + 1);
      while (true) {
        filename = resultFilename(p?.name, sequence);
        fullPath = path.join(outputDir, filename);
        try { await fs.writeFile(fullPath, code, { encoding: 'utf8', flag: 'wx' }); break; }
        catch (e) { if (e.code !== 'EEXIST') throw e; sequence++; }
      }
      const record = { id, title, prompt, generationNumber: sequence, providerId: p?.id || null, providerName: p?.name || '手动编辑', model: p?.model || '', createdAt: date, path: fullPath, filename, bytes: Buffer.byteLength(code), parentId, presetId: preset?.id || null, presetName: preset?.name || null };
      if (responseMetrics) record.responseMetrics = { ...responseMetrics };
      const next = [record, ...history];
      await atomic(historyFile, next); history = next;
      return publicRecord(record);
    });
  }
  function provider(id) { const p = config.providers.find(x => x.id === id); if (!p) throw new Error('请先配置并选择供应商。'); return p; }
  async function checkDegradationRound(input, providers, stopSignal, onSample) {
    const outcomes = await Promise.allSettled(providers.map(async p => {
      let key = '', sample, succeeded = true;
      try {
        key = await unseal(p.encryptedKey);
        const japanese = input.questionId === COIN_JA_QUESTION.id;
        const russian = input.questionId === COIN_RU_QUESTION.id;
        const italian = input.questionId === GEM_IT_QUESTION.id;
        const system = italian
          ? (input.mode === 'strict' ? IT_STRICT_INSTRUCTIONS : IT_ANALYSIS_INSTRUCTIONS)
          : russian
          ? (input.mode === 'strict' ? RU_STRICT_INSTRUCTIONS : RU_ANALYSIS_INSTRUCTIONS)
          : japanese
            ? (input.mode === 'strict' ? JA_STRICT_INSTRUCTIONS : JA_ANALYSIS_INSTRUCTIONS)
            : (input.mode === 'strict' ? STRICT_INSTRUCTIONS : ANALYSIS_INSTRUCTIONS);
        const requestPrompt = system + (italian ? '\n\nProblema:\n' : russian ? '\n\nЗадача:\n' : japanese ? '\n\n【問題】\n' : '\n\n【检测题目】\n') + input.question + (italian ? '\n\nFornisci la risposta.' : russian ? '\n\nДайте ответ.' : japanese ? '\n\n回答してください。' : '\n\n请作答。');
        const started = Date.now();
        const signal = AbortSignal.any([stopSignal, AbortSignal.timeout(120000)]);
        const result = await auditRequest(p, key, [{ role: 'user', content: requestPrompt }], input.maxTokens, signal, providerFetch, system);
        signal.throwIfAborted();
        const answer = (result.reply || []).map(item => {
          if (typeof item.content === 'string') return item.content;
          if (Array.isArray(item.content)) return item.content.filter(block => ['text', 'output_text'].includes(block.type)).map(block => block.text || '').join('');
          if (Array.isArray(item.parts)) return item.parts.filter(part => part.text && !part.thought).map(part => part.text).join('');
          return '';
        }).join('\n').trim();
        const grade = result.truncated
          ? { status: 'review', reason: '模型输出被截断，需提高输出上限后重新检测。' }
          : gradeAnswer(answer, input.expected, input.mode);
        sample = { providerId: p.id, providerName: p.name, model: p.model, createdAt: toBeijingISO(), elapsedMs: Date.now() - started, usage: redactUsage(result.usage, key), answer: answer.slice(0, 30000), grade };
      } catch (e) {
        if (stopSignal.aborted) return false;
        succeeded = false;
        sample = { providerId: p.id, providerName: p.name, model: p.model, createdAt: toBeijingISO(), error: safeError(e, key), grade: { status: 'error', reason: safeError(e, key) } };
      }
      await onSample(sample);
      return succeeded;
    }));
    const failed = outcomes.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    return outcomes.map(result => result.value);
  }
  async function runProbeProvider(p, input, runDir, signal, event) {
    const startedAt = toBeijingISO(), started = Date.now();
    const steps = {};
    for (const suite of input.suites) steps[suite] = { status: 'skipped' };
    let key = '', target = null, match = null, fatalError = null;
    try {
      key = await unseal(p.encryptedKey);
      target = probeTarget(p);
      event({ type: 'provider_start', providerId: p.id, providerName: p.name, model: p.model, protocol: target.protocol, baseUrl: target.baseUrl });
      try {
        match = await probeTools.resolveModel({ provider: p, key, manualModel: config.probeModelMap[p.id] || '', signal });
      } catch (e) {
        if (signal.aborted) throw e;
        event({ type: 'match_error', providerId: p.id, error: safeError(e, key) });
      }
      event({ type: 'match', providerId: p.id, match });
      for (const suite of input.suites) {
        if (signal.aborted) throw Object.assign(new Error('检测已停止。'), { name: 'AbortError' });
        event({ type: 'step_start', providerId: p.id, step: suite, label: SUITE_LABELS[suite] });
        const at = Date.now();
        steps[suite] = { status: 'running' };
        try {
          const outcome = await probeTools.runStep({
            step: suite, provider: p, key, target,
            reportDir: path.join(runDir, String(p.id).replace(/[^a-zA-Z0-9_-]/g, '_'), suite),
            options: { tokenizer: input.tokenizer, iqLevel: input.iqLevel }, signal
          });
          steps[suite] = { status: 'ok', elapsedMs: Date.now() - at, summary: outcome.summary, artifacts: outcome.artifacts || [] };
          event({ type: 'step_result', providerId: p.id, step: suite, elapsedMs: Date.now() - at, summary: outcome.summary, artifacts: outcome.artifacts || [] });
        } catch (e) {
          if (signal.aborted) throw e;
          const message = safeError(e, key);
          steps[suite] = { status: 'error', elapsedMs: Date.now() - at, error: message };
          event({ type: 'step_error', providerId: p.id, step: suite, elapsedMs: Date.now() - at, error: message });
        }
      }
    } catch (e) {
      if (signal.aborted) return null;
      fatalError = safeError(e, key);
      for (const suite of input.suites) if (steps[suite].status === 'skipped' || steps[suite].status === 'running') steps[suite] = { status: 'error', error: fatalError };
    }
    const result = {
      providerId: p.id, providerName: p.name, model: p.model,
      protocol: target?.protocol || p.type, baseUrl: target?.baseUrl || p.baseUrl,
      match: match ? { ...match } : null,
      startedAt, finishedAt: toBeijingISO(), elapsedMs: Date.now() - started,
      steps,
      verdict: overallVerdict(steps, match)
    };
    if (fatalError) result.error = fatalError;
    event({ type: 'provider_done', providerId: p.id, result });
    return result;
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), display-capture=(), usb=()');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', CSP);
    const expectedHost = '127.0.0.1:' + server.address().port;
    if (req.headers.host !== expectedHost) return send(res, 403, { error: '仅允许本机访问。' });
    const origin = 'http://' + expectedHost;
    if ((req.headers.origin && req.headers.origin !== origin) || req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, { error: '不接受其他网页的请求。' });
    const url = new URL(req.url, origin);
    if (req.method !== 'GET' && (req.method !== 'POST' || req.headers['x-local-token'] !== token)) return send(res, 403, { error: '页面凭证已失效，请刷新。' });
    if (stopping) return send(res, 503, { error: '后台服务正在退出。' });
    try {
      if (req.method === 'POST' && url.pathname === '/api/service/stop') {
        await body(req);
        res.once('finish', () => { setImmediate(() => { void shutdown(); }); });
        return send(res, 202, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/api/state') return send(res, 200, { appId: 'html-studio', processId: process.pid, capabilities: { batchGeneration: true, generationProgress: true, cacheAudit: true, degradationCheck: true, degradationBackground: true, probeCheck: true, probeUpdate: true, serviceShutdown: true }, busy, auditBusy, degradationBusy, probeBusy, probeModelMap: config.probeModelMap, token, providers: config.providers.map(publicProvider), tags: config.tags, selectedProviderId: config.selectedProviderId, outputDir: config.outputDir, network: config.network, reasoningLevel: config.reasoningLevel, degradationRecordLimit: config.degradationRecordLimit, degradationBackgroundEnabled: config.degradationBackgroundEnabled, degradationPlan: degradationRunner.snapshot(), presets: PRESETS, history: history.map(publicRecord) });
      if (req.method === 'GET' && url.pathname === '/api/generation-runs') return send(res, 200, { runs: generationRuns });
      if (req.method === 'GET' && url.pathname === '/api/network') return send(res, 200, { network: config.network, system: await systemProxyStatus(options.readSystemProxy) });
      if (req.method === 'POST' && url.pathname === '/api/provider') {
        const input = await body(req);
        return await locked(async () => {
          const old = input.id ? provider(input.id) : null;
          const p = { id: old?.id || randomUUID(), name: String(input.name || '').trim(), type: input.type, baseUrl: String(input.baseUrl || '').trim().replace(/\/+$/, ''), model: String(input.model || '').trim(), maxTokens: Number(input.maxTokens ?? old?.maxTokens ?? 64000), tokenParameter: input.tokenParameter || old?.tokenParameter || 'max_tokens', encryptedKey: old?.encryptedKey || '' };
          const tagIds = input.tagIds === undefined ? old?.tagIds || [] : input.tagIds;
          if (!Array.isArray(tagIds) || tagIds.some(id => typeof id !== 'string' || !config.tags.some(tag => tag.id === id))) throw new Error('请选择有效的供应商标签。');
          p.tagIds = [...new Set(tagIds)];
          validateProvider(p);
          if (typeof input.apiKey === 'string' && input.apiKey.trim()) p.encryptedKey = await seal(input.apiKey.trim());
          if (!p.encryptedKey) throw new Error('请填写 API 密钥。');
          const providers = config.providers.filter(x => x.id !== p.id); providers.push(p);
          await persistConfig({ ...config, providers, selectedProviderId: config.selectedProviderId || p.id });
          send(res, 200, { provider: publicProvider(p), selectedProviderId: config.selectedProviderId });
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/tag') {
        const input = await body(req);
        return await locked(async () => {
          const old = input.id ? config.tags.find(tag => tag.id === input.id) : null;
          if (input.id && !old) throw new Error('标签不存在，请刷新后重试。');
          const name = typeof input.name === 'string' ? input.name.trim() : '';
          if (!name || name.length > 50) throw new Error('标签名称需为 1–50 个字符。');
          if (config.tags.some(tag => tag.id !== old?.id && tag.name.toLowerCase() === name.toLowerCase())) throw new Error('标签名称已存在。');
          const tag = { id: old?.id || randomUUID(), name };
          const tags = old ? config.tags.map(item => item.id === old.id ? tag : item) : [...config.tags, tag];
          await persistConfig({ ...config, tags });
          send(res, 200, { tag });
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/tag/delete') {
        const input = await body(req);
        return await locked(async () => {
          if (!config.tags.some(tag => tag.id === input.id)) throw new Error('标签不存在，请刷新后重试。');
          const tags = config.tags.filter(tag => tag.id !== input.id);
          const providers = config.providers.map(p => ({ ...p, tagIds: (p.tagIds || []).filter(id => id !== input.id) }));
          await persistConfig({ ...config, tags, providers });
          send(res, 200, { ok: true });
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/provider/delete') {
        const input = await body(req);
        return await locked(async () => {
          provider(input.id);
          const providers = config.providers.filter(x => x.id !== input.id);
          await persistConfig({ ...config, providers, selectedProviderId: config.selectedProviderId === input.id ? providers[0]?.id || '' : config.selectedProviderId });
          send(res, 200, { ok: true });
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/settings') {
        const input = await body(req);
        return await locked(async () => {
          const next = { ...config };
          if ('selectedProviderId' in input) { provider(input.selectedProviderId); next.selectedProviderId = input.selectedProviderId; }
          if ('network' in input) {
            if (busy || auditBusy || degradationBusy || probeBusy) throw new Error('请先停止当前任务，再更改代理设置。');
            next.network = normalizeNetwork(input.network);
          }
          if ('reasoningLevel' in input) {
            if (!['low', 'medium', 'high', 'xhigh', 'max'].includes(input.reasoningLevel)) throw new Error('推理等级无效。');
            next.reasoningLevel = input.reasoningLevel;
          }
          if ('degradationBackgroundEnabled' in input) {
            if (typeof input.degradationBackgroundEnabled !== 'boolean') throw new Error('后台运行设置需为开启或关闭。');
            if (degradationBusy && input.degradationBackgroundEnabled !== config.degradationBackgroundEnabled) throw new Error('请先停止检测计划，再修改后台运行设置。');
            next.degradationBackgroundEnabled = input.degradationBackgroundEnabled;
          }
          if ('degradationRecordLimit' in input) {
            if (!Number.isSafeInteger(input.degradationRecordLimit) || input.degradationRecordLimit < 1) throw new Error('检测记录保留数量需为有效的正整数。');
            next.degradationRecordLimit = input.degradationRecordLimit;
          }
          if ('outputDir' in input) {
            if (typeof input.outputDir !== 'string' || !path.isAbsolute(input.outputDir.trim())) throw new Error('请填写完整的本地文件夹路径。');
            next.outputDir = path.resolve(input.outputDir.trim());
            await fs.mkdir(next.outputDir, { recursive: true });
            const probe = path.join(next.outputDir, '.' + randomUUID() + '.write-test');
            await fs.writeFile(probe, '', { flag: 'wx' }); await fs.unlink(probe);
          }
          await persistConfig(next);
          if (degradationRecords.length > config.degradationRecordLimit) {
            const records = degradationRecords.slice(0, config.degradationRecordLimit);
            await atomic(degradationRecordsFile, records); degradationRecords = records; degradationRecordsRevision = randomUUID();
          }
          send(res, 200, { outputDir: config.outputDir, selectedProviderId: config.selectedProviderId, network: config.network, reasoningLevel: config.reasoningLevel, degradationRecordLimit: config.degradationRecordLimit, degradationBackgroundEnabled: config.degradationBackgroundEnabled });
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/browse') {
        await body(req);
        if (browseBusy) throw new Error('文件夹选择窗口已打开。');
        browseBusy = true;
        try {
          const selected = await runPS("Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description='选择 HTML 结果存放文件夹'; if($d.ShowDialog() -eq 'OK'){[Console]::Out.Write($d.SelectedPath)}; $d.Dispose()");
          return send(res, 200, { path: selected });
        } finally { browseBusy = false; }
      }
      if (req.method === 'POST' && url.pathname === '/api/models') {
        const input = await body(req);
        const saved = input.id ? provider(input.id) : null;
        const p = { type: input.type ?? saved?.type, baseUrl: String(input.baseUrl ?? saved?.baseUrl ?? '').trim().replace(/\/+$/, ''), name: '模型列表', model: 'models', maxTokens: 64000 };
        validateProvider(p);
        const key = typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : saved ? await unseal(saved.encryptedKey) : '';
        if (!key) throw new Error('请先填写 API 密钥，再获取模型列表。');
        if (key.length > 4096) throw new Error('API 密钥过长。');
        try { return send(res, 200, { models: await listModels(p, key, AbortSignal.timeout(30000), providerFetch) }); }
        catch (e) { throw new Error(safeError(e, key)); }
      }
      if (req.method === 'GET' && url.pathname === '/api/degradation-plan') {
        return send(res, 200, { plan: degradationRunner.snapshot(), recordsRevision: degradationRecordsRevision, ...(url.searchParams.get('recordsRevision') === degradationRecordsRevision ? {} : { records: degradationRecords }) });
      }
      if (req.method === 'POST' && url.pathname === '/api/degradation-records/clear') {
        await body(req);
        return await locked(async () => {
          await atomic(degradationRecordsFile, []); degradationRecords = []; degradationRecordsRevision = randomUUID();
          send(res, 200, { ok: true });
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/degradation-plan/stop') {
        await body(req);
        return send(res, 200, { plan: await degradationRunner.stop() });
      }
      if (req.method === 'GET' && url.pathname === '/api/probe/status') {
        return send(res, 200, { tools: await probeTools.info(), busy: probeBusy, modelMap: config.probeModelMap });
      }
      if (req.method === 'POST' && url.pathname === '/api/probe/update') {
        await body(req);
        if (busy || auditBusy || degradationBusy || probeBusy) return send(res, 409, { error: '已有任务正在运行，请等待完成或先停止。' });
        probeBusy = true;
        try { return send(res, 200, { tools: await probeTools.update() }); }
        finally { probeBusy = false; }
      }
      if (req.method === 'POST' && url.pathname === '/api/probe/mapping') {
        const input = await body(req);
        const target = provider(input.providerId);
        const modelId = typeof input.modelId === 'string' ? input.modelId.trim() : '';
        if (modelId.length > 200) throw new Error('官方模型 ID 最多 200 个字符。');
        await locked(async () => {
          const probeModelMap = { ...(config.probeModelMap || {}) };
          if (modelId) probeModelMap[target.id] = modelId; else delete probeModelMap[target.id];
          await persistConfig({ ...config, probeModelMap });
        });
        return send(res, 200, { modelMap: config.probeModelMap });
      }
      if (req.method === 'POST' && url.pathname === '/api/probe/resolve') {
        const input = await body(req);
        const ids = Array.isArray(input.providerIds) && input.providerIds.length ? [...new Set(input.providerIds)] : config.providers.map(p => p.id);
        if (ids.length > 20 || ids.some(id => typeof id !== 'string')) throw new Error('请选择 1–20 个供应商。');
        const chosen = ids.map(id => provider(id));
        const providers = await Promise.all(chosen.map(async p => {
          let key = '';
          try {
            key = p.encryptedKey ? await unseal(p.encryptedKey) : '';
            const match = await probeTools.resolveModel({ provider: p, key, manualModel: config.probeModelMap[p.id] || '' });
            return { providerId: p.id, providerName: p.name, model: p.model, ...match };
          } catch (e) {
            return { providerId: p.id, providerName: p.name, model: p.model, error: safeError(e, key) };
          }
        }));
        return send(res, 200, { providers, tools: await probeTools.info().catch(() => null) });
      }
      if (req.method === 'POST' && url.pathname === '/api/probe/check') {
        if (busy || auditBusy || degradationBusy || probeBusy) return send(res, 409, { error: '已有任务正在运行，请等待完成或先停止。' });
        const input = validateProbeRequest(await body(req));
        const providers = input.providerIds.map(id => ({ ...provider(id), reasoningLevel: config.reasoningLevel }));
        if (providers.some(p => !p.encryptedKey)) throw new Error('所选供应商缺少 API 密钥。');
        probeBusy = true;
        const controller = new AbortController(); activeControllers.add(controller);
        const close = () => controller.abort(); res.on('close', close);
        const event = value => { if (!res.destroyed) res.write(JSON.stringify(value) + '\n'); };
        const runId = randomUUID();
        const runDir = path.join(dataDir, 'probe-runs', new Date().toISOString().replace(/[:.]/g, '-') + '-' + runId.slice(0, 8));
        try {
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
          event({ type: 'start', runId, suites: input.suites, iqLevel: input.iqLevel, tokenizer: input.tokenizer, providers: providers.map(p => ({ id: p.id, name: p.name, model: p.model })) });
          const results = new Array(providers.length).fill(null);
          let cursor = 0;
          const workers = Math.max(1, Math.min(input.concurrency, providers.length));
          await Promise.all(Array.from({ length: workers }, async () => {
            while (!controller.signal.aborted) {
              const index = cursor++;
              if (index >= providers.length) break;
              results[index] = await runProbeProvider(providers[index], input, runDir, controller.signal, event);
            }
          }));
          if (!controller.signal.aborted) event({ type: 'done', succeeded: results.filter(Boolean).length, failed: results.filter(r => r && r.verdict?.level === 'fail').length, runDir });
        } finally {
          activeControllers.delete(controller); res.off('close', close); probeBusy = false;
          if (!res.writableEnded) res.end();
        }
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/degradation-plan') {
        const input = validateCheck(await body(req));
        if (!config.degradationBackgroundEnabled) throw new Error('请先在设置中开启降智检测后台运行。');
        if (busy || auditBusy || degradationBusy || probeBusy) return send(res, 409, { error: '已有任务正在运行，请等待完成或先停止。' });
        const providers = input.providerIds.map(id => ({ ...provider(id), reasoningLevel: config.reasoningLevel }));
        if (providers.some(p => !p.encryptedKey)) throw new Error('所选供应商缺少 API 密钥。');
        return send(res, 202, { plan: degradationRunner.start(input, providers) });
      }
      if (req.method === 'POST' && url.pathname === '/api/degradation-check') {
        if (busy || auditBusy || degradationBusy || probeBusy) return send(res, 409, { error: '已有任务正在运行，请等待完成或先停止。' });
        const input = validateCheck(await body(req));
        const providers = input.providerIds.map(id => ({ ...provider(id), reasoningLevel: config.reasoningLevel }));
        if (providers.some(p => !p.encryptedKey)) throw new Error('所选供应商缺少 API 密钥。');
        if (busy || auditBusy || degradationBusy || probeBusy) return send(res, 409, { error: '已有任务正在运行，请等待完成或先停止。' });
        degradationBusy = true;
        const controller = new AbortController(); activeControllers.add(controller);
        const close = () => controller.abort(); res.on('close', close);
        const event = value => { if (!res.destroyed) res.write(JSON.stringify(value) + '\n'); };
        try {
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
          event({ type: 'start', providers: providers.map(p => ({ id: p.id, name: p.name, model: p.model })), question: input.questionName, mode: input.mode });
          const outcomes = await checkDegradationRound(input, providers, controller.signal, sample => event({ type: 'result', sample }));
          if (!controller.signal.aborted) event({ type: 'done', succeeded: outcomes.filter(Boolean).length, failed: outcomes.filter(ok => !ok).length });
        } finally { activeControllers.delete(controller); res.off('close', close); degradationBusy = false; if (!res.writableEnded) res.end(); }
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/cache-audit/runs') {
        const id = url.searchParams.get('id');
        if (!id) return send(res, 200, { runs: await auditLogs.list() });
        const run = await auditLogs.get(id), format = url.searchParams.get('format');
        if (format && !['csv', 'json'].includes(format)) throw new Error('请选择 CSV 或 JSON 格式。');
        if (!format) return send(res, 200, { run });
        res.writeHead(200, { 'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
          'Content-Disposition': 'attachment; filename="cache-audit-' + run.id + '.' + format + '"' });
        return res.end(format === 'csv' ? auditRunCSV(run) : JSON.stringify(run, null, 2));
      }
      if (req.method === 'POST' && url.pathname === '/api/cache-audit') {
        if (busy || auditBusy || degradationBusy || probeBusy) return send(res, 409, { error: '已有任务正在运行，请等待完成或先停止。' });
        const input = validateAudit(await body(req));
        const providers = input.providerIds.map(id => ({ ...provider(id), reasoningLevel: config.reasoningLevel }));
        if (busy || auditBusy || degradationBusy || probeBusy) return send(res, 409, { error: '已有任务正在运行，请等待完成或先停止。' });
        auditBusy = true;
        let finishAudit; auditFinished = new Promise(resolve => { finishAudit = resolve; });
        const controller = new AbortController(); activeControllers.add(controller);
        const close = () => controller.abort(); res.on('close', close);
        let logRun, logFailure = null, completed = false;
        const event = async value => {
          if (logFailure) throw logFailure;
          let saved;
          try { saved = await auditLogs.append(logRun.id, value); }
          catch (e) { logFailure = e; controller.abort(); throw e; }
          if (!res.destroyed) res.write(JSON.stringify(saved) + '\n');
        };
        try {
          logRun = await auditLogs.create(input, providers, config.reasoningLevel);
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
          await event({ type: 'start', providers: providers.map(p => ({ id: p.id, name: p.name, model: p.model })), rounds: input.rounds });
          await Promise.allSettled(providers.map(async p => {
            if (controller.signal.aborted) return;
            const prefix = auditPrefix(randomUUID(), input), samples = [], conversation = [];
            let key = '';
            try {
              key = await unseal(p.encryptedKey);
              for (let round = 1; round <= input.rounds; round++) {
                controller.signal.throwIfAborted();
                conversation.push({ role: 'user', content: round === 1 ? prefix : auditFollowup(round, input.appendLength) });
                await event({ type: 'round_start', providerId: p.id, round });
                const started = Date.now();
                let sample;
                try {
                  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]);
                  const result = await auditRequest(p, key, conversation, input.maxTokens, signal, providerFetch);
                  signal.throwIfAborted();
                  sample = { round, elapsedMs: Date.now() - started, usage: redactUsage(result.usage, key), requestBytes: result.requestBytes, messageCount: result.messageCount };
                  if (result.reply) conversation.push(...result.reply);
                  else sample.continuationError = '供应商未返回可续接的回复，请提高输出上限后重试。';
                } catch (e) {
                  if (controller.signal.aborted) throw e;
                  sample = { round, elapsedMs: Date.now() - started, error: safeError(e, key) };
                }
                samples.push(sample);
                await event({ type: 'sample', providerId: p.id, sample, summary: summarizeSamples(samples) });
                if (sample.error || sample.continuationError) break;
                if (round < input.rounds && input.intervalMs) await delay(input.intervalMs, undefined, { signal: controller.signal });
              }
              await event({ type: 'provider_done', providerId: p.id, summary: summarizeSamples(samples) });
            } catch (e) {
              if (controller.signal.aborted) return;
              await event({ type: 'provider_error', providerId: p.id, error: safeError(e, key) });
            }
          }));
          if (logFailure) throw logFailure;
          if (!controller.signal.aborted) { await event({ type: 'done' }); completed = true; }
        } catch (e) {
          if (!res.headersSent) throw e;
          if (!res.destroyed) res.write(JSON.stringify({ type: 'log_error', error: safeError(e), at: toBeijingISO(), runId: logRun?.id }) + '\n');
        } finally {
          try {
            if (logRun && !completed && !logFailure) await event({ type: 'stopped' });
          } finally {
            activeControllers.delete(controller); res.off('close', close); auditBusy = false; finishAudit(); if (!res.writableEnded) res.end();
          }
        }
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/generate') {
        if (auditBusy || degradationBusy || probeBusy) return send(res, 409, { error: '已有任务正在运行，请等待完成或先停止。' });
        if (busy) return send(res, 409, { error: '已有生成任务，请等待完成或先停止。' });
        const input = await body(req), batch = 'providerIds' in input, preset = findPreset(input.presetId);
        if (batch && (!Array.isArray(input.providerIds) || !input.providerIds.length || input.providerIds.some(id => typeof id !== 'string'))) throw new Error('请至少选择一家供应商。');
        const ids = batch ? [...new Set(input.providerIds)] : [input.providerId];
        const providers = ids.map(id => ({ ...provider(id), reasoningLevel: config.reasoningLevel }));
        if (busy || auditBusy || degradationBusy || probeBusy) return send(res, 409, { error: '已有任务正在运行，请等待完成或先停止。' });
        if (typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 30000) throw new Error('请输入需求，最多 30000 个字符。');
        busy = true;
        let finishGeneration; generationFinished = new Promise(resolve => { finishGeneration = resolve; });
        const controller = new AbortController(); activeControllers.add(controller);
        const close = () => controller.abort(); res.on('close', close);
        const event = value => { if (!res.destroyed) res.write(JSON.stringify(value) + '\n'); };
        const run = { id: randomUUID(), startedAt: new Date().toISOString(), finishedAt: null, tasks: providers.map(p => ({ providerId: p.id, providerName: p.name, model: p.model, phase: 'connecting' })) };
        generationRuns = [run, ...generationRuns].slice(0, 20);
        let logWrite = null, logWarningSent = false;
        const persistRun = () => {
          if (logWrite) return logWrite;
          logWrite = locked(() => atomic(generationRunsFile, structuredClone(generationRuns))).catch(() => {
            if (!logWarningSent) { logWarningSent = true; event({ type: 'warning', error: '生成状态记录写入失败，请检查本机数据目录。' }); }
          }).finally(() => { logWrite = null; });
          return logWrite;
        };
        let logTimer;
        try {
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
          res.flushHeaders();
          await persistRun(); logTimer = setInterval(() => { void persistRun(); }, 2000);
          const outcomes = await Promise.all(providers.map(async p => {
            const taskController = new AbortController();
            const totalMs = options.generationLimits?.totalTimeoutMs ?? 15 * 60 * 1000;
            const timer = setTimeout(() => taskController.abort(new Error('生成超过 ' + Math.round(totalMs / 60000) + ' 分钟，已停止等待。已收到的代码已保留。')), totalMs);
            const signal = AbortSignal.any([controller.signal, taskController.signal]);
            const task = run.tasks.find(task => task.providerId === p.id);
            const emit = value => event({ ...value, providerId: p.id });
            const updateProgress = progress => { Object.assign(task, progress); emit({ type: 'progress', progress }); };
            let key = '', tooLarge = false, responseMetrics = null;
            try {
              key = await unseal(p.encryptedKey, signal);
              signal.throwIfAborted();
              emit({ type: 'start', provider: p.name, model: p.model });
              let code = '', bytes = 0;
              await generate(p, key, input.prompt.trim(), signal, chunk => {
                bytes += Buffer.byteLength(chunk);
                if (bytes > MAX_CODE) { tooLarge = true; taskController.abort(); throw new Error('生成内容超过 8 MB，已停止。'); }
                code += chunk;
                emit({ type: 'delta', text: chunk });
              }, providerFetch, { ...options.generationLimits, onProgress: updateProgress, onMetrics: metrics => { responseMetrics = metrics; emit({ type: 'metrics', metrics }); } });
              signal.throwIfAborted();
              const html = cleanHTML(code);
              const record = await saveResult(html, input.prompt.trim(), p, null, preset, signal, responseMetrics);
              Object.assign(task, { phase: 'done', finishedAt: new Date().toISOString(), elapsedMs: Date.now() - Date.parse(task.startedAt || run.startedAt) });
              emit({ type: 'done', code: html, record, progress: { ...task } });
              return true;
            } catch (e) {
              const error = tooLarge ? '生成内容超过 8 MB，已停止。' : taskController.signal.aborted ? safeError(taskController.signal.reason, key) : signal.aborted ? '生成已停止。已收到的代码仍保留在编辑区。' : safeError(e, key);
              Object.assign(task, { lastPhase: task.lastPhase || task.phase, phase: controller.signal.aborted ? 'stopped' : 'error', finishedAt: new Date().toISOString(), elapsedMs: Date.now() - Date.parse(task.startedAt || run.startedAt), error });
              emit({ type: 'error', error, progress: { ...task } });
              return false;
            } finally { clearTimeout(timer); }
          }));
          if (batch) event({ type: 'batch_done', total: providers.length, succeeded: outcomes.filter(Boolean).length, failed: outcomes.filter(ok => !ok).length });
        } finally {
          clearInterval(logTimer); run.finishedAt = new Date().toISOString();
          activeControllers.delete(controller); res.off('close', close); busy = false;
          if (logWrite) await logWrite; await persistRun();
          if (!res.writableEnded) res.end(); finishGeneration();
        }
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/history/delete') {
        const input = await body(req);
        if (!Array.isArray(input.ids) || !input.ids.length || input.ids.some(id => typeof id !== 'string' || !id.trim())) throw new Error('请选择要删除的历史记录。');
        const ids = new Set(input.ids);
        return await locked(async () => {
          const deletedIds = history.filter(record => ids.has(record.id)).map(record => record.id);
          const next = history.filter(record => !ids.has(record.id));
          if (deletedIds.length) {
            const generationCounters = { ...config.generationCounters };
            for (const record of history.filter(record => ids.has(record.id))) {
              const p = record.providerId ? { id: record.providerId, name: record.providerName, model: record.model }
                : config.providers.find(p => p.name === record.providerName && p.model === record.model) || { name: record.providerName, model: record.model };
              const key = generationKey(p);
              generationCounters[key] = Math.max(generationCounters[key] || 0, nextGenerationNumber(history, p) - 1);
            }
            await persistConfig({ ...config, generationCounters });
            await atomic(historyFile, next); history = next;
          }
          send(res, 200, { deletedIds, history: history.map(publicRecord) });
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/save') {
        const input = await body(req);
        if (typeof input.code !== 'string' || Buffer.byteLength(input.code) > MAX_CODE) throw new Error('代码为空或超过 8 MB。');
        const code = cleanHTML(input.code);
        const parent = history.find(x => x.id === input.parentId);
        const preset = parent?.presetName ? { id: parent.presetId, name: parent.presetName } : findPreset(input.presetId);
        const p = parent
          ? { id: parent.providerId || config.providers.find(p => p.name === parent.providerName && p.model === parent.model)?.id, name: parent.providerName, model: parent.model }
          : input.providerId ? provider(input.providerId) : config.providers.find(p => p.id === config.selectedProviderId);
        const record = await saveResult(code, String(input.prompt || parent?.prompt || '').slice(0, 30000), p, parent?.id || null, preset);
        return send(res, 200, { code, record });
      }
      if (req.method === 'GET' && (url.pathname === '/api/result' || url.pathname === '/api/download')) {
        const r = history.find(x => x.id === url.searchParams.get('id'));
        if (!r) return send(res, 404, { error: '找不到这条生成记录。' });
        let code;
        try { code = await fs.readFile(r.path, 'utf8'); } catch { return send(res, 404, { error: '文件已移动或无法读取：' + r.path }); }
        if (url.pathname === '/api/result') return send(res, 200, { code, record: publicRecord(r) });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Disposition': "attachment; filename=\"result.html\"; filename*=UTF-8''" + encodeURIComponent(r.filename), 'Content-Security-Policy': "sandbox; default-src 'none'" });
        res.end(code); return;
      }
      if (req.method === 'POST' && url.pathname === '/api/preview') {
        const input = await body(req);
        if (typeof input.code !== 'string' || Buffer.byteLength(input.code) > MAX_CODE) throw new Error('预览代码为空或超过 8 MB。');
        const id = randomUUID();
        previews.set(id, { code: input.code, createdAt: Date.now() });
        while (previews.size > 8) previews.delete(previews.keys().next().value);
        return send(res, 200, { url: '/preview/' + id });
      }
      if (req.method === 'GET' && url.pathname.startsWith('/preview/')) {
        const preview = previews.get(url.pathname.slice(9));
        if (!preview || Date.now() - preview.createdAt > 30 * 60 * 1000) return send(res, 404, { error: '预览已过期，请刷新预览。' });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'" });
        res.end(preview.code); return;
      }
      const asset = publicFiles.get(url.pathname);
      if (req.method === 'GET' && asset) {
        res.writeHead(200, { 'Content-Type': asset.mime + '; charset=utf-8' });
        res.end(asset.content); return;
      }
      send(res, 404, { error: '找不到此页面。' });
    } catch (e) { if (!res.headersSent) send(res, 400, { error: safeError(e) }); else res.end(); }
  });
  function shutdown() {
    if (shutdownTask) return shutdownTask;
    stopping = true;
    serviceController.abort();
    for (const controller of activeControllers) controller.abort();
    shutdownTask = (async () => {
      await degradationRunner.stop();
      await auditFinished;
      await generationFinished;
      await pending;
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    })();
    return shutdownTask;
  }
  server.on('close', () => { void degradationRunner.stop(); });
  server.requestTimeout = 0;
  return { server, token, shutdown, async listen(port = 0) {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
    try { await auditLogs.recover(); }
    catch (e) { await new Promise(resolve => server.close(resolve)); throw e; }
    return 'http://127.0.0.1:' + server.address().port;
  } };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = await createApp();
  let url;
  try { url = await app.listen(Number(process.env.PORT || 3210)); }
  catch (e) {
    if (e.code !== 'EADDRINUSE') throw e;
    const target = 'http://127.0.0.1:' + Number(process.env.PORT || 3210);
    try {
      const state = await fetch(target + '/api/state', { signal: AbortSignal.timeout(2000) }).then(r => r.json());
      if (state.appId !== 'html-studio' || !state.token || !Array.isArray(state.providers) || !state.outputDir) throw new Error();
      url = target;
    } catch { console.error('端口已被其他程序占用，请换一个 PORT 后启动。'); process.exit(1); }
  }
  console.log('HTML Studio：' + url);
  if (app.server.listening && process.platform === 'win32' && process.env.HTML_STUDIO_NO_TRAY !== '1') {
    const tray = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'lib', 'studio-tray.ps1'), '-ServerProcessId', String(process.pid), '-Port', String(app.server.address().port)], { windowsHide: true, stdio: 'ignore' });
    tray.on('error', e => { console.error('系统托盘启动失败：' + e.message); }); tray.unref();
  }
  if (process.argv.includes('--open')) {
    const browser = spawn('cmd.exe', ['/c', 'start', '', url], { windowsHide: true, stdio: 'ignore' }); browser.on('error', () => {}); browser.unref();
  }
  if (!app.server.listening) process.exit(0);
}
