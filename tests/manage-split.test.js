'use strict';

/**
 * 管理页「拆表 + 历史记录展示兜底」验证（QA 独立编写）。
 * 1) 静态：公司表 / 岗位表两个独立 tbody、各自计数与空状态、共同删除委托祖先 jkRows；
 * 2) 动态：用 DOM shim 真实执行 manage.js IIFE，验证类型筛选切换两表可见性、
 *    两表删除按钮分别命中 removeCompany / removeJob；
 * 3) 历史记录兼容：title 吞薪资、company 吞地点的旧记录展示时反向拆出，
 *    key 保留存储原值，渲染不回写存储，岗位名列不再重复公司名；
 * 4) XSS：拆分后字段注入 <img onerror> + PUA，decode → normalize → escapeHtml 后无真实标签与 PUA 残留。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const fontApi = require('../src/core/font.js');
const fieldsApi = require('../src/core/fields.js');
const blacklistApi = require('../src/core/blacklist.js');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const pua = (n) => String.fromCharCode(fontApi.PUA_DIGIT_BASE + n);

const tick = () => new Promise((resolve) => setImmediate(resolve));
async function flush() { await tick(); await tick(); await tick(); }

// ===== 静态结构检查 =====

test('manage.html：公司与岗位是两个独立表格，字段表头各归其位', () => {
  const html = read('src/manage/manage.html');
  /*
   * QA 独立复核（三 Tab 重构后更新）：
   * 旧断言要求单一 jkEmpty 且位于 jkJobSection 之后。拆分后每个面板各有独立空状态
   * jkCompanyEmpty / jkJobEmpty，且各自嵌在本面板的 table-section 内——双表与空状态
   * 能力没有被削弱，反而更精确。这里按新结构核对：jkRows 仍是两表共同祖先，
   * 公司空状态在 company section 内，岗位空状态在 job section 内。
   */
  ['jkRows', 'jkCompanySection', 'jkJobSection',
    'jkCompanyRows', 'jkJobRows', 'jkCompanyEmpty', 'jkJobEmpty',
    'jkCompanyCount', 'jkJobCount'].forEach((id) => {
    assert.ok(html.includes(`id="${id}"`), `管理页缺少 ${id}`);
  });
  assert.ok(!html.includes('id="jkEmpty"'), '旧的单一 jkEmpty 应已被两个面板各自的空状态取代');

  const rowsAt = html.indexOf('id="jkRows"');
  const jobAt = html.indexOf('id="jkJobSection"');
  const jobEmptyAt = html.indexOf('id="jkJobEmpty"');
  const companyAt = html.indexOf('id="jkCompanySection"');
  const companyEmptyAt = html.indexOf('id="jkCompanyEmpty"');
  assert.ok(html.includes('<div id="jkRows" class="jk-tables">'), 'jkRows 应是两表共同容器');
  assert.ok(rowsAt > 0 && rowsAt < jobAt && jobAt < jobEmptyAt &&
    jobEmptyAt < companyAt && companyAt < companyEmptyAt,
  'jkRows 必须是两表共同祖先，两个空状态分别嵌在各自的 table-section 内（岗位在前）');

  const jobThead = html.slice(jobAt, jobEmptyAt);
  const companyThead = html.slice(companyAt, companyEmptyAt);
  assert.ok(!companyThead.includes('地点') && !companyThead.includes('屏蔽时薪资'),
    '公司表不应出现「地点 / 屏蔽时薪资」列');
  assert.ok(jobThead.includes('地点') && jobThead.includes('屏蔽时薪资'),
    '岗位表应包含「地点 / 屏蔽时薪资」列');
  assert.equal((html.match(/<tbody id=/g) || []).length, 2, '应有恰好两个独立 tbody');
  assert.ok(html.includes('id="jkCompanyRows"></tbody>') && html.includes('id="jkJobRows"></tbody>'));
});

