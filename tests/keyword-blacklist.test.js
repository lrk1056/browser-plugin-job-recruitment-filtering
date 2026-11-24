'use strict';

/**
 * 岗位名称关键字黑名单 + Popup 展示调整 · QA 独立第二层验证（严过关）。
 *
 * 不复用工程师结论，逐条给出实证：
 *   A. 关键词纯函数（直接 require core/blacklist.js）
 *   B. storage 升级兼容与 5 个新 API + 导入导出边界（chrome.storage.local mock 真跑）
 *   C. content 过滤顺序 / reason / 诊断计数（DOM shim 真跑 IIFE）
 *   D. 管理页第四 Tab + 公司功能零回归（DOM shim 真跑 IIFE）
 *   E. Popup 纯展示 + 标签 chips / 命中统计（DOM shim 真跑 IIFE）
 *   F. 硬约束（manifest / 脚本顺序 / 备份边界 / README）
 *   G. 7 个失败项的独立判定证据（旧断言正当失效，而非源码 Bug）
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const fontApi = require('../src/core/font.js');
const salaryApi = require('../src/core/salary.js');
const fieldsApi = require('../src/core/fields.js');
const blacklistApi = require('../src/core/blacklist.js');
const realStorage = require('../src/core/storage.js');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const clone = (value) => JSON.parse(JSON.stringify(value));
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function flush() { await tick(); await tick(); await tick(); }
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const stripComments = (code) => code
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
const idCount = (html, id) => (html.match(new RegExp('id="' + id + '"', 'g')) || []).length;

// =====================================================================
// A. 关键词纯函数
// =====================================================================

test('A1：DEFAULT_TITLE_KEYWORDS 为冻结的 [外包, 外派, 培训]', () => {
  assert.deepEqual(blacklistApi.DEFAULT_TITLE_KEYWORDS, ['外包', '外派', '培训']);
  assert.equal(Object.isFrozen(blacklistApi.DEFAULT_TITLE_KEYWORDS), true, '默认关键词必须冻结');
  assert.throws(() => { blacklistApi.DEFAULT_TITLE_KEYWORDS.push('污染'); }, TypeError,
    '冻结数组被写入应抛错（严格模式）');
  assert.deepEqual(blacklistApi.DEFAULT_TITLE_KEYWORDS, ['外包', '外派', '培训'], '写入后默认值不得变化');
});

test('A2：sanitizeKeywords 去空 / trim / 忽略大小写与空白去重 / 脏值返回 []', () => {
  assert.deepEqual(blacklistApi.sanitizeKeywords([' 外包 ', '外包', '外派']), ['外包', '外派']);
  assert.deepEqual(blacklistApi.sanitizeKeywords(['  INTERN  ', 'intern', 'Intern']), ['INTERN'],
    '按 normalizeFilterTerm 键去重，保留首次出现的原样');
  assert.deepEqual(blacklistApi.sanitizeKeywords(['外 派', '外派']), ['外 派'],
    '内部空白被规范化为同一键');
  assert.deepEqual(blacklistApi.sanitizeKeywords([1, null, undefined, {}, '', '   ']), [],
    '非字符串与空白项全部丢弃');
  [null, undefined, 'bad', 123, {}].forEach((dirty) => {
    assert.deepEqual(blacklistApi.sanitizeKeywords(dirty), [], '非数组脏值必须返回空数组');
  });
  const copy = blacklistApi.sanitizeKeywords(blacklistApi.DEFAULT_TITLE_KEYWORDS);
  copy.push('新增');
  assert.deepEqual(blacklistApi.DEFAULT_TITLE_KEYWORDS, ['外包', '外派', '培训'],
    'sanitizeKeywords 必须返回独立副本，不得污染默认常量');
});

test('A3：containsAnyKeyword 返回命中原词 / 忽略大小写与空白 / 空值安全 / 多命中取最先', () => {
  assert.equal(blacklistApi.containsAnyKeyword('Java外包开发', ['外包', '培训']), '外包');
  assert.equal(blacklistApi.containsAnyKeyword('java outsource 工程师', ['OUTSOURCE']), 'OUTSOURCE',
    '大小写应被忽略，返回关键词原词');
  assert.equal(blacklistApi.containsAnyKeyword('java 外 派 岗位', ['外派']), '外派',
    '标题中的空白（含半角）不应阻碍包含匹配');
  assert.equal(blacklistApi.containsAnyKeyword('高级外　派岗位', ['外派']), '外派',
    '全角空格同样应被忽略');
  assert.equal(blacklistApi.containsAnyKeyword('高级Java工程师', ['外包', '培训']), '');
  assert.equal(blacklistApi.containsAnyKeyword('高级外包培训工程师', ['培训', '外包']), '培训',
    '多个命中时返回关键词数组中第一个命中的原词');
  ['', null, undefined].forEach((title) => {
    assert.equal(blacklistApi.containsAnyKeyword(title, ['外包']), '', '空标题不命中');
  });
  [null, undefined, 'bad', 123, {}].forEach((keywords) => {
    assert.equal(blacklistApi.containsAnyKeyword('Java外包开发', keywords), '', '非数组关键词不命中');
  });
  assert.equal(blacklistApi.containsAnyKeyword('Java外包开发', []), '', '空关键词数组不命中');
  assert.equal(blacklistApi.containsAnyKeyword('Java开发', ['', '  ']), '', '空白关键词不命中');
});

test('A4：isTitleBlockedByKeyword 布尔正确', () => {
  assert.equal(blacklistApi.isTitleBlockedByKeyword('高级java外包工程师', ['外包']), true);
  assert.equal(blacklistApi.isTitleBlockedByKeyword('高级java工程师', ['外包']), false);
  assert.equal(blacklistApi.isTitleBlockedByKeyword('', ['外包']), false);
  assert.equal(blacklistApi.isTitleBlockedByKeyword('高级java外包工程师', []), false);
});

// =====================================================================
// B. storage 升级兼容与 API（chrome.storage.local mock 真跑）
// =====================================================================

function installChromeStorage(initialRaw) {
  const raw = clone(initialRaw || {});
  const area = {
    _raw: raw,
    async get(keys) {
      const out = {};
      (Array.isArray(keys) ? keys : [keys]).forEach((key) => {
        if (hasOwn(raw, key)) out[key] = clone(raw[key]);
      });
      return out;
    },
    async set(obj) {
      Object.keys(obj).forEach((key) => { raw[key] = clone(obj[key]); });
    }
  };
  globalThis.chrome = { storage: { local: area } };
  return area;
}

test('B1：createDefaultData 返回默认副本，两次调用不共享引用', () => {
  const a = realStorage.createDefaultData();
  const b = realStorage.createDefaultData();
  assert.deepEqual(a.keywords, ['外包', '外派', '培训']);
  assert.notEqual(a.keywords, b.keywords, '两次调用必须给出不同数组引用');
  a.keywords.push('污染');
  assert.deepEqual(b.keywords, ['外包', '外派', '培训']);
  assert.deepEqual(realStorage.DEFAULT_SETTINGS, { version: 1, minSalaryK: 20, enabled: true });
  assert.deepEqual(a.companies, []);
  assert.deepEqual(a.jobs, []);
});

test('B2：normalizeData 升级兼容——脏值补默认，数组（含 []）绝不回填', () => {
  ['外包', '外派', '培训'].forEach(() => {}); // 保持断言文案清晰
  [undefined, null, {}, { keywords: 'bad' }, { keywords: 123 }, { keywords: {} }].forEach((raw) => {
    assert.deepEqual(realStorage.normalizeData(raw).keywords, ['外包', '外派', '培训'],
      'undefined / 非数组脏值应补默认副本');
  });
  assert.deepEqual(realStorage.normalizeData({ keywords: [] }).keywords, [],
    '用户主动清空的 [] 必须保持空数组，绝不能回填默认');
  assert.deepEqual(realStorage.normalizeData({ keywords: ['测试', ' 测试 ', ''] }).keywords, ['测试']);
  const first = realStorage.normalizeData({}).keywords;
  const second = realStorage.normalizeData({}).keywords;
  assert.notEqual(first, second, '两次补默认必须是独立副本');
  first.push('污染');
  assert.deepEqual(blacklistApi.DEFAULT_TITLE_KEYWORDS, ['外包', '外派', '培训'],
    '补默认不得污染冻结常量');
});

test('B3：5 个关键词 API 真跑——去重 / 空词抛错 / 忽略大小写删除 / 清空不回填 / 恢复默认', async () => {
  installChromeStorage({});
  assert.deepEqual(await realStorage.getKeywords(), ['外包', '外派', '培训'],
    '老数据无 keywords 字段时读取应补默认');

  assert.deepEqual(await realStorage.addKeyword('  测试  '), ['外包', '外派', '培训', '测试']);
  assert.deepEqual(await realStorage.addKeyword('测试'), ['外包', '外派', '培训', '测试'],
    '重复词应被忽略');
  assert.deepEqual(await realStorage.addKeyword('INTERN'), ['外包', '外派', '培训', '测试', 'INTERN']);
  assert.deepEqual(await realStorage.addKeyword(' intern '), ['外包', '外派', '培训', '测试', 'INTERN'],
    '添加去重应忽略大小写与空白');
  await assert.rejects(() => realStorage.addKeyword('   '), /关键词不能为空/);
  await assert.rejects(() => realStorage.addKeyword(null), /关键词不能为空/);

  assert.deepEqual(await realStorage.removeKeyword(' 外 派 '), ['外包', '培训', '测试', 'INTERN'],
    '删除应忽略空白与大小写');
  assert.deepEqual(await realStorage.removeKeyword('intern'), ['外包', '培训', '测试']);

  assert.deepEqual(await realStorage.clearKeywords(), []);
  assert.deepEqual(await realStorage.getAllData().then((d) => d.keywords), [],
    '清空后再次读取必须仍是 []（升级兼容不能把空数组回填默认）');

  assert.deepEqual(await realStorage.resetKeywords(), ['外包', '外派', '培训']);
  assert.deepEqual(await realStorage.getAllData().then((d) => d.keywords), ['外包', '外派', '培训']);
});

test('B4：导入导出边界不变——keywords 不进备份、导入含 keywords 也忽略', async () => {
  const area = installChromeStorage({
    bossFilterData: realStorage.normalizeData({
      settings: { minSalaryK: 25, enabled: false },
      companies: [{ name: '字节', reason: 'manual', createdAt: '2020-01-01T00:00:00.000Z' }],
      jobs: [],
      keywords: ['自有词']
    })
  });
  const before = await realStorage.getKeywords();
  assert.deepEqual(before, ['自有词']);
  await realStorage.importBackup({ keywords: ['恶意'], companies: [{ name: '阿里' }] });
  assert.deepEqual(await realStorage.getKeywords(), before, '导入文件里的 keywords 必须被忽略');

  const data = await realStorage.getAllData();
  ['buildCompanyBackup', 'buildJobBackup', 'buildSettingsBackup'].forEach((fn) => {
    const backup = realStorage[fn](data);
    assert.equal(hasOwn(backup, 'keywords'), false, `${fn} 不得包含 keywords 键`);
  });
  assert.deepEqual(Object.keys(realStorage.buildCompanyBackup(data)).sort(),
    ['companies', 'updatedAt', 'version']);
  assert.deepEqual(Object.keys(realStorage.buildJobBackup(data)).sort(),
    ['jobs', 'updatedAt', 'version']);
  assert.deepEqual(Object.keys(realStorage.buildSettingsBackup(data)).sort(),
    ['enabled', 'minSalaryK', 'version']);
  assert.ok(area._raw.bossFilterData.keywords.includes('自有词'));
});

test('B5：公司黑名单数据本身读写正常（证明 Popup 删除入口移除未破坏数据层）', async () => {
  installChromeStorage({});
  await realStorage.addCompany('字节跳动', 'manual');
  await realStorage.addCompany('腾讯科技', 'manual');
  assert.deepEqual((await realStorage.getCompanyBlacklist()).map((c) => c.name), ['字节跳动', '腾讯科技']);
  await realStorage.removeCompany('字节跳动');
  assert.deepEqual((await realStorage.getCompanyBlacklist()).map((c) => c.name), ['腾讯科技']);
  assert.deepEqual(await realStorage.clearCompanies(), []);
  assert.deepEqual(await realStorage.getCompanyBlacklist(), []);
});

// =====================================================================
// C. content 过滤顺序与诊断（DOM shim 真跑 IIFE）
// =====================================================================

class FakeNode {
  constructor(tag = 'div') {
    this.tagName = String(tag).toUpperCase();
    this.nodeType = 1;
    this.attrs = {};
    this.responses = {};
    this._text = '';
    this.children = [];
    this.parentElement = null;
    this.style = { setProperty(key, value) { this[key] = value; } };
    const classes = new Set();
    this.classList = {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c)
    };
  }
  get textContent() { return this._text || this.children.map((c) => c.textContent).join(''); }
  set textContent(value) { this._text = String(value); this.children = []; }
  get isConnected() { return true; }
  getAttribute(key) { return hasOwn(this.attrs, key) ? this.attrs[key] : null; }
  hasAttribute(key) { return hasOwn(this.attrs, key); }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  removeAttribute(key) { delete this.attrs[key]; }
  appendChild(child) { this.children.push(child); child.parentElement = this; return child; }
  contains(node) { return node === this || this.children.some((c) => c.contains(node)); }
  querySelector(selector) { return (this.responses[selector] || [])[0] || null; }
  querySelectorAll(selector) { return (this.responses[selector] || []).slice(); }
  matches() { return false; }
}

function makeCard({ jobId, company, title, salaryText }) {
  const card = new FakeNode('li');
  card.setAttribute('class', 'job-card-wrap');
  if (jobId) card.setAttribute('data-jobid', jobId);
  card._text = [salaryText, title, company, '北京'].join(' ');
  const salaryNode = new FakeNode('span');
  salaryNode.textContent = salaryText;
  const titleNode = new FakeNode('h3');
  titleNode.textContent = title;
  const companyNode = new FakeNode('div');
  companyNode.textContent = company;
  const locationNode = new FakeNode('div');
  locationNode.textContent = '北京';
  card.responses['.job-salary'] = [salaryNode];
  card.responses['[class*="salary"]'] = [salaryNode];
  card.responses['.job-title'] = [titleNode];
  card.responses['.company-name'] = [companyNode];
  card.responses['.job-location'] = [locationNode];
  card.responses['a[href*="job_detail"], a[href*="jobId"], a[href*="lid"]'] = [];
  return card;
}

/** 执行 content.js IIFE；返回数据变更触发器与 BOSS_FILTER_STATS 读取函数。 */
function setupContent(cards, data) {
  let onChange = null;
  let messageListener = null;
  globalThis.document = {
    body: new FakeNode('body'),
    documentElement: new FakeNode('html'),
    querySelectorAll(selector) {
      return selector === '.job-list-box .job-card-wrap' ? cards.slice() : [];
    },
    querySelector() { return null; },
    getElementById() { return null; },
    createElement(tag) { return new FakeNode(tag); },
    addEventListener() {}
  };
  globalThis.window = {
    setTimeout() { return 1; },
    clearTimeout() {},
    getComputedStyle() { return { position: 'relative' }; },
    addEventListener() {}
  };
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.chrome = {
    runtime: {
      onMessage: { addListener(fn) { messageListener = fn; } },
      sendMessage() {}
    }
  };
  globalThis.BossFilterCore = {
    font: fontApi,
    salary: salaryApi,
    fields: fieldsApi,
    blacklist: blacklistApi,
    storage: {
      createDefaultData() { return realStorage.createDefaultData(); },
      async getAllData() { return clone(data); },
      subscribe(fn) { onChange = fn; return () => {}; }
    }
  };
  delete require.cache[require.resolve(path.join(ROOT, 'src/content/content.js'))];
  require(path.join(ROOT, 'src/content/content.js'));

  return {
    change(next) { data = next; onChange(next); },
    stats() {
      let response = null;
      messageListener({ type: 'BOSS_FILTER_STATS' }, {}, (result) => { response = result; });
      return response && response.stats;
    }
  };
}

