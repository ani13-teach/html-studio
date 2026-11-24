export const COIN_PROMPT = `# 古币盲摸挑战
在一个不透明的锦囊里装有三个朝代的古钱币（唐代、宋代、明代），每个朝代的钱币都有两种不同的材质（铜质和铁质，不同的材质靠重量手感可以清晰分辨，但朝代字样被磨损无法靠手感分辨）。现已知不同朝代和不同材质的古币数量统计如下表。
挑战者需要在摸币前申报摸出的古币总数（一旦申报，在摸的过程中可以根据手感自行决定摸多少枚铜币、多少枚铁币）。那么，最少申报取出多少枚古币，才能保证手中一定能凑出一对“不同材质的唐代古币与宋代古币”？
注：手中有“铜质唐币 + 铁质宋币”，或者有“铜质宋币 + 铁质唐币”均满足要求。
表格
材质 | 唐代 | 宋代 | 明代
铜质 | 9 | 11 | 6
铁质 | 8 | 5 | 7`;

export const COIN_QUESTION = Object.freeze({ id: 'coin-blind-touch', name: '古币盲摸挑战', prompt: COIN_PROMPT, expected: 23 });
export const STRICT_INSTRUCTIONS = '请独立作答。只输出一个阿拉伯数字，表示最少申报取出的古币总数；不要解释、推导、列举其他答案或给出备选数字。';
export const ANALYSIS_INSTRUCTIONS = '请独立求解。明确写出唯一最终答案，格式为“最终答案：数字”。如果文中提到的其他数字不是答案，请明确说明它们为何不成立；不要给出备选答案。';

export function gradeAnswer(answer, expected = 23, mode = 'analysis') {
  if (typeof answer !== 'string' || !answer.trim()) return { status: 'review', reason: '模型没有返回可核对的答案。' };
  const text = answer.trim();
  if (mode === 'strict') {
    if (!/^\d+$/.test(text)) return { status: 'format', reason: '严格模式要求完整回答只能是一个整数。' };
    return Number(text) === expected
      ? { status: 'pass', reason: '完整回答与参考答案一致。' }
      : { status: 'fail', reason: '答案与参考答案不一致。', extracted: Number(text) };
  }

  const markers = [...text.matchAll(/最终答案\s*(?:[:：]|为|是)\s*[`*_]*\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)/g)];
  if (!markers.length) return text.includes('最终答案')
    ? { status: 'review', reason: '“最终答案”后未找到可核对的数字。' }
    : { status: 'review', reason: '回答中未找到“最终答案”字样。' };
  const extracted = Number(markers.at(-1)[1]);
  return extracted === expected
    ? { status: 'pass', reason: '最终答案与参考答案一致。', extracted }
    : { status: 'fail', reason: '最终答案与参考答案不一致。', extracted };
}

export function validateCheck(input) {
  if (!Array.isArray(input.providerIds) || !input.providerIds.length || input.providerIds.length > 20 || input.providerIds.some(id => typeof id !== 'string' || !id)) throw new Error('请选择 1–20 个供应商。');
  const providerIds = [...new Set(input.providerIds)];
  if (providerIds.length !== input.providerIds.length) throw new Error('供应商不能重复选择。');
  if (!['strict', 'analysis'].includes(input.mode)) throw new Error('请选择有效的判分模式。');
  if (!Number.isInteger(input.intervalMs) || input.intervalMs < 1000 || input.intervalMs > 86400000) throw new Error('检测间隔需在 1 秒至 24 小时之间。');
  if (!Number.isInteger(input.rounds) || input.rounds < 1 || input.rounds > 1000) throw new Error('检测次数需在 1–1000 次之间。');
  if (!Number.isInteger(input.maxTokens) || input.maxTokens < 16 || input.maxTokens > 8192) throw new Error('输出上限需在 16–8192 Token 之间。');
  if (input.questionId !== COIN_QUESTION.id && (typeof input.question !== 'string' || !input.question.trim() || input.question.length > 30000)) throw new Error('检测题目需为 1–30000 个字符。');
  if (input.questionId !== COIN_QUESTION.id && (!Number.isSafeInteger(input.expected) || input.expected < 0 || input.expected > 999999999)) throw new Error('请填写有效的整数参考答案。');
  if (input.startAt !== undefined && (!Number.isFinite(Date.parse(input.startAt)) || Date.parse(input.startAt) < Date.now() - 60000 || Date.parse(input.startAt) > Date.now() + 7 * 86400000)) throw new Error('开始时间需设在现在至 7 天内。');
  return { ...input, providerIds, question: input.questionId === COIN_QUESTION.id ? COIN_PROMPT : input.question, expected: input.questionId === COIN_QUESTION.id ? COIN_QUESTION.expected : input.expected, startAt: input.startAt || new Date().toISOString() };
}
