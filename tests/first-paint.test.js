'use strict';

/**
 * 首屏按钮显示的时序回归测试。
 *
 * 现象：扩展重载后首次进入列表页，卡片已渲染但悬浮按钮未注入；刷新或从首页再次进入才出现。
 * 根因：init() 把首次扫描串行挂在 reloadStateAndApply().then(scanAndFilter) 上，
 *       而 document_idle 注入时 window.load 通常已派发，两个入口同时失效；
 *       MutationObserver 只在「卡片增删」时触发，若卡片在注入前已在 DOM 中则不会补扫。
 *
 * 本测试用 DOM shim 真跑 content.js IIFE，分别验证：
 * 1. storage 读取挂起时，按钮仍须立即注入（注入不依赖配置读取）；
 * 2. 卡片在观察者注册前已存在时，仍须注入；
 * 3. 配置读取完成后，真实配置（含总开关关闭）须被应用；
 * 4. 迟到插入的卡片经观察者补扫后仍须注入；
 * 5. 权限、文案、过滤顺序零回归。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const CONTENT = path.join(ROOT, 'src/content/content.js');

class FakeNode {
  constructor(tag = 'div') {
    this.tagName = String(tag).toUpperCase();
    this.nodeType = 1;
    this.children = [];
    this.attrs = {};
    this.id = '';
    this._text = '';
    this.className = '';
    this.parentElement = null;
    this.responses = {};
    this.style = { setProperty() {}, removeProperty() {} };
    const classes = new Set();
    this.classList = {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c)
    };
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(c) { this.children.push(c); c.parentElement = this; return c; }
  contains(n) { return n === this || this.children.some((c) => c.contains(n)); }
  get textContent() { return this._text || this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this._text = String(v); this.children = []; }
  get isConnected() { return true; }
  querySelector(s) { return (this.responses[s] || [])[0] || null; }
  querySelectorAll(s) { return (this.responses[s] || []).slice(); }
  matches(s) {
    const cls = this.getAttribute('class') || '';
    if (s.indexOf('job-card-wrap') !== -1 || s.indexOf('job-card') !== -1) {
      return cls === 'job-card-wrap';
    }
    return false;
  }
}

function makeCard(id) {
  const card = new FakeNode('li');
  card.setAttribute('class', 'job-card-wrap');
  card.setAttribute('data-jobid', id);
  card._text = '30-50K 开发 腾讯 北京';
  const salaryNode = new FakeNode('span'); salaryNode.textContent = '30-50K';
  const titleNode = new FakeNode('h3'); titleNode.textContent = '开发';
  const companyNode = new FakeNode('div'); companyNode.textContent = '腾讯';
  const locationNode = new FakeNode('div'); locationNode.textContent = '北京';
  card.responses['.job-salary'] = [salaryNode];
  card.responses['[class*="salary"]'] = [salaryNode];
  card.responses['.job-title'] = [titleNode];
  card.responses['.company-name'] = [companyNode];
  card.responses['.job-location'] = [locationNode];
  return card;
}

/** 运行 content.js IIFE，返回环境句柄。 */
function runContent(options) {
  const cards = options.cards || [];
  const head = new FakeNode('head');
  const html = new FakeNode('html');
  const body = new FakeNode('body');
  let observerCallback = null;
  const winHandlers = {};
  const docHandlers = {};
  const timers = [];

  const document = {
    readyState: options.readyState || 'complete',
    head, body, documentElement: html,
    createElement: (t) => new FakeNode(t),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: (s) => s === '.job-list-box .job-card-wrap' ? cards.slice() : [],
    addEventListener(type, fn) { (docHandlers[type] ||= []).push(fn); }
  };
  const window = {
    setTimeout(fn, delay) { timers.push({ fn, delay }); return timers.length; },
    clearTimeout() {},
    getComputedStyle: () => ({ position: 'relative' }),
    addEventListener(type, fn) { (winHandlers[type] ||= []).push(fn); }
  };
  globalThis.document = document;
  globalThis.window = window;
  globalThis.MutationObserver = class {
    constructor(cb) { observerCallback = cb; }
    observe() {}
    disconnect() {}
  };
  globalThis.chrome = {
    runtime: { onMessage: { addListener() {} }, sendMessage() {} }
  };
  const realStorage = require('../src/core/storage.js');
  const baseData = options.data || realStorage.createDefaultData();
  globalThis.BossFilterCore = {
    salary: require('../src/core/salary.js'),
    blacklist: require('../src/core/blacklist.js'),
    font: require('../src/core/font.js'),
    fields: require('../src/core/fields.js'),
    storage: {
      createDefaultData: () => realStorage.createDefaultData(),
      getAllData: options.getAllData || (async () => JSON.parse(JSON.stringify(baseData))),
      subscribe: () => () => {}
    }
  };
  delete require.cache[CONTENT];
  require(CONTENT);

  return {
    cards, head, html, body, document, window, timers, winHandlers, docHandlers,
    fireObserver(records) { if (observerCallback) observerCallback(records); },
    fireTimer(index) { if (timers[index]) timers[index].fn(); }
  };
}

