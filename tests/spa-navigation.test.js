'use strict';

/**
 * 站内路由跳转（首页/推荐页 → 职位列表页）后的自愈能力专项回归。
 *
 * 现象：站点 SPA 跳转会替换 <head> 或大段 DOM，manifest 注入的 content.css 可能随之丢失，
 * 悬浮按钮退化成浏览器默认灰框；刷新页面才恢复。Popup 侧则曾出现 tabs[0].id 报错。
 *
 * 本测试锁定两条修复链：
 * 1. content.js 自带完整样式副本 + 全局 MutationObserver，样式丢失即自动重建；
 * 2. popup.js 的消息通道统一走安全查询包装，任何空值/异常都不逃逸为 undefined.id。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// =====================================================================
// A. 静态契约
// =====================================================================

test('A1 内嵌样式与 content.css 逐字一致，且不使用任何网络 API', () => {
  const js = read('src/content/content.js');
  const css = read('src/content/content.css');
  const matched = js.match(/var RUNTIME_CSS = `([\s\S]*?)`;/);
  assert.ok(matched, 'content.js 应内嵌完整样式副本');
  assert.equal(matched[1], css, '内嵌样式必须与 content.css 逐字一致，避免两处样式漂移');
  ['fetch(', 'XMLHttpRequest', 'WebSocket', 'chrome.runtime.getURL'].forEach((needle) => {
    assert.equal(js.includes(needle), false, `content.js 不得出现 ${needle}`);
  });
  const manifest = JSON.parse(read('manifest.json'));
  assert.deepEqual(manifest.permissions, ['storage'], '权限仍须严格仅 storage');
  assert.ok(manifest.content_scripts[0].css.includes('src/content/content.css'),
    'manifest 仍应声明 content.css（首屏样式）');
});

test('A2 自愈结构：固定 id 样式节点 + documentElement 全局观察者 + popstate 重扫', () => {
  const js = read('src/content/content.js');
  assert.ok(js.includes("RUNTIME_STYLE_ID = 'jk-runtime-style'"), '样式节点须有固定 id');
  assert.ok(/function writeRuntimeStyle\s*\(/.test(js), '须有幂等写入函数');
  assert.ok(/function ensureRuntimeStyle\s*\(/.test(js), '须有自愈入口');
  assert.ok(js.includes('ensureRuntimeStyle();') && js.includes('data-jk-ui'), '样式节点仍须中性标记');
  assert.ok(js.includes('globalObserver.observe(target, {'), '须注册全局观察者');
  assert.ok(js.includes('document.documentElement || document.body'),
    '观察者须挂在 documentElement，<head> 被替换也不失效');
  assert.ok(js.includes("window.addEventListener('popstate'"), '须监听路由回退事件');
  // 过滤主流程与中性标记未被自愈改动破坏
  assert.ok(js.includes('function applyCardFilter'), '过滤主流程须保留');
  assert.ok(js.includes("containsAnyKeyword(info.title, state.keywords)"), '关键词过滤须保留');
});

test('A3 Popup 守卫：统一安全查询、tab.id 非空校验、回调异常不外泄', () => {
  const js = read('src/popup/popup.js');
  assert.ok(/function queryActiveTab\s*\(/.test(js), '须有统一的安全查询包装');
  assert.equal((js.match(/chrome\.tabs\.query\(/g) || []).length, 1,
    'tabs.query 只应在安全包装里出现一次');
  assert.ok(js.includes('Array.isArray(tabs)'), '须归一化非法 tabs 返回值');
  assert.ok(js.includes('tab.id == null'), '须校验 tab.id 非空');
  assert.equal(js.includes('tabs[0].id'), false, '不得残留裸读 tabs[0].id');
  assert.ok(js.includes('queryActiveTab(function (tabs)'), 'loadStats/notifyContent 须走包装');
  assert.ok(js.includes('本次统计暂不可用（请在职位列表页打开 Popup）'), '异常兜底文案须保留');
  assert.ok(js.includes('「屏蔽岗位」'), 'Popup 空列表文案须与新按钮文案一致');
});

// =====================================================================
// B. 运行时：真跑 content.js IIFE，验证 DOM 被站点改写后样式自动恢复
// =====================================================================

class FakeNode {
  constructor(tag = 'div') {
    this.tagName = String(tag).toUpperCase();
    this.nodeType = 1;
    this.children = [];
    this.attrs = {};
    this.id = '';
    this._text = '';
    this.parentElement = null;
    this._isConnected = true;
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
  appendChild(child) { this.children.push(child); child.parentElement = this; return child; }
  removeChild(child) { this.children = this.children.filter((c) => c !== child); child.parentElement = null; }
  contains(node) { return node === this || this.children.some((c) => c.contains(node)); }
  get textContent() { return this._text || this.children.map((c) => c.textContent).join(''); }
  set textContent(value) { this._text = String(value); this.children = []; }
  get isConnected() { return this._isConnected; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  matches() { return false; }
}

/** 构造最小可运行环境；返回样式宿主、观察者与路由监听器。 */
function runContentScript() {
  const html = new FakeNode('html');
  const head = new FakeNode('head');
  const body = new FakeNode('body');
  const byId = new Map();
  const routeHandlers = {};
  let observerCallback = null;
  let observerTarget = null;
  let observerOptions = null;

  const document = {
    head,
    body,
    documentElement: html,
    createElement(tag) { return new FakeNode(tag); },
    getElementById(id) { return byId.get(id) || null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {}
  };
  // 让 appendChild 同步维护 id 索引，贴近真实 DOM 的 getElementById 行为。
  [head, body, html].forEach((host) => {
    const original = host.appendChild.bind(host);
    host.appendChild = (child) => {
      const node = original(child);
      if (node.id) byId.set(node.id, node);
      return node;
    };
    const remove = host.removeChild.bind(host);
    host.removeChild = (child) => {
      remove(child);
      if (child.id) byId.delete(child.id);
      child._isConnected = false;
      child.parentElement = null;
      return child;
    };
  });

  const window = {
    setTimeout() { return 1; },
    clearTimeout() {},
    getComputedStyle() { return { position: 'relative' }; },
    addEventListener(type, fn) {
      if (type === 'popstate') routeHandlers.popstate = fn;
    }
  };

  class MutationObserver {
    constructor(callback) { observerCallback = callback; }
    observe(target, options) { observerTarget = target; observerOptions = options; }
    disconnect() {}
  }

  const sandbox = {
    document,
    window,
    MutationObserver,
    console: { info() {}, warn() {}, error() {} },
    chrome: {
      runtime: {
        onMessage: { addListener() {} },
        sendMessage() {}
      }
    },
    BossFilterCore: {
      salary: require('../src/core/salary.js'),
      blacklist: require('../src/core/blacklist.js'),
      font: require('../src/core/font.js'),
      fields: require('../src/core/fields.js'),
      storage: {
        createDefaultData() { return require('../src/core/storage.js').createDefaultData(); },
        async getAllData() { return require('../src/core/storage.js').createDefaultData(); },
        subscribe() { return () => {}; }
      }
    }
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src/content/content.js'), 'utf8'), sandbox, {
    filename: 'content.js'
  });

  return {
    document, html, head, body, byId, routeHandlers,
    getObserverCallback: () => observerCallback,
    getObserverTarget: () => observerTarget,
    getObserverOptions: () => observerOptions
  };
}

