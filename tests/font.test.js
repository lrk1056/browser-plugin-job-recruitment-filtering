'use strict';

/**
 * src/core/font.js 单元测试（QA 独立编写）。
 *
 * 目标：把「薪资 PUA 字体乱码」的核心解码规则钉死——
 * 1) U+E031~U+E03A 十个码点逐一映射到 0~9；
 * 2) 区间外字符（含其它 PUA）与普通文本一律 no-op；
 * 3) 非字符串入参容错；
 * 4) hasPuaDigits 真假两向；
 * 5) 截图样例、幂等性，以及 font → salary 的完整过滤链路。
 *
 * 用 String.fromCharCode 构造 PUA 字符，避免源码文件里直接粘贴私有区字符导致编码漂移。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const font = require('../src/core/font.js');
const salary = require('../src/core/salary.js');

/** 构造第 n 个 PUA 数字：n=0 → U+E031('0')，n=9 → U+E03A('9')。 */
const pua = (n) => String.fromCharCode(font.PUA_DIGIT_BASE + n);

/**
 * 截图中的乱码「-K」= E032 E036 - E033 E036，
 * 按 codePoint - 0xE031 还原为 15-25K。用码点构造 + 字面转义双重表示。
 */
const PUA_SALARY = pua(1) + pua(5) + '-' + pua(2) + pua(5) + 'K';
const PUA_SALARY_LITERAL = '\uE032\uE036-\uE033\uE036K';

test('PUA_DIGIT_BASE 常量 === 0xE031，且映射区间为连续 10 个码点', () => {
  assert.equal(font.PUA_DIGIT_BASE, 0xE031, '映射基点必须是 U+E031');
  assert.equal(font.PUA_DIGIT_BASE + 9, 0xE03A, '末码点必须是 U+E03A');
  assert.equal(typeof font.decodeFontText, 'function');
  assert.equal(typeof font.hasPuaDigits, 'function');
});

test('decodeFontText：E031→0 … E03A→9 全 10 个映射逐一断言', () => {
  for (let n = 0; n < 10; n += 1) {
    const codePoint = font.PUA_DIGIT_BASE + n;
    assert.equal(
      font.decodeFontText(String.fromCharCode(codePoint)),
      String(n),
      `U+${codePoint.toString(16).toUpperCase()} 应解码为 ${n}`
    );
  }
  // 连续 10 个 PUA 数字一次解码为 0123456789。
  const allDigits = Array.from({ length: 10 }, (_, i) => pua(i)).join('');
  assert.equal(font.decodeFontText(allDigits), '0123456789');
});

test('decodeFontText：映射区间外的 PUA（E000/E030/E03B/E100）原样保留', () => {
  const outside = [
    String.fromCharCode(0xE000),
    String.fromCharCode(0xE030), // 基点前一个码点
    String.fromCharCode(0xE03B), // 末码点后一个码点
    String.fromCharCode(0xE100),
    '\uF8FF' // 私用区末码点
  ];
  outside.forEach((ch) => {
    assert.equal(font.decodeFontText(ch), ch, `区间外字符 U+${ch.charCodeAt(0).toString(16)} 不应被改动`);
  });
  assert.equal(font.decodeFontText(pua(0) + String.fromCharCode(0xE030) + pua(9)), '0' + String.fromCharCode(0xE030) + '9');
});

test('decodeFontText：普通字符（数字/中文/K/连字符/空格/符号）no-op', () => {
  const plain = ['15-25K', '16-21K', '20-50k', '0123456789', '薪资', '北京·海淀区', '面议', '1.5-2万', '3K以下', '50K以上', 'a b\tc', 'A&B<>"\''];
  plain.forEach((text) => {
    assert.equal(font.decodeFontText(text), text, `普通文本「${text}」应原样返回`);
  });
});

test('decodeFontText：非字符串入参统一返回空串', () => {
  const invalid = ['', null, undefined, 0, 15, -1, NaN, {}, { text: 'x' }, [], [pua(1)], true, false, () => {}];
  invalid.forEach((value) => {
    assert.equal(font.decodeFontText(value), '', `非字符串入参 ${String(value)} 应返回空串`);
  });
});

