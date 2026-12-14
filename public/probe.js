import { toBeijingISO, formatBeijingTime } from './beijing-time.js';

(() => {
const $ = id => document.getElementById(id);
const key = 'html-studio-probe-records';
const run = { active: false, updating: false, controller: null, runs: [], live: null, matches: {}, tools: null, modelMap: {} };
const MATCH_LABELS = { auto: '自动匹配', normalized: '清洗后匹配', 'provider-list': '供应商模型列表', bank: '指纹库', manual: '手动指定', none: '未匹配' };
const STEP_LABELS = { fingerprint: '随机数指纹', identity: '身份与能力探针', downgrade: '降智检测' };
function esc(s) { const d = document.createElement('div'); d.textContent = String(s ?? ''); return d.innerHTML; }
function providers() { return window.studioState?.providers || []; }
function token() { return window.studioState?.token || ''; }
function pct(v) { return v == null ? '—' : (Math.round(v * 1000) / 10) + '%'; }
function num(v, digits = 2) { return v == null ? '—' : Number(v).toFixed(digits); }
function selected() { return [...$('probe-provider-list').querySelectorAll('input:checked')].map(x => x.value); }
function badge(verdict) { const level = verdict?.level || 'warn'; return '<span class="probe-badge ' + esc(level) + '">' + esc(verdict?.label || '未完成') + '</span>'; }

function updateSelection() {
  const total = $('probe-provider-list').querySelectorAll('input').length, count = selected().length;
  $('probe-selection-count').textContent = '已选 ' + count + ' 家';
  $('probe-select-all').textContent = total > 0 && count === total ? '取消全选' : '全选';
  $('probe-select-all').disabled = !total || run.active;
}
function renderProviders() {
  const list = $('probe-provider-list'), chosen = new Set([...list.querySelectorAll('input:checked')].map(x => x.value));
  list.replaceChildren();
  if (!providers().length) { list.textContent = '请先在“管理”中添加供应商。'; updateSelection(); return; }
  for (const p of providers()) {
    const label = document.createElement('label'); label.className = 'batch-provider-option';
    const match = run.matches[p.id];
    const matched = match?.matchedModel && match.matchedModel !== p.model ? ' → ' + match.matchedModel : '';
    label.innerHTML = '<input type="checkbox" value="' + esc(p.id) + '" ' + (chosen.has(p.id) ? 'checked' : '') + '><span><strong>' + esc(p.name) + '</strong><small>' + esc(p.model + matched) + (p.hasKey ? '' : ' · 缺少密钥') + '</small></span>';
    list.append(label);
  }
  updateSelection();
}
function renderMatches() {
  const host = $('probe-match-list'), chosen = selected();
  const list = providers().filter(p => !chosen.length || chosen.includes(p.id));
  if (!list.length) { host.innerHTML = '<p class="field-meta">请先选择供应商。</p>'; return; }
  host.innerHTML = list.map(p => {
    const m = run.matches[p.id];
    const mapValue = (window.studioState?.probeModelMap || run.modelMap || {})[p.id] || '';
    let line;
    if (!m) line = '<span class="field-meta">尚未匹配</span>';
    else if (m.error) line = '<span class="probe-error">' + esc(m.error) + '</span>';
    else if (m.matchedModel) line = '<strong>' + esc(m.matchedModel) + '</strong>' + (m.matchedLabel ? '（' + esc(m.matchedLabel) + '）' : '') + ' · ' + esc(MATCH_LABELS[m.matchedBy] || m.matchedBy) + (m.listedByProvider ? ' · 供应商模型列表已列出' : '');
    else line = '未匹配到官方模型表';
    return '<div class="probe-match-row" data-provider-id="' + esc(p.id) + '"><div><strong>' + esc(p.name) + '</strong><small>' + esc(p.model) + '</small></div><div class="probe-match-result">' + line + '</div><div class="probe-match-manual"><input type="text" value="' + esc(mapValue) + '" maxlength="200" placeholder="官方模型 ID（手动指定）" aria-label="' + esc(p.name) + ' 官方模型 ID" data-manual-input="' + esc(p.id) + '"><button type="button" class="text-button" data-save-mapping="' + esc(p.id) + '">保存</button></div></div>';
  }).join('');
}
function renderTools() {
  const host = $('probe-tools-status'), t = run.tools;
  if (!t) { host.textContent = '正在读取模型库信息…'; return; }
  if (!t.installed) { host.textContent = '模型库尚未下载：首次匹配或检测时会自动下载。'; return; }
  const parts = [];
  if (t.ccfp) parts.push('ccfingerprint ' + (t.ccfp.version || '') + '（身份表 ' + (t.ccfp.dataset || '—') + ' · ' + (t.ccfp.models ?? '—') + ' 个模型）');
  if (t.lmfpd) parts.push('dubias ' + (t.lmfpd.version || '') + '（指纹库 ' + (t.lmfpd.bankModels ?? '—') + ' 个模型）');
  host.textContent = '模型库：' + (parts.join(' · ') || '已安装');
}
function aggregate(results) {
  let level = 'pass';
  for (const r of results) { const v = r.verdict?.level || 'warn'; if (v === 'fail') level = 'fail'; else if (v === 'warn' && level === 'pass') level = 'warn'; }
  return level;
}
function stepBlock(title, step) {
  if (!step || step.status === 'skipped') return '';
  if (step.status === 'error') return '<div class="probe-step error"><h4>' + esc(title) + ' · 未完成</h4><p class="probe-error">' + esc(step.error || '请求失败') + '</p></div>';
  if (step.status !== 'ok') return '';
  return '<div class="probe-step ok"><h4>' + esc(title) + ' · ' + (step.elapsedMs != null ? (step.elapsedMs / 1000).toFixed(1) + ' 秒' : '完成') + '</h4>' + stepDetail(title, step.summary || {}) + '</div>';
}
function stepDetail(title, s) {
  if (title === STEP_LABELS.fingerprint) {
    const tok = s.tokenizer || {};
    const tokLine = tok.error ? '分词器：' + esc(tok.error) : '分词器：' + esc(tok.className || '—') + '（一致度 ' + pct(tok.exact) + '，' + esc(tok.matched ?? '—') + '/' + esc(tok.compared ?? '—') + ' 匹配）· 厂商 ' + esc(tok.vendor || '—') + '（' + pct(tok.vendorProbability) + '）' + (tok.expected?.length ? ' · 声明模型预期 ' + esc(tok.expected.join('/')) + '（' + esc(tok.claimStatus || '—') + '）' : '');
    return '<p>预测：<strong>' + esc(s.prediction || '—') + '</strong> · 置信度 ' + pct(s.probability) + ' · 有效样本 ' + esc(s.usedSamples ?? '—') + '</p>' + (s.top?.length ? '<ul>' + s.top.map(x => '<li>' + esc(x.model) + ' · 分数 ' + num(x.score) + '</li>').join('') + '</ul>' : '') + '<p>' + tokLine + '</p>';
  }
  if (title === STEP_LABELS.identity) {
    const api = s.api || {}, cap = s.capability || {}, kn = s.knowledge || {};
    const returned = (api.returnedModels || []).map(x => x.value + '×' + x.count).join(', ') || '未返回';
    return '<p>结论：' + esc(s.conclusion || s.level || '—') + ' · 可信度 ' + esc(s.confidence ?? '—') + ' · 数据集 ' + esc(s.dataset || '—') + '</p>' +
      '<p>能力：' + esc(cap.label || '—') + '（通过率 ' + pct(cap.ratio) + '）' + (cap.failed?.length ? ' · 未通过：' + esc(cap.failed.join('、')) : '') + '</p>' +
      '<p>知识边界：最新知道 ' + esc(kn.latestKnown || '—') + ' · 最早不知道 ' + esc(kn.earliestUnknown || '—') + (kn.fabricated?.length ? ' · 疑似编造：' + esc(kn.fabricated.join('、')) : '') + '</p>' +
      '<p>接口信号：返回 model ' + esc(returned) + ' · 请求 ' + esc(api.calls ?? '—') + ' 次 · 错误 ' + esc(api.errors ?? '—') + ' · 输入 token 基准 ' + esc(api.canaryTokens ?? '—') + ' · model 字段不一致 ' + (api.modelMismatch ? '是' : '否') + ' · 路由混用 ' + (api.mixedRouting ? '是' : '否') + ' · 思考标签泄漏 ' + (api.thinkLeak ? '是' : '否') + '</p>' +
      '<p>模型自称：' + esc(s.claimed?.modelId || '—') + ' · ' + esc(s.claimed?.provider || '—') + ' · 知识截止 ' + esc(s.claimed?.knowledgeCutoff || '—') + '</p>' +
      (s.flags?.length ? '<ul>' + s.flags.map(f => '<li>' + esc(typeof f === 'string' ? f : f.message || JSON.stringify(f)) + '</li>').join('') + '</ul>' : '');
  }
  if (title === STEP_LABELS.downgrade) {
    const pr = s.passRate || {}, ctx = s.context;
    const ctxLine = ctx ? '长上下文 ' + esc(ctx.tokens) + ' token：开头 ' + (ctx.found?.A ? '✓' : '✗') + ' · 中间 ' + (ctx.found?.B ? '✓' : '✗') + ' · 末尾 ' + (ctx.found?.C ? '✓' : '✗') : '长上下文：未检测';
    return '<p>' + esc(s.label || s.verdict || '—') + ' · 得分 ' + esc(s.score ?? '—') + ' · 档位 ' + esc(s.level || '—') + ' · seed ' + esc(s.seed ?? '—') + '</p>' +
      '<p>正确率：简单 ' + pct(pr.easy) + ' · 中等 ' + pct(pr.medium) + ' · 困难 ' + pct(pr.hard) + '</p>' +
      '<p>推理 token 中位数 ' + esc(s.reasoning?.median_hard ?? '—') + ' · 输出速度 ' + esc(s.tokensPerSecond ?? '—') + ' token/s</p>' +
      '<p>' + ctxLine + '</p>' +
      (s.flags?.length ? '<ul>' + s.flags.map(f => '<li>' + esc(typeof f === 'string' ? f : f.message || JSON.stringify(f)) + '</li>').join('') + '</ul>' : '');
  }
  return '';
}
function resultDetail(result) {
  const m = result.match || {};
  const reasons = result.verdict?.reasons || [];
  const artifacts = [];
  for (const step of Object.values(result.steps || {})) for (const file of step.artifacts || []) artifacts.push(file);
  return '<details class="probe-detail"><summary><strong>' + esc(result.providerName) + '</strong> · ' + esc(result.model) + ' ' + badge(result.verdict) + '</summary><div class="probe-detail-body">' +
    '<p>模型 ID：配置 <strong>' + esc(result.model) + '</strong>' + (m.normalized && m.normalized !== result.model ? ' · 清洗后 ' + esc(m.normalized) : '') + ' · 匹配 ' + (m.matchedModel ? '<strong>' + esc(m.matchedModel) + '</strong>（' + esc(m.matchedLabel || MATCH_LABELS[m.matchedBy] || m.matchedBy) + '）' : '未匹配') + (m.listedByProvider ? ' · 供应商模型列表已列出' : '') + '</p>' +
    (result.error ? '<p class="probe-error">' + esc(result.error) + '</p>' : '') +
    (reasons.length ? '<ul class="probe-reasons">' + reasons.map(r => '<li>' + esc(r.text) + '</li>').join('') + '</ul>' : '') +
    stepBlock(STEP_LABELS.fingerprint, result.steps?.fingerprint) +
    stepBlock(STEP_LABELS.identity, result.steps?.identity) +
    stepBlock(STEP_LABELS.downgrade, result.steps?.downgrade) +
    (artifacts.length ? '<p class="probe-artifacts">原始报告：' + esc(artifacts.join('；')) + '</p>' : '') +
    '</div></details>';
}
function recordHtml(record, live) {
  const results = record.results || [];
  const level = aggregate(results);
  const label = live ? '检测中' : level === 'pass' ? '全部一致' : level === 'warn' ? '有疑点' : '有异常';
  const rows = results.map(r => {
    const m = r.match || {};
    const fp = r.steps?.fingerprint?.status === 'ok' ? r.steps.fingerprint.summary : null;
    const id = r.steps?.identity?.status === 'ok' ? r.steps.identity.summary : null;
    const iq = r.steps?.downgrade?.status === 'ok' ? r.steps.downgrade.summary : null;
    return '<tr><td><strong>' + esc(r.providerName) + '</strong></td><td>' + esc(r.model) + (m.matchedModel ? '<small>→ ' + esc(m.matchedModel) + ' · ' + esc(MATCH_LABELS[m.matchedBy] || m.matchedBy) + '</small>' : '<small>未匹配</small>') + '</td><td>' + badge(r.verdict) + '</td><td>' + (fp ? esc(fp.prediction || '—') + '<small>' + pct(fp.probability) + ' · 样本 ' + esc(fp.usedSamples ?? '—') + '</small>' : '—') + '</td><td>' + (id ? esc(id.conclusion || id.level || '—') + '<small>可信度 ' + esc(id.confidence ?? '—') + '</small>' : '—') + '</td><td>' + (iq ? esc(iq.label || iq.verdict || '—') + '<small>得分 ' + esc(iq.score ?? '—') + '</small>' : '—') + '</td></tr>';
  }).join('');
  return '<details class="probe-record"' + (live ? ' open' : '') + '><summary><span class="probe-badge ' + esc(live ? 'warn' : level) + '">' + esc(label) + '</span><strong>' + results.length + ' 家供应商 · ' + esc(record.suites?.map(s => STEP_LABELS[s] || s).join(' / ') || '') + '</strong><time>' + esc(formatBeijingTime(record.createdAt)) + '</time></summary>' +
    (results.length ? '<div class="probe-compare-wrap"><table class="probe-compare"><thead><tr><th scope="col">供应商</th><th scope="col">模型 ID</th><th scope="col">综合</th><th scope="col">随机数指纹</th><th scope="col">身份探针</th><th scope="col">降智检测</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '<p class="field-meta">等待供应商返回结果…</p>') +
    results.map(resultDetail).join('') + '</details>';
}
function renderRecords() {
  const host = $('probe-records');
  const all = (run.live ? [run.live] : []).concat(run.runs);
  if (!all.length) { host.innerHTML = '<div class="audit-empty"><span class="step">PROBE</span><h2>等待检测</h2><p>选择供应商和检测项目后开始。</p></div>'; }
  else host.innerHTML = all.map((record, index) => recordHtml(record, index === 0 && Boolean(run.live))).join('');
  const results = run.runs.flatMap(record => record.results || []);
  const pass = results.filter(r => r.verdict?.level === 'pass').length;
  const warn = results.filter(r => r.verdict?.level === 'warn').length;
  const fail = results.filter(r => r.verdict?.level === 'fail').length;
  $('probe-summary').textContent = run.runs.length ? '记录 ' + run.runs.length + ' 批 · 供应商结果 ' + results.length + ' 条 · 一致 ' + pass + ' · 有疑点 ' + warn + ' · 不一致 ' + fail : '尚未开始';
}
function persist() { try { localStorage.setItem(key, JSON.stringify(run.runs.slice(0, 30))); } catch { $('probe-status').textContent = '浏览器存储空间不足，记录只保留到当前页面关闭。'; } }
function loadRecords() { try { const stored = JSON.parse(localStorage.getItem(key) || '[]'); run.runs = Array.isArray(stored) ? stored.filter(item => item && Array.isArray(item.results)) : []; } catch { run.runs = []; } }
function setRunning(active) {
  run.active = active;
  $('probe-start-button').disabled = active || run.updating;
  $('probe-stop').hidden = !active;
  $('probe-update-tools').disabled = active || run.updating;
  $('probe-resolve').disabled = active || run.updating;
  updateSelection();
}
function applyToolData(data) { if (data?.tools) run.tools = data.tools; if (data?.modelMap) run.modelMap = data.modelMap; renderTools(); }
async function loadToolStatus() {
  try { const res = await fetch('/api/probe/status'); const data = await res.json(); if (res.ok) applyToolData(data); } catch {}
}
async function resolveModels(providerIds) {
  if (run.active || run.updating) return;
  const ids = providerIds?.length ? providerIds : selected();
  if (!ids.length) { $('probe-status').textContent = '请至少选择一个供应商。'; return; }
  $('probe-status').textContent = run.tools?.installed ? '正在匹配模型 ID…' : '正在匹配模型 ID（首次需要下载模型库）…';
  try {
    const res = await fetch('/api/probe/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': token() }, body: JSON.stringify({ providerIds: ids }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '模型 ID 匹配失败。');
    for (const item of data.providers || []) run.matches[item.providerId] = item;
    applyToolData(data);
    renderMatches(); renderProviders();
    $('probe-status').textContent = '模型 ID 匹配完成。';
  } catch (e) { $('probe-status').textContent = e.message; }
}
async function saveMapping(providerId) {
  const input = $('probe-match-list').querySelector('[data-manual-input="' + providerId + '"]');
  if (!input) return;
  try {
    const res = await fetch('/api/probe/mapping', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': token() }, body: JSON.stringify({ providerId, modelId: input.value.trim() }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '保存失败。');
    run.modelMap = data.modelMap || {};
    if (window.studioState) window.studioState.probeModelMap = run.modelMap;
    if (typeof window.refreshState === 'function') await window.refreshState();
    await resolveModels([providerId]);
  } catch (e) { $('probe-status').textContent = e.message; }
}
async function handleEvent(event) {
  if (event.type === 'start') {
    run.live = { id: event.runId, createdAt: toBeijingISO(), suites: event.suites, iqLevel: event.iqLevel, results: [], names: Object.fromEntries((event.providers || []).map(p => [p.id, p.name])), models: Object.fromEntries((event.providers || []).map(p => [p.id, p.model])) };
    $('probe-status').textContent = '正在检测 ' + (event.providers?.length || 0) + ' 家供应商…';
    renderRecords();
  } else if (event.type === 'step_start') {
    const name = run.live?.names?.[event.providerId] || event.providerId;
    $('probe-status').textContent = '正在检测 ' + name + ' · ' + (event.label || STEP_LABELS[event.step] || event.step) + '…';
  } else if (event.type === 'match') {
    if (event.match) run.matches[event.providerId] = event.match;
    renderMatches(); renderProviders();
  } else if (event.type === 'match_error') {
    $('probe-status').textContent = '模型 ID 匹配失败：' + (event.error || '');
  } else if (event.type === 'provider_done') {
    if (!run.live) return;
    run.live.results = (run.live.results || []).filter(item => item.providerId !== event.result.providerId).concat([event.result]);
    if (event.result?.match) run.matches[event.providerId] = event.result.match;
    renderRecords(); renderMatches(); renderProviders();
    $('probe-status').textContent = '已完成 ' + (event.result?.providerName || '') + '，继续其他供应商…';
  } else if (event.type === 'done') {
    $('probe-status').textContent = '检测完成：' + (event.succeeded ?? 0) + ' 家已完成' + (event.failed ? '，' + event.failed + ' 家不一致' : '') + '。';
  }
}
async function startProbe(input) {
  run.controller = new AbortController();
  setRunning(true);
  $('probe-status').textContent = '正在提交检测任务…';
  try {
    const response = await fetch('/api/probe/check', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': token() }, body: JSON.stringify(input), signal: run.controller.signal });
    if (!response.ok) { let data = {}; try { data = await response.json(); } catch {} throw new Error(data.error || '检测请求失败。'); }
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n'); buffer = lines.pop();
      for (const line of lines) if (line.trim()) await handleEvent(JSON.parse(line));
      if (done) break;
    }
    if (buffer.trim()) await handleEvent(JSON.parse(buffer));
    if (run.live && run.live.results.length) { run.runs.unshift(run.live); run.runs = run.runs.slice(0, 30); persist(); }
    run.live = null; renderRecords();
  } catch (e) {
    if (e.name === 'AbortError') { $('probe-status').textContent = '检测已停止。'; if (run.live && run.live.results.length) { run.runs.unshift(run.live); run.runs = run.runs.slice(0, 30); persist(); } run.live = null; renderRecords(); }
    else { $('probe-status').textContent = e.message; run.live = null; renderRecords(); }
  } finally { setRunning(false); }
}
$('probe-manage').addEventListener('click', () => $('settings-button').click());
$('probe-provider-list').addEventListener('change', () => { updateSelection(); renderMatches(); });
$('probe-select-all').addEventListener('click', () => { const inputs = [...$('probe-provider-list').querySelectorAll('input')]; const all = inputs.length > 0 && inputs.every(input => input.checked); inputs.forEach(input => { input.checked = !all; }); updateSelection(); renderMatches(); });
$('probe-resolve').addEventListener('click', () => { void resolveModels(); });
$('probe-match-list').addEventListener('click', e => { const button = e.target.closest('[data-save-mapping]'); if (button) void saveMapping(button.dataset.saveMapping); });
$('probe-update-tools').addEventListener('click', async () => {
  if (run.active || run.updating) return;
  run.updating = true; setRunning(false); $('probe-update-tools').disabled = true; $('probe-resolve').disabled = true;
  $('probe-status').textContent = '正在更新模型库…';
  try {
    const res = await fetch('/api/probe/update', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': token() }, body: '{}' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '更新模型库失败。');
    run.matches = {}; run.updating = false; applyToolData(data); renderMatches(); renderProviders(); $('probe-status').textContent = '模型库已更新。';
  } catch (e) { $('probe-status').textContent = e.message; }
  finally { run.updating = false; $('probe-update-tools').disabled = false; $('probe-resolve').disabled = false; }
});
$('probe-stop').addEventListener('click', () => { if (!run.active) return; $('probe-status').textContent = '正在停止…'; run.controller?.abort(); });
$('probe-form').addEventListener('submit', e => {
  e.preventDefault();
  if (run.active || run.updating) return;
  const providerIds = selected();
  if (!providerIds.length) { $('probe-status').textContent = '请至少选择一个供应商。'; return; }
  if (providers().filter(p => providerIds.includes(p.id)).some(p => !p.hasKey)) { $('probe-status').textContent = '所选供应商缺少 API 密钥，请先在“管理”中补充。'; return; }
  const suites = [];
  if ($('probe-suite-fingerprint').checked) suites.push('fingerprint');
  if ($('probe-suite-identity').checked) suites.push('identity');
  if ($('probe-suite-downgrade').checked) suites.push('downgrade');
  if (!suites.length) { $('probe-status').textContent = '请至少选择一个检测项目。'; return; }
  const concurrency = Number($('probe-concurrency').value);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) { $('probe-status').textContent = '并行供应商数需在 1–8 之间。'; return; }
  if (!token()) { $('probe-status').textContent = '页面凭证已失效，请刷新网页。'; return; }
  void startProbe({ providerIds, suites, iqLevel: $('probe-iq-level').value, concurrency, tokenizer: true });
});
$('probe-clear').addEventListener('click', () => {
  if (run.active || !run.runs.length || !confirm('清空全部探针检测记录？')) return;
  run.runs = []; persist(); renderRecords();
});
$('probe-export').addEventListener('click', () => {
  if (!run.runs.length) return;
  const blob = new Blob([JSON.stringify(run.runs, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '探针检测记录-' + toBeijingISO().slice(0, 10) + '.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
document.addEventListener('studio-state-change', () => { renderProviders(); renderMatches(); });
window.addEventListener('pagehide', () => { run.controller?.abort(); });
loadRecords(); renderRecords(); renderProviders(); renderMatches();
void loadToolStatus();
})();