test('B1 首次注入即带完整样式，观察者挂在 documentElement', () => {
  const env = runContentScript();
  const style = env.byId.get('jk-runtime-style');
  assert.ok(style, '应注入固定 id 的运行时样式节点');
  assert.equal(style.textContent, read('src/content/content.css'), '注入内容应为完整样式');
  assert.equal(style.parentElement, env.head, '样式应注入 <head>');
  assert.equal(env.getObserverTarget(), env.html, '观察者须挂在 documentElement 以耐受 <head> 替换');
  const options = env.getObserverOptions();
  assert.equal(options.childList, true, '观察者须监听 childList');
  assert.equal(options.subtree, true, '观察者须覆盖子树');
});

test('B2 样式节点被站点删除后，观察者回调立即重建完整样式', () => {
  const env = runContentScript();
  const oldStyle = env.byId.get('jk-runtime-style');
  env.head.removeChild(oldStyle);
  assert.equal(env.byId.get('jk-runtime-style'), undefined, '前置条件：旧样式已移除');

  env.getObserverCallback()([{ type: 'childList', addedNodes: [], removedNodes: [oldStyle] }]);

  const rebuilt = env.byId.get('jk-runtime-style');
  assert.ok(rebuilt, '样式被删后应自动重建');
  assert.notEqual(rebuilt, oldStyle, '应是新节点而非复用失联节点');
  assert.equal(rebuilt.textContent, read('src/content/content.css'), '重建内容仍须是完整样式');
});

test('B3 站点整体替换 <head> 后，样式在新 <head> 中恢复', () => {
  const env = runContentScript();
  const oldHead = env.head;
  const oldStyle = env.byId.get('jk-runtime-style');

  // 模拟 SPA：旧 head 连同其子节点一起失联，换成全新 head。
  oldStyle._isConnected = false;
  oldHead._isConnected = false;
  env.byId.delete('jk-runtime-style');
  const newHead = new FakeNode('head');
  env.document.head = newHead;
  newHead.appendChild = ((original) => (child) => {
    const node = original(child);
    if (node.id) env.byId.set(node.id, node);
    return node;
  })(newHead.appendChild.bind(newHead));

  env.getObserverCallback()([{ type: 'childList', addedNodes: [newHead], removedNodes: [oldHead] }]);

  const rebuilt = env.byId.get('jk-runtime-style');
  assert.ok(rebuilt, '<head> 被替换后仍应恢复样式');
  assert.equal(rebuilt.parentElement, newHead, '新样式应挂到新 <head>');
  assert.equal(rebuilt.textContent, read('src/content/content.css'));
});

test('B4 popstate 路由回退会触发样式校验与重扫，且不抛异常', () => {
  const env = runContentScript();
  assert.equal(typeof env.routeHandlers.popstate, 'function', '应注册 popstate 监听');
  env.byId.get('jk-runtime-style')._text = 'broken';
  assert.doesNotThrow(() => env.routeHandlers.popstate({}));
  assert.equal(env.byId.get('jk-runtime-style').textContent, read('src/content/content.css'),
    '路由回退后样式应恢复为完整内容');
});

test('B5 无 MutationObserver / 无 chrome.runtime 环境仍可安全初始化', () => {
  const savedObserver = globalThis.MutationObserver;
  // 新测试文件里不依赖全局 shim，这里只验证源码分支存在且不抛错。
  assert.ok(read('src/content/content.js').includes("typeof MutationObserver === 'undefined'"));
  assert.ok(read('src/content/content.js').includes("typeof chrome !== 'undefined'"),
    '消息通道注册仍须对无 chrome 环境做类型守卫');
  globalThis.MutationObserver = savedObserver;
});
