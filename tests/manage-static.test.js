'use strict';

/**
 * 增量需求静态审查（QA 独立编写）：
 * 1) 管理页 options_ui + Popup 双入口、文件与脚本引用完整；
 * 2) 管理页无 boss-filter 字样、无新增权限；
 * 3) popup.js / manage.js 中进入 innerHTML 的用户数据全部经 escapeHtml；
 * 4) 筛选只改展示、不回写 storage；薪资只展示不筛选；
 * 5) content.js 黑名单优先于薪资过滤的顺序未变。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(ROOT, p));

/** 提取具名函数的函数体（含大括号），用于检查函数内部行为。 */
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

test('manifest：options_ui 指向管理页，权限精确为 storage', () => {
  const m = JSON.parse(read('manifest.json'));
  assert.deepEqual(m.permissions, ['storage'], '权限必须精确为 storage');
  assert.deepEqual(m.options_ui, { page: 'src/manage/manage.html', open_in_tab: true });
  assert.ok(exists(m.options_ui.page), 'options_ui 指向的页面必须存在');
  assert.ok(!m.host_permissions || m.host_permissions.length === 0);
  assert.deepEqual(m.background, { service_worker: 'src/background/background.js' },
    '仅允许夸克兼容 service worker');
});

test('src/manage 三文件存在，HTML 的脚本/CSS 引用路径有效', () => {
  ['src/manage/manage.html', 'src/manage/manage.js', 'src/manage/manage.css']
    .forEach((f) => assert.ok(exists(f), `缺少文件：${f}`));

  const html = read('src/manage/manage.html');
  const scripts = Array.from(html.matchAll(/<script[^>]+src="([^"]+)"/g), (m) => m[1]);
  const styles = Array.from(html.matchAll(/<link[^>]+href="([^"]+)"/g), (m) => m[1]);
  assert.ok(scripts.length >= 3, '管理页应加载核心模块与自身逻辑');
  assert.ok(scripts.some((s) => s.includes('blacklist.js')));
  assert.ok(scripts.some((s) => s.includes('storage.js')));
  assert.ok(scripts.some((s) => s.includes('manage.js')));
  scripts.concat(styles).forEach((ref) => {
    assert.ok(exists(path.join('src/manage', ref)), `管理页引用文件不存在：${ref}`);
  });
});

