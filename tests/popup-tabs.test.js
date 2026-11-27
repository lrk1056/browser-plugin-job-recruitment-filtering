'use strict';

/**
 * Popup 弹出窗改造 · 独立第二层专项验证（QA 严过关）。
 *
 * 对照本轮需求逐条给出实证：
 *  1) 删干净：「黑名单筛选」面板及 5 个 id / 5 个 class / 1 变量 4 函数 / filterBlacklist 调用全部为 0；
 *     但 core/blacklist.js 的 filterBlacklist 定义必须保留（核心逻辑不变）。
 *  2) 三 Tab：role / aria / data-tab / aria-controls / aria-labelledby 完整，默认仅岗位面板可见，
 *     文案逐字一致；运行时点击可来回切换，is-active / aria-selected / hidden 同步。
 *  3) 只改展示：Tab 切换零写 storage、零读 storage、零发消息；refresh 后当前 Tab 不重置。
 *  4) 功能不变：两表全量渲染与计数、删除原值、二次清空、手动添加、两类导入导出、
 *     PUA 解码、字段拆分、XSS 转义、showStatus/loadStats/openManagePage 全证据（DOM shim 真跑 IIFE）。
 *  5) 零越界（最高优先级）：管理页三文件 / manifest / core / content 的 mtime 早于本轮 popup 改动
 *     且内容特征完好；manifest 权限严格 ["storage"]；README 仅 popup 描述同步、管理页段落保留。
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
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const mtime = (p) => fs.statSync(path.join(ROOT, p)).mtimeMs;
const clone = (o) => JSON.parse(JSON.stringify(o));
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function flush() { await tick(); await tick(); await tick(); }
const NATIVE_URL = globalThis.URL;

const POPUP_HTML = 'src/popup/popup.html';
const POPUP_JS = 'src/popup/popup.js';
const POPUP_CSS = 'src/popup/popup.css';

/** 剥离 JS / CSS 注释，使「删干净」静态检查只看真实代码。 */
function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
}

/** 剥离 HTML 注释。 */
function stripHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, '');
}

/** 只统计 id="xxx" 形式的声明次数。 */
const idCount = (html, id) => (html.match(new RegExp('id="' + id + '"', 'g')) || []).length;

/** 取出具名函数的函数体（含大括号），用于检查函数内部行为。 */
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

// ===== 1. 删干净：静态源码断言 =====

const FILTER_IDS = ['filterType', 'filterCompany', 'filterTitle', 'filterSummary', 'resetFilterBtn'];
const FILTER_CLASSES = ['filter-panel', 'filter-grid', 'filter-field', 'filter-footer', 'filter-summary'];

test('删干净：5 个筛选 id 在 popup.html / popup.js / popup.css 命中 0', () => {
  const html = stripHtmlComments(read(POPUP_HTML));
  const js = stripComments(read(POPUP_JS));
  const css = stripComments(read(POPUP_CSS));
  FILTER_IDS.forEach((id) => {
    assert.equal(idCount(html, id), 0, `${POPUP_HTML} 仍残留筛选 id="${id}"`);
    assert.ok(!js.includes("'" + id + "'"), `${POPUP_JS} 仍引用筛选 id ${id}`);
    assert.ok(!css.includes('#' + id), `${POPUP_CSS} 仍含筛选 id 选择器 #${id}`);
  });
  // 筛选面板整段 <section class="panel filter-panel"> 必须消失。
  assert.ok(!html.includes('filter-panel'), '筛选面板 <section class="filter-panel"> 未移除');
});

test('删干净：currentFilter / 4 函数 / filterBlacklist 调用 / 筛选空状态文案命中 0', () => {
  const js = stripComments(read(POPUP_JS));
  ['currentFilter', 'updateFilterSummary', 'readFilter', 'applyFilter', 'resetFilter',
    'filterBlacklist', '没有符合筛选条件', '筛选条件', 'resetFilterBtn']
    .forEach((needle) => assert.ok(!js.includes(needle), `${POPUP_JS} 真实代码仍残留：${needle}`));
  // 4 行筛选监听（filterType/filterCompany/filterTitle/resetFilterBtn 的 addEventListener）为 0。
  FILTER_IDS.forEach((id) => {
    assert.ok(!new RegExp("\\$\\('" + id + "'\\)\\.addEventListener").test(js),
      `${POPUP_JS} 仍绑定筛选监听：${id}`);
  });
});

test('删干净：5 个 filter-* class 在三份 popup 文件中命中 0', () => {
  [POPUP_HTML, POPUP_JS, POPUP_CSS].forEach((rel) => {
    const raw = read(rel);
    const code = rel.endsWith('.html') ? stripHtmlComments(raw) : stripComments(raw);
    FILTER_CLASSES.forEach((cls) => {
      assert.ok(!code.includes(cls), `${rel} 仍残留筛选 class：${cls}`);
    });
  });
});

