import { request, reasoningLevel } from './providers.mjs';

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
export function normalizeUsage(type, raw) {
  const u = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  let inputTokens, cachedTokens, writeTokens, outputTokens, counters;
  if (type === 'anthropic') {
    counters = [u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens];
    const input = count(u.input_tokens);
    cachedTokens = count(u.cache_read_input_tokens);
    writeTokens = count(u.cache_creation_input_tokens);
    inputTokens = input !== null && cachedTokens !== null && writeTokens !== null ? input + cachedTokens + writeTokens : null;
    outputTokens = count(u.output_tokens);
  } else if (type === 'gemini') {
    counters = [u.promptTokenCount, u.cachedContentTokenCount];
    inputTokens = count(u.promptTokenCount);
    cachedTokens = count(u.cachedContentTokenCount);
    writeTokens = null;
    outputTokens = count(u.candidatesTokenCount);
  } else {
    const details = type === 'responses' ? u.input_tokens_details : u.prompt_tokens_details;
    counters = [type === 'responses' ? u.input_tokens : u.prompt_tokens, details?.cached_tokens, details?.cache_write_tokens];
    inputTokens = count(type === 'responses' ? u.input_tokens : u.prompt_tokens);
    cachedTokens = count(details?.cached_tokens);
    // Some Chat-compatible relays expose DeepSeek's cache-hit counter.
    if (type === 'openai' && details?.cached_tokens === undefined) { cachedTokens = count(u.prompt_cache_hit_tokens); counters.push(u.prompt_cache_hit_tokens); }
    writeTokens = count(details?.cache_write_tokens);
    outputTokens = count(type === 'responses' ? u.output_tokens : u.completion_tokens);
  }
  const invalid = counters.some(v => v !== undefined && count(v) === null)
    || [inputTokens, cachedTokens, writeTokens].some(v => v !== null && !Number.isSafeInteger(v))
    || (inputTokens !== null && cachedTokens !== null && cachedTokens > inputTokens)
    || (inputTokens !== null && cachedTokens !== null && writeTokens !== null && cachedTokens + writeTokens > inputTokens);
  const status = invalid ? 'invalid' : inputTokens === null || cachedTokens === null ? 'missing' : 'reported';
  const hitRate = status === 'reported' && inputTokens > 0 ? cachedTokens / inputTokens : null;
  return { inputTokens, cachedTokens, writeTokens, outputTokens, hitRate, status, raw: u };
}

export function summarizeSamples(samples) {
  const valid = samples.filter(s => !s.error && s.usage?.hitRate !== null && s.usage?.hitRate !== undefined);
  const inputTokens = valid.reduce((sum, s) => sum + s.usage.inputTokens, 0);
  const cachedTokens = valid.reduce((sum, s) => sum + s.usage.cachedTokens, 0);
  const followups = valid.filter(s => s.round > 1);
  const followupInput = followups.reduce((sum, s) => sum + s.usage.inputTokens, 0);
  const followupCached = followups.reduce((sum, s) => sum + s.usage.cachedTokens, 0);
  return {
    completed: samples.length, failed: samples.filter(s => s.error || s.continuationError).length, measured: valid.length,
    inputTokens, cachedTokens, hitRate: inputTokens ? cachedTokens / inputTokens : null,
    followupMeasured: followups.length, followupHitRate: followupInput ? followupCached / followupInput : null
  };
}

export function validateAudit(input) {
  if (!Array.isArray(input.providerIds) || !input.providerIds.length || input.providerIds.length > 20 || input.providerIds.some(id => typeof id !== 'string' || !id)) throw new Error('请选择 1–20 家供应商。');
  for (const [key, min, max, label] of [['rounds', 2, 20, '测试轮数'], ['intervalMs', 0, 60000, '请求间隔'], ['maxTokens', 16, 4096, '输出上限'], ['contentLength', 1000, 120000, '首轮内容长度'], ['appendLength', 128, 12000, '每轮追加长度']]) {
    if (!Number.isInteger(input[key]) || input[key] < min || input[key] > max) throw new Error(label + '需在 ' + min + '–' + max + ' 之间。');
  }
  if (input.content !== undefined && (typeof input.content !== 'string' || input.content.length > 120000)) throw new Error('自定义内容最多 120000 个字符。');
  return { ...input, providerIds: [...new Set(input.providerIds)] };
}

