'use strict';
(() => {
const $ = id => document.getElementById(id);
const run = { active: false, timer: 0, abort: null, providers: [], records: [], nextAt: 0 };
const key = 'html-studio-degradation-records';
function esc(s) { const d = document.createElement('div'); d.textContent = String(s ?? ''); return d.innerHTML; }
function statusLabel(s) { return ({ pass: '通过', fail: '答案错误', review: '需复核', format: '格式不符', error: '请求失败' })[s] || s; }
function providers() { return window.studioState?.providers || []; }
function renderProviders() {
  const list = $('degradation-provider-list'), chosen = new Set([...list.querySelectorAll('input:checked')].map(x => x.value));
  list.replaceChildren();
  if (!providers().length) { list.textContent = '请先在“管理”中添加供应商。'; return; }
  for (const p of providers()) {
    const label = document.createElement('label'); label.className = 'batch-provider-option';
    label.innerHTML = `<input type="checkbox" value="${esc(p.id)}" ${chosen.has(p.id) ? 'checked' : ''}><span><strong>${esc(p.name)}</strong><small>${esc(p.model)}${p.hasKey ? '' : ' · 缺少密钥'}</small></span>`;
    list.append(label);
  }
}
function loadRecords() { try { const x = JSON.parse(localStorage.getItem(key) || '[]'); run.records = Array.isArray(x) ? x.slice(0, 50) : []; } catch { run.records = []; } }
function persist() { try { localStorage.setItem(key, JSON.stringify(run.records.slice(0, 50))); } catch { $('degradation-status').textContent = '浏览器存储空间不足，记录只保留到当前页面关闭。'; } }
function render() {
  const host = $('degradation-records');
  if (!run.records.length) { host.innerHTML = '<div class="audit-empty"><span class="step">ANSWER CHECK</span><h2>等待检测</h2><p>启动计划后，在这里查看每次完整回答、判分和响应耗时。</p></div>'; }
  else host.innerHTML = run.records.map(r => `<details class="degradation-record"><summary><span class="degradation-badge ${esc(r.grade?.status || 'error')}">${esc(statusLabel(r.grade?.status || 'error'))}</span><strong>${esc(r.providerName)} · ${esc(r.model)}</strong><time>${esc(new Date(r.createdAt).toLocaleString())}</time><span>${r.elapsedMs == null ? '' : (r.elapsedMs / 1000).toFixed(1) + ' 秒'}</span></summary>${r.usage?.inputTokens != null || r.usage?.outputTokens != null ? `<p class="degradation-reason">输入 ${esc(r.usage.inputTokens ?? '未返回')} Token · 输出 ${esc(r.usage.outputTokens ?? '未返回')} Token</p>` : ''}<p class="degradation-reason">${esc(r.grade?.reason || r.error || '')}</p>${r.answer ? `<pre>${esc(r.answer)}</pre>` : `<p class="degradation-reason">${esc(r.error || '无回答')}</p>`}</details>`).join('');
  const passed = run.records.filter(r => r.grade?.status === 'pass').length;
  const measured = run.records.filter(r => ['pass', 'fail', 'review', 'format'].includes(r.grade?.status)).length;
  const errors = run.records.filter(r => r.grade?.status === 'error').length;
  $('degradation-summary').textContent = `记录 ${run.records.length} 次 · 判定 ${measured} 次 · 通过 ${passed} 次 · 需复核 ${run.records.filter(r => r.grade?.status === 'review').length} 次 · 请求失败 ${errors} 次`;
}
function selected() { return [...$('degradation-provider-list').querySelectorAll('input:checked')].map(x => x.value); }
function addSamples(samples) { run.records.unshift(...samples); run.records = run.records.slice(0, 50); persist(); render(); }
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
function setRunning(active) { run.active = active; $('degradation-start-button').disabled = active; $('degradation-stop').hidden = !active; $('degradation-status').textContent = active ? '计划运行中。保持此网页打开；关闭网页后计划停止。' : '准备就绪'; }
async function loop(providerIds, input, rounds, intervalMs, startAt) {
  setRunning(true);
  const controller = run.abort = new AbortController();
  try {
    const wait = Date.parse(startAt) - Date.now();
    if (wait > 0) { run.nextAt = Date.parse(startAt); $('degradation-status').textContent = '已排定于 ' + new Date(run.nextAt).toLocaleString() + ' 开始。保持网页打开。'; await sleep(wait, controller.signal); }
  } catch {}
  if (!run.active) return;
  for (let i = 0; i < rounds && run.active; i++) {
    $('degradation-status').textContent = `正在检测第 ${i + 1} / ${rounds} 次…`;
    try { await round(providerIds, input, controller); } catch (e) { if (e.name !== 'AbortError') addSamples(providerIds.map(id => { const p = providers().find(item => item.id === id) || {}; return { providerId: id, providerName: p.name || id, model: p.model || '', createdAt: new Date().toISOString(), grade: { status: 'error', reason: e.message }, error: e.message }; })); }
    if (i + 1 < rounds && run.active) {
      run.nextAt = Date.now() + intervalMs;
      $('degradation-status').textContent = `第 ${i + 1} / ${rounds} 次已完成；下次检测：${new Date(run.nextAt).toLocaleString()}。`;
      try { await sleep(intervalMs, controller.signal); } catch { break; }
    }
  }
  setRunning(false);
  if (run.records.length) $('degradation-status').textContent = '计划结束。' + (run.nextAt ? ` 上次排定时间：${new Date(run.nextAt).toLocaleString()}` : '');
}
$('degradation-question-select').addEventListener('change', () => { $('degradation-custom-fields').hidden = $('degradation-question-select').value !== 'custom'; });
$('degradation-manage').addEventListener('click', () => document.getElementById('settings-button').click());
document.addEventListener('studio-state-change', renderProviders);
$('degradation-form').addEventListener('submit', e => {
  e.preventDefault();
  if (run.active) return;
  const providerIds = selected();
  if (!providerIds.length) return $('degradation-status').textContent = '请至少选择一个供应商。';
  const chosen = providers().filter(p => providerIds.includes(p.id));
  if (chosen.some(p => !p.hasKey)) return $('degradation-status').textContent = '所选供应商缺少 API 密钥，请先在“管理”中补充。';
  if (!window.studioState?.token) return $('degradation-status').textContent = '页面凭证已失效，请刷新网页。';
  const custom = $('degradation-question-select').value === 'custom';
  const input = { questionId: custom ? 'custom' : 'coin-blind-touch', question: custom ? $('degradation-question').value : '', expected: custom ? Number($('degradation-expected').value) : 23, mode: $('degradation-mode').value, intervalMs: Math.round(Number($('degradation-interval').value) * 60000), rounds: Number($('degradation-rounds').value), maxTokens: Number($('degradation-tokens').value) };
  const startAt = new Date($('degradation-start').value).toISOString();
  loop(providerIds, input, input.rounds, input.intervalMs, startAt);
});
$('degradation-stop').addEventListener('click', () => { run.active = false; run.abort?.abort(); setRunning(false); $('degradation-status').textContent = '检测计划已停止。'; });
window.addEventListener('pagehide', () => { run.active = false; run.abort?.abort(); });
$('degradation-clear').addEventListener('click', () => { if (!run.records.length || !confirm('清空全部降智检测记录？')) return; run.records = []; persist(); render(); });
$('degradation-export').addEventListener('click', () => { const blob = new Blob([JSON.stringify(run.records, null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '降智检测记录-' + new Date().toISOString().slice(0, 10) + '.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); });
$('degradation-nav').addEventListener('click', () => setView('degradation'));
loadRecords(); render();
const start = new Date(Date.now() + 60000); start.setSeconds(0, 0); $('degradation-start').value = new Date(start - start.getTimezoneOffset() * 60000).toISOString().slice(0, 16); renderProviders();
})();
