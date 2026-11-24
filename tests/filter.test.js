'use strict';

/**
 * filterBlacklist / normalizeFilterTerm 纯函数测试（QA 独立编写）。
 * 覆盖：type 三分支、包含匹配、大小写与全角/半角空白不敏感、
 * 两条件组合、空结果、不修改原数据、异常输入、data.filter 兼容形态、
 * 以及「薪资只展示不参与筛选」的行为约束。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const bl = require('../src/core/blacklist.js');

/** 标准数据集：2 家公司 + 3 个岗位，含 salaryText 与空值。 */
function makeData() {
  return {
    settings: { version: 1, minSalaryK: 20, enabled: true },
    companies: [
      { name: '腾讯科技', reason: 'manual', createdAt: 't1' },
      { name: '字节跳动', reason: 'manual', createdAt: 't2' }
    ],
    jobs: [
      { key: 'j1', jobId: '1', company: '腾讯科技', title: 'JAVA开发', location: '北京', salaryText: '20-50k' },
      { key: 'j2', jobId: '2', company: '腾讯科技', title: '前端工程师', location: '深圳', salaryText: '' },
      { key: 'j3', jobId: '3', company: '字节跳动', title: '算法工程师', location: '北京', salaryText: '面议' }
    ]
  };
}

test('filterBlacklist：type=all + 空筛选词返回全部 5 条（2 公司 + 3 岗位）', () => {
  const data = makeData();
  const out = bl.filterBlacklist(data, { type: 'all', company: '', title: '' });
  assert.equal(out.companies.length, 2);
  assert.equal(out.jobs.length, 3);
  assert.equal(out.companies.length + out.jobs.length, 5);
  assert.deepEqual(out.companies.map((x) => x.name), ['腾讯科技', '字节跳动']);
  assert.deepEqual(out.jobs.map((x) => x.key), ['j1', 'j2', 'j3']);
});

test('filterBlacklist：type=company 只返回公司，且不受 title 条件影响', () => {
  const data = makeData();
  const out = bl.filterBlacklist(data, { type: 'company', company: '', title: '开发' });
  assert.equal(out.companies.length, 2, '公司记录没有岗位字段，title 不应影响公司结果');
  assert.deepEqual(out.jobs, [], 'type=company 时岗位必须为空数组');
});

test('filterBlacklist：type=company + 公司名包含匹配', () => {
  const data = makeData();
  const out = bl.filterBlacklist(data, { type: 'company', company: '字节', title: '' });
  assert.deepEqual(out.companies.map((x) => x.name), ['字节跳动']);
  assert.deepEqual(out.jobs, []);
});

test('filterBlacklist：type=job 只返回岗位，且不受公司黑名单 name 影响', () => {
  const data = makeData();
  const out = bl.filterBlacklist(data, { type: 'job', company: '', title: '' });
  assert.deepEqual(out.companies, [], 'type=job 时公司必须为空数组');
  assert.equal(out.jobs.length, 3);
});

test('filterBlacklist：type=job + company=字节 只命中岗位黑名单里公司含「字节」的记录', () => {
  const data = makeData();
  const out = bl.filterBlacklist(data, { type: 'job', company: '字节', title: '' });
  assert.equal(out.companies.length, 0);
  assert.deepEqual(out.jobs.map((x) => x.key), ['j3'], '岗位黑名单里只有 j3 的公司含「字节」');
});

test('filterBlacklist：type=job + title 包含匹配（大小写不敏感）', () => {
  const data = makeData();
  const lower = bl.filterBlacklist(data, { type: 'job', company: '', title: 'java' });
  assert.deepEqual(lower.jobs.map((x) => x.key), ['j1'], '小写 java 应命中 JAVA开发');
  const upper = bl.filterBlacklist(data, { type: 'job', company: '', title: 'JAVA' });
  assert.deepEqual(upper.jobs.map((x) => x.key), ['j1']);
});

test('filterBlacklist：公司名 + 岗位名两条件组合为 AND，精准命中', () => {
  const data = makeData();
  const out = bl.filterBlacklist(data, { type: 'all', company: '腾讯', title: '开发' });
  assert.deepEqual(out.companies.map((x) => x.name), ['腾讯科技'], '公司黑名单按 name 匹配公司词');
  assert.deepEqual(out.jobs.map((x) => x.key), ['j1'], 'j2 前端工程师不含「开发」，应被排除');
});

test('filterBlacklist：title 条件不影响公司黑名单的匹配结果', () => {
  const data = makeData();
  const out = bl.filterBlacklist(data, { type: 'all', company: '腾讯', title: '不存在的岗位' });
  assert.deepEqual(out.companies.map((x) => x.name), ['腾讯科技'], '公司记录无 title，不应被 title 条件过滤掉');
  assert.deepEqual(out.jobs, [], '岗位 title 均不含该词，应为空');
});

