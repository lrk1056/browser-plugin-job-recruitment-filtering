'use strict';

/**
 * fields.js 纯函数单元测试（QA 独立编写）。
 * 覆盖：UMD 导出契约、薪资拆分写法矩阵、地点拆分矩阵（含公司名不误拆）、
 * normalizeJobFields 回填空字段 / 不改入参 / 幂等、非字符串与空值容错。
 * 说明：本测试用真实 font.js / salary.js 作为可选依赖，不启动浏览器、不加载 DOM。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const fields = require('../src/core/fields.js');
const font = require('../src/core/font.js');
const salary = require('../src/core/salary.js');

/** 构造 PUA 数字字符：n=0 → U+E031('0')。 */
const pua = (n) => String.fromCharCode(font.PUA_DIGIT_BASE + n);

test('fields.js 导出契约：三个纯函数签名与 UMD 全局挂载一致', () => {
  ['splitSalaryFromTitle', 'splitLocationFromCompany', 'normalizeJobFields'].forEach((name) => {
    assert.equal(typeof fields[name], 'function', `缺少纯函数 ${name}`);
    assert.equal(fields[name].length, 1, `${name} 应只接收一个入参`);
  });
  assert.ok(globalThis.BossFilterCore, '应挂载全局核心命名空间');
  assert.strictEqual(globalThis.BossFilterCore.fields, fields, '浏览器全局 fields 应与 require 结果同一对象');
});

// ===== 薪资拆分矩阵 =====
const salaryCases = [
  ['截图样例：岗位名吞掉连字符薪资', '中级java开发工程师15-25K', '中级java开发工程师', '15-25K'],
  ['波浪线写法', 'Java开发16~21K', 'Java开发', '16~21K'],
  ['小写 k 写法', '前端20-50k', '前端', '20-50k'],
  ['万单位区间', '算法1.5-2万', '算法', '1.5-2万'],
  ['「以下」上限写法', '运维3K以下', '运维', '3K以下'],
  ['「以上」下限写法', '测试50K以上', '测试', '50K以上'],
  ['13 薪后缀：薪资含 ·13薪 且标题不残留', '后端16-21K·13薪', '后端', '16-21K·13薪'],
  ['非数值薪资「面议」', '产品面议', '产品', '面议'],
  ['无单位数字不误拆（15 工程师是岗位名一部分）', 'Java开发15工程师', 'Java开发15工程师', ''],
  ['经验年限不误拆为薪资', '3-5年经验Java开发', '3-5年经验Java开发', ''],
  ['PUA 数字在源头自动 decode 后拆出明文薪资',
    'Java开发' + pua(1) + pua(5) + '-' + pua(2) + pua(5) + 'K', 'Java开发', '15-25K']
];

salaryCases.forEach(([desc, input, expectedTitle, expectedSalary]) => {
  test(`splitSalaryFromTitle：${desc}`, () => {
    const out = fields.splitSalaryFromTitle(input);
    assert.deepEqual(out, { title: expectedTitle, salaryText: expectedSalary }, `输入：${input}`);
  });
});

test('splitSalaryFromTitle：拆出的薪资可被 salary.js 真正解析并参与过滤', () => {
  const { title, salaryText } = fields.splitSalaryFromTitle('中级java开发工程师15-25K');
  assert.equal(title, '中级java开发工程师');
  assert.equal(salary.parseSalaryInfo(salaryText).lowerK, 15, '拆出的 15-25K 下限应为 15K');
  assert.equal(salary.shouldHideBySalary(salaryText, 20), true, '15K 低于 20K 阈值应隐藏');
  assert.equal(salary.shouldHideBySalary(salaryText, 10), false, '15K 高于 10K 阈值应保留');
});

test('splitSalaryFromTitle：标题含多个片段时优先采纳可解析数值的薪资', () => {
  const out = fields.splitSalaryFromTitle('前端面议15-25K');
  assert.equal(out.salaryText, '15-25K', '数值薪资应优先于兜底的「面议」');
  assert.equal(font.hasPuaDigits(out.title + out.salaryText), false);
});

