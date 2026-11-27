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
  assert.equal(b.settings.minSalaryK, 5);
  assert.equal(b.companies.length, 0);
  assert.deepEqual(b.jobs, []);
});

test('sanitizeSettings：合法值与非法值回退', () => {
  assert.deepEqual(
    storage.sanitizeSettings({ minSalaryK: 30, enabled: false }),
    { minSalaryK: 30, enabled: false, hideNegotiable: false, hideAgency: false }
  );
  assert.equal(storage.sanitizeSettings({ minSalaryK: -1 }).minSalaryK, 5);
  assert.equal(storage.sanitizeSettings({ minSalaryK: 2000 }).minSalaryK, 5);
  assert.equal(storage.sanitizeSettings({ minSalaryK: 'abc' }).minSalaryK, 5);
  assert.equal(storage.sanitizeSettings({ minSalaryK: 0 }).minSalaryK, 0, '阈值 0 合法');
  assert.equal(storage.sanitizeSettings({ enabled: 'yes' }).enabled, true, '非法 enabled 回退默认');
  assert.equal(storage.sanitizeSettings({}).hideNegotiable, false, '面议过滤默认关闭');
  assert.equal(storage.sanitizeSettings({ hideNegotiable: true }).hideNegotiable, true);
  assert.equal(storage.sanitizeSettings({ hideNegotiable: 'yes' }).hideNegotiable, false, '非法值回退默认');
  assert.equal(storage.sanitizeSettings({}).hideAgency, false, '代招过滤默认关闭');
  assert.equal(storage.sanitizeSettings({ hideAgency: true }).hideAgency, true);
  assert.equal(storage.sanitizeSettings({ hideAgency: 'yes' }).hideAgency, false, '非法值回退默认');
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
  assert.equal((await storage.getSettings()).minSalaryK, 5);

  let s = await storage.setSettings({ minSalaryK: 25 });
  assert.equal(s.minSalaryK, 25);

  s = await storage.setSettings({ enabled: false });
  assert.equal(s.minSalaryK, 25, '局部更新应保留阈值');
  assert.equal(s.enabled, false);

  s = await storage.setSettings({ minSalaryK: 5000 });
  assert.equal(s.minSalaryK, 5, '越界值回退默认 5');
});


test('异步 getAllData：读取时统一规范化脏数据', async () => {
  reset();
  store.data[storage.STORAGE_KEY] = {
    platformSettings: { boss: { minSalaryK: 9999, enabled: true } },
    platforms: {
      boss: {
        companies: [{ name: '腾讯' }, { name: '腾讯' }],
        jobs: [{ key: 'jobId:a' }, { key: 'jobId:a' }],
        keywords: ['外包']
      }
    }
  };
  const data = await storage.getAllData();
  assert.equal(data.settings.minSalaryK, 5, '越界阈值被规范化');
  assert.equal(data.companies.length, 1);
  assert.equal(data.jobs.length, 1);
});