function referenceText(length, offset = 0) {
  let content = '';
  for (let i = offset + 1; content.length < length; i++) {
    content += 'Record ' + i + ': A warehouse tracks item movements, checks purchase orders, records delivery times, and reconciles stock counts with the daily ledger. Each inspection records temperature, quantity, location, and operator confirmation.\n';
  }
  return content.slice(0, length);
}
export function auditPrefix(seed, input) {
  return 'Cache audit session ' + seed + '. Reference material:\n' + (input.content?.trim() || referenceText(input.contentLength)) + '\nSummarize one stock-control procedure from these records.';
}
export function auditFollowup(round, length) {
  return 'Turn ' + round + '. Additional reference material:\n' + referenceText(length, round * 10000) + '\nUsing the earlier conversation and these additions, describe one further inspection step.';
}
const AUDIT_SYSTEM = 'Read the reference material and continue this conversation. Answer each question briefly in at most three sentences. Do not request tools.';
export function auditPayload(p, conversation, maxTokens, systemInstruction = AUDIT_SYSTEM) {
  const supportedLevel = reasoningLevel(p);
  if (p.type === 'anthropic') {
    const messages = structuredClone(conversation).map(message => ({ ...message, content: typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content }));
    // Moving the breakpoint caches the growing conversation, including earlier replies.
    const last = messages.at(-1).content;
    last[last.length - 1].cache_control = { type: 'ephemeral' };
    return { model: p.model, stream: false, max_tokens: maxTokens, system: systemInstruction, messages, output_config: { effort: supportedLevel } };
  }
  if (p.type === 'responses') return { model: p.model, stream: false, instructions: systemInstruction, input: conversation, max_output_tokens: maxTokens, store: false, reasoning: { effort: supportedLevel }, include: ['reasoning.encrypted_content'] };
  if (p.type === 'gemini') return { systemInstruction: { parts: [{ text: systemInstruction }] }, contents: conversation.map(message => message.role === 'user' ? { role: 'user', parts: [{ text: message.content }] } : message), generationConfig: { maxOutputTokens: maxTokens, thinkingConfig: { thinkingLevel: supportedLevel.toUpperCase() } } };
  return { model: p.model, stream: false, [p.tokenParameter || 'max_tokens']: maxTokens, reasoning_effort: supportedLevel, messages: [{ role: 'system', content: systemInstruction }, ...conversation] };
}

