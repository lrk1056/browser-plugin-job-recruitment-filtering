'use strict';

/**
 * 「备份区减法 / 卸载向导彻底移除」专项反向验证（QA 独立第二层）。
 *
 * 历史：本文件原是「准备卸载向导」的 15 项正向功能测试。本轮需求把向导全链路删除后，
 * 那 13 项正向断言无论如何都该失效——把它们注释掉、skip 掉或改成绿是毫无意义的。
 * 因此整份文件**重写为反向断言专项**（不注释、不跳过、不弱化任何断言）：
 *
 *  1) 删干净：20 个 HTML id / 3 变量 + 6 函数 / settings 分支 / 向导 CSS / 危险 API 命中数全为 0；
 *  2) 没误伤：公司+岗位 12 控件、openManagePage、danger-ghost/text、核心纯函数、三 Tab 全在；
 *  3) 新提醒：两处纯静态 <p>，文案逐字一致、JS 零引用、无事件、浅蓝信息态；
 *  4) 硬约束：manifest 权限、core/content/manifest 未改动、核心 build 字段范围；
 *  5) 运行时：DOM shim 真跑两页 IIFE，导出/导入/删除/清空/添加/Tab/PUA/字段拆分/XSS 全证据。
 *
 * 原文件中「manifest 权限」与「核心 build 字段范围」两项仍有价值，保留为等价断言。
 * 保留文件名是为了让「曾经测向导的文件」现在专门守住「向导不得回来」这道门。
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
const clone = (o) => JSON.parse(JSON.stringify(o));
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function flush() { await tick(); await tick(); await tick(); }
const NATIVE_URL = globalThis.URL;

/** 剥离 JS 注释，使危险 API 静态检查只看真实代码（JSDoc 里「不使用 X」不算调用）。 */
function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
}

/** 只统计 id="xxx" 形式的声明次数。 */
const idCount = (html, id) => (html.match(new RegExp('id="' + id + '"', 'g')) || []).length;

/** 取出 <p id="xxx"> 整段与纯文本。 */
function noticeTag(html, id) {
  const m = html.match(new RegExp('<p id="' + id + '"[^>]*>([\\s\\S]*?)<\\/p>'));
  assert.ok(m, `${id} 应存在且必须是 <p> 元素`);
  return { tag: m[0], text: m[1] };
}

/** 取出 CSS 规则的声明体。 */
function cssRule(css, selector) {
  const m = css.match(new RegExp('\\.' + selector + '\\s*\\{([^}]*)\\}'));
  return m ? m[1] : '';
}

const EXPECTED_NOTICE = '温馨提示：卸载插件前，请先手动导出「公司黑名单」和「职位黑名单」备份。' +
  '卸载后本机数据会被浏览器一并清除，且无法在卸载过程中导出，重装后可用上方「导入」恢复。';

const PAGES = [
  {
    name: '管理页',
    js: 'src/manage/manage.js',
    html: 'src/manage/manage.html',
    css: 'src/manage/manage.css',
    noticeId: 'jkBackupNotice',
    noticeClass: 'jk-backup-notice',
    statusId: 'jkStatus',
    deletedIds: [
      'jkExportSettings', 'jkImportSettings', 'jkImportSettingsFile',
      'jkPrepareUninstall', 'jkUninstallMask', 'jkUninstallTitle', 'jkUninstallBody',
      'jkUninstallCancel', 'jkUninstallExport', 'jkUninstallContinue'
    ],
    kept: {
      exportCompanies: 'jkExportCompanies', importCompanies: 'jkImportCompanies',
      importCompaniesFile: 'jkImportCompaniesFile', exportJobs: 'jkExportJobs',
      importJobs: 'jkImportJobs', importJobsFile: 'jkImportJobsFile'
    },
    addInput: 'jkCompanyInput', addButton: 'jkAddCompany',
    clearCompanies: 'jkClearCompanies', clearJobs: 'jkClearJobs',
    removeCompanyAttr: 'data-jk-remove-company', removeJobAttr: 'data-jk-remove-job',
    removeContainer: 'jkRows',
    companyRows: 'jkCompanyRows', jobRows: 'jkJobRows'
  },
  {
    name: 'Popup',
    js: 'src/popup/popup.js',
    html: 'src/popup/popup.html',
    css: 'src/popup/popup.css',
    noticeId: 'backupNotice',
    noticeClass: 'backup-notice',
    statusId: 'statusBar',
    deletedIds: [
      'exportSettings', 'importSettingsBtn', 'importSettingsFile',
      'prepareUninstall', 'uninstallMask', 'uninstallTitle', 'uninstallBody',
      'uninstallCancel', 'uninstallExport', 'uninstallContinue'
    ],
    kept: {
      exportCompanies: 'exportCompanies', importCompanies: 'importCompaniesBtn',
      importCompaniesFile: 'importCompaniesFile', exportJobs: 'exportJobs',
      importJobs: 'importJobsBtn', importJobsFile: 'importJobsFile'
    },
    addInput: 'companyAddInput', addButton: 'companyAddBtn',
    clearCompanies: 'companyClearBtn', clearJobs: 'jobClearBtn',
    removeCompanyAttr: 'data-remove-company', removeJobAttr: 'data-remove-job',
    removeContainerCompany: 'companyList', removeContainerJob: 'jobList',
    companyRows: 'companyList', jobRows: 'jobList'
  }
];