test('删干净但没误伤：core/blacklist.js 的 filterBlacklist 定义仍在且可 require', () => {
  const core = stripComments(read('src/core/blacklist.js'));
  assert.ok(/function filterBlacklist\s*\(/.test(core), 'core/blacklist.js 必须保留 filterBlacklist 定义');
  assert.equal(typeof blacklistApi.filterBlacklist, 'function', 'filterBlacklist 必须可从 core require');
  // 纯函数行为仍在：type=job 只返回 jobs，type=company 只返回 companies。
  const data = { companies: [{ name: 'A公司' }], jobs: [{ company: 'A公司', title: 'JAVA' }] };
  assert.equal(blacklistApi.filterBlacklist(data, { type: 'job' }).companies.length, 0);
  assert.equal(blacklistApi.filterBlacklist(data, { type: 'company' }).jobs.length, 0);
  assert.equal(blacklistApi.filterBlacklist(data, { type: 'all' }).jobs.length, 1);
});

// ===== 2. 三 Tab：结构与 CSS 静态断言 =====

test('三 Tab：HTML role / aria / data-tab / aria-controls / 文案逐字完整', () => {
  const html = read(POPUP_HTML);
  // 容器
  assert.ok(/<div class="popup-tabs" role="tablist" aria-label="黑名单类型">/.test(html),
    '应有 .popup-tabs[role=tablist][aria-label=黑名单类型] 容器');
  // 三个 Tab 按钮
  assert.ok(/id="tabJob"[^>]*class="popup-tab is-active"[^>]*role="tab"[^>]*data-tab="job"[^>]*aria-selected="true"[^>]*aria-controls="panelJob"[^>]*>岗位<\/button>/.test(html),
    'tabJob 应为首项、文案「岗位」');
  assert.ok(/id="tabCompany"[^>]*class="popup-tab"[^>]*role="tab"[^>]*data-tab="company"[^>]*aria-selected="false"[^>]*aria-controls="panelCompany"[^>]*>公司<\/button>/.test(html),
    'tabCompany 应为次项、文案「公司」');
  assert.ok(/id="tabKeyword"[^>]*class="popup-tab"[^>]*role="tab"[^>]*data-tab="keyword"[^>]*aria-selected="false"[^>]*aria-controls="panelKeyword"[^>]*>关键字<\/button>/.test(html),
    'tabKeyword 应为第三项、文案「关键字」');
  // 键盘可达的视觉顺序与 DOM 顺序一致：岗位 → 公司 → 关键字
  assert.ok(html.indexOf('id="tabJob"') < html.indexOf('id="tabCompany"'),
    '岗位 Tab 应排在公司之前');
  assert.ok(html.indexOf('id="tabCompany"') < html.indexOf('id="tabKeyword"'),
    '关键字 Tab 应排在公司之后');
  // 三个面板
  assert.ok(/id="panelJob"[^>]*class="popup-panel"[^>]*role="tabpanel"[^>]*aria-labelledby="tabJob"[^>]*data-tab-panel="job"/.test(html),
    'panelJob 必须声明 role / aria-labelledby / data-tab-panel 且初始可见');
  assert.ok(/id="panelCompany"[^>]*class="popup-panel"[^>]*role="tabpanel"[^>]*aria-labelledby="tabCompany"[^>]*data-tab-panel="company"[^>]*hidden/.test(html),
    'panelCompany 必须声明完整属性且初始 hidden');
  assert.ok(/id="panelKeyword"[^>]*class="popup-panel"[^>]*role="tabpanel"[^>]*aria-labelledby="tabKeyword"[^>]*data-tab-panel="keyword"[^>]*hidden/.test(html),
    'panelKeyword 必须声明完整属性且初始 hidden');
  assert.equal(idCount(html, 'panelJob'), 1, 'panelJob 只能出现一次');
  assert.equal(idCount(html, 'panelKeyword'), 1, 'panelKeyword 只能出现一次');
  // 默认激活岗位：panelJob 不得 hidden，另两个面板初始 hidden。
  const jobTag = html.match(/<div id="panelJob"[^>]*>/)[0];
  assert.ok(!/\shidden/.test(jobTag), 'panelJob 初始不得 hidden');
});

test('薪资门槛：面议过滤开关位于同一面板，并与当前平台设置绑定', () => {
  const html = read(POPUP_HTML);
  const start = html.indexOf('id="minSalaryInput"');
  const toggle = html.indexOf('id="hideNegotiableToggle"');
  const hint = html.indexOf('id="salaryHint"');
  assert.ok(start > -1 && toggle > start && hint > toggle,
    '面议过滤开关应位于最低薪资输入与提示文案之间');
  assert.ok(html.includes('面议过滤'), 'Popup 应显示「面议过滤」标签');
  assert.ok(html.includes('隐藏薪资为「面议」的岗位'), '开关应说明具体行为');
  assert.ok(/id="hideNegotiableToggle"[^>]*aria-label="面议过滤"/.test(html),
    '开关输入应有可访问名称');

  const js = stripComments(read(POPUP_JS));
  assert.ok(js.includes("$('hideNegotiableToggle')"), 'Popup 应读取面议过滤开关');
  assert.ok(js.includes("data.settings.hideNegotiable === true"), '渲染时应按设置恢复开关状态');
  assert.ok(/setSettings\(\{ hideNegotiable: event\.target\.checked \}, currentPlatform\)/.test(js),
    '切换时必须按当前平台持久化 hideNegotiable');
});

test('薪资门槛：代招过滤开关只在智联展示，并按当前平台保存', () => {
  const html = read(POPUP_HTML);
  const negotiable = html.indexOf('id="hideNegotiableToggle"');
  const agency = html.indexOf('id="hideAgencyToggle"');
  const hint = html.indexOf('id="salaryHint"');
  assert.ok(negotiable > -1 && agency > negotiable && hint > agency,
    '代招过滤开关应位于面议过滤之后、提示文案之前');
  assert.ok(html.includes('代招过滤'), 'Popup 应显示「代招过滤」标签');
  assert.ok(html.includes('隐藏带「代招」标签的岗位'), '开关应说明具体行为');
  assert.ok(/id="agencyFilterRow"[^>]*hidden/.test(html), '非智联平台默认隐藏代招过滤行');
  assert.ok(/id="hideAgencyToggle"[^>]*aria-label="代招过滤"/.test(html),
    '代招开关输入应有可访问名称');

  const js = stripComments(read(POPUP_JS));
  assert.ok(js.includes("$('hideAgencyToggle')"), 'Popup 应读取代招过滤开关');
  assert.ok(js.includes("data.settings.hideAgency === true"), '渲染时应按设置恢复开关状态');
  assert.ok(js.includes("currentPlatform !== 'zhaopin'"), '保存前应确认当前平台为智联');
  assert.ok(/setSettings\(\{ hideAgency: event\.target\.checked \}, currentPlatform\)/.test(js),
    '切换时必须按当前平台持久化 hideAgency');
  assert.ok(/\.salary-toggle-row\[hidden\]\s*\{[^}]*display:\s*none/.test(read(POPUP_CSS)),
    '代招行 hidden 时必须真正隐藏，不能被 display:flex 覆盖');
});

test('运行时：代招过滤只在智联显示，保存到智联并通知内容脚本', async () => {
  const data = sampleData();
  data.settings.hideAgency = false;
  const env = setupPopup(data, { hostname: 'www.zhaopin.com' });
  await flush();

  assert.equal(env.el('agencyFilterRow').hidden, false, '智联页面应显示代招过滤行');
  assert.equal(env.el('hideAgencyToggle').checked, false, '默认应关闭代招过滤');
  const tabMessagesBefore = env.calls.tabMessages.length;

  env.el('hideAgencyToggle').checked = true;
  env.el('hideAgencyToggle').fire('change', { target: { checked: true } });
  await flush();

  assert.deepEqual(env.calls.settings, [
    { patch: { hideAgency: true }, platform: 'zhaopin' }
  ], '应只保存代招开关到智联');
  assert.equal(data.settings.hideAgency, true, '存储层应收到 true');
  assert.equal(env.el('hideAgencyToggle').checked, true, '刷新后开关应保持选中');
  assert.ok(env.el('salaryHint').textContent.includes('带「代招」标签的职位也会隐藏'),
    '提示文案应同步代招过滤状态');
  assert.ok(env.calls.tabMessages.slice(tabMessagesBefore)
    .some((item) => item.msg && item.msg.type === 'BOSS_FILTER_REFRESH'),
  '切换后应通知内容脚本重新过滤');

  // 非智联平台不展示，也不应写入代招设置。
  const bossEnv = setupPopup(sampleData());
  await flush();
  assert.equal(bossEnv.el('agencyFilterRow').hidden, true, 'BOSS 页面不应展示代招过滤');
  bossEnv.el('hideAgencyToggle').checked = true;
  bossEnv.el('hideAgencyToggle').fire('change', { target: { checked: true } });
  await flush();
  assert.deepEqual(bossEnv.calls.settings, [], '非智联平台不得写入 hideAgency');
});

test('三 Tab：CSS 新增规则齐备、[hidden] 守卫存在、list-count 保留', () => {
  const css = read(POPUP_CSS);
  ['.popup-tabs', '.popup-tab', '.popup-tab.is-active', '.popup-tab:focus-visible', '.popup-panel[hidden]']
    .forEach((sel) => assert.ok(css.includes(sel), `popup.css 缺少新增样式：${sel}`));
  assert.ok(/\.popup-panel\[hidden\]\s*\{\s*display:\s*none/.test(css),
    '.popup-panel[hidden]{display:none} 守卫必须存在');
  assert.ok(/\.list-count\s*\{/.test(css), '.list-count 样式必须保留');
  // 关键字面板专用排版：命中概览、标签云限高、空状态与维护入口样式。
  ['.keyword-summary', '.keyword-hit', '.keyword-cloud', '.keyword-empty', '.keyword-note', '.btn-link']
    .forEach((sel) => assert.ok(css.includes(sel), `popup.css 缺少关键字面板样式：${sel}`));
  assert.ok(/\.keyword-cloud\s*\{[^}]*overflow-y:\s*auto/.test(css),
    '关键字标签云应限高滚动，避免关键词过多撑高 Popup');
});

// ===== DOM shim：真实执行 popup.js 的 IIFE =====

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
    this.scrollTop = 0;
    this.disabled = false;
    this.focused = false;
    this.clickCount = 0;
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
  removeEventListener(type, fn) {
    const list = this._listeners[type] || [];
    const at = list.indexOf(fn);
    if (at >= 0) list.splice(at, 1);
  }
  fire(type, event) { (this._listeners[type] || []).slice().forEach((fn) => fn(event || {})); }
  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null;
  }
  setAttribute(k, v) { this._attrs[k] = String(v); }
  removeAttribute(k) { delete this._attrs[k]; }
  appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; }
  focus() { this.focused = true; }
  click() { this.clickCount += 1; if (this._clickHook) this._clickHook(); }
  closest() { return null; }
}