// ===== 地点拆分矩阵 =====
const locationCases = [
  ['截图样例：· 分隔的城市/区/街道整体为地点', '北京·海淀区·紫竹桥', '', '北京·海淀区·紫竹桥'],
  ['圆点分隔符 •', '上海•浦东新区', '', '上海•浦东新区'],
  ['无分隔符的连续行政区', '北京海淀区', '', '北京海淀区'],
  ['省份 + 城市', '广东省深圳市', '', '广东省深圳市'],
  ['公司后缀「有限公司」不误拆', '北京字节跳动科技有限公司', '北京字节跳动科技有限公司', ''],
  ['公司后缀「科技/有限」不误拆', '腾讯科技（深圳）有限公司', '腾讯科技（深圳）有限公司', ''],
  ['公司后缀「集团」不误拆', '阿里巴巴集团', '阿里巴巴集团', ''],
  ['无地点特征的普通文本保持公司名', '普通公司名', '普通公司名', ''],
  ['空串安全返回', '', '', '']
];

locationCases.forEach(([desc, input, expectedCompany, expectedLocation]) => {
  test(`splitLocationFromCompany：${desc}`, () => {
    const out = fields.splitLocationFromCompany(input);
    assert.deepEqual(out, { company: expectedCompany, location: expectedLocation }, `输入：${input}`);
  });
});

// ===== normalizeJobFields =====
test('normalizeJobFields：截图样例——非空 company 原样保留，薪资从 title 拆出、地点副本回填空 location', () => {
  // 语义变更（公司名提取错误 BugFix）：company 不再因「看起来像地点」被清空，
  // 传入的非空值一律原样保留；地点文本副本只回填到空的 location，展示层另做占位处理。
  const out = fields.normalizeJobFields({
    title: '中级java开发工程师15-25K',
    company: '北京·海淀区·紫竹桥',
    location: '',
    salaryText: ''
  });
  assert.deepEqual(out, {
    title: '中级java开发工程师',
    company: '北京·海淀区·紫竹桥',
    location: '北京·海淀区·紫竹桥',
    salaryText: '15-25K'
  });
});

test('normalizeJobFields：保留已有的 location / salaryText，不被拆分结果覆盖', () => {
  const out = fields.normalizeJobFields({
    title: '开发15-25K',
    company: '北京·海淀区·紫竹桥',
    location: '上海·浦东新区',
    salaryText: '30-50K'
  });
  assert.equal(out.location, '上海·浦东新区', '已有地点优先');
  assert.equal(out.salaryText, '30-50K', '已有薪资优先');
  assert.equal(out.title, '开发');
});

test('normalizeJobFields：不修改入参（冻结入参仍可正常执行）', () => {
  const input = Object.freeze({
    title: '中级java开发工程师15-25K',
    company: '北京·海淀区·紫竹桥',
    location: '',
    salaryText: ''
  });
  const out = fields.normalizeJobFields(input);
  assert.equal(input.title, '中级java开发工程师15-25K', '入参 title 不得被改写');
  assert.equal(input.company, '北京·海淀区·紫竹桥', '入参 company 不得被改写');
  assert.notStrictEqual(out, input, '必须返回全新对象');
  assert.equal(out.title, '中级java开发工程师');
});

test('normalizeJobFields：幂等——对结果再执行一次输出不变', () => {
  const once = fields.normalizeJobFields({
    title: '中级java开发工程师15-25K',
    company: '北京·海淀区·紫竹桥',
    location: '',
    salaryText: ''
  });
  const twice = fields.normalizeJobFields(once);
  assert.deepEqual(twice, once, '清洗结果应可直接再清洗而不漂移');
});

test('normalizeJobFields：非对象 / 空值 / 脏类型容错为全空字段', () => {
  [null, undefined, '字符串', 123].forEach((bad) => {
    assert.deepEqual(fields.normalizeJobFields(bad),
      { title: '', company: '', location: '', salaryText: '' }, `脏入参：${String(bad)}`);
  });
});

test('纯函数：非字符串字段（null / 数字 / 对象）不抛错', () => {
  [null, undefined, 123, {}, []].forEach((bad) => {
    assert.deepEqual(fields.splitSalaryFromTitle(bad), { title: '', salaryText: '' });
    assert.deepEqual(fields.splitLocationFromCompany(bad), { company: '', location: '' });
  });
});

test('normalizeJobFields：PUA 乱码字段先 decode 再拆分，输出无 PUA 残留', () => {
  const out = fields.normalizeJobFields({
    title: 'Java开发' + pua(1) + pua(5) + '-' + pua(2) + pua(5) + 'K',
    company: '北京·海淀区·' + pua(3) + pua(0) + '桥',
    location: '',
    salaryText: ''
  });
  assert.equal(out.salaryText, '15-25K');
  assert.equal(out.title, 'Java开发');
  assert.equal(out.location, '北京·海淀区·30桥');
  assert.equal(font.hasPuaDigits(JSON.stringify(out)), false, '输出不得残留 PUA 码点');
});