const hidden = (card) => card.getAttribute('data-jk-hidden') === '1';
const reason = (card) => card.getAttribute('data-jk-reason');

test('C1：关键词命中隐藏卡片，reason=keyword，display:none；诊断 hiddenByKeyword 不含黑名单', async () => {
  const kwCard = makeCard({ jobId: 'k1', company: '腾讯', title: '高级java外包工程师', salaryText: '40-60K' });
  const salaryCard = makeCard({ jobId: 's1', company: '腾讯', title: 'Java开发工程师', salaryText: '16-21K' });
  const companyCard = makeCard({ jobId: 'c1', company: '字节', title: 'Java开发工程师', salaryText: '40-60K' });
  const data = {
    settings: { version: 1, minSalaryK: 20, enabled: true },
    companies: [{ name: '字节', reason: 'manual', createdAt: 't0' }],
    jobs: [],
    keywords: ['外包', '外派', '培训']
  };
  const env = setupContent([kwCard, salaryCard, companyCard], data);
  await flush();

  assert.equal(hidden(kwCard), true, '标题含关键词的卡片应被隐藏');
  assert.equal(reason(kwCard), 'keyword', '隐藏原因必须是 keyword');
  assert.equal(kwCard.style.display, 'none');
  assert.equal(kwCard.getAttribute('data-jk-prev-display') !== null, true, '应保存隐藏前 display');
  assert.equal(hidden(salaryCard), true);
  assert.equal(reason(salaryCard), 'salary', '不命中关键词但低薪应记为 salary');
  assert.equal(hidden(companyCard), true);
  assert.equal(reason(companyCard), 'company', '黑名单公司应记为 company');

  const stats = env.stats();
  assert.equal(stats.hiddenByKeyword, 1, '关键词隐藏应单独计数');
  assert.equal(stats.hiddenByBlacklist, 1, 'hiddenByBlacklist 只统计 company/job，不含 keyword');
  assert.equal(stats.hiddenBySalary, 1, '薪资隐藏单独计数');
  assert.equal(stats.scanned, 3);
});