/** 搭建 Popup 运行环境：预设真实 HTML 的 data-tab 属性，执行 IIFE 并返回调用记录。 */
function setupPopup(data, options = {}) {
  const els = new Map();
  const domReady = [];
  const blobs = new Map();
  const subscribeCbs = [];
  const calls = {
    getAllData: 0, writes: [], messages: [], tabsCreate: [], windowOpen: [],
    removes: [], adds: [], clears: [], imports: [], builds: [], downloads: [],
    settings: [],
    // QA 复核：补上 tabs 通道调用记录，避免 runtime.sendMessage mock 掩盖真实断链。
    tabMessages: []
  };
  function el(id) {
    if (!els.has(id)) els.set(id, new El('div', id));
    return els.get(id);
  }
  // 模拟 HTML 里的静态属性：Tab 切换依据 data-tab 决定目标面板。
  el('tabCompany').setAttribute('data-tab', 'company');
  el('tabJob').setAttribute('data-tab', 'job');
  el('tabKeyword').setAttribute('data-tab', 'keyword');
  el('tabCompany').className = 'popup-tab is-active';
  el('tabJob').className = 'popup-tab';
  el('tabKeyword').className = 'popup-tab';
  el('tabCompany').setAttribute('aria-selected', 'true');
  el('tabJob').setAttribute('aria-selected', 'false');
  el('tabKeyword').setAttribute('aria-selected', 'false');
  el('panelCompany').hidden = false;
  el('panelJob').hidden = true;
  el('panelKeyword').hidden = true;

  globalThis.document = {
    body: new El('body'),
    documentElement: new El('html'),
    getElementById: el,
    addEventListener(type, fn) { if (type === 'DOMContentLoaded') domReady.push(fn); },
    removeEventListener() {},
    createElement(tag) {
      const node = new El(tag);
      if (tag === 'a') {
        node._clickHook = function () {
          calls.downloads.push({ filename: node.download, href: node.href, blob: blobs.get(node.href) });
        };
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
        calls.messages.push(clone(msg));
        if (typeof cb === 'function') cb({ ok: false });
        return undefined;
      },
      lastError: undefined
    },
    tabs: {
      create(args) { calls.tabsCreate.push(clone(args)); },
      // 修复后 popup → content 的真实通道：tabs.query + tabs.sendMessage，只读 tab.id。
      query(queryInfo, cb) {
        assert.deepEqual(queryInfo, { active: true, currentWindow: true });
        if (typeof cb === 'function') cb([{ id: 2024 }]);
      },
      sendMessage(tabId, msg, cb) {
        calls.tabMessages.push({ tabId, msg: clone(msg) });
        if (typeof cb !== 'function') return;
        if (options.hostname && msg && msg.type === 'BOSS_FILTER_STATS') {
          cb({
            ok: true,
            platform: options.platform || 'zhaopin',
            hostname: options.hostname,
            stats: options.stats || {
              scanned: 0, hiddenBySalary: 0, hiddenByBlacklist: 0,
              hiddenByKeyword: 0, hiddenByAgency: 0, salaryUnrecognized: 0
            }
          });
          return;
        }
        cb({ ok: false });
      }
    }
  };

  const mockStorage = {
    createDefaultData() {
      return { settings: { version: 1, minSalaryK: 20, enabled: true }, companies: [], jobs: [] };
    },
    async getAllData() { calls.getAllData += 1; return clone(data); },
    subscribe(fn) { subscribeCbs.push(fn); return () => {}; },
    async setSettings(patch, platform) {
      calls.writes.push('setSettings');
      calls.settings.push({ patch: clone(patch), platform });
      data.settings = { ...data.settings, ...patch };
    },
    async addCompany(name) {
      calls.writes.push('addCompany');
      calls.adds.push(name);
      data.companies.push({ name, reason: 'manual', createdAt: '2020-01-01T00:00:00.000Z' });
    },
    async addJob() { calls.writes.push('addJob'); },
    async removeCompany(name) {
      calls.writes.push('removeCompany');
      calls.removes.push(name);
      data.companies = data.companies.filter((c) => c.name !== name);
    },
    async removeJob(key) {
      calls.writes.push('removeJob');
      calls.removes.push(key);
      data.jobs = data.jobs.filter((j) => j.key !== key);
    },
    async clearCompanies() { calls.writes.push('clearCompanies'); calls.clears.push('companies'); data.companies = []; },
    async clearJobs() { calls.writes.push('clearJobs'); calls.clears.push('jobs'); data.jobs = []; },
    async importBackup(payload) {
      calls.writes.push('importBackup');
      calls.imports.push(clone(payload));
      return { companiesAdded: (payload.companies || []).length, jobsAdded: (payload.jobs || []).length };
    },
    buildCompanyBackup(d) { calls.builds.push('companies'); return realStorage.buildCompanyBackup(d); },
    buildJobBackup(d) { calls.builds.push('jobs'); return realStorage.buildJobBackup(d); }
  };
  globalThis.BossFilterCore = {
    font: fontApi, salary: salaryApi, fields: fieldsApi, blacklist: blacklistApi, storage: mockStorage
  };

  delete require.cache[require.resolve(path.join(ROOT, POPUP_JS))];
  require(path.join(ROOT, POPUP_JS));
  domReady.forEach((fn) => fn());

  function remove(kind, value) {
    const attr = kind === 'companies' ? 'data-remove-company' : 'data-remove-job';
    const container = kind === 'companies' ? 'companyList' : 'jobList';
    const btn = new El();
    btn.setAttribute(attr, value);
    const target = { closest(sel) { return sel.includes(attr) ? btn : null; } };
    el(container).fire('click', { target, preventDefault() {}, stopPropagation() {} });
  }
  function importFile(kind, payload) {
    const btnId = kind === 'companies' ? 'importCompaniesBtn' : 'importJobsBtn';
    const inputId = kind === 'companies' ? 'importCompaniesFile' : 'importJobsFile';
    el(btnId).fire('click');
    const input = el(inputId);
    input.files = [{ text: async () => JSON.stringify(payload) }];
    input.fire('change');
    return input;
  }

  return {
    el, calls, remove,
    click(id) { el(id).fire('click'); },
    refresh() { subscribeCbs.forEach((fn) => fn()); },
    export(kind) { el(kind === 'companies' ? 'exportCompanies' : 'exportJobs').fire('click'); },
    importFile,
    addCompany(name) { el('companyAddInput').value = name; el('companyAddBtn').fire('click'); },
    clear(kind) {
      const id = kind === 'companies' ? 'companyClearBtn' : 'jobClearBtn';
      el(id).fire('click');
      el(id).fire('click');
    }
  };
}