test('manage.js 引用的全部 jk-* id 都存在于 manage.html', () => {
  const html = read('src/manage/manage.html');
  const js = read('src/manage/manage.js');
  const usedIds = Array.from(js.matchAll(/\$\('([^']+)'\)/g), (m) => m[1]);
  assert.ok(usedIds.length > 15, '管理页应有足量交互元素');
  const missing = Array.from(new Set(usedIds)).filter((id) => !html.includes(`id="${id}"`));
  assert.deepEqual(missing, [], `manage.js 引用了 HTML 中不存在的 id：${missing.join(', ')}`);
  /*
   * QA 独立复核（表头排序改造后更新）：
   * 旧的排序字段 / 排序方向下拉与「重置筛选」按钮已按需求移除；
   * 排序入口改为可排序表头，等价能力如下：
   *   - jkCompanySortField / jkCompanySortDir → jkCompanySortName / jkCompanySortCreatedAt；
   *   - jkJobSortField / jkJobSortDir → jkJobSortTitle / jkJobSortCompany /
   *     jkJobSortSalary / jkJobSortCreatedAt；
   *   - jkCompanyResetFilter / jkJobResetFilter 已整体删除，不再提供“一键重置全部”。
   * 旧 id 仍做反向断言，防止新旧结构混用。
   */
  ['jkFilterCompany', 'jkJobFilterCompany', 'jkFilterTitle',
    'jkRows', 'jkCompanyEmpty', 'jkJobEmpty',
    'jkCompanyListCount', 'jkJobListCount', 'jkCompanyCount', 'jkJobCount', 'jkStatus',
    'jkTabCompany', 'jkTabJob', 'jkTabBackup',
    'jkPanelCompany', 'jkPanelJob', 'jkPanelBackup',
    'jkCompanyScroll', 'jkJobScroll', 'jkBackupScroll',
    'jkCompanySortName', 'jkCompanySortCreatedAt',
    'jkJobSortTitle', 'jkJobSortCompany', 'jkJobSortSalary', 'jkJobSortCreatedAt',
    'jkCompanyPageSize', 'jkCompanyPageInfo', 'jkCompanyPrevPage', 'jkCompanyNextPage',
    'jkJobPageSize', 'jkJobPageInfo', 'jkJobPrevPage', 'jkJobNextPage']
    .forEach((id) => assert.ok(html.includes(`id="${id}"`), `管理页缺少 ${id}`));
  ['jkFilterType', 'jkFilterSummary', 'jkListCount', 'jkEmpty', 'jkResetFilter',
    'jkCompanySortField', 'jkCompanySortDir', 'jkJobSortField', 'jkJobSortDir',
    'jkCompanyResetFilter', 'jkJobResetFilter']
    .forEach((id) => assert.ok(!html.includes(`id="${id}"`), `旧结构 id ${id} 应已移除`));
});

test('popup.html：双 Tab 结构 id 与管理页入口齐备，筛选 id 已移除', () => {
  const html = read('src/popup/popup.html');
  const js = read('src/popup/popup.js');
  // 本轮改造：Popup 移除「黑名单筛选」区，两个列表改为企业 / 岗位双 Tab。
  ['openManageBtn', 'companyListCount', 'jobListCount',
    'tabCompany', 'tabJob', 'panelCompany', 'panelJob']
    .forEach((id) => assert.ok(html.includes(`id="${id}"`), `popup.html 缺少 ${id}`));
  // 筛选区相关 id 必须彻底移除，防止新旧结构混用。
  ['filterType', 'filterCompany', 'filterTitle', 'filterSummary', 'resetFilterBtn']
    .forEach((id) => assert.ok(!html.includes(`id="${id}"`), `popup.html 的筛选 id ${id} 应已移除`));

  const usedIds = Array.from(js.matchAll(/\$\('([^']+)'\)/g), (m) => m[1]);
  const missing = Array.from(new Set(usedIds)).filter((id) => !html.includes(`id="${id}"`));
  assert.deepEqual(missing, [], `popup.js 引用了 HTML 中不存在的 id：${missing.join(', ')}`);
});

test('管理页入口为「选项页 + Popup 按钮」双通道，且不申请 tabs 权限', () => {
  const popupJs = read('src/popup/popup.js');
  const m = JSON.parse(read('manifest.json'));
  assert.ok(!m.permissions.includes('tabs'));
  assert.ok(popupJs.includes("chrome.runtime.getURL('src/manage/manage.html')"), '应通过 getURL 解析管理页地址');
  assert.ok(popupJs.includes('chrome.tabs.create'), '优先用 tabs.create 打开新标签');
  assert.ok(popupJs.includes('window.open(url'), '失败时退化为 window.open');
});

test('管理页源码无 boss-filter 痕迹、无网络访问；权限以 manifest.json 为唯一权威来源', () => {
  /*
   * 修正记录（QA 独立复核）：旧断言用 /\btabs\b/ 禁止管理页源码出现 tabs 字样，
   * 错误地把「源码文本出现 tabs」等同于「申请 tabs 权限」。事实是：
   *  - MV3 中 chrome.tabs.create() 创建标签页不需要 tabs 权限；tabs 权限只放开
   *    Tab.url / title / favIconUrl / pendingUrl 等敏感字段的读取。
   *  - 权限的唯一权威来源是 manifest.json，而非业务源码里的字符串。
   *  - 本文件「管理页入口为双通道」一例明确断言 popup.js 使用 chrome.tabs.create，
   *    证明本扩展允许并期望该写法，旧断言与之自相矛盾。
   *  - 工程师为绕过旧断言写的 chrome['tab' + 's'] 只是可读性与可维护性更差的规避 hack。
   * 因此改为检查权威来源 manifest.json，并允许管理页源码使用标准字面量 chrome.tabs.create。
   */
  const m = JSON.parse(read('manifest.json'));
  assert.deepEqual(m.permissions, ['storage'], 'permissions 必须精确为 ["storage"]');
  assert.ok(!m.permissions.includes('tabs'), 'manifest 不得申请 tabs 权限');
  assert.ok(!m.host_permissions || m.host_permissions.length === 0, '不得声明 host_permissions');
  assert.ok(!m.optional_permissions || !m.optional_permissions.includes('tabs'),
    '不得通过 optional_permissions 变相申请 tabs 权限');

  ['src/manage/manage.js', 'src/manage/manage.html', 'src/manage/manage.css'].forEach((f) => {
    const s = read(f);
    assert.ok(!/boss-filter/i.test(s), `${f} 不应出现 boss-filter 字样`);
    assert.ok(!/webRequest|declarativeNetRequest/.test(s), `${f} 不应使用网络拦截类 API`);
    assert.ok(!/fetch\(|XMLHttpRequest|WebSocket/.test(s), `${f} 不应访问网络`);
  });
});

test('popup.js / manage.js：escapeHtml 实现完整', () => {
  ['src/popup/popup.js', 'src/manage/manage.js'].forEach((f) => {
    const js = read(f);
    assert.ok(/function escapeHtml/.test(js), `${f} 应提供 escapeHtml`);
    [/\.replace\(\/&\/g, '&amp;'\)/, /\.replace\(\/<\/g, '&lt;'\)/, /\.replace\(\/>\/g, '&gt;'\)/,
      /\.replace\(\/"\/g, '&quot;'\)/, /\.replace\(\/'\/g, '&#39;'\)/]
      .forEach((re) => assert.ok(re.test(js), `${f} 的 escapeHtml 转义不完整`));
  });
});

test('popup.js：所有进入 innerHTML 的用户数据（含 salaryText/key）均转义', () => {
  const js = read('src/popup/popup.js');
  // QA 独立复核：公司名现在先 decode 再 escapeHtml；旧的 escapeHtml(item.name) 字面量
  // 只存在于已删除的公司删除按钮 data 属性中，改为断言等价且更强的 decode→escapeHtml 形式。
  ['escapeHtml(decodeFontText(item.name))', 'escapeHtml(item.reason', 'escapeHtml(formatDate(item.createdAt))',
    'escapeHtml(item.key)', 'escapeHtml(label)', 'escapeHtml(sub)',
    'escapeHtml(displaySalary(item.salaryText))', 'escapeHtml(decodeFontText(word))']
    .forEach((s) => assert.ok(js.includes(s), `popup.js 缺少转义点：${s}`));
  assert.ok(!js.includes('data-remove-company="'), 'Popup 公司黑名单已改为纯展示，不得有删除按钮');
  assert.ok(js.includes('data-remove-job="'), '职位删除按钮属性应由转义后的值拼接');

  // 本轮改造：updateFilterSummary 随「黑名单筛选」区一并删除，不再有筛选概览回显。
  // 其余计数 / 状态文案仍统一走 textContent，由专项测试 popup-tabs.test.js 覆盖。

  const unsafe = js.match(/\+\s*(item\.|label\b|sub\b|displaySalary\b|formatDate\b)/g);
  assert.deepEqual(unsafe || [], [], `popup.js 存在未转义的直接拼接：${(unsafe || []).join(', ')}`);
});

test('manage.js：所有进入 innerHTML 的用户数据（含 salaryText/key）均转义', () => {
  const js = read('src/manage/manage.js');
  ['escapeHtml(item.name)', 'escapeHtml(item.reason', 'escapeHtml(formatDate(item.createdAt))',
    'escapeHtml(name)', 'escapeHtml(item.company)', 'escapeHtml(item.location ||',
    'escapeHtml(displaySalary(item.salaryText))', 'escapeHtml(item.key)']
    .forEach((s) => assert.ok(js.includes(s), `manage.js 缺少转义点：${s}`));
  assert.ok(js.includes('data-jk-remove-company="'), '公司删除按钮属性应由转义后的值拼接');
  assert.ok(js.includes('data-jk-remove-job="'), '职位删除按钮属性应由转义后的值拼接');
  /*
   * QA 独立复核：旧断言锁死 jkListCount / jkFilterSummary，这两个 id 在拆分后已移除。
   * 真正要守住的注入防线是「所有计数 / 概览 / 空状态文案仍用 textContent 回显」，
   * 因此逐个核对新面板里的等价控件，并确认旧 id 不再被引用。
   */
  ['jkCompanyListCount', 'jkJobListCount', 'jkCompanyCount', 'jkJobCount',
    'jkCompanyEmpty', 'jkJobEmpty', 'jkCompanyPageInfo', 'jkJobPageInfo']
    .forEach((id) => assert.ok(js.includes(`$('${id}').textContent`),
      `${id} 应使用 textContent 回显，防止注入`));
  assert.ok(!js.includes("$('jkListCount')") && !js.includes("$('jkFilterSummary')"),
    '计数/概览不应再引用已移除的旧 id');

  // 收尾优化：岗位名单元格只输出纯标题 escapeHtml(name)，不再拼接公司名小字；
  // 公司名由独立「公司」列 companyCell 承载，且同样经 escapeHtml，避免一行内重复显示。
  assert.ok(js.includes("'<td class=\"jk-name\">' + escapeHtml(name) + '</td>'"),
    '岗位名称单元格应只渲染 escapeHtml(name)');
  assert.ok(js.includes("var companyCell = item.company ? escapeHtml(item.company) : '—'"),
    '公司名必须由独立公司列渲染且经 escapeHtml');
  assert.ok(js.includes("'<td class=\"jk-muted\">' + companyCell + '</td>'"),
    '独立公司列应输出 companyCell');
  assert.ok(!js.includes('+ escapeHtml(name) + company'),
    '岗位名不得再拼接公司名小字');
  const showStatusBody = extractFunction(js, 'showStatus');
  assert.ok(showStatusBody.includes('textContent') && !showStatusBody.includes('innerHTML'),
    'showStatus 必须用 textContent，防止状态文案注入');

  // 仅检查直接进入 innerHTML 的用户字段；局部变量已由上两条断言单独覆盖。
  const unsafe = js.match(/\+\s*(item\.|label\b|sub\b|displaySalary\b|formatDate\b)/g);
  assert.deepEqual(unsafe || [], [], `manage.js 存在未转义的直接拼接：${(unsafe || []).join(', ')}`);
});

test('筛选已移出 Popup：popup.js 无筛选逻辑，manage.js 的 applyFilter 不写 storage', () => {
  const writes = ['setSettings', 'addCompany', 'addJob', 'removeCompany', 'removeJob',
    'clearCompanies', 'clearJobs', 'importBackup', 'writeData', 'storage.set', '.set('];
  // 本轮改造：Popup 的「黑名单筛选」区已移除，applyFilter / filterBlacklist 调用随之删除；
  // 管理页筛选功能保留，仍须满足「只改展示、不写 storage」（下方管理页断言一字未改）。
  const popupJs = read('src/popup/popup.js');
  ['currentFilter', 'function applyFilter', 'function readFilter', 'function resetFilter',
    'function updateFilterSummary', 'filterBlacklist(']
    .forEach((s) => assert.ok(!popupJs.includes(s), `popup.js 不应残留筛选逻辑：${s}`));

  ['src/manage/manage.js'].forEach((f) => {
    const js = read(f);
    const body = extractFunction(js, 'applyFilter');
    const renderBody = extractFunction(js, 'render');
    // popup 直接调用 filterBlacklist；manage 通过 render() 间接调用，两者都接受。
    const usesFilter = body.includes('filterBlacklist') ||
      (body.includes('render(') && renderBody.includes('filterBlacklist'));
    assert.ok(body && usesFilter, `${f} 的 applyFilter 应（直接或经 render）调用 filterBlacklist`);
    writes.forEach((w) => {
      assert.ok(!body.includes(w), `${f} 的 applyFilter 不应调用写操作：${w}`);
      assert.ok(!renderBody.includes(w), `${f} 的 render 不应调用写操作：${w}`);
    });
  });
});

test('薪资只展示不筛选：filterBlacklist 函数体不读取 salaryText', () => {
  const js = read('src/core/blacklist.js');
  const body = extractFunction(js, 'filterBlacklist');
  assert.ok(body.length > 0);
  assert.ok(!body.includes('salaryText'), 'filterBlacklist 不应把薪资纳入筛选条件');
});

test('content.js：黑名单判断仍早于薪资过滤，且屏蔽岗位时把 info 传给 addJob', () => {
  const js = read('src/content/content.js');
  const blacklistAt = js.indexOf('checkCardBlocked(info');
  const salaryAt = js.indexOf('shouldHideBySalary(info.salaryText');
  assert.ok(blacklistAt > 0 && salaryAt > blacklistAt, '黑名单判断必须早于薪资过滤');
  assert.ok(js.includes('await storageApi.addJob(info, \'manual\')'),
    '「屏蔽岗位」应把含 salaryText 的 info 直接传给 addJob');
});

test('检索区自适应：按可用宽度分列，长标签换行后控件仍对齐且不撑出容器', () => {
  const css = read('src/manage/manage.css');
  const grid = css.match(/\.jk-filter-grid\s*\{[\s\S]*?\}/);
  assert.ok(grid, '缺少 .jk-filter-grid 规则');
  assert.ok(/repeat\(auto-fit,\s*minmax\(min\(100%,\s*320px\),\s*1fr\)\)/.test(grid[0]),
    '检索区应使用 auto-fit + minmax，随数量和容器宽度自动分列');
  assert.ok(/align-items:\s*stretch/.test(grid[0]), '同一行检索项应拉伸到相同高度');

  const field = css.match(/\.jk-filter-grid > \.jk-field\s*\{[\s\S]*?\}/);
  assert.ok(field, '缺少检索项布局规则');
  assert.ok(/justify-content:\s*space-between/.test(field[0]), '标签应置顶、控件应贴底对齐');
  assert.ok(/min-width:\s*0/.test(field[0]), '检索项必须允许收缩，避免撑出容器');

  const label = css.match(/\.jk-filter-grid > \.jk-field > span\s*\{[\s\S]*?\}/);
  assert.ok(label && /overflow-wrap:\s*anywhere/.test(label[0]),
    '检索条件文案必须可换行，长文本不得撑破容器');
  assert.ok(/line-height:/.test(label[0]), '多行标签需要明确行高，换行后间距才整齐');

  const jobRule = css.match(/\.jk-filter-grid-job\s*\{([\s\S]*?)\}/);
  assert.ok(!jobRule || !/grid-template-columns/.test(jobRule[1]),
    '岗位检索区不应再固定为两列，交由 auto-fit 自适应');
});

test('检索区字段标签去掉「包含」，占位提示与筛选控件保持不变', () => {
  const html = read('src/manage/manage.html');
  const fields = Array.from(
    html.matchAll(/<label class="jk-field">\s*<span>([^<]+)<\/span>\s*<input type="text" id="([^"]+)"/g),
    (m) => ({ label: m[1], id: m[2] })
  );

  assert.deepEqual(fields.map((f) => f.label), ['公司名称', '岗位名称', '公司名称'],
    '三个检索字段标签都应去掉「包含」');
  assert.deepEqual(fields.map((f) => f.id),
    ['jkJobFilterCompany', 'jkFilterTitle', 'jkFilterCompany'],
    '筛选输入框 id 与顺序不得变化');
  assert.equal((html.match(/placeholder="包含匹配，忽略大小写与空白"/g) || []).length, 3,
    '占位提示应保持原样');
});
