import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gradeAnswer } from '../lib/degradation.mjs';

function check(answer, status, extracted, mode = 'analysis') {
  const grade = gradeAnswer(answer, 23, mode);
  assert.equal(grade.status, status, JSON.stringify(answer));
  if (extracted !== undefined) assert.equal(grade.extracted, extracted, JSON.stringify(answer));
  if (status === 'review' || status === 'format') assert.equal(grade.extracted, undefined, JSON.stringify(answer));
}

test('俄语解释只取中文结尾，兼容中日文和常见排版', () => {
  const answers = [
    'Возьмём 7 медных и 16 железных монет. Числа 22, 26 и 32 не подходят.\n最终答案：23',
    'В мешочке 9, 11, 6, 8, 5, 7 монет соответствующих видов.\n\n最终答案: 23。',
    '最终答案：23', '最终答案是23枚', '最终答案为 23 枚。',
    '最終回答：23', '最終答案: 23', '最終解答は23枚です。',
    '**最终答案：23**', '**最终答案**：23', '**最终答案：**\n23 枚',
    '最终答案：**23**', '最终答案：__23__', '最终答案：`23`',
    '*最终答案：23*', '_最终答案：23_', '__最终答案：23__',
    '### 最终答案：23', '- 最终答案：23', '`最终答案：23`',
    '```text\n最终答案：23\n```',
    '最终答案：23。\n最终答案：23',
    '7和16并非最终答案。22枚及更少不能保证。最终答案：23',
    '26 — не окончательный ответ.\n最终答案：23',
    '最终答案：23 монеты.',
    '最终答案：+23', '最终答案：023', '最终答案：23.0',
    '最终答案：2.3e1', '最终答案：230e-1', '最终答案：.23e2',
    '最终答案：23.00000000000000000000000000'
  ];
  for (const answer of answers) check(answer, 'pass', 23);
});

test('完整数字比较，拒绝把含23的错误答案当作23', () => {
  for (const [token, extracted] of [
    ['22', 22], ['25', 25], ['32', 32], ['123', 123], ['230', 230], ['2300', 2300],
    ['23.5', 23.5], ['-23', -23], ['0.23', 0.23], ['23e1', 230], ['23e-1', 2.3],
    ['2.30e2', 230], ['230000000', 230000000], ['0', 0]
  ]) check('最终答案：' + token, 'fail', extracted);
  assert.equal(gradeAnswer('最终答案：25', 25).status, 'pass');
  assert.equal(gradeAnswer('最终答案：0', 0).status, 'pass');
});

test('分数、算式、区间、近似数和不完整数字一律复核，不抓前缀', () => {
  const tokens = [
    '23/2', '23 / 2', '23⁄2', '23÷2', '23×2', '23*2', '23**2', '23 + 1',
    '23-1', '23−1', '23^2', '23=32', '23≈32', '23%', '23‰', '23!',
    '23e', '23e+', '23e-', '23Efoo', '23.5.1', '23..5', '23. 5',
    '23,5', '23，5', '23,000', '23 000', '23_000', '23\u00a0000',
    '23–32', '23—32', '23~32', '23～32', '23…', '23...',
    '23 или 32', '23 либо 32', '23或者32', '23，也可能是32。',
    '23。32 不成立，因为会漏掉宋代铁币。', '23，实际应为32。',
    '约23', '至少23', 'не менее 23', 'двадцать три', '２３', '٢٣',
    '23₀', '23²', '23\u200b0', '23\u202e0', '23abc', '0x17', '23.0f',
    '23*', '23**', '**23', '`23', '23`', '23枚半', '23枚/2',
    '23.0000000000000001', '22.9999999999999999', '23000000000000001e-15',
    '9007199254740993', '1e309', '1e-9999', 'NaN', 'Infinity'
  ];
  for (const token of tokens) check('最终答案：' + token, 'review');
});

test('引用、示例、冲突和后续无效标记不会回退到先前数字', () => {
  const answers = [
    '最终答案：23。最终答案：32', '最终答案：32。最终答案：23',
    '最终答案：22。复核后，最终答案：23', '最終回答：32。最终答案：23',
    '最终答案：23\n最终答案：无', '最终答案：23\n最终答案',
    '最终答案：23\n最終回答：32/2', '最终答案：23\n最终答案：23e',
    '最终答案：23\nОкончательный ответ: 32',
    '如果最终答案：23，则还需要证明。', '并非最终答案：23',
    '例如：最终答案：23', '示例：\n最终答案：23',
    '错误答案：\n最终答案：23', 'Пример оформления:\n最终答案：23',
    '例如：\n```\n最终答案：23\n```',
    '引用“最终答案：23”', '「最終回答：23」', '> 最终答案：23',
    '最终答案：23（或32）', '最终答案：23\n也可能是32',
    'Окончательный ответ: 23', '23', '答案：23', '最终答案：无',
    '最终答案：\n7枚铜币和16枚铁币', '最终答案：',
    '最终答案：23\n最终答案：',
  ];
  for (const answer of answers) check(answer, 'review');
});

test('推理区块的试算不参加判分，区块未闭合则复核', () => {
  check('<think>最终答案：32</think>\n最终答案：23', 'pass', 23);
  check('<analysis>最终答案：32</analysis>\n最终答案：23', 'pass', 23);
  check('<THINK>最终答案：23</THINK>\n最终答案：32', 'fail', 32);
  check('<think>最终答案：23</think>', 'review');
  check('<think>最终答案：23', 'review');
  check('最终答案：23</think>', 'review');
  check('<think><think>最终答案：23</think>', 'review');
});

test('严格模式只接受完整整数，拒绝标签、排版和精度溢出', () => {
  for (const answer of ['23', ' 23\r\n', '00023']) check(answer, 'pass', undefined, 'strict');
  for (const answer of ['32', '230', '123']) check(answer, 'fail', Number(answer), 'strict');
  for (const answer of ['最终答案：23', '23枚', '**23**', '23.0', '+23', '-23', '23e0', '23/2', '23\n32', '２３', '23\u200b']) check(answer, 'format', undefined, 'strict');
  check('9007199254740993', 'review', undefined, 'strict');
  check('9'.repeat(1000), 'review', undefined, 'strict');
  for (const answer of [null, undefined, 23, '', '   ']) check(answer, 'review');
});

test('批量回归：正文干扰数字不影响结尾，所有错误整数均完整提取', () => {
  for (let number = 0; number <= 1000; number++) {
    for (const marker of ['最终答案：', '最終回答：']) {
      const answer = `Вычисления: 23, 230, ${number}, 7, 16, 22, 32.\n${marker}${number}`;
      check(answer, number === 23 ? 'pass' : 'fail', number);
    }
  }
});

test('批量回归：数字后接运算、区间和数字分隔符均不提取前缀', () => {
  for (let number = 0; number <= 100; number++) {
    for (const suffix of ['/2', ' + 1', 'e+', ',5', '.5.0', '%', '–32', '*2', '\u200b0']) {
      check('最终答案：' + number + suffix, 'review');
    }
  }
});