test('C2：优先级——黑名单 > 关键词 > 薪资；job 黑名单 reason=job', async () => {
  const bothCard = makeCard({ jobId: 'b1', company: '字节', title: '外包开发工程师', salaryText: '16-21K' });
  const kwSalaryCard = makeCard({ jobId: 'b2', company: '腾讯', title: '培训主管', salaryText: '16-21K' });
  const jobCard = makeCard({ jobId: 'job1', company: '腾讯', title: 'Java架构师', salaryText: '40-60K' });
  const data = {
    settings: { version: 1, minSalaryK: 20, enabled: true },
    companies: [{ name: '字节', reason: 'manual', createdAt: 't0' }],
    jobs: [{ key: 'jobId:job1', jobId: 'job1', company: '腾讯', title: 'Java架构师',
      location: '北京', salaryText: '40-60K', reason: 'manual', createdAt: 't0' }],
    keywords: ['外包', '培训']
  };
  const env = setupContent([bothCard, kwSalaryCard, jobCard], data);
  await flush();

  assert.equal(reason(bothCard), 'company', '公司黑名单优先级最高');
  assert.equal(reason(kwSalaryCard), 'keyword', '关键词优先级高于薪资');
  assert.equal(reason(jobCard), 'job', '岗位黑名单命中应记 job');
  assert.equal(env.stats().hiddenByBlacklist, 2, 'company 与 job 都计入 hiddenByBlacklist');
  assert.equal(env.stats().hiddenByKeyword, 1);
  assert.equal(env.stats().hiddenBySalary, 0);
});

test('C3：总开关关闭时关键词不过滤；关键词为空数组时不过滤', async () => {
  const kwCard = makeCard({ jobId: 'k1', company: '腾讯', title: '高级java外包工程师', salaryText: '40-60K' });
  const data = {
    settings: { version: 1, minSalaryK: 20, enabled: true },
    companies: [], jobs: [], keywords: ['外包', '外派', '培训']
  };
  const env = setupContent([kwCard], data);
  await flush();
  assert.equal(reason(kwCard), 'keyword');

  env.change({ ...clone(data), settings: { ...data.settings, enabled: false } });
  await flush();
  assert.equal(hidden(kwCard), false, '总开关关闭时关键词规则必须暂停');
  assert.equal(reason(kwCard), null, '恢复显示后应清除隐藏原因');
  assert.equal(env.stats().hiddenByKeyword, 0);

  env.change({ ...clone(data), keywords: [] });
  await flush();
  assert.equal(hidden(kwCard), false, '关键词为空数组时不得过滤任何卡片');
  assert.equal(kwCard.style.display, 'none' === kwCard.style.display ? 'block' : kwCard.style.display);
  assert.equal(env.stats().hiddenByKeyword, 0);
});

// =====================================================================
// D. 管理页第四 Tab 与公司零回归（DOM shim 真跑 IIFE）
// =====================================================================

class UiEl {
  constructor(id = '') {
    this.id = id;
    this.innerHTML = '';
    this._text = '';
    this.hidden = false;
    this.value = '';
    this.checked = false;
    this.className = '';
    this.scrollTop = 0;
    this.disabled = false;
    this.files = [];
    this.children = [];
    this._attrs = {};
    this._listeners = {};
    const self = this;
    this.classList = {
      add(c) {
        const parts = self.className.split(/\s+/).filter(Boolean);
        if (!parts.includes(c)) parts.push(c);
        self.className = parts.join(' ');
      },
      remove(c) { self.className = self.className.split(/\s+/).filter((x) => x && x !== c).join(' '); },
      contains(c) { return self.className.split(/\s+/).includes(c); }
    };
  }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); }
  addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
  fire(type, event) { (this._listeners[type] || []).slice().forEach((fn) => fn(event || {})); }
  listenerCount(type) { return (this._listeners[type] || []).length; }
  getAttribute(k) { return hasOwn(this._attrs, k) ? this._attrs[k] : null; }
  setAttribute(k, v) { this._attrs[k] = String(v); }
  removeAttribute(k) { delete this._attrs[k]; }
  appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; }
  click() { if (this._clickHook) this._clickHook(); }
  focus() {}
  closest() { return null; }
}

