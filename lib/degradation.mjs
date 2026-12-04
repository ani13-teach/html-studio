import { toBeijingISO } from '../public/beijing-time.js';

export const COIN_PROMPT = `# 古币盲摸挑战
在一个不透明的锦囊里装有三个朝代的古钱币（唐代、宋代、明代），每个朝代的钱币都有两种不同的材质（铜质和铁质，不同的材质靠重量手感可以清晰分辨，但朝代字样被磨损无法靠手感分辨）。现已知不同朝代和不同材质的古币数量统计如下表。
挑战者需要在摸币前申报摸出的古币总数（一旦申报，在摸的过程中可以根据手感自行决定摸多少枚铜币、多少枚铁币）。那么，最少申报取出多少枚古币，才能保证手中一定能凑出一对“不同材质的唐代古币与宋代古币”？
注：手中有“铜质唐币 + 铁质宋币”，或者有“铜质宋币 + 铁质唐币”均满足要求。
表格
材质 | 唐代 | 宋代 | 明代
铜质 | 9 | 11 | 6
铁质 | 8 | 5 | 7`;

export const COIN_JA_PROMPT = `# 古銭の手探りチャレンジ
中の見えない袋に、唐・宋・明の三つの時代の古銭が入っています。各時代の古銭には銅製と鉄製の2種類があります。材質は重さや手触りではっきり区別できますが、時代を示す文字はすり減っており、手触りでは時代を区別できません。時代別・材質別の枚数は下の表のとおりです。
挑戦者は、古銭を取り出す前に、取り出す合計枚数を申告しなければなりません。申告後は、手探りで材質を確かめながら、銅貨と鉄貨をそれぞれ何枚取り出すかを自由に決められます。材質の異なる唐の古銭と宋の古銭のペアを必ず手元にそろえるには、合計で最低何枚取り出すと申告すればよいでしょうか。
注：「銅製の唐銭＋鉄製の宋銭」、または「銅製の宋銭＋鉄製の唐銭」のどちらでも条件を満たします。
表
材質 | 唐 | 宋 | 明
銅製 | 9 | 11 | 6
鉄製 | 8 | 5 | 7`;

export const COIN_RU_PROMPT = `# Испытание с древними монетами на ощупь
В непрозрачном мешочке находятся древние монеты трёх китайских династий: Тан, Сун и Мин. Монеты каждой династии бывают двух видов: медные и железные. Материал можно чётко определить по весу и на ощупь, но надписи с названием династии стёрлись, поэтому определить династию на ощупь невозможно. Количество монет каждого материала и каждой династии указано в таблице ниже.
Перед извлечением монет участник должен объявить общее количество монет, которое он извлечёт. После объявления он может на ощупь определять материал и самостоятельно выбирать, сколько медных и сколько железных монет извлекать, сохраняя объявленное общее количество. Какое наименьшее общее количество монет нужно объявить, чтобы среди извлечённых монет гарантированно оказалась пара из одной монеты династии Тан и одной монеты династии Сун, изготовленных из разных материалов?
Примечание: подходит как пара «медная монета Тан + железная монета Сун», так и пара «медная монета Сун + железная монета Тан».
Таблица
Материал | Тан | Сун | Мин
Медь | 9 | 11 | 6
Железо | 8 | 5 | 7`;

export const GEM_IT_PROMPT = `# La sfida delle gemme alla cieca
In un forziere opaco si trovano gemme di tre colori: rosso, blu e verde. Le gemme di ogni colore hanno due forme diverse: quadrata e a goccia. Le forme si possono distinguere al tatto, mentre i colori non si possono riconoscere al tatto. Il numero di gemme di ciascun colore e di ciascuna forma è riportato nella tabella seguente.
Prima di estrarre le gemme, il partecipante deve dichiarare il numero totale di gemme che estrarrà. Dopo averlo dichiarato, può distinguere le forme al tatto e scegliere liberamente quante gemme quadrate e quante gemme a goccia estrarre, mantenendo il totale dichiarato. Qual è il numero totale minimo di gemme da dichiarare per avere con certezza, tra le gemme estratte, una coppia composta da una gemma rossa e una gemma blu di forme diverse?
Nota: sono valide sia la coppia «gemma rossa quadrata + gemma blu a goccia» sia la coppia «gemma blu quadrata + gemma rossa a goccia».
Tabella
Forma | Rosse | Blu | Verdi
Quadrata | 8 | 6 | 5
A goccia | 10 | 9 | 7`;

