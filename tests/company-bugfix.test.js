'use strict';

/**
 * 「公司名提取两个 Bug」针对性验收测试（QA 独立编写）。
 *
 * 覆盖两条用户反馈：
 *   ① 公司黑名单的公司名称不对；
 *   ② 岗位黑名单的公司名没获取到。
 * 根因：BOSS 真实卡片公司名节点是 .boss-name、地点节点是 .company-location，
 * 旧 company 选择器缺 .boss-name，宽泛 [class*="company"] 抢先命中地点容器。
 *
 * 本文件不使用手工 responses 映射（那无法证明选择器优先级），而是实现一个
 * 真正按 CSS 选择器遍历 DOM 树的轻量 shim，让 content.js 用源码里的
 * CARD_SELECTORS / FIELD_SELECTORS 真实选取节点。故意在卡片里放入地点干扰节点，
 * 若 .boss-name 不在 company 首位就会抓到地点，测试立即失败。
 *
 * 全程不启动真实浏览器。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const clone = (v) => JSON.parse(JSON.stringify(v));

const fields = require('../src/core/fields.js');
const salaryApi = require('../src/core/salary.js');
const blacklistApi = require('../src/core/blacklist.js');
const fontApi = require('../src/core/font.js');
const pua = (n) => String.fromCharCode(fontApi.PUA_DIGIT_BASE + n);

const DEFAULT_DATA = {
  settings: { version: 1, minSalaryK: 20, enabled: true },
  companies: [],
  jobs: []
};

const tick = () => new Promise((resolve) => setImmediate(resolve));
async function flush() { await tick(); await tick(); await tick(); }

// ============================================================
// 轻量 DOM shim：真正解析「类 / 标签 / [attr*=] / [attr] / 后代 / 逗号列表」
// ============================================================

function parseSimple(raw) {
  const out = { tag: '', classes: [], attrContains: [], attrExists: [] };
  let rest = String(raw).trim();
  const containsRe = /\[([\w-]+)\*="([^"]*)"\]/g;
  let m;
  while ((m = containsRe.exec(rest))) out.attrContains.push([m[1], m[2]]);
  rest = rest.replace(containsRe, '');
  const existsRe = /\[([\w-]+)\]/g;
  while ((m = existsRe.exec(rest))) out.attrExists.push(m[1]);
  rest = rest.replace(existsRe, '');
  const classRe = /\.([A-Za-z0-9_-]+)/g;
  while ((m = classRe.exec(rest))) out.classes.push(m[1]);
  rest = rest.replace(classRe, '').trim();
  if (rest) out.tag = rest.toLowerCase();
  return out;
}

function matchesSimple(el, parsed) {
  if (parsed.tag && el.tagName.toLowerCase() !== parsed.tag) return false;
  for (const cls of parsed.classes) {
    if (!el.classList.contains(cls)) return false;
  }
  for (const [attr, value] of parsed.attrContains) {
    const actual = el.getAttribute(attr);
    if (actual == null || actual.indexOf(value) === -1) return false;
  }
  for (const attr of parsed.attrExists) {
    if (el.getAttribute(attr) == null) return false;
  }
  return true;
}

function matchesGroup(el, group) {
  const parts = group.split(/\s+/).filter(Boolean).map(parseSimple);
  if (!parts.length || !matchesSimple(el, parts[parts.length - 1])) return false;
  let ancestor = el.parentElement;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    let found = false;
    while (ancestor) {
      if (matchesSimple(ancestor, parts[i])) { found = true; break; }
      ancestor = ancestor.parentElement;
    }
    if (!found) return false;
  }
  return true;
}

function matchesSelector(el, selector) {
  return String(selector).split(',').some((part) => matchesGroup(el, part.trim()));
}

function descendants(root) {
  const out = [];
  (function walk(node) {
    node.children.forEach((child) => { out.push(child); walk(child); });
  })(root);
  return out;
}

class El {
  constructor(tag = 'div', className = '') {
    this.tagName = String(tag).toUpperCase();
    this.nodeType = 1;
    this.className = className;
    this.attrs = {};
    this.children = [];
    this.parentElement = null;
    this.ownerDocument = null;
    this._text = '';
    this.id = '';
    this.value = '';
    this.hidden = false;
    this.checked = false;
    this.innerHTML = '';
    this.style = {
      values: {},
      setProperty(key, value) { this.values[key] = value; },
      removeProperty(key) { delete this.values[key]; }
    };
    this._listeners = {};
  }

  get classList() {
    const self = this;
    return {
      contains(cls) { return self.className.split(/\s+/).includes(cls); },
      add(cls) { if (!this.contains(cls)) self.className = (self.className + ' ' + cls).trim(); },
      remove(cls) { self.className = self.className.split(/\s+/).filter((c) => c && c !== cls).join(' '); }
    };
  }

  setAttribute(key, value) {
    const str = String(value);
    if (key === 'class') this.className = str;
    this.attrs[key] = str;
  }
  getAttribute(key) {
    if (key === 'class') return this.className || null;
    return Object.prototype.hasOwnProperty.call(this.attrs, key) ? this.attrs[key] : null;
  }
  hasAttribute(key) { return this.getAttribute(key) != null; }
  removeAttribute(key) { delete this.attrs[key]; }

  appendChild(child) {
    // 真实 DOM 语义：把节点从一个父节点移到另一个父节点时，先从旧父节点摘除。
    if (child.parentElement) {
      const old = child.parentElement.children.indexOf(child);
      if (old >= 0) child.parentElement.children.splice(old, 1);
    }
    this.children.push(child);
    child.parentElement = this;
    child.ownerDocument = this.ownerDocument;
    descendants(child).forEach((d) => { d.ownerDocument = this.ownerDocument; });
    return child;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentElement = null;
    return child;
  }

  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }

  matches(selector) { return matchesSelector(this, selector); }
  closest(selector) {
    let node = this;
    while (node) {
      if (matchesSelector(node, selector)) return node;
      node = node.parentElement;
    }
    return null;
  }
  contains(node) {
    if (node === this) return true;
    return this.children.some((child) => child.contains(node));
  }
  querySelectorAll(selector) { return descendants(this).filter((el) => matchesSelector(el, selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }

  addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
  click() {
    (this._listeners.click || []).forEach((fn) => fn({ target: this, preventDefault() {}, stopPropagation() {} }));
  }
  get isConnected() { return this.ownerDocument != null; }
}

function createDocument() {
  const html = new El('html');
  const body = new El('body');
  html.appendChild(body);
  const ids = new Map();
  const listeners = {};
  const doc = {
    documentElement: html,
    body,
    _ids: ids,
    querySelectorAll(selector) {
      return [html].concat(descendants(html)).filter((el) => matchesSelector(el, selector));
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    getElementById(id) {
      if (ids.has(id)) return ids.get(id) || null;
      return null;
    },
    provideElementById(id) {
      if (!ids.has(id)) {
        const el = new El('div');
        el.id = id;
        el.ownerDocument = doc;
        ids.set(id, el);
      }
      return ids.get(id);
    },
    createElement(tag) {
      const el = new El(tag);
      el.ownerDocument = doc;
      return el;
    },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    _listeners: listeners
  };
  html.ownerDocument = doc;
  body.ownerDocument = doc;
  return doc;
}

// ============================================================
// DOM shim 自证：证明「干扰节点确实会被宽泛选择器命中」
// 若这里失败，说明 shim 不可信，后续优先级测试结论无效。
// ============================================================

function makeBossCard({
  jobId = 'real1',
  title = '中级java开发工程师15-25K',
  salary = '15-25K',
  company = '北京字节跳动科技有限公司',
  location = '北京·海淀区·紫竹桥',
  className = 'job-card-wrap',
  decoys = true
} = {}) {
  const card = new El('div', className);
  card.setAttribute('data-jobid', jobId);

  const titleNode = new El('h3', 'job-name');
  titleNode.textContent = title;
  card.appendChild(titleNode);

  const salaryNode = new El('span', 'job-salary');
  salaryNode.textContent = salary;
  card.appendChild(salaryNode);

  const bossNode = new El('div', 'boss-name');
  bossNode.textContent = company;
  card.appendChild(bossNode);

  const locationNode = new El('div', 'company-location');
  locationNode.textContent = location;
  card.appendChild(locationNode);

  if (decoys) {
    const decoy = new El('div', 'company-location-wrap');
    decoy.textContent = location;
    card.appendChild(decoy);
    const footer = new El('div', 'job-card-footer');
    footer.textContent = location + ' 查看详情';
    card.appendChild(footer);
  }
  return card;
}

test('DOM shim 自证：宽泛 [class*="company"] 确实会命中地点节点，精确 .boss-name 命中真公司名', () => {
  const doc = createDocument();
  const card = makeBossCard({});
  doc.body.appendChild(card);

  assert.equal(card.querySelector('.boss-name').textContent, '北京字节跳动科技有限公司',
    '精确类应命中真公司名节点');
  assert.equal(card.querySelector('.company-location').textContent, '北京·海淀区·紫竹桥',
    '精确类应命中地点节点');
  // 关键：宽泛选择器按文档顺序第一个命中的是地点容器——若源码把它排在 .boss-name 前面，
  // 后续 getCardInfo 一定会抓到地点。这正证明「顺序断言 + 提取断言」不是空转。
  assert.equal(card.querySelector('[class*="company"]').textContent, '北京·海淀区·紫竹桥',
    '宽泛选择器应第一个命中地点容器（干扰节点生效）');
  assert.equal(doc.querySelectorAll('.job-list-box .job-card-wrap').length, 0, '尚未放入列表容器');
  const box = new El('div', 'job-list-box');
  box.appendChild(card);
  doc.body.appendChild(box);
  assert.deepEqual(doc.querySelectorAll('.job-list-box .job-card-wrap'), [card], '后代选择器应命中');
});

// ============================================================
// content.js 运行环境（真实选择器引擎）
// ============================================================

function setupContent(cards, options = {}) {
  const opts = options;
  const doc = createDocument();
  const listBox = new El('div', 'job-list-box');
  doc.body.appendChild(listBox);
  cards.forEach((card) => listBox.appendChild(card));

  let data = clone(opts.data || DEFAULT_DATA);
  let onChange = null;

  globalThis.document = doc;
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
    font: opts.withFont === false ? undefined : fontApi,
    fields: opts.withFields === false ? undefined : fields,
    storage: {
      createDefaultData() { return clone(DEFAULT_DATA); },
      async getAllData() { return clone(data); },
      subscribe(fn) { onChange = fn; return () => {}; },
      async addCompany(name, reason) {
        if (opts.onAddCompany) opts.onAddCompany(name, reason);
        return { name: name, reason: reason };
      },
      async getCompanyBlacklist() { return clone(data.companies); },
      async addJob(info, reason) {
        if (opts.onAddJob) opts.onAddJob(clone(info), reason);
        return { key: blacklistApi.makeJobKey(info) };
      },
      async getJobBlacklist() { return clone(data.jobs); }
    }
  };

  delete require.cache[require.resolve('../src/content/content.js')];
  require('../src/content/content.js');

  return {
    doc,
    cards,
    clickAction(card, action) {
      const handlers = doc._listeners.click || [];
      assert.ok(handlers.length > 0, 'content.js 应注册 click 监听器');
      const box = card.children.find((c) => c.classList.contains('jk-actions'));
      assert.ok(box, '卡片应注入操作按钮容器');
      const btn = box.children.find((c) => c.getAttribute('data-jk-action') === action);
      assert.ok(btn, `应注入 ${action} 按钮`);
      handlers[0]({ target: btn, preventDefault() {}, stopPropagation() {} });
    },
    updateSettings(patch) {
      data = { ...data, settings: { ...data.settings, ...patch } };
      if (onChange) onChange(clone(data));
    }
  };
}

const isHidden = (card) => card.getAttribute('data-jk-hidden') === '1';
const reasonOf = (card) => card.getAttribute('data-jk-reason');

// ============================================================
// Bug ①/②：真实 BOSS 结构 + 干扰节点
// ============================================================

test('真实 BOSS 结构：.boss-name 优先命中真公司名（干扰节点在场），点击「屏蔽此公司」参数=真公司名', async () => {
  const card = makeBossCard({
    jobId: 'boss-real-1',
    salary: pua(1) + pua(5) + '-' + pua(2) + pua(5) + 'K', // PUA 15-25K
    company: '北京字节跳动科技有限公司',
    location: '北京·海淀区·紫竹桥'
  });
  let capturedName = null;
  const env = setupContent([card], {
    minSalaryK: 20,
    onAddCompany(name) { capturedName = name; }
  });
  await flush();

  assert.equal(isHidden(card), true, 'PUA 15-25K 解码后下限 15 < 20，应被薪资规则隐藏');
  assert.ok(card.children.some((c) => c.classList.contains('jk-actions')), '卡片应注入悬浮按钮');

  env.clickAction(card, 'company');
  await flush();

  assert.equal(capturedName, '北京字节跳动科技有限公司',
    'Bug①：addCompany 必须收到 .boss-name 真公司名，不得是地点文本或空串');
  assert.notEqual(capturedName, '北京·海淀区·紫竹桥', '绝不能把地点当公司名加入黑名单');
});

test('真实 BOSS 结构：点击「屏蔽此岗位」时 addJob 的 info.company 非空且=真公司名', async () => {
  const card = makeBossCard({
    jobId: 'boss-real-2',
    salary: '30-50K', // 明文薪资，高于阈值不隐藏
    company: '上海寻梦信息技术有限公司',
    location: '上海·杨浦区·五角场'
  });
  let capturedInfo = null;
  const env = setupContent([card], {
    minSalaryK: 20,
    onAddJob(info) { capturedInfo = info; }
  });
  await flush();

  assert.equal(isHidden(card), false, '30-50K 高于 20K 阈值应保留');

  env.clickAction(card, 'job');
  await flush();

  assert.ok(capturedInfo, '应调用 storage.addJob');
  assert.equal(capturedInfo.company, '上海寻梦信息技术有限公司',
    'Bug②：落库 company 必须非空且等于 .boss-name 真公司名');
  assert.ok(capturedInfo.company.length > 0, 'company 绝不能为空');
  assert.equal(capturedInfo.title, '中级java开发工程师', 'title 应剥离吞入的薪资');
  assert.equal(capturedInfo.location, '上海·杨浦区·五角场', 'location 应来自 .company-location');
  assert.equal(capturedInfo.salaryText, '30-50k', '薪资应规范化为小写口径');
});

test('真实 BOSS 结构：无干扰节点时同样取真公司名（防止只在特定 DOM 形态下修复）', async () => {
  const card = makeBossCard({ jobId: 'boss-real-3', decoys: false, salary: '25-35K' });
  let capturedInfo = null;
  const env = setupContent([card], { minSalaryK: 20, onAddJob(info) { capturedInfo = info; } });
  await flush();
  env.clickAction(card, 'job');
  await flush();
  assert.equal(capturedInfo.company, '北京字节跳动科技有限公司');
});

// ============================================================
// 卡片结构兼容：wrap / wrapper
// ============================================================

test('卡片结构兼容：.job-card-wrap 与 .job-card-wrapper 都能被发现并参与过滤', async () => {
  for (const [className, jobId, salary, expectHidden] of [
    ['job-card-wrap', 'wrap-1', '15-25K', true],
    ['job-card-wrapper', 'wrapper-1', '15-25K', true]
  ]) {
    const card = makeBossCard({ jobId, className, salary });
    const env = setupContent([card], { minSalaryK: 20 });
    await flush();
    assert.ok(card.getAttribute('data-jk-card') === '1', `${className} 应被 discoverCards 发现并标记`);
    assert.ok(card.children.some((c) => c.classList.contains('jk-actions')), `${className} 应被注入按钮`);
    assert.equal(isHidden(card), expectHidden, `${className} 应参与薪资过滤`);
    assert.equal(reasonOf(card), 'salary');
    void env;
  }
});

// ============================================================
// 连带根因：地点型 company 不得把 location 裁成空串
// ============================================================

test('连带根因：company 与 location 同为地点文本时，过滤后 location 不被裁成空串', async () => {
  // 模拟历史错记录形态：公司节点抓成了地点，地点节点也是同一段地点文本。
  const card = makeBossCard({
    jobId: 'legacy-loc',
    salary: '30-50K',
    company: '北京·海淀区·紫竹桥',
    location: '北京·海淀区·紫竹桥'
  });
  let capturedInfo = null;
  const env = setupContent([card], { minSalaryK: 20, onAddJob(info) { capturedInfo = info; } });
  await flush();
  env.clickAction(card, 'job');
  await flush();

  assert.ok(capturedInfo, '应能正常落库，不因地点裁剪而崩溃');
  assert.equal(capturedInfo.location, '北京·海淀区·紫竹桥',
    '公司名是地点文本时必须跳过「从 location 剔除 company 子串」，否则 location 变空串');
  assert.notEqual(capturedInfo.location, '', 'location 绝不能被裁成空串（地点列显示 — 的连带根因）');
});

// ============================================================
// fields.js 新语义（直接 require，不经过 content）
// ============================================================

test('fields：非空 company（地点型 / 公司后缀型）一律原样保留，绝不被清空', () => {
  for (const company of ['北京·海淀区·紫竹桥', '北京字节跳动科技有限公司', '腾讯科技']) {
    const out = fields.normalizeJobFields({ title: '开发', company, location: '', salaryText: '' });
    assert.equal(out.company, company, `company=${company} 应原样保留`);
  }
});

test('fields：传入非空 salaryText 不被 title 拆出的薪资覆盖', () => {
  const out = fields.normalizeJobFields({
    title: '开发15-25K',
    company: '某公司',
    location: '北京',
    salaryText: '40-60K'
  });
  assert.equal(out.salaryText, '40-60K', '已有薪资优先，不得被 title 拆出的 15-25K 覆盖');
  assert.equal(out.title, '开发');
});

test('fields：location 为空时把地点副本回填；幂等且不改入参', () => {
  const input = Object.freeze({
    title: '中级java开发工程师15-25K',
    company: '北京·海淀区·紫竹桥',
    location: '',
    salaryText: ''
  });
  const once = fields.normalizeJobFields(input);
  assert.equal(once.location, '北京·海淀区·紫竹桥', '地点副本应回填空 location');
  assert.equal(once.company, '北京·海淀区·紫竹桥', 'company 本体不清空');
  assert.equal(input.company, '北京·海淀区·紫竹桥', '冻结入参不得被改写');
  assert.deepEqual(fields.normalizeJobFields(once), once, '二次 normalize 不得漂移');
});

test('fields：isLikelyLocationText 地点 true / 公司名 false / PUA 与非字符串容错', () => {
  assert.equal(fields.isLikelyLocationText('北京·海淀区·紫竹桥'), true);
  assert.equal(fields.isLikelyLocationText('上海•浦东新区'), true);
  assert.equal(fields.isLikelyLocationText('北京海淀区'), true);
  assert.equal(fields.isLikelyLocationText('北京字节跳动科技有限公司'), false,
    '含公司后缀必须返回 false，否则历史展示会误伤正常公司名');
  assert.equal(fields.isLikelyLocationText('腾讯科技（深圳）有限公司'), false);
  assert.equal(fields.isLikelyLocationText('普通公司名'), false);
  [null, undefined, 123, {}, []].forEach((bad) => {
    assert.equal(fields.isLikelyLocationText(bad), false, `脏入参 ${String(bad)} 不得抛错`);
  });
});

test('fields：原 splitSalaryFromTitle / splitLocationFromCompany 行为未回归', () => {
  assert.deepEqual(fields.splitSalaryFromTitle('中级java开发工程师15-25K'),
    { title: '中级java开发工程师', salaryText: '15-25K' });
  assert.deepEqual(fields.splitSalaryFromTitle('Java开发15工程师'),
    { title: 'Java开发15工程师', salaryText: '' }, '无单位数字不得误拆为薪资');
  assert.deepEqual(fields.splitLocationFromCompany('北京字节跳动科技有限公司'),
    { company: '北京字节跳动科技有限公司', location: '' });
  assert.deepEqual(fields.splitLocationFromCompany('北京·海淀区·紫竹桥'),
    { company: '', location: '北京·海淀区·紫竹桥' });
});

// ============================================================
// 历史脏记录展示：popup.js / manage.js 真实执行渲染链路
// ============================================================

const LEGACY_JOB = {
  key: 'jobId:legacy-1',
  title: '中级java开发工程师15-25K',
  company: '北京·海淀区·紫竹桥', // 历史错记录：company 存成地点文本
  location: '',
  salaryText: '',
  reason: 'manual',
  createdAt: '2024-01-01T00:00:00.000Z'
};

function setupPage(scriptPath, data, options = {}) {
  const opts = options;
  const doc = createDocument();
  const writes = [];
  globalThis.document = doc;
  globalThis.window = {
    setTimeout() { return 1; },
    clearTimeout() {},
    getComputedStyle() { return { position: 'relative' }; },
    addEventListener() {},
    open() {}
  };
  globalThis.chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage() {},
      getURL(url) { return url; }
    },
    tabs: { create() {} }
  };
  // 注意：不要覆盖全局 URL / Blob（Node 沙箱 fs shim 依赖 URL 构造函数）；
  // 本文件不触发导出下载，downloadJson 不会被调用，无需打桩。
  globalThis.BossFilterCore = {
    font: opts.withFields === false ? fontApi : fontApi,
    fields: opts.withFields === false ? undefined : fields,
    blacklist: blacklistApi,
    storage: {
      createDefaultData() { return clone(DEFAULT_DATA); },
      async getAllData() { return clone(data); },
      subscribe() { return () => {}; },
      async addCompany(...args) { writes.push(['addCompany', ...args]); },
      async addJob(...args) { writes.push(['addJob', ...args]); },
      async removeCompany(...args) { writes.push(['removeCompany', ...args]); },
      async removeJob(...args) { writes.push(['removeJob', ...args]); },
      async setSettings(...args) { writes.push(['setSettings', ...args]); },
      async importBackup(...args) { writes.push(['importBackup', ...args]); },
      async clearCompanies() { writes.push(['clearCompanies']); },
      async clearJobs() { writes.push(['clearJobs']); }
    }
  };

  // 惰性提供所有 getElementById（bindEvents 会访问大量控件），由测试后读取 innerHTML。
  doc.getElementById = (id) => doc.provideElementById(id);

  delete require.cache[require.resolve(scriptPath)];
  require(scriptPath);

  return {
    doc,
    writes,
    async fireReady() {
      for (const fn of doc._listeners.DOMContentLoaded || []) await fn();
      await flush();
    }
  };
}

test('popup.js：历史地点型 company 展示为公司占位、地点仍显示原文，删除键为存储原值，渲染不写存储', async () => {
  const legacy = clone(LEGACY_JOB);
  const data = { ...clone(DEFAULT_DATA), jobs: [legacy] };
  const env = setupPage('../src/popup/popup.js', data);
  await env.fireReady();

  const html = env.doc.provideElementById('jobList').innerHTML;
  // popup 把 company + location 合并成 meta：company 被置空后，meta 里地点只能出现一次。
  const metaMatch = html.match(/<div class="item-meta">([^<]*)<\/div>/);
  assert.ok(metaMatch, '应渲染 item-meta');
  assert.equal(metaMatch[1], '北京·海淀区·紫竹桥',
    '地点仍显示原文，且不得出现「地点 · 地点」重复（后者意味着地点被当成公司名）');
  assert.ok(html.includes('中级java开发工程师'), 'title 应拆出纯标题');
  assert.ok(html.includes('屏蔽时薪资：15-25K'), '拆出的薪资应展示');
  assert.ok(html.includes('data-remove-job="jobId:legacy-1"'), '删除键必须是存储原值');
  assert.deepEqual(env.writes, [], '纯渲染不得写存储');
  assert.equal(legacy.company, '北京·海淀区·紫竹桥', '存储原记录不得被展示逻辑改写');
});

test('manage.js：历史地点型 company 公司列显示 —、地点列显示原文，删除键原值，不写存储', async () => {
  const legacy = clone(LEGACY_JOB);
  const data = { ...clone(DEFAULT_DATA), jobs: [legacy] };
  const env = setupPage('../src/manage/manage.js', data);
  await env.fireReady();

  const html = env.doc.provideElementById('jkJobRows').innerHTML;
  const cell = (cls) => {
    const m = html.match(new RegExp('<td class="' + cls + '">([\\s\\S]*?)</td>'));
    return m ? m[1] : null;
  };
  assert.equal(cell('jk-muted'), '—', '公司列应显示占位符 —（地点文本不伪装公司名）');
  assert.ok(html.includes('<td class="jk-muted">北京·海淀区·紫竹桥</td>'), '地点列应显示原文');
  assert.ok(html.includes('<td>15-25K</td>'), '薪资列应展示拆出的薪资 15-25K');
  assert.ok(html.includes('data-jk-remove-job="jobId:legacy-1"'), '删除键必须为存储原值');
  assert.deepEqual(env.writes, [], '纯渲染不得写存储');
  assert.equal(legacy.company, '北京·海淀区·紫竹桥', '存储原记录不得被展示逻辑改写');
});

test('popup.js / manage.js：core.fields 缺失时降级不抛错，历史记录照常渲染', async () => {
  for (const [script, id] of [
    ['../src/popup/popup.js', 'jobList'],
    ['../src/manage/manage.js', 'jkJobRows']
  ]) {
    const data = { ...clone(DEFAULT_DATA), jobs: [clone(LEGACY_JOB)] };
    const env = setupPage(script, data, { withFields: false });
    assert.equal(globalThis.BossFilterCore.fields, undefined, '前置条件：fields 确实缺失');
    await env.fireReady();
    assert.ok(env.doc.provideElementById(id).innerHTML.includes('中级java开发工程师15-25K'),
      `${script} 降级时标题保持原样且渲染不抛错`);
  }
});

test('XSS：历史记录里的 <img onerror> 在真实渲染中被转义，不产生可执行标签', async () => {
  const evil = clone(LEGACY_JOB);
  evil.title = '开发<img src=x onerror=alert(1)>';
  evil.company = '<img src=x onerror=alert(1)>' + pua(3) + pua(0) + '公司';
  for (const [script, id] of [
    ['../src/popup/popup.js', 'jobList'],
    ['../src/manage/manage.js', 'jkJobRows']
  ]) {
    const env = setupPage(script, { ...clone(DEFAULT_DATA), jobs: [evil] });
    await env.fireReady();
    const html = env.doc.provideElementById(id).innerHTML;
    assert.ok(!/<img\b/i.test(html), `${script} 不得产生真实 img 标签`);
    assert.ok(html.includes('&lt;img'), `${script} 应转义为实体`);
  }
});

// ============================================================
// 静态审查：选择器优先级、权限、指纹、XSS 覆盖
// ============================================================

/** 从指定位置起提取 <key>: <literal> 的括号配对字面量并求值。 */
function extractKeyLiteral(js, key, openChar, closeChar, fromIndex) {
  const marker = key + ': ';
  const start = js.indexOf(marker, fromIndex);
  assert.ok(start >= 0, `源码中找不到 ${key}`);
  const open = js.indexOf(openChar, start + marker.length);
  assert.ok(open >= 0, `${key} 不是 ${openChar} 字面量`);
  let depth = 0;
  for (let i = open; i < js.length; i += 1) {
    if (js[i] === openChar) depth += 1;
    else if (js[i] === closeChar) {
      depth -= 1;
      if (depth === 0) return new Function('return ' + js.slice(open, i + 1))();
    }
  }
  assert.fail(`${key} 字面量未闭合`);
}