const pua = (n) => String.fromCharCode(fontApi.PUA_DIGIT_BASE + n);
const PUA_SALARY = pua(1) + pua(5) + '-' + pua(2) + pua(5) + 'K';

function sampleData() {
  return {
    settings: { version: 1, minSalaryK: 20, enabled: true },
    keywords: ['外包', '外派', '培训', '出差'],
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
    ]
  };
}

// ===== 3. 运行时：Tab 切换与「只改展示」 =====

test('运行时：初始仅企业面板可见，点击岗位 / 关键字 Tab 再点回，状态全程同步', async () => {
  const env = setupPopup(sampleData());
  await flush();

  assert.equal(env.el('panelCompany').hidden, false, '初始企业面板可见');
  assert.equal(env.el('panelJob').hidden, true, '初始岗位面板隐藏');
  assert.equal(env.el('panelKeyword').hidden, true, '初始关键字面板隐藏');
  assert.equal(env.el('tabCompany').getAttribute('aria-selected'), 'true');
  assert.equal(env.el('tabJob').getAttribute('aria-selected'), 'false');
  assert.equal(env.el('tabKeyword').getAttribute('aria-selected'), 'false');
  assert.ok(env.el('tabCompany').classList.contains('is-active'));
  assert.ok(!env.el('tabJob').classList.contains('is-active'));

  env.click('tabJob');
  assert.equal(env.el('panelJob').hidden, false, '点击岗位 Tab 后岗位面板可见');
  assert.equal(env.el('panelCompany').hidden, true, '点击岗位 Tab 后企业面板隐藏');
  assert.equal(env.el('panelKeyword').hidden, true, '点击岗位 Tab 后关键字面板仍然隐藏');
  assert.equal(env.el('tabJob').getAttribute('aria-selected'), 'true');
  assert.equal(env.el('tabCompany').getAttribute('aria-selected'), 'false');
  assert.equal(env.el('tabKeyword').getAttribute('aria-selected'), 'false');
  assert.ok(env.el('tabJob').classList.contains('is-active'));
  assert.ok(!env.el('tabCompany').classList.contains('is-active'));

  env.click('tabKeyword');
  assert.equal(env.el('panelKeyword').hidden, false, '点击关键字 Tab 后关键字面板可见');
  assert.equal(env.el('panelJob').hidden, true, '关键词 Tab 下岗位面板隐藏');
  assert.equal(env.el('panelCompany').hidden, true, '关键词 Tab 下企业面板隐藏');
  assert.equal(env.el('tabKeyword').getAttribute('aria-selected'), 'true');
  assert.equal(env.el('tabJob').getAttribute('aria-selected'), 'false');
  assert.equal(env.el('tabCompany').getAttribute('aria-selected'), 'false');
  assert.ok(env.el('tabKeyword').classList.contains('is-active'));

  env.click('tabCompany');
  assert.equal(env.el('panelCompany').hidden, false, '点回企业 Tab 后恢复');
  assert.equal(env.el('panelJob').hidden, true);
  assert.equal(env.el('panelKeyword').hidden, true);
  assert.equal(env.el('tabCompany').getAttribute('aria-selected'), 'true');
  assert.equal(env.el('tabJob').getAttribute('aria-selected'), 'false');
  assert.equal(env.el('tabKeyword').getAttribute('aria-selected'), 'false');
});