function setupManage(data) {
  const els = new Map();
  const domReady = [];
  const messages = [];
  function el(id) {
    if (!els.has(id)) els.set(id, new UiEl(id));
    return els.get(id);
  }
  const calls = {
    addCompany: [], removeCompany: [], clearCompanies: [],
    addKeyword: [], removeKeyword: [], clearKeywords: [], resetKeywords: [],
    writes: [], reads: 0, builds: [], imports: []
  };
  globalThis.document = {
    body: new UiEl('body'),
    documentElement: new UiEl('html'),
    getElementById: el,
    addEventListener(type, fn) { if (type === 'DOMContentLoaded') domReady.push(fn); },
    createElement(tag) { return new UiEl(tag); },
    querySelector() { return null; }
  };
  globalThis.window = { setTimeout() { return 1; }, clearTimeout() {}, open() {} };
  globalThis.chrome = {
    runtime: {
      sendMessage(msg) { messages.push(clone(msg)); return Promise.resolve(); }
    }
  };
  const mock = {
    createDefaultData() { return realStorage.createDefaultData(); },
    async getAllData() { calls.reads += 1; return clone(data); },
    subscribe() { return () => {}; },
    async addCompany(name) {
      calls.addCompany.push(name); calls.writes.push('addCompany');
      data.companies.push({ name, reason: 'manual', createdAt: '2020-01-01T00:00:00.000Z' });
    },
    async removeCompany(name) {
      calls.removeCompany.push(name); calls.writes.push('removeCompany');
      data.companies = data.companies.filter((c) => c.name !== name);
    },
    async clearCompanies() { calls.clearCompanies.push(1); calls.writes.push('clearCompanies'); data.companies = []; },
    async addJob() { calls.writes.push('addJob'); },
    async removeJob(key) { calls.writes.push('removeJob'); },
    async clearJobs() { calls.writes.push('clearJobs'); },
    async addKeyword(word) {
      calls.addKeyword.push(word); calls.writes.push('addKeyword');
      data.keywords = blacklistApi.sanitizeKeywords(data.keywords.concat([word]));
      return data.keywords;
    },
    async removeKeyword(word) {
      calls.removeKeyword.push(word); calls.writes.push('removeKeyword');
      const key = blacklistApi.normalizeFilterTerm(word);
      data.keywords = data.keywords.filter((w) => blacklistApi.normalizeFilterTerm(w) !== key);
      return data.keywords;
    },
    async clearKeywords() { calls.clearKeywords.push(1); calls.writes.push('clearKeywords'); data.keywords = []; },
    async resetKeywords() {
      calls.resetKeywords.push(1); calls.writes.push('resetKeywords');
      data.keywords = blacklistApi.sanitizeKeywords(blacklistApi.DEFAULT_TITLE_KEYWORDS);
      return data.keywords;
    },
    buildCompanyBackup(d) { calls.builds.push('companies'); return realStorage.buildCompanyBackup(d); },
    buildJobBackup(d) { calls.builds.push('jobs'); return realStorage.buildJobBackup(d); },
    async importBackup(payload) { calls.imports.push(clone(payload)); calls.writes.push('importBackup'); }
  };
  globalThis.BossFilterCore = {
    font: fontApi, salary: salaryApi, fields: fieldsApi, blacklist: blacklistApi, storage: mock
  };
  delete require.cache[require.resolve(path.join(ROOT, 'src/manage/manage.js'))];
  require(path.join(ROOT, 'src/manage/manage.js'));
  domReady.forEach((fn) => fn());

  function delegated(containerId, attr, value) {
    const btn = new UiEl();
    btn.setAttribute(attr, value);
    const target = { closest(sel) { return sel.includes(attr) ? btn : null; } };
    el(containerId).fire('click', { target, preventDefault() {}, stopPropagation() {} });
  }
  return {
    el, calls, messages, data,
    clickTab(tab) {
      const ids = { company: 'jkTabCompany', keyword: 'jkTabKeyword', job: 'jkTabJob', backup: 'jkTabBackup' };
      assert.ok(ids[tab], '未知 Tab');
      el(ids[tab]).fire('click');
    },
    clickRemoveCompany(name) { delegated('jkRows', 'data-jk-remove-company', name); },
    clickRemoveJob(key) { delegated('jkRows', 'data-jk-remove-job', key); },
    clickRemoveKeyword(word) { delegated('jkKeywordList', 'data-jk-remove-keyword', word); },
    clear(id) { el(id).fire('click'); el(id).fire('click'); }
  };
}

function manageData() {
  return {
    settings: { version: 1, minSalaryK: 20, enabled: true },
    companies: [
      { name: '字节跳动', reason: 'manual', createdAt: '2020-01-01T00:00:00.000Z' },
      { name: '腾讯科技', reason: 'manual', createdAt: '2020-01-02T00:00:00.000Z' }
    ],
    jobs: [
      { key: 'jobId:j1', jobId: 'j1', company: '阿里', title: 'Java工程师', location: '杭州',
        salaryText: '30-50K', reason: 'manual', createdAt: '2020-01-03T00:00:00.000Z' }
    ],
    keywords: ['外包', '外派', '培训']
  };
}

test('D1：manage.html 四 Tab 结构 / aria / 顺序 / 初始可见性完整', () => {
  const html = read('src/manage/manage.html');
  const order = ['company', 'keyword', 'job', 'backup'];
  const ids = ['jkTabCompany', 'jkTabKeyword', 'jkTabJob', 'jkTabBackup'];
  const panels = ['jkPanelCompany', 'jkPanelKeyword', 'jkPanelJob', 'jkPanelBackup'];
  ids.forEach((id) => assert.equal(idCount(html, id), 1, `应唯一存在 ${id}`));
  const tabTags = ids.map((id) => html.match(new RegExp('<button[^>]*id="' + id + '"[^>]*>'))[0]);
  const panelTags = panels.map((id) => html.match(new RegExp('<section[^>]*id="' + id + '"[^>]*>'))[0]);
  order.forEach((key, i) => {
    assert.ok(tabTags[i].includes('role="tab"'), `${ids[i]} 缺少 role=tab`);
    assert.ok(tabTags[i].includes('data-tab="' + key + '"'), `${ids[i]} 缺少 data-tab=${key}`);
    assert.ok(tabTags[i].includes('aria-controls="' + panels[i] + '"'), `${ids[i]} aria-controls 错误`);
    assert.ok(panelTags[i].includes('role="tabpanel"'), `${panels[i]} 缺少 role=tabpanel`);
    assert.ok(panelTags[i].includes('aria-labelledby="' + ids[i] + '"'), `${panels[i]} aria-labelledby 错误`);
    assert.ok(panelTags[i].includes('data-tab-panel="' + key + '"'), `${panels[i]} data-tab-panel 错误`);
  });
  assert.ok(/aria-selected="true"[^>]*aria-controls="jkPanelCompany"/.test(tabTags[0]), '初始选中公司 Tab');
  assert.equal((tabTags[1].match(/aria-selected="false"/g) || []).length, 1);
  assert.ok(!/\shidden/.test(panelTags[0]), '初始仅公司面板可见');
  [1, 2, 3].forEach((i) => assert.ok(/\shidden/.test(panelTags[i]), `${panels[i]} 初始应 hidden`));
  ['jkKeywordScroll', 'jkKeywordCount', 'jkKeywordInput', 'jkAddKeyword', 'jkResetKeywords',
    'jkClearKeywords', 'jkKeywordSection', 'jkKeywordList', 'jkKeywordEmpty']
    .forEach((id) => assert.equal(idCount(html, id), 1, `关键字面板缺少 id=${id}`));
});

