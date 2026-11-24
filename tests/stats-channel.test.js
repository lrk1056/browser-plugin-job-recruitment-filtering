'use strict';

/**
 * 「Popup 统计通道修复 + 移除薪资未识别」独立第二层专项验证（QA 严过关）。
 *
 * 核心原则：绝不 mock runtime.sendMessage 直接返回统计来"自证"通道可用。
 * 本文件一律 mock chrome.tabs.query / chrome.tabs.sendMessage 真实路径，
 * 并对 tab 的 url/title/favIconUrl 设置"读即抛错"的 getter，证明只读 id。
 *
 * 覆盖：
 *  A. 通道正确性（静态源码 + 运行时参数 + 权限边界 + manifest 权限）
 *  B. 数据渲染正确性（三类隐藏合计、salaryUnrecognized 不计入、全部兜底分支、lastError 双层消费）
 *  C. 文案全面移除「薪资未识别」（content 诊断字段保留）
 *  D. notifyContent 同构通道（调用点未删、运行时消息、无 tabs 安全返回）
 *  E. 零越界与保留项（mtime + 内容特征 + 运行时保留功能）
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const fontApi = require('../src/core/font.js');
const fieldsApi = require('../src/core/fields.js');
const blacklistApi = require('../src/core/blacklist.js');
const realStorage = require('../src/core/storage.js');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const mtime = (rel) => fs.statSync(path.join(ROOT, rel)).mtimeMs;
const clone = (o) => JSON.parse(JSON.stringify(o));
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function flush() { await tick(); await tick(); await tick(); }
const NATIVE_URL = globalThis.URL;

const POPUP_JS = 'src/popup/popup.js';
const POPUP_HTML = 'src/popup/popup.html';
const README = 'README.md';

/** 剥离 JS / 注释，避免注释里的说明文字干扰"真实代码"断言。 */
function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
}
function stripHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, '');
}

/** 取出具名函数的函数体，用于函数级静态断言。 */
function extractFunction(js, name) {
  const start = js.indexOf('function ' + name + '(');
  if (start < 0) return '';
  const open = js.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < js.length; i += 1) {
    if (js[i] === '{') depth += 1;
    else if (js[i] === '}') {
      depth -= 1;
      if (depth === 0) return js.slice(open, i + 1);
    }
  }
  return '';
}

// ===================== DOM shim =====================

class El {
  constructor(tag, id) {
    this.tagName = tag;
    this.id = id || '';
    this.innerHTML = '';
    this._text = '';
    this.hidden = false;
    this.value = '';
    this.checked = true;
    this.className = '';
    this.href = '';
    this.download = '';
    this.files = [];
    this.children = [];
    this.disabled = false;
    this._attrs = {};
    this._listeners = {};
    this._clickHook = null;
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
  removeEventListener() {}
  fire(type, event) { (this._listeners[type] || []).slice().forEach((fn) => fn(event || {})); }
  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null;
  }
  setAttribute(k, v) { this._attrs[k] = String(v); }
  removeAttribute(k) { delete this._attrs[k]; }
  appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; }
  focus() {}
  click() { if (this._clickHook) this._clickHook(); }
  closest() { return null; }
}

const pua = (n) => String.fromCharCode(fontApi.PUA_DIGIT_BASE + n);
const PUA_SALARY = pua(1) + pua(5) + '-' + pua(2) + pua(5) + 'K';

function fixtureData() {
  return {
    settings: { version: 1, minSalaryK: 20, enabled: true },
    companies: [
      { name: '字节跳动', reason: 'manual', createdAt: '2020-01-01T00:00:00.000Z' },
      { name: '<img src=x onerror=alert(1)>', reason: 'manual', createdAt: '2020-01-02T00:00:00.000Z' }
    ],
    jobs: [
      { key: 'job:pua', title: '岗位甲', company: 'A公司', location: '北京',
        salaryText: PUA_SALARY, reason: 'manual', createdAt: '2020-01-03T00:00:00.000Z' },
      { key: 'job:split', title: '中级java开发工程师15-25K', company: '北京·海淀区',
        location: '', salaryText: '', reason: 'manual', createdAt: '2020-01-04T00:00:00.000Z' },
      { key: 'job:xss', title: '<img src=x onerror=alert(2)>', company: 'B公司', location: '上海',
        salaryText: '20-50K', reason: 'manual', createdAt: '2020-01-05T00:00:00.000Z' }
    ],
    keywords: ['外包', '<img src=x onerror=alert(3)>']
  };
}