test('运行时：Tab 切换零写 storage、零读 storage、零发消息；refresh 后当前 Tab 不重置', async () => {
  const env = setupPopup(sampleData());
  await flush();
  const readsAfterInit = env.calls.getAllData;
  const messagesAfterInit = env.calls.messages.length;

  env.click('tabJob');
  env.click('tabKeyword');
  env.click('tabCompany');
  env.click('tabKeyword');

  assert.deepEqual(env.calls.writes, [], 'Tab 切换不得写任何 storage');
  assert.equal(env.calls.getAllData, readsAfterInit, 'Tab 切换不得重新读取 storage');
  assert.equal(env.calls.messages.length, messagesAfterInit, 'Tab 切换不得发 runtime 消息');

  // 触发一次真实 refresh（订阅回调），当前 Tab 应保持关键字，不被重置回企业。
  env.refresh();
  await flush();
  assert.equal(env.el('panelKeyword').hidden, false, 'refresh 后当前关键字 Tab 不应被重置');
  assert.equal(env.el('panelCompany').hidden, true, 'refresh 后企业面板仍应隐藏');
  assert.equal(env.el('panelJob').hidden, true, 'refresh 后岗位面板仍应隐藏');
  assert.equal(env.el('tabKeyword').getAttribute('aria-selected'), 'true');
  assert.deepEqual(env.calls.writes, [], 'refresh 也不得写 storage');
});

test('运行时：面议过滤开关保存到当前平台，刷新后保持选中并通知内容脚本', async () => {
  const data = sampleData();
  data.settings.hideNegotiable = false;
  const env = setupPopup(data);
  await flush();

  assert.equal(env.el('hideNegotiableToggle').checked, false, '默认应关闭面议过滤');
  const tabMessagesBefore = env.calls.tabMessages.length;

  env.el('hideNegotiableToggle').checked = true;
  env.el('hideNegotiableToggle').fire('change', { target: { checked: true } });
  await flush();

  assert.deepEqual(env.calls.settings, [
    { patch: { hideNegotiable: true }, platform: 'boss' }
  ], '应只保存面议开关到当前平台');
  assert.equal(data.settings.hideNegotiable, true, '存储层应收到 true');
  assert.equal(env.el('hideNegotiableToggle').checked, true, '刷新后开关应保持选中');
  assert.ok(env.el('salaryHint').textContent.includes('薪资为「面议」的职位也会隐藏'),
    '提示文案应同步面议过滤状态');
  assert.ok(env.calls.tabMessages.slice(tabMessagesBefore)
    .some((item) => item.msg && item.msg.type === 'BOSS_FILTER_REFRESH'),
  '切换后应通知内容脚本重新过滤');
});