test('三处入口均按 font → salary → fields → blacklist → storage → 业务顺序加载 fields.js', () => {
  const coreOrder = ['src/core/font.js', 'src/core/salary.js', 'src/core/fields.js',
    'src/core/blacklist.js', 'src/core/storage.js'];
  const m = JSON.parse(read('manifest.json'));
  assert.deepEqual(m.content_scripts[0].js.slice(0, 5), coreOrder, 'content_scripts 核心脚本顺序不符');
  assert.equal(m.content_scripts[0].js[5], 'src/content/content.js');

  [['src/popup/popup.html', 'popup.js'], ['src/manage/manage.html', 'manage.js']].forEach(([htmlPath, biz]) => {
    const scripts = Array.from(read(htmlPath).matchAll(/<script[^>]+src="([^"]+)"/g), (x) => x[1]);
    const idx = coreOrder.map((f) => scripts.findIndex((s) => s.endsWith(f.split('/').pop())));
    const bizIdx = scripts.findIndex((s) => s.endsWith(biz));
    assert.ok(idx.every((i) => i >= 0), `${htmlPath} 缺少核心脚本`);
    assert.ok(idx[0] < idx[1] && idx[1] < idx[2] && idx[2] < idx[3] && idx[3] < idx[4] && idx[4] < bizIdx,
      `${htmlPath} 脚本加载顺序必须让 fields.js 在业务脚本之前`);
  });
});

// ===== 运行 manage.js 的 DOM shim =====

class El {
  constructor(id = '') {
    this.id = id;
    this.innerHTML = '';
    this.textContent = '';
    this.hidden = false;
    this.value = '';
    this.className = '';
    this._attrs = {};
    this._listeners = {};
    this.children = [];
    this.files = [];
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
  addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
  fire(type, event) { (this._listeners[type] || []).forEach((fn) => fn(event || {})); }
  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null;
  }
  setAttribute(k, v) { this._attrs[k] = String(v); }
  removeAttribute(k) { delete this._attrs[k]; }
  appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; }
  click() {}
}

/** 真实执行 manage.js IIFE，返回元素表、写操作记录与交互触发器。 */
function setupManage(data, opts) {
  const options = opts || {};
  const els = new Map();
  const domReady = [];
  function el(id) {
    if (!els.has(id)) els.set(id, new El(id));
    return els.get(id);
  }
  const calls = {
    removeCompany: [], removeJob: [], addCompany: [], writes: 0
  };

  globalThis.document = {
    documentElement: new El('html'),
    body: new El('body'),
    getElementById: el,
    addEventListener(type, fn) { if (type === 'DOMContentLoaded') domReady.push(fn); },
    createElement(tag) { return new El(tag); },
    querySelector() { return null; }
  };
  globalThis.window = { setTimeout() { return 1; }, clearTimeout() {}, open() {} };

  globalThis.BossFilterCore = {
    font: fontApi,
    salary: require('../src/core/salary.js'),
    fields: options.withFields === false ? undefined : fieldsApi,
    blacklist: blacklistApi,
    storage: {
      createDefaultData() {
        return { settings: { version: 1, minSalaryK: 20, enabled: true }, companies: [], jobs: [] };
      },
      async getAllData() { return JSON.parse(JSON.stringify(data)); },
      subscribe() { return () => {}; },
      async removeCompany(name) { calls.removeCompany.push(name); },
      async removeJob(key) { calls.removeJob.push(key); },
      async addCompany(name) { calls.addCompany.push(name); calls.writes++; },
      async clearCompanies() { calls.writes++; },
      async clearJobs() { calls.writes++; },
      async importBackup() { calls.writes++; }
    }
  };

  delete require.cache[require.resolve('../src/manage/manage.js')];
  require('../src/manage/manage.js');
  domReady.forEach((fn) => fn()); // 触发 DOMContentLoaded → bindEvents + refresh

  return {
    el,
    calls,
    // 三 Tab 重构后：可见性切换入口从 jkFilterType 的 change 改为 Tab 按钮的 click。
    clickTab(value) {
      const tabIds = { company: 'jkTabCompany', job: 'jkTabJob', backup: 'jkTabBackup' };
      assert.ok(tabIds[value], `未知 Tab：${value}`);
      el(tabIds[value]).fire('click'); // switchTab → applyTabVisibility，同步保存/恢复 scrollTop
    },
    setType(value) {
      // 保留旧触发器仅为兼容其它测试；新结构不再有 jkFilterType，调用即报错以便及时发现残留。
      throw new Error('jkFilterType 已移除，请使用 clickTab：' + value);
    },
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
    }
  };
}

function sampleData() {
  return {
    settings: { version: 1, minSalaryK: 20, enabled: true },
    companies: [{ name: '字节跳动', reason: 'manual', createdAt: '2020-01-01T00:00:00.000Z' }],
    jobs: [{ key: 'jobId:legacy1', title: '算法工程师30-50K', company: '腾讯科技',
      location: '深圳', salaryText: '30-50K', reason: 'manual', createdAt: '2020-01-02T00:00:00.000Z' }]
  };
}

