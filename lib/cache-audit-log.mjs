import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { toBeijingISO } from '../public/beijing-time.js';

export function auditRunSummary(run) {
  return { id: run.id, startedAt: run.startedAt, endedAt: run.endedAt, status: run.status, rounds: run.parameters.rounds,
    providerCount: run.tasks.length, sampleCount: run.tasks.reduce((n, task) => n + task.samples.length, 0) };
}
export async function createAuditLogStore(directory) {
  await fs.mkdir(directory, { recursive: true });
  let pending = Promise.resolve();
  const active = new Map();
  const file = id => {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('审计批次编号无效。');
    return path.join(directory, id + '.json');
  };
  async function write(run) {
    const target = file(run.id), temp = target + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(temp, JSON.stringify(run), { encoding: 'utf8', mode: 0o600 });
      await fs.rename(temp, target);
    } catch {
      await fs.unlink(temp).catch(() => {});
      throw new Error('审计日志写入失败，请检查数据目录的权限和剩余空间。');
    }
  }
  function locked(work) { const result = pending.then(work); pending = result.catch(() => {}); return result; }
  async function read(id) {
    try { return JSON.parse(await fs.readFile(file(id), 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') throw new Error('审计批次不存在。'); throw e; }
  }
  return {
    async recover() {
      const files = (await fs.readdir(directory)).filter(name => /^[0-9a-f-]{36}\.json$/.test(name));
      for (const name of files) {
        const run = await read(name.slice(0, -5));
        if (run.status === 'running') {
          run.status = 'interrupted'; run.endedAt = toBeijingISO();
          for (const task of run.tasks) if (['running', 'pending'].includes(task.status)) task.status = 'interrupted';
          run.events.push({ type: 'interrupted', at: run.endedAt, error: '服务重启，审计已中断。' });
          await write(run);
        }
      }
    },
    async create(input, providers, reasoningLevel) {
      const run = { version: 1, id: randomUUID(), startedAt: toBeijingISO(), endedAt: null, status: 'running',
        parameters: { rounds: input.rounds, intervalMs: input.intervalMs, maxTokens: input.maxTokens,
          contentLength: input.contentLength, appendLength: input.appendLength, customContent: Boolean(input.content?.trim()),
          customContentLength: input.content?.trim().length || 0, reasoningLevel },
        tasks: providers.map(p => ({ id: p.id, name: p.name, model: p.model, type: p.type, status: 'pending', samples: [] })), events: [] };
      await locked(() => write(run)); active.set(run.id, run); return run;
    },
    append(id, value) {
      return locked(async () => {
        const run = active.get(id);
        if (!run) throw new Error('审计批次未启动。');
        const event = { ...value, runId: id, at: toBeijingISO() };
        const task = run.tasks.find(task => task.id === event.providerId);
        if (task && event.type === 'round_start') { task.status = 'running'; task.round = event.round; }
        if (task && event.type === 'sample') { task.samples.push({ ...event.sample, at: event.at }); task.summary = event.summary; }
        if (task && event.type === 'provider_done') {
          task.summary = event.summary;
          task.status = task.samples.some(sample => sample.error || sample.continuationError) ? 'error' : 'done';
        }
        if (task && event.type === 'provider_error') { task.status = 'error'; task.error = event.error; }
        if (['done', 'stopped', 'interrupted', 'log_error'].includes(event.type)) {
          run.status = event.type === 'done' ? (run.tasks.some(task => task.status === 'error') ? 'partial' : 'done') : event.type;
          run.endedAt = event.at;
          for (const task of run.tasks) if (['pending', 'running'].includes(task.status)) task.status = event.type === 'stopped' ? 'stopped' : 'interrupted';
        }
        run.events.push(event); await write(run);
        if (run.endedAt) active.delete(id);
        return event;
      });
    },
    async get(id) { await pending; return read(id); },
    async list() {
      await pending;
      const names = (await fs.readdir(directory)).filter(name => /^[0-9a-f-]{36}\.json$/.test(name));
      const result = [];
      for (const name of names) result.push(auditRunSummary(await read(name.slice(0, -5))));
      return result.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    }
  };
}
const csvCell = value => {
  let text = value === undefined || value === null ? '' : String(value);
  if (/^[\s\uFEFF]*[=+\-@]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
};
export function auditRunCSV(run) {
  const rows = [['批次编号', '批次开始时间（北京时间）', '批次状态', '记录时间（北京时间）', '事件', '供应商编号', '供应商', '模型', '接口类型', '轮次', '输入 Token', '缓存读取 Token', '缓存写入 Token', '输出 Token', '命中率', '用量状态', '耗时（毫秒）', '消息条数', '请求字节数', '错误', '有效样本', '整体命中率', '后续轮次命中率', '每家轮数', '轮间间隔（毫秒）', '输出上限 Token', '首轮内置字符数', '每轮追加字符数', '自定义内容字符数', '推理等级', '原始用量']];
  for (const event of run.events) {
    const task = run.tasks.find(task => task.id === event.providerId), s = event.sample, u = s?.usage, p = run.parameters;
    rows.push([run.id, run.startedAt, run.status, event.at, event.type, task?.id, task?.name, task?.model, task?.type,
      event.round ?? s?.round, u?.inputTokens, u?.cachedTokens, u?.writeTokens, u?.outputTokens, u?.hitRate, u?.status,
      s?.elapsedMs, s?.messageCount, s?.requestBytes, event.error || s?.error || s?.continuationError,
      event.summary?.measured, event.summary?.hitRate, event.summary?.followupHitRate, p.rounds, p.intervalMs, p.maxTokens,
      p.contentLength, p.appendLength, p.customContentLength, p.reasoningLevel, u ? JSON.stringify(u.raw) : '']);
  }
  return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