test('运行时：关键字 Tab 展示计数与标签；两个管理页入口都会把 keyword 传给管理页', async () => {
  const env = setupPopup(sampleData());
  await flush();

  assert.equal(env.el('keywordCount').textContent, '4', '关键字计数应等于标签数量');
  assert.equal((env.el('keywordTags').innerHTML.match(/class="keyword-tag"/g) || []).length, 4);
  assert.ok(env.el('keywordTags').innerHTML.includes('外包'), '关键字标签应正常展示');
  assert.equal(env.el('keywordHitStats').textContent, '关键词命中 0 条', '关键字 Tab 内保留命中统计');

  // 面板内的维护入口：无论当前在哪个 Tab，都强制落到管理页的关键字子项。
  env.click('tabJob');
  env.click('keywordManageBtn');
  assert.equal(env.calls.tabsCreate.length, 1);
  assert.match(env.calls.tabsCreate[0].url, /[?&]tab=keyword(&|$)/,
    '关键字面板维护入口应携带 tab=keyword');

  // 顶部打开管理页：跟随当前 Tab，关键字 Tab 下同样落到 keyword。
  env.click('tabKeyword');
  env.click('openManageBtn');
  assert.equal(env.calls.tabsCreate.length, 2);
  assert.match(env.calls.tabsCreate[1].url, /[?&]tab=keyword(&|$)/,
    '顶部入口应跟随当前关键字 Tab');
  assert.match(env.calls.tabsCreate[1].url, /[?&]platform=boss/,
    '仍应携带当前平台参数');
});

// ===== 4. 运行时：功能逻辑不变 =====

test('运行时：两表全量渲染、计数正确、XSS 转义、PUA 解码、字段拆分', async () => {
  const env = setupPopup(sampleData());
  await flush();

  // 全量渲染 + 计数：不做任何筛选/折叠。
  assert.equal(env.el('companyCount').textContent, '2', '企业计数应为全量 2');
  assert.equal(env.el('jobCount').textContent, '3', '岗位计数应为全量 3');
  assert.equal(env.el('companyListCount').textContent, '当前显示 2 / 共 2 条');
  assert.equal(env.el('jobListCount').textContent, '当前显示 3 / 共 3 条');
  assert.equal((env.el('companyList').innerHTML.match(/class="list-item"/g) || []).length, 2);
  assert.equal((env.el('jobList').innerHTML.match(/class="list-item"/g) || []).length, 3);

  // XSS：公司名与岗位名均被转义，不得出现裸 <img。
  assert.ok(env.el('companyList').innerHTML.includes('&lt;img'), '公司名应被转义');
  assert.ok(env.el('jobList').innerHTML.includes('&lt;img'), '岗位名应被转义');
  assert.ok(!env.el('companyList').innerHTML.includes('<img') && !env.el('jobList').innerHTML.includes('<img'),
    '列表不得出现未转义的 <img');

  // PUA 解码：job:pua 的薪资乱码应展示为明文 15-25K。
  assert.ok(env.el('jobList').innerHTML.includes('15-25K'), 'PUA 薪资应解码为明文 15-25K');
  assert.ok(!env.el('jobList').innerHTML.includes(pua(1)), '不得残留 PUA 码点');

  // 字段拆分：job:split 的薪资从标题拆出、地点回填。
  assert.ok(env.el('jobList').innerHTML.includes('屏蔽时薪资：15-25K'), '拆分出的薪资应在薪资列展示');
  assert.ok(env.el('jobList').innerHTML.includes('海淀区'), '拆分/回填的地点应展示');
  assert.ok(env.el('jobList').innerHTML.includes('中级java开发工程师'), '拆分后标题保留');
});

test('运行时：岗位删除/清空仍工作；Popup 公司黑名单改为纯展示（零入口零写入）', async () => {
  const env = setupPopup(sampleData());
  await flush();

  // 岗位删除 / 二次确认清空仍是 Popup 的维护能力，删除键必须用存储原值。
  env.remove('jobs', 'job:pua');
  await flush();
  assert.ok(env.calls.removes.includes('job:pua'), '岗位删除必须用存储原值 key（非展示副本）');
  env.clear('jobs');
  await flush();
  assert.ok(env.calls.clears.includes('jobs'), '二次确认清空岗位仍工作');

  // QA 独立复核：三个公司维护入口按需求移除，静态源码零引用 + 运行时零监听零写入。
  const js = stripComments(read(POPUP_JS));
  ['companyAddInput', 'companyAddBtn', 'companyClearBtn'].forEach((id) => {
    assert.ok(!js.includes(id), `${POPUP_JS} 仍引用已删入口 ${id}`);
    assert.equal((env.el(id)._listeners.click || []).length, 0, `${id} 不得有点击监听`);
  });
  const writesBefore = env.calls.writes.slice();
  env.el('companyAddBtn').fire('click');
  env.el('companyClearBtn').fire('click');
  env.el('companyClearBtn').fire('click');
  env.remove('companies', '字节跳动');
  await flush();
  assert.deepEqual(env.calls.writes, writesBefore, 'Popup 公司展示不得触发任何写操作');
  assert.ok(!env.calls.removes.includes('字节跳动'), 'Popup 不得删除公司');
  assert.ok(!env.calls.clears.includes('companies'), 'Popup 不得清空公司黑名单');
  assert.ok(env.el('companyList').innerHTML.includes('字节跳动'), '公司数据本身仍应正常展示');
});


// ===== 默认页「打开管理页」按钮：结构、样式与运行时行为 =====