test('manage.js：Tab 点击切换面板可见性，且两个列表始终各自渲染数据', async () => {
  /*
   * QA 独立复核（三 Tab 重构后更新）：
   * 旧断言用 jkFilterType 的 all/company/job 三态去切两个 table-section 的 hidden。
   * 新结构里「可见性」由三个 Tab 面板承担，两个 table-section 始终渲染（隐藏面板也渲染，
   * 切 Tab 无需重新读数据）。因此改断言：面板 hidden / aria-selected / is-active 正确切换，
   * 同时验证两个 tbody 始终有各自数据——这是新结构的等价且更强的能力证明。
   */
  const env = setupManage(sampleData());
  await flush();

  const tabKeys = ['job', 'company', 'backup'];
  const panelHidden = () => {
    const panels = { company: 'jkPanelCompany', job: 'jkPanelJob', backup: 'jkPanelBackup' };
    return tabKeys.map((k) => env.el(panels[k]).hidden);
  };

  assert.deepEqual(panelHidden(), [false, true, true], '初始仅岗位面板可见');
  assert.ok(env.el('jkCompanyRows').innerHTML.includes('字节跳动'));
  assert.ok(env.el('jkJobRows').innerHTML.includes('算法工程师'));

  env.clickTab('company');
  assert.deepEqual(panelHidden(), [true, false, true], '公司 Tab：仅公司面板可见');
  assert.equal(env.el('jkTabCompany').getAttribute('aria-selected'), 'true');
  assert.equal(env.el('jkTabJob').getAttribute('aria-selected'), 'false');
  assert.ok(env.el('jkTabCompany').classList.contains('is-active'), '激活 Tab 应有 is-active 高亮');
  assert.ok(!env.el('jkTabJob').classList.contains('is-active'));
  assert.ok(env.el('jkCompanyRows').innerHTML.includes('字节跳动'), '隐藏的岗位数据不应影响公司列表');

  env.clickTab('backup');
  assert.deepEqual(panelHidden(), [true, true, false], '备份 Tab：仅备份面板可见');
  assert.ok(env.el('jkJobRows').innerHTML.includes('算法工程师'), '切到备份 Tab 后列表数据仍在');

  env.clickTab('job');
  assert.deepEqual(panelHidden(), [false, true, true], '岗位 Tab：岗位面板恢复可见');
  assert.ok(env.el('jkJobRows').innerHTML.includes('算法工程师'), '切回后岗位数据原样保留');
});

test('manage.js：两表删除委托分别命中 removeCompany / removeJob', async () => {
  const env = setupManage(sampleData());
  await flush();

  env.clickRemove('company', '字节跳动');
  await flush();
  assert.deepEqual(env.calls.removeCompany, ['字节跳动'], '公司表删除应调用 removeCompany');
  assert.deepEqual(env.calls.removeJob, [], '公司表删除不得误调用 removeJob');

  env.clickRemove('job', 'jobId:legacy1');
  await flush();
  assert.deepEqual(env.calls.removeJob, ['jobId:legacy1'], '岗位表删除应调用 removeJob 并传存储原键');
  assert.deepEqual(env.calls.removeCompany, ['字节跳动'], '岗位表删除不得追加公司删除');
});

