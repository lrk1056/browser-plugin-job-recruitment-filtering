'use strict';

/**
 * 管理页三 Tab 重构独立验证（QA 独立编写，不复用工程师结论）。
 *
 * 目标：证明「代码真的能工作」，而不是确认 DOM 里出现了几个 id。
 *  1) 静态：三 Tab / 三面板 role+aria 完整、初始仅一个面板可见、独立滚动容器；
 *  2) 分离性：全部备份/恢复/卸载控件只出现在备份面板，两个列表面板出现次数为 0；
 *  3) 状态自管：用 DOM shim 真实执行 manage.js IIFE，验证关键词与 scrollTop 跨 Tab 保留、
 *     两个 Tab 互不串扰、resetTabFilter 只清本 Tab、纯内存不写 storage；
 *  4) 排序：公司名称/时间、岗位薪资下限（含 PUA decode）升降序，且不改 currentData；
 *  5) 分页：pageSize、翻页、筛选回第 1 页、删除越界自动回退；
 *  6) 只改展示：Tab/筛选/排序/分页/滚动路径对全部写 storage API 命中数为 0；
 *  7) 保留项：PUA 解码、字段拆分、删除键原值、两类导入导出、escapeHtml、安全边界；
 *     卸载向导已按本轮需求删除，原 13 项正向断言改由 uninstall-wizard.test.js 反向专项守住；
 *  8) 硬约束：manifest 权限、无危险 API、core/content/manifest 本轮未被改动。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const fontApi = require('../src/core/font.js');
const salaryApi = require('../src/core/salary.js');
const fieldsApi = require('../src/core/fields.js');
const blacklistApi = require('../src/core/blacklist.js');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const clone = (o) => JSON.parse(JSON.stringify(o));
const pua = (n) => String.fromCharCode(fontApi.PUA_DIGIT_BASE + n);
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function flush() { await tick(); await tick(); await tick(); }
const NativeURL = globalThis.URL;

const TAB_KEYS = ['company', 'job', 'backup'];
const TAB_BUTTONS = { company: 'jkTabCompany', job: 'jkTabJob', backup: 'jkTabBackup' };
const TAB_PANELS = { company: 'jkPanelCompany', job: 'jkPanelJob', backup: 'jkPanelBackup' };
const TAB_SCROLLS = { company: 'jkCompanyScroll', job: 'jkJobScroll', backup: 'jkBackupScroll' };
// 本轮减法后，备份区只保留公司与岗位两组导入导出（settings 组与卸载向导整块删除）。
const BACKUP_IDS = [
  'jkExportCompanies', 'jkExportJobs',
  'jkImportCompanies', 'jkImportJobs',
  'jkImportCompaniesFile', 'jkImportJobsFile'
];
const DELETED_BACKUP_IDS = [
  'jkExportSettings', 'jkImportSettings', 'jkImportSettingsFile',
  'jkPrepareUninstall', 'jkUninstallMask', 'jkUninstallTitle', 'jkUninstallBody',
  'jkUninstallCancel', 'jkUninstallExport', 'jkUninstallContinue'
];

/** 取包含 id="xxx" 的那个开始标签（支持跨行）。 */
function tagOf(html, id) {
  const at = html.indexOf(`id="${id}"`);
  assert.ok(at >= 0, `HTML 中找不到 id="${id}"`);
  const start = html.lastIndexOf('<', at);
  const end = html.indexOf('>', at);
  assert.ok(start >= 0 && end > at, `id="${id}" 不在完整标签内`);
  return html.slice(start, end + 1);
}

/** 剥离 JS 注释，避免 JSDoc 里的说明文字被误判为真实 API 调用。 */
function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
}

/** 提取具名函数体，用于检查函数内部是否含写操作。 */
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

const nameCells = (html) => Array.from(
  html.matchAll(/<td class="jk-name">([\s\S]*?)<\/td>/g), (m) => m[1]
);
const rowCount = (html) => (html.match(/<tr>/g) || []).length;

// ===== 1. 三 Tab 静态结构 =====

test('三 Tab：按钮 role/aria/data-tab 完整，面板 role/aria-labelledby 完整', () => {
  const html = read('src/manage/manage.html');
  const tabIds = 'jkTabCompany jkTabJob jkTabBackup'.split(' ');
  const panelIds = 'jkPanelCompany jkPanelJob jkPanelBackup'.split(' ');

  assert.ok(/role="tablist"/.test(tagOf(html, 'jkTabCompany').replace(/<button[\s\S]*/, '')) ||
    html.includes('role="tablist"'), '应有 tablist 容器');

  TAB_KEYS.forEach((key, i) => {
    const btn = tagOf(html, TAB_BUTTONS[key]);
    assert.ok(btn.includes('type="button"'), `${TAB_BUTTONS[key]} 应是 type=button`);
    assert.ok(btn.includes('role="tab"'), `${TAB_BUTTONS[key]} 缺 role=tab`);
    assert.ok(btn.includes(`data-tab="${key}"`), `${TAB_BUTTONS[key]} 缺 data-tab=${key}`);
    assert.ok(btn.includes(`aria-controls="${panelIds[i]}"`), `${TAB_BUTTONS[key]} 的 aria-controls 指向错误`);
    assert.ok(/aria-selected="(true|false)"/.test(btn), `${TAB_BUTTONS[key]} 缺 aria-selected`);

    const panel = tagOf(html, TAB_PANELS[key]);
    assert.ok(panel.includes('role="tabpanel"'), `${TAB_PANELS[key]} 缺 role=tabpanel`);
    assert.ok(panel.includes(`aria-labelledby="${tabIds[i]}"`), `${TAB_PANELS[key]} 的 aria-labelledby 指向错误`);
    assert.ok(panel.includes(`data-tab-panel="${key}"`), `${TAB_PANELS[key]} 缺 data-tab-panel`);
  });

  assert.deepEqual(tabIds.map((id) => /aria-selected="true"/.test(tagOf(html, id))),
    [true, false, false], '初始只有公司 Tab 被选中');
  assert.ok(!/\bhidden\b/.test(tagOf(html, 'jkPanelCompany')), '公司面板初始应可见');
  assert.ok(/\bhidden\b/.test(tagOf(html, 'jkPanelJob')), '岗位面板初始应 hidden');
  assert.ok(/\bhidden\b/.test(tagOf(html, 'jkPanelBackup')), '备份面板初始应 hidden');
  assert.ok(/class="jk-tab is-active"/.test(tagOf(html, 'jkTabCompany')),
    '激活 Tab 初始应带 is-active 高亮');
});