test('D2：Tab 点击切换面板 / aria-selected / is-active 同步，且不写 storage', async () => {
  const env = setupManage(manageData());
  await flush();
  const panels = ['jkPanelCompany', 'jkPanelKeyword', 'jkPanelJob', 'jkPanelBackup'];
  const tabs = ['jkTabCompany', 'jkTabKeyword', 'jkTabJob', 'jkTabBackup'];
  const visible = () => panels.map((id) => env.el(id).hidden);
  assert.deepEqual(visible(), [false, true, true, true], '初始仅公司面板可见');

  env.clickTab('keyword');
  assert.deepEqual(visible(), [true, false, true, true], '点击后关键字面板可见');
  assert.equal(env.el('jkTabKeyword').getAttribute('aria-selected'), 'true');
  assert.equal(env.el('jkTabCompany').getAttribute('aria-selected'), 'false');
  assert.ok(env.el('jkTabKeyword').classList.contains('is-active'));
  assert.ok(!env.el('jkTabCompany').classList.contains('is-active'));
  env.clickTab('job');
  env.clickTab('backup');
  assert.deepEqual(visible(), [true, true, true, false]);
  env.clickTab('company');
  assert.deepEqual(visible(), [false, true, true, true]);
  assert.ok(tabs.length === 4);
  assert.deepEqual(env.calls.writes, [], '纯 Tab 切换不得写 storage');
});

test('D3：关键词添加 / 删除 / 清空二次确认 / 恢复默认，且触发 notifyContent', async () => {
  const env = setupManage(manageData());
  await flush();
  assert.ok(env.el('jkKeywordList').innerHTML.includes('外包'), '初始应渲染默认关键词');
  assert.equal(env.el('jkKeywordCount').textContent, '3');

  env.el('jkKeywordInput').value = '  测试  ';
  env.el('jkAddKeyword').fire('click');
  await flush();
  assert.deepEqual(env.calls.addKeyword, ['测试'], 'trim 后调用 addKeyword');
  assert.ok(env.el('jkKeywordList').innerHTML.includes('测试'), '列表应渲染新词');
  assert.equal(env.el('jkKeywordCount').textContent, '4', '计数应更新');

  env.clickRemoveKeyword(' 外 派 ');
  await flush();
  assert.deepEqual(env.calls.removeKeyword, [' 外 派 '], '删除事件委托应传 data 属性原值');
  assert.equal(env.el('jkKeywordCount').textContent, '3');

  env.el('jkClearKeywords').fire('click');
  assert.deepEqual(env.calls.clearKeywords, [], '第一次点击不得清空');
  env.el('jkClearKeywords').fire('click');
  await flush();
  assert.deepEqual(env.calls.clearKeywords, [1], '第二次点击才执行清空');
  assert.equal(env.el('jkKeywordEmpty').hidden, false, '清空后应显示空状态');
  assert.equal(env.el('jkKeywordCount').textContent, '0');

  env.el('jkResetKeywords').fire('click');
  await flush();
  assert.deepEqual(env.calls.resetKeywords, [1]);
  assert.equal(env.el('jkKeywordCount').textContent, '3');
  assert.ok(env.el('jkKeywordList').innerHTML.includes('培训'));

  const refreshes = env.messages.filter((m) => m.type === 'BOSS_FILTER_REFRESH');
  assert.equal(refreshes.length, 4, '四种关键词写操作都应通知 content script');
});

test('D4：公司 Tab 零回归——添加 / 删除 / 清空 / 筛选 / 排序 / 分页 / 滚动位置', async () => {
  const env = setupManage(manageData());
  await flush();
  assert.ok(env.el('jkCompanyRows').innerHTML.includes('字节跳动'));
  assert.ok(env.el('jkCompanyRows').innerHTML.includes('腾讯科技'));
  assert.equal(env.el('jkCompanyCount').textContent, '2');

  // 添加
  env.el('jkCompanyInput').value = '新公司';
  env.el('jkAddCompany').fire('click');
  await flush();
  assert.deepEqual(env.calls.addCompany, ['新公司']);
  assert.equal(env.el('jkCompanyCount').textContent, '3');

  // 单条删除（事件委托 + 存储原值）
  env.clickRemoveCompany('腾讯科技');
  await flush();
  assert.deepEqual(env.calls.removeCompany, ['腾讯科技']);
  assert.equal(env.el('jkCompanyCount').textContent, '2');

  // 筛选
  env.el('jkFilterCompany').value = '字节';
  env.el('jkFilterCompany').fire('input');
  await flush();
  assert.ok(env.el('jkCompanyRows').innerHTML.includes('字节跳动'));
  assert.ok(!env.el('jkCompanyRows').innerHTML.includes('腾讯科技'));
  assert.equal(env.el('jkCompanyListCount').textContent, '当前显示 1 / 共 1 条');
  env.el('jkCompanyResetFilter').fire('click');
  await flush();
  assert.ok(env.el('jkCompanyRows').innerHTML.includes('字节跳动'), '重置筛选后应恢复全部');
  assert.ok(env.el('jkCompanyRows').innerHTML.includes('新公司'), '重置筛选后添加的公司也应显示');
  assert.equal(env.el('jkCompanyRows').innerHTML.includes('腾讯科技'), false, '已删除的公司不应复活');

  // 排序
  env.el('jkCompanySortField').value = 'name';
  env.el('jkCompanySortField').fire('change');
  env.el('jkCompanySortDir').value = 'asc';
  env.el('jkCompanySortDir').fire('change');
  assert.ok(env.el('jkCompanyRows').innerHTML.length > 0);

  // 分页
  env.el('jkCompanyPageSize').value = '10';
  env.el('jkCompanyPageSize').fire('change');
  assert.equal(env.el('jkCompanyPageInfo').textContent, '第 1 / 1 页');
  env.el('jkCompanyNextPage').fire('click');
  assert.equal(env.el('jkCompanyPageInfo').textContent, '第 1 / 1 页', '仅一页时不得越界');

  // 滚动位置保存 / 恢复
  env.el('jkCompanyScroll').scrollTop = 77;
  env.clickTab('keyword');
  env.el('jkKeywordScroll').scrollTop = 33;
  env.clickTab('company');
  assert.equal(env.el('jkCompanyScroll').scrollTop, 77, '切回公司 Tab 应恢复滚动位置');

  // 二次确认清空
  env.clear('jkClearCompanies');
  assert.deepEqual(env.calls.clearCompanies, [1]);
  await flush();
  assert.equal(env.el('jkCompanyCount').textContent, '0');
  assert.equal(env.el('jkCompanyEmpty').hidden, false);
});