test('hasPuaDigits：真假两向，非字符串返回 false', () => {
  const withPua = [pua(0), pua(9), PUA_SALARY, '薪资' + pua(5) + 'K', PUA_SALARY_LITERAL];
  withPua.forEach((text) => {
    assert.equal(font.hasPuaDigits(text), true, `「${text}」应含 PUA 数字`);
  });

  const withoutPua = ['15-25K', '16-21K', '面议', '中文', '', ' ', String.fromCharCode(0xE000), String.fromCharCode(0xE100)];
  withoutPua.forEach((text) => {
    assert.equal(font.hasPuaDigits(text), false, `「${text}」不应含 PUA 数字`);
  });

  [null, undefined, 123, {}, [], true].forEach((value) => {
    assert.equal(font.hasPuaDigits(value), false, '非字符串入参应返回 false');
  });
});

test('decodeFontText：混合文本只解码 PUA 数字，其余原样', () => {
  assert.equal(
    font.decodeFontText('薪资 ' + pua(1) + pua(5) + '-' + pua(2) + pua(5) + 'K/月 · 北京'),
    '薪资 15-25K/月 · 北京'
  );
  assert.equal(
    font.decodeFontText('Java' + pua(1) + pua(5) + '工程师' + pua(2) + pua(0) + pua(2) + pua(5)),
    'Java15工程师2025'
  );
});

test('decodeFontText：截图样例「-K」解码为 15-25K', () => {
  assert.equal(PUA_SALARY, PUA_SALARY_LITERAL, '码点构造与截图字面量应一致');
  assert.equal(font.hasPuaDigits(PUA_SALARY), true, '前置条件：样例确实是 PUA 乱码');
  assert.equal(font.decodeFontText(PUA_SALARY), '15-25K');
  assert.equal(font.decodeFontText(PUA_SALARY_LITERAL), '15-25K');
});

test('decodeFontText：幂等性——解码两次结果一致', () => {
  const once = font.decodeFontText(PUA_SALARY);
  const twice = font.decodeFontText(once);
  assert.equal(once, '15-25K');
  assert.equal(twice, once, '对明文再次解码不应变化（展示层可能重复 decode）');
  assert.equal(font.decodeFontText(font.decodeFontText('16-21K')), '16-21K');
});

test('UMD：require 后同时挂载到 module.exports 与 globalThis.BossFilterCore.font', () => {
  assert.equal(typeof font.decodeFontText, 'function');
  const globalFont = globalThis.BossFilterCore && globalThis.BossFilterCore.font;
  assert.ok(globalFont, '浏览器经典脚本路径应挂载 globalThis.BossFilterCore.font');
  assert.equal(globalFont.decodeFontText, font.decodeFontText, '两条路径应指向同一实现');
  assert.equal(globalFont.PUA_DIGIT_BASE, 0xE031);
});

test('完整链路：PUA 解码 → salary 解析 → 过滤命中；大小写口径一致且无 PUA 残留', () => {
  // Arrange：截图乱码样例。
  const decoded = font.decodeFontText(PUA_SALARY);
  assert.equal(decoded, '15-25K');
  assert.equal(font.hasPuaDigits(decoded), false, '解码结果不得残留 PUA');

  // Act / Assert：大写展示口径（历史记录 decode 结果）与小写落库口径（normalizeSalaryText 的 toLowerCase）。
  const displayText = '15-25K';
  const storedText = salary.normalizeSalaryText(decoded); // → '15-25k'
  assert.equal(storedText, '15-25k', '新落库 salaryText 为小写属预期口径差异');

  [
    { label: '显示口径', text: displayText },
    { label: '落库口径', text: storedText }
  ].forEach(({ label, text }) => {
    assert.equal(salary.parseSalaryInfo(text).lowerK, 15, `${label} ${text} 下限应为 15K`);
    assert.equal(salary.shouldHideBySalary(text, 20), true, `${label} ${text} 在阈值 20 时应隐藏`);
    assert.equal(salary.shouldHideBySalary(text, 10), false, `${label} ${text} 在阈值 10 时应保留`);
    assert.equal(font.hasPuaDigits(text), false, `${label} ${text} 不应残留 PUA`);
  });

  // 反向证明：未解码时这两步都失效（这正是本次 Bug 的根因）。
  assert.equal(salary.parseSalaryInfo(PUA_SALARY).lowerK, 0, '未解码时无法解析出数值下限');
  assert.equal(salary.shouldHideBySalary(PUA_SALARY, 20), false, '未解码时 fail-open 放行，过滤失效');
});