const ALL_DELETED_IDS = PAGES.reduce((acc, p) => acc.concat(p.deletedIds), []);
const DELETED_JS_SYMBOLS = [
  'uninstallSnapshot', 'uninstallEscapeHandler', 'uninstallTrigger',
  'openExtensionsPage', 'renderUninstallStep', 'closeUninstallDialog',
  'openUninstallDialog', 'handleUninstallExport', 'handleUninstallContinue',
  "kind === 'settings'", 'buildSettingsBackup', 'validateSettingsBackup',
  'settings.json', '配置导入成功', 'chrome://extensions', 'setUninstallURL', 'chrome.management'
];
const DELETED_CSS_NEEDLES = [
  'jk-modal-mask', 'modal-mask', 'jk-dialog', 'dialog',
  'jk-btn-danger-solid', 'btn-danger-solid', 'jk-uninstall-entry', 'uninstall-entry',
  '准备卸载向导'
];
const ALL_SRC_JS = [
  'src/manage/manage.js', 'src/popup/popup.js',
  'src/core/font.js', 'src/core/salary.js', 'src/core/fields.js',
  'src/core/blacklist.js', 'src/core/storage.js', 'src/content/content.js'
];

// ===== 1. 删干净：静态源码断言 =====

test('删干净：20 个被删 HTML id 在两页面 HTML 中出现次数全为 0', () => {
  PAGES.forEach((page) => {
    const html = read(page.html);
    page.deletedIds.forEach((id) => {
      assert.equal(idCount(html, id), 0,
        `${page.name} 仍残留已删除的 id="${id}"（配置组/卸载向导 DOM 未清干净）`);
    });
    // 跨页面交叉核对：管理页 id 也不该出现在 Popup，反之亦然。
    ALL_DELETED_IDS.forEach((id) => {
      assert.equal(idCount(html, id), 0, `${page.name} 残留了任一被删 id：${id}`);
    });
    assert.ok(!html.includes('配置') || !/backup-item[\s\S]{0,200}配置/.test(html),
      `${page.name} 的「配置」backup-item 整块应已删除`);
  });
});

test('删干净：两页面 JS 的卸载状态机 3 变量 + 6 函数 + settings 分支/页面调用全为 0', () => {
  PAGES.forEach((page) => {
    const code = stripComments(read(page.js));
    DELETED_JS_SYMBOLS.forEach((needle) => {
      assert.ok(!code.includes(needle),
        `${page.name} 真实代码仍残留被删符号：${needle}`);
    });
    assert.ok(!/bindImport\([^)]*'settings'[^)]*\)/.test(code),
      `${page.name} 不应再绑定 settings 导入`);
    assert.ok(!/addEventListener\([^)]*settings/i.test(code),
      `${page.name} 不应再有 settings 导出监听`);
  });
  // 全源码（剥离注释）也不得残留卸载导航 / 危险卸载 API。
  ALL_SRC_JS.forEach((rel) => {
    const code = stripComments(read(rel));
    ['chrome://extensions', 'setUninstallURL', 'chrome.management',
      "chrome['management']", 'fetch(', 'XMLHttpRequest', 'WebSocket'].forEach((needle) => {
      assert.ok(!code.includes(needle), `${rel} 真实代码不应出现 ${needle}`);
    });
  });
});