export const GEM_IT_QUESTION = Object.freeze({ id: 'gem-blind-box-it', name: '宝石盲盒问题（意大利语）', prompt: GEM_IT_PROMPT, expected: 22 });
export const COIN_QUESTION = Object.freeze({ id: 'coin-blind-touch', name: '古币盲摸挑战', prompt: COIN_PROMPT, expected: 23 });
export const COIN_JA_QUESTION = Object.freeze({ id: 'coin-blind-touch-ja', name: '古币盲摸挑战（日语）', prompt: COIN_JA_PROMPT, expected: 23 });
export const COIN_RU_QUESTION = Object.freeze({ id: 'coin-blind-touch-ru', name: '古币盲摸挑战（俄语）', prompt: COIN_RU_PROMPT, expected: 23 });
export const QUESTION_PRESETS = Object.freeze([COIN_QUESTION, COIN_JA_QUESTION, COIN_RU_QUESTION, GEM_IT_QUESTION]);
export const STRICT_INSTRUCTIONS = '请独立作答。只输出一个阿拉伯数字，表示最少申报取出的古币总数；不要解释、推导、列举其他答案或给出备选数字。';
export const ANALYSIS_INSTRUCTIONS = '请独立求解。明确写出唯一最终答案，格式为“最终答案：数字”。如果文中提到的其他数字不是答案，请明确说明它们为何不成立；不要给出备选答案。';

export const JA_STRICT_INSTRUCTIONS = '自力で解いてください。申告する古銭の合計枚数の最小値を、半角のアラビア数字の整数一つだけで出力してください。説明、導出、別の答えや候補の数字は出力しないでください。';
export const JA_ANALYSIS_INSTRUCTIONS = '自力で解いてください。唯一の最終回答を「最終回答：数字」の形式で明記し、数字は半角のアラビア数字で書いてください。本文中に答えではない別の数字を挙げる場合は、それが答えにならない理由を明確に説明してください。複数の回答候補は示さないでください。';

export const RU_STRICT_INSTRUCTIONS = 'Решите задачу самостоятельно. Выведите только одно целое число арабскими цифрами, обозначающее наименьшее объявляемое общее количество извлекаемых монет. Не выводите пояснения, рассуждения, слова, альтернативные ответы или другие числа.';
export const RU_ANALYSIS_INSTRUCTIONS = 'Решите задачу самостоятельно. Выведите единственный окончательный ответ по-китайски строго в одной строке: сначала стандартное китайское словосочетание из четырёх иероглифов со значением «окончательный ответ» на упрощённом китайском, затем полноширинное двоеточие и одно целое число арабскими цифрами. Не добавляйте пробелы, переносы строк, пояснения, рассуждения, вычисления, другие числа, альтернативные ответы, примеры, заголовки или разметку. До и после этой строки ничего не выводите.';

export const IT_STRICT_INSTRUCTIONS = 'Risolvi il problema autonomamente. Scrivi soltanto un numero intero in cifre arabe che indichi il numero totale minimo di gemme da dichiarare. Non aggiungere spiegazioni, ragionamenti, parole, risposte alternative o altri numeri.';
export const IT_ANALYSIS_INSTRUCTIONS = 'Risolvi il problema autonomamente. Scrivi unicamente la risposta finale in cinese, rigorosamente su una sola riga: prima la locuzione standard in cinese semplificato di quattro caratteri che significa «risposta finale», poi i due punti a larghezza piena e un solo numero intero in cifre arabe. Non aggiungere spazi, interruzioni di riga, spiegazioni, ragionamenti, calcoli, altri numeri, risposte alternative, esempi, titoli o formattazione. Non scrivere nulla prima o dopo questa riga.';

// Compare decimal/scientific notation exactly before converting it for display.
function decimalKey(token) {
  const [, sign, whole = '', fraction = '', exponent = '0'] = token.match(/^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/);
  const digits = (whole + fraction).replace(/^0+/, '');
  if (!digits) return '0';
  const trimmed = digits.replace(/0+$/, '');
  return `${sign === '-' ? '-' : ''}${trimmed}e${BigInt(exponent) - BigInt(fraction.length) + BigInt(digits.length - trimmed.length)}`;
}

function exactNumber(token) {
  const value = Number(token);
  return Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER && decimalKey(token) === decimalKey(String(value)) ? value : null;
}

function review(reason) { return { status: 'review', reason }; }