/**
 * 搭建 Popup 运行环境并真实执行 popup.js IIFE。
 * opts:
 *  - response: sendMessage 回调参数（默认 undefined，模拟无接收方）
 *  - tabs: query 回调的 tabs 数组（默认 [{id:101}]）
 *  - noTabsApi: 完全移除 chrome.tabs
 *  - queryThrows / sendThrows: 让对应 API 抛同步异常
 *  - lastError: 非 undefined 时模拟 chrome.runtime.lastError
 *  - data: storage 返回的数据
 */
function setupEnv(opts = {}) {
  const state = {
    response: opts.response,
    tabs: opts.tabs === undefined ? [{ id: 101 }] : opts.tabs,
    lastError: opts.lastError
  };
  const els = new Map();
  const domReady = [];
  const subscribeCbs = [];
  const blobs = new Map();
  const calls = {
    queryArgs: [], tabMessages: [], runtimeMessages: [], tabsCreate: [],
    lastErrorReads: 0, writes: [], removes: [], clears: [], imports: [], downloads: []
  };

  function el(id) {
    if (!els.has(id)) els.set(id, new El('div', id));
    return els.get(id);
  }
  el('tabCompany').setAttribute('data-tab', 'company');
  el('tabJob').setAttribute('data-tab', 'job');
  el('panelCompany').hidden = false;
  el('panelJob').hidden = true;

  globalThis.document = {
    body: new El('body'),
    getElementById: el,
    addEventListener(type, fn) { if (type === 'DOMContentLoaded') domReady.push(fn); },
    removeEventListener() {},
    createElement(tag) {
      const node = new El(tag);
      if (tag === 'a') node._clickHook = function () {
        calls.downloads.push({ filename: node.download, blob: blobs.get(node.href) });
      };
      return node;
    },
    querySelector() { return null; }
  };
  globalThis.window = {
    setTimeout() { return 1; },
    clearTimeout() {},
    open() { throw new Error('不应退化为 window.open'); }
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
        calls.runtimeMessages.push(clone(msg));
        if (typeof cb === 'function') cb({ ok: false });
      },
      // 用 getter 记录 lastError 是否被读取（"消费"的可观测证据）
      get lastError() {
        calls.lastErrorReads += 1;
        return state.lastError;
      }
    }
  };
  if (!opts.noTabsApi) {
    globalThis.chrome.tabs = {
      create(args) { calls.tabsCreate.push(clone(args)); },
      query(queryInfo, cb) {
        calls.queryArgs.push(clone(queryInfo));
        if (opts.queryThrows) throw new Error('query boom');
        cb(state.tabs);
      },
      sendMessage(tabId, message, cb) {
        calls.tabMessages.push({ tabId, message: clone(message), hasCallback: typeof cb === 'function' });
        if (opts.sendThrows) throw new Error('send boom');
        if (typeof cb === 'function') cb(state.response);
      }
    };
  }

  const data = opts.data === undefined ? fixtureData() : opts.data;
  const mockStorage = {
    createDefaultData() { return realStorage.createDefaultData(); },
    async getAllData() { return clone(data); },
    subscribe(fn) { subscribeCbs.push(fn); return () => {}; },
    async setSettings() { calls.writes.push('setSettings'); },
    async addJob() { calls.writes.push('addJob'); },
    async removeJob(key) { calls.writes.push('removeJob'); calls.removes.push(key); },
    async clearJobs() { calls.writes.push('clearJobs'); calls.clears.push('jobs'); },
    async importBackup(payload) { calls.writes.push('importBackup'); calls.imports.push(clone(payload)); },
    buildCompanyBackup(d) { return realStorage.buildCompanyBackup(d); },
    buildJobBackup(d) { return realStorage.buildJobBackup(d); }
  };
  globalThis.BossFilterCore = {
    font: fontApi, fields: fieldsApi, blacklist: blacklistApi, storage: mockStorage
  };

  delete require.cache[require.resolve(path.join(ROOT, POPUP_JS))];
  require(path.join(ROOT, POPUP_JS));
  domReady.forEach((fn) => fn());

  return {
    el, calls, state,
    click(id) { el(id).fire('click'); },
    change(id) { el(id).fire('change', { target: el(id) }); },
    refresh() { subscribeCbs.forEach((fn) => fn()); },
    statsSent() { return calls.tabMessages.filter((c) => c.message.type === 'BOSS_FILTER_STATS'); },
    refreshSent() { return calls.tabMessages.filter((c) => c.message.type === 'BOSS_FILTER_REFRESH'); }
  };
}

