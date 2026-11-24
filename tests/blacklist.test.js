'use strict';

/**
 * 黑名单匹配、职位键、清洗去重、导入校验的纯函数单元测试。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const bl = require('../src/core/blacklist.js');

test('normalizeTextKey：大小写 / 空白 / 标点归一化', () => {
  assert.equal(bl.normalizeTextKey('  腾讯  科技 '), '腾讯科技');
  assert.equal(bl.normalizeTextKey('Tencent-Tech'), 'tencenttech');
  assert.equal(bl.normalizeTextKey('字节跳动（北京）'), '字节跳动北京');
  assert.equal(bl.normalizeTextKey('ABC.,Inc'), 'abcinc');
  assert.equal(bl.normalizeTextKey('腾讯科技'), bl.normalizeTextKey('腾讯-科技'));
  assert.equal(bl.normalizeTextKey(null), '');
});

test('isCompanyBlocked：归一化命中与未命中', () => {
  assert.equal(bl.isCompanyBlocked('腾讯科技', [{ name: '腾讯科技' }]), true);
  assert.equal(bl.isCompanyBlocked('腾讯-科技', ['腾讯科技']), true, '标点差异应命中');
  assert.equal(bl.isCompanyBlocked('Tencent Tech', [{ name: 'tencent-tech' }]), true, '大小写/空白应命中');
  assert.equal(bl.isCompanyBlocked('腾讯科技', [{ name: 'tencent-tech' }]), false);
  assert.equal(bl.isCompanyBlocked('阿里巴巴', [{ name: '腾讯科技' }]), false);
  assert.equal(bl.isCompanyBlocked('', [{ name: '腾讯' }]), false, '空公司名不参与匹配');
  assert.equal(bl.isCompanyBlocked('腾讯', []), false);
});

test('makeJobKey：jobId 优先、组合键回退', () => {
  assert.equal(bl.makeJobKey({ jobId: 'abc' }), 'jobId:abc');
  assert.equal(bl.makeJobKey({ jobId: 'jobId:abc' }), 'jobId:abc', '已有前缀不重复添加');
  assert.equal(bl.makeJobKey({ jobId: '  xyz  ' }), 'jobId:xyz');
  assert.equal(bl.makeJobKey({ company: 'A', title: 'B', location: 'C' }), 'A|B|C');
  assert.equal(bl.makeJobKey({ company: 'A', title: 'B' }), 'A|B|');
  assert.equal(bl.makeJobKey({}), '||');
});

test('isMeaningfulJobInfo：有效与无效职位信息', () => {
  assert.equal(bl.isMeaningfulJobInfo({ jobId: 'x' }), true);
  assert.equal(bl.isMeaningfulJobInfo({ company: 'A', title: 'B' }), true);
  assert.equal(bl.isMeaningfulJobInfo({ company: 'A', location: 'C' }), true);
  assert.equal(bl.isMeaningfulJobInfo({ company: 'A' }), false);
  assert.equal(bl.isMeaningfulJobInfo({}), false);
});

test('isJobBlocked：新键、字符串键与旧数据兼容', () => {
  const job = { jobId: 'abc', company: 'A', title: 'B', location: 'C' };
  assert.equal(bl.isJobBlocked(job, [{ key: 'jobId:abc' }]), true);
  assert.equal(bl.isJobBlocked(job, ['jobId:abc']), true);
  assert.equal(bl.isJobBlocked(job, [{ key: 'jobId:other' }]), false);

  const noId = { company: 'A', title: 'B', location: 'C' };
  assert.equal(bl.isJobBlocked(noId, [{ key: 'A|B|C' }]), true);
  assert.equal(bl.isJobBlocked(noId, [{ company: 'A', title: 'B', location: 'C' }]), true, '兼容无 key 旧数据');
  assert.equal(bl.isJobBlocked(noId, [{ company: 'A', title: 'X', location: 'C' }]), false);
  assert.equal(bl.isJobBlocked({}, [{ key: '||' }]), false, '空信息不应命中');
});

test('checkCardBlocked：公司优先于职位，reason 正确', () => {
  const card = { company: '腾讯', jobId: 'x', title: '开发' };
  const both = bl.checkCardBlocked(card, {
    companyBlacklist: ['腾讯'],
    jobBlacklist: [{ key: 'jobId:x' }]
  });
  assert.equal(both.blocked, true);
  assert.equal(both.reason, 'company');
  assert.equal(both.matchedCompany, '腾讯');

  const onlyJob = bl.checkCardBlocked(card, {
    companyBlacklist: [],
    jobBlacklist: [{ key: 'jobId:x' }]
  });
  assert.equal(onlyJob.blocked, true);
  assert.equal(onlyJob.reason, 'job');
  assert.equal(onlyJob.matchedKey, 'jobId:x');

  const none = bl.checkCardBlocked(card, {});
  assert.equal(none.blocked, false);
  assert.equal(none.reason, '');
});

test('sanitizeCompanyList：去重并过滤脏数据', () => {
  const list = bl.sanitizeCompanyList([
    { name: '腾讯科技', reason: 'manual', createdAt: 't1' },
    '腾讯-科技',   // 归一化后与第一条重复
    '   ',
    { name: '' },
    { name: '阿里巴巴', reason: 'import' }
  ]);
  assert.equal(list.length, 2);
  assert.equal(list[0].name, '腾讯科技');
  assert.equal(list[0].reason, 'manual');
  assert.equal(list[0].createdAt, 't1', '已存在的 createdAt 应被保留');
  assert.equal(list[1].name, '阿里巴巴');
  assert.equal(list[1].createdAt.length > 0, true, '缺失 createdAt 应自动补全');
});

test('sanitizeJobList：去重并过滤无效键', () => {
  const list = bl.sanitizeJobList([
    { key: 'jobId:x', jobId: 'x', company: 'A', title: 'B', location: 'C' },
    { key: 'jobId:x' },          // 重复
    'jobId:y',
    '',                          // 无效
    '||',                        // 无效
    'jobId:',                    // 无效
    { company: 'A', title: 'B', location: 'C' } // 回退组合键
  ]);
  assert.deepEqual(list.map((x) => x.key), ['jobId:x', 'jobId:y', 'A|B|C']);
});

test('mergeCompanies / mergeJobs：合并去重且保留先出现记录', () => {
  const c = bl.mergeCompanies(
    [{ name: '腾讯科技', reason: 'old' }],
    [{ name: '腾讯-科技', reason: 'new' }, { name: '阿里' }]
  );
  assert.equal(c.length, 2);
  assert.equal(c[0].reason, 'old');

  const j = bl.mergeJobs(
    [{ key: 'jobId:x', jobId: 'x' }],
    [{ key: 'jobId:x' }, { key: 'jobId:y' }]
  );
  assert.deepEqual(j.map((x) => x.key), ['jobId:x', 'jobId:y']);
});

test('validateCompanyBackup：结构校验与清洗', () => {
  assert.equal(bl.validateCompanyBackup(null).ok, false);
  assert.equal(bl.validateCompanyBackup([]).ok, false, '根节点不能是数组');
  assert.equal(bl.validateCompanyBackup({}).ok, false, '缺少 companies');
  assert.equal(bl.validateCompanyBackup({ companies: [{ name: '' }] }).ok, false, '无有效记录');
  assert.equal(bl.validateCompanyBackup({ companies: [] }).ok, true, '空数组是合法备份');

  const ok = bl.validateCompanyBackup({
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    companies: [{ name: '腾讯' }, { name: '腾讯' }]
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.data.companies.length, 1);
  assert.equal(ok.data.version, 1);
  assert.equal(ok.data.updatedAt, '2026-01-01T00:00:00.000Z');
});

test('validateJobBackup：结构校验与清洗', () => {
  assert.equal(bl.validateJobBackup({}).ok, false, '缺少 jobs');
  assert.equal(bl.validateJobBackup({ jobs: [{}] }).ok, false, '无有效职位记录');
  assert.equal(bl.validateJobBackup({ jobs: [] }).ok, true);

  const ok = bl.validateJobBackup({
    jobs: [{ key: 'jobId:1' }, { key: 'jobId:1' }, { key: 'A|B|C' }]
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.data.jobs.length, 2);
});
