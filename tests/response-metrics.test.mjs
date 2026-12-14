import test from 'node:test';
import assert from 'node:assert/strict';
import { generate } from '../lib/providers.mjs';

const encoder = new TextEncoder();
const provider = type => ({ type, model: 'test-model', maxTokens: 4096, baseUrl: 'https://example.test' });
const run = (type, response, updates, output) => generate(provider(type), 'test-key', '生成页面', undefined, text => output.push(text), async () => {
  await new Promise(resolve => setTimeout(resolve, 15));
  return response;
}, { onMetrics: metrics => updates.push(metrics) });
function stream(parts, contentType = 'text/event-stream') {
  let index = 0;
  return new Response(new ReadableStream({
    async pull(controller) {
      await new Promise(resolve => setTimeout(resolve, 10));
      if (index === parts.length) controller.close();
      else controller.enqueue(typeof parts[index] === 'string' ? encoder.encode(parts[index++]) : parts[index++]);
    }
  }), { headers: { 'Content-Type': contentType } });
}
const variants = {
  openai: [{ choices: [{ delta: { role: 'assistant', reasoning_content: '思考' } }] }, { choices: [{ delta: { content: '正文' } }] }],
  responses: [{ type: 'response.reasoning_summary_text.delta', delta: '思考' }, { type: 'response.output_text.delta', delta: '正文' }],
  anthropic: [{ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '思考' } }, { type: 'content_block_delta', delta: { type: 'text_delta', text: '正文' } }],
  gemini: [{ candidates: [{ content: { parts: [{ text: '思考', thought: true }] } }] }, { candidates: [{ content: { parts: [{ text: '正文' }] } }] }]
};
for (const [type, [thinking, text]] of Object.entries(variants)) {
  test(type + ' 首包包括心跳，首字跳过思考并等待完整正文事件', async () => {
    const first = ': 心跳\n\n', updates = [], output = [];
    const event = 'data: ' + JSON.stringify(text) + '\n\n';
    const bytes = encoder.encode(event), split = bytes.indexOf(encoder.encode('正')[0]) + 1;
    await run(type, stream([first, 'data: ' + JSON.stringify(thinking) + '\n\n', bytes.slice(0, split), bytes.slice(split), 'data: [DONE]\n\n']), updates, output);
    assert.deepEqual(output, ['正文']);
    assert.equal(updates.length, 2);
    assert.equal(updates[0].firstPacketBytes, encoder.encode(first).byteLength);
    assert.equal(updates[0].firstTextMs, null);
    assert.ok(updates[0].firstPacketMs >= 10);
    assert.ok(updates[1].firstTextMs > updates[0].firstPacketMs);
    assert.equal(updates[1].firstPacketMs, updates[0].firstPacketMs);
    assert.equal(updates[1].firstPacketBytes, updates[0].firstPacketBytes);
  });
}
test('非流式 JSON 同样统计原始数据块大小与正文时间', async () => {
  const raw = JSON.stringify({ choices: [{ message: { content: '完整正文' } }] });
  const parts = [raw.slice(0, 12), raw.slice(12)], updates = [], output = [];
  await run('openai', stream(parts, 'application/json'), updates, output);
  assert.deepEqual(output, ['完整正文']);
  assert.equal(updates.length, 2);
  assert.equal(updates[0].firstPacketBytes, encoder.encode(parts[0]).byteLength);
  assert.ok(updates[1].firstTextMs >= updates[0].firstPacketMs);
});
test('HTTP 错误保留首包统计，首字保持空值', async () => {
  const updates = [], output = [], raw = JSON.stringify({ error: { message: '失败' } });
  await assert.rejects(run('openai', new Response(raw, { status: 503 }), updates, output), /503/);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].firstPacketBytes, encoder.encode(raw).byteLength);
  assert.equal(updates[0].firstTextMs, null);
  assert.deepEqual(output, []);
});
test('无响应体的 HTTP 错误保留状态码，不虚构首包', async () => {
  const updates = [], output = [];
  await assert.rejects(run('openai', new Response(null, { status: 503 }), updates, output), /503/);
  assert.deepEqual(updates, []);
});
test('空响应体保留空统计，不虚构首包或首字', async () => {
  const updates = [], output = [];
  await run('openai', stream([]), updates, output);
  assert.deepEqual(updates, []);
  assert.deepEqual(output, []);
});
test('中途断开保留已收到的首包数据', async () => {
  const updates = [], output = [];
  let sent = false;
  const response = new Response(new ReadableStream({
    pull(controller) {
      if (!sent) { sent = true; controller.enqueue(encoder.encode(': heartbeat\n\n')); }
      else controller.error(new DOMException('已停止', 'AbortError'));
    }
  }), { headers: { 'Content-Type': 'text/event-stream' } });
  await assert.rejects(run('openai', response, updates, output), { name: 'AbortError' });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].firstTextMs, null);
  assert.equal(updates[0].firstPacketBytes, encoder.encode(': heartbeat\n\n').byteLength);
});