const GOOD_RESPONSE = {
  ok: true,
  stats: {
    scanned: 12, hiddenBySalary: 3, hiddenByBlacklist: 4,
    hiddenByKeyword: 2, salaryUnrecognized: 1
  }
};

// ===================== A. 通道正确性 =====================

test('A1 静态：loadStats/notifyContent 均走 tabs.query+tabs.sendMessage，全文件零 runtime.sendMessage', () => {
  const js = stripComments(read(POPUP_JS));
  assert.ok(!js.includes('chrome.runtime.sendMessage'),
    'popup.js 真实代码不得再用 chrome.runtime.sendMessage（发不到 content script）');

  // 查询统一收敛到 queryActiveTab 安全包装；两个业务函数只负责发消息。
  const helper = extractFunction(js, 'queryActiveTab');
  assert.ok(helper, '应存在 queryActiveTab 安全包装');
  assert.ok(helper.includes('chrome.tabs.query'), '包装必须调用 chrome.tabs.query');
  assert.ok(helper.includes('{ active: true, currentWindow: true }'), '包装必须只查当前窗口活动 tab');
  assert.ok(helper.includes('Array.isArray(tabs)'), '包装必须归一化空/非法 tabs');
  assert.ok(helper.includes('chrome.runtime.lastError'), '包装必须消费 chrome.runtime.lastError');

  const cases = [
    ['loadStats', 'BOSS_FILTER_STATS'],
    ['notifyContent', 'BOSS_FILTER_REFRESH']
  ];
  cases.forEach(([fn, type]) => {
    const body = extractFunction(js, fn);
    assert.ok(body, `未找到函数 ${fn}`);
    assert.ok(body.includes('queryActiveTab('), `${fn} 必须走安全查询包装`);
    assert.ok(body.includes('chrome.tabs.sendMessage'), `${fn} 必须调用 chrome.tabs.sendMessage`);
    assert.ok(body.includes("type: '" + type + "'"), `${fn} 消息 type 必须为 ${type}`);
    assert.ok(body.includes('tab.id'), `${fn} 必须以 tab.id 为目标`);
    assert.ok(!body.includes('tabs[0].id'), `${fn} 不得直接裸读 tabs[0].id`);
    assert.ok(!body.includes('chrome.runtime.sendMessage'), `${fn} 不得走 runtime.sendMessage`);
    ['.url', '.title', '.favIconUrl'].forEach((field) => {
      assert.ok(!body.includes(field), `${fn} 不得读取 tab${field}（需要 tabs 权限）`);
    });
    assert.ok(body.includes('chrome.runtime.lastError'), `${fn} 必须消费 chrome.runtime.lastError`);
  });
});

test('A2 运行时：tabs.query 参数精确，tabs.sendMessage 第一参为 tab.id、第二参 type 正确，runtime 通道零调用', async () => {
  const env = setupEnv({ response: GOOD_RESPONSE });
  await flush();
  assert.ok(env.calls.queryArgs.length >= 1, '应调用 chrome.tabs.query');
  assert.deepEqual(env.calls.queryArgs[0], { active: true, currentWindow: true });
  const sent = env.statsSent();
  assert.equal(sent.length, 1, '初始化应且仅应发一次 BOSS_FILTER_STATS');
  assert.equal(sent[0].tabId, 101, '第一参必须是当前活动 tab 的 id');
  assert.deepEqual(sent[0].message, { type: 'BOSS_FILTER_STATS' });
  assert.equal(sent[0].hasCallback, true, '必须提供回调消费响应与 lastError');
  assert.deepEqual(env.calls.runtimeMessages, [], '统计请求绝不能走 chrome.runtime.sendMessage');
});