test('静态审查：CARD_SELECTORS / FIELD_SELECTORS 优先级顺序（真实数组 index）', () => {
  const js = read('src/content/content.js');
  // 选择器已收拢进 PLATFORM_ADAPTERS.boss；从 boss 分支提取，验证其逐字保留。
  const bossStart = js.indexOf('boss: {');
  assert.ok(bossStart >= 0, '应存在 boss 平台适配分支');
  const cards = extractKeyLiteral(js, 'cardSelectors', '[', ']', bossStart);
  const selectors = extractKeyLiteral(js, 'fieldSelectors', '{', '}', bossStart);

  assert.equal(cards[0], '.job-list-box .job-card-wrap', '卡片首选实测 wrap 结构');
  assert.equal(cards[1], '.job-card-wrap');
  assert.ok(cards.includes('.job-card-wrapper'), '必须兼容旧 wrapper 结构');

  assert.equal(selectors.company[0], '.boss-name', 'company 首位必须是 .boss-name');
  assert.equal(selectors.company[1], '[class*="boss-name"]', '次位为 boss-name 变体');
  assert.equal(selectors.company[selectors.company.length - 2], '[class*="company"]',
    '宽泛 company 兜底必须倒数第二');
  assert.equal(selectors.company[selectors.company.length - 1], '.job-card-footer',
    'job-card-footer 必须垫底');
  assert.equal(selectors.location[0], '.company-location', 'location 首位必须是 .company-location');
  assert.equal(selectors.title[0], '.job-name', 'title 首位必须是 .job-name');
});