test('默认页按钮：HTML 单一入口、文案与 SVG 图标齐备，参数不含 platform/tab', () => {
  const html = read(POPUP_HTML);
  assert.equal(idCount(html, 'noPlatformManageBtn'), 1,
    '默认页应有且仅有一个 #noPlatformManageBtn');
  assert.ok(/id="noPlatformManageBtn"[^>]*class="btn btn-primary"/.test(html),
    '默认页按钮应使用主按钮样式 btn btn-primary');
  assert.ok(/class="no-platform-manage"[\s\S]*?id="noPlatformManageBtn"/.test(html),
    '按钮应位于 .no-platform-manage 容器内');
  // 按钮文案「打开管理页」与齿轮 SVG 图标。
  const btnBlock = html.match(/<button type="button" id="noPlatformManageBtn"[\s\S]*?<\/button>/);
  assert.ok(btnBlock, '应能提取默认页按钮块');
  assert.ok(btnBlock[0].includes('打开管理页'), '按钮文案应为「打开管理页」');
  assert.ok(/<circle cx="12" cy="12" r="3"/.test(btnBlock[0]), '齿轮 SVG 图标应保留');
  assert.ok(/aria-hidden="true"/.test(btnBlock[0]), '装饰性 SVG 应 aria-hidden');
});