test('A3 权限边界：tab 的 url/title/favIconUrl 读即抛错，loadStats 仍能完成（证明无需 tabs 权限）', async () => {
  const tab = { id: 777 };
  ['url', 'title', 'favIconUrl'].forEach((field) => {
    Object.defineProperty(tab, field, {
      enumerable: true,
      get() { throw new Error('FORBIDDEN_READ_' + field); }
    });
  });
  const env = setupEnv({
    tabs: [tab],
    response: { ok: true, stats: { scanned: 5, hiddenBySalary: 1, hiddenByBlacklist: 1, hiddenByKeyword: 1 } }
  });
  await flush();
  assert.equal(env.el('scanStats').textContent, '本次已扫描 5 / 隐藏 3', '只读 id 也应正常渲染');
  assert.equal(env.statsSent()[0].tabId, 777, '发送目标为 tab.id');
  assert.equal(env.el('keywordHitStats').textContent, '关键词命中 1 条');
});

test('A4 manifest：permissions 严格 ["storage"]，无 tabs/background/host/网络与卸载 API', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.deepEqual(manifest.permissions, ['storage'], '权限必须严格只有 storage');
  ['background', 'host_permissions', 'optional_permissions', 'optional_host_permissions']
    .forEach((k) => assert.ok(!(k in manifest), `manifest 不得含 ${k}`));
  const raw = read('manifest.json');
  ['"tabs"', '<all_urls>', 'webRequest', 'scripting', 'downloads', 'management']
    .forEach((needle) => assert.ok(!raw.includes(needle), `manifest 不得出现 ${needle}`));
  const js = stripComments(read(POPUP_JS));
  ['chrome.management', 'setUninstallURL', 'fetch(', 'XMLHttpRequest', 'chrome.webRequest']
    .forEach((needle) => assert.ok(!js.includes(needle), `popup.js 不得出现越权 API ${needle}`));
});

// ===================== B. 数据渲染正确性 =====================

test('B1 响应渲染：三类隐藏合计 3+4+2=9，salaryUnrecognized 不计入也不外显，关键词命中仍显示', async () => {
  const env = setupEnv({ response: GOOD_RESPONSE });
  await flush();
  const scan = env.el('scanStats').textContent;
  assert.equal(scan, '本次已扫描 12 / 隐藏 9', '隐藏数 = salary+blacklist+keyword，不含 salaryUnrecognized');
  assert.ok(!scan.includes('薪资未识别') && !scan.includes('未识别'), '统计行不得外显薪资未识别');
  assert.equal(env.el('keywordHitStats').textContent, '关键词命中 2 条', '关键词命中必须保留');
});

test('B2 隐藏数三类分别计入：单独 keyword / 单独 salary / 全零', async () => {
  const scenarios = [
    [{ scanned: 30, hiddenBySalary: 0, hiddenByBlacklist: 0, hiddenByKeyword: 7, salaryUnrecognized: 99 },
      '本次已扫描 30 / 隐藏 7', '关键词命中 7 条'],
    [{ scanned: 8, hiddenBySalary: 2, hiddenByBlacklist: 0, hiddenByKeyword: 0, salaryUnrecognized: 50 },
      '本次已扫描 8 / 隐藏 2', '关键词命中 0 条'],
    [{ scanned: 1, hiddenBySalary: 0, hiddenByBlacklist: 0, hiddenByKeyword: 0, salaryUnrecognized: 3 },
      '本次已扫描 1 / 隐藏 0', '关键词命中 0 条']
  ];
  for (const [stats, expectedScan, expectedKeyword] of scenarios) {
    const env = setupEnv({ response: { ok: true, stats } });
    await flush();
    assert.equal(env.el('scanStats').textContent, expectedScan);
    assert.equal(env.el('keywordHitStats').textContent, expectedKeyword);
  }
});