test('D5：Tab 切换 / 筛选 / 排序 / 分页对 storage 写 API 零命中', async () => {
  const env = setupManage(manageData());
  await flush();
  const before = env.calls.writes.slice();
  env.clickTab('keyword');
  env.clickTab('job');
  env.clickTab('company');
  env.el('jkFilterCompany').value = '字节';
  env.el('jkFilterCompany').fire('input');
  env.el('jkCompanySortField').fire('change');
  env.el('jkCompanySortDir').fire('change');
  env.el('jkCompanyPageSize').fire('change');
  env.el('jkCompanyPrevPage').fire('click');
  env.el('jkCompanyNextPage').fire('click');
  env.el('jkJobFilterCompany').value = '阿里';
  env.el('jkJobFilterCompany').fire('input');
  env.el('jkFilterTitle').value = 'Java';
  env.el('jkFilterTitle').fire('input');
  env.el('jkJobSortField').fire('change');
  env.el('jkJobPageSize').fire('change');
  assert.deepEqual(env.calls.writes, before, '纯展示操作绝不能调用任何写 storage API');
});

// =====================================================================
// E. Popup 纯展示 + 外显（DOM shim 真跑 IIFE）
// =====================================================================

const NATIVE_URL = globalThis.URL;

function setupPopup(data, statsResponse) {
  const els = new Map();
  const domReady = [];
  const blobs = new Map();
  const downloads = [];
  const messages = [];
  function el(id) {
    if (!els.has(id)) els.set(id, new UiEl(id));
    return els.get(id);
  }
  el('tabCompany').setAttribute('data-tab', 'company');
  el('tabJob').setAttribute('data-tab', 'job');
  el('tabCompany').className = 'popup-tab is-active';
  el('tabJob').className = 'popup-tab';
  el('panelCompany').hidden = false;
  el('panelJob').hidden = true;
  const calls = {
    writes: [], removes: [], clears: [], adds: [], imports: [], tabsCreate: [], windowOpen: [],
    // QA 复核：统计/刷新通知改走 tabs 通道后，必须记录真实发送目标，不能只靠 runtime mock 自证。
    tabMessages: []
  };
  globalThis.document = {
    body: new UiEl('body'),
    documentElement: new UiEl('html'),
    getElementById: el,
    addEventListener(type, fn) { if (type === 'DOMContentLoaded') domReady.push(fn); },
    createElement(tag) {
      const node = new UiEl(tag);
      if (tag === 'a') {
        node._clickHook = () => downloads.push({ filename: node.download, blob: blobs.get(node.href) });
      }
      return node;
    },
    querySelector() { return null; }
  };
  globalThis.window = {
    setTimeout() { return 1; },
    clearTimeout() {},
    open(url, target) { calls.windowOpen.push({ url, target }); }
  };
  globalThis.URL = class extends NATIVE_URL {
    static createObjectURL(blob) {
      const url = 'blob:fake/' + (blobs.size + 1);
      blobs.set(url, blob);
      return url;
    }
    static revokeObjectURL() {}
  };
  globalThis.chrome = {
    runtime: {
      getURL(p) { return 'chrome-extension://fake/' + p; },
      sendMessage(msg, cb) {
        messages.push(clone(msg));
        if (msg.type === 'BOSS_FILTER_STATS' && typeof cb === 'function') cb(clone(statsResponse));
        return undefined;
      },
      lastError: undefined
    },
    tabs: {
      create(args) { calls.tabsCreate.push(clone(args)); },
      // 修复后 popup → content 的真实通道：tabs.query + tabs.sendMessage，只读 tab.id。
      query(queryInfo, cb) {
        assert.deepEqual(queryInfo, { active: true, currentWindow: true });
        if (typeof cb === 'function') cb([{ id: 4242 }]);
      },
      sendMessage(tabId, msg, cb) {
        calls.tabMessages.push({ tabId, msg: clone(msg) });
        messages.push(clone(msg));
        if (msg.type === 'BOSS_FILTER_STATS' && typeof cb === 'function') cb(clone(statsResponse));
      }
    }
  };
  const mock = {
    createDefaultData() { return realStorage.createDefaultData(); },
    async getAllData() { return clone(data); },
    subscribe() { return () => {}; },
    async setSettings() { calls.writes.push('setSettings'); },
    async addCompany(name) { calls.writes.push('addCompany'); calls.adds.push(name); },
    async removeCompany(name) { calls.writes.push('removeCompany'); calls.removes.push(name); },
    async clearCompanies() { calls.writes.push('clearCompanies'); calls.clears.push('companies'); },
    async addJob() { calls.writes.push('addJob'); },
    async removeJob(key) { calls.writes.push('removeJob'); calls.removes.push(key); },
    async clearJobs() { calls.writes.push('clearJobs'); calls.clears.push('jobs'); },
    buildCompanyBackup(d) { return realStorage.buildCompanyBackup(d); },
    buildJobBackup(d) { return realStorage.buildJobBackup(d); },
    async importBackup(payload) { calls.writes.push('importBackup'); calls.imports.push(clone(payload)); }
  };
  globalThis.BossFilterCore = {
    font: fontApi, salary: salaryApi, fields: fieldsApi, blacklist: blacklistApi, storage: mock
  };
  delete require.cache[require.resolve(path.join(ROOT, 'src/popup/popup.js'))];
  require(path.join(ROOT, 'src/popup/popup.js'));
  domReady.forEach((fn) => fn());

  return {
    el, calls, messages, downloads,
    click(id) { el(id).fire('click'); },
    refreshStats() { el('refreshStatsBtn').fire('click'); },
    companyRemoveClick() {
      const btn = new UiEl();
      btn.setAttribute('data-remove-company', '字节跳动');
      const target = { closest(sel) { return sel.includes('data-remove-company') ? btn : null; } };
      el('companyList').fire('click', { target, preventDefault() {}, stopPropagation() {} });
    }
  };
}

function popupData() {
  return {
    settings: { version: 1, minSalaryK: 20, enabled: true },
    companies: [{ name: '字节跳动', reason: 'manual', createdAt: '2020-01-01T00:00:00.000Z' }],
    jobs: [{
      key: 'jobId:p1', jobId: 'p1', company: '腾讯', title: '中级java开发工程师15-25K',
      location: '北京', salaryText: '', reason: 'manual', createdAt: '2020-01-02T00:00:00.000Z'
    }],
    keywords: ['外包', '外派', '培训']
  };
}

