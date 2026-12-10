export const GENERATION_LIMITS = Object.freeze({ connectTimeoutMs: 180000, idleTimeoutMs: 120000, totalTimeoutMs: 900000 });

export function createGenerationProgress(parentSignal, onProgress = () => {}, limits = {}) {
  const settings = { ...GENERATION_LIMITS, ...limits }, controller = new AbortController();
  const signal = parentSignal ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal;
  const started = Date.now();
  const state = { phase: 'connecting', startedAt: new Date(started).toISOString(), headersAt: null, firstByteAt: null, firstTextAt: null, lastByteAt: null, receivedBytes: 0, reasoningCharacters: 0, outputCharacters: 0 };
  let deadline, ticker, total, ended = false, lastSent = 0, lastPhase = '';
  function snapshot() {
    const now = Date.now(), elapsed = value => value === null ? null : Date.parse(value) - started;
    return { ...state, elapsedMs: now - started, headerMs: elapsed(state.headersAt), firstByteMs: elapsed(state.firstByteAt), firstTextMs: elapsed(state.firstTextAt), idleMs: now - Date.parse(state.lastByteAt || state.headersAt || state.startedAt) };
  }
  function publish(force = false) {
    const now = Date.now();
    if (!force && state.phase === lastPhase && now - lastSent < 500) return;
    lastSent = now; lastPhase = state.phase; onProgress(snapshot());
  }
  function timeout(message) { if (!ended) controller.abort(new Error(message)); }
  function arm(ms, message) { clearTimeout(deadline); deadline = setTimeout(() => timeout(message), ms); }
  function idleDeadline() { arm(settings.idleTimeoutMs, '供应商连续 ' + Math.round(settings.idleTimeoutMs / 1000) + ' 秒未传回数据，已停止等待。已收到的代码已保留。'); }
  arm(settings.connectTimeoutMs, '供应商在 ' + Math.round(settings.connectTimeoutMs / 1000) + ' 秒内未返回响应，已停止等待。');
  total = setTimeout(() => timeout('生成超过 ' + Math.round(settings.totalTimeoutMs / 60000) + ' 分钟，已停止等待。已收到的代码已保留。'), settings.totalTimeoutMs);
  ticker = setInterval(() => publish(), 1000);
  publish(true);
  return {
    signal, snapshot,
    headers() { state.headersAt = new Date().toISOString(); state.phase = 'waiting'; idleDeadline(); publish(); },
    bytes(length) {
      if (!length) return;
      const now = new Date().toISOString(); state.firstByteAt ??= now; state.lastByteAt = now; state.receivedBytes += length;
      idleDeadline(); publish();
    },
    reasoning(length = 0) { state.reasoningCharacters += length; if (!state.outputCharacters) state.phase = 'thinking'; publish(); },
    text(length) { state.firstTextAt ??= new Date().toISOString(); state.outputCharacters += length; state.phase = 'generating'; publish(); },
    finish(phase) { if (ended) return; ended = true; clearTimeout(deadline); clearTimeout(total); clearInterval(ticker); state.lastPhase = state.phase; state.phase = phase; publish(true); },
    timeoutError() { return controller.signal.aborted ? controller.signal.reason : null; }
  };
}
