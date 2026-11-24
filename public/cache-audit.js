'use strict';
const auditUI = { busy: false, initialized: false, tagIds: [], providerIds: [], tasks: [], controller: null, rounds: 0 };
const auditNumber = value => value === null || value === undefined ? '未返回' : value.toLocaleString();
const auditRate = value => value === null || value === undefined ? '—' : (value * 100).toFixed(1) + '%';
function auditProviders() { return auditUI.tagIds.length ? taggedProviders(auditUI.tagIds) : state.providers; }
function renderAuditInputs() {
  if (!auditUI.initialized && state.token) { auditUI.providerIds = state.selectedProviderId ? [state.selectedProviderId] : []; auditUI.initialized = true; }
  auditUI.tagIds = auditUI.tagIds.filter(id => state.tags.some(t => t.id === id));
  auditUI.providerIds = auditUI.providerIds.filter(id => state.providers.some(p => p.id === id));
  const locked = auditUI.busy || state.busy;
  renderTagOptions('audit-tag-options', auditUI.tagIds, (id, checked) => {
    auditUI.tagIds = checked ? [...auditUI.tagIds, id] : auditUI.tagIds.filter(x => x !== id);
    auditUI.providerIds = auditProviders().map(p => p.id); renderAuditInputs();
  }, true);
  $('audit-tag-options').querySelectorAll('input').forEach(el => el.disabled = locked);
  const providers = auditProviders(), list = $('audit-provider-list');
  const focusedId = list.contains(document.activeElement) ? document.activeElement.value : null;
  list.replaceChildren();
  if (!providers.length) {
    const empty = document.createElement('p'); empty.className = 'batch-provider-empty'; empty.textContent = state.providers.length ? '所选标签下没有供应商。' : '请先在“管理”中添加供应商。'; list.append(empty);
  }
  providers.forEach(p => {
    const label = document.createElement('label'); label.className = 'batch-provider-option';
    const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.value = p.id; checkbox.checked = auditUI.providerIds.includes(p.id); checkbox.disabled = locked;
    const info = document.createElement('span'), name = document.createElement('strong'), model = document.createElement('small'); name.textContent = p.name; model.textContent = p.model;
    info.append(name, model); label.append(checkbox, info); list.append(label);
    checkbox.addEventListener('change', () => { auditUI.providerIds = checkbox.checked ? [...auditUI.providerIds, p.id] : auditUI.providerIds.filter(id => id !== p.id); renderAuditInputs(); });
    if (focusedId === p.id) checkbox.focus();
  });
  $('audit-selection-count').textContent = '已选 ' + auditUI.providerIds.length + ' 家';
  $('audit-select-all').textContent = providers.length && providers.every(p => auditUI.providerIds.includes(p.id)) ? '取消全选' : '全选';
  $('audit-select-all').disabled = locked || !providers.length;
  $('audit-clear-tags').disabled = locked || !auditUI.tagIds.length;
  for (const id of ['audit-rounds', 'audit-interval', 'audit-output', 'audit-content', 'audit-length', 'audit-append', 'audit-manage']) $(id).disabled = locked;
  $('audit-start').disabled = locked || !state.token || !auditUI.providerIds.length;
  $('audit-stop').hidden = !auditUI.busy;
  $('audit-plan').textContent = auditUI.providerIds.length + ' 家 × ' + ($('audit-rounds').value || '0') + ' 轮，供应商间并行，每家逐轮叠加。请求按供应商价格计费。';
}
function auditTaskStatus(task) {
  if (task.status === 'running') return '第 ' + task.round + ' / ' + auditUI.rounds + ' 轮';
  if (task.status === 'pending') return '等待测试';
  if (task.status === 'stopped') return '已停止';
  if (task.status === 'error') return '测试失败';
  const missing = task.samples.some(s => s.usage?.status === 'missing');
  const invalid = task.samples.some(s => s.usage?.status === 'invalid');
  return invalid ? '用量异常' : missing ? '字段未返回' : '已完成';
}
function auditCell(row, value, className = '') {
  const cell = document.createElement('td'); cell.textContent = value; cell.className = className; row.append(cell); return cell;
}
function renderAuditResults() {
  const tasks = auditUI.tasks;
  $('audit-empty').hidden = tasks.length > 0; $('audit-summary-wrap').hidden = !tasks.length; $('audit-formula').hidden = !tasks.length;
  const body = $('audit-summary-body'); body.replaceChildren();
  let finished = 0;
  tasks.forEach(task => {
    finished += task.samples.length;
    const row = document.createElement('tr'), name = auditCell(row, '');
    const title = document.createElement('strong'), model = document.createElement('small'); title.textContent = task.name; model.textContent = task.model; name.append(title, model);
    auditCell(row, (task.summary?.measured || 0) + ' / ' + task.samples.length);
    auditCell(row, auditRate(task.summary?.hitRate)); auditCell(row, auditRate(task.summary?.followupHitRate), 'audit-rate');
    auditCell(row, auditTaskStatus(task), 'audit-state' + (task.status === 'error' ? ' failed' : '')); body.append(row);
  });
  $('audit-progress').textContent = tasks.length ? '已收到 ' + finished + ' / ' + tasks.length * auditUI.rounds + ' 轮' : '尚未开始';
  const details = $('audit-details');
  tasks.forEach(task => {
    let section = [...details.children].find(el => el.dataset.providerId === task.id);
    if (!section) {
      section = document.createElement('details'); section.className = 'audit-provider-detail'; section.dataset.providerId = task.id; section.open = true;
      const heading = document.createElement('summary'); heading.textContent = task.name + ' · 逐轮用量';
      const wrap = document.createElement('div'); wrap.className = 'audit-table-wrap'; wrap.tabIndex = 0; wrap.setAttribute('role', 'region'); wrap.setAttribute('aria-label', task.name + '逐轮数据');
      const table = document.createElement('table'); table.className = 'audit-table audit-round-table';
      const head = document.createElement('thead'), tr = document.createElement('tr');
      for (const text of ['轮次', '输入 Token', '缓存读取', '缓存写入', '命中率', '耗时', '用量数据']) { const th = document.createElement('th'); th.scope = 'col'; th.textContent = text; tr.append(th); }
      head.append(tr); table.append(head, document.createElement('tbody')); wrap.append(table); section.append(heading, wrap); details.append(section);
    }
    const rows = section.querySelector('tbody');
    while (rows.children.length < task.samples.length) {
      const sample = task.samples[rows.children.length], row = document.createElement('tr');
      const roundCell = auditCell(row, sample.round === 1 ? '首轮' : '第 ' + sample.round + ' 轮');
      if (sample.messageCount) { const size = document.createElement('small'); size.textContent = sample.messageCount + ' 条消息 · ' + (sample.requestBytes / 1024).toFixed(1) + ' KB'; roundCell.append(size); }
      if (sample.error) { const cell = auditCell(row, sample.error, 'audit-round-error'); cell.colSpan = 6; }
      else {
        const u = sample.usage;
        auditCell(row, auditNumber(u.inputTokens)); auditCell(row, auditNumber(u.cachedTokens)); auditCell(row, auditNumber(u.writeTokens));
        auditCell(row, u.status === 'invalid' ? '用量异常' : auditRate(u.hitRate), 'audit-rate');
        auditCell(row, (sample.elapsedMs / 1000).toFixed(2) + ' 秒');
        const cell = auditCell(row, ''), raw = document.createElement('details'); raw.className = 'audit-raw';
        const summary = document.createElement('summary'), pre = document.createElement('pre'); summary.textContent = u.status === 'missing' ? '字段未返回' : '原始用量'; pre.textContent = JSON.stringify(u.raw, null, 2); raw.append(summary, pre); cell.append(raw);
      }
      rows.append(row);
    }
    const continuation = task.samples.find(s => s.continuationError)?.continuationError;
    if ((task.error || continuation) && !section.querySelector('.audit-inline-error')) { const p = document.createElement('p'); p.className = 'audit-inline-error'; p.textContent = task.error || continuation; section.append(p); }
  });
}
async function startAudit(e) {
  e?.preventDefault();
  if (auditUI.busy || state.busy) return;
  if (!$('audit-form').reportValidity()) return;
  if (!auditUI.providerIds.length) throw new Error('请至少选择一家供应商。');
  const input = { providerIds: auditUI.providerIds, rounds: Number($('audit-rounds').value), intervalMs: Math.round(Number($('audit-interval').value) * 1000), maxTokens: Number($('audit-output').value), contentLength: Number($('audit-length').value), appendLength: Number($('audit-append').value), content: $('audit-content').value };
  clearError(); auditUI.busy = true; state.auditBusy = true; auditUI.rounds = input.rounds;
  auditUI.controller = new AbortController(); auditUI.tasks = []; $('audit-details').replaceChildren();
  $('audit-status').textContent = '正在连接…'; renderAuditInputs(); renderAuditResults();
  $('generate-button').disabled = true; $('settings-button').disabled = true;
  let complete = false;
  function onEvent(line) {
    const event = JSON.parse(line);
    if (event.type === 'start') {
      auditUI.tasks = event.providers.map(p => ({ ...p, samples: [], status: 'pending' }));
      $('audit-status').textContent = '审计中，可随时停止。';
    }
    const task = auditUI.tasks.find(p => p.id === event.providerId);
    if (task && event.type === 'round_start') { task.status = 'running'; task.round = event.round; }
    if (task && event.type === 'sample') { task.samples.push(event.sample); task.summary = event.summary; if (event.sample.error || event.sample.continuationError) task.status = 'error'; }
    if (task && event.type === 'provider_done') { task.summary = event.summary; task.status = task.samples.some(s => s.error || s.continuationError) ? 'error' : 'done'; }
    if (task && event.type === 'provider_error') { task.status = 'error'; task.error = event.error; }
    if (event.type === 'done') complete = true;
    renderAuditResults();
  }
  try {
    const response = await fetch('/api/cache-audit', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Local-Token': state.token }, body: JSON.stringify(input), signal: auditUI.controller.signal });
    if (!response.ok) { const result = await response.json(); throw new Error(result.error || '审计启动失败。'); }
    const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = '';
    try {
      while (true) {
        const { value, done } = await reader.read(); buffer += decoder.decode(value, { stream: !done });
        let end;
        while ((end = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1); if (line) onEvent(line); }
        if (done) { if (buffer.trim()) onEvent(buffer); break; }
      }
    } finally { await reader.cancel().catch(() => {}); }
    if (!complete) throw new Error('审计连接中断，已收到的数据已保留。');
    const failures = auditUI.tasks.filter(t => t.status === 'error').length;
    $('audit-status').textContent = failures ? '审计结束，' + failures + ' 家测试失败。' : '审计完成。';
  } catch (err) {
    const stopped = auditUI.controller.signal.aborted;
    for (const task of auditUI.tasks) if (['pending', 'running'].includes(task.status)) task.status = stopped ? 'stopped' : 'error';
    $('audit-status').textContent = stopped ? '已停止，已收到的数据已保留。' : '审计未完成。';
    if (!stopped) error(err.message);
  } finally {
    auditUI.busy = false; state.auditBusy = false; auditUI.controller = null;
    $('generate-button').disabled = state.busy; $('settings-button').disabled = state.busy;
    renderAuditInputs(); renderAuditResults();
  }
}
$('audit-nav').addEventListener('click', () => setView('audit'));
$('audit-manage').addEventListener('click', () => openSettings());
$('audit-clear-tags').addEventListener('click', () => { auditUI.tagIds = []; auditUI.providerIds = []; renderAuditInputs(); });
$('audit-select-all').addEventListener('click', () => {
  const providers = auditProviders(); auditUI.providerIds = providers.every(p => auditUI.providerIds.includes(p.id)) ? [] : providers.map(p => p.id); renderAuditInputs();
});
$('audit-rounds').addEventListener('input', renderAuditInputs);
$('audit-form').addEventListener('submit', safe(startAudit));
$('audit-stop').addEventListener('click', () => auditUI.controller?.abort());
document.addEventListener('studio-state-change', renderAuditInputs);
document.addEventListener('keydown', safe(async e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !$('audit-view').hidden && !$('settings-dialog').open) { e.preventDefault(); await startAudit(); }
}));
window.addEventListener('hashchange', () => setView(location.hash.slice(1)));
setView(location.hash.slice(1)); renderAuditInputs();