test('E1：Popup 公司维护入口全部移除——静态 0 命中 + 运行时零监听零写入', async () => {
  const html = read('src/popup/popup.html');
  const js = stripComments(read('src/popup/popup.js'));
  ['companyAddInput', 'companyAddBtn', 'companyClearBtn'].forEach((id) => {
    assert.equal(idCount(html, id), 0, `popup.html 仍存在 ${id}`);
    assert.equal(js.includes(id), false, `popup.js 仍引用 ${id}`);
  });
  assert.equal(js.includes('data-remove-company'), false, 'renderCompanies 不应输出公司删除按钮');
  assert.equal(js.includes('function addCompany'), false, 'popup.js 不应残留 addCompany');
  assert.equal(js.includes('clearCompanies'), false, 'popup.js 不应残留公司清空调用');
  assert.equal(js.includes('removeCompany'), false, 'popup.js 不应残留公司删除调用');

  const env = setupPopup(popupData(), { ok: false });
  await flush();
  assert.ok(env.el('companyList').innerHTML.includes('字节跳动'), 'Popup 仍应展示公司数据');
  assert.equal(env.el('companyCount').textContent, '1');
  assert.equal(env.calls.adds.length, 0);
  const before = env.calls.writes.slice();
  env.el('companyAddBtn').fire('click');
  env.el('companyClearBtn').fire('click');
  env.el('companyClearBtn').fire('click');
  env.companyRemoveClick();
  await flush();
  assert.deepEqual(env.calls.writes, before, '点击已删 id 的懒创建节点不得触发任何存储写入');
  assert.deepEqual(env.calls.removes, [], '公司删除不得被调用');
  assert.deepEqual(env.calls.clears, [], '公司清空不得被调用');
});

test('E2：关键词标签 chips + 命中统计外显（含 XSS 转义与空状态）', async () => {
  const html = read('src/popup/popup.html');
  assert.equal(idCount(html, 'keywordTags'), 1);
  assert.equal(idCount(html, 'keywordHitStats'), 1);
  assert.ok(html.includes('关键词命中 0 条'), '命中统计初始文案应逐字为「关键词命中 0 条」');

  const env = setupPopup(popupData(), { ok: false });
  await flush();
  const chips = env.el('keywordTags').innerHTML;
  assert.ok(chips.includes('外包') && chips.includes('外派') && chips.includes('培训'));
  assert.ok(chips.includes('keyword-tag') && !chips.includes('keyword-tag-empty'));
  assert.equal(env.el('keywordHitStats').textContent, '关键词命中 0 条', '无接收方时显示 0');

  // XSS：动态关键词必须转义
  const evil = '<img src=x onerror=alert(1)>';
  const data = popupData();
  data.keywords = [evil];
  const env2 = setupPopup(data, { ok: false });
  await flush();
  const evilHtml = env2.el('keywordTags').innerHTML;
  assert.ok(evilHtml.includes('&lt;img'), '关键词标签必须 escapeHtml');
  assert.equal(evilHtml.includes('<img'), false, '不得注入原始 <img>');

  // 空数组占位
  data.keywords = [];
  const env3 = setupPopup(data, { ok: false });
  await flush();
  assert.ok(env3.el('keywordTags').innerHTML.includes('未设置关键词'), '无关键词应显示占位文案');
});

test('E3：命中统计 = salary + blacklist + keyword，并同步刷新 keywordHitStats', async () => {
  const response = {
    ok: true,
    stats: { scanned: 9, hiddenBySalary: 1, hiddenByBlacklist: 2, hiddenByKeyword: 3, salaryUnrecognized: 1 }
  };
  const env = setupPopup(popupData(), response);
  await flush();
  assert.ok(env.messages.some((m) => m.type === 'BOSS_FILTER_STATS'), '应主动请求统计');
  assert.ok(env.calls.tabMessages.some((m) => m.tabId === 4242 && m.msg.type === 'BOSS_FILTER_STATS'),
    '统计请求必须经 tabs.sendMessage 发往当前活动 tab，而非 runtime.sendMessage');
  assert.equal(env.el('keywordHitStats').textContent, '关键词命中 3 条');
  assert.equal(env.el('scanStats').textContent,
    '本次已扫描 9 / 隐藏 6', '隐藏总数应含关键词命中数，且不再外显薪资未识别');
  assert.ok(env.el('scanStats').textContent.includes('隐藏 6'));
});

test('E4：其余功能仍工作——岗位 Tab / 设置 / 导入导出 / 管理页入口 / PUA 与字段拆分 / XSS', async () => {
  const env = setupPopup(popupData(), { ok: false });
  await flush();
  // 岗位 Tab 切换
  env.click('tabJob');
  assert.equal(env.el('panelJob').hidden, false);
  assert.equal(env.el('panelCompany').hidden, true);
  assert.equal(env.el('tabJob').getAttribute('aria-selected'), 'true');
  // 设置
  env.el('minSalaryInput').value = '30';
  env.el('minSalaryInput').fire('change', { target: env.el('minSalaryInput') });
  await flush();
  assert.ok(env.calls.writes.includes('setSettings'));
  // 导出仍只有公司 / 岗位两类
  env.click('exportCompanies');
  env.click('exportJobs');
  assert.deepEqual(env.downloads.map((d) => d.filename), ['companies.json', 'jobs.json']);
  const jobJson = JSON.parse(await env.downloads[1].blob.text());
  assert.equal(hasOwn(jobJson, 'keywords'), false, '岗位备份不得含 keywords');
  // 导入仍只带对应字段
  const input = env.el('importCompaniesFile');
  input.files = [{ text: async () => JSON.stringify({ companies: [{ name: '新公司' }], keywords: ['恶意'] }) }];
  input.fire('change');
  await flush();
  assert.equal(env.calls.imports.length, 1);
  assert.deepEqual(Object.keys(env.calls.imports[0]), ['companies'], '导入只带 companies 字段');
  assert.equal(env.calls.imports[0].companies[0].name, '新公司');
  assert.equal(hasOwn(env.calls.imports[0], 'keywords'), false, '导入不得携带 keywords');
  // 管理页入口
  env.click('openManageBtn');
  assert.equal(env.calls.tabsCreate.length, 1);
  assert.ok(env.calls.tabsCreate[0].url.includes('manage.html'));
  // PUA 解码 + 字段拆分 + XSS
  assert.ok(env.el('jobList').innerHTML.includes('15-25K'), 'PUA 薪资应解码');
  assert.ok(env.el('jobList').innerHTML.includes('中级java开发工程师'), '标题应拆出薪资');
  assert.equal(env.el('jobList').innerHTML.includes('中级java开发工程师15-25K'), false);
  const evilData = popupData();
  evilData.companies = [{ name: '<img src=x onerror=alert(1)>', reason: 'manual', createdAt: 't0' }];
  const env2 = setupPopup(evilData, { ok: false });
  await flush();
  assert.ok(env2.el('companyList').innerHTML.includes('&lt;img'));
  assert.equal(env2.el('companyList').innerHTML.includes('<img'), false);
});

// =====================================================================
// F. 硬约束
// =====================================================================

test('F1：manifest 权限严格 ["storage"]，无越权 API', () => {
  const m = JSON.parse(read('manifest.json'));
  assert.deepEqual(m.permissions, ['storage']);
  assert.equal(hasOwn(m, 'background'), false);
  assert.equal(hasOwn(m, 'host_permissions'), false);
  assert.equal(hasOwn(m, 'optional_permissions'), false);
  const code = ['src/popup/popup.js', 'src/manage/manage.js', 'src/content/content.js']
    .map((p) => stripComments(read(p))).join('\n');
  ['setUninstallURL', 'chrome.management', 'webRequest', 'declarativeNetRequest',
    'fetch(', 'XMLHttpRequest', 'WebSocket'].forEach((needle) => {
    assert.equal(code.includes(needle), false, `源码不得出现 ${needle}`);
  });
});

