'use strict';

/**
 * 薪资字段 salaryText 数据链路测试（QA 独立编写）。
 * 链路：content.getCardInfo → storage.addJob 落库 → sanitize/merge/validate 保留
 *      → buildJobBackup 导出 → 导入 → getAllData 读取 → 展示层取值。
 * 使用内存版 chrome.storage.local mock，不启动真实浏览器。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

// 必须在 require storage.js 之前安装 mock。
const store = { data: {} };
globalThis.chrome = {
  storage: {
    local: {
      async get(key) {
        const out = {};
        if (typeof key === 'string') {
          if (Object.prototype.hasOwnProperty.call(store.data, key)) out[key] = store.data[key];
        } else if (Array.isArray(key)) {
          key.forEach((k) => {
            if (Object.prototype.hasOwnProperty.call(store.data, k)) out[k] = store.data[k];
          });
        } else {
          Object.assign(out, store.data);
        }
        return out;
      },
      async set(obj) { Object.assign(store.data, obj); },
      async remove(key) { delete store.data[key]; },
      async clear() { store.data = {}; }
    },
    onChanged: {
      _listeners: [],
      addListener(fn) { this._listeners.push(fn); },
      removeListener(fn) { this._listeners = this._listeners.filter((f) => f !== fn); }
    }
  },
  runtime: { sendMessage() {}, onMessage: { addListener() {} } }
};

const bl = require('../src/core/blacklist.js');
const storage = require('../src/core/storage.js');

function reset() { store.data = {}; }

test('sanitizeJobList：保留 salaryText，旧记录回退空串且不被丢弃', () => {
  const list = bl.sanitizeJobList([
    { key: 'k1', jobId: '1', company: 'A', title: 'B', location: 'C', salaryText: '16-21K' },
    { key: 'k2', jobId: '2', company: 'D', title: 'E', location: 'F' } // 旧记录无字段
  ]);
  assert.equal(list.length, 2, '无 salaryText 的旧记录不得被丢弃');
  assert.equal(list[0].salaryText, '16-21K');
  assert.equal(list[1].salaryText, '', '缺字段回退空串');
});

test('sanitizeJobList：脏类型 salaryText 统一回退空串，其他字段不变', () => {
  const list = bl.sanitizeJobList([
    { key: 'k1', company: 'A', title: 'B', salaryText: 123 },
    { key: 'k2', company: 'C', title: 'D', salaryText: null },
    { key: 'k3', company: 'E', title: 'F', salaryText: { raw: 'x' } },
    { key: 'k4', jobId: 'j4', company: 'G', title: 'H', location: '北京', reason: 'manual', createdAt: 't0', salaryText: '20-50k' }
  ]);
  assert.deepEqual(list.map((x) => x.salaryText), ['', '', '', '20-50k']);
  const last = list[3];
  assert.equal(last.jobId, 'j4');
  assert.equal(last.company, 'G');
  assert.equal(last.title, 'H');
  assert.equal(last.location, '北京');
  assert.equal(last.reason, 'manual');
  assert.equal(last.createdAt, 't0');
});

test('sanitizeCompanyList：公司记录结构不因薪资需求而变化', () => {
  const list = bl.sanitizeCompanyList([{ name: '腾讯', reason: 'manual', createdAt: 't0' }]);
  assert.deepEqual(Object.keys(list[0]).sort(), ['createdAt', 'name', 'reason'], '公司黑名单不应新增 salaryText 字段');
});

test('mergeJobs：去重时保留先出现记录的 salaryText', () => {
  const merged = bl.mergeJobs(
    [{ key: 'x', company: 'A', title: 'B', salaryText: 'FIRST', reason: 'old' }],
    [{ key: 'x', company: 'A', title: 'B', salaryText: 'SECOND', reason: 'new' },
      { key: 'y', company: 'C', title: 'D', salaryText: 'THIRD' }]
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].salaryText, 'FIRST', '重复键保留先出现记录');
  assert.equal(merged[0].reason, 'old');
  assert.equal(merged[1].salaryText, 'THIRD');
});

test('validateJobBackup：导入校验保留 salaryText', () => {
  const raw = {
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    jobs: [
      { key: 'j1', company: 'A', title: 'B', salaryText: '16-21K' },
      { key: 'j2', company: 'C', title: 'D' }
    ]
  };
  const out = bl.validateJobBackup(raw);
  assert.equal(out.ok, true);
  assert.equal(out.data.jobs[0].salaryText, '16-21K');
  assert.equal(out.data.jobs[1].salaryText, '');
  assert.equal(out.data.updatedAt, '2026-01-01T00:00:00.000Z');
});

test('storage.addJob：info.salaryText 落库到 chrome.storage.local', async () => {
  reset();
  const entry = await storage.addJob(
    { jobId: 'abc', company: '腾讯', title: 'JAVA开发', location: '北京', salaryText: '20-50k' },
    'manual'
  );
  assert.equal(entry.salaryText, '20-50k', '返回值携带薪资');
  const persisted = store.data[storage.STORAGE_KEY].jobs[0];
  assert.equal(persisted.salaryText, '20-50k', '存储空间中确实写入薪资');
  assert.equal(persisted.key, 'jobId:abc');
});

test('storage.addJob：无薪资的 info 落库为空串，记录仍存在', async () => {
  reset();
  const entry = await storage.addJob({ company: 'A', title: 'B' }, 'manual');
  assert.equal(entry.salaryText, '');
  assert.equal((await storage.getJobBlacklist()).length, 1);
});

test('storage.normalizeData / getAllData：读取旧数据时补齐 salaryText 且不丢弃记录', async () => {
  reset();
  store.data[storage.STORAGE_KEY] = {
    settings: { minSalaryK: 20, enabled: true },
    companies: [],
    jobs: [{ key: 'legacy', company: 'A', title: 'B' }]
  };
  const data = await storage.getAllData();
  assert.equal(data.jobs.length, 1);
  assert.equal(data.jobs[0].salaryText, '');
});

test('导入含 salaryText 的 jobs.json 后薪资不丢（validateJobBackup → importBackup → getAllData）', async () => {
  reset();
  const jobsJson = {
    version: 1,
    updatedAt: '2026-02-02T00:00:00.000Z',
    jobs: [
      { key: 'jobId:imp1', jobId: 'imp1', company: '字节', title: '算法', salaryText: '40-60K' },
      { key: 'imp2', company: '阿里', title: '前端', salaryText: '' }
    ]
  };
  const checked = bl.validateJobBackup(JSON.parse(JSON.stringify(jobsJson)));
  assert.equal(checked.ok, true);
  const result = await storage.importBackup({ jobs: checked.data.jobs });
  assert.equal(result.jobsAdded, 2);

  const data = await storage.getAllData();
  assert.deepEqual(data.jobs.map((x) => x.salaryText), ['40-60K', '']);
});

test('buildJobBackup：导出内容带 salaryText，且 JSON 序列化往返不丢失', () => {
  const data = {
    jobs: [
      { key: 'j1', company: 'A', title: 'B', salaryText: '16-21K' },
      { key: 'j2', company: 'C', title: 'D', salaryText: '面议' },
      { key: 'j3', company: 'E', title: 'F' }
    ]
  };
  const backup = storage.buildJobBackup(data);
  assert.equal(backup.version, 1);
  assert.equal(typeof backup.updatedAt, 'string');
  assert.deepEqual(backup.jobs.map((x) => x.salaryText), ['16-21K', '面议', '']);

  const roundTrip = JSON.parse(JSON.stringify(backup));
  assert.equal(roundTrip.jobs[0].salaryText, '16-21K');
  assert.equal(roundTrip.jobs[1].salaryText, '面议');
  assert.equal(roundTrip.jobs[2].salaryText, '');
});

test('薪资字段端到端往返：addJob 落库 → 导出 → 清空 → 重新导入 → 读取一致', async () => {
  reset();
  await storage.addJob({ jobId: 'e2e', company: '腾讯', title: '后端', location: '深圳', salaryText: '30-50K' }, 'manual');
  const before = await storage.getAllData();

  const exported = storage.buildJobBackup(before);
  assert.equal(exported.jobs[0].salaryText, '30-50K', '导出第一步不能丢');

  await storage.clearJobs();
  assert.equal((await storage.getJobBlacklist()).length, 0, '确认已清空，后续读取来自导入');

  const checked = bl.validateJobBackup(JSON.parse(JSON.stringify(exported)));
  await storage.importBackup({ jobs: checked.data.jobs });
  const after = await storage.getAllData();

  assert.equal(after.jobs.length, 1);
  assert.equal(after.jobs[0].salaryText, '30-50K', '导出→导入闭环后薪资字段必须原样保留');
  assert.equal(after.jobs[0].key, 'jobId:e2e');
});

test('展示层取值：displaySalary 语义（空值显示占位符）可从记录字段推导', () => {
  // 展示层为 DOM 脚本，此处验证其输入字段在链路末端依然可读且非空化。
  const records = bl.sanitizeJobList([
    { key: 'a', company: 'A', title: 'B', salaryText: '16-21K' },
    { key: 'b', company: 'C', title: 'D' }
  ]);
  const display = (v) => {
    const text = String(v == null ? '' : v).trim();
    return text ? text : '—';
  };
  assert.equal(display(records[0].salaryText), '16-21K');
  assert.equal(display(records[1].salaryText), '—');
  assert.equal(display(null), '—');
});