test('filterBlacklist：全角/半角空白不敏感', () => {
  const data = {
    companies: [{ name: 'Acme　Corp' }], // 公司名中含全角空格 U+3000
    jobs: [
      { key: 'a', company: 'Acme　Corp', title: '软件 工程师', salaryText: '20-50k' },
      { key: 'b', company: 'Other', title: '销售', salaryText: '' }
    ]
  };
  const c = bl.filterBlacklist(data, { type: 'company', company: 'acmecorp', title: '' });
  assert.deepEqual(c.companies.map((x) => x.name), ['Acme　Corp'], '筛选词忽略全角空白，大小写不敏感');

  const j = bl.filterBlacklist(data, { type: 'job', company: '', title: '软件工程师' });
  assert.deepEqual(j.jobs.map((x) => x.key), ['a'], '岗位名中的半角空白应被忽略');
});

test('filterBlacklist：无结果时两个列表均为空数组', () => {
  const data = makeData();
  const out = bl.filterBlacklist(data, { type: 'all', company: '不存在的公司', title: '不存在的岗位' });
  assert.deepEqual(out, { companies: [], jobs: [] });
});

test('filterBlacklist：不修改传入数据（深比较 + 元素引用同一）', () => {
  const data = makeData();
  const snapshot = JSON.parse(JSON.stringify(data));
  const out = bl.filterBlacklist(data, { type: 'all', company: '腾讯', title: '开发' });

  assert.deepEqual(data, snapshot, '调用后原数据对象不得发生任何变化');
  assert.equal(out.companies[0], data.companies[0], '返回元素应为原对象引用（只读展示）');
  assert.equal(out.jobs[0], data.jobs[0]);
});

test('filterBlacklist：兼容字符串数组元素（公司与岗位）', () => {
  const data = {
    companies: ['腾讯科技', '字节跳动'],
    jobs: ['腾讯科技JAVA开发', '字节跳动算法工程师']
  };
  const c = bl.filterBlacklist(data, { type: 'company', company: '腾讯', title: '' });
  assert.deepEqual(c.companies, ['腾讯科技']);

  const j = bl.filterBlacklist(data, { type: 'job', company: '腾讯', title: 'java' });
  assert.deepEqual(j.jobs, ['腾讯科技JAVA开发'], '字符串元素同时作为公司名与岗位名参与匹配');
});

test('filterBlacklist：异常输入不抛错，返回空数组或全量', () => {
  assert.deepEqual(bl.filterBlacklist(null, { type: 'all', company: '', title: '' }), { companies: [], jobs: [] });
  assert.deepEqual(bl.filterBlacklist({}, null), { companies: [], jobs: [] });
  assert.deepEqual(bl.filterBlacklist({ companies: null, jobs: undefined }, {}), { companies: [], jobs: [] });

  const dirty = {
    companies: [null, 42, '腾讯', { name: '阿里' }],
    jobs: [null, 42, { company: '腾讯', title: '开发' }]
  };
  // 脏元素（null / 数字）应被安全跳过，不抛异常；「阿里」不含「腾讯」被排除。
  const out = bl.filterBlacklist(dirty, { type: 'all', company: '腾讯', title: '' });
  assert.deepEqual(out.companies, ['腾讯']);
  assert.deepEqual(out.jobs, [{ company: '腾讯', title: '开发' }]);
});

test('filterBlacklist：未知 type 视为 all', () => {
  const data = makeData();
  const out = bl.filterBlacklist(data, { type: 'salary', company: '腾讯', title: '开发' });
  assert.equal(out.companies.length, 1);
  assert.equal(out.jobs.length, 1);
});

test('filterBlacklist：薪资字段不参与筛选（带 salary 条件被忽略）', () => {
  const data = makeData();
  const withSalaryCond = bl.filterBlacklist(data, {
    type: 'all', company: '', title: '', salaryMin: '9999', salaryText: '16-21K'
  });
  const plain = bl.filterBlacklist(data, { type: 'all', company: '', title: '' });
  assert.deepEqual(withSalaryCond, plain, '任何薪资相关条件都不应改变筛选结果');
  assert.equal(withSalaryCond.jobs.length, 3);
});

test('filterBlacklist：兼容 data.filter 形态（不传第二参数）', () => {
  const data = makeData();
  data.filter = { type: 'job', company: '腾讯', title: '开发' };
  const out = bl.filterBlacklist(data);
  assert.deepEqual(out.companies, []);
  assert.deepEqual(out.jobs.map((x) => x.key), ['j1'], '应从 data.filter 读取条件');
});

test('filterBlacklist：第二参数优先于 data.filter', () => {
  const data = makeData();
  data.filter = { type: 'job', company: '腾讯', title: '开发' };
  const out = bl.filterBlacklist(data, { type: 'company', company: '字节', title: '' });
  assert.deepEqual(out.companies.map((x) => x.name), ['字节跳动']);
  assert.deepEqual(out.jobs, []);
});

test('normalizeFilterTerm：去空白（含全角）、小写、非字符串回退', () => {
  assert.equal(bl.normalizeFilterTerm('  A\tB　c '), 'abc');
  assert.equal(bl.normalizeFilterTerm('JAVA开发'), 'java开发');
  assert.equal(bl.normalizeFilterTerm(null), '');
  assert.equal(bl.normalizeFilterTerm(undefined), '');
  assert.equal(bl.normalizeFilterTerm(123), '123');
});