test('manage.js：历史混合文本记录展示兜底——地点/薪资有值、key 原值、不回写存储、公司名不重复', async () => {
  const data = sampleData();
  data.jobs = [
    {
      key: 'jobId:legacyMix', title: '中级java开发工程师15-25K',
      company: '北京·海淀区·紫竹桥', location: '', salaryText: '',
      reason: 'manual', createdAt: '2020-02-02T00:00:00.000Z'
    },
    {
      key: 'jobId:legacyCompany', title: '算法工程师40-60K',
      company: '字节跳动科技有限公司', location: '', salaryText: '',
      reason: 'manual', createdAt: '2020-02-03T00:00:00.000Z'
    }
  ];
  const env = setupManage(data);
  await flush();

  /*
   * QA 独立复核：新结构默认排序为 createdAt desc（最新在前），因此两条 2020-02-02 /
   * 2020-02-03 的记录默认呈反序。经核对两条记录的名字、拆出的薪资/地点、删除键均正确，
   * 拆分与展示功能未被破坏——差异纯由排序默认值改变造成。
   * 为保持本测试原本「按插入顺序核对字段拆分」的意图，这里显式切到 createdAt 升序，
   * 而不是放宽为集合比较；默认降序行为另在 tabs.test.js 中单独验证。
   */
  env.el('jkJobSortField').value = 'createdAt';
  env.el('jkJobSortField').fire('change');
  env.el('jkJobSortDir').value = 'asc';
  env.el('jkJobSortDir').fire('change');

  const jobHtml = env.el('jkJobRows').innerHTML;
  const nameCells = Array.from(jobHtml.matchAll(/<td class="jk-name">([\s\S]*?)<\/td>/g), (m) => m[1]);

  assert.deepEqual(nameCells, ['中级java开发工程师', '算法工程师'],
    '升序下岗位名单元格应为纯岗位名，不含薪资与公司小字');
  assert.ok(jobHtml.includes('>北京·海淀区·紫竹桥</td>'), '历史地点应从 company 混合文本拆出并显示');
  assert.ok(jobHtml.includes('>15-25K</td>'), '历史薪资应从 title 混合文本拆出并显示');
  assert.ok(jobHtml.includes('data-jk-remove-job="jobId:legacyMix"'), '删除键应为存储原值');
  assert.ok(jobHtml.includes('data-jk-remove-job="jobId:legacyCompany"'));
  assert.ok(nameCells.every((cell) => !cell.includes('字节跳动')), '岗位名列不得重复公司名');

  // 公司名只由独立「公司」列承载：第二条记录公司名出现且仅出现一次。
  assert.equal(jobHtml.split('字节跳动科技有限公司').length - 1, 1, '公司名应只在公司列出现一次');

  // 展示只读：渲染过程不得写回存储，原始记录保持混合文本。
  assert.equal(env.calls.writes, 0, '展示兜底不得触发任何写操作');
  assert.equal(data.jobs[0].title, '中级java开发工程师15-25K', '存储中的 title 未被改写');
  assert.equal(data.jobs[0].company, '北京·海淀区·紫竹桥', '存储中的 company 未被改写');
  assert.equal(data.jobs[0].salaryText, '', '存储中的空 salaryText 未被回填写回');
});

test('manage.js：拆分字段注入 <img onerror> + PUA 后无真实标签、无 PUA 残留', async () => {
  const attack = '<img src=x onerror=alert(1)>';
  const data = sampleData();
  data.jobs = [{
    key: 'jobId:xss1',
    title: '开发' + pua(1) + pua(5) + '-' + pua(2) + pua(5) + 'K' + attack,
    company: '北京·海淀区·紫竹桥' + attack + pua(3) + pua(0),
    location: '', salaryText: '',
    reason: 'manual', createdAt: '2020-03-03T00:00:00.000Z'
  }];
  const env = setupManage(data);
  await flush();

  const html = env.el('jkJobRows').innerHTML;
  assert.ok(!/<img\b/i.test(html), '拆分后字段不得生成真实 img 标签');
  assert.ok(html.includes('&lt;img') && html.includes('&gt;'), '尖括号应被转义为 HTML 实体');
  assert.equal(fontApi.hasPuaDigits(html), false, 'decode 后不得残留 PUA 码点');
  assert.ok(html.includes('>15-25K</td>'), '恶意字段不影响薪资拆分');
  assert.ok(html.includes('>北京·海淀区·紫竹桥&lt;img'), '地点拆分后仍被正确转义');
  assert.ok(html.includes('data-jk-remove-job="jobId:xss1"'), '转义不得破坏删除键');
});

test('manage.js：core.fields 缺失时历史记录仅解码，不拆分也不抛错', async () => {
  const data = sampleData();
  data.jobs = [{
    key: 'jobId:noFields', title: '中级java开发工程师15-25K',
    company: '北京·海淀区·紫竹桥', location: '', salaryText: '',
    reason: 'manual', createdAt: '2020-04-04T00:00:00.000Z'
  }];
  const env = setupManage(data, { withFields: false });
  await flush();

  const html = env.el('jkJobRows').innerHTML;
  assert.ok(html.includes('>中级java开发工程师15-25K</td>'), '无 fields 时 title 保持原样');
  assert.ok(html.includes('>北京·海淀区·紫竹桥</td>'), '无 fields 时 company 作为公司列原样展示');
  assert.ok(html.includes('>—</td>'), '无 fields 时地点/薪资列显示占位符而非报错');
  assert.ok(html.includes('data-jk-remove-job="jobId:noFields"'), '降级路径仍可正常删除');
});
