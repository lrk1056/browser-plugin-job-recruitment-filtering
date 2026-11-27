'use strict';

/**
 * content.js 运行时集成测试（轻量 DOM shim，不启动真实浏览器）。
 * 目标：真正跑一遍「初始过滤 -> 阈值调高 -> 阈值调低 -> 总开关关闭」，
 * 证明薪资隐藏可恢复、黑名单隐藏不会被误恢复。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const salaryApi = require('../src/core/salary.js');
const blacklistApi = require('../src/core/blacklist.js');
const fontApi = require('../src/core/font.js');

/** 构造 PUA 薪资乱码，等价于截图中的「-K」= 15-25K。 */
const pua = (n) => String.fromCharCode(fontApi.PUA_DIGIT_BASE + n);
const PUA_SALARY = pua(1) + pua(5) + '-' + pua(2) + pua(5) + 'K';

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

function makeCard({ jobId, company, title, location, salaryText }) {
  const card = new FakeEl('li');
  card.setAttribute('class', 'job-card-wrapper');
  card.setAttribute('data-jobid', jobId);
  card._text = [salaryText, title, company, location].join(' ');

  const salaryNode = new FakeEl('span');
  salaryNode.textContent = salaryText;
  const titleNode = new FakeEl('h3');
  titleNode.textContent = title;
  const companyNode = new FakeEl('div');
  companyNode.textContent = company;
  const locationNode = new FakeEl('div');
  locationNode.textContent = location;

  card.responses['.job-salary'] = [salaryNode];
  card.responses['[class*="salary"]'] = [salaryNode];
  card.responses['.job-title'] = [titleNode];
  card.responses['.company-name'] = [companyNode];
  card.responses['.job-location'] = [locationNode];
  card.responses['a[href*="job_detail"], a[href*="jobId"], a[href*="lid"]'] = [];
  return card;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
async function flush() { await tick(); await tick(); await tick(); }

function reasonOf(card) { return card.getAttribute('data-jk-reason'); }
function isHidden(card) { return card.getAttribute('data-jk-hidden') === '1'; }

test('content.js：过滤、阈值恢复与黑名单防误恢复全流程', async () => {
  // Arrange：三张卡片 + 初始公司黑名单「字节」
  const lowCard = makeCard({ jobId: 'a1', company: '腾讯', title: '开发', location: '北京', salaryText: '16-21K' });
  const midCard = makeCard({ jobId: 'b2', company: '阿里', title: '测试', location: '杭州', salaryText: '30-50K' });
  const blockedCard = makeCard({ jobId: 'c3', company: '字节', title: '算法', location: '北京', salaryText: '40-60K' });
  const cards = [lowCard, midCard, blockedCard];

  globalThis.document = {
    documentElement: new FakeEl('html'),
    body: new FakeEl('body'),
    querySelectorAll(selector) {
      return selector === '.job-list-box .job-card-wrapper' ? cards.slice() : [];
    },
    querySelector() { return null; },
    getElementById() { return null; },
    createElement(tag) { return new FakeEl(tag); },
    addEventListener() {}
  };
  globalThis.window = {
    setTimeout() { return 1; },
    clearTimeout() {},
    getComputedStyle() { return { position: 'relative' }; },
    addEventListener() {}
  };
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  var messageListener = null;
  globalThis.chrome = {
    runtime: {
      onMessage: { addListener(fn) { messageListener = fn; } },
      sendMessage() {}
    }
  };
  function readStats() {
    assert.equal(typeof messageListener, 'function', 'content.js 应注册 onMessage 监听器');
    var response = null;
    messageListener({ type: 'BOSS_FILTER_STATS' }, {}, function (result) { response = result; });
    return response;
  }

  let data = {
    settings: { version: 1, minSalaryK: 20, enabled: true },
    companies: [{ name: '字节', reason: 'manual', createdAt: 't0' }],
    jobs: []
  };
  let onChange = null;
  globalThis.BossFilterCore = {
    salary: salaryApi,
    blacklist: blacklistApi,
    storage: {
      createDefaultData() {
        return { settings: { version: 1, minSalaryK: 20, enabled: true }, companies: [], jobs: [] };
      },
      async getAllData() { return JSON.parse(JSON.stringify(data)); },
      subscribe(fn) { onChange = fn; return () => {}; }
    }
  };

  require('../src/content/content.js'); // 执行 IIFE -> init()
  await flush();

  // 初始：低薪被薪资规则隐藏，中薪保留，黑名单公司被公司规则隐藏
  assert.equal(isHidden(lowCard), true, '16-21K 在阈值 20 时应隐藏');
  assert.equal(reasonOf(lowCard), 'salary');
  assert.equal(isHidden(midCard), false, '30-50K 在阈值 20 时应保留');
  assert.equal(isHidden(blockedCard), true, '黑名单公司应隐藏');
  assert.equal(reasonOf(blockedCard), 'company');

  // 诊断快照：通过 BOSS_FILTER_STATS 消息真实读取，而非只检查日志字符串
  var stats = readStats();
  assert.equal(stats.ok, true);
  assert.equal(stats.stats.scanned, 3, '三张卡片都应计入扫描统计');
  assert.equal(stats.stats.hiddenBySalary, 1, '16-21K 应计入薪资隐藏');
  assert.equal(stats.stats.hiddenByBlacklist, 1, '黑名单公司应计入黑名单隐藏');
  assert.equal(stats.stats.salaryUnrecognized, 0, '三张卡片薪资均可识别');

  // 阈值调高到 35：中薪转隐藏，黑名单卡片仍保持公司原因
  data = { ...data, settings: { ...data.settings, minSalaryK: 35 } };
  onChange(data);
  await flush();
  assert.equal(isHidden(midCard), true, '阈值 35 时 30-50K 应被隐藏');
  assert.equal(reasonOf(midCard), 'salary');
  assert.equal(isHidden(blockedCard), true);
  assert.equal(reasonOf(blockedCard), 'company', '阈值变化不应覆盖黑名单隐藏原因');
  stats = readStats();
  assert.equal(stats.stats.hiddenBySalary, 2, '阈值 35 时两张低薪卡片应计入薪资隐藏');
  assert.equal(stats.stats.hiddenByBlacklist, 1);

  // 阈值调低到 10：低薪/中薪恢复，黑名单卡片不得被误恢复 ← 核心验收点
  data = { ...data, settings: { ...data.settings, minSalaryK: 10 } };
  onChange(data);
  await flush();
  assert.equal(isHidden(lowCard), false, '阈值调低后低薪卡片应恢复');
  assert.equal(lowCard.getAttribute('data-jk-reason'), null, '恢复后应清除 reason');
  assert.equal(isHidden(midCard), false, '阈值调低后中薪卡片应恢复');
  assert.equal(isHidden(blockedCard), true, '黑名单隐藏的卡片绝不能被薪资恢复误放出来');
  assert.equal(reasonOf(blockedCard), 'company');
  stats = readStats();
  assert.equal(stats.stats.hiddenBySalary, 0, '阈值调低后薪资隐藏数应归零');
  assert.equal(stats.stats.hiddenByBlacklist, 1, '黑名单隐藏数不应被薪资恢复影响');

  // 总开关关闭：全部恢复，包括黑名单卡片
  data = { ...data, settings: { ...data.settings, enabled: false } };
  onChange(data);
  await flush();
  assert.equal(isHidden(lowCard), false);
  assert.equal(isHidden(midCard), false);
  assert.equal(isHidden(blockedCard), false, '总开关关闭时暂停全部规则');
  assert.equal(blockedCard.getAttribute('data-jk-reason'), null);
  stats = readStats();
  assert.equal(stats.stats.hiddenBySalary, 0, '总开关关闭后薪资隐藏数应为 0');
  assert.equal(stats.stats.hiddenByBlacklist, 0, '总开关关闭后黑名单隐藏数应为 0');
});

/**
 * 为独立场景重建 content script 运行环境。
 * content.js 是带模块级状态（knownCards / cardInfoCache / diagnostics / 消息监听器）的 IIFE，
 * 必须清掉 require 缓存后重新执行，才能保证用例之间互不污染。
 */
function setupContentScript(cards, options) {
  var opts = options || {};
  var data = {
    settings: {
      version: 1,
      minSalaryK: opts.minSalaryK === undefined ? 20 : opts.minSalaryK,
      enabled: opts.enabled !== false
    },
    companies: opts.companies || [],
    jobs: opts.jobs || []
  };
  var onChange = null;
  var messageListener = null;
  var clickHandler = null;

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
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.chrome = {
    runtime: {
      onMessage: { addListener(fn) { messageListener = fn; } },
      sendMessage() {}
    }
  };
  globalThis.BossFilterCore = {
    salary: salaryApi,
    blacklist: blacklistApi,
    storage: {
      createDefaultData() {
        return { settings: { version: 1, minSalaryK: 20, enabled: true }, companies: [], jobs: [] };
      },
      async getAllData() { return JSON.parse(JSON.stringify(data)); },
      subscribe(fn) { onChange = fn; return () => {}; },
      async addJob(info, reason) {
        if (typeof opts.onAddJob === 'function') {
          opts.onAddJob(JSON.parse(JSON.stringify(info)), reason);
        }
        return { key: blacklistApi.makeJobKey(info) };
      },
      async getJobBlacklist() { return []; },
      async getCompanyBlacklist() { return []; }
    }
  };
  // withFont=false（默认）用于验证 core.font 缺失时的 no-op 降级路径；
  // withFont=true 注入真实 font.js 实现，验证源头解码让薪资过滤真正命中。
  if (opts.withFont) {
    globalThis.BossFilterCore.font = fontApi;
  }

  delete require.cache[require.resolve('../src/content/content.js')];
  require('../src/content/content.js');

  return {
    updateSettings(patch) {
      data = { ...data, settings: { ...data.settings, ...patch } };
      onChange(data);
    },
    readStats() {
      assert.equal(typeof messageListener, 'function', 'content.js 应注册 onMessage 监听器');
      var response = null;
      messageListener({ type: 'BOSS_FILTER_STATS' }, {}, function (result) { response = result; });
      return response;
    },
    clickJobButton(card) {
      assert.equal(typeof clickHandler, 'function', 'content.js 应注册 click 监听器');
      var actionsBox = card.children.find((c) => c.className === 'jk-actions');
      assert.ok(actionsBox, '卡片应注入操作按钮容器');
      var jobBtn = actionsBox.children[1];
      assert.equal(jobBtn.getAttribute('data-jk-action'), 'job');
      jobBtn.closest = (sel) => (sel === '.jk-action-btn' ? jobBtn : card);
      card.closest = () => card;
      clickHandler({ target: jobBtn, preventDefault() {}, stopPropagation() {} });
    }
  };
}

test('content.js：面议与经验不限卡片不被误隐藏（原「不限」被当薪资的根因）', async () => {
  var negotiableCard = makeCard({ jobId: 'n1', company: 'A公司', title: '开发', location: '北京', salaryText: '面议' });
  var experienceCard = makeCard({ jobId: 'n2', company: 'B公司', title: '测试', location: '上海', salaryText: '经验不限' });
  var env = setupContentScript([negotiableCard, experienceCard], { minSalaryK: 20 });
  await flush();

  assert.equal(isHidden(negotiableCard), false, '面议薪资卡片应保留');
  assert.equal(isHidden(experienceCard), false, '经验不限不应被误当薪资而隐藏');
  assert.equal(negotiableCard.getAttribute('data-jk-reason'), null);
  assert.equal(experienceCard.getAttribute('data-jk-reason'), null);

  var stats = env.readStats();
  assert.equal(stats.stats.scanned, 2);
  assert.equal(stats.stats.hiddenBySalary, 0);
  assert.equal(stats.stats.salaryUnrecognized, 1, '面议现在是可识别的薪资文本；经验不限仍计入未识别');
});

test('content.js：面议过滤开关只隐藏面议岗位，且不影响原有薪资下限判断', async () => {
  var negotiableCard = makeCard({ jobId: 'q1', company: 'A公司', title: '产品经理', location: '北京', salaryText: '面议' });
  var lowCard = makeCard({ jobId: 'q2', company: 'B公司', title: '开发', location: '上海', salaryText: '16-21K' });
  var highCard = makeCard({ jobId: 'q3', company: 'C公司', title: '架构师', location: '深圳', salaryText: '30-50K' });
  var env = setupContentScript([negotiableCard, lowCard, highCard], { minSalaryK: 20 });
  await flush();

  // 默认关闭：保持原有的 fail-open 行为，面议保留，低薪仍按下限隐藏。
  assert.equal(isHidden(negotiableCard), false, '默认关闭时面议应保留');
  assert.equal(isHidden(lowCard), true, '原有薪资下限过滤仍应生效');
  assert.equal(isHidden(highCard), false);

  env.updateSettings({ hideNegotiable: true });
  await flush();
  assert.equal(isHidden(negotiableCard), true, '开启后薪资为面议的岗位应隐藏');
  assert.equal(reasonOf(negotiableCard), 'salary', '面议隐藏计入薪资原因');
  assert.equal(isHidden(lowCard), true, '面议开关不得改变低薪判断');
  assert.equal(isHidden(highCard), false, '高于阈值的岗位仍保留');
  assert.equal(env.readStats().stats.hiddenBySalary, 2, '面议与低薪合计计入薪资隐藏');

  // 阈值设为 0 只关闭下限过滤，不应顺手关闭独立的面议过滤。
  env.updateSettings({ minSalaryK: 0 });
  await flush();
  assert.equal(isHidden(negotiableCard), true, '阈值 0 时面议过滤仍按自身开关生效');
  assert.equal(isHidden(lowCard), false, '阈值 0 时低薪恢复');
  assert.equal(isHidden(highCard), false);

  // 关闭面议过滤并恢复阈值：面议恢复，低薪继续按原规则隐藏。
  env.updateSettings({ hideNegotiable: false, minSalaryK: 20 });
  await flush();
  assert.equal(isHidden(negotiableCard), false, '关闭面议过滤后恢复原有保留行为');
  assert.equal(isHidden(lowCard), true, '恢复阈值后低薪继续隐藏');
  assert.equal(isHidden(highCard), false);

  // 总开关仍然拥有最高优先级：暂停全部规则，包括面议过滤。
  env.updateSettings({ enabled: false, hideNegotiable: true });
  await flush();
  assert.equal(isHidden(negotiableCard), false, '总开关关闭时面议过滤暂停');
  assert.equal(isHidden(lowCard), false, '总开关关闭时薪资过滤暂停');
  assert.equal(env.readStats().stats.hiddenBySalary, 0);
});

test('content.js：薪资节点 16-21K/月 按阈值过滤而非被缩放成 0.02K', async () => {
  var slashMonthCard = makeCard({ jobId: 'm1', company: 'C公司', title: '开发', location: '深圳', salaryText: '16-21K/月' });
  var env = setupContentScript([slashMonthCard], { minSalaryK: 20 });
  await flush();

  assert.equal(isHidden(slashMonthCard), true, '16-21K/月 下限 16 < 20 应隐藏');
  assert.equal(reasonOf(slashMonthCard), 'salary');

  env.updateSettings({ minSalaryK: 10 });
  await flush();
  assert.equal(isHidden(slashMonthCard), false, '阈值调到 10 后应恢复');
});

test('content.js：薪资节点误抓「3-5年经验」时回退整卡片数值薪资', async () => {
  var card = makeCard({ jobId: 'e1', company: 'D公司', title: '开发', location: '广州', salaryText: '3-5年经验' });
  card._text = '3-5年经验 20-50K 开发 D公司 广州'; // 卡片正文含真实薪资
  var env = setupContentScript([card], { minSalaryK: 20 });
  await flush();

  assert.equal(isHidden(card), false, '薪资节点是经验年限时应回退到卡片真实薪资 20-50K，卡片应保留');
  var stats = env.readStats();
  assert.equal(stats.stats.hiddenBySalary, 0);
});

test('content.js：完全无薪资文本的卡片保留', async () => {
  var card = makeCard({ jobId: 'z1', company: 'E公司', title: '开发', location: '北京', salaryText: '' });
  var env = setupContentScript([card], { minSalaryK: 20 });
  await flush();

  assert.equal(isHidden(card), false, '无法识别薪资应 fail-open 保留');
  var stats = env.readStats();
  assert.equal(stats.stats.salaryUnrecognized, 1, '空薪资应计入未识别统计');
});

test('content.js：阈值设为 0 一键自救，黑名单卡片保持隐藏', async () => {
  var lowCard = makeCard({ jobId: 'r1', company: 'F公司', title: '开发', location: '北京', salaryText: '16-21K' });
  var blockedCard = makeCard({ jobId: 'r2', company: '黑名单公司', title: '算法', location: '北京', salaryText: '40-60K' });
  var env = setupContentScript([lowCard, blockedCard], {
    minSalaryK: 20,
    companies: [{ name: '黑名单公司', reason: 'manual', createdAt: 't0' }]
  });
  await flush();

  assert.equal(isHidden(lowCard), true, '阈值 20 时 16-21K 应隐藏');
  assert.equal(isHidden(blockedCard), true, '黑名单公司应隐藏');
  assert.equal(reasonOf(blockedCard), 'company');

  env.updateSettings({ minSalaryK: 0 });
  await flush();
  assert.equal(isHidden(lowCard), false, '阈值 0 后薪资隐藏卡片应全部恢复');
  assert.equal(isHidden(blockedCard), true, '黑名单卡片不得被一键自救误恢复');
  assert.equal(reasonOf(blockedCard), 'company');

  var stats = env.readStats();
  assert.equal(stats.stats.hiddenBySalary, 0);
  assert.equal(stats.stats.hiddenByBlacklist, 1);
});

test('content.js：点击「屏蔽此岗位」时传给 addJob 的 info 携带 salaryText', async () => {
  // Arrange：一张可解析薪资的卡片，storage mock 捕获 addJob 的实参。
  const card = makeCard({ jobId: 's1', company: '腾讯', title: '开发', location: '北京', salaryText: '20-50k' });
  let clickHandler = null;
  let capturedInfo = null;
  let capturedReason = null;

  globalThis.document = {
    documentElement: new FakeEl('html'),
    body: new FakeEl('body'),
    querySelectorAll(selector) {
      return selector === '.job-list-box .job-card-wrapper' ? [card] : [];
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
    storage: {
      createDefaultData() {
        return { settings: { version: 1, minSalaryK: 20, enabled: true }, companies: [], jobs: [] };
      },
      async getAllData() {
        return { settings: { version: 1, minSalaryK: 20, enabled: true }, companies: [], jobs: [] };
      },
      subscribe() { return () => {}; },
      async addJob(info, reason) {
        capturedInfo = JSON.parse(JSON.stringify(info));
        capturedReason = reason;
        return { key: blacklistApi.makeJobKey(info) };
      },
      async getJobBlacklist() { return [{ key: 'jobId:s1' }]; },
      async getCompanyBlacklist() { return []; }
    }
  };

  delete require.cache[require.resolve('../src/content/content.js')];
  require('../src/content/content.js');
  await flush();

  // 找到 injectActions 注入的「屏蔽岗位」按钮（children[0] 是容器，children[1] 是岗位按钮）。
  const actionsBox = card.children.find((c) => c.className === 'jk-actions');
  assert.ok(actionsBox, '卡片应注入操作按钮容器');
  const jobBtn = actionsBox.children[1];
  assert.equal(jobBtn.getAttribute('data-jk-action'), 'job');
  assert.equal(jobBtn.textContent, '屏蔽岗位');

  // FakeEl 无 closest，按需补齐以模拟真实 DOM 冒泡目标。
  jobBtn.closest = (sel) => (sel === '.jk-action-btn' ? jobBtn : card);
  card.closest = () => card;

  // Act：触发捕获阶段的点击处理。
  clickHandler({ target: jobBtn, preventDefault() {}, stopPropagation() {} });
  await flush();

  // Assert：addJob 收到的 info 必须含原始薪资文本与岗位标识。
  assert.ok(capturedInfo, '应调用 storage.addJob');
  assert.equal(capturedReason, 'manual');
  assert.equal(capturedInfo.jobId, 's1');
  assert.equal(capturedInfo.company, '腾讯');
  assert.equal(capturedInfo.title, '开发');
  assert.equal(capturedInfo.salaryText, '20-50k', 'getCardInfo 解析出的薪资必须随 info 传给 addJob');
});

test('content.js：注入 core.font 时 PUA 薪资在源头解码，薪资过滤真生效且阈值可恢复', async () => {
  // Arrange：截图乱码薪资「-K」= 15-25K，薪资节点与卡片正文均为 PUA。
  const puaCard = makeCard({
    jobId: 'p1', company: 'P公司', title: '开发', location: '北京', salaryText: PUA_SALARY
  });
  assert.equal(fontApi.hasPuaDigits(puaCard.textContent), true, '前置条件：卡片文本确实含 PUA');

  const env = setupContentScript([puaCard], { minSalaryK: 20, withFont: true });
  await flush();

  // Act / Assert：未解码时 PUA 命中不了薪资正则 → fail-open 保留；源头解码后必须命中并隐藏。
  assert.equal(isHidden(puaCard), true, 'PUA 15-25K 解码后下限 15 < 20，必须被隐藏（证明源头过滤真的生效）');
  assert.equal(reasonOf(puaCard), 'salary');
  var stats = env.readStats();
  assert.equal(stats.stats.scanned, 1);
  assert.equal(stats.stats.hiddenBySalary, 1, '应计入薪资隐藏统计');
  assert.equal(stats.stats.salaryUnrecognized, 0, '解码成功不应计入薪资未识别');

  // 阈值调低到 10：15K 应恢复，证明不是误杀。
  env.updateSettings({ minSalaryK: 10 });
  await flush();
  assert.equal(isHidden(puaCard), false, '阈值 10 时 15K 应恢复');
  assert.equal(env.readStats().stats.hiddenBySalary, 0, '恢复后薪资隐藏数应归零');
});

test('content.js：未注入 core.font 时安全降级——明文照常过滤，PUA 走 fail-open 且不抛错', async () => {
  const plainCard = makeCard({ jobId: 'd1', company: 'D公司', title: '开发', location: '北京', salaryText: '16-21K' });
  const puaCard = makeCard({ jobId: 'd2', company: 'E公司', title: '测试', location: '上海', salaryText: PUA_SALARY });

  // 不传 withFont → mock 中无 core.font，模拟旧版本升级过程 / font.js 加载失败。
  const env = setupContentScript([plainCard, puaCard], { minSalaryK: 20 });
  assert.equal(globalThis.BossFilterCore.font, undefined, '前置条件：core.font 确实缺失');
  await flush();

  assert.equal(isHidden(plainCard), true, 'core.font 缺失时明文薪资仍应正常隐藏（no-op 降级不中断过滤）');
  assert.equal(reasonOf(plainCard), 'salary');
  assert.equal(isHidden(puaCard), false, 'core.font 缺失时 PUA 无法解码，应 fail-open 保留且不得抛错');
  var stats = env.readStats();
  assert.equal(stats.stats.hiddenBySalary, 1);
  assert.equal(stats.stats.salaryUnrecognized, 1, '未解码的 PUA 薪资应计入未识别');
});

test('content.js：PUA 混入标题时落库为明文、salaryText 无 PUA（注入 font）', async () => {
  // Arrange：岗位名混入 PUA 数字（模拟薪资字符粘进标题），薪资为 PUA 乱码。
  const puaTitle = 'Java开发' + pua(1) + pua(5) + '工程师';
  const card = makeCard({ jobId: 'p2', company: 'P公司', title: puaTitle, location: '北京', salaryText: PUA_SALARY });
  let capturedInfo = null;
  let capturedReason = null;
  const env = setupContentScript([card], {
    minSalaryK: 20,
    withFont: true,
    onAddJob(info, reason) { capturedInfo = info; capturedReason = reason; }
  });
  await flush();

  // Act：点击「屏蔽此岗位」，走真实 handleActionClick → getCardInfo → addJob 链路。
  env.clickJobButton(card);
  await flush();

  // Assert：落库字段必须是明文，不能再把乱码写进黑名单。
  assert.ok(capturedInfo, '应调用 storage.addJob');
  assert.equal(capturedReason, 'manual');
  assert.equal(capturedInfo.title, 'Java开发15工程师', '落库 title 应为解码后的明文');
  assert.equal(fontApi.hasPuaDigits(capturedInfo.title), false, '落库 title 不得残留 PUA');
  assert.equal(capturedInfo.company, 'P公司');
  assert.equal(capturedInfo.location, '北京');
  assert.equal(capturedInfo.salaryText, '15-25k', '落库 salaryText 为 normalize 后的小写口径');
  assert.equal(fontApi.hasPuaDigits(capturedInfo.salaryText), false, '落库 salaryText 不得残留 PUA');
  assert.equal(salaryApi.parseSalaryLowerBoundK(capturedInfo.salaryText), 15, '落库薪资仍应解析为 15K');
});