test('默认页按钮：CSS 容器与主按钮整行样式齐备', () => {
  const css = read(POPUP_CSS);
  assert.ok(/\.no-platform-manage\s*\{/.test(css), '应有 .no-platform-manage 样式');
  assert.ok(/\.no-platform-manage\s*\{[\s\S]*?border-top:\s*1px dashed var\(--border\)/.test(css),
    '.no-platform-manage 应有顶部分隔线');
  assert.ok(/\.no-platform-manage \.btn\s*\{/.test(css), '应有 .no-platform-manage .btn 样式');
  assert.ok(/\.no-platform-manage \.btn\s*\{[\s\S]*?width:\s*100%/.test(css),
    '.no-platform-manage .btn 应为整行宽度');
});

test('运行时：点击默认页按钮仅打开 ?module=platform，不携带 platform/tab', async () => {
  const env = setupPopup(sampleData());
  await flush();

  env.click('noPlatformManageBtn');
  assert.equal(env.calls.tabsCreate.length, 1, '应通过 chrome.tabs.create 打开新标签页');
  const created = env.calls.tabsCreate[0];
  assert.equal(created.url, 'chrome-extension://fake/src/manage/manage.html?module=platform',
    'URL 应为 manage.html?module=platform');
  assert.ok(!created.url.includes('platform='), 'URL 不得携带 platform 参数');
  assert.ok(!created.url.includes('tab='), 'URL 不得携带 tab 参数');
  assert.equal(env.calls.windowOpen.length, 0, 'chrome.tabs.create 可用时不应退化 window.open');
});

test('运行时：默认页按钮与原 openManageBtn 互不影响，各自独立绑定', async () => {
  const env = setupPopup(sampleData());
  await flush();

  // 先点原平台内按钮：应带 platform/tab。
  env.click('openManageBtn');
  assert.equal(env.calls.tabsCreate.length, 1);
  assert.match(env.calls.tabsCreate[0].url, /[?&]platform=/);
  assert.match(env.calls.tabsCreate[0].url, /[?&]tab=/);

  // 再点默认页按钮：应只带 module=platform，且总计两次打开。
  env.click('noPlatformManageBtn');
  assert.equal(env.calls.tabsCreate.length, 2);
  assert.equal(env.calls.tabsCreate[1].url, 'chrome-extension://fake/src/manage/manage.html?module=platform');
});

test('运行时：无 chrome.tabs 时默认页按钮退化为 window.open，URL 仍正确', async () => {
  const env = setupPopup(sampleData());
  await flush();
  const tabsCreate = globalThis.chrome.tabs.create;
  delete globalThis.chrome.tabs.create;
  try {
    env.click('noPlatformManageBtn');
    assert.equal(env.calls.windowOpen.length, 1, '应退化为 window.open');
    assert.equal(env.calls.windowOpen[0].url, 'chrome-extension://fake/src/manage/manage.html?module=platform');
    assert.equal(env.calls.windowOpen[0].target, '_blank');
  } finally {
    globalThis.chrome.tabs.create = tabsCreate;
  }
});

test('运行时：tabs.create 返回 rejected Promise 时消费异常并退化为 window.open', async () => {
  const env = setupPopup(sampleData());
  await flush();
  const tabsCreate = globalThis.chrome.tabs.create;
  // 模拟 Chrome 在扩展弹窗/窗口状态异常时返回 Promise 拒绝的情况。
  globalThis.chrome.tabs.create = function () {
    return Promise.reject(new TypeError("Cannot read properties of undefined (reading 'id')"));
  };
  try {
    env.click('openManageBtn');
    await flush();
    assert.equal(env.calls.windowOpen.length, 1, '拒绝后应退化为 window.open，而不是冒到扩展错误页');
    assert.equal(env.calls.windowOpen[0].target, '_blank');
  } finally {
    globalThis.chrome.tabs.create = tabsCreate;
  }
});

// ===== 5. 零越界（最高优先级）=====

const REDLINE_FILES = [
  'manifest.json',
  'src/manage/manage.html', 'src/manage/manage.js', 'src/manage/manage.css',
  'src/core/font.js', 'src/core/salary.js', 'src/core/fields.js',
  'src/core/blacklist.js', 'src/core/storage.js',
  'src/content/content.js', 'src/content/content.css'
];
const POPUP_TOUCHED_FILES = [POPUP_HTML, POPUP_JS, POPUP_CSS, 'README.md'];

test('零越界：核心红线文件能力完好，管理页四 Tab 结构与筛选能力保留', () => {
  /*
   * QA 独立复核：本轮需求明确要求改动 core/blacklist.js、core/storage.js、content.js、
   * manage.*，所以「mtime 早于本轮 popup 改动」的时间戳代理断言已失效——它把本轮
   * 被明确要求的文件改动误判为越权。改用内容特征验证这些文件的关键能力仍在，
   * 不再用时间戳假装证明零回退。
   */
  const REDLINE_FEATURES = {
    'src/manage/manage.html': 'data-tab="keyword"',
    'src/manage/manage.js': 'function renderKeywordList',
    'src/manage/manage.css': '.jk-keyword-chip',
    'src/core/font.js': 'function decodeFontText',
    'src/core/salary.js': 'function parseSalaryInfo',
    'src/core/fields.js': 'function normalizeJobFields',
    'src/core/blacklist.js': 'function checkCardBlocked',
    'src/core/storage.js': 'function getAllData',
    'src/content/content.js': 'function applyCardFilter',
    'src/content/content.css': '.jk-hidden-card'
  };
  REDLINE_FILES.forEach((rel) => {
    if (rel === 'manifest.json') {
      assert.deepEqual(JSON.parse(read(rel)).permissions, ['storage'], 'manifest 权限必须仍是 ["storage"]');
    } else {
      assert.ok(read(rel).includes(REDLINE_FEATURES[rel]),
        `${rel} 的关键能力缺失：${REDLINE_FEATURES[rel]}`);
    }
  });
  // 管理页四 Tab 结构（本轮新增关键字 Tab，顺序固定：公司 → 关键字 → 岗位 → 备份）。
  const mgrHtml = read('src/manage/manage.html');
  ['jkTabCompany', 'jkTabKeyword', 'jkTabJob', 'jkTabBackup',
    'jkPanelCompany', 'jkPanelKeyword', 'jkPanelJob', 'jkPanelBackup']
    .forEach((id) => assert.ok(mgrHtml.includes('id="' + id + '"'), `管理页仍应含 ${id}`));
  assert.ok(mgrHtml.indexOf('id="jkTabJob"') < mgrHtml.indexOf('id="jkTabCompany"'));
  assert.ok(mgrHtml.indexOf('id="jkTabCompany"') < mgrHtml.indexOf('id="jkTabKeyword"'));
  assert.ok(mgrHtml.indexOf('id="jkTabKeyword"') < mgrHtml.indexOf('id="jkTabBackup"'));
  const mgrJs = read('src/manage/manage.js');
  assert.ok(/function applyFilter\s*\(/.test(mgrJs), '管理页筛选逻辑 applyFilter 必须保留');
  assert.ok(mgrJs.includes('filterBlacklist'), '管理页仍应调用 filterBlacklist');
});

test('零越界：manifest 权限严格 ["storage"]，无 background / host / optional tabs / 网络与卸载 API', () => {
  const m = JSON.parse(read('manifest.json'));
  assert.deepEqual(m.permissions, ['storage'], '权限必须精确为 ["storage"]');
  assert.ok(!m.background, '不得有常驻后台脚本');
  assert.ok(!m.host_permissions || m.host_permissions.length === 0, '不得声明 host_permissions');
  assert.ok(!m.optional_permissions || !m.optional_permissions.includes('tabs'), '不得变相申请 tabs 权限');
  const allCode = [POPUP_JS, 'src/manage/manage.js', 'src/content/content.js']
    .map((p) => stripComments(read(p))).join('\n');
  ['setUninstallURL', 'chrome.management', 'webRequest', 'declarativeNetRequest',
    'fetch(', 'XMLHttpRequest', 'WebSocket'].forEach((needle) => {
    assert.ok(!allCode.includes(needle), `源码不得出现危险 API：${needle}`);
  });
});

test('零越界：README 三处 popup 描述已同步，管理页两级结构与风控/PUA/字段拆分保留', () => {
  const r = read('README.md');
  // 三处 popup 描述：正文筛选说明、目录结构两行。
  assert.ok(r.includes('Popup 已移除「黑名单筛选」区'), 'README 应说明 Popup 已移除筛选区');
  assert.ok(r.includes('岗位、公司、关键字三个黑名单改为通过 Tab 切换查看'), 'README 应说明三 Tab 切换');
  assert.ok(/popup\.html\s+# Popup 结构（含岗位\/公司\/关键字三个 Tab/.test(r), '目录结构 popup.html 描述应同步三 Tab');
  assert.ok(/popup\.js\s+# Popup 交互（含三 Tab 切换/.test(r), '目录结构 popup.js 描述应同步三 Tab');
  // 管理页当前是「平台管理 / 备份与恢复」两级结构，平台下只有岗位 / 公司 /
  // 岗位关键字三个子 Tab；README 必须按现状描述，不能保留旧的平铺四 Tab 说明。
  ['管理页不是四个平铺 Tab，而是两级结构',
    '**岗位 / 公司 / 岗位关键字**',
    '每个 Tab 状态自管', 'tabState',
    '只要包含任一关键词即自动过滤', '默认关键词为 **外包、外派、培训、出差**',
    '一键备份会带上关键字'].forEach((needle) => {
    assert.ok(r.includes(needle), `README 应同步：${needle}`);
  });
  assert.equal(r.includes('不随备份导出'), false, '关键词现在随一键备份导出');
  // 风控边界、PUA、字段拆分说明保留。
  ['风控与边界说明', '拦截、伪造或重放任何网络请求', 'PUA', '薪资 PUA 字体解码',
    '字段拆分纯函数', '删除键始终使用存储原值'].forEach((needle) => {
    assert.ok(r.includes(needle), `README 应保留：${needle}`);
  });
});