test('B3 全部兜底分支文案逐字正确，且 keywordHitStats 归零不残留', async () => {
  const forbiddenTab = [{ id: null }];
  const cases = [
    [{ response: undefined }, '本次已扫描 0 / 隐藏 0（请在职位列表页打开）', '无响应'],
    [{ response: { ok: false }, tabs: [{ id: 101 }] }, '本次已扫描 0 / 隐藏 0（请在职位列表页打开）', 'ok=false'],
    [{ response: GOOD_RESPONSE, tabs: [] }, '本次已扫描 0 / 隐藏 0（请在职位列表页打开）', 'tabs 空数组'],
    [{ response: GOOD_RESPONSE, tabs: forbiddenTab }, '本次已扫描 0 / 隐藏 0（请在职位列表页打开）', 'tab.id 为 null'],
    [{ response: GOOD_RESPONSE, noTabsApi: true }, '本次统计暂不可用（当前环境不支持消息通道）', '无 tabs API'],
    [{ response: GOOD_RESPONSE, sendThrows: true }, '本次统计暂不可用（请在职位列表页打开 Popup）', 'sendMessage 抛异常'],
    [{ response: GOOD_RESPONSE, queryThrows: true }, '本次统计暂不可用（请在职位列表页打开 Popup）', 'query 抛异常']
  ];
  for (const [opts, expected, name] of cases) {
    const env = setupEnv(opts);
    await flush();
    assert.equal(env.el('scanStats').textContent, expected, `${name} 兜底文案不符`);
    assert.equal(env.el('keywordHitStats').textContent, '关键词命中 0 条', `${name} 时关键词命中应归零`);
  }
});

test('B4 由有数据刷新为无数据时，旧统计与关键词命中均清零（无残留）', async () => {
  const env = setupEnv({ response: GOOD_RESPONSE });
  await flush();
  assert.equal(env.el('scanStats').textContent, '本次已扫描 12 / 隐藏 9');
  assert.equal(env.el('keywordHitStats').textContent, '关键词命中 2 条');
  env.state.response = undefined;
  env.refresh();
  await flush();
  assert.equal(env.el('scanStats').textContent, '本次已扫描 0 / 隐藏 0（请在职位列表页打开）');
  assert.equal(env.el('keywordHitStats').textContent, '关键词命中 0 条', '旧关键词命中不得残留');
});

test('B5 lastError 双层消费：成功路径读 2 次、无 tab 路径读 1 次，且设值时无告警无抛错', async () => {
  const err = new Error('no receiver');
  const okEnv = setupEnv({ response: GOOD_RESPONSE, lastError: err });
  await flush();
  assert.equal(okEnv.calls.lastErrorReads, 2, 'query 回调与 sendMessage 回调各消费一次 lastError');
  assert.equal(okEnv.el('scanStats').textContent, '本次已扫描 12 / 隐藏 9');

  const noTabEnv = setupEnv({ response: GOOD_RESPONSE, tabs: [], lastError: err });
  await flush();
  assert.equal(noTabEnv.calls.lastErrorReads, 1, '无 tab 时至少消费 query 层 lastError');
  assert.equal(noTabEnv.el('scanStats').textContent, '本次已扫描 0 / 隐藏 0（请在职位列表页打开）');
});

// ===================== C. 文案移除 =====================

test('C1 popup.js / popup.html / README 剥注释后「薪资未识别」零命中，初始文案逐字正确', () => {
  [POPUP_JS, README].forEach((rel) => {
    const code = stripComments(read(rel));
    assert.equal((code.match(/薪资未识别/g) || []).length, 0, `${rel} 仍残留「薪资未识别」`);
  });
  const html = stripHtmlComments(read(POPUP_HTML));
  assert.equal((html.match(/薪资未识别/g) || []).length, 0, `${POPUP_HTML} 仍残留「薪资未识别」`);
  assert.ok(html.includes('id="scanStats" class="scan-stats">本次已扫描 0 / 隐藏 0（请在职位列表页打开）</span>'),
    'popup.html 初始统计文案必须逐字为「本次已扫描 0 / 隐藏 0（请在职位列表页打开）」');
});

test('C2 README 第 5 节与实现说明保留：N/M 文案 + tabs.sendMessage 机制 + 风控/PUA/字段拆分', () => {
  const readme = read(README);
  assert.ok(readme.includes('本次已扫描 N / 隐藏 M'), 'README 第 5 节应描述新文案');
  assert.ok(readme.includes('chrome.tabs.sendMessage'), 'README 应说明 tabs.sendMessage 机制');
  assert.ok(readme.includes('runtime.sendMessage'), 'README 应保留为何不能用 runtime.sendMessage 的说明');
  ['风控', 'PUA', '字段拆分'].forEach((k) => assert.ok(readme.includes(k), `README 应保留「${k}」说明`));
});

