import { randomUUID } from 'node:crypto';
import { toBeijingISO } from '../public/beijing-time.js';
import { setTimeout as delay } from 'node:timers/promises';

export function createDegradationRunner({ checkRound, saveSample, isBusy, setBusy }) {
  let plan = null, controller = null, task = Promise.resolve();
  const snapshot = () => plan ? { ...plan, providerIds: [...plan.providerIds] } : null;
  async function execute(input, providers, signal) {
    try {
      const wait = Math.max(0, Date.parse(input.startAt) - Date.now());
      if (wait) await delay(wait, undefined, { signal });
      for (let i = 0; i < input.rounds; i++) {
        signal.throwIfAborted();
        Object.assign(plan, { status: 'running', currentRound: i + 1, nextAt: null });
        await checkRound(input, providers, signal, async sample => {
          signal.throwIfAborted();
          await saveSample({ ...sample, id: randomUUID(), planId: plan.id, round: i + 1 });
        });
        signal.throwIfAborted();
        plan.completedRounds = i + 1;
        if (i + 1 < input.rounds) {
          Object.assign(plan, { status: 'waiting', nextAt: Date.now() + input.intervalMs });
          await delay(input.intervalMs, undefined, { signal });
        }
      }
      plan.status = 'completed';
    } catch (e) {
      plan.status = signal.aborted ? 'stopped' : 'error';
      if (!signal.aborted) plan.error = e.message;
    } finally {
      Object.assign(plan, { active: false, nextAt: null, endedAt: toBeijingISO() });
      setBusy(false);
    }
  }
  return {
    snapshot,
    start(input, providers) {
      if (isBusy()) throw new Error('已有任务正在运行，请等待完成或先停止。');
      controller = new AbortController();
      plan = { id: randomUUID(), active: true, status: 'scheduled', providerIds: [...input.providerIds], questionId: input.questionId, mode: input.mode, rounds: input.rounds, intervalMs: input.intervalMs, startAt: toBeijingISO(input.startAt), currentRound: 0, completedRounds: 0, nextAt: Date.parse(input.startAt) };
      setBusy(true);
      task = execute(input, providers, controller.signal);
      return snapshot();
    },
    async stop() { controller?.abort(); await task; return snapshot(); }
  };
}
