'use strict';

/**
 * content 源头字段拆分链路测试（QA 独立编写，轻量 DOM shim，不启动浏览器）。
 * 目标：证明 BOSS 混合文本卡片（title 吞薪资、company 吞地点）在 getCardInfo 源头
 * 就拆成纯字段，屏蔽岗位时 addJob 收到的是纯 title + 正确 location/salaryText，
 * 且拆出的薪资真正参与过滤；core.fields / core.font 缺失时降级不抛错。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const salaryApi = require('../src/core/salary.js');
const blacklistApi = require('../src/core/blacklist.js');
const fontApi = require('../src/core/font.js');
const fieldsApi = require('../src/core/fields.js');

const pua = (n) => String.fromCharCode(fontApi.PUA_DIGIT_BASE + n);
const PUA_SALARY = pua(1) + pua(5) + '-' + pua(2) + pua(5) + 'K'; // 15-25K

/** 极简 DOM 元素：用 responses 映射精确控制每个选择器返回的子节点。 */
class FakeEl {
  constructor(tag = 'div') {
    this.tagName = String(tag).toUpperCase();
    this.nodeType = 1;
    this.children = [];
    this.parentElement = null;
    this.attrs = {};
    this.responses = {};
    this._text = '';
    this.className = '';
    this.style = {
      setProperty(key, value) { this[key] = value; },
      removeProperty(key) { delete this[key]; }
    };
    const classes = new Set();
    this.classList = {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c)
    };
  }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getAttribute(key) {
    return Object.prototype.hasOwnProperty.call(this.attrs, key) ? this.attrs[key] : null;
  }
  hasAttribute(key) { return Object.prototype.hasOwnProperty.call(this.attrs, key); }
  removeAttribute(key) { delete this.attrs[key]; }
  appendChild(child) { this.children.push(child); child.parentElement = this; return child; }
  contains(node) {
    if (node === this) return true;
    return this.children.some((child) => child.contains(node));
  }
  get textContent() {
    return this._text || this.children.map((c) => c.textContent).join('');
  }
  set textContent(value) { this._text = String(value); this.children = []; }
  querySelector(selector) { return (this.responses[selector] || [])[0] || null; }
  querySelectorAll(selector) { return (this.responses[selector] || []).slice(); }
  matches() { return false; }
  get isConnected() { return true; }
}

/**
 * 构造「岗位名吞薪资、公司名吞地点」的 BOSS 混合文本卡片。
 * salaryNode / locationNode 默认为空，模拟真实卡片里没有独立薪资/地点节点的情况。
 */
