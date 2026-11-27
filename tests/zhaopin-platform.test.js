'use strict';

/**
 * 新增智联招聘支持后的平台适配回归测试。
 *
 * 约束：
 * - BOSS 分支的卡片/字段/ID/链接识别规则逐字保留，BOSS 行为零变化；
 * - 智联分支只替换识别规则，过滤顺序、悬浮按钮、黑名单与统计全部复用；
 * - 权限、脚本顺序、中性标记与 fail-open 策略不变。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const CONTENT = path.join(ROOT, 'src/content/content.js');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const flush = async () => { await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); };

// ── 轻量 DOM shim：支持类 / 标签 / [attr*=] / [attr] / 后代 / 逗号列表 ──
function parseSimple(raw) {
  const out = { tag: '', classes: [], attrContains: [], attrEquals: [], attrExists: [] };
  let rest = String(raw).trim();
  let m;
  const equalsRe = /\[([\w-]+)="([^"]*)"\]/g;
  while ((m = equalsRe.exec(rest))) out.attrEquals.push([m[1], m[2]]);
  rest = rest.replace(equalsRe, '');
  const containsRe = /\[([\w-]+)\*="([^"]*)"\]/g;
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
  if (parsed.classes.some((cls) => !el.classList.contains(cls))) return false;
  if (parsed.attrContains.some(([attr, value]) => {
    const actual = el.getAttribute(attr);
    return actual == null || actual.indexOf(value) === -1;
  })) return false;
  if (parsed.attrEquals.some(([attr, value]) => el.getAttribute(attr) !== value)) return false;
  if (parsed.attrExists.some((attr) => el.getAttribute(attr) == null)) return false;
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
  (function walk(node) { node.children.forEach((c) => { out.push(c); walk(c); }); })(root);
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
    this.style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } };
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
  setAttribute(k, v) { const s = String(v); if (k === 'class') this.className = s; this.attrs[k] = s; }
  getAttribute(k) { if (k === 'class') return this.className || null; return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  hasAttribute(k) { return this.getAttribute(k) != null; }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(child) {
    if (child.parentElement) {
      const i = child.parentElement.children.indexOf(child);
      if (i >= 0) child.parentElement.children.splice(i, 1);
    }
    this.children.push(child);
    child.parentElement = this;
    child.ownerDocument = this.ownerDocument;
    descendants(child).forEach((d) => { d.ownerDocument = this.ownerDocument; });
    return child;
  }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this._text = String(v); this.children = []; }
  matches(s) { return matchesSelector(this, s); }
  closest(s) { let n = this; while (n) { if (matchesSelector(n, s)) return n; n = n.parentElement; } return null; }
  contains(n) { return n === this || this.children.some((c) => c.contains(n)); }
  querySelectorAll(s) { return descendants(this).filter((el) => matchesSelector(el, s)); }
  querySelector(s) { return this.querySelectorAll(s)[0] || null; }
  addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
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
    readyState: 'complete',
    querySelectorAll(s) { return [html].concat(descendants(html)).filter((el) => matchesSelector(el, s)); },
    querySelector(s) { return this.querySelectorAll(s)[0] || null; },
    getElementById(id) { return ids.get(id) || null; },
    provideElementById(id) {
      if (!ids.has(id)) { const el = new El('div'); el.id = id; el.ownerDocument = doc; ids.set(id, el); }
      return ids.get(id);
    },
    createElement(tag) { const el = new El(tag); el.ownerDocument = doc; return el; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    _listeners: listeners
  };
  html.ownerDocument = doc;
  body.ownerDocument = doc;
  return doc;
}

function makeZhaopinCard({ title, salary, company, location, jobId = '', detailHref = '', agency = false } = {}) {
  // 真实推荐页：职位卡片是 .job-list-panel 内的 .job-card（不再是旧版 joblist-box__item）。
  const card = new El('div', 'job-card');
  if (jobId) card.setAttribute('data-jobid', jobId);
  const titleNode = new El('a', 'jobinfo__name');
  titleNode.textContent = title;
  card.appendChild(titleNode);
  if (detailHref) {
    const link = new El('a');
    link.setAttribute('href', detailHref);
    link.textContent = '查看详情';
    card.appendChild(link);
  }
  const salaryNode = new El('p', 'jobinfo__salary');
  salaryNode.textContent = salary;
  card.appendChild(salaryNode);
  const companyNode = new El('a', 'companyinfo__name');
  companyNode.textContent = company;
  card.appendChild(companyNode);
  const locationNode = new El('div', 'jobinfo__other-info-item');
  locationNode.textContent = location;
  card.appendChild(locationNode);
  if (agency) {
    const agencyNode = new El('span', 'jobinfo__tag');
    agencyNode.textContent = '代招';
    card.appendChild(agencyNode);
  }
  return card;
}

/** 新版智联职位卡片（.job-card__*）：代招标签通常是图片，不是文字。 */
function makeZhaopinNewCard({ title, salary, company, location, jobId = '', labelImages = [] } = {}) {
  const card = new El('div', 'job-card');
  if (jobId) card.setAttribute('data-jobid', jobId);

  const titleRow = new El('div', 'job-card__title-row');
  const titleMain = new El('div', 'job-card__title-main');
  titleMain.textContent = title;
  if (labelImages.length) {
    const labelBox = new El('span', 'job-card__label-img');
    labelImages.forEach((src) => {
      const img = new El('img', 'job-card__commercial-label-image');
      img.setAttribute('src', src);
      labelBox.appendChild(img);
    });
    titleMain.appendChild(labelBox);
  }
  titleRow.appendChild(titleMain);
  const salaryNode = new El('span', 'job-card__salary');
  salaryNode.textContent = salary;
  titleRow.appendChild(salaryNode);
  card.appendChild(titleRow);

  const tags = new El('div', 'job-card__skill-tags');
  const tag = new El('span', 'job-card__skill-tag');
  tag.textContent = '本科';
  tags.appendChild(tag);
  card.appendChild(tags);

  const companyRow = new El('div', 'job-card__company-row');
  const companyBox = new El('div', 'job-card__company');
  const companyNode = new El('a', 'job-card__company-name');
  companyNode.textContent = company;
  companyBox.appendChild(companyNode);
  companyRow.appendChild(companyBox);
  const locationNode = new El('div', 'job-card__location');
  locationNode.textContent = location;
  companyRow.appendChild(locationNode);
  card.appendChild(companyRow);
  return card;
}

