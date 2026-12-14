#!/usr/bin/env node
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProbeTools } from '../lib/probe-tools.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dataDir = process.env.HTML_STUDIO_DATA_DIR || path.join(ROOT, 'data');
const tools = createProbeTools({ dataDir });
const [command = 'status', ...args] = process.argv.slice(2);

if (command === 'status') {
  console.log(JSON.stringify(await tools.info(), null, 2));
} else if (command === 'update') {
  const info = await tools.update();
  console.log('模型库已更新');
  console.log(JSON.stringify(info, null, 2));
} else if (command === 'match') {
  let models = args.filter(arg => !arg.startsWith('--'));
  if (!models.length) {
    try {
      const config = JSON.parse(await fs.readFile(path.join(dataDir, 'config.json'), 'utf8'));
      models = [...new Set((config.providers || []).map(p => p.model).filter(Boolean))];
    } catch {}
  }
  if (!models.length) { console.error('请提供模型 ID，例如：node scripts/probe-tools.mjs match gpt-6.2-sol'); process.exitCode = 1; }
  for (const model of models) {
    const match = await tools.resolveModel({ provider: { id: 'cli', name: 'cli', model, type: 'responses', baseUrl: 'https://example.com' }, key: '', manualModel: '' });
    console.log(model + ' → ' + (match.matchedModel ? match.matchedModel + (match.matchedLabel ? '（' + match.matchedLabel + '）' : '') + ' · ' + match.matchedBy : '未匹配'));
  }
} else {
  console.error('用法：node scripts/probe-tools.mjs <status|update|match [模型ID...]>');
  process.exitCode = 1;
}