function makeMixedCard({ jobId, title, company, cardText }) {
  const card = new FakeEl('li');
  card.setAttribute('class', 'job-card-wrapper');
  card.setAttribute('data-jobid', jobId);
  card._text = cardText === undefined ? [title, company].join(' ') : cardText;

  const salaryNode = new FakeEl('span');
  salaryNode.textContent = '';
  const titleNode = new FakeEl('h3');
  titleNode.textContent = title;
  const companyNode = new FakeEl('div');
  companyNode.textContent = company;
  const locationNode = new FakeEl('div');
  locationNode.textContent = '';

  card.responses['.job-salary'] = [salaryNode];
  card.responses['[class*="salary"]'] = [salaryNode]; // 让 isValidCard 认出这是职位卡片
  card.responses['.job-title'] = [titleNode];
  card.responses['.company-name'] = [companyNode];
  card.responses['.job-location'] = [locationNode];
  card.responses['a[href*="job_detail"], a[href*="jobId"], a[href*="lid"]'] = [];
  return card;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
async function flush() { await tick(); await tick(); await tick(); }

/** 每次都重建 content.js 运行环境（IIFE 带模块级状态，避免用例间污染）。 */
function setupContentForFields(cards, opts) {
  const options = opts || {};
  let data = {
    settings: { version: 1, minSalaryK: options.minSalaryK === undefined ? 20 : options.minSalaryK, enabled: true },
    companies: [],
    jobs: []
  };
  let onChange = null;
  let clickHandler = null;

  globalThis.document = {
    documentElement: new FakeEl('html'),
    body: new FakeEl('body'),
    querySelectorAll(selector) {
      return selector === '.job-list-box .job-card-wrapper' ? cards.slice() : [];
    },
    querySelector() { return null; },
    getElementById() { return null; },
    createElement(tag) { return new FakeEl(tag); },
    addEventListener(type, fn) { if (type === 'click') clickHandler = fn; }
  };
  globalThis.window = {
    setTimeout() { return 1; },
    clearTimeout() {},
    getComputedStyle() { return { position: 'relative' }; },
    addEventListener() {}
  };
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.chrome = {
    runtime: { onMessage: { addListener() {} }, sendMessage() {} }
  };
  globalThis.BossFilterCore = {
    salary: salaryApi,
    blacklist: blacklistApi,
    font: options.withFont === false ? undefined : fontApi,
    fields: options.withFields === false ? undefined : fieldsApi,
    storage: {
      createDefaultData() {
        return { settings: { version: 1, minSalaryK: 20, enabled: true }, companies: [], jobs: [] };
      },
      async getAllData() { return JSON.parse(JSON.stringify(data)); },
      subscribe(fn) { onChange = fn; return () => {}; },
      async addJob(info, reason) {
        if (typeof options.onAddJob === 'function') {
          options.onAddJob(JSON.parse(JSON.stringify(info)), reason);
        }
        return { key: blacklistApi.makeJobKey(info) };
      },
      async getJobBlacklist() { return []; },
      async getCompanyBlacklist() { return []; }
    }
  };

  delete require.cache[require.resolve('../src/content/content.js')];
  require('../src/content/content.js');

  return {
    updateSettings(patch) {
      data = { ...data, settings: { ...data.settings, ...patch } };
      if (onChange) onChange(data);
    },
    clickJobButton(card) {
      assert.equal(typeof clickHandler, 'function', 'content.js 应注册 click 监听器');
      const actionsBox = card.children.find((c) => c.className === 'jk-actions');
      assert.ok(actionsBox, '卡片应注入操作按钮容器');
      const jobBtn = actionsBox.children[1];
      assert.equal(jobBtn.getAttribute('data-jk-action'), 'job');
      jobBtn.closest = (sel) => (sel === '.jk-action-btn' ? jobBtn : card);
      card.closest = () => card;
      clickHandler({ target: jobBtn, preventDefault() {}, stopPropagation() {} });
    }
  };
}

const isHidden = (card) => card.getAttribute('data-jk-hidden') === '1';
const reasonOf = (card) => card.getAttribute('data-jk-reason');

test('content.js：混合文本卡片在源头拆出纯 title/地点/薪资，屏蔽岗位落库字段干净', async () => {
  const card = makeMixedCard({
    jobId: 'mix1',
    title: '中级java开发工程师15-25K',
    company: '北京·海淀区·紫竹桥'
  });
  let capturedInfo = null;
  let capturedReason = null;
  const env = setupContentForFields([card], {
    minSalaryK: 20,
    onAddJob(info, reason) { capturedInfo = info; capturedReason = reason; }
  });
  await flush();

  // 源头拆分出的薪资必须真正参与过滤：15K < 20K → 隐藏。
  assert.equal(isHidden(card), true, '从 title 拆出的 15-25K 应触发薪资隐藏，证明源头过滤生效');
  assert.equal(reasonOf(card), 'salary');

  // Act：点击「屏蔽此岗位」走真实 handleActionClick → getCardInfo → addJob 链路。
  env.clickJobButton(card);
  await flush();

  assert.ok(capturedInfo, '应调用 storage.addJob');
  assert.equal(capturedReason, 'manual');
  assert.equal(capturedInfo.jobId, 'mix1');
  assert.equal(capturedInfo.title, '中级java开发工程师', '落库 title 不得残留薪资');
  // 语义变更（公司名提取错误 BugFix）：非空 company 一律原样保留，不再被清空；
  // 展示层用 isLikelyLocationText 识别历史地点型 company 并显示占位，存储层不丢原值。
  assert.equal(capturedInfo.company, '北京·海淀区·紫竹桥', '非空 company 应原样保留，不得被清空');
  assert.equal(capturedInfo.location, '北京·海淀区·紫竹桥', '地点副本应回填到空的 location');
  assert.equal(capturedInfo.salaryText, '15-25k', '薪资必须是可解析的小写口径');
  assert.equal(salaryApi.parseSalaryLowerBoundK(capturedInfo.salaryText), 15);
});

test('content.js：PUA 混合薪资卡片先解码再拆分，落库无 PUA 且过滤真命中', async () => {
  const card = makeMixedCard({
    jobId: 'mix2',
    title: 'Java开发' + PUA_SALARY,
    company: '上海·浦东新区'
  });
  let capturedInfo = null;
  const env = setupContentForFields([card], {
    minSalaryK: 20,
    onAddJob(info) { capturedInfo = info; }
  });
  await flush();

  assert.equal(isHidden(card), true, 'PUA 薪资解码为 15-25K 后下限 15 < 20 应隐藏');
  env.clickJobButton(card);
  await flush();

  assert.ok(capturedInfo);
  assert.equal(capturedInfo.title, 'Java开发', 'PUA 薪资应从标题剥离');
  assert.equal(capturedInfo.location, '上海·浦东新区');
  assert.equal(capturedInfo.salaryText, '15-25k');
  assert.equal(fontApi.hasPuaDigits(JSON.stringify(capturedInfo)), false, '落库记录不得残留 PUA');
});

test('content.js：title 中的「面议」经 fields 兜底进入 salaryText，且不误隐藏', async () => {
  const card = makeMixedCard({
    jobId: 'mix3',
    title: '产品面议',
    company: '北京·海淀区·紫竹桥',
    // 卡片正文没有数值薪资，只有「面议」→ 薪资节点与整卡片路径都拿不到数值。
    cardText: '产品面议 北京·海淀区·紫竹桥'
  });
  let capturedInfo = null;
  const env = setupContentForFields([card], {
    minSalaryK: 20,
    onAddJob(info) { capturedInfo = info; }
  });
  await flush();

  assert.equal(isHidden(card), false, '面议应 fail-open 保留');
  env.clickJobButton(card);
  await flush();

  assert.ok(capturedInfo);
  assert.equal(capturedInfo.title, '产品');
  assert.equal(capturedInfo.location, '北京·海淀区·紫竹桥');
  assert.equal(capturedInfo.salaryText, '面议', 'title 中的非数值薪资应作为兜底进入 salaryText');
});

test('content.js：core.fields 缺失时优雅降级——不抛错、不拆分、仍可落库', async () => {
  const card = makeMixedCard({
    jobId: 'mix4',
    title: '中级java开发工程师15-25K',
    company: '北京·海淀区·紫竹桥'
  });
  let capturedInfo = null;
  const env = setupContentForFields([card], {
    minSalaryK: 20,
    withFields: false,
    onAddJob(info) { capturedInfo = info; }
  });
  assert.equal(globalThis.BossFilterCore.fields, undefined, '前置条件：fields 确实缺失');
  await flush();

  // 降级后仍从整卡片文本解析出薪资，过滤不中断。
  assert.equal(isHidden(card), true, 'fields 缺失不应影响既有薪资过滤');
  env.clickJobButton(card);
  await flush();

  assert.ok(capturedInfo, 'fields 缺失时点击屏蔽仍应成功落库，不得抛错');
  assert.equal(capturedInfo.title, '中级java开发工程师15-25K', '无 fields 时 title 保持原样');
  assert.equal(capturedInfo.company, '北京·海淀区·紫竹桥', '无 fields 时 company 保持原样');
  assert.equal(capturedInfo.location, '', '无 fields 时 location 不被凭空拆分');
  assert.equal(capturedInfo.salaryText, '15-25k', '既有薪资解析链路仍然有效');
});

test('content.js：core.font 与 core.fields 同时缺失时明文薪资仍走 fail-open 不中断', async () => {
  const card = makeMixedCard({ jobId: 'mix5', title: '开发16-21K', company: '腾讯科技' });
  const env = setupContentForFields([card], { minSalaryK: 20, withFont: false, withFields: false });
  assert.equal(globalThis.BossFilterCore.font, undefined);
  assert.equal(globalThis.BossFilterCore.fields, undefined);
  await flush();

  assert.equal(isHidden(card), true, '明文薪资在双模块缺失时仍应正常过滤');
  assert.equal(reasonOf(card), 'salary');
  env.updateSettings({ minSalaryK: 10 });
  await flush();
  assert.equal(isHidden(card), false, '阈值调低后应恢复，证明降级路径没有破坏过滤闭环');
});
