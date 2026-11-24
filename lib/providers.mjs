import { NetworkError } from './network.mjs';

export const SYSTEM = '你是 HTML 创作工具。只输出一份完整、可独立打开的 HTML 源代码，以 <!DOCTYPE html> 开始，以 </html> 结束。CSS 和 JavaScript 全部内联。不要 Markdown 代码围栏、解释、目录操作、文件操作或工具调用。动画优先使用 Canvas、SVG 或 CSS，直接绘制所需元素，不依赖外部图片、字体、库或网络请求。实现用户要求的内容和交互。';
const TYPES = ['openai', 'responses', 'anthropic', 'gemini'];
export function validateProvider(p) {
  if (!TYPES.includes(p.type)) throw new Error('请选择接口类型。');
  let url;
  try { url = new URL(p.baseUrl); } catch { throw new Error('请输入有效的接口地址。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('接口地址只支持 HTTP 或 HTTPS，不能包含账号、查询参数或片段。');
  if (!p.name?.trim() || p.name.length > 100) throw new Error('供应商名称需为 1–100 个字符。');
  if (!p.model?.trim() || p.model.length > 200) throw new Error('请填写模型名称。');
  if (p.type === 'openai' && !['max_tokens', 'max_completion_tokens'].includes(p.tokenParameter || 'max_tokens')) throw new Error('输出上限参数无效。');
  if (!Number.isInteger(p.maxTokens) || p.maxTokens < 256 || p.maxTokens > 131072) throw new Error('最大输出需在 256–131072 之间。');
}
export function endpoint(p, models = false, stream = true) {
  let base = p.baseUrl.replace(/\/+$/, '');
  const u = new URL(base);
  const root = u.pathname === '' || u.pathname === '/';
  if (p.type === 'gemini') {
    base = base.replace(/\/models(?:\/.*)?$/, '');
    if (root) base += '/v1beta';
    return models ? base + '/models?pageSize=1000' : base + '/models/' + encodeURIComponent(p.model.replace(/^models\//, '')) + (stream ? ':streamGenerateContent?alt=sse' : ':generateContent');
  }
  base = base.replace(/\/(?:chat\/completions|responses|messages|models)$/, '');
  if (root) base += '/v1';
  return base + (models ? '/models' : p.type === 'anthropic' ? '/messages' : p.type === 'responses' ? '/responses' : '/chat/completions');
}
function headers(p, key) {
  const h = { 'Content-Type': 'application/json' };
  if (p.type === 'anthropic') { h['x-api-key'] = key; h['anthropic-version'] = '2023-06-01'; }
  else if (p.type === 'gemini') h['x-goog-api-key'] = key;
  else h.Authorization = 'Bearer ' + key;
  return h;
}
export function reasoningLevel(p) {
  const level = ['low', 'medium', 'high', 'xhigh', 'max'].includes(p.reasoningLevel) ? p.reasoningLevel : 'high';
  return p.type === 'gemini' && level === 'max' ? 'xhigh' : level;
}
function payload(p, prompt) {
  const level = reasoningLevel(p), common = { model: p.model, stream: true };
  if (p.type === 'anthropic') return { ...common, max_tokens: p.maxTokens, system: SYSTEM, messages: [{ role: 'user', content: prompt }], output_config: { effort: level } };
  if (p.type === 'responses') return { ...common, instructions: SYSTEM, input: prompt, max_output_tokens: p.maxTokens, reasoning: { effort: level } };
  if (p.type === 'gemini') return { systemInstruction: { parts: [{ text: SYSTEM }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: p.maxTokens, thinkingConfig: { thinkingLevel: level.toUpperCase() } } };
  return { ...common, [p.tokenParameter || 'max_tokens']: p.maxTokens, reasoning_effort: level, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }] };
}
export function safeError(error, key = '') {
  let s = error?.message || String(error);
  if (key) s = s.split(key).join('[密钥]');
  return s.slice(0, 500);
}
export async function request(p, key, body, signal, models = false, requestFetch = fetch, stream = true) {
  let response;
  try {
    response = await requestFetch(endpoint(p, models, stream), { method: models ? 'GET' : 'POST', headers: headers(p, key), ...(models ? {} : { body: JSON.stringify(body) }), signal, redirect: 'error' });
  } catch (e) {
    if (signal?.aborted) throw new Error('请求已停止或超时。');
    if (e instanceof NetworkError) throw e;
    throw new Error('无法连接供应商，请检查接口地址与网络。');
  }
  if (!response.ok) {
    const raw = await response.text();
    let detail = '';
    try { const j = JSON.parse(raw); detail = j.error?.message || j.message || ''; } catch {}
    throw new Error(safeError(new Error('供应商返回 HTTP ' + response.status + (detail ? '：' + detail : '')), key));
  }
  return response;
}
export async function listModels(p, key, signal, requestFetch = fetch) {
  const res = await request(p, key, null, signal, true, requestFetch);
  const j = await res.json();
  return [...new Set((j.data || j.models || []).map(x => x.id || x.name?.replace(/^models\//, '')).filter(Boolean))].sort();
}
function unpack(p, j, event) {
  if (j.error) throw new Error(j.error.message || '供应商返回错误。');
  if (p.type === 'openai') {
    const c = j.choices?.[0];
    if (['length', 'content_filter'].includes(c?.finish_reason)) throw new Error(c.finish_reason === 'length' ? '输出达到上限，请提高最大输出后重试。' : '供应商停止了内容输出。');
    if (c?.delta?.tool_calls || c?.message?.tool_calls) throw new Error('模型返回了工具请求，本项目不执行工具。');
    return c?.delta?.content || c?.message?.content || '';
  }
  if (p.type === 'responses') {
    if (['response.failed', 'response.incomplete', 'error'].includes(event || j.type) || ['failed', 'incomplete'].includes(j.status)) throw new Error(j.response?.error?.message || '模型未完成输出，请检查输出上限后重试。');
    if (j.type === 'response.output_text.delta') return j.delta || '';
    if (j.output) return j.output.flatMap(x => x.content || []).filter(x => x.type === 'output_text').map(x => x.text || '').join('');
    return '';
  }
  if (p.type === 'anthropic') {
    if (j.delta?.stop_reason === 'max_tokens' || j.stop_reason === 'max_tokens') throw new Error('输出达到上限，请提高最大输出后重试。');
    if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') return j.delta.text || '';
    return j.content?.filter(x => x.type === 'text').map(x => x.text).join('') || '';
  }
  const c = j.candidates?.[0];
  if (c?.finishReason && c.finishReason !== 'STOP') throw new Error(c.finishReason === 'MAX_TOKENS' ? '输出达到上限，请提高最大输出后重试。' : '供应商停止输出：' + c.finishReason);
  if (j.promptFeedback?.blockReason) throw new Error('供应商未接受此需求：' + j.promptFeedback.blockReason);
  return c?.content?.parts?.filter(x => x.text && !x.thought).map(x => x.text).join('') || '';
}
export async function generate(p, key, prompt, signal, onText, requestFetch = fetch) {
  const response = await request(p, key, payload(p, prompt), signal, false, requestFetch);
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    const chunk = unpack(p, await response.json());
    if (chunk) onText(chunk);
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '', data = [], event = '';
  function flush() {
    const str = data.join('\n'); data = [];
    if (str && str !== '[DONE]') {
      let j;
      try { j = JSON.parse(str); } catch { throw new Error('供应商返回了无法解析的数据。'); }
      const chunk = unpack(p, j, event);
      if (typeof chunk === 'string' && chunk) onText(chunk);
    }
    event = '';
  }
  function line(s) {
    s = s.replace(/\r$/, '');
    if (!s) flush();
    else if (s.startsWith('data:')) data.push(s.slice(5).replace(/^ /, ''));
    else if (s.startsWith('event:')) event = s.slice(6).trim();
  }
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) { line(buffer.slice(0, end)); buffer = buffer.slice(end + 1); }
      if (done) { if (buffer) line(buffer); if (data.length) flush(); break; }
    }
  } finally { await reader.cancel().catch(() => {}); }
}
export function cleanHTML(raw) {
  let text = raw.trim().replace(/^\x60{3}(?:html)?\s*\n?/i, '').replace(/\n?\x60{3}\s*$/, '').trim();
  if (!/^(?:<!doctype\s+html[^>]*>\s*)?<html[\s>]/i.test(text) || !/<\/html>\s*$/i.test(text)) throw new Error('模型未返回完整 HTML。已保留收到的代码，可手动编辑或重试。');
  return text;
}