test('C3 content 侧诊断字段与 [jk] scan 日志保留未动（零误删）', () => {
  const content = stripComments(read('src/content/content.js'));
  ['salaryUnrecognized', 'data-jk-reason', '[jk] scan'].forEach((needle) => {
    assert.ok(content.includes(needle), `content.js 必须保留 ${needle}`);
  });
});

// ===================== D. notifyContent 通道 =====================

test('D1 静态：设置/清空/删除/导入 5 处 notifyContent 调用点全部保留', () => {
  const js = stripComments(read(POPUP_JS));
  const hits = (js.match(/notifyContent\(\);/g) || []).length;
  assert.ok(hits >= 5, `notifyContent 调用点应至少 5 处，实际 ${hits}`);
});

test('D2 运行时：改设置触发 tabs.sendMessage(BOSS_FILTER_REFRESH)，目标为 tab.id，两层消费 lastError', async () => {
  const env = setupEnv({ response: { ok: false }, lastError: new Error('no receiver') });
  await flush();
  const beforeReads = env.calls.lastErrorReads;
  env.change('toggleEnabled');
  await flush();
  const refreshMsgs = env.refreshSent();
  assert.equal(refreshMsgs.length, 1, '设置变更应触发一次 BOSS_FILTER_REFRESH');
  assert.equal(refreshMsgs[0].tabId, 101, '刷新通知目标必须是 tab.id');
  assert.deepEqual(refreshMsgs[0].message, { type: 'BOSS_FILTER_REFRESH' });
  assert.ok(env.calls.lastErrorReads >= beforeReads + 2, 'notifyContent 的 query/send 两层都应消费 lastError');
  assert.deepEqual(env.calls.runtimeMessages, [], '刷新通知不得走 runtime.sendMessage');
});

test('D3 无 tabs API 时 notifyContent 安全返回不抛错，设置保存与状态回显照常', async () => {
  const env = setupEnv({ noTabsApi: true });
  await flush();
  assert.equal(env.el('scanStats').textContent, '本次统计暂不可用（当前环境不支持消息通道）');
  let threw = null;
  try {
    env.change('toggleEnabled');
    await flush();
  } catch (e) { threw = e; }
  assert.equal(threw, null, '无 tabs API 时改设置不得抛错');
  assert.ok(env.calls.writes.includes('setSettings'), '设置仍应正常保存');
  assert.ok(env.el('statusBar').textContent.includes('已开启过滤'), '状态回显照常');
  assert.equal(env.refreshSent().length, 0, '无 tabs API 时不应发出刷新消息');
});

test('D4 无活动 tab 时 notifyContent 不误发（query 有结果但数组空）', async () => {
  const env = setupEnv({ tabs: [], response: { ok: false } });
  await flush();
  env.change('toggleEnabled');
  await flush();
  assert.equal(env.refreshSent().length, 0, '无 tab 时不得调用 tabs.sendMessage');
});

// ===================== E. 零越界与保留项 =====================

test('E1 零越界：方案 B 仅改 content 按钮文案/样式，统计通道与权限红线能力完好', () => {
  /*
   * mtime 时间戳代理断言已失效：方案 B 需求明确要求改 content.js/content.css，
   * 旧断言「content mtime 早于本轮改动」会把本轮被明确要求的文件误判为越权。
   * 改用内容特征证明统计通道、诊断字段、权限红线未被布局改动破坏。
   */
  ['manifest.json',
    'src/core/font.js', 'src/core/salary.js', 'src/core/fields.js',
    'src/core/blacklist.js', 'src/core/storage.js',
    'src/content/content.js', 'src/content/content.css',
    'src/manage/manage.html', 'src/manage/manage.js', 'src/manage/manage.css']
    .forEach((rel) => assert.ok(read(rel).length > 100, `${rel} 应存在且可读`));

  // 统计通道与诊断字段在 content.js 中仍完好。
  const contentJs = stripComments(read('src/content/content.js'));
  assert.ok(contentJs.includes("message.type === 'BOSS_FILTER_STATS'"), '统计消息处理不得丢失');
  assert.ok(/chrome\.tabs\.sendMessage/.test(read(POPUP_JS)), 'Popup 统计仍走 tabs.sendMessage');
  assert.ok(contentJs.includes('hiddenByKeyword'), '关键词诊断字段应保留');
  assert.deepEqual(JSON.parse(read('manifest.json')).permissions, ['storage'], '权限仍仅 storage');
});

