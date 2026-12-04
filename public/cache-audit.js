'use strict';
const auditUI = { busy: false, initialized: false, tagIds: [], providerIds: [], tasks: [], controller: null, rounds: 0, runId: '', events: [], runs: [], parameters: null, historyRequest: 0 };
const auditNumber = value => value === null || value === undefined ? '未返回' : value.toLocaleString();
const auditRate = value => value === null || value === undefined ? '—' : (value * 100).toFixed(1) + '%';
const auditTime = value => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(value));
const auditRunStatus = status => ({ running: '进行中', done: '已完成', partial: '有失败', stopped: '已停止', interrupted: '已中断', log_error: '日志保存失败' })[status] || status;
const auditAnomalyLabel = anomaly => '计数' + (anomaly.kind === 'decrease' ? '下降 ' : '跃升 ') + (Math.abs(anomaly.change) * 100).toFixed(1) + '%';
const auditAnomalyText = anomaly => '第 ' + anomaly.previousRound + ' → ' + anomaly.round + ' 轮：输入 ' + auditNumber(anomaly.before) + ' → ' + auditNumber(anomaly.after) + ' Token（' + auditAnomalyLabel(anomaly) + '），请求 ' + (anomaly.previousBytes / 1024).toFixed(1) + ' → ' + (anomaly.requestBytes / 1024).toFixed(1) + ' KB';
async function auditLogRequest(query = '') {
  const response = await fetch('/api/cache-audit/runs' + query);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '日志读取失败。');
  return result;
}
function renderAuditHistory() {
  const select = $('audit-history'); select.replaceChildren();
  if (!auditUI.runs.some(run => run.id === auditUI.runId) && auditUI.runId) {
    const option = new Option('当前审计 · 进行中', auditUI.runId); select.add(option);
  }
  for (const run of auditUI.runs) select.add(new Option(auditTime(run.startedAt) + ' · ' + run.providerCount + ' 家 × ' + run.rounds + ' 轮 · ' + auditRunStatus(run.status), run.id));
  if (!select.options.length) select.add(new Option('暂无历史批次', ''));
  select.value = auditUI.runId; select.disabled = auditUI.busy || !auditUI.runs.length;
  for (const id of ['audit-export-csv', 'audit-export-json']) $(id).disabled = !auditUI.runId;
}
function renderAuditLog() {
  const events = auditUI.events, host = $('audit-log-events');
  const follow = host.scrollHeight - host.scrollTop - host.clientHeight < 40;
  if (host.dataset.runId !== auditUI.runId || !events.length) { host.replaceChildren(); host.dataset.runId = auditUI.runId; }
  if (!events.length) { const p = document.createElement('p'); p.className = 'field-meta'; p.textContent = '开始审计后，这里显示每轮状态、用量和错误。'; host.replaceChildren(p); }
  else {
    if (!host.querySelector('.audit-log-entry')) host.replaceChildren();
    for (const event of events.slice(host.children.length)) {
      const task = auditUI.tasks.find(t => t.id === event.providerId), sample = event.sample, u = sample?.usage;
      const prefix = task ? task.name + ' · ' + task.model + ' · ' : '';
      let message = ({ start: '审计开始', done: '审计结束', stopped: '审计已停止', interrupted: '审计已中断', log_error: '日志保存失败' })[event.type];
      if (event.type === 'round_start') message = prefix + '第 ' + event.round + ' 轮开始';
      if (event.type === 'sample') message = prefix + '第 ' + sample.round + ' 轮 · ' + (sample.elapsedMs / 1000).toFixed(2) + ' 秒 · ' + (sample.error || ('输入 ' + auditNumber(u?.inputTokens) + ' / 缓存读取 ' + auditNumber(u?.cachedTokens) + ' Token · ' + (u?.status === 'missing' ? '字段未返回' : u?.status === 'invalid' ? '用量异常' : '命中率 ' + auditRate(u?.hitRate)))) + (sample.continuationError ? ' · ' + sample.continuationError : '');
      if (event.type === 'provider_done') message = prefix + '测试结束 · 有效样本 ' + event.summary.measured + ' / ' + event.summary.completed;
      if (event.type === 'provider_error') message = prefix + event.error;
      if (event.error && event.type !== 'provider_error') message += ' · ' + event.error;
      const anomaly = sample && task ? CacheAuditAnalysis.anomalies(task.samples).find(item => item.round === sample.round) : null;
      if (anomaly) message += ' · ' + auditAnomalyText(anomaly);
      const row = document.createElement('div'); row.className = 'audit-log-entry' + (event.error || sample?.error || sample?.continuationError || u?.status === 'invalid' ? ' failed' : anomaly ? ' warning' : '');
      const time = document.createElement('time'), text = document.createElement('span');
      time.dateTime = event.at; time.textContent = auditTime(event.at).slice(11); time.title = auditTime(event.at) + '（北京时间）'; text.textContent = message || event.type;
      row.append(time, text); host.append(row);
    }
  }
  if (follow) host.scrollTop = host.scrollHeight;
  $('audit-log-count').textContent = events.length + ' 条';
  const p = auditUI.parameters;
  $('audit-log-meta').textContent = p ? '北京时间 · 每家 ' + p.rounds + ' 轮 · 间隔 ' + p.intervalMs / 1000 + ' 秒 · 输出上限 ' + p.maxTokens + ' Token · ' + (p.customContent ? '自定义首轮 ' + p.customContentLength : '内置首轮 ' + p.contentLength) + ' 字符 · 每轮追加 ' + p.appendLength + ' 字符 · 推理 ' + p.reasoningLevel : '';
}
async function loadAuditRun(id) {
  const request = ++auditUI.historyRequest;
  $('audit-log-status').textContent = '正在读取批次…';
  const { run } = await auditLogRequest('?id=' + encodeURIComponent(id));
  if (auditUI.busy || request !== auditUI.historyRequest) return;
  auditUI.runId = run.id; auditUI.tasks = run.tasks; auditUI.events = run.events; auditUI.parameters = run.parameters; auditUI.rounds = run.parameters.rounds;
  $('audit-details').replaceChildren(); renderAuditResults(); renderAuditHistory(); renderAuditLog();
  $('audit-status').textContent = '历史批次 · ' + auditRunStatus(run.status);
  $('audit-log-status').textContent = auditTime(run.startedAt) + ' · ' + auditRunStatus(run.status) + ' · 已保存在本机';
}
async function loadAuditHistory(restore = false) {
  try {
    const { runs } = await auditLogRequest(); auditUI.runs = runs;
    if (restore && !auditUI.busy && !auditUI.runId && runs.length) await loadAuditRun(runs[0].id);
    renderAuditHistory();
    if (!runs.length && !auditUI.busy) $('audit-log-status').textContent = '暂无本机日志';
  } catch (e) { $('audit-log-status').textContent = e.message; }
}
async function syncFinishedAudit() {
  if (!auditUI.runId || auditUI.events.some(event => event.type === 'log_error')) return;
  try {
    let run;
    for (let attempt = 0; attempt < 20; attempt++) {
      ({ run } = await auditLogRequest('?id=' + encodeURIComponent(auditUI.runId)));
      if (run.status !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (run.status !== 'running') {
      auditUI.events = run.events; auditUI.tasks = run.tasks; auditUI.parameters = run.parameters;
      renderAuditResults(); renderAuditLog();
    }
    $('audit-log-status').textContent = run.status === 'running' ? '正在保存结束状态，已收到的日志可导出。' : '日志已保存在本机，可查看历史或导出。';
  } catch (e) { $('audit-log-status').textContent = '结束状态同步失败：' + e.message; }
}
async function exportAuditLog(format) {
  if (!auditUI.runId) return;
  const response = await fetch('/api/cache-audit/runs?id=' + encodeURIComponent(auditUI.runId) + '&format=' + format);
  if (!response.ok) throw new Error((await response.json()).error || '日志导出失败。');
  const blob = await response.blob(), a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = '缓存审计-' + auditUI.runId + '.' + format; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  $('audit-log-status').textContent = '已导出 ' + format.toUpperCase() + (auditUI.busy ? '，包含当前已保存的记录。' : '。');
}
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
  if (task.status === 'interrupted') return '已中断';
  if (task.status === 'error') return '测试失败';
  return '已完成';
}
function auditCell(row, value, className = '') {
  const cell = document.createElement('td'); cell.textContent = value; cell.className = className; row.append(cell); return cell;
}
function renderAuditResults() {
  const tasks = auditUI.tasks;
  $('audit-empty').hidden = tasks.length > 0; $('audit-summary-wrap').hidden = !tasks.length; $('audit-formula').hidden = !tasks.length;
  const body = $('audit-summary-body'); body.replaceChildren();
  let finished = 0;
  const analyses = new Map(tasks.map(task => [task.id, CacheAuditAnalysis.summarize(task.samples)]));
  const anomalies = tasks.flatMap(task => analyses.get(task.id).anomalies.map(anomaly => ({ ...anomaly, providerId: task.id, name: task.name, model: task.model })));
  $('audit-anomalies').hidden = !anomalies.length;
  $('audit-anomaly-heading').textContent = anomalies.length ? new Set(anomalies.map(item => item.providerId)).size + ' 家出现 ' + anomalies.length + ' 次输入 Token 计数突变' : '';
  $('audit-anomaly-list').replaceChildren();
  for (const anomaly of anomalies) {
    const li = document.createElement('li'); li.textContent = anomaly.name + ' · ' + anomaly.model + ' · ' + auditAnomalyText(anomaly); $('audit-anomaly-list').append(li);
  }
  $('audit-anomaly-rules').textContent = CacheAuditAnalysis.rules;
  tasks.forEach(task => {
    const analysis = analyses.get(task.id);
    finished += task.samples.length;
    const row = document.createElement('tr'), name = auditCell(row, '');
    const title = document.createElement('strong'), model = document.createElement('small'); title.textContent = task.name; model.textContent = task.model; name.append(title, model);
    auditCell(row, auditRate(analysis.hitRate));
    const performance = analysis.followupHitRate === null ? (analysis.followupCompleted ? '后续数据未知' : '等待后续轮次')
      : analysis.followupHitRate > 0 ? '已命中 · ' + auditRate(analysis.followupHitRate) : '未命中 · 0.0%';
    auditCell(row, performance, analysis.followupHitRate > 0 ? 'audit-cache-hit' : 'audit-state');
    const coverage = auditCell(row, analysis.measured + ' / ' + analysis.completed + ' 轮有效', 'audit-coverage');
    const coverageDetail = document.createElement('small');
    const issues = [analysis.missing ? (analysis.missingFirstOnly ? '仅首轮缺字段' : '缺字段 ' + analysis.missing + ' 轮') : '', analysis.invalid ? '用量异常 ' + analysis.invalid + ' 轮' : '', analysis.failed ? '请求失败 ' + analysis.failed + ' 轮' : ''].filter(Boolean);
    coverageDetail.textContent = issues.join('；') || (analysis.completed ? '已收到轮次字段完整' : '等待用量');
    if (analysis.followupCompleted) coverageDetail.textContent += '；后续 ' + analysis.followupMeasured + ' / ' + analysis.followupCompleted + ' 轮有效';
    coverage.append(coverageDetail);
    if (issues.length) coverage.classList.add('audit-incomplete');
    const check = auditCell(row, analysis.anomalies.length ? '计数突变 ' + analysis.anomalies.length + ' 次' : analysis.completed < 2 ? '等待比较' : analysis.comparisonCount ? '未发现突变' : '缺少可比数据', analysis.anomalies.length ? 'audit-warning' : 'audit-state');
    check.title = CacheAuditAnalysis.rules;
    if (analysis.anomalies.length) {
      check.title = analysis.anomalies.map(auditAnomalyText).join('\n') + '\n' + CacheAuditAnalysis.rules;
      const jump = document.createElement('button'); jump.type = 'button'; jump.className = 'text-button audit-anomaly-jump'; jump.textContent = '查看轮次';
      jump.setAttribute('aria-label', '查看' + task.name + '的计数突变轮次');
      jump.addEventListener('click', () => {
        const section = [...$('audit-details').children].find(el => el.dataset.providerId === task.id);
        if (section) { section.open = true; section.querySelector('summary').focus(); section.querySelector('.audit-token-anomaly')?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
      });
      check.append(jump);
    }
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
    while (rows.querySelectorAll('tr[data-round]').length < task.samples.length) {
      const sample = task.samples[rows.querySelectorAll('tr[data-round]').length], row = document.createElement('tr');
      row.dataset.round = sample.round;
      const anomaly = analyses.get(task.id).anomalies.find(item => item.round === sample.round);
      if (anomaly) row.className = 'audit-token-anomaly';
      const roundCell = auditCell(row, sample.round === 1 ? '首轮' : '第 ' + sample.round + ' 轮');
      if (sample.messageCount) { const size = document.createElement('small'); size.textContent = sample.messageCount + ' 条消息 · ' + (sample.requestBytes / 1024).toFixed(1) + ' KB'; roundCell.append(size); }
      if (sample.error) { const cell = auditCell(row, sample.error, 'audit-round-error'); cell.colSpan = 6; }
      else {
        const u = sample.usage;
        const input = auditCell(row, auditNumber(u.inputTokens), anomaly ? 'audit-warning' : '');
        if (anomaly) { const badge = document.createElement('small'); badge.className = 'audit-warning-label'; badge.textContent = auditAnomalyLabel(anomaly); input.append(badge); }
        auditCell(row, auditNumber(u.cachedTokens)); auditCell(row, auditNumber(u.writeTokens));
        auditCell(row, u.status === 'invalid' ? '用量异常' : auditRate(u.hitRate), 'audit-rate');
        auditCell(row, (sample.elapsedMs / 1000).toFixed(2) + ' 秒');
        const cell = auditCell(row, ''), raw = document.createElement('details'); raw.className = 'audit-raw';
        const summary = document.createElement('summary'), pre = document.createElement('pre'); summary.textContent = u.status === 'missing' ? '字段未返回' : '原始用量'; pre.textContent = JSON.stringify(u.raw, null, 2); raw.append(summary);
        if (u.status === 'missing') {
          const missing = document.createElement('p'); missing.className = 'audit-missing-fields';
          missing.textContent = '供应商响应缺少：' + CacheAuditAnalysis.missingFields(task.type, u.raw).join('、') + '。本轮缓存效果未知。'; raw.append(missing);
        }
        raw.append(pre); cell.append(raw);
      }
      rows.append(row);
      if (anomaly) {
        const note = document.createElement('tr'); note.className = 'audit-anomaly-note';
        const cell = auditCell(note, auditAnomalyText(anomaly) + '。请求内容仍在增长，请核对供应商计数口径和上游路由记录。'); cell.colSpan = 7; rows.append(note);
      }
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
  auditUI.historyRequest++; auditUI.runId = ''; auditUI.events = [];
  auditUI.parameters = { ...input, content: undefined, customContent: Boolean(input.content.trim()), customContentLength: input.content.trim().length, reasoningLevel: state.reasoningLevel || 'high' };
  auditUI.controller = new AbortController(); auditUI.tasks = []; $('audit-details').replaceChildren();
  $('audit-log-status').textContent = '正在创建日志批次…'; renderAuditHistory(); renderAuditLog();
  $('audit-status').textContent = '正在连接…'; renderAuditInputs(); renderAuditResults();
  $('generate-button').disabled = true; $('settings-button').disabled = true;
  let complete = false;
  function onEvent(line) {
    const event = JSON.parse(line);
    auditUI.runId = event.runId || auditUI.runId; auditUI.events.push(event);
    if (event.type === 'log_error') { renderAuditLog(); throw new Error(event.error); }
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
    renderAuditResults(); renderAuditLog();
    if (event.type === 'start') { renderAuditHistory(); $('audit-log-status').textContent = '日志逐轮保存在本机，导出包含当前已保存的记录。'; }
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
    $('audit-log-status').textContent = auditUI.runId ? '正在同步本机日志…' : '本次未创建日志批次。';
    if (auditUI.events.some(event => event.type === 'log_error')) $('audit-log-status').textContent = '日志保存失败，审计已停止；历史中保留最后一次成功写入的数据。';
    await syncFinishedAudit();
    await loadAuditHistory();
    auditUI.busy = false; state.auditBusy = false; auditUI.controller = null;
    $('generate-button').disabled = state.busy; $('settings-button').disabled = state.busy;
    renderAuditInputs(); renderAuditResults(); renderAuditHistory();
  }
}
$('audit-history').addEventListener('change', safe(async () => { if (!auditUI.busy && $('audit-history').value) await loadAuditRun($('audit-history').value); }));
$('audit-export-csv').addEventListener('click', safe(() => exportAuditLog('csv')));
$('audit-export-json').addEventListener('click', safe(() => exportAuditLog('json')));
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
void loadAuditHistory(true);