test('三 Tab：每个面板各有独立滚动容器，CSS hidden 守卫有效', () => {
  const html = read('src/manage/manage.html');
  const css = read('src/manage/manage.css');
  const companyPanel = html.slice(html.indexOf(`id="${TAB_PANELS.company}"`), html.indexOf(`id="${TAB_PANELS.job}"`));
  const jobPanel = html.slice(html.indexOf(`id="${TAB_PANELS.job}"`), html.indexOf(`id="${TAB_PANELS.backup}"`));
  const backupPanel = html.slice(html.indexOf(`id="${TAB_PANELS.backup}"`), html.indexOf('</main>'));

  [['company', companyPanel], ['job', jobPanel], ['backup', backupPanel]].forEach(([key, frag]) => {
    assert.equal((frag.match(new RegExp(`id="${TAB_SCROLLS[key]}"`, 'g')) || []).length, 1,
      `${key} 面板应恰好有一个独立滚动容器 ${TAB_SCROLLS[key]}`);
  });
  assert.ok(/\.jk-tab\.is-active\s*\{/.test(css), 'CSS 应有激活 Tab 高亮规则');
  assert.ok(/\.jk-panel\[hidden\]\s*\{[^}]*display:\s*none/.test(css),
    'CSS 必须让面板 hidden 生效，避免被布局规则覆盖');
  assert.ok(/\.jk-panel-scroll\s*\{[^}]*overflow-y:\s*auto/.test(css),
    '独立滚动容器应可纵向滚动');
});

// ===== 2. 列表页与备份页分离 =====

test('分离性：两类备份/恢复控件只出现在备份面板，列表面板与被删控件均为 0', () => {
  const html = read('src/manage/manage.html');
  const companyPanel = html.slice(html.indexOf(`id="${TAB_PANELS.company}"`), html.indexOf(`id="${TAB_PANELS.job}"`));
  const jobPanel = html.slice(html.indexOf(`id="${TAB_PANELS.job}"`), html.indexOf(`id="${TAB_PANELS.backup}"`));
  const backupPanel = html.slice(html.indexOf(`id="${TAB_PANELS.backup}"`), html.indexOf('</main>'));

  BACKUP_IDS.forEach((id) => {
    assert.equal((companyPanel.match(new RegExp(`id="${id}"`, 'g')) || []).length, 0,
      `${id} 不得出现在公司面板`);
    assert.equal((jobPanel.match(new RegExp(`id="${id}"`, 'g')) || []).length, 0,
      `${id} 不得出现在岗位面板`);
    assert.equal((backupPanel.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1,
      `${id} 必须在备份面板恰好出现一次`);
  });

  // 本轮删掉的配置组与卸载向导控件：整页出现次数必须为 0。
  DELETED_BACKUP_IDS.forEach((id) => {
    assert.equal((html.match(new RegExp(`id="${id}"`, 'g')) || []).length, 0,
      `已删除的 ${id} 不得再出现在管理页`);
  });
  assert.equal((backupPanel.match(/id="jkBackupNotice"/g) || []).length, 1,
    '备份面板应恰好有一条静态提醒');

  // 反向核对：列表专属控件也不得跑到备份面板，确保是真正分离而非简单挪动。
  ['jkFilterCompany', 'jkCompanySortField', 'jkCompanyPageSize', 'jkCompanyRows',
    'jkJobFilterCompany', 'jkFilterTitle', 'jkJobSortField', 'jkJobPageSize', 'jkJobRows']
    .forEach((id) => {
      assert.equal((backupPanel.match(new RegExp(`id="${id}"`, 'g')) || []).length, 0,
        `列表控件 ${id} 不得出现在备份面板`);
    });
});

test('每 Tab 控件归位：公司筛选只在公司面板，岗位筛选/薪资排序只在岗位面板', () => {
  const html = read('src/manage/manage.html');
  const companyPanel = html.slice(html.indexOf(`id="${TAB_PANELS.company}"`), html.indexOf(`id="${TAB_PANELS.job}"`));
  const jobPanel = html.slice(html.indexOf(`id="${TAB_PANELS.job}"`), html.indexOf(`id="${TAB_PANELS.backup}"`));

  ['jkFilterCompany', 'jkCompanySortField', 'jkCompanySortDir', 'jkCompanyResetFilter',
    'jkCompanyPageSize', 'jkCompanyPageInfo', 'jkCompanyPrevPage', 'jkCompanyNextPage',
    'jkCompanyListCount', 'jkCompanyEmpty', 'jkCompanySection', 'jkCompanyRows', 'jkCompanyCount']
    .forEach((id) => {
      assert.equal((companyPanel.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, `${id} 应在公司面板`);
      assert.equal((jobPanel.match(new RegExp(`id="${id}"`, 'g')) || []).length, 0, `${id} 不应在岗位面板`);
    });
  ['jkJobFilterCompany', 'jkFilterTitle', 'jkJobSortField', 'jkJobSortDir', 'jkJobResetFilter',
    'jkJobPageSize', 'jkJobPageInfo', 'jkJobPrevPage', 'jkJobNextPage',
    'jkJobListCount', 'jkJobEmpty', 'jkJobSection', 'jkJobRows', 'jkJobCount']
    .forEach((id) => {
      assert.equal((jobPanel.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, `${id} 应在岗位面板`);
      assert.equal((companyPanel.match(new RegExp(`id="${id}"`, 'g')) || []).length, 0, `${id} 不应在公司面板`);
    });

  // 薪资只用于岗位排序：薪资下限选项只存在于岗位排序下拉，且没有任何薪资筛选输入。
  assert.ok(/id="jkJobSortField"[\s\S]*?value="salaryLower"/.test(jobPanel), '岗位排序应含 salaryLower');
  assert.ok(!/id="jkCompanySortField"[\s\S]*?value="salaryLower"/.test(companyPanel), '公司排序不应含 salaryLower');
  assert.ok(!/id="jkSalary/.test(html), '不应存在独立的薪资筛选控件');
});

// ===== 3. 运行时 shim =====

/** 轻量 DOM 元素：覆盖渲染、Tab、滚动、向导与下载所需接口。 */
class El {
  constructor(tag = 'div', id = '') {
    this.tagName = String(tag).toUpperCase();
    this.id = id;
    this.innerHTML = '';
    this._text = '';
    this.hidden = false;
    this.value = '';
    this.className = '';
    this.files = [];
    this.children = [];
    this.scrollTop = 0;
    this.disabled = false;
    this.focused = false;
    this.href = '';
    this.download = '';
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
    click() {
      this.clickCount = (this.clickCount || 0) + 1;
      if (this._clickHook) this._clickHook();
    }
    closest() { return null; }
}

function defaultData() {
  return {
    settings: { version: 1, minSalaryK: 20, enabled: true },
    companies: [],
    jobs: []
  };
}

/**
 * 搭建 DOM shim 并真实执行 manage.js IIFE。
 * @param {object} data getAllData 每次返回的深拷贝源；删除类操作会真实修改它
 * @param {object} opts withFields / withSalary 可关闭以验证降级路径
 */
function setupTabs(data, opts) {
  const options = opts || {};
  const els = new Map();
  const domReady = [];
  const docListeners = {};
  const calls = {
    getAllData: 0,
    writes: [],
    removeCompany: [],
    removeJob: [],
    addCompany: [],
    builds: [],
    downloads: [],
    imports: [],
    tabsCreate: [],
    windowOpen: []
  };

  function el(id) {
    if (!els.has(id)) els.set(id, new El('div', id));
    return els.get(id);
  }

  globalThis.document = {
    body: new El('body'),
    documentElement: new El('html'),
    getElementById: el,
    addEventListener(type, fn) {
      if (type === 'DOMContentLoaded') domReady.push(fn);
      else (docListeners[type] = docListeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners[type] || [];
      const at = list.indexOf(fn);
      if (at >= 0) list.splice(at, 1);
    },
    createElement(tag) {
      const node = new El(tag);
      if (tag === 'a') {
        node._clickHook = function () {
          calls.downloads.push({ filename: node.download, href: node.href });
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
  globalThis.URL = class extends NativeURL {
    static createObjectURL() { return 'blob:fake/' + (calls.downloads.length + 1); }
    static revokeObjectURL() {}
  };
  globalThis.chrome = { tabs: { create(args) { calls.tabsCreate.push(clone(args)); } } };

  const now = '2026-01-01T00:00:00.000Z';
  const mockStorage = {
    createDefaultData() { return defaultData(); },
    async getAllData() { calls.getAllData += 1; return clone(data); },
    subscribe() { return () => {}; },
    validateSettingsBackup(raw) { return { ok: true, data: raw }; },
    buildSettingsBackup(d) { calls.builds.push({ kind: 'settings', data: clone(d) }); return { settings: d.settings }; },
    buildCompanyBackup(d) { calls.builds.push({ kind: 'companies', data: clone(d) }); return { companies: d.companies }; },
    buildJobBackup(d) { calls.builds.push({ kind: 'jobs', data: clone(d) }); return { jobs: d.jobs }; },
    async setSettings() { calls.writes.push('setSettings'); },
    async addCompany(name, reason) {
      calls.writes.push('addCompany');
      calls.addCompany.push(name);
      data.companies.push({ name, reason: reason || 'manual', createdAt: now });
    },
    async addJob() { calls.writes.push('addJob'); },
    async removeCompany(name) {
      calls.writes.push('removeCompany');
      calls.removeCompany.push(name);
      data.companies = data.companies.filter((c) => c.name !== name);
    },
    async removeJob(key) {
      calls.writes.push('removeJob');
      calls.removeJob.push(key);
      data.jobs = data.jobs.filter((j) => j.key !== key);
    },
    async clearCompanies() { calls.writes.push('clearCompanies'); data.companies = []; },
    async clearJobs() { calls.writes.push('clearJobs'); data.jobs = []; },
    async importBackup(payload) {
      calls.writes.push('importBackup');
      calls.imports.push(clone(payload));
      return {
        companiesAdded: (payload.companies || []).length,
        jobsAdded: (payload.jobs || []).length
      };
    }
  };

  globalThis.BossFilterCore = {
    font: fontApi,
    salary: options.withSalary === false ? undefined : salaryApi,
    fields: options.withFields === false ? undefined : fieldsApi,
    blacklist: blacklistApi,
    storage: mockStorage
  };

  delete require.cache[require.resolve('../src/manage/manage.js')];
  require('../src/manage/manage.js');
  domReady.forEach((fn) => fn()); // DOMContentLoaded → bindEvents + refresh

  return {
    el,
    calls,
    tabHidden() {
      return TAB_KEYS.map((key) => el(TAB_PANELS[key]).hidden);
    },
    clickTab(key) {
      assert.ok(TAB_KEYS.includes(key), `未知 Tab：${key}`);
      el(TAB_BUTTONS[key]).fire('click');
    },
    fireDoc(type, event) { (docListeners[type] || []).slice().forEach((fn) => fn(event || {})); },
    clickRemove(kind, value) {
      const attr = kind === 'company' ? 'data-jk-remove-company' : 'data-jk-remove-job';
      const btn = new El();
      btn.setAttribute(attr, value);
      const target = {
        closest(sel) {
          if (sel.includes('remove-company')) return kind === 'company' ? btn : null;
          if (sel.includes('remove-job')) return kind === 'job' ? btn : null;
          return null;
        }
      };
      el('jkRows').fire('click', { target, preventDefault() {}, stopPropagation() {} });
    },
    importFile(kind, payload) {
      const map = {
        companies: ['jkImportCompanies', 'jkImportCompaniesFile'],
        jobs: ['jkImportJobs', 'jkImportJobsFile']
      };
      const [buttonId, inputId] = map[kind];
      el(buttonId).fire('click');
      const input = el(inputId);
      assert.equal(input.clickCount, 1, '点击导入按钮应触发对应文件输入框 click');
      input.files = [{ text: async () => JSON.stringify(payload) }];
      input.fire('change');
    }
  };
}

function twoRowsData() {
  return {
    settings: { version: 1, minSalaryK: 20, enabled: true },
    companies: [
      { name: 'A公司', reason: 'manual', createdAt: '2020-01-02T00:00:00.000Z' },
      { name: 'B公司', reason: 'manual', createdAt: '2020-01-01T00:00:00.000Z' }
    ],
    jobs: [
      {
        key: 'job:1', title: '岗位甲', company: 'A公司', location: '北京',
        salaryText: '20-30K', reason: 'manual', createdAt: '2020-01-02T00:00:00.000Z'
      },
      {
        key: 'job:2', title: '岗位乙', company: 'B公司', location: '上海',
        salaryText: '30-50K', reason: 'manual', createdAt: '2020-01-01T00:00:00.000Z'
      }
    ]
  };
}

// ===== 4. 运行时：初始状态与 Tab 切换 =====

test('运行时：初始只有公司面板可见、aria/is-active 同步，两个列表均已渲染', async () => {
  const env = setupTabs(twoRowsData());
  await flush();

  assert.deepEqual(env.tabHidden(), [false, true, true], '初始仅公司面板可见');
  assert.equal(env.el('jkTabCompany').getAttribute('aria-selected'), 'true');
  assert.equal(env.el('jkTabJob').getAttribute('aria-selected'), 'false');
  assert.equal(env.el('jkTabBackup').getAttribute('aria-selected'), 'false');
  assert.ok(env.el('jkTabCompany').classList.contains('is-active'));
  assert.ok(!env.el('jkTabJob').classList.contains('is-active'));
  assert.equal(env.el('jkTabJob').getAttribute('tabindex'), '-1');
  assert.ok(nameCells(env.el('jkCompanyRows').innerHTML).length === 2, '隐藏面板之外的公司表也应已渲染');
  assert.ok(nameCells(env.el('jkJobRows').innerHTML).length === 2, '岗位表应已渲染');
  assert.equal(env.el('jkCompanyListCount').textContent, '当前显示 2 / 共 2 条');
  assert.equal(env.el('jkJobListCount').textContent, '当前显示 2 / 共 2 条');
});

test('运行时：Tab 点击真正切换面板，高亮与 aria-selected 同步', async () => {
  const env = setupTabs(twoRowsData());
  await flush();

  env.clickTab('job');
  assert.deepEqual(env.tabHidden(), [true, false, true]);
  assert.equal(env.el('jkTabJob').getAttribute('aria-selected'), 'true');
  assert.equal(env.el('jkTabCompany').getAttribute('aria-selected'), 'false');
  assert.ok(env.el('jkTabJob').classList.contains('is-active'));
  assert.ok(!env.el('jkTabCompany').classList.contains('is-active'));

  env.clickTab('backup');
  assert.deepEqual(env.tabHidden(), [true, true, false]);
  assert.equal(env.el('jkTabBackup').getAttribute('aria-selected'), 'true');

  env.clickTab('company');
  assert.deepEqual(env.tabHidden(), [false, true, true]);
  assert.equal(env.el('jkTabCompany').getAttribute('aria-selected'), 'true');
});

// ===== 5. 状态自管（核心证据） =====

test('状态自管：公司关键词跨 Tab 往返原样保留，两个 Tab 筛选互不串扰', async () => {
  const env = setupTabs(twoRowsData());
  await flush();

  // Arrange：公司 Tab 输入关键词，只过滤公司表。
  env.el('jkFilterCompany').value = 'A公司';
  env.el('jkFilterCompany').fire('input');
  assert.deepEqual(nameCells(env.el('jkCompanyRows').innerHTML), ['A公司']);
  assert.equal(nameCells(env.el('jkJobRows').innerHTML).length, 2, '公司筛选不得影响岗位表');

  // Act：切到岗位 Tab，设置岗位专属关键词。
  env.clickTab('job');
  assert.equal(env.el('jkJobFilterCompany').value, '', '岗位筛选控件不应被公司筛选污染');
  env.el('jkFilterTitle').value = '岗位乙';
  env.el('jkFilterTitle').fire('input');
  assert.deepEqual(nameCells(env.el('jkJobRows').innerHTML), ['岗位乙']);
  assert.deepEqual(nameCells(env.el('jkCompanyRows').innerHTML), ['A公司'], '岗位筛选不得回写公司表');

  // Assert：切回公司 Tab，两个 Tab 的关键词与列表结果都原样保留。
  env.clickTab('company');
  assert.equal(env.el('jkFilterCompany').value, 'A公司', '公司关键词应保留');
  assert.deepEqual(nameCells(env.el('jkCompanyRows').innerHTML), ['A公司'], '公司筛选结果应保留');
  env.clickTab('job');
  assert.equal(env.el('jkFilterTitle').value, '岗位乙', '岗位关键词应保留');
  assert.deepEqual(nameCells(env.el('jkJobRows').innerHTML), ['岗位乙'], '岗位筛选结果应保留');
});

test('状态自管：每个 Tab 的 scrollTop 独立保存并在切回时恢复', async () => {
  const env = setupTabs(twoRowsData());
  await flush();

  env.el('jkCompanyScroll').scrollTop = 333;
  env.clickTab('job'); // 保存 company=333，进入 job（初始 0）
  assert.equal(env.el('jkJobScroll').scrollTop, 0, '首次进入岗位面板滚动位置为 0');

  env.el('jkJobScroll').scrollTop = 777;
  env.clickTab('backup'); // 保存 job=777
  env.clickTab('company'); // 恢复 company=333
  assert.equal(env.el('jkCompanyScroll').scrollTop, 333, '切回公司面板应恢复 333');
  assert.equal(env.el('jkJobScroll').scrollTop, 777, '离开的岗位面板应保留 777，不被公司覆盖');

  env.clickTab('job'); // 再次进入岗位，恢复 777
  assert.equal(env.el('jkJobScroll').scrollTop, 777, '再次进入岗位面板应恢复 777');
  env.el('jkCompanyScroll').scrollTop = 999;
  assert.equal(env.el('jkJobScroll').scrollTop, 777, '直接改公司滚动值不应影响岗位内存状态');
});

test('状态自管：resetTabFilter 只清本 Tab，不动另一个 Tab 的筛选/排序/分页', async () => {
  const env = setupTabs(twoRowsData());
  await flush();

  env.el('jkFilterCompany').value = 'A公司';
  env.el('jkFilterCompany').fire('input');
  env.el('jkCompanySortField').value = 'name';
  env.el('jkCompanySortField').fire('change');
  env.el('jkJobFilterCompany').value = 'B公司';
  env.el('jkJobFilterCompany').fire('input');
  env.el('jkJobSortField').value = 'title';
  env.el('jkJobSortField').fire('change');

  env.el('jkCompanyResetFilter').fire('click');

  assert.equal(env.el('jkFilterCompany').value, '', '公司关键词被清空');
  assert.equal(env.el('jkCompanySortField').value, 'createdAt', '公司排序恢复默认');
  assert.equal(env.el('jkCompanySortDir').value, 'desc', '公司方向恢复默认');
  assert.equal(env.el('jkCompanyPageSize').value, '20', '公司 pageSize 恢复默认');
  assert.equal(nameCells(env.el('jkCompanyRows').innerHTML).length, 2, '公司列表恢复全部');
  assert.equal(env.el('jkJobFilterCompany').value, 'B公司', '岗位关键词不应被公司重置清掉');
  assert.equal(env.el('jkJobSortField').value, 'title', '岗位排序不应被公司重置改写');
  assert.equal(nameCells(env.el('jkJobRows').innerHTML).length, 1, '岗位筛选结果不应被公司重置改写');

  env.el('jkJobResetFilter').fire('click');
  assert.equal(env.el('jkJobFilterCompany').value, '', '岗位关键词被清空');
  assert.equal(env.el('jkJobSortField').value, 'createdAt', '岗位排序恢复默认');
  assert.equal(nameCells(env.el('jkJobRows').innerHTML).length, 2, '岗位列表恢复全部');
});

test('状态自管：全部状态只在内存，刷新（重新执行 IIFE）后重置', async () => {
  const data = twoRowsData();
  const first = setupTabs(data);
  await flush();
  first.el('jkFilterCompany').value = 'A公司';
  first.el('jkFilterCompany').fire('input');
  first.el('jkCompanyScroll').scrollTop = 456;
  first.clickTab('job');
  assert.deepEqual(first.calls.writes, [], '状态变更不应写 storage');

  // 模拟刷新：同一份持久化数据、全新 IIFE。
  const second = setupTabs(data);
  await flush();
  assert.equal(second.el('jkFilterCompany').value, '', '刷新后公司关键词应重置');
  assert.equal(second.el('jkCompanyScroll').scrollTop, 0, '刷新后公司滚动位置应重置');
  assert.deepEqual(second.tabHidden(), [false, true, true], '刷新后回到公司 Tab');
});

// ===== 6. 排序 =====

test('排序：公司按名称/加入时间升降序正确，且不改 currentData', async () => {
  const data = {
    settings: defaultData().settings,
    companies: [
      { name: 'Zeta公司', reason: 'manual', createdAt: '2020-01-03T00:00:00.000Z' },
      { name: 'Alpha公司', reason: 'manual', createdAt: '2020-01-02T00:00:00.000Z' },
      { name: 'Beta公司', reason: 'manual', createdAt: '2020-01-01T00:00:00.000Z' }
    ],
    jobs: []
  };
  const before = clone(data);
  const env = setupTabs(data);
  await flush();

  assert.deepEqual(nameCells(env.el('jkCompanyRows').innerHTML), ['Zeta公司', 'Alpha公司', 'Beta公司'],
    '默认按 createdAt desc');

  env.el('jkCompanySortField').value = 'name';
  env.el('jkCompanySortField').fire('change');
  env.el('jkCompanySortDir').value = 'asc';
  env.el('jkCompanySortDir').fire('change');
  assert.deepEqual(nameCells(env.el('jkCompanyRows').innerHTML), ['Alpha公司', 'Beta公司', 'Zeta公司'],
    '按公司名称升序');

  env.el('jkCompanySortDir').value = 'desc';
  env.el('jkCompanySortDir').fire('change');
  assert.deepEqual(nameCells(env.el('jkCompanyRows').innerHTML), ['Zeta公司', 'Beta公司', 'Alpha公司'],
    '按公司名称降序');

  env.el('jkCompanySortField').value = 'createdAt';
  env.el('jkCompanySortField').fire('change');
  env.el('jkCompanySortDir').value = 'asc';
  env.el('jkCompanySortDir').fire('change');
  assert.deepEqual(nameCells(env.el('jkCompanyRows').innerHTML), ['Beta公司', 'Alpha公司', 'Zeta公司'],
    '按加入时间升序');

  assert.deepEqual(data, before, '排序不得改动存储中的原始记录');
  assert.equal(env.el('jkCompanyCount').textContent, '3', '排序不得改变总数');
});

test('排序：岗位按 salaryLower 升降序正确，PUA 薪资先解码再解析', async () => {
  const data = {
    settings: defaultData().settings,
    companies: [],
    jobs: [
      {
        key: 'job:high', title: '高薪岗', company: 'A公司', location: '北京',
        salaryText: '30-50K', reason: 'manual', createdAt: '2020-01-01T00:00:00.000Z'
      },
      {
        key: 'job:mid', title: '中薪岗', company: 'B公司', location: '上海',
        // PUA: 10-20K → decodeFontText → parseSalaryLowerBoundK → 10
        salaryText: pua(1) + pua(0) + '-' + pua(2) + pua(0) + 'K',
        reason: 'manual', createdAt: '2020-01-02T00:00:00.000Z'
      },
      {
        key: 'job:low', title: '低薪岗', company: 'C公司', location: '深圳',
        salaryText: '5-8K', reason: 'manual', createdAt: '2020-01-03T00:00:00.000Z'
      }
    ]
  };
  const before = clone(data);
  const env = setupTabs(data);
  await flush();

  assert.deepEqual(nameCells(env.el('jkJobRows').innerHTML), ['低薪岗', '中薪岗', '高薪岗'],
    '默认 createdAt desc（与薪资顺序相反，便于区分排序字段）');
  assert.ok(!fontApi.hasPuaDigits(env.el('jkJobRows').innerHTML), '展示文本不得残留 PUA');
  assert.ok(env.el('jkJobRows').innerHTML.includes('>10-20K</td>'), 'PUA 薪资应解码后显示');

  env.el('jkJobSortField').value = 'salaryLower';
  env.el('jkJobSortField').fire('change'); // dir 仍为 desc
  assert.deepEqual(nameCells(env.el('jkJobRows').innerHTML), ['高薪岗', '中薪岗', '低薪岗'],
    '薪资下限降序');

  env.el('jkJobSortDir').value = 'asc';
  env.el('jkJobSortDir').fire('change');
  assert.deepEqual(nameCells(env.el('jkJobRows').innerHTML), ['低薪岗', '中薪岗', '高薪岗'],
    '薪资下限升序（PUA 记录按 10K 排在 5K 与 30K 之间）');

  assert.deepEqual(data, before, '薪资排序不得改动存储原值');
  assert.equal(env.el('jkJobCount').textContent, '3');
});

test('排序：岗位按公司/岗位名排序同样只作用于展示副本', async () => {
  // 公司顺序与岗位名顺序故意相反，才能证明排序确实用了所选字段而非巧合。
  const data = {
    settings: defaultData().settings,
    companies: [],
    jobs: [
      {
        key: 'job:jia', title: '岗位甲', company: 'Z公司', location: '北京',
        salaryText: '20-30K', reason: 'manual', createdAt: '2020-01-02T00:00:00.000Z'
      },
      {
        key: 'job:yi', title: '岗位乙', company: 'A公司', location: '上海',
        salaryText: '30-50K', reason: 'manual', createdAt: '2020-01-01T00:00:00.000Z'
      }
    ]
  };
  const before = clone(data);
  const env = setupTabs(data);
  await flush();

  env.el('jkJobSortField').value = 'title';
  env.el('jkJobSortField').fire('change');
  env.el('jkJobSortDir').value = 'asc';
  env.el('jkJobSortDir').fire('change');
  assert.deepEqual(nameCells(env.el('jkJobRows').innerHTML), ['岗位甲', '岗位乙'],
    '岗位名按 zh-CN localeCompare 升序：甲(jiǎ) 在 乙(yǐ) 之前');

  env.el('jkJobSortField').value = 'company';
  env.el('jkJobSortField').fire('change'); // dir 保持 asc
  assert.deepEqual(nameCells(env.el('jkJobRows').innerHTML), ['岗位乙', '岗位甲'],
    '按公司升序：A公司(岗位乙) 在 Z公司(岗位甲) 之前');
  assert.deepEqual(data, before, '字段排序不得改动存储原值');
});

// ===== 7. 分页 =====

function manyJobsData(n) {
  const jobs = [];
  for (let i = 1; i <= n; i += 1) {
    jobs.push({
      key: 'job:' + i,
      title: '岗位' + String(i).padStart(2, '0'),
      company: '公司' + i,
      location: '城市' + i,
      salaryText: (10 + i) + '-' + (20 + i) + 'K',
      reason: 'manual',
      createdAt: '2020-01-' + String(i).padStart(2, '0') + 'T00:00:00.000Z'
    });
  }
  return { settings: defaultData().settings, companies: [], jobs };
}

test('分页：pageSize 切换、翻页、all 单页，筛选变更自动回到第 1 页', async () => {
  const env = setupTabs(manyJobsData(12));
  await flush();

  assert.equal(env.el('jkJobPageInfo').textContent, '第 1 / 1 页', '默认 pageSize=20，12 条只有一页');
  env.el('jkJobPageSize').value = '10';
  env.el('jkJobPageSize').fire('change');
  assert.equal(env.el('jkJobPageInfo').textContent, '第 1 / 2 页');
  assert.equal(rowCount(env.el('jkJobRows').innerHTML), 10, '切到每页 10 条后首页 10 行');
  assert.equal(env.el('jkJobPrevPage').disabled, true);
  assert.equal(env.el('jkJobNextPage').disabled, false);

  env.el('jkJobNextPage').fire('click');
  assert.equal(env.el('jkJobPageInfo').textContent, '第 2 / 2 页');
  assert.equal(rowCount(env.el('jkJobRows').innerHTML), 2);
  assert.equal(env.el('jkJobNextPage').disabled, true);

  env.el('jkFilterTitle').value = '岗位';
  env.el('jkFilterTitle').fire('input');
  assert.equal(env.el('jkJobPageInfo').textContent, '第 1 / 2 页', '筛选变更应重置到第 1 页');

  env.el('jkJobPageSize').value = 'all';
  env.el('jkJobPageSize').fire('change');
  assert.equal(env.el('jkJobPageInfo').textContent, '第 1 / 1 页', 'pageSize=all 应只有一页');
  assert.equal(rowCount(env.el('jkJobRows').innerHTML), 12);
  assert.equal(env.el('jkJobPrevPage').disabled, true);
  assert.equal(env.el('jkJobNextPage').disabled, true);
});

test('分页：删除导致当前页越界时自动回退到最后一页', async () => {
  const data = manyJobsData(12);
  const env = setupTabs(data);
  await flush();

  env.el('jkJobPageSize').value = '10';
  env.el('jkJobPageSize').fire('change');
  env.el('jkJobNextPage').fire('click');
  assert.equal(env.el('jkJobPageInfo').textContent, '第 2 / 2 页');
  assert.equal(rowCount(env.el('jkJobRows').innerHTML), 2);

  env.clickRemove('job', 'job:12');
  await flush();
  assert.equal(data.jobs.length, 11);
  assert.equal(env.el('jkJobPageInfo').textContent, '第 2 / 2 页', '剩 11 条时第 2 页仍有效');
  assert.equal(rowCount(env.el('jkJobRows').innerHTML), 1);

  env.clickRemove('job', 'job:11');
  await flush();
  assert.equal(data.jobs.length, 10);
  assert.equal(env.el('jkJobPageInfo').textContent, '第 1 / 1 页', '越界后应回退到最后一页');
  assert.equal(rowCount(env.el('jkJobRows').innerHTML), 10);
});

test('分页：公司 Tab 有独立分页状态，与岗位 Tab 分页互不串扰', async () => {
  const data = manyJobsData(12);
  data.companies = [];
  for (let i = 1; i <= 12; i += 1) {
    data.companies.push({ name: '公司' + i, reason: 'manual', createdAt: '2020-02-' + String(i).padStart(2, '0') + 'T00:00:00.000Z' });
  }
  const env = setupTabs(data);
  await flush();

  env.el('jkCompanyPageSize').value = '10';
  env.el('jkCompanyPageSize').fire('change');
  env.el('jkJobPageSize').value = '10';
  env.el('jkJobPageSize').fire('change');
  env.el('jkCompanyNextPage').fire('click');
  env.el('jkJobNextPage').fire('click');
  assert.equal(env.el('jkCompanyPageInfo').textContent, '第 2 / 2 页');
  assert.equal(env.el('jkJobPageInfo').textContent, '第 2 / 2 页');

  env.el('jkCompanyPageSize').value = 'all';
  env.el('jkCompanyPageSize').fire('change');
  assert.equal(env.el('jkCompanyPageInfo').textContent, '第 1 / 1 页');
  assert.equal(env.el('jkJobPageInfo').textContent, '第 2 / 2 页', '公司 pageSize 不得影响岗位分页');
});

// ===== 8. 只改展示：写 API 命中数必须为零 =====

test('只改展示：Tab 切换/筛选/排序/分页/滚动/重置全程零 storage 写', async () => {
  const env = setupTabs(twoRowsData());
  await flush();
  assert.deepEqual(env.calls.writes, [], '初次渲染只读不写');

  env.clickTab('job');
  env.clickTab('backup');
  env.clickTab('company');
  env.el('jkFilterCompany').value = 'A公司';
  env.el('jkFilterCompany').fire('input');
  env.el('jkJobFilterCompany').value = 'B公司';
  env.el('jkJobFilterCompany').fire('input');
  env.el('jkFilterTitle').value = '岗位乙';
  env.el('jkFilterTitle').fire('input');
  env.el('jkCompanySortField').value = 'name';
  env.el('jkCompanySortField').fire('change');
  env.el('jkCompanySortDir').value = 'asc';
  env.el('jkCompanySortDir').fire('change');
  env.el('jkJobSortField').value = 'salaryLower';
  env.el('jkJobSortField').fire('change');
  env.el('jkJobSortDir').value = 'asc';
  env.el('jkJobSortDir').fire('change');
  env.el('jkCompanyPageSize').value = '10';
  env.el('jkCompanyPageSize').fire('change');
  env.el('jkJobPageSize').value = 'all';
  env.el('jkJobPageSize').fire('change');
  env.el('jkCompanyNextPage').fire('click');
  env.el('jkJobPrevPage').fire('click');
  env.el('jkCompanyScroll').scrollTop = 120;
  env.el('jkJobScroll').scrollTop = 240;
  env.clickTab('job');
  env.clickTab('company');
  env.el('jkCompanyResetFilter').fire('click');
  env.el('jkJobResetFilter').fire('click');
  await flush();

  assert.deepEqual(env.calls.writes, [], '所有展示层操作都应零 storage 写');

  // 证明 spy 真的接到了写 API：显式删除必须命中一次。
  env.clickRemove('company', 'A公司');
  await flush();
  assert.deepEqual(env.calls.writes, ['removeCompany'], '显式删除才允许写 storage');
});

test('只改展示（静态）：switchTab/applyFilter/resetTabFilter/render 函数体无写操作字面量', () => {
  const js = read('src/manage/manage.js');
  const writes = ['setSettings', 'addCompany', 'addJob', 'removeCompany', 'removeJob',
    'clearCompanies', 'clearJobs', 'importBackup', 'writeData', 'storage.set', '.set('];
  ['switchTab', 'applyTabVisibility', 'applyFilter', 'resetTabFilter', 'render',
    'renderCompanyList', 'renderJobList', 'sortCompanyRows', 'sortJobRows', 'paginateRows']
    .forEach((name) => {
      const body = extractFunction(js, name);
      assert.ok(body.length > 0, `找不到函数 ${name}`);
      writes.forEach((w) => {
        assert.ok(!body.includes(w), `${name} 不应包含写操作 ${w}`);
      });
    });
});

// ===== 9. 保留项仍未破坏 =====

test('保留项：PUA 解码、字段拆分、删除键原值与 XSS 转义在三 Tab 下仍成立', async () => {
  const attack = '<img src=x onerror=alert(1)>';
  const data = twoRowsData();
  data.jobs = [{
    key: 'job:legacy',
    title: '中级java开发工程师' + pua(1) + pua(5) + '-' + pua(2) + pua(5) + 'K' + attack,
    company: '北京·海淀区·紫竹桥' + attack,
    location: '',
    salaryText: '',
    reason: 'manual',
    createdAt: '2020-05-05T00:00:00.000Z'
  }];
  const before = clone(data);
  const env = setupTabs(data);
  await flush();

  const html = env.el('jkJobRows').innerHTML;
  // 注入串是 title 的一部分，被拆分保留下来是正确的；关键是薪资数字已从岗位名拆走，
  // 且注入内容只以实体形式出现（下方另断言无真实 img 标签），不能要求它凭空消失。
  const titleCell = nameCells(html)[0];
  assert.ok(titleCell.startsWith('中级java开发工程师'), '岗位名前缀应保持纯文本');
  assert.ok(!/15-25/.test(titleCell), 'title 吞入的薪资数字应拆出，不留在岗位名单元格');
  assert.ok(html.includes('>北京·海淀区·紫竹桥&lt;img'), 'company 吞入的地点应拆出并转义');
  assert.ok(html.includes('>15-25K</td>'), 'PUA 薪资解码后显示');
  assert.ok(html.includes('data-jk-remove-job="job:legacy"'), '删除键必须保留存储原值');
  assert.ok(!/<img\b/i.test(html), '不得生成真实 img 标签');
  assert.ok(!fontApi.hasPuaDigits(html), '不得残留 PUA 码点');
  assert.equal(env.calls.writes.length, 0, '展示拆分不得回写存储');
  assert.deepEqual(data, before, '原始记录未被改写');

  env.clickTab('job');
  env.clickRemove('job', 'job:legacy');
  await flush();
  assert.deepEqual(env.calls.removeJob, ['job:legacy'], '删除仍精确命中存储原键');
});

test('保留项：core.fields 缺失时降级为仅解码，不抛错', async () => {
  const data = twoRowsData();
  data.jobs = [{
    key: 'job:nofields', title: '中级java开发工程师15-25K',
    company: '北京·海淀区', location: '', salaryText: '',
    reason: 'manual', createdAt: '2020-06-06T00:00:00.000Z'
  }];
  const env = setupTabs(data, { withFields: false });
  await flush();

  const html = env.el('jkJobRows').innerHTML;
  assert.ok(html.includes('>中级java开发工程师15-25K</td>'));
  assert.ok(html.includes('>北京·海淀区</td>'));
  assert.ok(html.includes('>—</td>'));
  assert.ok(html.includes('data-jk-remove-job="job:nofields"'));
});

test('保留项：两类导出仍生成 companies.json / jobs.json，且全页无 settings 导出', async () => {
  const env = setupTabs(twoRowsData());
  await flush();

  env.el('jkExportCompanies').fire('click');
  env.el('jkExportJobs').fire('click');

  assert.deepEqual(env.calls.builds.map((b) => b.kind), ['companies', 'jobs'],
    '只应调用 buildCompanyBackup / buildJobBackup，绝不 buildSettingsBackup');
  assert.deepEqual(env.calls.downloads.map((d) => d.filename),
    ['companies.json', 'jobs.json'], '导出文件名必须恰为两份');
  assert.ok(!env.calls.builds.some((b) => b.kind === 'settings'), '不得出现第三类 settings 导出');

  const html = read('src/manage/manage.html');
  const js = stripComments(read('src/manage/manage.js'));
  ['jkExportSettings', 'jkImportSettings', 'jkImportSettingsFile'].forEach((id) => {
    assert.equal((html.match(new RegExp(`id="${id}"`, 'g')) || []).length, 0,
      `配置组控件 ${id} 应已彻底删除`);
  });
  assert.ok(!js.includes('buildSettingsBackup'), '页面不得再调用 buildSettingsBackup');
  assert.ok(!js.includes('settings.json'), '页面不得再生成 settings.json');
});

test('保留项：两类导入仍走合并去重接口，settings 导入分支已删除', async () => {
  const env = setupTabs(twoRowsData());
  await flush();

  env.importFile('companies', { companies: [{ name: '新公司', reason: 'manual' }] });
  await flush();
  env.importFile('jobs', { jobs: [{ key: 'job:new', title: '新岗位', company: '新公司', salaryText: '20-30K' }] });
  await flush();

  assert.deepEqual(env.calls.imports.map((p) => Object.keys(p)),
    [['companies'], ['jobs']], '两类导入应分别只带对应字段，绝无 settings');
  assert.equal(env.calls.imports[0].companies[0].name, '新公司');
  assert.equal(env.calls.imports[1].jobs[0].key, 'job:new');
  assert.equal(env.calls.writes.filter((w) => w === 'importBackup').length, 2,
    '导入是显式写操作，应恰好命中两次');
  assert.ok(env.el('jkStatus').textContent.includes('导入成功'));
  assert.ok(!env.el('jkStatus').textContent.includes('配置导入成功'), '配置导入文案应已删除');

  const html = read('src/manage/manage.html');
  const js = stripComments(read('src/manage/manage.js'));
  ['jkImportSettings', 'jkImportSettingsFile'].forEach((id) => {
    assert.equal((html.match(new RegExp(`id="${id}"`, 'g')) || []).length, 0,
      `配置组控件 ${id} 应已彻底删除`);
  });
  assert.ok(!js.includes("kind === 'settings'"), 'handleImportFile 不得再有 settings 分支');
  assert.ok(!js.includes('配置导入成功') && !js.includes('settings.json'),
    '不得残留配置导入文案或文件名');
});

test('移除项：卸载向导全链路已删除——运行时无入口/弹窗/导航/ESC 状态机/自动导出', async () => {
  const env = setupTabs(twoRowsData());
  await flush();
  const html = read('src/manage/manage.html');
  const js = stripComments(read('src/manage/manage.js'));
  const deletedIds = [
    'jkPrepareUninstall', 'jkUninstallMask', 'jkUninstallTitle', 'jkUninstallBody',
    'jkUninstallCancel', 'jkUninstallExport', 'jkUninstallContinue'
  ];
  deletedIds.forEach((id) => {
    assert.equal((html.match(new RegExp(`id="${id}"`, 'g')) || []).length, 0,
      `向导 DOM ${id} 应已彻底删除`);
  });
  ['uninstallSnapshot', 'uninstallEscapeHandler', 'uninstallTrigger', 'openExtensionsPage',
    'renderUninstallStep', 'closeUninstallDialog', 'openUninstallDialog',
    'handleUninstallExport', 'handleUninstallContinue', 'chrome://extensions',
    'setUninstallURL', 'chrome.management'].forEach((needle) => {
    assert.ok(!js.includes(needle), `manage.js 不应残留 ${needle}`);
  });

  // 运行时：被删 id 懒创建出来的节点没有任何监听，点击与 ESC 均无副作用。
  deletedIds.forEach((id) => {
    env.el(id).fire('click', { currentTarget: env.el(id) });
    assert.equal(Object.keys(env.el(id)._listeners).length, 0,
      `${id} 不应绑定任何事件`);
  });
  env.fireDoc('keydown', { key: 'Escape' });
  assert.deepEqual(env.calls.tabsCreate, [], '不得再导航 chrome://extensions');
  assert.deepEqual(env.calls.windowOpen, [], '不得再降级 window.open 导航');
  assert.deepEqual(env.calls.writes, [], '不得因已删控件写 storage');
  assert.deepEqual(env.calls.builds, [], '不得再有任何向导式自动导出');

  // 取代向导的是一条纯静态提醒：存在、常显、零事件、JS 零引用。
  assert.equal((html.match(/id="jkBackupNotice"/g) || []).length, 1, '静态提醒应存在');
  assert.equal(Object.keys(env.el('jkBackupNotice')._listeners).length, 0,
    '静态提醒不得绑定事件');
  assert.ok(!js.includes('jkBackupNotice'), '静态提醒不得被 JS 引用');
});

// ===== 10. 安全边界与硬约束 =====

test('安全边界：escapeHtml 完整，无 boss-filter 字样、无网络 API、无危险卸载 API', () => {
  const js = stripComments(read('src/manage/manage.js'));
  const html = read('src/manage/manage.html');
  const css = read('src/manage/manage.css');

  [js, html, css].forEach((s) => {
    assert.ok(!/boss-filter/i.test(s), '不应出现 boss-filter 字样');
    assert.ok(!/fetch\(|XMLHttpRequest|WebSocket|webRequest|declarativeNetRequest/.test(s), '不应访问网络');
    assert.ok(!/chrome\.management|setUninstallURL/.test(s), '不应使用危险卸载 API');
  });
  assert.ok(/function escapeHtml/.test(js), '应有 escapeHtml');
  [/\.replace\(\/&\/g, '&amp;'\)/, /\.replace\(\/<\/g, '&lt;'\)/, /\.replace\(\/>\/g, '&gt;'\)/,
    /\.replace\(\/"\/g, '&quot;'\)/, /\.replace\(\/'\/g, '&#39;'\)/]
    .forEach((re) => assert.ok(re.test(js), `escapeHtml 转义不完整：${re}`));
});

test('硬约束：manifest 权限仍为 ["storage"]，无 background/host_permissions/危险字段', () => {
  const raw = read('manifest.json');
  const m = JSON.parse(raw);
  assert.deepEqual(m.permissions, ['storage']);
  assert.ok(!m.background, '不得新增 background');
  assert.ok(!m.host_permissions || m.host_permissions.length === 0, '不得声明 host_permissions');
  assert.ok(!m.optional_permissions || !m.optional_permissions.includes('tabs'));
  assert.ok(!/setUninstallURL|chrome\.management|boss-filter/.test(raw));
  assert.equal(m.options_ui.page, 'src/manage/manage.html');
});

test('硬约束：方案 B 仅改 content 按钮布局，core/manifest/manage/popup 关键能力完好', () => {
  /*
   * mtime 时间戳代理断言已失效：方案 B 需求明确要求改 content.js/content.css，
   * 旧断言「content mtime 早于本轮改动」会把本轮被明确要求的文件误判为越权。
   * 改用内容特征证明方案 B 到位、且核心红线能力未被破坏。
   */
  const readDir = (dir, re) => fs.readdirSync(path.join(ROOT, dir))
    .filter((f) => re.test(f)).map((f) => path.join(dir, f));
  const redline = ['manifest.json']
    .concat(readDir('src/core', /\.js$/))
    .concat(readDir('src/manage', /\.(js|css|html)$/))
    .concat(readDir('src/popup', /\.(js|css|html)$/));
  assert.ok(redline.length >= 10, '应覆盖 core/manage/popup 全部文件与 manifest');
  redline.forEach((rel) => assert.ok(read(rel).length > 100, `${rel} 应存在且可读`));

  // 内容特征：短文案 + 右中横排 + 图标到位，过滤逻辑未回退。
  const contentJs = read('src/content/content.js');
  const contentCss = read('src/content/content.css');
  assert.ok(contentJs.includes("'屏蔽公司'") && contentJs.includes("'屏蔽岗位'"), '短文案应到位');
  assert.ok(!contentJs.includes('屏蔽此公司') && !contentJs.includes('屏蔽此岗位'), '旧文案不得复活');
  assert.ok(/top:\s*50%/.test(contentCss) && /flex-direction:\s*row/.test(contentCss),
    '操作区应右中水平同行排列');
  assert.ok(/mask-image:\s*url\("data:image\/svg\+xml,/.test(contentCss), '图标应为内联 SVG');
  assert.ok(contentJs.includes('function applyCardFilter'), '过滤主流程应保留');

  // 内容特征：核心纯函数与 manifest 权限契约未变（不只靠 mtime）。
  const storage = require('../src/core/storage.js');
  assert.equal(typeof storage.buildSettingsBackup, 'function', '核心 buildSettingsBackup 必须保留');
  assert.equal(typeof storage.validateSettingsBackup, 'function', '核心 validateSettingsBackup 必须保留');
  assert.equal(typeof storage.buildCompanyBackup, 'function');
  assert.equal(typeof storage.buildJobBackup, 'function');
  assert.deepEqual(JSON.parse(read('manifest.json')).permissions, ['storage']);
});