test('E2 保留项运行时：双 Tab 零写、两类黑名单展示、删除/清空/导出、设置、PUA/字段拆分/XSS、管理页入口', async () => {
  const env = setupEnv({ response: { ok: false } });
  await flush();

  // 两类黑名单全量展示 + 计数
  assert.equal(env.el('companyCount').textContent, '2');
  assert.equal(env.el('jobCount').textContent, '3');
  assert.ok(env.el('companyList').innerHTML.includes('字节跳动'));
  assert.ok(env.el('jobList').innerHTML.includes('岗位甲'));

  // PUA 解码 + 字段拆分
  assert.ok(env.el('jobList').innerHTML.includes('15-25K'), 'PUA 薪资应解码');
  assert.ok(!env.el('jobList').innerHTML.includes(PUA_SALARY), '不得残留 PUA 码点');
  assert.ok(env.el('jobList').innerHTML.includes('屏蔽时薪资：15-25K'), '拆出的薪资应展示');
  assert.ok(env.el('jobList').innerHTML.includes('海淀区'), '回填的地点应展示');
  assert.ok(env.el('jobList').innerHTML.includes('中级java开发工程师'), '拆分后标题保留');

  // XSS 转义（公司 / 岗位 / 关键词）
  assert.ok(env.el('companyList').innerHTML.includes('&lt;img'));
  assert.ok(env.el('jobList').innerHTML.includes('&lt;img'));
  assert.ok(!env.el('jobList').innerHTML.includes('<img'));
  assert.ok(env.el('keywordTags').innerHTML.includes('&lt;img'));
  assert.ok(env.el('keywordTags').innerHTML.includes('外包'));

  // 双 Tab 切换零写 storage
  const writesBefore = env.calls.writes.slice();
  env.click('tabJob');
  assert.equal(env.el('panelJob').hidden, false);
  assert.equal(env.el('panelCompany').hidden, true);
  assert.equal(env.el('tabJob').getAttribute('aria-selected'), 'true');
  env.click('tabCompany');
  assert.equal(env.el('panelCompany').hidden, false);
  assert.deepEqual(env.calls.writes, writesBefore, 'Tab 切换不得写 storage');

  // 岗位删除（用存储原值 key）+ 二次确认清空
  const btn = new El();
  btn.setAttribute('data-remove-job', 'job:pua');
  const fakeTarget = { closest(sel) { return sel.includes('data-remove-job') ? btn : null; } };
  env.el('jobList').fire('click', { target: fakeTarget });
  await flush();
  assert.deepEqual(env.calls.removes, ['job:pua'], '删除键必须为存储原值');
  env.click('jobClearBtn');
  env.click('jobClearBtn');
  await flush();
  assert.deepEqual(env.calls.clears, ['jobs'], '二次确认清空岗位仍工作');

  // 两类导出
  env.click('exportCompanies');
  env.click('exportJobs');
  assert.deepEqual(env.calls.downloads.map((d) => d.filename), ['companies.json', 'jobs.json']);

  // 设置仍可保存
  env.el('minSalaryInput').value = '30';
  env.change('minSalaryInput');
  await flush();
  assert.ok(env.calls.writes.includes('setSettings'), '薪资门槛设置仍可保存');

  // openManagePage 仍用 tabs.create 指向 manage.html
  env.click('openManageBtn');
  assert.equal(env.calls.tabsCreate.length, 1, '应通过 chrome.tabs.create 打开管理页');
  assert.ok(env.calls.tabsCreate[0].url.includes('manage.html'));

  // 脚本顺序（静态）
  const html = read(POPUP_HTML);
  const order = ['font.js', 'salary.js', 'fields.js', 'blacklist.js', 'storage.js', 'popup.js']
    .map((f) => html.indexOf(f));
  assert.ok(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])),
    '脚本顺序必须为 font → salary → fields → blacklist → storage → popup');
});
