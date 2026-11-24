'use strict';

/**
 * storage.js 纯函数 + 异步读写测试。
 * 通过内存版 chrome.storage.local mock 覆盖持久化相关逻辑，无需真实浏览器。
 */

// 必须先安装 mock，再 require storage.js（其订阅初始化会检查 chrome API）。
const store = { data: {} };
globalThis.chrome = {
  storage: {
    local: {
      async get(key) {
        const out = {};
        if (typeof key === 'string') {
          if (Object.prototype.hasOwnProperty.call(store.data, key)) {
            out[key] = store.data[key];
          }
        } else if (Array.isArray(key)) {
          key.forEach((k) => {
            if (Object.prototype.hasOwnProperty.call(store.data, k)) out[k] = store.data[k];
          });
        } else {
          Object.assign(out, store.data);
        }
        return out;
      },
      async set(obj) {
        Object.assign(store.data, obj);
      },
      async remove(key) {
        delete store.data[key];
      },
      async clear() {
        store.data = {};
      }
    },
    onChanged: {
      _listeners: [],
      addListener(fn) { this._listeners.push(fn); },
      removeListener(fn) { this._listeners = this._listeners.filter((f) => f !== fn); }
    }
  },
  runtime: {
    sendMessage() {},
    onMessage: { addListener() {} }
  }
};

const test = require('node:test');
const assert = require('node:assert/strict');
const storage = require('../src/core/storage.js');

function reset() {
  store.data = {};
}

test('createDefaultData：每次返回独立深拷贝', () => {
  const a = storage.createDefaultData();
  const b = storage.createDefaultData();
  a.settings.minSalaryK = 99;
  a.companies.push({ name: 'x' });
  assert.equal(b.settings.minSalaryK, 20);
  assert.equal(b.companies.length, 0);
  assert.deepEqual(b.jobs, []);
});

test('sanitizeSettings：合法值与非法值回退', () => {
  assert.deepEqual(
    storage.sanitizeSettings({ minSalaryK: 30, enabled: false }),
    { version: 1, minSalaryK: 30, enabled: false }
  );
  assert.equal(storage.sanitizeSettings({ minSalaryK: -1 }).minSalaryK, 20);
  assert.equal(storage.sanitizeSettings({ minSalaryK: 2000 }).minSalaryK, 20);
  assert.equal(storage.sanitizeSettings({ minSalaryK: 'abc' }).minSalaryK, 20);
  assert.equal(storage.sanitizeSettings({ minSalaryK: 0 }).minSalaryK, 0, '阈值 0 合法');
  assert.equal(storage.sanitizeSettings({ enabled: 'yes' }).enabled, true, '非法 enabled 回退默认');
});

test('validateSettingsBackup：结构校验', () => {
  assert.equal(storage.validateSettingsBackup(null).ok, false);
  assert.equal(storage.validateSettingsBackup({}).ok, false, '无 minSalaryK/enabled');
  const ok = storage.validateSettingsBackup({ minSalaryK: 25, enabled: false });
  assert.equal(ok.ok, true);
  assert.equal(ok.data.minSalaryK, 25);
  assert.equal(ok.data.enabled, false);
});

test('buildSettingsBackup / buildCompanyBackup / buildJobBackup：导出结构与清洗', () => {
  const s = storage.buildSettingsBackup({ settings: { minSalaryK: 35, enabled: true } });
  assert.deepEqual(s, { version: 1, minSalaryK: 35, enabled: true });

  const c = storage.buildCompanyBackup({ companies: [{ name: '腾讯' }, { name: '腾讯' }] });
  assert.equal(c.version, 1);
  assert.equal(typeof c.updatedAt, 'string');
  assert.equal(c.companies.length, 1);

  const j = storage.buildJobBackup({ jobs: [{ key: 'jobId:x' }, { key: 'jobId:x' }] });
  assert.equal(j.version, 1);
  assert.equal(j.jobs.length, 1);
});

