'use strict';

/**
 * 薪资解析纯函数单元测试。
 * 验证依据：需求中的「下限判断 + 非标薪资换算 + 阈值开关」规则。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const salary = require('../src/core/salary.js');

test('normalizeSalaryText：全角/连接号/逗号/空格统一', () => {
  assert.equal(salary.normalizeSalaryText('16~21K'), '16-21k');
  assert.equal(salary.normalizeSalaryText('16～21K'), '16-21k');      // 全角波浪线
  assert.equal(salary.normalizeSalaryText('16至21K'), '16-21k');
  assert.equal(salary.normalizeSalaryText('16到21K'), '16-21k');
  assert.equal(salary.normalizeSalaryText('１６－２１Ｋ'), '16-21k');   // 全角数字与全角连字符
  assert.equal(salary.normalizeSalaryText(' 16 21 K '), '1621k');     // 空白被移除
  assert.equal(salary.normalizeSalaryText('1,000元/月'), '1000元/月'); // 千分位逗号被移除
});

test('parseSalaryInfo：标准区间取下限', () => {
  const info = salary.parseSalaryInfo('16-21K');
  assert.equal(info.lowerK, 16);
  assert.equal(info.upperK, 21);
  assert.equal(info.isNegotiable, false);
  assert.equal(salary.parseSalaryInfo('20-50k').lowerK, 20);
});

test('parseSalaryInfo：非标薪资（3K以下 / 50K以上 / 面议 / 万）', () => {
  const low = salary.parseSalaryInfo('3K以下');
  assert.equal(low.lowerK, 0);
  assert.equal(low.upperK, 3);

  const high = salary.parseSalaryInfo('50K以上');
  assert.equal(high.lowerK, 50);
  assert.equal(high.upperK, 50);

  const wan = salary.parseSalaryInfo('1.5-2万');
  assert.equal(wan.lowerK, 15);
  assert.equal(wan.upperK, 20);

  assert.equal(salary.parseSalaryInfo('面议').isNegotiable, true);
  assert.equal(salary.parseSalaryInfo('面议').lowerK, 0);
  assert.equal(salary.parseSalaryInfo('不限').lowerK, 0);
  assert.equal(salary.parseSalaryInfo('').lowerK, 0);
  assert.equal(salary.parseSalaryInfo('').isNegotiable, true);
});

test('parseSalaryLowerBoundK：边界值与带空格/全角/逗号写法', () => {
  assert.equal(salary.parseSalaryLowerBoundK('0.5K'), 0.5);       // 低于 1
  assert.equal(salary.parseSalaryLowerBoundK('16~21K'), 16);
  assert.equal(salary.parseSalaryLowerBoundK('16～２１Ｋ'), 16);
  assert.equal(salary.parseSalaryLowerBoundK('２0 - 50 k'), 20);  // 混合全角 + 空格
  assert.equal(salary.parseSalaryLowerBoundK('2,000元/月'), 2);   // 元/月换算为 K
  assert.equal(salary.parseSalaryLowerBoundK('500元/天'), 10.88); // 500*21.75/1000=10.875，roundK 后为 10.88
});

test('shouldHideBySalary：默认阈值 20 的结果', () => {
  assert.equal(salary.shouldHideBySalary('16-21K', 20), true,  '16-21K 下限 16 应隐藏');
  assert.equal(salary.shouldHideBySalary('16~21K', 20), true);
  assert.equal(salary.shouldHideBySalary('20-50k', 20), false, '下限恰好等于阈值应保留');
  assert.equal(salary.shouldHideBySalary('25-40K', 20), false);
  assert.equal(salary.shouldHideBySalary('3K以下', 20), true);
  assert.equal(salary.shouldHideBySalary('50K以上', 20), false);
  // fail-open：面议/不限/空一律保留，避免解析失败导致整页职位被误杀
  assert.equal(salary.shouldHideBySalary('面议', 20), false);
  assert.equal(salary.shouldHideBySalary('不限', 20), false);
  assert.equal(salary.shouldHideBySalary('', 20), false);
  assert.equal(salary.shouldHideBySalary('1.5-2万', 20), true, '1.5-2万下限 15 应隐藏');
});

test('shouldHideBySalary：自定义阈值与阈值 0 关闭过滤', () => {
  assert.equal(salary.shouldHideBySalary('20-50k', 25), true,  '阈值 25 时下限 20 应隐藏');
  assert.equal(salary.shouldHideBySalary('1.5-2万', 15), false, '下限等于自定义阈值应保留');
  assert.equal(salary.shouldHideBySalary('50K以上', 50), false, '下限等于阈值 50 应保留');
  assert.equal(salary.shouldHideBySalary('16-21K', 0), false,  '阈值 0 不过滤薪资');
  assert.equal(salary.shouldHideBySalary('面议', 0), false,    '阈值 0 时面议不过滤');
  assert.equal(salary.shouldHideBySalary('3K以下', 0), false);
  assert.equal(salary.shouldHideBySalary('16-21K', -5), false, '负阈值视为关闭');
});

test('单位换算回归：/月 不得破坏 K 与万的优先级（本次 Bug 决定性根因）', () => {
  // 修复前 getUnitScale 先判 /月，16-21K/月 被当成「元/月」缩放 1/1000，
  // 下限算成 0.02K，导致阈值 20 下所有职位被隐藏。以下断言逐条锁死该回归。
  assert.equal(salary.parseSalaryLowerBoundK('16-21K/月'), 16, '16-21K/月 下限必须是 16K，不能是 0.02K');
  assert.equal(salary.parseSalaryLowerBoundK('16K-21K/月'), 16, '两端都带 K 的写法同样保持 16K');
  assert.equal(salary.parseSalaryLowerBoundK('16～2１K/月'), 16, '全角波浪线 + 全角数字应规范化后取 16K');
  assert.equal(salary.parseSalaryInfo('16-21K/月').upperK, 21, '上限同步保留为 21K');
  assert.equal(salary.parseSalaryLowerBoundK('50-80K/月'), 50, '高薪区间不得被缩成 0.08K');
  assert.equal(salary.parseSalaryLowerBoundK('1.5-2万/月'), 15, '万优先级高于 /月：1.5万=15K');
});

test('shouldHideBySalary：/月 写法的阈值边界', () => {
  assert.equal(salary.shouldHideBySalary('16-21K/月', 20), true, '下限 16 低于阈值 20 应隐藏');
  assert.equal(salary.shouldHideBySalary('16-21K/月', 10), false, '下限 16 不低于阈值 10 应保留');
  assert.equal(salary.shouldHideBySalary('50-80K/月', 20), false, '修复前该写法必隐藏，现在应保留');
  assert.equal(salary.shouldHideBySalary('20-50k', 20), false, '下限恰好等于阈值应保留');
});

test('isNegotiableSalaryText：只认面议，不扩大「不限」语义', () => {
  assert.equal(salary.isNegotiableSalaryText('面议'), true);
  assert.equal(salary.isNegotiableSalaryText(' 面 议 '), true, '空白不影响识别');
  assert.equal(salary.isNegotiableSalaryText('面议·13薪'), true, '面议后带薪数后缀仍属于面议');
  assert.equal(salary.isNegotiableSalaryText('面议/月'), true);
  assert.equal(salary.isNegotiableSalaryText('面议15-25K'), false, '带数值时不按面议处理');
  assert.equal(salary.isNegotiableSalaryText('面议/15-25K'), false, '后缀出现数值区间时不得误判');
  assert.equal(salary.isNegotiableSalaryText('不限'), false, '不把「不限」扩大成面议');
  assert.equal(salary.isNegotiableSalaryText('经验不限'), false);
  assert.equal(salary.isNegotiableSalaryText(''), false);
  assert.equal(salary.isNegotiableSalaryText(null), false);
});

test('shouldHideBySalary：fail-open 脏数据矩阵一律保留', () => {
  // 无法明确解析出数值下限的输入全部放行，杜绝解析异常导致整页职位被误杀。
  ['', '面议', '不限', 'abc', '--', '123', '经验不限', null, undefined].forEach((text) => {
    assert.equal(salary.shouldHideBySalary(text, 20), false, `脏数据 ${String(text)} 不应触发隐藏`);
  });
});

test('salary.js 契约：裸数字默认按 K 解析，经验年限文本须由 content.js 拦截', () => {
  // 说明：salary.js 的设计契约是「无单位数字默认 K」（见 getUnitScale 注释），
  // 所以 '3-5年' 在纯函数层会被解析为 3K-5K 并命中阈值 20；
  // 真正的防线在 content.js 的 parseExplicitSalary —— 只接受带 k/万/元 单位的数值片段。
  // 该端到端保留行为在 content.integration.test.js 中验证。
  assert.equal(salary.parseSalaryLowerBoundK('3-5年'), 3);
  assert.equal(salary.shouldHideBySalary('3-5年', 20), true);
  assert.equal(salary.shouldHideBySalary('经验不限', 20), false, '经验不限含「不限」，按面议语义保留');
});

test('shouldHideBySalary：有效数值薪资仍按阈值正确隐藏/保留，阈值 0 全部放行', () => {
  assert.equal(salary.shouldHideBySalary('3K以下', 20), true, '上限表达视为低薪，应隐藏');
  assert.equal(salary.shouldHideBySalary('16-21K', 20), true);
  assert.equal(salary.shouldHideBySalary('20-50k', 20), false);
  ['3K以下', '16-21K', '20-50k', '50-80K/月', '面议', '', 'abc'].forEach((text) => {
    assert.equal(salary.shouldHideBySalary(text, 0), false, `阈值 0 时 ${String(text)} 一律保留`);
  });
});