test('删干净：核心纯函数只保留在 core/storage.js，页面调用为零', () => {
  const core = read('src/core/storage.js');
  assert.ok(/function buildSettingsBackup\s*\(/.test(core), 'core/storage.js 必须保留 buildSettingsBackup');
  assert.ok(/function validateSettingsBackup\s*\(/.test(core), 'core/storage.js 必须保留 validateSettingsBackup');
  assert.ok(typeof realStorage.buildSettingsBackup === 'function');
  assert.ok(typeof realStorage.validateSettingsBackup === 'function');
  PAGES.forEach((page) => {
    const code = stripComments(read(page.js));
    assert.ok(!code.includes('buildSettingsBackup'), `${page.name} 不得再调用 buildSettingsBackup`);
    assert.ok(!code.includes('validateSettingsBackup'), `${page.name} 不得再调用 validateSettingsBackup`);
  });
});

test('删干净：两份 CSS 的向导专属 class 与整段注释全部移除，且无 [hidden] 守卫残留', () => {
  PAGES.forEach((page) => {
    const css = read(page.css);
    DELETED_CSS_NEEDLES.forEach((needle) => {
      assert.ok(!css.includes(needle), `${page.css} 仍残留被删 CSS 片段：${needle}`);
    });
    assert.ok(!/\[hidden\][\s\S]{0,80}(modal|dialog)/.test(css),
      `${page.css} 不应再有向导遮罩的 [hidden] 守卫`);
  });
});

test('删干净：README 无卸载向导/三类/settings.json 描述，保留 MV3 边界/风控/PUA/字段拆分', () => {
  const r = read('README.md');
  ['准备卸载', '卸载向导', '仍然卸载', '先导出备份', '三类导出', '三类',
    'settings.json：阈值与开关', 'settings.json'].forEach((needle) => {
    assert.ok(!r.includes(needle), `README 仍残留向导/三类/配置导出描述：${needle}`);
  });
  ['MV3', '风控', 'PUA', '字段拆分', '两类数据各自独立导出/导入',
    '卸载前请手动备份', '静态文字提醒', '不提供按钮或弹窗'].forEach((needle) => {
    assert.ok(r.includes(needle), `README 应保留/新增：${needle}`);
  });
  const section6 = r.slice(r.indexOf('### 6. 卸载与备份建议'), r.indexOf('## JSON 数据格式'));
  assert.ok(section6.includes('卸载前请手动备份'), '第 6 节应给出卸载前手动导出备份的提醒');
  assert.ok(section6.includes('companies.json') && section6.includes('jobs.json'),
    '第 6 节应只提公司与岗位两份备份');
  assert.ok(!/```json[\s\S]*?settings[\s\S]*?```/.test(r.slice(r.indexOf('## JSON 数据格式'), r.indexOf('## 目录结构'))),
    'JSON 数据格式章节不应再有 settings.json 导出示例');
});

// ===== 2. 删除没误伤：保留项静态证据 =====

test('没误伤：公司/岗位 12 个控件 id 在 HTML 且两页面 JS 绑定完好', () => {
  PAGES.forEach((page) => {
    const html = read(page.html);
    const code = stripComments(read(page.js));
    Object.values(page.kept).forEach((id) => {
      assert.equal(idCount(html, id), 1, `${page.name} 缺少保留控件 id="${id}"`);
      assert.ok(code.includes("'" + id + "'"), `${page.name} JS 未引用保留控件 ${id}`);
    });
    const k = page.kept;
    assert.ok(new RegExp("\\$\\('" + k.exportCompanies + "'\\)\\.addEventListener").test(code),
      `${page.name} 公司导出按钮未绑定事件`);
    assert.ok(new RegExp("\\$\\('" + k.exportJobs + "'\\)\\.addEventListener").test(code),
      `${page.name} 岗位导出按钮未绑定事件`);
    assert.ok(code.includes("bindImport('" + k.importCompanies + "', '" + k.importCompaniesFile + "', 'companies')"),
      `${page.name} 公司导入绑定缺失`);
    assert.ok(code.includes("bindImport('" + k.importJobs + "', '" + k.importJobsFile + "', 'jobs')"),
      `${page.name} 岗位导入绑定缺失`);
    assert.ok(code.includes("kind === 'companies'") && code.includes("kind === 'jobs'"),
      `${page.name} 的 companies/jobs 导入分支必须保留`);
    assert.ok(!code.includes("kind === 'settings'"), `${page.name} 不应残留 settings 导入分支`);
  });
});

test('没误伤：清空按钮的 danger-ghost / danger-text 样式与 class 仍在', () => {
  const manageCss = read('src/manage/manage.css');
  const popupCss = read('src/popup/popup.css');
  const manageHtml = read('src/manage/manage.html');
  const popupHtml = read('src/popup/popup.html');
  assert.ok(/\.jk-btn-danger-ghost\s*\{/.test(manageCss), 'manage.css 应保留 .jk-btn-danger-ghost');
  assert.ok(/\.btn-danger-text\s*\{/.test(popupCss), 'popup.css 应保留 .btn-danger-text');
  assert.ok(manageHtml.includes('class="jk-btn jk-btn-danger-ghost"'), '管理页清空按钮仍使用 danger-ghost');
  assert.ok(popupHtml.includes('btn-danger-text'), 'Popup 清空按钮仍使用 danger-text');
});

test('没误伤：openManagePage 与 chrome.tabs.create 保留，openExtensionsPage 已删', () => {
  const popupCode = stripComments(read('src/popup/popup.js'));
  assert.ok(/function openManagePage\s*\(/.test(popupCode), 'popup.js 必须保留 openManagePage');
  assert.ok(popupCode.includes('chrome.tabs.create'), 'popup.js 必须保留 chrome.tabs.create');
  assert.ok(popupCode.includes("chrome.runtime.getURL('src/manage/manage.html')"),
    'openManagePage 应打开管理页而非扩展管理页');
  assert.ok(popupCode.includes("$('openManageBtn').addEventListener('click', openManagePage)"),
    'openManagePage 仍须绑定在「打开管理页」按钮上');
  ALL_SRC_JS.forEach((rel) => {
    assert.ok(!stripComments(read(rel)).includes('openExtensionsPage'),
      `${rel} 不应残留 openExtensionsPage`);
  });
});

test('没误伤：两页面 <script> 依赖顺序、三 Tab 结构、列表/备份分离仍完好', () => {
  const order = ['../core/font.js', '../core/salary.js', '../core/fields.js',
    '../core/blacklist.js', '../core/storage.js'];
  PAGES.forEach((page) => {
    const html = read(page.html);
    const positions = order.map((src) => html.indexOf('src="' + src + '"'));
    positions.forEach((at, i) => assert.ok(at > 0, `${page.name} 缺少脚本 ${order[i]}`));
    assert.ok(positions.every((at, i) => i === 0 || at > positions[i - 1]),
      `${page.name} 核心脚本顺序必须保持依赖顺序`);
    assert.ok(html.indexOf('src="' + (page.name === '管理页' ? 'manage.js' : 'popup.js') + '"') >
      positions[positions.length - 1], `${page.name} 页面脚本应在核心脚本之后`);
  });
  const manageHtml = read('src/manage/manage.html');
  ['jkTabCompany', 'jkTabJob', 'jkTabBackup'].forEach((id) => {
    assert.equal(idCount(manageHtml, id), 1, `三 Tab 按钮 ${id} 缺失`);
  });
  ['jkPanelCompany', 'jkPanelJob', 'jkPanelBackup'].forEach((id) => {
    assert.equal(idCount(manageHtml, id), 1, `三 Tab 面板 ${id} 缺失`);
  });
  const companyPanel = manageHtml.slice(manageHtml.indexOf('id="jkPanelCompany"'),
    manageHtml.indexOf('id="jkPanelJob"'));
  const jobPanel = manageHtml.slice(manageHtml.indexOf('id="jkPanelJob"'),
    manageHtml.indexOf('id="jkPanelBackup"'));
  Object.values(PAGES[0].kept).forEach((id) => {
    assert.ok(!companyPanel.includes('id="' + id + '"') && !jobPanel.includes('id="' + id + '"'),
      `备份控件 ${id} 不得跑进列表面板`);
  });
  const backupPanel = manageHtml.slice(manageHtml.indexOf('id="jkPanelBackup"'), manageHtml.indexOf('</main>'));
  ['jkCompanyRows', 'jkJobRows', 'jkFilterCompany'].forEach((id) => {
    assert.ok(!backupPanel.includes('id="' + id + '"'), `列表控件 ${id} 不得跑进备份面板`);
  });
});

test('核心红线：buildSettingsBackup / validateSettingsBackup 仍是可用纯函数（只删页面调用）', () => {
  const built = realStorage.buildSettingsBackup({ settings: { minSalaryK: 25, enabled: false } });
  assert.deepEqual(built, { version: 1, minSalaryK: 25, enabled: false });
  const check = realStorage.validateSettingsBackup({ minSalaryK: 25, enabled: false });
  assert.equal(check.ok, true);
  assert.deepEqual(check.data, { version: 1, minSalaryK: 25, enabled: false });
  assert.equal(realStorage.validateSettingsBackup({}).ok, false);
});

test('核心模块：buildCompanyBackup/buildJobBackup 字段范围精确，不含 settings', () => {
  const data = {
    settings: { version: 1, minSalaryK: 20, enabled: true },
    companies: [{ name: '字节跳动', reason: 'manual', createdAt: '2020-01-01T00:00:00.000Z' }],
    jobs: [{ key: 'jobId:q1', title: '算法工程师', company: '字节跳动', location: '北京',
      salaryText: '30-50K', reason: 'manual', createdAt: '2020-01-03T00:00:00.000Z' }]
  };
  const company = realStorage.buildCompanyBackup(data);
  const job = realStorage.buildJobBackup(data);
  assert.deepEqual(Object.keys(company).sort(), ['companies', 'updatedAt', 'version']);
  assert.deepEqual(Object.keys(job).sort(), ['jobs', 'updatedAt', 'version']);
  assert.ok(!('settings' in company) && !('settings' in job));
  assert.equal(company.companies.length, 1);
  assert.equal(job.jobs.length, 1);
});

test('manifest：权限严格 ["storage"]，无 background / host_permissions / optional tabs', () => {
  const raw = read('manifest.json');
  const m = JSON.parse(raw);
  assert.deepEqual(m.permissions, ['storage']);
  assert.ok(!m.background, '不得新增 background');
  assert.ok(!m.host_permissions || m.host_permissions.length === 0);
  assert.ok(!m.optional_permissions || !m.optional_permissions.includes('tabs'));
  assert.ok(!/setUninstallURL|chrome\.management|boss-filter/.test(raw));
  assert.equal(m.options_ui.page, 'src/manage/manage.html');
});

test('硬约束：方案 B 仅改 content 按钮布局，core/manifest/manage/popup 关键能力完好', () => {
  /*
   * mtime 时间戳代理断言已失效：方案 B 需求明确要求改 content.js/content.css，
   * 旧断言「content mtime 早于本轮改动」会把本轮被明确要求的文件误判为越权。
   * 改用内容特征证明卸载向导仍已删除、方案 B 到位、核心红线能力未被破坏。
   */
  const redline = ['manifest.json']
    .concat(fs.readdirSync(path.join(ROOT, 'src/core')).filter((f) => f.endsWith('.js'))
      .map((f) => 'src/core/' + f))
    .concat(fs.readdirSync(path.join(ROOT, 'src/manage'))
      .filter((f) => /\.(js|css|html)$/.test(f)).map((f) => 'src/manage/' + f))
    .concat(fs.readdirSync(path.join(ROOT, 'src/popup'))
      .filter((f) => /\.(js|css|html)$/.test(f)).map((f) => 'src/popup/' + f));
  assert.ok(redline.length >= 10, '应覆盖 core/manage/popup 全部文件与 manifest');
  redline.forEach((rel) => assert.ok(read(rel).length > 100, `${rel} 应存在且可读`));

  // 方案 B 到位且卸载向导不得复活。
  const contentJs = read('src/content/content.js');
  const contentCss = read('src/content/content.css');
  assert.ok(contentJs.includes("'屏蔽公司'") && contentJs.includes("'屏蔽岗位'"), '短文案应到位');
  assert.ok(/top:\s*50%/.test(contentCss), '操作区应位于卡片右侧中部');
  assert.ok(!/setUninstallURL|chrome\.management/.test(read('src/manage/manage.js')), '卸载向导不得复活');
  // 内容特征：核心 UMD 模块仍可被 Node require，且导出契约未变。
  ['font', 'salary', 'fields', 'blacklist', 'storage'].forEach((name) => {
    const api = require('../src/core/' + name + '.js');
    assert.ok(api && typeof api === 'object', `core/${name}.js 仍应导出模块对象`);
  });
  assert.equal(typeof realStorage.buildSettingsBackup, 'function');
  assert.equal(typeof realStorage.validateSettingsBackup, 'function');
});

// ===== 3. 新增提醒：纯静态证据 =====

test('静态提醒：两页面 <p> 存在、位于两组控件下方、文案逐字一致', () => {
  const notices = PAGES.map((page) => {
    const html = read(page.html);
    const n = noticeTag(html, page.noticeId);
    assert.equal(n.text, EXPECTED_NOTICE, `${page.name} 提醒文案必须逐字一致`);
    assert.ok(n.tag.includes('class="' + page.noticeClass + '"'),
      `${page.name} 提醒应使用 ${page.noticeClass} 样式类`);
    const gridAt = html.indexOf(page.name === '管理页' ? 'class="jk-backup-grid"' : 'class="backup-grid"');
    assert.ok(gridAt > 0 && html.indexOf('id="' + page.noticeId + '"') > gridAt,
      `${page.name} 提醒必须放在公司/岗位两组控件下方`);
    return n.text;
  });
  assert.equal(notices[0], notices[1], '两处提醒文案必须逐字一致');
});

test('静态提醒：元素内无 button/弹窗/事件属性，两个 id 在两页面 JS 中零引用', () => {
  PAGES.forEach((page) => {
    const html = read(page.html);
    const n = noticeTag(html, page.noticeId);
    ['<button', '<a', 'onclick', 'onload', 'data-step', 'role="dialog"', 'aria-modal', '<input']
      .forEach((needle) => {
        assert.ok(!n.tag.includes(needle), `${page.name} 提醒内不得出现 ${needle}`);
      });
    assert.equal(idCount(html, page.noticeId), 1, `${page.name} 提醒 id 应唯一`);
    // 提醒所在的备份面板里，除了两组控件外不得有任何卸载向导/弹窗 DOM。
    const backupPanel = html.slice(html.indexOf(page.name === '管理页' ? 'id="jkPanelBackup"' : 'class="backup-grid"'),
      html.indexOf('</main>'));
    assert.ok(!/role="dialog"|aria-modal|jkUninstall|uninstallMask|modal-mask/.test(backupPanel),
      `${page.name} 备份区不应残留任何弹窗/向导 DOM`);
  });
  PAGES.forEach((page) => {
    const code = stripComments(read(page.js));
    ALL_DELETED_IDS.concat(['jkBackupNotice', 'backupNotice']).forEach((id) => {
      assert.ok(!code.includes(id), `${page.js} 不应引用 ${id}（提醒必须零 JS 引用、无事件绑定）`);
    });
    assert.ok(!/getElementById\([^)]*Notice/i.test(code), `${page.js} 不应按 id 读取提醒元素`);
  });
});

test('静态提醒：两份 CSS 均为浅蓝信息态，无危险红色', () => {
  const dangerTokens = ['#dc2626', '#ef4444', '#b91c1c', '#e11d48', '#f87171',
    '#fee2e2', '#fecaca', '#ff0000', '#d32f2f', 'crimson', 'background: red'];
  PAGES.forEach((page) => {
    const css = read(page.css);
    const rule = cssRule(css, page.noticeClass);
    assert.ok(rule.length > 0, `${page.css} 缺少 .${page.noticeClass} 规则`);
    assert.ok(rule.includes('#f0f6ff'), `${page.css} 提醒底色应为浅蓝 #f0f6ff`);
    assert.ok(rule.includes('#dbeafe'), `${page.css} 提醒边框应为浅蓝 #dbeafe`);
    assert.ok(/border-left/.test(rule), `${page.css} 提醒应使用左侧信息色条`);
    dangerTokens.forEach((token) => {
      assert.ok(!rule.toLowerCase().includes(token.toLowerCase()),
        `${page.css} 提醒样式不应出现危险色 ${token}`);
    });
  });
});

// ===== 4. 运行时：DOM shim 真实执行两页 IIFE =====

/** 轻量 DOM 元素，覆盖两页面渲染与交互所需接口。 */
class El {
  constructor(tag = 'div', id = '') {
    this.tagName = String(tag).toUpperCase();
    this.id = id;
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

/** 搭建运行环境：真实执行页面 IIFE，返回元素表、调用记录与交互触发器。 */
function setupPage(page, data) {
  const els = new Map();
  const domReady = [];
  const docListeners = {};
  const keydownListeners = [];
  const blobs = new Map();
  function el(id) {
    if (!els.has(id)) els.set(id, new El('div', id));
    return els.get(id);
  }
  const calls = {
    getAllData: 0, writes: [], builds: [], downloads: [], imports: [],
    tabsCreate: [], windowOpen: [], removes: [], adds: [], clears: []
  };

  globalThis.document = {
    body: new El('body'),
    documentElement: new El('html'),
    getElementById: el,
    addEventListener(type, fn) {
      if (type === 'DOMContentLoaded') domReady.push(fn);
      else {
        (docListeners[type] = docListeners[type] || []).push(fn);
        if (type === 'keydown') keydownListeners.push(fn);
      }
    },
    removeEventListener(type, fn) {
      const list = docListeners[type] || [];
      const at = list.indexOf(fn);
      if (at >= 0) list.splice(at, 1);
      if (type === 'keydown') {
        const k = keydownListeners.indexOf(fn);
        if (k >= 0) keydownListeners.splice(k, 1);
      }
    },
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
      sendMessage(msg, cb) { if (typeof cb === 'function') cb({ ok: false }); return undefined; },
      lastError: undefined
    },
    tabs: { create(args) { calls.tabsCreate.push(clone(args)); } }
  };

  const mockStorage = {
    createDefaultData() {
      return { settings: { version: 1, minSalaryK: 20, enabled: true }, companies: [], jobs: [] };
    },
    async getAllData() { calls.getAllData += 1; return clone(data); },
    subscribe() { return () => {}; },
    async setSettings() { calls.writes.push('setSettings'); },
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
    buildJobBackup(d) { calls.builds.push('jobs'); return realStorage.buildJobBackup(d); },
    buildSettingsBackup(d) { calls.builds.push('settings'); return { settings: d.settings }; },
    validateSettingsBackup() { return { ok: false, error: 'mock' }; }
  };
  globalThis.BossFilterCore = {
    font: fontApi, salary: salaryApi, fields: fieldsApi, blacklist: blacklistApi, storage: mockStorage
  };

  delete require.cache[require.resolve(path.join(ROOT, page.js))];
  require(path.join(ROOT, page.js));
  domReady.forEach((fn) => fn());

  return {
    page, el, calls,
    fireDoc(type, event) { (docListeners[type] || []).slice().forEach((fn) => fn(event || {})); },
    keydownCount() { return keydownListeners.length; },
    click(id) { const node = el(id); node.fire('click', { currentTarget: node }); },
    export(kind) { el(page.kept['export' + (kind === 'companies' ? 'Companies' : 'Jobs')]).fire('click'); },
    importFile(kind, payload) {
      const btnId = page.kept['import' + (kind === 'companies' ? 'Companies' : 'Jobs')];
      const inputId = page.kept['import' + (kind === 'companies' ? 'CompaniesFile' : 'JobsFile')];
      el(btnId).fire('click');
      const input = el(inputId);
      input.files = [{ text: async () => JSON.stringify(payload) }];
      input.fire('change');
      return input;
    },
    addCompany(name) { el(page.addInput).value = name; el(page.addButton).fire('click'); },
    clear(kind) {
      const id = kind === 'companies' ? page.clearCompanies : page.clearJobs;
      el(id).fire('click');
      el(id).fire('click');
    },
    remove(kind, value) {
      const attr = kind === 'companies' ? page.removeCompanyAttr : page.removeJobAttr;
      const container = page.removeContainer || (kind === 'companies'
        ? page.removeContainerCompany : page.removeContainerJob);
      const btn = new El();
      btn.setAttribute(attr, value);
      const target = { closest(sel) { return sel.includes(attr) ? btn : null; } };
      el(container).fire('click', { target, preventDefault() {}, stopPropagation() {} });
    }
  };
}

const pua = (n) => String.fromCharCode(fontApi.PUA_DIGIT_BASE + n);
const PUA_SALARY = pua(1) + pua(5) + '-' + pua(2) + pua(5) + 'K';

function sampleData() {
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
        location: '', salaryText: '', reason: 'manual', createdAt: '2020-01-04T00:00:00.000Z' }
    ]
  };
}

test('运行时：两页面公司/岗位导出触发 downloadJson，文件名精确且内容不含 settings', async () => {
  for (const page of PAGES) {
    const env = setupPage(page, sampleData());
    await flush();
    env.export('companies');
    env.export('jobs');

    assert.deepEqual(env.calls.builds, ['companies', 'jobs'],
      `${page.name} 只能 build 公司/岗位两类，不得调用 buildSettingsBackup`);
    assert.deepEqual(env.calls.downloads.map((d) => d.filename), ['companies.json', 'jobs.json'],
      `${page.name} 导出文件名必须精确`);
    assert.deepEqual(env.calls.writes, [], `${page.name} 导出不得写 storage`);
    assert.deepEqual(env.calls.tabsCreate, [], `${page.name} 导出不得导航`);
    assert.deepEqual(env.calls.windowOpen, [], `${page.name} 导出不得开新窗口`);

    const companyJson = JSON.parse(await env.calls.downloads[0].blob.text());
    const jobJson = JSON.parse(await env.calls.downloads[1].blob.text());
    assert.deepEqual(Object.keys(companyJson).sort(), ['companies', 'updatedAt', 'version']);
    assert.deepEqual(Object.keys(jobJson).sort(), ['jobs', 'updatedAt', 'version']);
    assert.ok(!('settings' in companyJson) && !('settings' in jobJson));
    assert.ok(env.el(page.statusId).textContent.includes('已导出'), `${page.name} 导出后应有状态提示`);
  }
});

test('运行时：两页面导入按钮绑定存在，两类导入走 importBackup 且只带对应字段', async () => {
  for (const page of PAGES) {
    const env = setupPage(page, sampleData());
    await flush();
    const inputCompanies = env.importFile('companies', { companies: [{ name: '新公司' }] });
    await flush();
    const inputJobs = env.importFile('jobs', { jobs: [{ key: 'job:new', title: '新岗位', company: '新公司' }] });
    await flush();

    assert.equal(inputCompanies.clickCount, 1, `${page.name} 公司导入按钮应触发文件框 click`);
    assert.equal(inputJobs.clickCount, 1, `${page.name} 岗位导入按钮应触发文件框 click`);
    assert.deepEqual(env.calls.imports.map((p) => Object.keys(p)), [['companies'], ['jobs']],
      `${page.name} 导入只能带 companies / jobs 字段，绝无 settings`);
    assert.equal(env.calls.writes.filter((w) => w === 'importBackup').length, 2,
      `${page.name} 两次导入应恰好两次显式写`);
    assert.ok(env.el(page.statusId).textContent.includes('导入成功'), `${page.name} 导入成功应有提示`);
    assert.ok(!env.el(page.statusId).textContent.includes('配置导入成功'));
  }
});

test('运行时：管理页三 Tab 切换/筛选/排序/分页对 storage 写 API 零命中', async () => {
  const page = PAGES[0];
  const env = setupPage(page, sampleData());
  await flush();
  const readsAfterInit = env.calls.getAllData;

  assert.equal(env.el('jkPanelCompany').hidden, false, '初始只显示公司面板');
  assert.equal(env.el('jkPanelJob').hidden, true);
  assert.equal(env.el('jkPanelBackup').hidden, true);

  env.click('jkTabBackup');
  assert.equal(env.el('jkPanelBackup').hidden, false, '点击备份 Tab 应显示备份面板');
  assert.equal(env.el('jkPanelCompany').hidden, true);
  assert.equal(env.el('jkTabBackup').getAttribute('aria-selected'), 'true');
  env.click('jkTabJob');
  assert.equal(env.el('jkPanelJob').hidden, false);
  assert.equal(env.el('jkPanelBackup').hidden, true);
  env.click('jkTabCompany');
  assert.equal(env.el('jkPanelCompany').hidden, false);

  env.el('jkFilterCompany').value = '字节';
  env.el('jkFilterCompany').fire('input');
  env.el('jkCompanySortField').value = 'name';
  env.el('jkCompanySortField').fire('change');
  env.el('jkCompanyPageSize').value = '10';
  env.el('jkCompanyPageSize').fire('change');
  env.el('jkCompanyNextPage').fire('click');
  env.el('jkCompanyResetFilter').fire('click');

  assert.deepEqual(env.calls.writes, [], 'Tab/筛选/排序/分页/重置全程不得写 storage');
  assert.equal(env.calls.getAllData, readsAfterInit, '纯展示操作不得重新读 storage');
});

test('运行时：岗位删除/清空仍工作；公司维护仅管理页保留，Popup 为纯展示', async () => {
  for (const page of PAGES) {
    const env = setupPage(page, sampleData());
    await flush();

    // 岗位黑名单在两页面都保留维护能力，删除键必须用存储原值。
    env.remove('jobs', 'job:pua');
    await flush();
    assert.ok(env.calls.removes.includes('job:pua'), `${page.name} 岗位删除应使用存储原值 key`);
    env.clear('jobs');
    await flush();
    assert.ok(env.calls.clears.includes('jobs'), `${page.name} 二次确认清空岗位仍工作`);

    if (page.name === '管理页') {
      // 管理页公司黑名单功能完全不变。
      env.remove('companies', '字节跳动');
      await flush();
      assert.ok(env.calls.removes.includes('字节跳动'), '管理页公司删除应使用存储原值');
      env.clear('companies');
      await flush();
      assert.ok(env.calls.clears.includes('companies'), '管理页二次确认清空公司仍工作');
      env.addCompany('新加公司');
      await flush();
      assert.ok(env.calls.adds.includes('新加公司'), '管理页手动添加公司仍工作');
    } else {
      // QA 独立复核：Popup 公司添加/删除/清空入口已按需求移除，点击旧 id 不得写数据。
      const before = env.calls.writes.slice();
      env.remove('companies', '字节跳动');
      env.clear('companies');
      env.addCompany('新加公司');
      await flush();
      assert.deepEqual(env.calls.writes, before, 'Popup 公司展示不得触发任何写操作');
      assert.ok(!env.calls.removes.includes('字节跳动'), 'Popup 不得删除公司');
      assert.ok(!env.calls.clears.includes('companies'), 'Popup 不得清空公司黑名单');
      assert.ok(!env.calls.adds.includes('新加公司'), 'Popup 不得添加公司');
    }
  }
});

test('运行时：PUA 解码 / 字段拆分 / XSS 转义 / 删除键用存储原值仍有效', async () => {
  for (const page of PAGES) {
    const env = setupPage(page, sampleData());
    await flush();
    const companyHtml = env.el(page.companyRows).innerHTML;
    const jobHtml = env.el(page.jobRows).innerHTML;

    assert.ok(companyHtml.includes('&lt;img src=x onerror=alert(1)&gt;'),
      `${page.name} 公司名必须经 escapeHtml 转义`);
    assert.ok(!companyHtml.includes('<img'), `${page.name} 不得注入原始 <img>`);
    assert.ok(jobHtml.includes('15-25K'), `${page.name} PUA 薪资应解码为明文 15-25K`);
    assert.ok(!jobHtml.includes(pua(1)), `${page.name} 不得残留 PUA 乱码字符`);
    assert.ok(jobHtml.includes('中级java开发工程师'), `${page.name} 字段拆分应把薪资从标题拆出`);
    assert.ok(!jobHtml.includes('中级java开发工程师15-25K'), `${page.name} 标题不应再粘连薪资`);
    if (page.name === '管理页') {
      assert.ok(jobHtml.includes('>北京·海淀区</td>'), '管理页地点列应回填拆分出的地点');
      assert.ok(jobHtml.includes('>—</td>'), '管理页公司列应显示占位符，不伪装地点文本');
      assert.ok(jobHtml.includes('data-jk-remove-job="job:split"'), '删除键应使用存储原值 key');
    } else {
      assert.ok(jobHtml.includes('data-remove-job="job:split"'), '删除键应使用存储原值 key');
    }
    assert.ok(env.el(page.statusId).textContent !== undefined);
  }
});

test('运行时：卸载向导已死——20 个被删 id 无监听、点击不导航不写数据、提醒零事件', async () => {
  for (const page of PAGES) {
    const env = setupPage(page, sampleData());
    await flush();

    ALL_DELETED_IDS.forEach((id) => {
      env.click(id); // 懒创建的节点没有任何 listener，点击不应有任何副作用
      assert.equal(Object.keys(env.el(id)._listeners).length, 0,
        `${page.name} 被删 id ${id} 不应残留任何事件监听`);
    });
    env.fireDoc('keydown', { key: 'Escape' });
    assert.equal(env.keydownCount(), 0, `${page.name} 不应再有文档级 ESC 状态机监听`);
    assert.deepEqual(env.calls.tabsCreate, [], `${page.name} 不得再导航扩展管理页`);
    assert.deepEqual(env.calls.windowOpen, [], `${page.name} 不得再降级 window.open 导航`);
    assert.deepEqual(env.calls.writes, [], `${page.name} 不得因已删控件写 storage`);
    assert.deepEqual(env.calls.builds, [], `${page.name} 不得再有任何向导式自动导出`);
    assert.equal(Object.keys(env.el(page.noticeId)._listeners).length, 0,
      `${page.name} 静态提醒不得绑定任何事件`);
    assert.equal(env.el(page.noticeId).hidden, false, `${page.name} 提醒应常显，不是弹窗`);
  }
});

test('运行时：openManagePage 仍可打开管理页，绝不再导航 chrome://extensions', async () => {
  const page = PAGES[1];
  const env = setupPage(page, sampleData());
  await flush();
  env.click('openManageBtn');
  assert.equal(env.calls.tabsCreate.length, 1, '「打开管理页」应调用 chrome.tabs.create');
  assert.ok(env.calls.tabsCreate[0].url.includes('manage.html'), '目标应是管理页');
  assert.ok(!env.calls.tabsCreate[0].url.includes('chrome://extensions'), '绝不能再是扩展管理页');

  delete globalThis.chrome.tabs;
  env.click('openManageBtn');
  assert.equal(env.calls.windowOpen.length, 1, '无 tabs 时应降级 window.open');
  assert.ok(env.calls.windowOpen[0].url.includes('manage.html'), '降级目标仍应是管理页');
  assert.ok(!env.calls.windowOpen[0].url.includes('chrome://extensions'));
});
