import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toBeijingISO, beijingInputValue, formatBeijingTime, normalizeDegradationRecord } from '../public/beijing-time.js';
import { validateCheck, COIN_QUESTION } from '../lib/degradation.mjs';
import { createApp } from '../server.mjs';

const cases = [
  ['2026-01-01T10:00:00.123Z', '2026-01-01T18:00:00.123+08:00'],
  ['2026-01-01T15:59:59.999Z', '2026-01-01T23:59:59.999+08:00'],
  ['2026-01-01T16:00:00.000Z', '2026-01-02T00:00:00.000+08:00'],
  ['2025-12-31T18:00:00.000Z', '2026-01-01T02:00:00.000+08:00'],
  ['2024-02-29T16:00:00.000Z', '2024-03-01T00:00:00.000+08:00'],
  ['2026-01-01T02:00:00.000-08:00', '2026-01-01T18:00:00.000+08:00']
];

test('北京时间转换保留实际时刻和毫秒，覆盖跨日、跨年与闰日', () => {
  for (const [input, expected] of cases) {
    assert.equal(toBeijingISO(input), expected);
    assert.equal(Date.parse(expected), Date.parse(input));
    assert.equal(toBeijingISO(expected), expected);
    assert.equal(toBeijingISO(new Date(input)), expected);
  }
  assert.equal(beijingInputValue('2026-01-01T16:00:00Z'), '2026-01-02T00:00');
  assert.equal(formatBeijingTime('2026-01-01T10:00:00Z'), '2026-01-01 18:00:00（北京时间）');
});

test('电脑采用 UTC、美国或中国时区时，显示、导出日期与定时输入保持一致', () => {
  const moduleUrl = new URL('../public/beijing-time.js', import.meta.url).href;
  const script = `
    import { toBeijingISO, beijingInputValue, formatBeijingTime } from ${JSON.stringify(moduleUrl)};
    console.log(JSON.stringify([
      toBeijingISO('2026-01-01T18:00:00Z').slice(0, 10),
      beijingInputValue('2026-01-01T18:00:00Z'),
      toBeijingISO('2026-01-02T02:00' + '+08:00'),
      formatBeijingTime('2026-01-01T18:00:00Z')
    ]));
  `;
  for (const TZ of ['UTC', 'America/Los_Angeles', 'Asia/Shanghai']) {
    const result = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { ...process.env, TZ } });
    assert.deepEqual(JSON.parse(result), ['2026-01-02', '2026-01-02T02:00', '2026-01-02T02:00:00.000+08:00', '2026-01-02 02:00:00（北京时间）'], TZ);
  }
});

test('旧记录只转换 createdAt，已转换和异常记录保持原样', () => {
  const record = { id: 'old', createdAt: cases[0][0], answer: '23', grade: { status: 'pass' } };
  const normalized = normalizeDegradationRecord(record);
  assert.deepEqual(normalized, { ...record, createdAt: cases[0][1] });
  assert.equal(record.createdAt, cases[0][0]);
  assert.equal(normalizeDegradationRecord(normalized), normalized);
  for (const invalid of [{ createdAt: 'invalid' }, { answer: '23' }, null]) assert.equal(normalizeDegradationRecord(invalid), invalid);
});

test('计划开始时间标准化为带 +08:00 的时间，保留客户端提交的实际时刻', () => {
  const input = { providerIds: ['test'], mode: 'analysis', intervalMs: 1000, rounds: 1, maxTokens: 256, questionId: COIN_QUESTION.id };
  const startAt = new Date(Date.now() + 60000).toISOString();
  const checked = validateCheck({ ...input, startAt });
  assert.match(checked.startAt, /\+08:00$/);
  assert.equal(Date.parse(checked.startAt), Date.parse(startAt));
  assert.match(validateCheck(input).startAt, /\+08:00$/);
});

test('服务启动自动转换旧记录文件，保留全部记录、内容和实际时刻，重复启动不改写', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'beijing-records-'));
  const file = path.join(dataDir, 'degradation-records.json');
  const records = Array.from({ length: 510 }, (_, i) => ({ id: String(i), createdAt: cases[i % cases.length][0], answer: '23', grade: { status: 'pass' } }));
  await fs.writeFile(file, JSON.stringify(records));
  let app;
  const close = async () => {
    if (!app) return;
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
    app = null;
  };
  t.after(async () => { await close(); await fs.rm(dataDir, { recursive: true, force: true }); });
  app = await createApp({ dataDir });
  let url = await app.listen();
  const result = await fetch(url + '/api/degradation-plan').then(r => r.json());
  assert.equal(result.records.length, 500);
  assert.deepEqual(result.records, records.slice(0, 500).map(normalizeDegradationRecord));
  const stored = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(stored.length, 510, '格式转换保留文件里的全部记录');
  for (let i = 0; i < records.length; i++) {
    assert.deepEqual(stored[i], normalizeDegradationRecord(records[i]));
    assert.equal(Date.parse(stored[i].createdAt), Date.parse(records[i].createdAt));
  }
  const response = await fetch(url + '/beijing-time.js');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /javascript/);
  const modifiedAt = (await fs.stat(file)).mtimeMs;
  await close();
  app = await createApp({ dataDir }); url = await app.listen();
  assert.equal((await fs.stat(file)).mtimeMs, modifiedAt);
  assert.deepEqual((await fetch(url + '/api/degradation-plan').then(r => r.json())).records, result.records);
});
