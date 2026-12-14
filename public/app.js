'use strict';
const $ = id => document.getElementById(id);
const types = { openai: 'OpenAI · Chat Completions', responses: 'OpenAI · Responses', anthropic: 'Anthropic · Claude', gemini: 'Google · Gemini' };
const state = { token: '', providers: [], tags: [], singleTagIds: [], batchTagIds: [], tagSaving: false, selectedProviderId: '', outputDir: '', network: { mode: 'system', url: '' }, reasoningLevel: 'high', degradationRecordLimit: 500, degradationBackgroundEnabled: false, backgroundSaving: false, recordsSaving: false, savedNetworkSnapshot: '', networkRevision: 0, history: [], presets: [], presetId: '', code: '', record: null, responseMetrics: null, dirty: false, busy: false, controller: null, settingsId: '', previewRevision: 0, started: 0, elapsed: 0, savedProviderSnapshot: '', batchMode: false, batchSupported: false, batchProviderIds: [], tasks: [], activeTaskId: '', batchPrompt: '', batchPresetId: '' };
const phaseLabels = { connecting: '正在连接', waiting: '已收到响应，等待正文', thinking: '正在思考', generating: '生成中', saving: '正在保存', done: '已保存', error: '生成失败', stopped: '已停止' };
state.generationProgress = null; state.batchSelectionManual = false;
const historyUI = { managing: false, selected: new Set(), deleteIds: [], deleting: false };
let toastTimer, progressTimer;
function toast(message) { $('toast').textContent = message; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').hidden = true, 3200); }
function error(message) {
  const inSettings = $('settings-dialog').open;
  const el = $(inSettings ? 'settings-error' : 'error-banner');
  $(inSettings ? 'settings-error' : 'error-message').textContent = message;
  el.hidden = false;
}
function clearError() { $('error-banner').hidden = true; $('settings-error').hidden = true; }
function safe(fn) { return async (...args) => { try { await fn(...args); } catch (e) { error(e.message || '操作未完成，请重试。'); } }; }
async function api(route, data) {
  const response = await fetch(route, data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': state.token }, body: JSON.stringify(data) });
  let result;
  try { result = await response.json(); } catch { throw new Error('本地服务未响应，请重新启动工作台。'); }
  if (!response.ok) throw new Error(result.error || '操作失败。');
  return result;
}
function currentProvider() { return state.providers.find(p => p.id === state.selectedProviderId); }
async function refreshState() {
  const next = await api('/api/state');
  Object.assign(state, { token: next.token, batchSupported: next.capabilities?.batchGeneration === true, providers: next.providers, tags: next.tags || [], selectedProviderId: next.selectedProviderId, outputDir: next.outputDir, network: next.network || { mode: 'system', url: '' }, reasoningLevel: next.reasoningLevel || 'high', degradationRecordLimit: next.degradationRecordLimit ?? 500, degradationBackgroundEnabled: next.degradationBackgroundEnabled === true, presets: next.presets || [], history: next.history });
  window.studioState = { token: state.token, providers: state.providers, degradationRecordLimit: state.degradationRecordLimit, degradationBackgroundEnabled: state.degradationBackgroundEnabled, degradationBackgroundSupported: next.capabilities?.degradationBackground === true, probeSupported: next.capabilities?.probeCheck === true, probeModelMap: next.probeModelMap || {} };
  state.singleTagIds = state.singleTagIds.filter(id => state.tags.some(tag => tag.id === id));
  state.batchTagIds = state.batchTagIds.filter(id => state.tags.some(tag => tag.id === id));
  renderProviders(); renderHistory();
  document.dispatchEvent(new Event('studio-state-change'));
  $('output-path').textContent = state.outputDir; $('output-path').title = state.outputDir;
  $('storage-path').value = state.outputDir; fillNetwork();
  document.querySelectorAll('[data-example]').forEach(el => { const preset = state.presets.find(p => p.id === el.dataset.example); if (preset) el.textContent = preset.name + ' ↗'; });
}
function taggedProviders(ids) {
  return state.providers.filter(p => (p.tagIds || []).some(id => ids.includes(id)));
}
function renderTagOptions(containerId, selected, onChange, counts = false) {
  const list = $(containerId), focusedId = list.contains(document.activeElement) ? document.activeElement.value : null;
  list.replaceChildren();
  if (!state.tags.length) {
    const empty = document.createElement('span'); empty.className = 'field-meta'; empty.textContent = '尚无标签'; list.append(empty);
  }
  state.tags.forEach(tag => {
    const label = document.createElement('label'); label.className = 'tag-option';
    const input = document.createElement('input'); input.type = 'checkbox'; input.value = tag.id; input.checked = selected.includes(tag.id); input.disabled = state.busy;
    const name = document.createElement('span'); name.textContent = tag.name; label.append(input, name);
    if (counts) { const count = document.createElement('small'); count.textContent = taggedProviders([tag.id]).length; label.append(count); }
    input.addEventListener('change', () => onChange(tag.id, input.checked)); list.append(label);
    if (focusedId === tag.id) input.focus();
  });
}
function renderWorkspaceTags() {
  document.querySelector('.composer').classList.toggle('tagged-batch', state.batchMode && state.tags.length > 0);
  $('workspace-tags').hidden = !state.tags.length;
  $('workspace-tags-title').textContent = state.batchMode ? '按标签批量勾选' : '按标签筛选';
  const key = state.batchMode ? 'batchTagIds' : 'singleTagIds';
  $('clear-workspace-tags').disabled = state.busy || !state[key].length;
  renderTagOptions('workspace-tag-options', state[key], (id, checked) => {
    state[key] = checked ? [...state[key], id] : state[key].filter(value => value !== id);
    if (state.batchMode) state.batchProviderIds = taggedProviders(state.batchTagIds).map(p => p.id);
    renderProviders();
  }, true);
}
function renderProviders() {
  const select = $('provider-select'); select.replaceChildren();
  const providers = !state.batchMode && state.singleTagIds.length ? taggedProviders(state.singleTagIds) : state.providers;
  if (!providers.some(p => p.id === state.selectedProviderId)) state.selectedProviderId = providers[0]?.id || '';
  if (!providers.length) select.add(new Option(state.providers.length ? '所选标签下没有供应商' : '请先添加供应商', ''));
  providers.forEach(p => select.add(new Option(p.name, p.id)));
  select.value = state.selectedProviderId;
  const p = currentProvider();
  $('model-input').value = p?.model || '';
  $('provider-type').textContent = p ? types[p.type] : '尚未配置供应商';
  $('model-input').disabled = !p || state.busy;
  workspaceModels.setContext(p ? { id: p.id, type: p.type, baseUrl: p.baseUrl } : null, !p || state.busy || state.batchMode);
  $('provider-select').disabled = state.busy || !providers.length;
  renderWorkspaceTags(); renderBatchProviders();
}
function renderBatchProviders() {
  state.batchProviderIds = state.batchProviderIds.filter(id => state.providers.some(p => p.id === id));
  $('batch-mode').checked = state.batchMode; $('batch-mode').disabled = state.busy;
  $('single-provider-fields').hidden = state.batchMode; $('batch-provider-fields').hidden = !state.batchMode;
  $('batch-selection-count').textContent = '已选 ' + state.batchProviderIds.length + ' 家';
  const all = state.providers.length > 0 && state.batchProviderIds.length === state.providers.length;
  $('batch-select-all').textContent = all ? '取消全选' : '全选';
  $('batch-select-all').disabled = state.busy || !state.providers.length;
  const list = $('batch-provider-list'); list.replaceChildren();
  if (!state.providers.length) {
    const empty = document.createElement('p'); empty.className = 'batch-provider-empty'; empty.textContent = '请先在“管理”中添加供应商。'; list.append(empty);
  }
  state.providers.forEach(p => {
    const label = document.createElement('label'); label.className = 'batch-provider-option';
    const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.value = p.id; checkbox.checked = state.batchProviderIds.includes(p.id); checkbox.disabled = state.busy;
    const details = document.createElement('span'), name = document.createElement('strong'), model = document.createElement('small'); name.textContent = p.name; model.textContent = p.model;
    details.append(name, model); label.append(checkbox, details); list.append(label);
    checkbox.addEventListener('change', () => {
      state.batchProviderIds = checkbox.checked ? [...state.batchProviderIds, p.id] : state.batchProviderIds.filter(id => id !== p.id);
      $('batch-selection-count').textContent = '已选 ' + state.batchProviderIds.length + ' 家';
      $('batch-select-all').textContent = state.batchProviderIds.length === state.providers.length ? '取消全选' : '全选';
    });
  });
}
function activeTask() { return state.tasks.find(task => task.providerId === state.activeTaskId); }
function rememberTask() {
  const task = activeTask();
  if (task) Object.assign(task, { code: state.code, record: state.record, dirty: state.dirty });
}
let batchRenderFrame = 0;
function scheduleBatchResultsRender() {
  if (batchRenderFrame) return;
  batchRenderFrame = requestAnimationFrame(() => { batchRenderFrame = 0; renderBatchResults(); });
}
function resetTasks() { state.tasks = []; state.activeTaskId = ''; state.generationProgress = null; state.batchSelectionManual = false; renderBatchResults(); renderGenerationDetail(); }
function seconds(ms) { return (ms / 1000).toFixed(1) + ' 秒'; }
function progressTiming(progress) {
  const live = state.busy && !['done', 'error', 'stopped'].includes(progress.phase);
  const extra = live ? Math.max(0, Date.now() - (progress.receivedAt || Date.now())) : 0;
  return { elapsed: Math.floor(((progress.elapsedMs || 0) + extra) / 1000), idle: Math.floor(((progress.idleMs || 0) + extra) / 1000) };
}
function progressLabel(progress, code = '') {
  if (!progress) return code ? '生成中 · ' + code.length.toLocaleString() + ' 字符' : '正在连接';
  const timing = progressTiming(progress);
  return (phaseLabels[progress.phase] || '等待输出') + ' · ' + timing.elapsed + ' 秒' + (code ? ' · ' + code.length.toLocaleString() + ' 字符' : '');
}
function renderGenerationDetail() {
  const task = activeTask(), progress = task ? task.progress : state.generationProgress;
  const detail = $('generation-detail'); detail.hidden = !progress;
  if (!progress) { $('generation-phase').textContent = '正在连接供应商'; $('generation-activity').textContent = '等待供应商返回响应。'; return; }
  const timing = progressTiming(progress), parts = [];
  if (task) parts.push(task.name);
  if (progress.headerMs != null) parts.push('响应 ' + seconds(progress.headerMs));
  if (progress.firstByteMs != null) parts.push('首包 ' + seconds(progress.firstByteMs));
  if (progress.firstTextMs != null) parts.push('首字 ' + seconds(progress.firstTextMs));
  if (progress.lastByteAt) parts.push(state.busy && !['done', 'error', 'stopped'].includes(progress.phase) ? '距上次收包 ' + timing.idle + ' 秒' : '最后收包 ' + new Date(progress.lastByteAt).toLocaleTimeString('zh-CN', { hour12: false }));
  parts.push('已收 ' + ((progress.receivedBytes || 0) / 1024).toFixed(1) + ' KB');
  detail.textContent = parts.join(' · ');
  $('generation-phase').textContent = phaseLabels[progress.phase] || '等待输出';
  $('generation-activity').textContent = progress.phase === 'connecting' ? '等待供应商返回响应。' : progress.phase === 'thinking' ? '已收到思考数据，正文尚未开始。' : progress.phase === 'generating' ? '可切换到代码查看实时输出。' : progress.phase === 'saving' ? '正在保存 HTML。' : '等待正文 · 已持续 ' + timing.idle + ' 秒未收到新数据。';
}
function renderBatchResults() {
  $('batch-results').hidden = !state.tasks.length;
  const list = $('batch-result-list');
  if (!state.tasks.length) { list.replaceChildren(); return; }
  const done = state.tasks.filter(task => task.status === 'done').length;
  const failed = state.tasks.filter(task => task.status === 'error').length;
  const stopped = state.tasks.filter(task => task.status === 'stopped').length;
  $('batch-summary').textContent = done + ' / ' + state.tasks.length + ' 已保存' + (failed ? ' · ' + failed + ' 失败' : '') + (stopped ? ' · ' + stopped + ' 已停止' : '');
  if (list.children.length !== state.tasks.length || state.tasks.some((task, i) => list.children[i]?.dataset.providerId !== task.providerId)) {
    list.replaceChildren();
    state.tasks.forEach(task => {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'batch-result'; button.dataset.providerId = task.providerId;
      const name = document.createElement('strong'), model = document.createElement('small'), info = document.createElement('span'); name.textContent = task.name; model.textContent = task.model; info.className = 'batch-result-status';
      button.append(name, model, info); button.addEventListener('click', safe(() => selectTask(task.providerId))); list.append(button);
    });
  }
  state.tasks.forEach((task, i) => {
    const button = list.children[i]; button.setAttribute('aria-pressed', String(task.providerId === state.activeTaskId)); button.dataset.status = task.status;
    button.querySelector('strong').textContent = task.name; button.querySelector('small').textContent = task.model;
    button.querySelector('.batch-result-status').textContent = task.status === 'done' ? (task.dirty ? '有未保存的修改' : '已保存') : task.status === 'error' ? '生成失败' : task.status === 'stopped' ? '已停止 · ' + task.code.length.toLocaleString() + ' 字符' : progressLabel(task.progress, task.code);
    button.title = task.error || button.querySelector('.batch-result-status').textContent;
  });
  const task = activeTask();
  $('batch-task-error').hidden = !task?.error; $('batch-task-error').textContent = task?.error || '';
  renderGenerationDetail();
}
function syncTaskView() {
  const task = activeTask();
  const pending = state.busy && (!task || task.status === 'running');
  $('preview-pending').hidden = !pending;
  $('empty-state').hidden = pending || Boolean(state.code);
  const empty = $('empty-state'), terminal = task && ['error', 'stopped'].includes(task.status);
  empty.querySelector('h2').textContent = terminal ? task.status === 'error' ? '这家供应商生成失败' : '已停止生成' : '等待生成 HTML';
  empty.querySelector('p').textContent = terminal ? '切换到其他供应商查看结果，或重新生成。' : '在左侧输入需求，选择模型后开始生成。';
  empty.querySelector('.empty-flow').hidden = Boolean(terminal);
}
async function selectTask(id, manual = true) {
  if (manual) state.batchSelectionManual = true;
  if (id === state.activeTaskId) return;
  if (!state.tasks.some(task => task.providerId === id)) return;
  rememberTask(); state.activeTaskId = id;
  const task = activeTask(); invalidatePreview(); state.record = task.record; setCode(task.code, task.dirty); renderBatchResults(); syncTaskView();
  if (task.status === 'done' && task.code) { await preview(); if (state.activeTaskId === id) setTab('preview'); }
  else setTab('code');
}
function status(text, kind = '') {
  $('status-text').textContent = text;
  $('generation-status').className = 'generation-status' + (kind ? ' ' + kind : '');
}
function renderResponseMetrics() {
  const task = activeTask(), metrics = task ? task.responseMetrics : state.responseMetrics;
  const waiting = state.busy && (!task || task.status === 'running');
  const missing = metrics ? (waiting ? '等待中' : '未收到') : '—';
  const time = value => Number.isFinite(value) ? (value < 1000 ? value + ' ms' : (value / 1000).toFixed(2) + ' 秒') : missing;
  const bytes = metrics?.firstPacketBytes;
  $('first-text-time').textContent = time(metrics?.firstTextMs);
  $('first-packet-time').textContent = time(metrics?.firstPacketMs);
  $('first-packet-size').textContent = Number.isFinite(bytes) ? (bytes < 1024 ? bytes + ' B' : (bytes / 1024).toFixed(2) + ' KB') : missing;
  $('response-metrics').setAttribute('aria-label', '供应商响应统计' + (task ? '：' + task.name : ''));
}
function syncCode() {
  renderResponseMetrics();
  const hasCode = Boolean(state.code.trim());
  $('save-button').disabled = !hasCode || state.busy;
  $('download-button').disabled = !hasCode || state.busy;
  $('refresh-preview').disabled = !hasCode || state.busy;
  $('copy-button').disabled = !hasCode;
  $('code-stats').textContent = hasCode ? state.code.length.toLocaleString() + ' 字符 · ' + state.code.split('\n').length.toLocaleString() + ' 行' : 'HTML · CSS · JavaScript';
  const task = activeTask();
  $('document-status').textContent = state.busy && (!task || task.status === 'running') ? '生成中，完成后自动保存' : state.dirty ? '有未保存的修改' : state.record ? '已保存 · ' + state.record.filename : '尚无作品';
  $('document-status').title = state.record?.path || '';
}
function setCode(code, dirty = true) {
  state.code = code; state.dirty = dirty;
  $('code-editor').value = code; syncCode();
}
function setBusy(busy) {
  state.busy = busy;
  $('generate-button').disabled = busy;
  $('stop-button').hidden = !busy;
  $('prompt').disabled = busy;
  $('new-button').disabled = busy;
  $('history-nav').disabled = busy;
  $('settings-button').disabled = busy;
  $('manage-provider').disabled = busy;
  $('path-settings').disabled = busy;
  $('code-editor').readOnly = busy;
  document.querySelectorAll('[data-example]').forEach(el => el.disabled = busy);
  $('preview-pending').hidden = !busy;
  $('empty-state').hidden = busy || Boolean(state.code);
  renderProviders(); syncCode(); syncTaskView();
  document.dispatchEvent(new Event('studio-state-change'));
}
function setTab(tab) {
  const preview = tab === 'preview';
  $('preview-tab').classList.toggle('active', preview); $('code-tab').classList.toggle('active', !preview);
  $('preview-tab').setAttribute('aria-selected', String(preview)); $('code-tab').setAttribute('aria-selected', String(!preview));
  $('preview-panel').hidden = !preview; $('code-panel').hidden = preview;
}
function setView(view) {
  if (!['workspace', 'history', 'audit', 'degradation', 'probe'].includes(view)) view = 'workspace';
  for (const name of ['workspace', 'history', 'audit', 'degradation', 'probe']) {
    $(name + '-view').hidden = name !== view; $(name + '-nav').classList.toggle('active', name === view);
  }
  window.history.replaceState(null, '', '#' + view);
  if (view === 'workspace') { historyUI.managing = false; historyUI.selected.clear(); }
  if (view === 'history') renderHistory();
}
function hasUnsavedCode() { return state.dirty || state.tasks.some(task => task.providerId !== state.activeTaskId && task.dirty); }
function canReplace() { return !hasUnsavedCode() || confirm('当前代码有未保存的修改，继续会替换编辑区。是否继续？'); }
function updatePrompt() {
  state.presetId = state.presets.find(p => p.prompt === $('prompt').value.trim())?.id || '';
  $('prompt-count').textContent = $('prompt').value.length.toLocaleString() + ' / 30000';
  try { localStorage.setItem('html-studio-prompt', $('prompt').value); } catch {}
}
function invalidatePreview() {
  state.previewRevision++;
  $('preview-frame').hidden = true; $('preview-frame').removeAttribute('src'); $('preview-controls').hidden = true;
}
async function preview() {
  if (!state.code.trim()) return;
  const revision = ++state.previewRevision;
  const result = await api('/api/preview', { code: state.code });
  if (revision !== state.previewRevision) return;
  $('preview-frame').src = result.url;
  $('preview-frame').hidden = false; $('empty-state').hidden = true; $('preview-controls').hidden = false;
  $('preview-title').textContent = state.record?.filename || '未保存的 HTML';
}
async function syncModel() {
  const p = currentProvider();
  if (!p) throw new Error('请先添加供应商。');
  const model = $('model-input').value.trim();
  if (!model) throw new Error('请选择或填写模型名称。');
  if (model !== p.model) {
    const result = await api('/api/provider', { ...p, model });
    state.providers = state.providers.map(x => x.id === p.id ? result.provider : x);
  }
}
async function startGeneration() {
  if (state.auditBusy) throw new Error('请先停止缓存审计，再开始生成。');
  if (state.busy) return;
  clearError();
  if (!$('prompt').value.trim()) { $('prompt').focus(); throw new Error('先写下你想生成的内容。'); }
  if (!state.batchMode && !currentProvider()) {
    if (state.providers.length && state.singleTagIds.length) throw new Error('所选标签下没有供应商，请更换或清空标签。');
    openSettings('providers'); throw new Error('请先保存一个供应商配置。');
  }
  if (!canReplace()) return;
  if (state.batchMode) { await startBatchGeneration(); return; }
  await syncModel(); resetTasks();
  invalidatePreview(); state.record = null; state.responseMetrics = {}; setCode('', false); setBusy(true);
  state.controller = new AbortController(); state.started = Date.now(); state.elapsed = 0;
  status('正在连接供应商…', 'running');
  progressTimer = setInterval(() => {
    state.elapsed = Math.floor((Date.now() - state.started) / 1000);
    status(progressLabel(state.generationProgress, state.code), 'running'); renderGenerationDetail();
  }, 500);
  let completed = false;
  try {
    const response = await fetch('/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': state.token }, body: JSON.stringify({ providerId: state.selectedProviderId, prompt: $('prompt').value.trim(), presetId: state.presetId || undefined }), signal: state.controller.signal });
    if (!response.ok) { const r = await response.json(); throw new Error(r.error || '生成请求失败。'); }
    const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
    function onEvent(line) {
      if (!line.trim()) return;
      const event = JSON.parse(line);
      if (event.progress) {
        state.generationProgress = { ...event.progress, receivedAt: Date.now() }; renderGenerationDetail();
        if (event.type === 'progress') status(progressLabel(state.generationProgress, state.code), 'running');
      }
      if (event.type === 'warning') error(event.error);
      if (event.type === 'metrics') { state.responseMetrics = event.metrics; renderResponseMetrics(); }
      if (event.type === 'delta') {
        state.code += event.text; state.dirty = true;
        const editor = $('code-editor'); const atBottom = editor.scrollTop + editor.clientHeight >= editor.scrollHeight - 60;
        editor.value = state.code; if (atBottom) editor.scrollTop = editor.scrollHeight; syncCode();
      } else if (event.type === 'done') {
        state.record = event.record; state.responseMetrics = event.record.responseMetrics || state.responseMetrics; setCode(event.code, false); completed = true;
      } else if (event.type === 'error') throw new Error(event.error);
    }
    try {
      while (true) {
        const { value, done } = await reader.read(); buffer += decoder.decode(value, { stream: !done });
        let end; while ((end = buffer.indexOf('\n')) >= 0) { onEvent(buffer.slice(0, end)); buffer = buffer.slice(end + 1); }
        if (done) { if (buffer.trim()) onEvent(buffer); break; }
      }
    } finally { await reader.cancel().catch(() => {}); }
    if (!completed) throw new Error('连接已结束，但没有收到完成结果。可重试生成。');
    clearInterval(progressTimer); await refreshState();
    status('生成完成，已自动保存 · ' + Math.floor((Date.now() - state.started) / 1000) + ' 秒');
    await preview(); setTab('preview'); toast('作品已保存到本地');
  } catch (e) {
    if (state.generationProgress) state.generationProgress = { ...state.generationProgress, phase: e.name === 'AbortError' ? 'stopped' : 'error', elapsedMs: Date.now() - state.started };
    if (e.name === 'AbortError') { status('已停止，收到的代码已保留'); }
    else { status(completed ? '作品已保存，预览未完成' : '生成未完成，可重试', 'failed'); error(e.message); }
    if (state.code && !completed) setTab('code');
  } finally {
    clearInterval(progressTimer); state.controller = null; setBusy(false); renderGenerationDetail();
    if (!state.code) $('empty-state').hidden = false;
  }
}
async function startBatchGeneration() {
  if (!state.batchSupported) throw new Error('后台服务尚未更新，请关闭并重新启动工作台，再刷新页面。');
  const providers = state.providers.filter(p => state.batchProviderIds.includes(p.id));
  if (!providers.length) throw new Error('请至少勾选一家供应商。');
  state.batchPrompt = $('prompt').value.trim(); state.batchPresetId = state.presetId;
  state.tasks = providers.map(p => ({ providerId: p.id, name: p.name, model: p.model, code: '', record: null, responseMetrics: {}, dirty: false, status: 'running', error: '' }));
  state.activeTaskId = providers[0].id; state.batchSelectionManual = false; state.generationProgress = null;
  invalidatePreview(); state.record = null; setCode('', false); setBusy(true); renderBatchResults();
  state.controller = new AbortController(); state.started = Date.now();
  const updateProgress = () => {
    const done = state.tasks.filter(task => task.status === 'done').length;
    const finished = state.tasks.filter(task => task.status !== 'running').length;
    status('并行生成 · ' + finished + ' / ' + providers.length + ' 已结束 · ' + done + ' 已保存 · ' + Math.floor((Date.now() - state.started) / 1000) + ' 秒', 'running');
    renderBatchResults();
  };
  updateProgress(); progressTimer = setInterval(updateProgress, 500);
  let completed = false, stopped = false;
  try {
    const response = await fetch('/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': state.token }, body: JSON.stringify({ providerIds: providers.map(p => p.id), prompt: state.batchPrompt, presetId: state.batchPresetId || undefined }), signal: state.controller.signal });
    if (!response.ok) { const result = await response.json(); throw new Error(result.error || '批量生成请求失败。'); }
    const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = '';
    function onEvent(line) {
      if (!line.trim()) return;
      const event = JSON.parse(line);
      if (event.type === 'batch_done') { completed = true; return; }
      if (event.type === 'warning') { error(event.error); return; }
      const task = state.tasks.find(task => task.providerId === event.providerId);
      if (!task) return;
      if (event.progress) task.progress = { ...event.progress, receivedAt: Date.now() };
      if (event.type === 'metrics') { task.responseMetrics = event.metrics; }
      if (event.type === 'delta') { task.code += event.text; task.dirty = true; }
      else if (event.type === 'done') { Object.assign(task, { code: event.code, record: event.record, responseMetrics: event.record.responseMetrics || task.responseMetrics, dirty: false, status: 'done' }); }
      else if (event.type === 'error') { task.status = 'error'; task.error = event.error; }
      const current = activeTask();
      if (!state.batchSelectionManual && task.code && task.providerId !== current?.providerId && (!current?.code || current.status === 'error' && task.status === 'done')) {
        selectTask(task.providerId, false).catch(e => error(e.message));
      }
      if (task.providerId === state.activeTaskId) {
        state.record = task.record;
        const editor = $('code-editor'), atBottom = editor.scrollTop + editor.clientHeight >= editor.scrollHeight - 60;
        setCode(task.code, task.dirty); if (atBottom) editor.scrollTop = editor.scrollHeight;
        syncTaskView();
        if (event.type === 'done') preview().catch(e => error('作品已保存，预览未完成：' + e.message));
      }
      updateProgress();
    }
    try {
      while (true) {
        const { value, done } = await reader.read(); buffer += decoder.decode(value, { stream: !done });
        let end; while ((end = buffer.indexOf('\n')) >= 0) { onEvent(buffer.slice(0, end)); buffer = buffer.slice(end + 1); }
        if (done) { if (buffer.trim()) onEvent(buffer); break; }
      }
    } finally { await reader.cancel().catch(() => {}); }
    if (!completed || state.tasks.some(task => task.status === 'running')) throw new Error('连接已结束，部分任务未收到完成结果。');
  } catch (e) {
    stopped = e.name === 'AbortError';
    state.tasks.filter(task => task.status === 'running').forEach(task => {
      task.status = stopped ? 'stopped' : 'error'; task.error = stopped ? '' : e.message;
      if (task.progress) task.progress = { ...task.progress, phase: task.status, elapsedMs: Date.now() - state.started };
    });
    if (!stopped) error(e.message);
  } finally {
    clearInterval(progressTimer); state.controller = null; renderBatchResults();
    const done = state.tasks.filter(task => task.status === 'done').length;
    const failed = state.tasks.filter(task => task.status === 'error').length;
    status((stopped ? '已停止 · ' : '批量生成结束 · ') + done + ' / ' + providers.length + ' 已保存' + (failed ? ' · ' + failed + ' 失败' : ''), failed ? 'failed' : '');
    try { await refreshState(); } catch (e) { error('刷新生成历史失败：' + e.message); }
    if (activeTask()?.status === 'done') {
      try { await preview(); setTab('preview'); } catch (e) { error('作品已保存，预览未完成：' + e.message); }
    } else if (state.code) setTab('code');
    setBusy(false); renderGenerationDetail();
  }
}
async function saveCopy() {
  clearError(); $('save-button').disabled = true;
  try {
    const task = activeTask();
    const result = await api('/api/save', { code: state.code, prompt: task ? state.batchPrompt : $('prompt').value.trim(), parentId: state.record?.id, providerId: task?.providerId || state.selectedProviderId || undefined, presetId: (task ? state.batchPresetId : state.presetId) || undefined });
    if (task) Object.assign(task, { code: result.code, record: result.record, dirty: false, status: 'done', error: '' });
    if (!task || task === activeTask()) { state.record = result.record; setCode(result.code, false); }
    renderBatchResults();
    await refreshState();
    status('已保存新副本'); toast('副本已保存');
  } finally { syncCode(); }
}
async function download() {
  if (!state.record || state.dirty) await saveCopy();
  const blob = new Blob([state.code], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = state.record.filename;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); toast('已发起 HTML 下载');
}
function filteredHistory() {
  const query = $('history-search').value.trim().toLowerCase();
  return state.history.filter(r => [r.prompt, r.providerName, r.model, r.title].some(x => x?.toLowerCase().includes(query)));
}
function syncHistoryControls() {
  const records = filteredHistory();
  $('history-manage').textContent = historyUI.managing ? '完成' : '管理';
  $('history-manage').setAttribute('aria-pressed', String(historyUI.managing));
  $('history-manage').disabled = historyUI.deleting || (!historyUI.managing && !state.history.length);
  $('history-selection-bar').hidden = !historyUI.managing;
  const all = $('history-select-all');
  all.checked = records.length > 0 && records.every(r => historyUI.selected.has(r.id));
  all.indeterminate = historyUI.selected.size > 0 && !all.checked;
  all.disabled = historyUI.deleting || !records.length;
  $('history-selection-count').textContent = '已选 ' + historyUI.selected.size + ' 项';
  $('history-delete-selected').disabled = historyUI.deleting || !historyUI.selected.size;
  $('history-search').disabled = historyUI.deleting;
  $('history-list').setAttribute('aria-busy', String(historyUI.deleting));
  document.querySelectorAll('.history-row').forEach(row => {
    row.classList.toggle('selected', historyUI.selected.has(row.dataset.id));
    const check = row.querySelector('input[type="checkbox"]');
    if (check) { check.checked = historyUI.selected.has(row.dataset.id); check.disabled = historyUI.deleting; }
    row.querySelectorAll('button').forEach(button => button.disabled = historyUI.deleting);
  });
}
function requestHistoryDelete(ids) {
  if (historyUI.deleting) return;
  historyUI.deleteIds = [...new Set(ids)].filter(id => state.history.some(r => r.id === id));
  if (!historyUI.deleteIds.length) return;
  $('history-delete-summary').textContent = '确定删除 ' + historyUI.deleteIds.length + ' 条历史记录？';
  $('history-delete-error').hidden = true;
  $('history-delete-dialog').showModal();
}
function closeHistoryDelete() {
  if (historyUI.deleting) return;
  $('history-delete-dialog').close();
  historyUI.deleteIds = [];
}
async function deleteHistory() {
  if (historyUI.deleting || !historyUI.deleteIds.length) return;
  historyUI.deleting = true;
  $('history-delete-error').hidden = true;
  $('history-delete-confirm').textContent = '正在删除…';
  ['history-delete-confirm', 'history-delete-cancel', 'history-delete-close'].forEach(id => $(id).disabled = true);
  syncHistoryControls();
  try {
    const result = await api('/api/history/delete', { ids: historyUI.deleteIds });
    state.history = result.history;
    historyUI.selected.clear();
    historyUI.deleteIds = [];
    $('history-delete-dialog').close();
    toast(result.deletedIds.length ? '已删除 ' + result.deletedIds.length + ' 条历史记录，本机文件已保留' : '所选记录已不在历史中');
  } catch (e) {
    $('history-delete-error').textContent = e.message || '删除未完成，请重试。';
    $('history-delete-error').hidden = false;
  } finally {
    historyUI.deleting = false;
    $('history-delete-confirm').textContent = '确认删除';
    ['history-delete-confirm', 'history-delete-cancel', 'history-delete-close'].forEach(id => $(id).disabled = false);
    renderHistory();
  }
}
function renderHistory() {
  $('history-count').textContent = state.history.length;
  const query = $('history-search').value.trim();
  const records = filteredHistory();
  const visibleIds = new Set(records.map(r => r.id));
  historyUI.selected.forEach(id => { if (!visibleIds.has(id)) historyUI.selected.delete(id); });
  if (!state.history.length) historyUI.managing = false;
  syncHistoryControls();
  const list = $('history-list'); list.replaceChildren();
  if (!records.length) { const el = document.createElement('div'); el.className = 'history-empty'; el.textContent = query ? '没有找到匹配的作品' : '还没有生成记录，完成的作品会自动保存在这里。'; list.append(el); return; }
  records.forEach(r => {
    const row = document.createElement('div'); row.className = 'history-row'; row.dataset.id = r.id;
    if (historyUI.managing) {
      const check = document.createElement('input'); check.type = 'checkbox'; check.className = 'history-checkbox';
      check.setAttribute('aria-label', '选择作品：' + r.title); check.checked = historyUI.selected.has(r.id); check.disabled = historyUI.deleting;
      check.addEventListener('change', () => { if (check.checked) historyUI.selected.add(r.id); else historyUI.selected.delete(r.id); syncHistoryControls(); });
      row.append(check);
    }
    row.classList.toggle('selected', historyUI.selected.has(r.id));
    const icon = document.createElement('div'); icon.className = 'history-file-icon'; icon.textContent = '</>';
    const details = document.createElement('div'); details.className = 'history-details';
    const title = document.createElement('div'); title.className = 'history-title'; title.textContent = r.title;
    const meta = document.createElement('div'); meta.className = 'history-meta'; meta.textContent = new Date(r.createdAt).toLocaleString('zh-CN', { hour12: false }) + ' · ' + r.providerName + (r.model ? ' / ' + r.model : '') + ' · ' + (r.bytes / 1024).toFixed(1) + ' KB' + (r.parentId ? ' · 修改副本' : '');
    details.append(title, meta);
    const open = document.createElement('button'); open.className = 'button secondary compact'; open.type = 'button'; open.textContent = '打开作品 ↗';
    open.addEventListener('click', safe(async () => {
      if (state.busy || !canReplace()) return;
      const result = await api('/api/result?id=' + encodeURIComponent(r.id));
      resetTasks(); invalidatePreview(); state.record = result.record; state.responseMetrics = result.record.responseMetrics || null; setCode(result.code, false);
      $('prompt').value = result.record.prompt; updatePrompt(); setView('workspace');
      status('已打开本地作品'); await preview(); setTab('preview');
    }));
    const actions = document.createElement('div'); actions.className = 'history-row-actions';
    open.disabled = historyUI.deleting; actions.append(open);
    if (!historyUI.managing) {
      const remove = document.createElement('button'); remove.className = 'button ghost danger compact'; remove.type = 'button'; remove.textContent = '删除';
      remove.setAttribute('aria-label', '删除作品历史：' + r.title); remove.disabled = historyUI.deleting;
      remove.addEventListener('click', () => requestHistoryDelete([r.id])); actions.append(remove);
    }
    row.append(icon, details, actions); list.append(row);
  });
}
function renderProviderList() {
  const list = $('provider-list'); list.replaceChildren();
  if (!state.providers.length) { const empty = document.createElement('p'); empty.className = 'provider-list-empty'; empty.textContent = '添加供应商后，可在创作台随时切换。'; list.append(empty); }
  state.providers.forEach(p => {
    const item = document.createElement('button'); item.type = 'button'; item.className = 'provider-item' + (state.settingsId === p.id ? ' active' : '');
    const name = document.createElement('strong'); name.textContent = p.name;
    const type = document.createElement('small'); type.textContent = p.type === 'responses' ? 'OpenAI Responses' : p.type === 'openai' ? 'OpenAI Compatible' : p.type === 'anthropic' ? 'Anthropic' : 'Google Gemini';
    const tags = document.createElement('small'); tags.textContent = state.tags.filter(tag => p.tagIds?.includes(tag.id)).map(tag => tag.name).join(' · ');
    item.append(name, type); if (tags.textContent) item.append(tags); item.addEventListener('click', () => { if (canLeaveProviderForm()) fillProvider(p.id); }); list.append(item);
  });
}
function providerFormValue() {
  return { id: $('provider-id').value || undefined, name: $('provider-name').value.trim(), type: $('provider-protocol').value, baseUrl: $('provider-base').value.trim(), apiKey: $('provider-key').value.trim(), model: $('provider-model').value.trim(), maxTokens: Number($('provider-tokens').value), tokenParameter: $('provider-token-parameter').value, tagIds: Array.from($('provider-tag-options').querySelectorAll('input:checked'), input => input.value) };
}
function canLeaveProviderForm() {
  return $('providers-settings').hidden || JSON.stringify(providerFormValue()) === state.savedProviderSnapshot || confirm('供应商配置尚未保存，是否放弃这些修改？');
}
function updateProtocolHint() {
  const type = $('provider-protocol').value;
  syncSettingsModels();
  $('token-parameter-field').hidden = type !== 'openai';
  $('base-hint').textContent = type === 'gemini' ? '填写基础地址，例如 https://generativelanguage.googleapis.com/v1beta。' : type === 'anthropic' ? '填写基础地址，或完整的 /messages 地址。' : type === 'responses' ? '填写基础地址，或完整的 /responses 地址。' : '填写基础地址，或完整的 /chat/completions 地址。';
}
function fillProvider(id = '') {
  clearError(); state.settingsId = id; const p = state.providers.find(x => x.id === id);
  $('provider-id').value = p?.id || ''; $('provider-name').value = p?.name || ''; $('provider-protocol').value = p?.type || 'openai';
  $('provider-base').value = p?.baseUrl || ''; $('provider-key').value = ''; $('provider-key').placeholder = p?.hasKey ? '已保存，留空保持不变' : '输入 API 密钥';
  $('provider-model').value = p?.model || ''; $('provider-tokens').value = p?.maxTokens ?? 64000;
  $('provider-token-parameter').value = p?.tokenParameter || 'max_tokens';
  $('delete-provider').hidden = !p;
  renderTagOptions('provider-tag-options', p?.tagIds || [], () => {});
  settingsModels.close(); updateProtocolHint(); renderProviderList();
  state.savedProviderSnapshot = JSON.stringify(providerFormValue());
}
function renderTagManagement() {
  const list = $('tag-management-list'); list.replaceChildren();
  if (!state.tags.length) {
    const empty = document.createElement('p'); empty.className = 'field-meta'; empty.textContent = '暂无标签，在上方添加。'; list.append(empty);
  }
  state.tags.forEach(tag => {
    const form = document.createElement('form'); form.className = 'tag-management-row'; form.dataset.tagId = tag.id;
    const input = document.createElement('input'); input.value = tag.name; input.required = true; input.maxLength = 50; input.setAttribute('aria-label', '标签名称：' + tag.name);
    const count = document.createElement('span'); count.className = 'tag-provider-count'; count.textContent = taggedProviders([tag.id]).length + ' 家供应商';
    const save = document.createElement('button'); save.type = 'submit'; save.className = 'button secondary compact'; save.textContent = '重命名';
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'button ghost danger compact'; remove.textContent = '删除'; remove.setAttribute('aria-label', '删除标签：' + tag.name);
    form.append(input, count, save, remove); list.append(form);
    form.addEventListener('submit', safe(async e => { e.preventDefault(); await changeTag('/api/tag', { id: tag.id, name: input.value.trim() }); }));
    remove.addEventListener('click', safe(async () => {
      if (!confirm('删除标签“' + tag.name + '”？供应商会保留，只移除这个标签。')) return;
      await changeTag('/api/tag/delete', { id: tag.id });
    }));
  });
}
async function changeTag(route, value) {
  if (state.tagSaving) return;
  clearError(); state.tagSaving = true;
  const controls = () => $('tags-settings').querySelectorAll('input, button');
  controls().forEach(el => el.disabled = true);
  try {
    await api(route, value); await refreshState(); fillProvider(state.settingsId); renderTagManagement();
    toast(route.endsWith('/delete') ? '标签已删除' : value.id ? '标签已重命名' : '标签已添加');
  } finally { state.tagSaving = false; controls().forEach(el => el.disabled = false); }
}
function networkFormValue() {
  const mode = $('network-mode').value;
  return { mode, url: mode === 'manual' ? $('network-url').value.trim() : state.network.url || '' };
}
function updateNetworkFields() {
  const mode = $('network-mode').value;
  $('manual-proxy-field').hidden = mode !== 'manual';
  $('network-url').disabled = mode !== 'manual'; $('network-url').required = mode === 'manual';
  $('system-proxy-panel').hidden = mode !== 'system';
}
function fillNetwork() {
  $('network-mode').value = state.network.mode; $('network-url').value = state.network.url;
  updateNetworkFields(); state.savedNetworkSnapshot = JSON.stringify(networkFormValue());
  const label = { direct: '直连', system: '跟随系统代理', manual: '手动代理' }[state.network.mode];
  $('network-saved-status').textContent = '已保存：' + label;
}
async function refreshSystemProxy() {
  const revision = ++state.networkRevision;
  $('refresh-system-proxy').disabled = true;
  $('system-proxy-status').textContent = '正在读取…'; $('system-proxy-status').classList.remove('failed');
  try {
    const result = await api('/api/network');
    if (revision !== state.networkRevision) return;
    const system = result.system;
    $('system-proxy-status').textContent = system.error || (!system.http && !system.https ? '系统代理已关闭，供应商请求将直连。' : 'HTTP：' + (system.http || '直连') + '\nHTTPS：' + (system.https || '直连'));
    $('system-proxy-status').classList.toggle('failed', Boolean(system.error));
  } finally { if (revision === state.networkRevision) $('refresh-system-proxy').disabled = false; }
}
function canLeaveSettingsPanel() {
  if (state.tagSaving || state.recordsSaving || state.backgroundSaving) return false;
  if (!$('background-settings').hidden && ($('degradation-background-enabled').value === 'true') !== state.degradationBackgroundEnabled) return confirm('后台运行设置尚未保存，是否放弃这些修改？');
  if (!$('records-settings').hidden && $('degradation-record-limit').value !== String(state.degradationRecordLimit)) return confirm('检测记录设置尚未保存，是否放弃这些修改？');
  if (!$('reasoning-settings').hidden && $('reasoning-level').value !== state.reasoningLevel) return confirm('推理等级尚未保存，是否放弃这些修改？');
  if (!$('network-settings').hidden && JSON.stringify(networkFormValue()) !== state.savedNetworkSnapshot) return confirm('代理设置尚未保存，是否放弃这些修改？');
  return canLeaveProviderForm();
}
function setSettingsTab(tab) {
  if (tab === 'reasoning') { $('reasoning-level').value = state.reasoningLevel; $('reasoning-saved-status').textContent = ''; }
  if (tab === 'records') { $('degradation-record-limit').value = state.degradationRecordLimit; $('records-saved-status').textContent = ''; }
  if (tab === 'background') { $('degradation-background-enabled').value = String(state.degradationBackgroundEnabled); $('background-saved-status').textContent = ''; }
  for (const name of ['providers', 'tags', 'storage', 'network', 'reasoning', 'records', 'background']) { $(name + '-settings').hidden = tab !== name; $(name + '-settings-tab').classList.toggle('active', tab === name); }
  $('settings-error').hidden = true; settingsModels.close();
}
function openSettings(tab = 'providers') {
  if (state.busy || state.auditBusy || state.degradationBusy) return;
  clearError(); fillProvider(state.selectedProviderId || ''); $('storage-path').value = state.outputDir; fillNetwork();
  renderTagManagement(); setSettingsTab(tab); $('settings-dialog').showModal();
}
async function saveProvider(e) {
  e.preventDefault(); clearError(); const button = $('save-provider'); button.disabled = true;
  try {
    const result = await api('/api/provider', providerFormValue());
    await refreshState(); fillProvider(result.provider.id); toast('供应商配置已保存');
  } finally { button.disabled = false; }
}
const workspaceModels = new ModelPicker('model-input', 'workspace-models', 'load-models', payload => api('/api/models', payload));
const settingsModels = new ModelPicker('provider-model', 'settings-models', 'settings-load-models', payload => api('/api/models', payload));
function syncSettingsModels() {
  const form = providerFormValue();
  const payload = { id: form.id, type: form.type, baseUrl: form.baseUrl };
  if (form.apiKey) payload.apiKey = form.apiKey;
  settingsModels.setContext(payload);
}
for (const id of ['provider-base', 'provider-key']) $(id).addEventListener('input', syncSettingsModels);
$('prompt').addEventListener('input', updatePrompt);
$('dismiss-error').addEventListener('click', clearError);
$('workspace-nav').addEventListener('click', () => setView('workspace'));
$('history-nav').addEventListener('click', () => setView('history'));
$('degradation-nav').addEventListener('click', () => setView('degradation'));
$('probe-nav').addEventListener('click', () => setView('probe'));
$('history-search').addEventListener('input', () => { historyUI.selected.clear(); renderHistory(); });
$('history-manage').addEventListener('click', () => { historyUI.managing = !historyUI.managing; historyUI.selected.clear(); renderHistory(); });
$('history-select-all').addEventListener('change', () => {
  historyUI.selected.clear();
  if ($('history-select-all').checked) filteredHistory().forEach(r => historyUI.selected.add(r.id));
  syncHistoryControls();
});
$('history-delete-selected').addEventListener('click', () => requestHistoryDelete([...historyUI.selected]));
$('history-delete-cancel').addEventListener('click', closeHistoryDelete);
$('history-delete-close').addEventListener('click', closeHistoryDelete);
$('history-delete-dialog').addEventListener('cancel', e => { e.preventDefault(); closeHistoryDelete(); });
$('history-delete-confirm').addEventListener('click', deleteHistory);
$('preview-tab').addEventListener('click', () => setTab('preview'));
$('code-tab').addEventListener('click', () => setTab('code'));
[$('preview-tab'), $('code-tab')].forEach(el => el.addEventListener('keydown', e => { if (['ArrowLeft', 'ArrowRight'].includes(e.key)) { e.preventDefault(); const tab = el.id === 'preview-tab' ? 'code' : 'preview'; setTab(tab); $(tab + '-tab').focus(); } }));
$('settings-button').addEventListener('click', () => openSettings());
$('manage-provider').addEventListener('click', () => openSettings());
$('path-settings').addEventListener('click', () => openSettings('storage'));
function closeSettings() { if (canLeaveSettingsPanel()) { settingsModels.close(); $('settings-dialog').close(); $('provider-key').value = ''; syncSettingsModels(); } }
$('close-settings').addEventListener('click', closeSettings);
$('settings-dialog').addEventListener('cancel', e => { e.preventDefault(); closeSettings(); });
$('providers-settings-tab').addEventListener('click', () => { if (canLeaveSettingsPanel()) { fillProvider(state.settingsId); fillNetwork(); setSettingsTab('providers'); } });
function openTagSettings() {
  if (!canLeaveSettingsPanel()) return;
  fillProvider(state.settingsId); fillNetwork(); renderTagManagement(); setSettingsTab('tags');
}
$('tags-settings-tab').addEventListener('click', openTagSettings);
$('manage-tags').addEventListener('click', openTagSettings);
$('tag-form').addEventListener('submit', safe(async e => {
  e.preventDefault(); await changeTag('/api/tag', { name: $('tag-name').value.trim() }); $('tag-name').value = ''; $('tag-name').focus();
}));
$('storage-settings-tab').addEventListener('click', () => { if (canLeaveSettingsPanel()) { fillNetwork(); setSettingsTab('storage'); } });
$('network-settings-tab').addEventListener('click', safe(async () => { if (canLeaveSettingsPanel()) { fillNetwork(); setSettingsTab('network'); if (state.network.mode === 'system') await refreshSystemProxy(); } }));
$('reasoning-settings-tab').addEventListener('click', () => { if (canLeaveSettingsPanel()) { $('reasoning-level').value = state.reasoningLevel; setSettingsTab('reasoning'); } });
$('reasoning-form').addEventListener('submit', safe(async e => { e.preventDefault(); $('save-reasoning').disabled = true; try { await api('/api/settings', { reasoningLevel: $('reasoning-level').value }); await refreshState(); $('reasoning-saved-status').textContent = '已保存：' + state.reasoningLevel; toast('默认推理等级已保存'); } finally { $('save-reasoning').disabled = false; } }));
$('background-settings-tab').addEventListener('click', () => { if (canLeaveSettingsPanel()) setSettingsTab('background'); });
$('background-form').addEventListener('submit', safe(async e => {
  e.preventDefault(); clearError();
  if (state.backgroundSaving) return;
  state.backgroundSaving = true; $('save-background').disabled = true; $('degradation-background-enabled').disabled = true;
  $('background-saved-status').textContent = '';
  try {
    await api('/api/settings', { degradationBackgroundEnabled: $('degradation-background-enabled').value === 'true' });
    await refreshState();
    $('degradation-background-enabled').value = String(state.degradationBackgroundEnabled);
    $('background-saved-status').textContent = state.degradationBackgroundEnabled ? '已保存：后台运行已开启' : '已保存：后台运行已关闭';
    toast('后台运行设置已保存');
  } finally { state.backgroundSaving = false; $('save-background').disabled = false; $('degradation-background-enabled').disabled = false; }
}));
$('records-settings-tab').addEventListener('click', () => { if (canLeaveSettingsPanel()) setSettingsTab('records'); });
$('records-form').addEventListener('submit', safe(async e => {
  e.preventDefault(); clearError();
  if (state.recordsSaving) return;
  const limit = Number($('degradation-record-limit').value);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('检测记录保留数量需为有效的正整数。');
  if (limit < state.degradationRecordLimit && !confirm('将最多保留最新 ' + limit + ' 条检测记录，超出的旧记录会被删除。是否保存？')) return;
  state.recordsSaving = true; $('save-records').disabled = true; $('degradation-record-limit').disabled = true;
  $('records-saved-status').textContent = '';
  try {
    await api('/api/settings', { degradationRecordLimit: limit }); await refreshState();
    $('degradation-record-limit').value = state.degradationRecordLimit;
    $('records-saved-status').textContent = '已保存：最多保留 ' + state.degradationRecordLimit + ' 条';
    toast('检测记录设置已保存');
  } finally { state.recordsSaving = false; $('save-records').disabled = false; $('degradation-record-limit').disabled = false; }
}));
$('network-mode').addEventListener('change', safe(async () => { clearError(); updateNetworkFields(); if ($('network-mode').value === 'system') await refreshSystemProxy(); }));
$('refresh-system-proxy').addEventListener('click', safe(refreshSystemProxy));
$('network-form').addEventListener('submit', safe(async e => {
  e.preventDefault(); clearError(); $('save-network').disabled = true;
  try { await api('/api/settings', { network: networkFormValue() }); await refreshState(); toast('代理设置已保存，下次供应商请求生效'); }
  finally { $('save-network').disabled = false; }
}));
$('add-provider').addEventListener('click', () => { if (canLeaveProviderForm()) { fillProvider(); $('provider-name').focus(); } });
$('provider-protocol').addEventListener('change', updateProtocolHint);
$('provider-form').addEventListener('submit', safe(saveProvider));
$('delete-provider').addEventListener('click', safe(async () => {
  const p = state.providers.find(x => x.id === state.settingsId);
  if (!p || !confirm('删除供应商“' + p.name + '”的本地配置？已生成的作品会保留。')) return;
  await api('/api/provider/delete', { id: p.id }); await refreshState(); fillProvider(state.selectedProviderId || ''); toast('供应商配置已删除');
}));
$('provider-select').addEventListener('change', safe(async () => {
  clearError();
  try { await api('/api/settings', { selectedProviderId: $('provider-select').value }); state.selectedProviderId = $('provider-select').value; renderProviders(); }
  catch (e) { renderProviders(); throw e; }
}));
$('model-input').addEventListener('change', safe(async () => { clearError(); await syncModel(); toast('默认模型已更新'); }));
$('storage-form').addEventListener('submit', safe(async e => {
  e.preventDefault(); clearError(); $('save-storage').disabled = true;
  try { await api('/api/settings', { outputDir: $('storage-path').value }); await refreshState(); toast('默认保存位置已更新'); }
  finally { $('save-storage').disabled = false; }
}));
$('browse-button').addEventListener('click', safe(async () => {
  clearError(); $('browse-button').disabled = true; $('browse-button').textContent = '正在选择…';
  try { const result = await api('/api/browse', {}); if (result.path) $('storage-path').value = result.path; }
  finally { $('browse-button').disabled = false; $('browse-button').textContent = '选择文件夹'; }
}));
$('batch-mode').addEventListener('change', () => {
  state.batchMode = $('batch-mode').checked;
  if (state.batchMode && !state.batchProviderIds.length) state.batchProviderIds = state.batchTagIds.length ? taggedProviders(state.batchTagIds).map(p => p.id) : currentProvider() ? [state.selectedProviderId] : [];
  renderProviders();
});
$('clear-workspace-tags').addEventListener('click', () => {
  if (state.batchMode) { state.batchTagIds = []; state.batchProviderIds = []; }
  else state.singleTagIds = [];
  renderProviders();
});
$('batch-select-all').addEventListener('click', () => {
  state.batchProviderIds = state.batchProviderIds.length === state.providers.length ? [] : state.providers.map(p => p.id);
  renderBatchProviders();
});
$('generate-button').addEventListener('click', safe(startGeneration));
$('stop-button').addEventListener('click', () => { state.controller?.abort(); });
$('save-button').addEventListener('click', safe(saveCopy));
$('download-button').addEventListener('click', safe(download));
$('refresh-preview').addEventListener('click', safe(async () => { await preview(); setTab('preview'); toast('预览已更新'); }));
$('preview-size').addEventListener('change', () => { $('preview-frame').className = $('preview-size').value === 'fit' ? '' : 'size-' + $('preview-size').value; });
$('code-editor').addEventListener('input', () => { state.code = $('code-editor').value; state.dirty = true; rememberTask(); syncCode(); scheduleBatchResultsRender(); });
$('code-editor').addEventListener('keydown', e => {
  if (e.key === 'Tab' && !state.busy) { e.preventDefault(); const el = e.currentTarget; const start = el.selectionStart, end = el.selectionEnd; el.setRangeText('  ', start, end, 'end'); el.dispatchEvent(new Event('input')); }
});
$('copy-button').addEventListener('click', safe(async () => { await navigator.clipboard.writeText(state.code); toast('代码已复制'); }));
$('new-button').addEventListener('click', () => {
  if (!canReplace()) return;
  clearError(); resetTasks(); invalidatePreview(); state.record = null; state.responseMetrics = null; setCode('', false); $('prompt').value = ''; updatePrompt(); $('empty-state').hidden = false; setTab('preview'); status('准备就绪'); $('prompt').focus();
});
document.querySelectorAll('[data-example]').forEach(el => el.addEventListener('click', () => { const preset = state.presets.find(p => p.id === el.dataset.example); if (!preset) return; $('prompt').value = preset.prompt; updatePrompt(); $('prompt').focus(); }));
document.addEventListener('keydown', safe(async e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !$('settings-dialog').open && !state.busy && $('audit-view').hidden) { e.preventDefault(); await startGeneration(); } }));
window.addEventListener('beforeunload', e => { if (hasUnsavedCode() || state.busy || state.auditBusy) { e.preventDefault(); e.returnValue = ''; } });
(async () => {
  $('generate-button').disabled = true;
  try {
    await refreshState(); try { $('prompt').value = localStorage.getItem('html-studio-prompt') || ''; } catch {}
    updatePrompt(); syncCode(); $('generate-button').disabled = false;
  } catch (e) { status('本地服务未连接', 'failed'); error(e.message); }
})();