export async function auditRequest(p, key, conversation, maxTokens, signal, requestFetch = fetch, systemInstruction = AUDIT_SYSTEM) {
  const payload = auditPayload(p, conversation, maxTokens, systemInstruction);
  const response = await request(p, key, payload, signal, false, requestFetch, false);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let raw = '', bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 2 * 1024 * 1024) throw new Error('供应商响应超过 2 MB，已停止本轮。');
      raw += decoder.decode(value, { stream: true });
    }
    raw += decoder.decode();
  } finally { await reader.cancel().catch(() => {}); }
  let usage = null, terminal = false, reply = null, truncated = false;
  const chat = { role: 'assistant', content: '' }, anthropicBlocks = [], responseItems = [], geminiParts = [];
  const streaming = response.headers.get('content-type')?.includes('text/event-stream');
  function inspect(j) {
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('供应商返回的数据格式不正确。');
    if (j.error || j.type === 'error' || j.response?.error) throw new Error(j.error?.message || j.response?.error?.message || '供应商返回错误。');
    const result = j.response || j;
    if (['failed', 'cancelled'].includes(result.status) || (!streaming && ['queued', 'in_progress'].includes(result.status))) throw new Error('供应商未完成本轮请求。');
    if (result.status === 'incomplete' && result.incomplete_details?.reason !== 'max_output_tokens') throw new Error('供应商未完成本轮请求。');
    const stop = j.choices?.[0]?.finish_reason || j.stop_reason || j.delta?.stop_reason || j.candidates?.[0]?.finishReason;
    if (['content_filter', 'refusal', 'SAFETY', 'BLOCKLIST', 'PROHIBITED_CONTENT'].includes(stop) || j.promptFeedback?.blockReason) throw new Error('供应商未接受本轮测试内容。');
    if (result.status === 'incomplete' || ['length', 'max_tokens', 'MAX_TOKENS', 'model_context_window_exceeded', 'pause_turn'].includes(stop)) truncated = true;
    if (stop || j.type === 'message_stop' || ['completed', 'incomplete'].includes(result.status)) terminal = true;
    if (p.type === 'openai') {
      const choice = j.choices?.[0];
      if (choice?.message) reply = [choice.message];
      if (choice?.delta) {
        if (choice.delta.content) chat.content += choice.delta.content;
        if (choice.delta.reasoning_content) chat.reasoning_content = (chat.reasoning_content || '') + choice.delta.reasoning_content;
        if (choice.delta.tool_calls) throw new Error('供应商返回了工具请求，已停止本轮。');
      }
    } else if (p.type === 'responses') {
      if (Array.isArray(result.output)) reply = result.output;
      if (j.type === 'response.output_item.done') responseItems[j.output_index] = j.item;
    } else if (p.type === 'anthropic') {
      if (Array.isArray(j.content)) reply = [{ role: 'assistant', content: j.content }];
      if (j.type === 'content_block_start') anthropicBlocks[j.index] = structuredClone(j.content_block);
      if (j.type === 'content_block_delta' && anthropicBlocks[j.index]) {
        const block = anthropicBlocks[j.index];
        for (const field of ['text', 'thinking', 'signature']) if (j.delta?.[field]) block[field] = (block[field] || '') + j.delta[field];
      }
    } else {
      const parts = j.candidates?.[0]?.content?.parts;
      if (Array.isArray(parts)) geminiParts.push(...parts);
    }
    const next = j.usageMetadata || result.usage || j.message?.usage;
    if (next && typeof next === 'object' && !Array.isArray(next)) usage = { ...usage, ...next };
  }
  if (streaming) {
    for (const block of raw.replace(/\r\n/g, '\n').split(/\n\n/)) {
      const data = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (data === '[DONE]') terminal = true;
      if (data && data !== '[DONE]') {
        let j; try { j = JSON.parse(data); } catch { throw new Error('供应商返回了无法解析的数据。'); }
        inspect(j);
      }
    }
    if (!terminal) throw new Error('供应商流式响应中断，本轮未完成。');
  } else {
    let j; try { j = JSON.parse(raw); } catch { throw new Error('供应商返回了无法解析的数据。'); }
    inspect(j);
  }
  if (!reply?.length) {
    if (p.type === 'openai' && chat.content) reply = [chat];
    if (p.type === 'responses' && responseItems.length) reply = responseItems.filter(Boolean);
    if (p.type === 'anthropic' && anthropicBlocks.length) reply = [{ role: 'assistant', content: anthropicBlocks.filter(Boolean) }];
    if (p.type === 'gemini' && geminiParts.length) reply = [{ role: 'model', parts: geminiParts }];
  }
  if (reply?.some(item => item.tool_calls?.length || item.type?.includes('call') || item.content?.some?.(block => block.type === 'tool_use'))) throw new Error('供应商返回了工具请求，已停止本轮。');
  const usable = reply?.length && reply.some(item => item.type === 'reasoning' ? item.encrypted_content : item.parts?.length || (typeof item.content === 'string' ? item.content.trim() : item.content?.length));
  return {
    usage: normalizeUsage(p.type, usage), reply: usable ? reply : null, truncated,
    requestBytes: Buffer.byteLength(JSON.stringify(payload)),
    messageCount: conversation.filter(item => ['user', 'assistant', 'model'].includes(item.role)).length
  };
}