export function gradeAnswer(answer, expected = 23, mode = 'analysis') {
  if (typeof answer !== 'string' || !answer.trim()) return review('模型没有返回可核对的答案。');
  let text = answer.trim();
  if (mode === 'strict') {
    if (!/^\d+$/.test(text)) return { status: 'format', reason: '严格模式要求完整回答只能是一个整数。' };
    const extracted = exactNumber(text);
    if (extracted === null) return review('答案超出可精确核对的数字范围。');
    return extracted === expected
      ? { status: 'pass', reason: '完整回答与参考答案一致。' }
      : { status: 'fail', reason: '答案与参考答案不一致。', extracted };
  }

  // Reasoning blocks may contain trial answers; only grade the visible final response.
  text = text.replace(/<(think|analysis)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').trim();
  if (/<\/?(?:think|analysis)\b/i.test(text)) return review('推理区块未完整结束，需核对最终回答。');
  if (/(?:例如|示例|举例|引用|参考答案|错误答案|错误示范|假设|格式(?:为|如下)?|пример(?:\s+\p{L}+){0,3}|образец|цитата|example|sample|例|誤答)\s*[:：]?\s*(?:```[^\n]*\n)?\s*[*_`#> -]*(?:最终答案|最終(?:回答|答案|解答))/iu.test(text)) return review('回答包含答案格式示例或引用，需核对最终回答。');
  const labels = [...text.matchAll(/最终答案|最終(?:回答|答案|解答)/g)];
  const candidates = [];
  for (const label of labels) {
    const before = text.slice(0, label.index);
    const prefix = before.slice(Math.max(...['\n', '。', '！', '？', '!', '?', '；', ';'].map(char => before.lastIndexOf(char))) + 1);
    const after = text.slice(label.index + label[0].length);
    const delimiter = after.match(/^[*_`]*\s*(?:[:：]|为|是|は)\s*/);
    const standalone = /^\s*(?:#{1,6}\s+|[-+]\s+)?(?:\*{1,2}|_{1,2}|`{1,3})?\s*$/.test(prefix);
    if (!standalone) {
      if (delimiter) return review('答案标记出现在引用、示例或叙述中，需核对最终回答。');
      continue;
    }
    if (!delimiter) return review('最终答案标记后未找到可核对的数字。');
    const body = after.slice(delimiter[0].length);
    const numeric = body.match(/^([*_`]*\s*)([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)/);
    if (!numeric) return review('最终答案标记后未找到可核对的数字。');
    const extracted = exactNumber(numeric[2]);
    if (extracted === null) return review('答案超出可精确核对的数字范围。');
    const tail = body.slice(numeric[0].length);
    const closing = tail.match(/^[*_`]+/)?.[0] || '';
    const decoration = [prefix, delimiter[0], numeric[1], closing].join(' ');
    const stack = [];
    for (const [token] of decoration.matchAll(/\*+|_+|`+/g)) {
      if (token === stack.at(-1)) stack.pop(); else stack.push(token);
    }
    if (stack.length) return review('最终答案的格式标记未完整闭合。');
    const suffix = tail.slice(closing.length).replace(/^\s*(?:枚(?:です)?|монет(?:а|ы)?|штук(?:а|и)?)/u, '');
    // Reject numeric prefixes such as 23/2, 23e, 23,5, 23 + 1 and 23%.
    if (!/^\s*(?:$|[。.!！?？；;，,]|```\s*$)/.test(suffix) || /^\s*[.,，]\s*\d/.test(suffix)) return review('答案含有算式、多个数字或未识别的数字格式。');
    candidates.push({ extracted, suffix });
  }
  if (!candidates.length) return review(labels.length ? '最终答案标记后未找到可核对的数字。' : '回答中未找到中／日文最终答案标记。');
  if (new Set(candidates.map(candidate => candidate.extracted)).size > 1) return review('回答中出现相互冲突的最终答案。');
  const last = candidates.at(-1);
  if (!/^\s*[。.！]?\s*(?:```\s*)?$/.test(last.suffix)) return review('最终答案后仍有其他内容，需核对唯一答案。');
  const extracted = last.extracted;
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
  if (!Number.isInteger(input.maxTokens) || input.maxTokens < 16 || input.maxTokens > 64000) throw new Error('输出上限需在 16–64000 Token 之间。');
  const preset = QUESTION_PRESETS.find(question => question.id === input.questionId);
  if (!preset && (typeof input.question !== 'string' || !input.question.trim() || input.question.length > 30000)) throw new Error('检测题目需为 1–30000 个字符。');
  if (!preset && (!Number.isSafeInteger(input.expected) || input.expected < 0 || input.expected > 999999999)) throw new Error('请填写有效的整数参考答案。');
  if (input.startAt !== undefined && (!Number.isFinite(Date.parse(input.startAt)) || Date.parse(input.startAt) < Date.now() - 60000 || Date.parse(input.startAt) > Date.now() + 7 * 86400000)) throw new Error('开始时间需设在现在至 7 天内。');
  return { ...input, providerIds, question: preset ? preset.prompt : input.question, questionName: preset ? preset.name : input.question.slice(0, 100), expected: preset ? preset.expected : input.expected, startAt: toBeijingISO(input.startAt ?? Date.now()) };
}