test('静态审查：manifest 权限精确为 storage；注入标记只用中性 jk- 前缀，无 boss-filter 指纹', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.deepEqual(manifest.permissions, ['storage'], '权限不得扩张');

  const sources = [
    'src/content/content.js', 'src/core/fields.js',
    'src/popup/popup.js', 'src/manage/manage.js'
  ];
  sources.forEach((file) => {
    const js = read(file);
    assert.ok(!/data-(boss|bf)-/.test(js), `${file} 不得出现暴露意图的 DOM 属性前缀`);
    assert.ok(!/class\s*=\s*['"]boss-filter/.test(js), `${file} 不得出现 boss-filter 样式类`);
  });
  const content = read('src/content/content.js');
  const injectedAttrs = Array.from(content.matchAll(/setAttribute\('(data-[^']+)'/g), (m) => m[1]);
  assert.ok(injectedAttrs.length > 0, '应能提取到注入属性');
  injectedAttrs.forEach((attr) => assert.ok(attr.startsWith('data-jk-'), `非中性标记：${attr}`));
});

test('静态审查：popup.js / manage.js 的 escapeHtml 五个转义字符齐备', () => {
  ['src/popup/popup.js', 'src/manage/manage.js'].forEach((file) => {
    const js = read(file);
    [/&amp;/, /&lt;/, /&gt;/, /&quot;/, /&#39;/].forEach((re, idx) => {
      assert.ok(re.test(js), `${file} escapeHtml 第 ${idx + 1} 个转义缺失`);
    });
  });
});

// ============================================================
// 独立直验：按要求直接 require fields.js 复核四个关键口径
// ============================================================

test('独立直验：require fields.js 的四个关键口径', () => {
  const a = fields.normalizeJobFields({
    title: '中级java开发工程师15-25K',
    company: '北京字节跳动科技有限公司',
    location: '北京·海淀区·紫竹桥',
    salaryText: ''
  });
  assert.equal(a.company, '北京字节跳动科技有限公司', '公司名完整保留');
  assert.equal(a.title, '中级java开发工程师', 'title 为纯标题');
  assert.equal(a.salaryText, '15-25K', '薪资从 title 拆出');

  const b = fields.normalizeJobFields({
    title: '开发', company: '北京·海淀区·紫竹桥', location: '', salaryText: ''
  });
  assert.ok(b.company.length > 0, '地点型 company 也不得被清空');

  assert.equal(fields.isLikelyLocationText('北京·海淀区·紫竹桥'), true);
  assert.equal(fields.isLikelyLocationText('北京字节跳动科技有限公司'), false);
  assert.deepEqual(fields.splitSalaryFromTitle('Java开发15工程师'),
    { title: 'Java开发15工程师', salaryText: '' }, '不误拆无单位数字');
});