function makeBossCard() {
  const card = new El('div', 'job-card-wrap');
  card.setAttribute('data-jobid', 'boss1');
  const title = new El('h3', 'job-name'); title.textContent = 'Java开发'; card.appendChild(title);
  const salary = new El('span', 'job-salary'); salary.textContent = '25-40K'; card.appendChild(salary);
  const company = new El('div', 'boss-name'); company.textContent = ' Boss科技 '; card.appendChild(company);
  const location = new El('div', 'company-location'); location.textContent = '北京·海淀区'; card.appendChild(location);
  return card;
}

/** 运行真实 content.js IIFE，返回文档与捕获到的写操作。
 *  智联推荐页默认按真实结构包裹：.job-list-panel 放职位卡片、.job-detail-panel 放详情。
 *  wrapListPanel:false 用于验证「页面无列表容器」时旧版选择器仍可回退。 */
function runContent({ hostname, cards = [], data, detailCards = [], wrapListPanel } = {}) {
  const doc = createDocument();
  const isZhaopin = /zhaopin\.com/.test(String(hostname || ''));
  const shouldWrap = wrapListPanel === undefined ? isZhaopin : wrapListPanel;
  if (shouldWrap) {
    const listPanel = new El('div', 'job-list-panel');
    cards.forEach((card) => listPanel.appendChild(card));
    doc.body.appendChild(listPanel);
  } else {
    cards.forEach((card) => doc.body.appendChild(card));
  }
  // 详情面板独立包裹：即使列表容器未启用，也能单独验证硬排除是否生效。
  if (detailCards.length) {
    const detailPanel = new El('div', 'job-detail-panel');
    detailCards.forEach((card) => detailPanel.appendChild(card));
    doc.body.appendChild(detailPanel);
  }
  globalThis.document = doc;
  globalThis.window = {
    setTimeout(fn) { return setTimeout(fn, 0); },
    clearTimeout(id) { clearTimeout(id); },
    getComputedStyle() { return { position: 'static' }; },
    addEventListener() {}
  };
  globalThis.MutationObserver = class { constructor(cb) { this.cb = cb; } observe() {} disconnect() {} };
  var messageListener = null;
  globalThis.chrome = {
    runtime: {
      onMessage: {
        addListener(fn) { messageListener = fn; },
        removeListener() {}
      },
      sendMessage() {}
    }
  };
  if (hostname) globalThis.location = { hostname, href: 'https://' + hostname + '/jobs/' };
  else delete globalThis.location;

  const realStorage = require('../src/core/storage.js');
  const blacklist = require('../src/core/blacklist.js');
  const base = data || realStorage.createDefaultData();
  const captured = { companies: [], jobs: [] };
  globalThis.BossFilterCore = {
    salary: require('../src/core/salary.js'),
    blacklist,
    font: require('../src/core/font.js'),
    fields: require('../src/core/fields.js'),
    storage: {
      createDefaultData: () => realStorage.createDefaultData(),
      getAllData: async () => JSON.parse(JSON.stringify(base)),
      getCompanyBlacklist: async () => captured.companies.slice(),
      getJobBlacklist: async () => captured.jobs.slice(),
      addCompany: async (name, reason) => {
        captured.companies.push({ name, reason, createdAt: '2026-11-24T00:00:00.000Z' });
      },
      addJob: async (info, reason) => {
        const entry = Object.assign({ key: blacklist.makeJobKey(info) }, info,
          { reason, createdAt: '2026-11-24T00:00:00.000Z' });
        captured.jobs.push(entry);
        return entry;
      },
      subscribe: () => () => {}
    }
  };
  delete require.cache[CONTENT];
  require(CONTENT);
  return {
    doc,
    captured,
    readStats() {
      assert.equal(typeof messageListener, 'function', 'content.js 应注册 onMessage 监听器');
      var response = null;
      messageListener({ type: 'BOSS_FILTER_STATS' }, {}, function (result) { response = result; });
      return response;
    },
    click(button) {
      const listeners = doc._listeners.click || [];
      listeners.forEach((fn) => fn({
        target: button,
        preventDefault() {},
        stopPropagation() {}
      }));
    }
  };
}