const flush = () => new Promise((r) => setImmediate(() => setImmediate(r)));
const hasActions = (card) => card.children.some((c) => c.className === 'jk-actions');

test('T1 storage 读取挂起时，卡片已在 DOM 仍须立即注入按钮', async () => {
  const card = makeCard('a1');
  const env = runContent({ cards: [card], getAllData: () => new Promise(() => {}) });
  await flush();
  assert.equal(card.getAttribute('data-jk-card'), '1', '卡片应被标记已处理');
  assert.ok(hasActions(card), 'storage 未就绪时也必须注入按钮');
  assert.equal(card.getAttribute('data-jk-hidden'), null, '配置未就绪时不得用默认阈值误隐藏卡片');
  // readyState=complete 时无需 load 兜底；按钮注入不得依赖它。
  assert.equal(env.winHandlers.load, undefined, '即时首扫已覆盖，不应再等 load');
});

test('T2 document_idle 时 load 已过：不注册永远不会被触发的 load 监听', async () => {
  const card = makeCard('a2');
  const env = runContent({ cards: [card], readyState: 'complete' });
  await flush();
  assert.equal(env.winHandlers.load, undefined, 'readyState=complete 时不应再监听 load');
  assert.ok(hasActions(card), '仍需立即注入按钮');
});

test('T3 配置读取完成后，真实配置（关闭总开关）须被应用到卡片', async () => {
  const card = makeCard('a3');
  const data = require('../src/core/storage.js').createDefaultData();
  data.settings.enabled = false;
  const env = runContent({ cards: [card], data });
  await flush();
  assert.ok(hasActions(card), '按钮仍须存在');
  assert.equal(card.getAttribute('data-jk-hidden'), null, '关闭过滤时卡片不应被隐藏');
  assert.equal(card.style.display, undefined, '不应写入 display 隐藏');
});

test('T4 迟到插入的卡片经观察者补扫后仍须注入按钮', async () => {
  const late = makeCard('a4');
  const cards = [];
  const env = runContent({ cards });
  await flush();
  assert.equal(hasActions(late), false, '前置条件：尚未扫描到迟到卡片');
  cards.push(late);
  env.fireObserver([{ type: 'childList', addedNodes: [late], removedNodes: [] }]);
  env.fireTimer(0); // 触发 120ms 防抖扫描
  assert.ok(hasActions(late), '观察者补扫后应注入按钮');
});

test('T5 静态红线：权限仅 storage、无网络 API、文案与过滤顺序不变', () => {
  const js = read('src/content/content.js');
  const manifest = JSON.parse(read('manifest.json'));
  assert.deepEqual(manifest.permissions, ['storage']);
  ['fetch(', 'XMLHttpRequest', 'WebSocket'].forEach((k) => {
    assert.equal(js.includes(k), false, `不得出现 ${k}`);
  });
  assert.ok(js.includes("companyBtn.textContent = '屏蔽公司'"));
  assert.ok(js.includes("jobBtn.textContent = '屏蔽岗位'"));
  assert.ok(js.indexOf('checkCardBlocked') < js.indexOf('containsAnyKeyword') &&
    js.indexOf('containsAnyKeyword') < js.indexOf('shouldHideBySalary'), '过滤顺序须保持');
});
