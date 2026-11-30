import { toBeijingISO, beijingInputValue, formatBeijingTime, normalizeDegradationRecord } from './beijing-time.js';

'use strict';
(() => {
const $ = id => document.getElementById(id);
const run = { active: false, timer: 0, abort: null, providers: [], records: [], nextAt: 0, background: false, hidden: false, syncing: null, mutating: false, planSnapshot: '', recordsRevision: '' };
const key = 'html-studio-degradation-records';
function esc(s) { const d = document.createElement('div'); d.textContent = String(s ?? ''); return d.innerHTML; }
function statusLabel(s) { return ({ pass: '通过', fail: '答案错误', review: '需复核', format: '格式不符', error: '请求失败' })[s] || s; }
function providers() { return window.studioState?.providers || []; }
function updateSelection() {
  const total = $('degradation-provider-list').querySelectorAll('input').length, count = selected().length;
  $('degradation-selection-count').textContent = `已选 ${count} 家`;
  $('degradation-select-all').textContent = total > 0 && count === total ? '取消全选' : '全选';
  $('degradation-select-all').disabled = !total;
}
function renderProviders() {
  const list = $('degradation-provider-list'), chosen = new Set([...list.querySelectorAll('input:checked')].map(x => x.value));
  list.replaceChildren();
  if (!providers().length) { list.textContent = '请先在“管理”中添加供应商。'; updateSelection(); return; }
  for (const p of providers()) {
    const label = document.createElement('label'); label.className = 'batch-provider-option';
    label.innerHTML = `<input type="checkbox" value="${esc(p.id)}" ${chosen.has(p.id) ? 'checked' : ''}><span><strong>${esc(p.name)}</strong><small>${esc(p.model)}${p.hasKey ? '' : ' · 缺少密钥'}</small></span>`;
    list.append(label);
  }
  updateSelection();
}
function recordLimit() { return window.studioState?.degradationRecordLimit ?? 500; }
function loadRecords() {
  let stored;
  try { stored = JSON.parse(localStorage.getItem(key) || '[]'); } catch { stored = []; }
  run.records = Array.isArray(stored) ? stored.map(normalizeDegradationRecord) : [];
  if (Array.isArray(stored) && run.records.some((record, i) => record !== stored[i])) {
    try { localStorage.setItem(key, JSON.stringify(run.records)); }
    catch { $('degradation-status').textContent = '浏览器存储空间不足，时间格式将在下次保存时更新。'; }
  }
}
function persist() { try { localStorage.setItem(key, JSON.stringify(run.records.slice(0, recordLimit()))); } catch { $('degradation-status').textContent = '浏览器存储空间不足，记录只保留到当前页面关闭。'; } }
function render() {
  const host = $('degradation-records');
  if (!run.records.length) { host.innerHTML = '<div class="audit-empty"><span class="step">ANSWER CHECK</span><h2>等待检测</h2><p>启动计划后，在这里查看每次完整回答、判分和响应耗时。</p></div>'; }
  else host.innerHTML = run.records.map(r => `<details class="degradation-record"><summary><span class="degradation-badge ${esc(r.grade?.status || 'error')}">${esc(statusLabel(r.grade?.status || 'error'))}</span><strong>${esc(r.providerName)} · ${esc(r.model)}</strong><time>${esc(formatBeijingTime(r.createdAt))}</time><span>${r.elapsedMs == null ? '' : (r.elapsedMs / 1000).toFixed(1) + ' 秒'}</span></summary>${r.usage?.inputTokens != null || r.usage?.outputTokens != null ? `<p class="degradation-reason">输入 ${esc(r.usage.inputTokens ?? '未返回')} Token · 输出 ${esc(r.usage.outputTokens ?? '未返回')} Token</p>` : ''}<p class="degradation-reason">${esc(r.grade?.reason || r.error || '')}</p>${r.answer ? `<pre>${esc(r.answer)}</pre>` : `<p class="degradation-reason">${esc(r.error || '无回答')}</p>`}</details>`).join('');
  const passed = run.records.filter(r => r.grade?.status === 'pass').length;
  const failed = run.records.filter(r => r.grade?.status === 'fail').length;
  const measured = run.records.filter(r => ['pass', 'fail', 'review', 'format'].includes(r.grade?.status)).length;
  const errors = run.records.filter(r => r.grade?.status === 'error').length;
  $('degradation-summary').textContent = `记录 ${run.records.length} 次 · 判定 ${measured} 次 · 通过 ${passed} 次 · 答案错误 ${failed} 次 · 需复核 ${run.records.filter(r => r.grade?.status === 'review').length} 次 · 请求失败 ${errors} 次`;
}
function selected() { return [...$('degradation-provider-list').querySelectorAll('input:checked')].map(x => x.value); }
function addSamples(samples) { run.records.unshift(...samples.map(normalizeDegradationRecord)); run.records = run.records.slice(0, recordLimit()); persist(); render(); }
function sleep(ms, signal) { return new Promise((resolve, reject) => { if (signal.aborted) return reject(new DOMException('停止', 'AbortError')); const t = setTimeout(resolve, ms); signal.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('停止', 'AbortError')); }, { once: true }); }); }
async function round(providerIds, input, controller) {
  const response = await fetch('/api/degradation-check', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': window.studioState.token }, body: JSON.stringify({ ...input, providerIds }), signal: controller.signal });
  if (!response.ok) { const data = await response.json(); throw new Error(data.error || '检测请求失败。'); }
  const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = '';
  while (true) {
    const { done, value } = await reader.read(); buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split('\n'); buffer = lines.pop();
    for (const line of lines) if (line.trim()) { const event = JSON.parse(line); if (event.type === 'result') addSamples([event.sample]); }
    if (done) break;
  }
  if (buffer.trim()) { const event = JSON.parse(buffer); if (event.type === 'result') addSamples([event.sample]); }
}
function updateRunHint() {
  const background = run.active ? run.background : window.studioState?.degradationBackgroundEnabled;
  $('degradation-run-hint').textContent = background ? '后台运行已开启，关闭网页后继续检测；双击系统托盘图标可打开网页，右键退出可停止后台服务。每轮使用新对话。' : '关闭网页后停止检测。可在设置中开启后台运行。每轮使用新对话。';
}
function setRunning(active) { run.active = active; updateRunHint(); $('degradation-start-button').disabled = active; $('degradation-stop').hidden = !active; $('degradation-status').textContent = active ? '计划运行中。保持此网页打开；关闭网页后计划停止。' : '准备就绪'; }
async function backgroundRequest(route, value) {
  const response = await fetch(route, value === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': window.studioState.token }, body: JSON.stringify(value) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '后台检测请求失败。');
  return data;
}
function applyPlan(plan) {
  if (!plan) {
    if (run.background) { run.background = false; run.planSnapshot = ''; setRunning(false); $('degradation-status').textContent = '后台服务已重启，原检测计划已停止。'; }
    return;
  }
  if (run.active && !run.background) return;
  const snapshot = JSON.stringify(plan);
  if (snapshot === run.planSnapshot) return;
  run.planSnapshot = snapshot; run.background = plan.active;
  setRunning(plan.active);
  if (plan.active) {
    const next = plan.nextAt ? '下次检测：' + formatBeijingTime(plan.nextAt) + '。' : '正在检测第 ' + plan.currentRound + ' / ' + plan.rounds + ' 次。';
    $('degradation-status').textContent = '后台运行中 · 已完成 ' + plan.completedRounds + ' / ' + plan.rounds + ' 次。' + next + '关闭网页后继续检测。';
  } else {
    $('degradation-status').textContent = plan.status === 'error' ? '后台计划出错：' + plan.error : plan.status === 'stopped' ? '后台检测计划已停止。' : '后台检测计划已完成。';
  }
}
async function syncBackground() {
  if (!window.studioState?.degradationBackgroundSupported || run.mutating) return;
  if (run.syncing) return run.syncing;
  run.syncing = (async () => {
    try {
      const data = await backgroundRequest('/api/degradation-plan?recordsRevision=' + encodeURIComponent(run.recordsRevision));
      if (run.mutating) return;
      if (data.records) {
        const records = [...data.records.map(normalizeDegradationRecord), ...run.records.filter(record => !record.planId)].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, recordLimit());
        if (JSON.stringify(records) !== JSON.stringify(run.records)) { run.records = records; persist(); render(); }
        run.recordsRevision = data.recordsRevision;
      }
      applyPlan(data.plan);
    } catch (e) {
      run.planSnapshot = '';
      if (run.background) $('degradation-status').textContent = '无法连接后台服务，正在重新连接…';
    } finally { run.syncing = null; }
  })();
  return run.syncing;
}
async function startBackground(providerIds, input, startAt) {
  run.mutating = true; run.background = true; setRunning(true);
  $('degradation-status').textContent = '正在提交后台检测计划…';
  try {
    await run.syncing;
    const data = await backgroundRequest('/api/degradation-plan', { ...input, providerIds, startAt });
    run.planSnapshot = ''; applyPlan(data.plan);
  } catch (e) { run.background = false; setRunning(false); $('degradation-status').textContent = e.message; }
  finally { run.mutating = false; }
}
async function loop(providerIds, input, rounds, intervalMs, startAt) {
  setRunning(true);
  const controller = run.abort = new AbortController();
  try {
    const wait = Date.parse(startAt) - Date.now();
    if (wait > 0) { run.nextAt = Date.parse(startAt); $('degradation-status').textContent = '已排定于 ' + formatBeijingTime(run.nextAt) + ' 开始。保持网页打开。'; await sleep(wait, controller.signal); }
  } catch {}
  if (!run.active) return;
  for (let i = 0; i < rounds && run.active; i++) {
    $('degradation-status').textContent = `正在检测第 ${i + 1} / ${rounds} 次…`;
    try { await round(providerIds, input, controller); } catch (e) { if (e.name !== 'AbortError') addSamples(providerIds.map(id => { const p = providers().find(item => item.id === id) || {}; return { providerId: id, providerName: p.name || id, model: p.model || '', createdAt: toBeijingISO(), grade: { status: 'error', reason: e.message }, error: e.message }; })); }
    if (i + 1 < rounds && run.active) {
      run.nextAt = Date.now() + intervalMs;
      $('degradation-status').textContent = `第 ${i + 1} / ${rounds} 次已完成；下次检测：${formatBeijingTime(run.nextAt)}。`;
      try { await sleep(intervalMs, controller.signal); } catch { break; }
    }
  }
  setRunning(false);
  if (run.records.length) $('degradation-status').textContent = '计划结束。' + (run.nextAt ? ` 上次排定时间：${formatBeijingTime(run.nextAt)}` : '');
}
$('degradation-question-select').addEventListener('change', () => { $('degradation-custom-fields').hidden = $('degradation-question-select').value !== 'custom'; });
$('degradation-manage').addEventListener('click', () => document.getElementById('settings-button').click());
document.addEventListener('studio-state-change', () => {
  renderProviders(); updateRunHint();
  void syncBackground();
  if (window.studioState?.degradationRecordLimit != null && run.records.length > recordLimit()) {
    run.records = run.records.slice(0, recordLimit()); persist(); render();
  }
});
$('degradation-provider-list').addEventListener('change', updateSelection);
$('degradation-select-all').addEventListener('click', () => {
  const inputs = [...$('degradation-provider-list').querySelectorAll('input')];
  const all = inputs.length > 0 && inputs.every(input => input.checked);
  inputs.forEach(input => { input.checked = !all; });
  updateSelection();
});
$('degradation-form').addEventListener('submit', e => {
  e.preventDefault();
  if (run.active || run.mutating) return;
  const providerIds = selected();
  if (!providerIds.length) return $('degradation-status').textContent = '请至少选择一个供应商。';
  const chosen = providers().filter(p => providerIds.includes(p.id));
  if (chosen.some(p => !p.hasKey)) return $('degradation-status').textContent = '所选供应商缺少 API 密钥，请先在“管理”中补充。';
  if (!window.studioState?.token) return $('degradation-status').textContent = '页面凭证已失效，请刷新网页。';
  const questionId = $('degradation-question-select').value;
  const custom = questionId === 'custom';
  const input = { questionId, question: custom ? $('degradation-question').value : '', expected: custom ? Number($('degradation-expected').value) : questionId === 'gem-blind-box-it' ? 22 : 23, mode: $('degradation-mode').value, intervalMs: Math.round(Number($('degradation-interval').value) * 60000), rounds: Number($('degradation-rounds').value), maxTokens: Number($('degradation-tokens').value) };
  const startAt = toBeijingISO($('degradation-start').value + '+08:00');
  if (window.studioState.degradationBackgroundEnabled) void startBackground(providerIds, input, startAt);
  else loop(providerIds, input, input.rounds, input.intervalMs, startAt);
});
$('degradation-stop').addEventListener('click', async () => {
  if (run.mutating) return;
  if (!run.background) { run.active = false; run.abort?.abort(); setRunning(false); $('degradation-status').textContent = '检测计划已停止。'; return; }
  run.mutating = true; $('degradation-stop').disabled = true;
  try { await run.syncing; const data = await backgroundRequest('/api/degradation-plan/stop', {}); run.planSnapshot = ''; applyPlan(data.plan); }
  catch (e) { $('degradation-status').textContent = e.message; }
  finally { run.mutating = false; $('degradation-stop').disabled = false; }
});
window.addEventListener('pagehide', () => { run.hidden = true; clearTimeout(run.timer); run.timer = 0; if (!run.background) { run.active = false; run.abort?.abort(); } });
window.addEventListener('pageshow', e => { if (e.persisted) { run.hidden = false; void pollBackground(); } });
$('degradation-clear').addEventListener('click', async () => {
  if (run.mutating || !run.records.length || !confirm('清空全部降智检测记录？')) return;
  run.mutating = true; $('degradation-clear').disabled = true;
  try {
    await run.syncing;
    if (window.studioState?.degradationBackgroundSupported) await backgroundRequest('/api/degradation-records/clear', {});
    run.records = []; run.recordsRevision = ''; persist(); render();
  } catch (e) { $('degradation-status').textContent = e.message; }
  finally { run.mutating = false; $('degradation-clear').disabled = false; }
});
$('degradation-export').addEventListener('click', () => { const blob = new Blob([JSON.stringify(run.records.map(normalizeDegradationRecord), null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '降智检测记录-' + toBeijingISO().slice(0, 10) + '.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); });
$('degradation-nav').addEventListener('click', () => setView('degradation'));
async function pollBackground() {
  clearTimeout(run.timer);
  await syncBackground();
  if (!run.hidden) run.timer = setTimeout(pollBackground, 1000);
}
loadRecords(); render();
void pollBackground();
const start = new Date(Date.now() + 60000); start.setSeconds(0, 0); $('degradation-start').value = beijingInputValue(start); renderProviders();
})();
