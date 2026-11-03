'use strict';
const $ = id => document.getElementById(id);
const types = { openai: 'OpenAI · Chat Completions', responses: 'OpenAI · Responses', anthropic: 'Anthropic · Claude', gemini: 'Google · Gemini' };
const state = { token: '', providers: [], selectedProviderId: '', outputDir: '', network: { mode: 'system', url: '' }, savedNetworkSnapshot: '', networkRevision: 0, history: [], presets: [], presetId: '', code: '', record: null, dirty: false, busy: false, controller: null, settingsId: '', previewRevision: 0, started: 0, elapsed: 0, savedProviderSnapshot: '' };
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
  Object.assign(state, { token: next.token, providers: next.providers, selectedProviderId: next.selectedProviderId, outputDir: next.outputDir, network: next.network || { mode: 'system', url: '' }, presets: next.presets || [], history: next.history });
  renderProviders(); renderHistory();
  $('output-path').textContent = state.outputDir; $('output-path').title = state.outputDir;
  $('storage-path').value = state.outputDir; fillNetwork();
  document.querySelectorAll('[data-example]').forEach(el => { const preset = state.presets.find(p => p.id === el.dataset.example); if (preset) el.textContent = preset.name + ' ↗'; });
}
function renderProviders() {
  const select = $('provider-select'); select.replaceChildren();
  if (!state.providers.length) select.add(new Option('请先添加供应商', ''));
  state.providers.forEach(p => select.add(new Option(p.name, p.id)));
  select.value = state.selectedProviderId;
  const p = currentProvider();
  $('model-input').value = p?.model || '';
  $('provider-type').textContent = p ? types[p.type] : '尚未配置供应商';
  $('model-input').disabled = !p || state.busy;
  $('load-models').disabled = !p || state.busy;
  $('provider-select').disabled = state.busy;
}
function status(text, kind = '') {
  $('status-text').textContent = text;
  $('generation-status').className = 'generation-status' + (kind ? ' ' + kind : '');
}
function syncCode() {
  const hasCode = Boolean(state.code.trim());
  $('save-button').disabled = !hasCode || state.busy;
  $('download-button').disabled = !hasCode || state.busy;
  $('refresh-preview').disabled = !hasCode || state.busy;
  $('copy-button').disabled = !hasCode;
  $('code-stats').textContent = hasCode ? state.code.length.toLocaleString() + ' 字符 · ' + state.code.split('\n').length.toLocaleString() + ' 行' : 'HTML · CSS · JavaScript';
  $('document-status').textContent = state.busy ? '生成中，完成后自动保存' : state.dirty ? '有未保存的修改' : state.record ? '已保存 · ' + state.record.filename : '尚无作品';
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
  renderProviders(); syncCode();
}
function setTab(tab) {
  const preview = tab === 'preview';
  $('preview-tab').classList.toggle('active', preview); $('code-tab').classList.toggle('active', !preview);
  $('preview-tab').setAttribute('aria-selected', String(preview)); $('code-tab').setAttribute('aria-selected', String(!preview));
  $('preview-panel').hidden = !preview; $('code-panel').hidden = preview;
}
function setView(view) {
  const workspace = view === 'workspace';
  $('workspace-view').hidden = !workspace; $('history-view').hidden = workspace;
  $('workspace-nav').classList.toggle('active', workspace); $('history-nav').classList.toggle('active', !workspace);
  if (!workspace) renderHistory();
}
function canReplace() { return !state.dirty || confirm('当前代码有未保存的修改，继续会替换编辑区。是否继续？'); }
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
  if (state.busy) return;
  clearError();
  if (!$('prompt').value.trim()) { $('prompt').focus(); throw new Error('先写下你想生成的内容。'); }
  if (!currentProvider()) { openSettings('providers'); throw new Error('请先保存一个供应商配置。'); }
  if (!canReplace()) return;
  await syncModel();
  invalidatePreview(); state.record = null; setCode('', false); setBusy(true);
  state.controller = new AbortController(); state.started = Date.now(); state.elapsed = 0;
  status('正在连接供应商…', 'running');
  progressTimer = setInterval(() => {
    state.elapsed = Math.floor((Date.now() - state.started) / 1000);
    status((state.code ? '已生成 ' + state.code.length.toLocaleString() + ' 字符' : '等待模型输出') + ' · ' + state.elapsed + ' 秒', 'running');
  }, 500);
  let completed = false;
  try {
    const response = await fetch('/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': state.token }, body: JSON.stringify({ providerId: state.selectedProviderId, prompt: $('prompt').value.trim(), presetId: state.presetId || undefined }), signal: state.controller.signal });
    if (!response.ok) { const r = await response.json(); throw new Error(r.error || '生成请求失败。'); }
    const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
    function onEvent(line) {
      if (!line.trim()) return;
      const event = JSON.parse(line);
      if (event.type === 'delta') {
        state.code += event.text; state.dirty = true;
        const editor = $('code-editor'); const atBottom = editor.scrollTop + editor.clientHeight >= editor.scrollHeight - 60;
        editor.value = state.code; if (atBottom) editor.scrollTop = editor.scrollHeight; syncCode();
      } else if (event.type === 'done') {
        state.record = event.record; setCode(event.code, false); completed = true;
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
    if (e.name === 'AbortError') { status('已停止，收到的代码已保留'); }
    else { status(completed ? '作品已保存，预览未完成' : '生成未完成，可重试', 'failed'); error(e.message); }
    if (state.code && !completed) setTab('code');
  } finally {
    clearInterval(progressTimer); state.controller = null; setBusy(false);
    if (!state.code) $('empty-state').hidden = false;
  }
}
async function saveCopy() {
  clearError(); $('save-button').disabled = true;
  try {
    const result = await api('/api/save', { code: state.code, prompt: $('prompt').value.trim(), parentId: state.record?.id, presetId: state.presetId || undefined });
    state.record = result.record; setCode(result.code, false); await refreshState();
    status('已保存新副本'); toast('副本已保存');
  } finally { syncCode(); }
}
function download() {
  const blob = new Blob([state.code], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = state.record?.filename || 'index.html';
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); toast('已发起 HTML 下载');
}
function renderHistory() {
  $('history-count').textContent = state.history.length;
  const query = $('history-search').value.trim().toLowerCase();
  const records = state.history.filter(r => [r.prompt, r.providerName, r.model, r.title].some(x => x?.toLowerCase().includes(query)));
  const list = $('history-list'); list.replaceChildren();
  if (!records.length) { const el = document.createElement('div'); el.className = 'history-empty'; el.textContent = query ? '没有找到匹配的作品' : '还没有生成记录，完成的作品会自动保存在这里。'; list.append(el); return; }
  records.forEach(r => {
    const row = document.createElement('div'); row.className = 'history-row';
    const icon = document.createElement('div'); icon.className = 'history-file-icon'; icon.textContent = '</>';
    const details = document.createElement('div'); details.className = 'history-details';
    const title = document.createElement('div'); title.className = 'history-title'; title.textContent = r.title;
    const meta = document.createElement('div'); meta.className = 'history-meta'; meta.textContent = new Date(r.createdAt).toLocaleString('zh-CN', { hour12: false }) + ' · ' + r.providerName + (r.model ? ' / ' + r.model : '') + ' · ' + (r.bytes / 1024).toFixed(1) + ' KB' + (r.parentId ? ' · 修改副本' : '');
    details.append(title, meta);
    const open = document.createElement('button'); open.className = 'button secondary compact'; open.type = 'button'; open.textContent = '打开作品 ↗';
    open.addEventListener('click', safe(async () => {
      if (state.busy || !canReplace()) return;
      const result = await api('/api/result?id=' + encodeURIComponent(r.id));
      invalidatePreview(); state.record = result.record; setCode(result.code, false);
      $('prompt').value = result.record.prompt; updatePrompt(); setView('workspace');
      status('已打开本地作品'); await preview(); setTab('preview');
    }));
    row.append(icon, details, open); list.append(row);
  });
}
function renderProviderList() {
  const list = $('provider-list'); list.replaceChildren();
  if (!state.providers.length) { const empty = document.createElement('p'); empty.className = 'provider-list-empty'; empty.textContent = '添加供应商后，可在创作台随时切换。'; list.append(empty); }
  state.providers.forEach(p => {
    const item = document.createElement('button'); item.type = 'button'; item.className = 'provider-item' + (state.settingsId === p.id ? ' active' : '');
    const name = document.createElement('strong'); name.textContent = p.name;
    const type = document.createElement('small'); type.textContent = p.type === 'responses' ? 'OpenAI Responses' : p.type === 'openai' ? 'OpenAI Compatible' : p.type === 'anthropic' ? 'Anthropic' : 'Google Gemini';
    item.append(name, type); item.addEventListener('click', () => { if (canLeaveProviderForm()) fillProvider(p.id); }); list.append(item);
  });
}
function providerFormValue() {
  return { id: $('provider-id').value || undefined, name: $('provider-name').value.trim(), type: $('provider-protocol').value, baseUrl: $('provider-base').value.trim(), apiKey: $('provider-key').value.trim(), model: $('provider-model').value.trim(), maxTokens: Number($('provider-tokens').value), tokenParameter: $('provider-token-parameter').value };
}
function canLeaveProviderForm() {
  return $('providers-settings').hidden || JSON.stringify(providerFormValue()) === state.savedProviderSnapshot || confirm('供应商配置尚未保存，是否放弃这些修改？');
}
function updateProtocolHint() {
  const type = $('provider-protocol').value;
  $('token-parameter-field').hidden = type !== 'openai';
  $('base-hint').textContent = type === 'gemini' ? '填写基础地址，例如 https://generativelanguage.googleapis.com/v1beta。' : type === 'anthropic' ? '填写基础地址，或完整的 /messages 地址。' : type === 'responses' ? '填写基础地址，或完整的 /responses 地址。' : '填写基础地址，或完整的 /chat/completions 地址。';
}
function fillProvider(id = '') {
  clearError(); state.settingsId = id; const p = state.providers.find(x => x.id === id);
  $('provider-id').value = p?.id || ''; $('provider-name').value = p?.name || ''; $('provider-protocol').value = p?.type || 'openai';
  $('provider-base').value = p?.baseUrl || ''; $('provider-key').value = ''; $('provider-key').placeholder = p?.hasKey ? '已保存，留空保持不变' : '输入 API 密钥';
  $('provider-model').value = p?.model || ''; $('provider-tokens').value = p?.maxTokens ?? 64000;
  $('provider-token-parameter').value = p?.tokenParameter || 'max_tokens';
  $('delete-provider').hidden = !p; $('settings-load-models').disabled = !p;
  $('settings-models').replaceChildren(); updateProtocolHint(); renderProviderList();
  state.savedProviderSnapshot = JSON.stringify(providerFormValue());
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
  if (!$('network-settings').hidden && JSON.stringify(networkFormValue()) !== state.savedNetworkSnapshot) return confirm('代理设置尚未保存，是否放弃这些修改？');
  return canLeaveProviderForm();
}
function setSettingsTab(tab) {
  for (const name of ['providers', 'storage', 'network']) { $(name + '-settings').hidden = tab !== name; $(name + '-settings-tab').classList.toggle('active', tab === name); }
  $('settings-error').hidden = true;
}
function openSettings(tab = 'providers') {
  if (state.busy) return;
  clearError(); fillProvider(state.selectedProviderId || ''); $('storage-path').value = state.outputDir; fillNetwork();
  setSettingsTab(tab); $('settings-dialog').showModal();
}
async function saveProvider(e) {
  e.preventDefault(); clearError(); const button = $('save-provider'); button.disabled = true;
  try {
    const result = await api('/api/provider', providerFormValue());
    await refreshState(); fillProvider(result.provider.id); toast('供应商配置已保存');
  } finally { button.disabled = false; }
}
async function loadModels(id, listId, buttonId) {
  if (!id) throw new Error('请先保存供应商配置。');
  const button = $(buttonId); button.disabled = true;
  try {
    const result = await api('/api/models', { id });
    if (!result.models.length) throw new Error('供应商没有返回模型列表，请手动填写模型 ID。');
    const list = $(listId); list.replaceChildren(); result.models.forEach(model => list.append(new Option(model, model)));
    toast('已读取 ' + result.models.length + ' 个模型，点击模型输入框选择');
  } finally { button.disabled = false; }
}
$('prompt').addEventListener('input', updatePrompt);
$('dismiss-error').addEventListener('click', clearError);
$('workspace-nav').addEventListener('click', () => setView('workspace'));
$('history-nav').addEventListener('click', () => setView('history'));
$('history-search').addEventListener('input', renderHistory);
$('preview-tab').addEventListener('click', () => setTab('preview'));
$('code-tab').addEventListener('click', () => setTab('code'));
[$('preview-tab'), $('code-tab')].forEach(el => el.addEventListener('keydown', e => { if (['ArrowLeft', 'ArrowRight'].includes(e.key)) { e.preventDefault(); const tab = el.id === 'preview-tab' ? 'code' : 'preview'; setTab(tab); $(tab + '-tab').focus(); } }));
$('settings-button').addEventListener('click', () => openSettings());
$('manage-provider').addEventListener('click', () => openSettings());
$('path-settings').addEventListener('click', () => openSettings('storage'));
function closeSettings() { if (canLeaveSettingsPanel()) { $('settings-dialog').close(); $('provider-key').value = ''; } }
$('close-settings').addEventListener('click', closeSettings);
$('settings-dialog').addEventListener('cancel', e => { e.preventDefault(); closeSettings(); });
$('providers-settings-tab').addEventListener('click', () => { if (canLeaveSettingsPanel()) { fillNetwork(); setSettingsTab('providers'); } });
$('storage-settings-tab').addEventListener('click', () => { if (canLeaveSettingsPanel()) { fillNetwork(); setSettingsTab('storage'); } });
$('network-settings-tab').addEventListener('click', safe(async () => { if (canLeaveSettingsPanel()) { fillNetwork(); setSettingsTab('network'); if (state.network.mode === 'system') await refreshSystemProxy(); } }));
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
  try { await api('/api/settings', { selectedProviderId: $('provider-select').value }); state.selectedProviderId = $('provider-select').value; $('workspace-models').replaceChildren(); renderProviders(); }
  catch (e) { renderProviders(); throw e; }
}));
$('model-input').addEventListener('change', safe(async () => { clearError(); await syncModel(); toast('默认模型已更新'); }));
$('load-models').addEventListener('click', safe(() => loadModels(state.selectedProviderId, 'workspace-models', 'load-models')));
$('settings-load-models').addEventListener('click', safe(async () => {
  if (JSON.stringify(providerFormValue()) !== state.savedProviderSnapshot) throw new Error('配置有修改，请先保存后再读取模型。');
  await loadModels(state.settingsId, 'settings-models', 'settings-load-models');
}));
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
$('generate-button').addEventListener('click', safe(startGeneration));
$('stop-button').addEventListener('click', () => { state.controller?.abort(); });
$('save-button').addEventListener('click', safe(saveCopy));
$('download-button').addEventListener('click', download);
$('refresh-preview').addEventListener('click', safe(async () => { await preview(); setTab('preview'); toast('预览已更新'); }));
$('preview-size').addEventListener('change', () => { $('preview-frame').className = $('preview-size').value === 'fit' ? '' : 'size-' + $('preview-size').value; });
$('code-editor').addEventListener('input', () => { state.code = $('code-editor').value; state.dirty = true; syncCode(); });
$('code-editor').addEventListener('keydown', e => {
  if (e.key === 'Tab' && !state.busy) { e.preventDefault(); const el = e.currentTarget; const start = el.selectionStart, end = el.selectionEnd; el.setRangeText('  ', start, end, 'end'); el.dispatchEvent(new Event('input')); }
});
$('copy-button').addEventListener('click', safe(async () => { await navigator.clipboard.writeText(state.code); toast('代码已复制'); }));
$('new-button').addEventListener('click', () => {
  if (!canReplace()) return;
  clearError(); invalidatePreview(); state.record = null; setCode('', false); $('prompt').value = ''; updatePrompt(); $('empty-state').hidden = false; setTab('preview'); status('准备就绪'); $('prompt').focus();
});
document.querySelectorAll('[data-example]').forEach(el => el.addEventListener('click', () => { const preset = state.presets.find(p => p.id === el.dataset.example); if (!preset) return; $('prompt').value = preset.prompt; updatePrompt(); $('prompt').focus(); }));
document.addEventListener('keydown', safe(async e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !$('settings-dialog').open && !state.busy) { e.preventDefault(); await startGeneration(); } }));
window.addEventListener('beforeunload', e => { if (state.dirty || state.busy) { e.preventDefault(); e.returnValue = ''; } });
(async () => {
  $('generate-button').disabled = true;
  try {
    await refreshState(); try { $('prompt').value = localStorage.getItem('html-studio-prompt') || ''; } catch {}
    updatePrompt(); syncCode(); $('generate-button').disabled = false;
  } catch (e) { status('本地服务未连接', 'failed'); error(e.message); }
})();