test('F2：两页面脚本顺序 font → salary → fields → blacklist → storage → 业务脚本', () => {
  ['src/popup/popup.html', 'src/manage/manage.html'].forEach((page) => {
    const html = read(page);
    const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
    const tail = scripts.map((s) => s.split('/').pop());
    assert.deepEqual(tail, ['font.js', 'salary.js', 'fields.js', 'blacklist.js', 'storage.js',
      page.includes('popup') ? 'popup.js' : 'manage.js'], `${page} 脚本顺序错误`);
  });
});

test('F3：导入导出仍只有公司 / 岗位两类，无关键词导出入口', () => {
  const EXPORT_IDS = {
    'src/popup/popup.html': ['exportCompanies', 'exportJobs', 'importCompaniesBtn',
      'importJobsBtn', 'importCompaniesFile', 'importJobsFile'],
    'src/manage/manage.html': ['jkExportCompanies', 'jkExportJobs', 'jkImportCompanies',
      'jkImportJobs', 'jkImportCompaniesFile', 'jkImportJobsFile']
  };
  Object.keys(EXPORT_IDS).forEach((page) => {
    const html = read(page);
    EXPORT_IDS[page].forEach((id) => {
      assert.ok(html.includes('id="' + id + '"'), `${page} 应保留 ${id}`);
    });
    if (page.includes('popup')) {
      // Popup 允许关键词「展示」id（keywordTags / keywordHitStats），但不得有维护或备份控件。
      ['exportKeywords', 'importKeywords', 'keywordAddInput', 'keywordAddBtn',
        'keywordClearBtn', 'jkAddKeyword', 'jkClearKeywords'].forEach((id) => {
        assert.equal(html.includes(id), false, `${page} 不应出现关键词维护/导出控件 ${id}`);
      });
    } else {
      // 管理页应有维护入口，但仍不得有关键词备份按钮。
      ['jkAddKeyword', 'jkClearKeywords', 'jkResetKeywords'].forEach((id) => {
        assert.ok(html.includes('id="' + id + '"'), `${page} 应保留 ${id}`);
      });
      ['exportKeywords', 'importKeywords', 'jkExportKeywords', 'jkImportKeywords'].forEach((id) => {
        assert.equal(html.includes(id), false, `${page} 不应出现 ${id}`);
      });
    }
  });
  const js = stripComments(read('src/core/storage.js'));
  assert.ok(/function importBackup/.test(js));
  assert.equal(/incoming\.keywords/.test(js), false, 'importBackup 不得处理 keywords');
});

test('F4：README 四 Tab / 关键词规则 / 备份边界 / 风控 PUA 字段拆分说明齐备', () => {
  const r = read('README.md');
  assert.ok(r.includes('管理页采用**四 Tab 结构**'));
  assert.ok(r.includes('**公司黑名单** / **岗位名称关键字黑名单** / **岗位黑名单** / **备份与恢复**'));
  assert.ok(r.includes('只要包含任一关键词即自动过滤'));
  assert.ok(r.includes('默认关键词为 **外包、外派、培训**'));
  assert.ok(r.includes('标签 chips + 命中统计'));
  assert.ok(r.includes('**岗位名称关键字黑名单不随备份导出**'));
  assert.ok(r.includes('即使导入文件里含 `keywords` 也会被忽略'));
  ['风控与边界说明', '拦截、伪造或重放任何网络请求', 'PUA', '薪资 PUA 字体解码',
    '字段拆分纯函数', '删除键始终使用存储原值'].forEach((needle) => {
    assert.ok(r.includes(needle), `README 应保留：${needle}`);
  });
});

// =====================================================================
// G. 7 个失败项的独立判定证据
// =====================================================================

test('G1：#119/#165——popup.js 的 escapeHtml(item.name) 字面量只属于被删的公司删除按钮；现行公司名仍经 decode→escapeHtml', () => {
  const js = stripComments(read('src/popup/popup.js'));
  assert.equal(js.includes('escapeHtml(item.name)'), false, '旧字面量确实已不存在');
  assert.ok(js.includes('escapeHtml(decodeFontText(item.name))'),
    '公司名进入 innerHTML 前先 decode 再 escapeHtml，等价于旧断言的安全目标');
  assert.equal(js.includes('data-remove-company='), false, '公司删除按钮已移除');
  assert.equal(js.includes('data-remove-job='), true, '岗位删除按钮仍在且转义');
  ['escapeHtml(item.reason', 'escapeHtml(formatDate(item.createdAt))', 'escapeHtml(item.key)',
    'escapeHtml(label)', 'escapeHtml(sub)', 'escapeHtml(displaySalary(item.salaryText))',
    'escapeHtml(decodeFontText(word))'].forEach((needle) => {
    assert.ok(js.includes(needle), `popup.js 仍应转义：${needle}`);
  });
  const unsafe = js.match(/\+\s*(item\.|label\b|sub\b|displaySalary\b|formatDate\b)/g) || [];
  assert.deepEqual(unsafe, [], '不得存在未转义的直接拼接');
});

test('G2：#133/#171/#228——Popup 公司操作入口移除后，公司数据层与管理页操作均正常', () => {
  // 静态：入口 0 命中（已在 E1 运行时证明零写入）
  const html = read('src/popup/popup.html');
  ['companyAddInput', 'companyAddBtn', 'companyClearBtn'].forEach((id) => {
    assert.equal(idCount(html, id), 0);
  });
  // 管理页入口仍在，且结构完整
  const mgr = read('src/manage/manage.html');
  ['jkCompanyInput', 'jkAddCompany', 'jkClearCompanies', 'jkFilterCompany',
    'jkCompanySortField', 'jkCompanySortDir', 'jkCompanyPageSize'].forEach((id) => {
    assert.equal(idCount(mgr, id), 1, `管理页必须保留 ${id}`);
  });
  assert.equal(idCount(mgr, 'data-jk-remove-company'), 0, '删除属性由 JS 动态生成，静态 HTML 不应写死');
  const mgrJs = stripComments(read('src/manage/manage.js'));
  assert.ok(mgrJs.includes('data-jk-remove-company="'));
  assert.ok(mgrJs.includes('storageApi.addCompany'));
  assert.ok(mgrJs.includes('storageApi.removeCompany'));
  assert.ok(mgrJs.includes('storageApi.clearCompanies'));
});

test('G3：#137/#135——README 三 Tab→四 Tab 是需求正当变更；mtime 断言假设已失效，改用内容特征证明零回退', () => {
  const r = read('README.md');
  assert.equal(r.includes('管理页采用**三 Tab 结构**'), false, '需求明确要求四 Tab');
  assert.ok(r.includes('管理页采用**四 Tab 结构**'));
  // mtime 断言在本轮不再成立：需求明确要求改 core/blacklist.js、core/storage.js、
  // content.js、manage.*、popup.*，因此以内容特征替代时间戳代理断言。
  ['src/core/blacklist.js', 'src/core/storage.js', 'src/content/content.js',
    'src/manage/manage.html', 'src/manage/manage.js', 'src/popup/popup.html', 'src/popup/popup.js']
    .forEach((p) => assert.ok(read(p).length > 100, `${p} 应存在且可读`));
  assert.ok(stripComments(read('src/manage/manage.js')).includes('filterBlacklist'));
  assert.ok(stripComments(read('src/manage/manage.js')).includes('function applyFilter'));
  assert.ok(stripComments(read('src/content/content.js')).includes('containsAnyKeyword'));
});