/** 从 boss 适配分支提取字面量，防止平台化改动偷偷改写 BOSS 规则。 */
function extractBossLiteral(js, key, openChar, closeChar) {
  const start = js.indexOf('boss: {');
  assert.ok(start >= 0, '应存在 boss 分支');
  const marker = key + ': ';
  const from = js.indexOf(marker, start);
  assert.ok(from >= 0, `boss 分支应含 ${key}`);
  const open = js.indexOf(openChar, from + marker.length);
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

// ── 1. 平台注入边界 ─────────────────────────────────────────

test('manifest：新增智联匹配，BOSS 匹配、脚本顺序与权限边界不变', () => {
  const m = JSON.parse(read('manifest.json'));
  const script = m.content_scripts[0];
  assert.deepEqual(m.permissions, ['storage'], '权限仍应仅 storage');
  assert.ok(!m.background && !m.host_permissions, '不得新增后台或网络权限');
  assert.ok(script.matches.includes('https://www.zhipin.com/web/geek/jobs*'));
  assert.ok(script.matches.includes('https://www.zhipin.com/web/geek/recommend*'));
  assert.ok(script.matches.includes('https://www.zhaopin.com/jobs*'), '新增目标智联页面匹配');
  assert.equal(script.js[5], 'src/content/content.js', '核心脚本顺序不得改变');
});

/**
 * 按 Chrome match pattern 的语义判断 URL 是否命中：
 * 只支持本清单用到的 https + 固定域名 + path 中 `*` 通配（`*` 可跨越 `/`）。
 * 仅用于断言注入边界，避免手写规则与浏览器实际行为脱节。
 */
function pathMatches(pattern, url) {
  const parsed = new URL(url);
  const m = /^https:\/\/([^/]+)(\/.*)$/.exec(pattern);
  if (!m || m[1] !== parsed.hostname) return false;
  const body = m[2]
    .split('*')
    .map((chunk) => chunk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp('^' + body + '$').test(parsed.pathname);
}

/** Chrome 的实际注入判定：命中 matches 且未命中 exclude_matches。 */
function isInjected(script, url) {
  const hit = (script.matches || []).some((p) => pathMatches(p, url));
  const excluded = (script.exclude_matches || []).some((p) => pathMatches(p, url));
  return hit && !excluded;
}

test('manifest：智联 SEO 城市页 /城市/关键词/ 已覆盖，详情页与 .htm 页面被排除', () => {
  const script = JSON.parse(read('manifest.json')).content_scripts[0];
  const seoUrl = 'https://www.zhaopin.com/beijing/gaoxingnengjisuangongchengshi/';

  assert.ok(isInjected(script, seoUrl), 'SEO 城市页应被注入');
  assert.ok(isInjected(script, 'https://www.zhaopin.com/sh/qianduankaifa/'), '其他城市 / 关键词页同样应被注入');

  const detailUrl = 'https://www.zhaopin.com/jobdetail/CC143191460J40855818507.htm';
  assert.ok(!isInjected(script, detailUrl), '职位详情页不应注入');

  const companyUrl = 'https://www.zhaopin.com/companydetail/CZ143191460.htm';
  assert.ok(!isInjected(script, companyUrl), '公司详情页不应注入');

  // 注入范围不得退化为整站通配，否则首页、登录页等非列表页也会被注入。
  assert.ok(!script.matches.includes('https://www.zhaopin.com/*'), '不得整站通配注入');
  assert.deepEqual(JSON.parse(read('manifest.json')).permissions, ['storage'], '权限不得扩张');
});

test('BOSS 分支选择器与链接解析规则逐字保留，平台化未污染原有适配', () => {
  const js = read('src/content/content.js');
  assert.deepEqual(extractBossLiteral(js, 'cardSelectors', '[', ']'), [
    '.job-list-box .job-card-wrap',
    '.job-card-wrap',
    '.job-list-box .job-card-wrapper',
    '.job-list-container .job-card-wrap',
    '.job-list-container .job-card-wrapper',
    '.job-card-wrapper',
    'li[class*="job-card"]',
    '[class*="job-card-wrapper"]',
    '[class*="job-card"]'
  ]);
  const fields = extractBossLiteral(js, 'fieldSelectors', '{', '}');
  assert.deepEqual(fields.company, [
    '.boss-name', '[class*="boss-name"]', '.company-name',
    '[class*="company-name"]', '.company-text', '[class*="company"]', '.job-card-footer'
  ]);
  assert.deepEqual(fields.salary, [
    '.job-salary', '.salary', '[class*="job-salary"]', '[class*="salary"]', '.job-card-body span'
  ]);
  assert.ok(js.includes("fallbackSeedSelector: 'a[href*=\"job_detail\"], [class*=\"salary\"]'"));
  assert.ok(js.includes("detailLinkSelector: 'a[href*=\"job_detail\"], a[href*=\"jobId\"], a[href*=\"lid\"]'"));
  assert.ok(js.includes('job_detail\\/([^/?#\\s]+)'), 'BOSS 详情 ID 正则应保留');
});

test('无 location 的旧测试环境默认走 BOSS 分支，原卡片识别不受影响', async () => {
  const card = makeBossCard();
  const env = runContent({ cards: [card] });
  await flush();
  assert.equal(card.getAttribute('data-jk-card'), '1', 'BOSS 卡片仍应被识别');
  assert.equal(card.querySelector('.jk-actions') !== null, true, '悬浮按钮仍应注入');
  assert.ok(env.doc.body.querySelector('.jk-actions'), '按钮应在文档内');
});

// ── 2. 智联平台行为 ─────────────────────────────────────────

test('智联招聘：识别卡片、拆字段，并按原顺序套用黑名单/关键词/薪资规则', async () => {
  const data = {
    settings: { version: 1, minSalaryK: 20, enabled: true },
    companies: [{ name: '启明软件', reason: 'manual', createdAt: '2026-11-20T00:00:00.000Z' }],
    jobs: [],
    keywords: ['外包', '外派', '培训', '出差']
  };
  const kept = makeZhaopinCard({
    title: 'Java开发工程师', salary: '25-40K', company: '星海科技', location: '北京·海淀区', jobId: 'zl-1'
  });
  const low = makeZhaopinCard({
    title: '前端开发工程师', salary: '8-12K', company: '云图科技', location: '深圳·南山区'
  });
  const keyword = makeZhaopinCard({
    title: 'Java外包开发', salary: '30-50K', company: '联创信息', location: '北京·朝阳区'
  });
  const blocked = makeZhaopinCard({
    title: '测试工程师', salary: '20-30K', company: '启明软件', location: '成都·高新区'
  });
  runContent({ hostname: 'www.zhaopin.com', cards: [kept, low, keyword, blocked], data });
  await flush();

  [kept, low, keyword, blocked].forEach((card) => {
    assert.equal(card.getAttribute('data-jk-card'), '1', '四张智联卡片都应被识别');
    assert.ok(card.querySelector('.jk-actions'), '每张卡片都应注入悬浮按钮');
  });

  assert.notEqual(kept.getAttribute('data-jk-hidden'), '1', '合规薪资卡片应保留');
  assert.equal(low.getAttribute('data-jk-reason'), 'salary', '低于阈值应按薪资隐藏');
  assert.equal(keyword.getAttribute('data-jk-reason'), 'keyword', '命中关键词应按关键词隐藏');
  assert.equal(blocked.getAttribute('data-jk-reason'), 'company', '公司黑名单仍按原规则隐藏');

  const actionsBox = kept.querySelector('.jk-actions');
  assert.equal(actionsBox.children.length, 2, '按钮仍为两个操作项');
  assert.deepEqual(actionsBox.children.map((b) => b.textContent), ['屏蔽公司', '屏蔽岗位']);
  assert.deepEqual(actionsBox.children.map((b) => b.getAttribute('data-jk-action')), ['company', 'job']);
});

test('智联招聘：从 /jobdetail/ 链接提取 jobId；无 ID 时回退组合键', async () => {
  const data = {
    settings: { version: 1, minSalaryK: 20, enabled: true },
    companies: [], jobs: [], keywords: []
  };
  const withId = makeZhaopinCard({
    title: 'Java开发工程师', salary: '25-40K', company: '星海科技',
    location: '北京·海淀区', detailHref: 'https://www.zhaopin.com/jobdetail/CC123456.htm'
  });
  const noId = makeZhaopinCard({
    title: '前端工程师', salary: '25-35K', company: '云图科技', location: '深圳·南山区'
  });
  const env = runContent({ hostname: 'www.zhaopin.com', cards: [withId, noId], data });
  await flush();

  env.click(withId.querySelector('[data-jk-action="job"]'));
  await flush();
  assert.equal(env.captured.jobs[0].key, 'jobId:CC123456', '智联详情链接应提供稳定 jobId');
  assert.equal(env.captured.jobs[0].salaryText, '25-40k', '薪资文本仍随岗位黑名单落库');

  env.click(noId.querySelector('[data-jk-action="job"]'));
  await flush();
  assert.equal(env.captured.jobs[1].key, '云图科技|前端工程师|深圳·南山区',
    '无 jobId 时仍回退「公司+岗位+地点」组合键');
});

test('智联招聘：面议/无数字薪资按 fail-open 保留，总开关关闭时全部恢复', async () => {
  const data = {
    settings: { version: 1, minSalaryK: 20, enabled: true },
    companies: [], jobs: [], keywords: []
  };
  const negotiable = makeZhaopinCard({
    title: '数据分析师', salary: '面议', company: '初升数据', location: '杭州·余杭区'
  });
  const low = makeZhaopinCard({
    title: '测试工程师', salary: '4-8K', company: '启明软件', location: '成都·高新区'
  });
  runContent({ hostname: 'www.zhaopin.com', cards: [negotiable, low], data });
  await flush();
  assert.notEqual(negotiable.getAttribute('data-jk-hidden'), '1', '面议应保留');
  assert.equal(low.getAttribute('data-jk-reason'), 'salary');

  const disabled = runContent({
    hostname: 'www.zhaopin.com',
    cards: [makeZhaopinCard({
      title: '测试工程师', salary: '4-8K', company: '启明软件', location: '成都·高新区'
    })],
    data: {
      settings: { version: 1, minSalaryK: 20, enabled: false },
      companies: [], jobs: [], keywords: ['外包']
    }
  });
  await flush();
  assert.notEqual(disabled.doc.body.querySelector('.job-card').getAttribute('data-jk-hidden'), '1',
    '总开关关闭应暂停全部规则');
});

test('智联招聘：代招过滤默认关闭，开启后只隐藏带「代招」标签的岗位', async () => {
  const tagged = makeZhaopinCard({
    title: 'Java开发工程师', salary: '25-40K', company: '星海科技',
    location: '北京·海淀区', jobId: 'agency-1', agency: true
  });
  const taggedLow = makeZhaopinCard({
    title: '前端开发工程师', salary: '8-12K', company: '云图科技',
    location: '深圳·南山区', agency: true
  });
  const titleOnly = makeZhaopinCard({
    title: '代招Java开发工程师', salary: '25-40K', company: '直招科技', location: '上海·浦东新区'
  });
  const low = makeZhaopinCard({
    title: '测试工程师', salary: '8-12K', company: '启明软件', location: '成都·高新区'
  });
  const baseSettings = { version: 1, minSalaryK: 20, enabled: true, hideAgency: false };

  // 默认关闭：标签岗位保持显示，原有薪资 / 标题规则不变。
  const off = runContent({
    hostname: 'www.zhaopin.com',
    cards: [tagged, taggedLow, titleOnly, low],
    data: { settings: baseSettings, companies: [], jobs: [], keywords: [] }
  });
  await flush();
  assert.notEqual(tagged.getAttribute('data-jk-hidden'), '1', '默认关闭时带代招标签也应保留');
  assert.equal(taggedLow.getAttribute('data-jk-reason'), 'salary', '默认关闭时仍按原薪资规则隐藏');
  assert.notEqual(titleOnly.getAttribute('data-jk-hidden'), '1', '标题含「代招」但没有标签，不应被误隐藏');
  assert.equal(low.getAttribute('data-jk-reason'), 'salary', '无标签的低薪岗位仍按薪资隐藏');
  assert.equal(off.doc.querySelectorAll('.job-list-panel .job-card').length, 4, '四张卡片都应识别');

  // 开启后：只隐藏带标签的岗位，薪资门槛照常判断。
  const tagged2 = makeZhaopinCard({
    title: 'Java开发工程师', salary: '25-40K', company: '星海科技',
    location: '北京·海淀区', jobId: 'agency-2', agency: true
  });
  const titleOnly2 = makeZhaopinCard({
    title: '代招Java开发工程师', salary: '25-40K', company: '直招科技', location: '上海·浦东新区'
  });
  const low2 = makeZhaopinCard({
    title: '测试工程师', salary: '8-12K', company: '启明软件', location: '成都·高新区'
  });
  const on = runContent({
    hostname: 'www.zhaopin.com',
    cards: [tagged2, titleOnly2, low2],
    data: {
      settings: Object.assign({}, baseSettings, { hideAgency: true }),
      companies: [], jobs: [], keywords: []
    }
  });
  await flush();
  assert.equal(tagged2.getAttribute('data-jk-reason'), 'agency', '带标签岗位应按 agency 原因隐藏');
  assert.equal(tagged2.getAttribute('data-jk-hidden'), '1');
  assert.notEqual(titleOnly2.getAttribute('data-jk-hidden'), '1', '只匹配标签文本，不扫描标题中的「代招」二字');
  assert.equal(low2.getAttribute('data-jk-reason'), 'salary', '代招过滤不得改变薪资下限判断');
  const stats = on.readStats().stats;
  assert.equal(stats.hiddenByAgency, 1, '代招隐藏应单独计数');
  assert.equal(stats.hiddenBySalary, 1, '同页薪资隐藏仍独立计数');
  assert.equal(stats.hiddenByBlacklist, 0);
});

test('智联新版：代招标签以 tagdaizhao 图片渲染时也能正确隐藏', async () => {
  const tagged = makeZhaopinNewCard({
    title: 'JAVA后端开发工程师-IT（北京、上海）', salary: '2.5-4万·15薪',
    company: '大连杰路管理咨询有限公司', location: '北京 朝阳 亚运村',
    jobId: 'new-agency-1',
    labelImages: ['https://img09.zhaopin.com/2012/other/mobile/capp/job/tagdaizhao.png?w=78&h=48&r=3']
  });
  const waipai = makeZhaopinNewCard({
    title: 'Java开发工程师', salary: '2.5-4万',
    company: '星海科技', location: '北京 海淀 上地', jobId: 'new-agency-2',
    labelImages: ['https://img09.zhaopin.com/2012/other/mobile/capp/position/ui24/tag_JD_waipai.png?w=48&h=48&r=3']
  });
  const env = runContent({
    hostname: 'www.zhaopin.com',
    cards: [tagged, waipai],
    data: {
      settings: { version: 1, minSalaryK: 20, enabled: true, hideAgency: true },
      companies: [], jobs: [], keywords: []
    }
  });
  await flush();

  assert.equal(tagged.getAttribute('data-jk-card'), '1', '新版卡片应被识别');
  assert.equal(tagged.getAttribute('data-jk-hidden'), '1', '图片代招标签应触发隐藏');
  assert.equal(tagged.getAttribute('data-jk-reason'), 'agency');
  assert.notEqual(waipai.getAttribute('data-jk-hidden'), '1', '其它图片标签（如外派）不应被当成代招');
  assert.equal(env.readStats().stats.hiddenByAgency, 1);

  // 新版 .job-card__title-main 等字段也要能参与岗位黑名单记录。
  env.click(tagged.querySelector('[data-jk-action="job"]'));
  await flush();
  assert.equal(env.captured.jobs[0].title, 'JAVA后端开发工程师-IT（北京、上海）');
  assert.equal(env.captured.jobs[0].company, '大连杰路管理咨询有限公司');
  assert.equal(env.captured.jobs[0].salaryText, '2.5-4万', '新版 .job-card__salary 应被识别');
});

test('智联招聘：代招过滤关闭后恢复，总开关仍拥有最高优先级', async () => {
  const settings = { version: 1, minSalaryK: 20, enabled: true, hideAgency: false };
  const offTagged = makeZhaopinCard({
    title: 'Java开发工程师', salary: '25-40K', company: '星海科技',
    location: '北京·海淀区', agency: true
  });
  runContent({
    hostname: 'www.zhaopin.com', cards: [offTagged],
    data: { settings, companies: [], jobs: [], keywords: [] }
  });
  await flush();
  assert.notEqual(offTagged.getAttribute('data-jk-hidden'), '1', '关闭代招过滤后带标签岗位应恢复');

  const disabledCard = makeZhaopinCard({
    title: 'Java开发工程师', salary: '25-40K', company: '星海科技',
    location: '北京·海淀区', agency: true
  });
  runContent({
    hostname: 'www.zhaopin.com', cards: [disabledCard],
    data: {
      settings: { version: 1, minSalaryK: 20, enabled: false, hideAgency: true },
      companies: [], jobs: [], keywords: []
    }
  });
  await flush();
  assert.notEqual(disabledCard.getAttribute('data-jk-hidden'), '1', '总开关关闭时暂停代招过滤');
});

test('代招过滤只在智联生效：BOSS 卡片即使带同名标签也不受影响', async () => {
  const bossCard = makeBossCard();
  const label = new El('span', 'jobinfo__tag');
  label.textContent = '代招';
  bossCard.appendChild(label);
  const env = runContent({
    hostname: 'www.zhipin.com',
    cards: [bossCard],
    data: {
      settings: { version: 1, minSalaryK: 20, enabled: true, hideAgency: true },
      companies: [], jobs: [], keywords: []
    }
  });
  await flush();
  assert.equal(bossCard.getAttribute('data-jk-card'), '1', 'BOSS 卡片仍正常识别');
  assert.notEqual(bossCard.getAttribute('data-jk-hidden'), '1', 'BOSS 不启用代招过滤');
  assert.equal(bossCard.getAttribute('data-jk-reason'), null);
  assert.equal(env.doc.querySelectorAll('.jk-actions').length, 1);
});

// ── 3. 真实 DOM 路径与作用域约束 ────────────────────────────

test('智联推荐页真实结构：只识别 .job-list-panel 内的 .job-card', async () => {
  const data = {
    settings: { version: 1, minSalaryK: 20, enabled: true },
    companies: [], jobs: [], keywords: []
  };
  const kept = makeZhaopinCard({ title: 'Java开发工程师', salary: '25-40K', company: '星海科技', location: '北京·海淀区' });
  const low = makeZhaopinCard({ title: '前端开发工程师', salary: '8-12K', company: '云图科技', location: '深圳·南山区' });
  const env = runContent({ hostname: 'www.zhaopin.com', cards: [kept, low], data });
  await flush();

  assert.ok(env.doc.querySelector('.job-list-panel'), '页面应存在左侧列表容器');
  assert.equal(kept.getAttribute('data-jk-card'), '1', '列表内卡片应被识别');
  assert.equal(low.getAttribute('data-jk-card'), '1', '列表内卡片应被识别');
  assert.ok(kept.querySelector('.jk-actions') && low.querySelector('.jk-actions'), '列表内卡片应注入按钮');
  assert.notEqual(kept.getAttribute('data-jk-hidden'), '1', '高薪卡片保留');
  assert.equal(low.getAttribute('data-jk-reason'), 'salary', '低薪卡片按薪资隐藏');
});

test('硬排除 .job-detail-panel：详情面板含职位名与薪资，也不得被当成卡片', async () => {
  // 详情面板同样有职位名、薪资、公司名，且薪资低于阈值；若误判会被隐藏并注入按钮。
  const detailCard = makeZhaopinCard({
    title: '广告系统开发负责人', salary: '4-8K', company: 'SHEIN', location: '北京·海淀区·苏州桥'
  });
  const listCard = makeZhaopinCard({
    title: 'Java开发工程师', salary: '25-40K', company: '星海科技', location: '北京·海淀区'
  });
  const env = runContent({ hostname: 'www.zhaopin.com', cards: [listCard], detailCards: [detailCard] });
  await flush();

  const detailPanel = env.doc.querySelector('.job-detail-panel');
  assert.ok(detailPanel, '应存在右侧详情面板');
  assert.equal(detailCard.getAttribute('data-jk-card'), null, '详情面板节点不得被标记为卡片');
  assert.equal(detailCard.querySelector('.jk-actions'), null, '详情面板不得注入悬浮按钮');
  assert.notEqual(detailCard.getAttribute('data-jk-hidden'), '1', '详情面板不得被隐藏');
  assert.equal(detailCard.getAttribute('data-jk-reason'), null, '详情面板不得写入任何过滤原因');
  assert.equal(listCard.getAttribute('data-jk-card'), '1', '列表卡片仍正常识别');
  assert.ok(listCard.querySelector('.jk-actions'), '列表卡片仍正常注入按钮');
});

test('硬排除独立生效：无列表容器时，详情面板内的完整 .job-card 仍不得被识别', async () => {
  // wrapListPanel:false → 页面不存在 .job-list-panel，isListScopeActive() 为 false，
  // 此时唯一能拦住详情卡片的只有 excludeScopeSelector 的硬排除。
  const detailCard = makeZhaopinCard({
    title: '广告系统开发负责人', salary: '60-90K', company: 'SHEIN', location: '北京·海淀区'
  });
  const env = runContent({
    hostname: 'www.zhaopin.com', cards: [], detailCards: [detailCard], wrapListPanel: false
  });
  await flush();

  assert.equal(env.doc.querySelector('.job-list-panel'), null, '本场景不应有列表容器');
  assert.equal(detailCard.getAttribute('data-jk-card'), null, '详情卡片不得被标记');
  assert.equal(detailCard.querySelector('.jk-actions'), null, '详情卡片不得注入按钮');
  assert.equal(env.doc.querySelectorAll('.jk-actions').length, 0, '整页不应注入任何按钮');
});

test('兜底发现同样受作用域约束：详情面板里的薪资节点不会向上找成卡片', async () => {
  // 只给详情面板一个「无职位链接、仅薪资文本」的节点，逼出 findCardsFallback 路径。
  const salaryNode = new El('span', 'job-salary');
  salaryNode.textContent = '60-90K·15薪';
  const env = runContent({ hostname: 'www.zhaopin.com', cards: [], detailCards: [salaryNode] });
  await flush();

  assert.equal(salaryNode.getAttribute('data-jk-card'), null, '详情薪资节点不得被标记为卡片');
  assert.equal(env.doc.querySelector('.job-detail-panel').getAttribute('data-jk-card'), null,
    '详情面板容器也不得被标记为卡片');
  assert.equal(env.doc.querySelectorAll('.jk-actions').length, 0, '整页不应注入任何按钮');
});

test('页面无 .job-list-panel 时旧版选择器仍可回退（fail-open 不误伤）', async () => {
  const legacy = makeZhaopinCard({ title: '测试工程师', salary: '25-40K', company: '云图科技', location: '深圳·南山区' });
  legacy.className = 'joblist-box__item clearfix';
  const env = runContent({ hostname: 'www.zhaopin.com', cards: [legacy], wrapListPanel: false });
  await flush();
  assert.equal(legacy.getAttribute('data-jk-card'), '1', '无列表容器时旧版卡片仍应被识别');
});

test('静态配置：智联作用域与卡片路径对齐真实 DOM，BOSS 分支无新增约束', () => {
  const js = read('src/content/content.js');
  const zhaopinStart = js.indexOf('zhaopin: {');
  const bossStart = js.indexOf('boss: {');
  assert.ok(zhaopinStart > bossStart && bossStart > 0);
  const bossBlock = js.slice(bossStart, zhaopinStart);
  const zhaopinBlock = js.slice(zhaopinStart);

  assert.ok(zhaopinBlock.includes("listScopeSelector: '.job-list-panel'"), '应声明列表作用域');
  assert.ok(zhaopinBlock.includes("excludeScopeSelector: '.job-detail-panel'"), '应排除详情面板');
  assert.ok(zhaopinBlock.includes("'.job-list-panel .job-card'"), '首选卡片路径应为列表容器内的 job-card');
  assert.ok(zhaopinBlock.includes("containerSelectors: ['.job-list-panel'"), '列表容器应作为观察容器');
  const agencyAt = js.indexOf("agencyLabelText: '代招'");
  const liepinStart = js.indexOf('liepin: {');
  assert.ok(agencyAt > zhaopinStart && agencyAt < liepinStart, '代招标签只应在智联适配层声明');
  assert.ok(!bossBlock.includes('agencyLabelText'), 'BOSS 分支不得启用代招过滤');
  assert.equal((js.match(/agencyLabelText: '代招'/g) || []).length, 1,
    '代招标签只能声明一次，猎聘等其它平台不得启用');
  const imageMarkerAt = js.indexOf("agencyLabelImageMarkers: ['tagdaizhao']");
  assert.ok(imageMarkerAt > zhaopinStart && imageMarkerAt < liepinStart,
    'tagdaizhao 图片标记只应在智联适配层声明');
  assert.equal((js.match(/agencyLabelImageMarkers: \['tagdaizhao'\]/g) || []).length, 1,
    '代招图片标记只能声明一次');
  assert.ok(!bossBlock.includes('listScopeSelector') && !bossBlock.includes('excludeScopeSelector'),
    'BOSS 分支不得引入作用域约束（零变化）');
  assert.ok(js.includes('isInExcludedScope') && js.includes('isInListScope') && js.includes('isListScopeActive'),
    '作用域判定函数应存在');
  assert.ok(js.includes('if (isInExcludedScope(el))') && js.includes('isListScopeActive() && !isInListScope(el)'),
    'isValidCard 应同时应用硬排除与列表作用域约束');
});

test('平台差异只在适配层：过滤顺序、中性标记与按钮文案共用同一实现', () => {
  const js = read('src/content/content.js');
  const code = js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
  const blacklistAt = code.indexOf('blacklistApi.checkCardBlocked(info');
  const keywordAt = code.indexOf('containsAnyKeyword(info.title');
  const salaryAt = code.indexOf('salaryApi.shouldHideBySalary(info.salaryText');
  assert.ok(blacklistAt > 0 && keywordAt > blacklistAt && salaryAt > keywordAt,
    '过滤顺序仍为 黑名单 → 关键词 → 薪资');
  assert.equal((code.match(/function applyCardFilter/g) || []).length, 1, '两平台共用单一过滤入口');
  assert.ok(code.includes("textContent = '屏蔽公司'") && code.includes("textContent = '屏蔽岗位'"));
  assert.ok(!/data-(boss|bf)-/.test(code), '不得引入暴露意图的 DOM 属性');
  assert.ok(js.includes("RUNTIME_STYLE_ID = 'jk-runtime-style'"), '样式自愈标记保留');
});