test('异步 addCompany / removeCompany / clearCompanies：去重与删除', async () => {
  reset();
  const first = await storage.addCompany('腾讯科技', 'manual');
  assert.equal(first.name, '腾讯科技');

  const dup = await storage.addCompany('腾讯-科技', 'manual');
  assert.equal(dup.name, '腾讯科技');
  assert.equal((await storage.getCompanyBlacklist()).length, 1, '归一化重复不应新增');

  await storage.removeCompany('腾讯 科技');
  assert.equal((await storage.getCompanyBlacklist()).length, 0, '带空白的公司名也能删除');

  await storage.addCompany('A');
  await storage.addCompany('B');
  await storage.clearCompanies();
  assert.equal((await storage.getCompanyBlacklist()).length, 0);
});

test('异步 addJob / removeJob：jobId 键、组合键回退与去重', async () => {
  reset();
  const e = await storage.addJob({ jobId: 'abc', company: 'A', title: 'B', location: 'C' }, 'manual');
  assert.equal(e.key, 'jobId:abc');

  await storage.addJob({ jobId: 'abc', company: 'X' }, 'manual');
  assert.equal((await storage.getJobBlacklist()).length, 1, '相同 jobId 去重');

  const e2 = await storage.addJob({ company: 'A', title: 'B', location: 'C' }, 'manual');
  assert.equal(e2.key, 'A|B|C');
  assert.equal((await storage.getJobBlacklist()).length, 2);

  await storage.removeJob('jobId:abc');
  assert.equal((await storage.getJobBlacklist()).length, 1);
  await assert.rejects(() => storage.addJob({ company: 'A' }, 'manual'), /无法识别该岗位信息/);
});

test('异步 setSettings：局部更新不重置其他字段，非法值回退', async () => {
  reset();
  assert.equal((await storage.getSettings()).minSalaryK, 20);

  let s = await storage.setSettings({ minSalaryK: 25 });
  assert.equal(s.minSalaryK, 25);

  s = await storage.setSettings({ enabled: false });
  assert.equal(s.minSalaryK, 25, '局部更新应保留阈值');
  assert.equal(s.enabled, false);

  s = await storage.setSettings({ minSalaryK: 5000 });
  assert.equal(s.minSalaryK, 20, '越界值回退默认 20');
});

test('异步 importBackup：settings/companies/jobs 三类合并去重', async () => {
  reset();
  await storage.addCompany('腾讯');
  await storage.addJob({ jobId: 'x' });
  await storage.setSettings({ minSalaryK: 30 });

  const result = await storage.importBackup({
    settings: { minSalaryK: 40, enabled: false },
    companies: [{ name: '腾讯' }, { name: '阿里' }],
    jobs: [{ key: 'jobId:x' }, { key: 'jobId:y' }]
  });

  assert.equal(result.companiesAdded, 1);
  assert.equal(result.jobsAdded, 1);
  assert.deepEqual(result.total, { companies: 2, jobs: 2 });

  const data = await storage.getAllData();
  assert.equal(data.settings.minSalaryK, 40);
  assert.equal(data.settings.enabled, false);
  assert.deepEqual(data.companies.map((x) => x.name), ['腾讯', '阿里']);
  assert.deepEqual(data.jobs.map((x) => x.key), ['jobId:x', 'jobId:y']);
});

test('异步 getAllData：读取时统一规范化脏数据', async () => {
  reset();
  store.data[storage.STORAGE_KEY] = {
    settings: { minSalaryK: 9999 },
    companies: [{ name: '腾讯' }, { name: '腾讯' }],
    jobs: [{ key: 'jobId:a' }, { key: 'jobId:a' }]
  };
  const data = await storage.getAllData();
  assert.equal(data.settings.minSalaryK, 20, '越界阈值被规范化');
  assert.equal(data.companies.length, 1);
  assert.equal(data.jobs.length, 1);
});
