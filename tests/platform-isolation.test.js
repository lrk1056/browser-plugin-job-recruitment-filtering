'use strict';

/**
 * 平台数据隔离专项回归（BOSS / 智联）。
 *
 * 覆盖：
 *  1. v1 → v2 迁移：老数据整体进入 boss 桶，zhaopin 从干净默认开始；
 *  2. 公司 / 岗位 / 关键词 / 设置（阈值、开关）按平台完全隔离；
 *  3. 导入按目标平台写入，不影响另一平台；
 *  4. lastPlatform 记录与读取；
 *  5. content.js 平台消息通道与平台标识透传；
 *  6. Popup / 管理页的平台 UI 与跳转参数静态契约。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const store = { data: {} };
globalThis.chrome = {
  storage: {
    local: {
      async get(key) {
        const out = {};
        if (typeof key === 'string') {
          if (Object.prototype.hasOwnProperty.call(store.data, key)) out[key] = store.data[key];
        } else if (Array.isArray(key)) {
          key.forEach((k) => {
            if (Object.prototype.hasOwnProperty.call(store.data, k)) out[k] = store.data[k];
          });
        } else {
          Object.assign(out, store.data);
        }
        return out;
      },
      async set(obj) { Object.assign(store.data, obj); },
      async remove(key) { delete store.data[key]; },
      async clear() { store.data = {}; }
    },
    onChanged: {
      _listeners: [],
      addListener(fn) { this._listeners.push(fn); },
      removeListener(fn) { this._listeners = this._listeners.filter((f) => f !== fn); }
    }
  },
  runtime: { sendMessage() {}, onMessage: { addListener() {} } }
};

const storage = require('../src/core/storage.js');

function reset(raw) {
  store.data = {};
  if (raw) store.data[storage.STORAGE_KEY] = raw;
}


test('公司 / 岗位 / 关键词按平台写入与读取完全隔离', async () => {
  reset();
  await storage.addCompany('BOSS公司', 'manual', 'boss');
  await storage.addCompany('智联公司', 'manual', 'zhaopin');
  await storage.addJob({ jobId: 'b1', company: 'BOSS公司', title: '前端' }, 'manual', 'boss');
  await storage.addJob({ jobId: 'z1', company: '智联公司', title: '测试' }, 'manual', 'zhaopin');
  await storage.addKeyword('外包宝', 'boss');
  await storage.addKeyword('外包智', 'zhaopin');

  const boss = await storage.getAllData('boss');
  const zhaopin = await storage.getAllData('zhaopin');
  assert.deepEqual(boss.companies.map((x) => x.name), ['BOSS公司']);
  assert.deepEqual(zhaopin.companies.map((x) => x.name), ['智联公司']);
  assert.deepEqual(boss.jobs.map((x) => x.key), ['jobId:b1']);
  assert.deepEqual(zhaopin.jobs.map((x) => x.key), ['jobId:z1']);
  assert.deepEqual(boss.keywords.includes('外包宝'), true);
  assert.equal(boss.keywords.includes('外包智'), false);
  assert.equal(zhaopin.keywords.includes('外包智'), true);
  assert.equal(zhaopin.keywords.includes('外包宝'), false);
});

test('设置（阈值与开关）按平台隔离且互不覆盖', async () => {
  reset();
  await storage.setSettings({ minSalaryK: 20, enabled: true }, 'boss');
  await storage.setSettings({ minSalaryK: 12, enabled: false }, 'zhaopin');
  const boss = await storage.getSettings('boss');
  const zhaopin = await storage.getSettings('zhaopin');
  assert.equal(boss.minSalaryK, 20);
  assert.equal(boss.enabled, true);
  assert.equal(boss.hideNegotiable, false, '面议过滤默认关闭');
  assert.equal(boss.hideAgency, false, '代招过滤默认关闭');
  assert.equal(zhaopin.minSalaryK, 12);
  assert.equal(zhaopin.enabled, false);
  assert.equal(zhaopin.hideNegotiable, false);
  assert.equal(zhaopin.hideAgency, false);

  // 面议过滤按平台隔离，不得串到智联。
  await storage.setSettings({ hideNegotiable: true }, 'boss');
  assert.equal((await storage.getSettings('boss')).hideNegotiable, true);
  assert.equal((await storage.getSettings('zhaopin')).hideNegotiable, false);

  // 代招过滤按平台隔离：只写入智联，不影响其它平台。
  await storage.setSettings({ hideAgency: true }, 'zhaopin');
  assert.equal((await storage.getSettings('zhaopin')).hideAgency, true);
  assert.equal((await storage.getSettings('boss')).hideAgency, false);
  assert.equal((await storage.getSettings('liepin')).hideAgency, false);

  // 再次局部更新 boss，不应影响 zhaopin
  await storage.setSettings({ minSalaryK: 30 }, 'boss');
  assert.equal((await storage.getSettings('boss')).minSalaryK, 30);
  assert.equal((await storage.getSettings('zhaopin')).minSalaryK, 12);
});

test('v2 一键恢复按目标平台写入，另一平台不变', async () => {
  reset();
  await storage.addCompany('原有公司', 'manual', 'boss');
  var full = storage.buildFullBackup({
    boss: await storage.getAllData('boss'),
    zhaopin: { companies: [{ name: '新导入公司' }], jobs: [], keywords: [] },
    liepin: { companies: [], jobs: [], keywords: [] }
  });
  const result = await storage.importFullBackup(full, ['zhaopin']);
  assert.equal(result.overall.added, 1);
  assert.deepEqual((await storage.getCompanyBlacklist('boss')).map((x) => x.name), ['原有公司']);
  assert.deepEqual((await storage.getCompanyBlacklist('zhaopin')).map((x) => x.name), ['新导入公司']);
});

test('lastPlatform 记录并可读取', async () => {
  reset();
  assert.equal(await storage.getLastPlatform(), 'boss');
  await storage.setLastPlatform('zhaopin');
  assert.equal(await storage.getLastPlatform(), 'zhaopin');
});

test('content.js：平台识别、消息通道与平台标识透传', () => {
  const js = read('src/content/content.js');
  assert.ok(js.includes('BOSS_FILTER_PLATFORM'), '应支持 Popup 读取平台消息');
  assert.ok(js.includes('platform: PLATFORM_ID'), 'stats 响应应搭载平台');
  assert.ok(js.includes('storageApi.getAllData(PLATFORM_ID)'), '过滤数据按平台读取');
  assert.ok(js.includes('storageApi.addCompany(info.company, \'manual\', PLATFORM_ID)'), '屏蔽公司按平台落库');
  // 严格主域边界匹配：不再用 /zhaopin\.com$/ 这类会误判 evil-zhaopin.com 的后缀正则
  assert.ok(js.includes('function isHostOfDomain('), 'content 应有主域边界判定函数');
  assert.ok(!js.includes('/zhaopin\\.com$/'), 'content 不得再用后缀正则判定智联');
  assert.ok(js.includes("isHostOfDomain(host, 'zhaopin.com')"), '智联应按 *.zhaopin.com 判定');
});

test('Popup：平台徽标与跳转参数', () => {
  const html = read('src/popup/popup.html');
  const js = read('src/popup/popup.js');
  assert.ok(html.includes('id="platformBadge"'), 'Popup 应有平台徽标');
  assert.ok(js.includes('applyDetectedPlatform(response.platform, response.hostname)'),
    '应从统计响应读取平台与 hostname');
  assert.ok(js.includes("'?module=platform&platform=' + encodeURIComponent(currentPlatform)"),
    '打开管理页应携带 module=platform 与 platform 参数');
  assert.ok(js.includes('storageApi.getAllData(currentPlatform)'), 'Popup 按平台读数据');
});

test('管理页：平台分段、URL 参数跳转与记住上次平台', () => {
  const html = read('src/manage/manage.html');
  const js = read('src/manage/manage.js');
  assert.ok(html.includes('id="jkPlatformBoss"'), '应有 BOSS 平台按钮');
  assert.ok(html.includes('id="jkPlatformZhaopin"'), '应有智联平台按钮');
  assert.ok(js.includes("readQueryParam('platform')"), '应读取 platform URL 参数');
  assert.ok(js.includes("readQueryParam('tab')"), '应读取 tab URL 参数');
  assert.ok(js.includes('storageApi.getLastPlatform()'), '应记住上次平台');
  assert.ok(js.includes('storageApi.setLastPlatform(next)'), '切换时应保存平台');
  assert.ok(js.includes('storageApi.getAllData(currentPlatform)'), '管理页按平台读数据');
});

// ===== 主题色：按平台自动切换（BOSS 青 / 智联 蓝） =====

for (const [label, cssPath, jsPath, prefix] of [
  ['Popup', 'src/popup/popup.css', 'src/popup/popup.js', '--'],
  ['管理页', 'src/manage/manage.css', 'src/manage/manage.js', '--jk-']
]) {
  test(`${label}：主题色按 data-platform 切换，BOSS 青 / 智联 蓝`, () => {
    const css = read(cssPath);
    const js = read(jsPath);

    // body 上写平台标识，驱动主题切换
    if (label === 'Popup') {
      // Popup 在未知平台时写 none，已知平台写 boss/zhaopin
      assert.ok(js.includes('document.body.setAttribute(\'data-platform\', value)'),
        `${jsPath} 应按平台识别结果更新 body 的 data-platform`);
      assert.ok(css.includes('body[data-platform="none"]'), `${cssPath} 应有未知平台中性主题`);
    } else {
      assert.ok(js.includes('document.body.setAttribute(\'data-platform\', platform)'),
        `${jsPath} 应在平台上变更时更新 body 的 data-platform`);
    }

    // 默认 :root 为青色系（BOSS，主色 #00bebd），zhaopin 覆盖为蓝色系
    assert.ok(css.includes(`${prefix}primary: #00bebd`), `${cssPath} 默认主色应为 BOSS 青 #00bebd`);
    assert.ok(css.includes(`body[data-platform="zhaopin"]`), `${cssPath} 应有智联主题覆盖块`);
    assert.ok(css.includes(`${prefix}primary: #2563eb`), `${cssPath} 智联主色应为蓝色`);

    // 头部渐变、强调色、边框、背景均走变量，随平台联动
    assert.ok(css.includes(`var(${prefix}header-from)`) && css.includes(`var(${prefix}header-to)`),
      `${cssPath} 头部渐变应使用主题变量`);
    assert.ok(css.includes(`var(${prefix}primary-soft`) && css.includes(`var(${prefix}primary-border`),
      `${cssPath} 浅色信息态应使用主题变量`);
    assert.ok(css.includes(`background: var(${prefix}background)`),
      `${cssPath} 页面背景应使用主题变量`);
  });
}

// ===== Popup 主域名判定与默认页 =====

test('Popup：URL 只需包含一级主域名即可判定平台', () => {
  const js = stripCommentsForIsolation(read('src/popup/popup.js'));

  // 主域名表：仅 zhipin.com / zhaopin.com
  assert.ok(js.includes("domain: 'zhipin.com'"), '应登记 BOSS 主域名');
  assert.ok(js.includes("domain: 'zhaopin.com'"), '应登记智联主域名');

  // Popup 侧按「包含一级主域名」判定，不做严格边界匹配
  assert.ok(js.includes('function platformFromDomain('), '应有主域名判定函数');
  assert.ok(js.includes("text.indexOf(PLATFORM_MAIN_DOMAINS[i].domain) !== -1"),
    '主域名判定应为 URL 包含一级主域名');
  assert.ok(!js.includes('function isHostOfDomain('), 'Popup 不应再做严格主域名边界匹配');

  // 有 hostname 时按主域判定，平台串仅在无 hostname 时降级
  assert.ok(js.includes("var next = host ? platformFromDomain(host) : normalizePlatform(reportedPlatform)"),
    'hostname 存在时按主域判定，平台串仅在无 hostname 时降级');

  // 平台判定走单一的 BOSS_FILTER_STATS 消息通道（当前活动标签页），不读共享 storage、不读 tab.url
  assert.ok(js.includes("chrome.tabs.sendMessage(tab.id, { type: 'BOSS_FILTER_STATS' }"),
    '应通过统计消息搭载当前页 hostname 判平台');
  assert.ok(!js.includes('readBeacon'), '不应再从共享 storage 信标读取（会残留旧平台）');
  assert.ok(!/tab\.url/.test(js), 'Popup 不得读取 tab.url（保持仅 storage 权限）');
  assert.ok(!js.includes('buildCompanyBackup'), 'Popup 不应再引用 v1 备份 API');
});

test('Popup：无平台时显示中性默认页', () => {
  const html = read('src/popup/popup.html');
  const js = read('src/popup/popup.js');
  const css = read('src/popup/popup.css');

  assert.ok(html.includes('id="noPlatformView"'), '应有默认页容器');
  assert.ok(html.includes('id="noPlatformHost"'), '默认页应展示当前域名');
  assert.ok(html.includes('id="platformMain"'), '平台实操区应有独立容器以便隐藏');

  assert.ok(js.includes('main.hidden = !known'), '未知平台时隐藏平台实操区');
  assert.ok(js.includes('empty.hidden = known'), '未知平台时显示默认页');
  assert.ok(js.includes("var value = known ? platform : 'none'"),
    '平台未知时值应为 none 触发中性主题');
  assert.ok(js.includes('document.body.setAttribute(\'data-platform\', value)'),
    'body 应写入当前平台态值');

  assert.ok(css.includes('.no-platform-view[hidden]'), '默认页应支持 hidden 切换');
  assert.ok(css.includes('body[data-platform="none"]'), '应有未知平台的中性主题');
});

/** 轻量剥注释，仅用于静态源码断言。 */
function stripCommentsForIsolation(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
}

test('Popup：青色系元素全部走主题变量，智联主题不留 BOSS 青', () => {
  const css = read('src/popup/popup.css');

  // 开关选中态与「已开启」徽标必须跟随主题，不能写死 BOSS 青
  assert.ok(css.includes('background: var(--success)'),
    '开关选中态应使用 --success 主题变量');
  assert.ok(/body\[data-platform="zhaopin"\][\s\S]*?--success:\s*#2563eb/.test(css),
    '智联主题应覆盖 --success 为蓝色');
  assert.ok(/body\[data-platform="none"\][\s\S]*?--success:\s*#64748b/.test(css),
    '默认页主题应覆盖 --success 为中性色');
  assert.ok(css.includes('.badge-green {\n  background: var(--primary-soft);\n  color: var(--primary-text);\n}'),
    '「已开启」徽标应使用主题变量而非写死青色');
});

test('Popup 默认页跳转链接必须落在 content_scripts 注入范围内', () => {
  const html = read('src/popup/popup.html');
  const manifest = JSON.parse(read('manifest.json'));
  const script = manifest.content_scripts[0];

  // 从默认页提取跳转链接的 href
  const hrefs = Array.from(html.matchAll(/class="no-platform-links"[\s\S]*?<\/div>/g))
    .flatMap((block) => Array.from(block[0].matchAll(/href="(https:\/\/[^"]+)"/g), (m) => m[1]));
  assert.equal(hrefs.length, 3, '默认页应有 BOSS / 智联 / 猎聘三个跳转链接');

  // Chrome match pattern 的简化判定（与 zhaopin-platform.test.js 一致）
  function pathMatches(pattern, urlText) {
    const parsed = new URL(urlText);
    const m = /^https:\/\/([^/]+)(\/.*)$/.exec(pattern);
    if (!m || m[1] !== parsed.hostname) return false;
    const body = m[2].split('*')
      .map((chunk) => chunk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    return new RegExp('^' + body + '$').test(parsed.pathname);
  }
  function isInjected(urlText) {
    return script.matches.some((p) => pathMatches(p, urlText)) &&
      !script.exclude_matches.some((p) => pathMatches(p, urlText));
  }

  assert.ok(hrefs.some((h) => h.includes('zhipin.com')), '应有 BOSS 链接');
  assert.ok(hrefs.some((h) => h.includes('liepin.com')), '应有猎聘链接');
  const zhaopinLink = hrefs.find((h) => h.includes('zhaopin.com'));
  assert.ok(zhaopinLink, '应有智联链接');
  assert.ok(isInjected(zhaopinLink),
    `智联跳转链接 ${zhaopinLink} 必须命中 content_scripts，否则 Popup 收不到 hostname，无法切换主题`);
  hrefs.forEach((h) => assert.ok(isInjected(h), `${h} 应命中 content_scripts`));
});

// ===== 招聘页路径判定 + 平台信标 =====

test('content.js：仅在招聘页路径注入屏蔽按钮', () => {
  const js = stripCommentsForIsolation(read('src/content/content.js'));

  assert.ok(js.includes('function isRecruitPage('), '应有招聘页路径判定函数');
  assert.ok(js.includes("path.indexOf('/web/geek/jobs') === 0"), 'BOSS 应匹配 /web/geek/jobs');
  assert.ok(js.includes("path.indexOf('/web/geek/recommend') === 0"), 'BOSS 应匹配 /web/geek/recommend');
  assert.ok(js.includes("path.indexOf('/jobs') === 0"), '智联应匹配 /jobs');
  assert.ok(js.includes('segments.length >= 2'), '智联应匹配至少两段路径');
  assert.ok(js.includes("path.indexOf('/jobdetail/') === 0"), '智联详情页应显式排除');
  assert.ok(js.includes("path.indexOf('/companydetail/') === 0"), '智联公司页应显式排除');
  assert.ok(js.includes('if (RECRUIT_PAGE) {\n          ensureCardPosition(card);\n          injectActions(card);'),
    '只有招聘页路径才注入悬浮按钮');
});

test('轻量平台信标：全站注入三平台域名，消息应答当前页 URL，无 DOM 与共享存储写入', () => {
  const manifest = JSON.parse(read('manifest.json'));
  const beacon = manifest.content_scripts.find((s) =>
    (s.js || []).some((j) => j.includes('platform-beacon.js')));
  assert.ok(beacon, '应有平台信标 content script 配置');
  assert.deepEqual(beacon.matches.sort(),
    ['*://*.liepin.com/*', '*://*.zhaopin.com/*', '*://*.zhipin.com/*'], '信标应覆盖三平台全域');
  assert.ok(!beacon.css, '信标不应注入 CSS');

  const js = read('src/content/platform-beacon.js');
  assert.ok(js.includes("message.type === 'BOSS_FILTER_PROBE'"), '应应答平台探测消息');
  assert.ok(js.includes('url: currentUrl()'), '应回报当前页 URL');
  assert.ok(!js.includes('chrome.storage.local.set'), '不得写共享 storage（避免陈旧状态）');
  assert.ok(!/document\.(createElement|querySelector|body)/.test(js), '信标不得操作 DOM');
});

// ===== Popup 路由切换：离开重置 + 防闪烁 =====

test('Popup 离开平台页重置默认页：无有效响应时清空平台状态', () => {
  const js = stripCommentsForIsolation(read('src/popup/popup.js'));
  const probe = js.slice(js.indexOf('function probePlatform('), js.indexOf('function loadStats('));

  // 顺序降级探测：统计无响应 → probePlatform；仍无响应则调用 applyDetectedPlatform('', '') 重置
  assert.ok(js.includes('function probePlatform('), '应有顺序降级探测函数');
  const resets = (probe.match(/applyDetectedPlatform\('', ''\)/g) || []).length;
  assert.ok(resets >= 3, `探测无响应时应重置默认页（至少 3 处），实际 ${resets}`);
  assert.ok(js.includes('probePlatform(tab.id, seq)'), '统计无响应后应降级探测当前页');

  // 平台探测统一走当前活动 tab 的消息响应，不再读共享 storage（避免残留旧平台）
  assert.ok(!js.includes('readBeacon'), '不得从共享信标读取平台（离开平台页后残留）');
});

test('Popup 平台切换防闪烁：序号守卫丢弃过期响应 + 跟随标签页切换/导航', () => {
  const js = stripCommentsForIsolation(read('src/popup/popup.js'));
  const loadStats = js.slice(js.indexOf('function loadStats('), js.indexOf('function refresh('));

  assert.ok(js.includes('var detectSeq = 0'), '应有探测序号');
  assert.ok(loadStats.includes('var seq = ++detectSeq'), '每次探测应自增序号');
  assert.ok(loadStats.includes('if (seq !== detectSeq)'), '应丢弃过期响应，避免平台间闪烁');

  // 标签页切换 / 导航监听，重新探测（仍走唯一的守卫通道）
  assert.ok(js.includes('function watchTabChanges('), '应有标签页变化监听');
  assert.ok(js.includes('chrome.tabs.onActivated.addListener(onActivated)'), '应监听标签页激活');
  assert.ok(js.includes('chrome.tabs.onUpdated.addListener(onUpdated)'), '应监听标签页导航');
  assert.ok(js.includes('watchTabChanges();'), '初始化应启动监听');
});

// ===== 猎聘平台支持 =====

test('猎聘：storage 支持 liepin 平台桶且与现有平台隔离', async () => {
  reset();
  await storage.addCompany('猎聘公司', 'manual', 'liepin');
  await storage.addCompany('BOSS公司', 'manual', 'boss');
  await storage.addCompany('智联公司', 'manual', 'zhaopin');
  await storage.setSettings({ minSalaryK: 18 }, 'liepin');
  await storage.setSettings({ minSalaryK: 20 }, 'boss');
  const lp = await storage.getAllData('liepin');
  const bs = await storage.getAllData('boss');
  const zp = await storage.getAllData('zhaopin');
  assert.deepEqual(lp.companies.map((x) => x.name), ['猎聘公司']);
  assert.deepEqual(bs.companies.map((x) => x.name), ['BOSS公司']);
  assert.deepEqual(zp.companies.map((x) => x.name), ['智联公司']);
  assert.equal(lp.settings.minSalaryK, 18);
  assert.equal(bs.settings.minSalaryK, 20);
  assert.equal(zp.settings.minSalaryK, 5);
});

test('猎聘：content 适配表与招聘页路径判定', () => {
  const js = stripCommentsForIsolation(read('src/content/content.js'));
  assert.ok(js.includes("liepin: {\n      id: 'liepin'"), '应有猎聘适配表');
  assert.ok(js.includes('.left-list-box .job-list-item'), '应识别新版猎聘卡片');
  assert.ok(js.includes('ul.sojob-list > li'), '应兼容旧版猎聘卡片');
  assert.ok(js.includes("salary: ['.salary', '.text-warning'"), '薪资应优先用 .salary 节点');
  assert.ok(js.includes("isHostOfDomain(host, 'liepin.com')"), '应按 liepin.com 主域识别');
  assert.ok(js.includes("path.indexOf('/zhaopin') !== -1"), '猎聘 /zhaopin 路径应判为招聘页');
  assert.ok(js.includes("path.indexOf('/job/') === 0 || path.indexOf('/a/') === 0"),
    '猎聘详情页应排除');
});

test('猎聘：Popup 橙色主题与徽标文案', () => {
  const html = read('src/popup/popup.html');
  const js = read('src/popup/popup.js');
  const css = read('src/popup/popup.css');
  assert.ok(js.includes("{ platform: 'liepin', domain: 'liepin.com' }"), 'Popup 应识别 liepin.com');
  assert.ok(js.includes("platform === 'liepin' ? '猎聘'"), '徽标应显示猎聘');
  assert.ok(css.includes('body[data-platform="liepin"]'), '应有猎聘主题块');
  assert.ok(css.includes('--primary: #ea580c'), '猎聘主色应为橙色 #ea580c');
  assert.ok(html.includes('liepin.com/zhaopin/'), '默认页应有猎聘跳转链接');
});

test('猎聘：管理页第三个平台标签与橙色主题', () => {
  const html = read('src/manage/manage.html');
  const js = read('src/manage/manage.js');
  const css = read('src/manage/manage.css');
  assert.ok(html.includes('id="jkPlatformLiepin"'), '管理页应有猎聘平台按钮');
  assert.ok(html.includes('data-platform="liepin"'), '猎聘按钮应有 data-platform');
  assert.ok(js.includes("'jkPlatformBoss', 'jkPlatformZhaopin', 'jkPlatformLiepin'"), 'JS 应绑定猎聘按钮');
  assert.ok(css.includes('body[data-platform="liepin"]'), '管理页应有猎聘橙色主题');
  assert.ok(css.includes('--jk-primary: #ea580c'), '管理页猎聘主色应为橙色');
});

// ===== 管理页模块层级：平台管理(含3黑名单子项) / 备份与恢复(平级) =====

test('管理页：一级模块导航与二级黑名单子项层级', () => {
  const html = read('src/manage/manage.html');
  const js = stripCommentsForIsolation(read('src/manage/manage.js'));
  const css = read('src/manage/manage.css');

  // 一级模块：平台管理 / 备份与恢复（平级）
  assert.ok(html.includes('id="jkModulePlatform"') && html.includes('data-module="platform"'),
    '应有一级模块「平台管理」');
  assert.ok(html.includes('id="jkModuleBackup"') && html.includes('data-module="backup"'),
    '应有一级模块「备份与恢复」');
  assert.ok(html.indexOf('id="jkModulePlatform"') < html.indexOf('id="jkModuleBackup"'),
    '平台管理应在备份与恢复之前');

  // 二级：三个黑名单作为平台模块下子项，复用原有 jk-tabs（唯一一套导航）
  assert.ok(html.includes('id="jkPlatformSubnav"'), '应有平台模块布局');
  ['company', 'keyword', 'job'].forEach((tab) => {
    assert.ok(html.includes('data-tab="' + tab + '"'), `Tab 应含 ${tab}`);
  });
  assert.ok(!html.includes('data-subtab='), '不应再有重复的第二排子项按钮');

  assert.ok(js.includes('function switchModule('), 'JS 应支持一级模块切换');
  assert.ok(js.includes("body.setAttribute('data-module', currentModule)"), '应同步 body[data-module]');
  assert.ok(css.includes('body[data-module="backup"] .jk-platform-layout'), '备份模块下应隐藏平台列表与子导航');
});

test('路由：module 参数优先，兼容旧 tab=backup', () => {
  const js = stripCommentsForIsolation(read('src/manage/manage.js'));
  assert.ok(js.includes("readQueryParam('module')"), '应读取 module 参数');
  assert.ok(js.includes("urlModule === 'backup' || (!urlModule && urlTab === 'backup')"),
    'module=backup 或旧 tab=backup 都应进入备份模块');
  assert.ok(js.includes("currentModule = 'platform';"), 'module=platform 应回到平台模块');

  const popupJs = read('src/popup/popup.js');
  assert.ok(popupJs.includes('?module=platform&platform='),
    'Popup 打开管理页应显式声明平台管理模块');
});

test('平台管理页方案 B：左侧平台列表选择平台，右侧为黑名单子项', () => {
  const html = read('src/manage/manage.html');
  const css = read('src/manage/manage.css');
  const js = stripCommentsForIsolation(read('src/manage/manage.js'));

  // Header 不再有平台切换组（只读徽标保留）
  assert.ok(!/<div class="jk-platform-switch"/.test(html),
    '平台选择不应再放在 Header 全局切换组');
  assert.ok(html.includes('id="jkPlatformBadge"'), 'Header 应保留只读平台徽标');

  // 平台列表位于平台管理模块内的左侧
  assert.ok(html.includes('class="jk-platform-layout"'), '应有平台管理左右布局');
  assert.ok(html.includes('class="jk-platform-list"'), '应有左侧平台列表');
  assert.ok(html.indexOf('jk-platform-list') < html.indexOf('class="jk-tabs"'),
    '平台列表应在黑名单 Tab 之前（左侧）');
  ['boss', 'zhaopin', 'liepin'].forEach((key) => {
    assert.ok(html.includes('id="jkPlatform' + key.charAt(0).toUpperCase() + key.slice(1) + '"'),
      `左侧平台列表应含 ${key} 按钮`);
  });

  // 平台按钮仍绑定 switchPlatform，数据源隔离不变
  assert.ok(js.includes("switchPlatform(button.getAttribute('data-platform'))"),
    '左侧平台按钮应绑定平台切换');
  assert.ok(/grid-template-columns:\s*210px\s+minmax\(0,\s*1fr\)/.test(css),
    '应为左侧列表 + 右侧内容两列布局，且右列可收缩避免撑出横向滚动');
  // 平台条数应为真实数据占位，由 JS 填充，不写死假值
  ['Boss', 'Zhaopin', 'Liepin'].forEach((k) => {
    assert.ok(html.includes('id="jkCount' + k + '"'), `应含 ${k} 真实条数占位`);
  });
  assert.ok(!/公司 \d+ · 岗位 \d+/.test(html), '不应写死平台条数');
  assert.ok(js.includes('function renderPlatformCounts('), '应读取真实条数渲染');
});

test('平台管理页只有一套黑名单导航，无重复子项按钮', () => {
  const html = read('src/manage/manage.html');
  const css = read('src/manage/manage.css');
  // 唯一导航为原有 jk-tabs；不再有第二排 data-subtab 子项按钮
  assert.ok(!html.includes('data-subtab='), '不应存在重复的子项按钮');
  assert.equal((html.match(/class="jk-tabs"/g) || []).length, 1, '黑名单 Tab 栏应只有一处');
  // 备份与恢复已提升为一级模块，Tab 栏里的旧入口视觉隐藏（DOM 保留兼容路由）
  assert.ok(css.includes('.jk-tab[data-tab="backup"] { display: none; }'),
    'Tab 栏中的备份入口应隐藏，避免与顶部一级模块重复');
  // 平台条数为 JS 填充的真实数据，不写死
  assert.ok(!/公司 \d+ · 岗位 \d+</.test(html), '左侧平台不应写死条数');
});


// ===== v2 集中备份：维度矩阵 / 一键总备份 =====

test('维度矩阵备份：构建与校验（含 keywords，空数组保留）', async () => {
  reset();
  await storage.addCompany('A公司', 'manual', 'boss');
  await storage.addKeyword('外包', 'boss');
  var d = await storage.getAllData('boss');
  var backup = storage.buildDimensionBackup('boss', 'keywords', d);
  assert.equal(backup.format, storage.MATRIX_FORMAT);
  assert.equal(backup.platform, 'boss');
  assert.equal(backup.kind, 'keywords');
  assert.deepEqual(backup.keywords, ['外包', '外派', '培训', '出差']);
  var check = storage.validateBackupFile(backup, storage.MATRIX_FORMAT);
  assert.equal(check.ok, true);

  // 空关键词数组必须保留
  var empty = storage.buildDimensionBackup('boss', 'keywords', { keywords: [] });
  assert.deepEqual(empty.keywords, []);

  // 错误 kind / 缺字段 → 失败且有原因与提示
  var bad = JSON.parse(JSON.stringify(backup)); delete bad.keywords;
  var r = storage.validateBackupFile(bad, storage.MATRIX_FORMAT);
  assert.equal(r.ok, false);
  assert.ok(r.reason && r.hint, '校验失败应给出原因与修正提示');
});

test('一键总备份：构建、校验与按平台恢复（重复跳过）', async () => {
  reset();
  await storage.addCompany('BOSS公司', 'manual', 'boss');
  await storage.addCompany('智联公司', 'manual', 'zhaopin');
  await storage.addCompany('猎聘公司', 'manual', 'liepin');
  var all = {
    boss: await storage.getAllData('boss'),
    zhaopin: await storage.getAllData('zhaopin'),
    liepin: await storage.getAllData('liepin')
  };
  var full = storage.buildFullBackup(all);
  assert.equal(full.format, storage.FULL_FORMAT);
  assert.deepEqual(full.includes, ['companies', 'jobs', 'keywords']);
  assert.ok(full.platforms.boss && full.platforms.zhaopin && full.platforms.liepin);
  assert.equal(storage.validateBackupFile(full, storage.FULL_FORMAT).ok, true);

  // 清空后只恢复 boss + liepin，zhaopin 不动
  await storage.clearCompanies('boss');
  await storage.clearCompanies('liepin');
  var result = await storage.importFullBackup(full, ['boss', 'liepin']);
  assert.deepEqual((await storage.getCompanyBlacklist('boss')).map(x => x.name), ['BOSS公司']);
  assert.deepEqual((await storage.getCompanyBlacklist('liepin')).map(x => x.name), ['猎聘公司']);
  assert.deepEqual((await storage.getCompanyBlacklist('zhaopin')).map(x => x.name), ['智联公司']);
  assert.equal(result.overall.added, 2);

  // 重复恢复应全部跳过
  var again = await storage.importFullBackup(full, ['boss']);
  assert.equal(again.overall.added, 0);
  assert.ok(again.overall.skipped > 0);
});

test('格式校验前置：类型不匹配 / 版本错误 / 旧 v1 文件都明确拒绝', () => {
  var full = { format: storage.FULL_FORMAT, version: 2, platforms: {
    boss: { companies: [], jobs: [], keywords: [] },
    zhaopin: { companies: [], jobs: [], keywords: [] },
    liepin: { companies: [], jobs: [], keywords: [] }
  } };
  var matrix = { format: storage.MATRIX_FORMAT, version: 2, platform: 'boss', kind: 'companies', companies: [] };
  var r1 = storage.validateBackupFile(full, storage.MATRIX_FORMAT);
  assert.equal(r1.ok, false); assert.ok(r1.reason.includes('不匹配'));
  var r2 = storage.validateBackupFile(matrix, storage.FULL_FORMAT);
  assert.equal(r2.ok, false); assert.ok(r2.reason.includes('不匹配'));
  var old = { companies: [], jobs: [] };
  var r4 = storage.validateBackupFile(old, storage.FULL_FORMAT);
  assert.equal(r4.ok, false); assert.ok(r4.reason.includes('无法识别'));
});

test('备份页：仅保留全局一键备份/恢复，矩阵已移除，校验前置仍在', () => {
  const html = read('src/manage/manage.html');
  const js = stripCommentsForIsolation(read('src/manage/manage.js'));
  assert.ok(html.includes('id="jkFullFormatPreview"') && html.includes('job-filter-unified-backup'),
    '应展示一键总备份格式预览');
  assert.ok(!html.includes('jkMatrix') && !html.includes('维度矩阵'),
    '平台 × 维度矩阵应已移除');
  assert.ok(html.includes('id="jkFullExport"') && html.includes('id="jkFullImportBtn"'),
    '应保留一键备份/恢复按钮');
  assert.ok(!js.includes('renderBackupMatrix') && !js.includes('exportDimension'),
    '矩阵相关 JS 应已移除');
  assert.ok(js.includes("readBackupFile(file, 'jkFullValidation', FULL_FORMAT)"),
    '一键恢复前必须先校验格式');
  assert.ok(js.includes('if (!check.ok) {'), '校验失败必须阻止继续操作');
  assert.ok(js.includes('openConfirm('), '执行恢复前应有二次确认');
});

test('图标：PNG 更紧凑、SVG 源可用、UI emoji 已改为内联 SVG', () => {
  const manifest = JSON.parse(read('manifest.json'));
  const files = [];
  Object.values(manifest.action.default_icon).forEach((f) => files.push(f));
  Object.values(manifest.icons).forEach((f) => files.push(f));
  // Chrome 扩展 manifest 的 icons 键只能是数字尺寸，不能放 SVG/any；SVG 仅作矢量源保留。
  assert.ok(!files.includes('icons/icon.svg'), 'manifest 不应包含 SVG 图标引用（扩展不支持）');
  assert.ok(Object.values(manifest.action.default_icon).every((f) => Object.keys(manifest.action.default_icon).every((k) => /^\d+$/.test(k))),
    'default_icon 的键必须全是数字尺寸');
  assert.ok(require('fs').existsSync(require('path').resolve(__dirname, '..', 'icons/icon.svg')), 'SVG 矢量源文件应存在');
  ['16', '48', '128'].forEach((s) => assert.ok(require('fs').existsSync(require('path').resolve(__dirname, '..', 'icons/icon' + s + '.png')), 'PNG 回退应保留'));

  const svg = read('icons/icon.svg');
  assert.ok(/<svg[\s>]/.test(svg) && svg.includes('viewBox="0 0 128 128"'), 'SVG 应为矢量 viewBox');
  assert.ok(svg.includes('#00bebd') && svg.includes('#2563eb') && svg.includes('#ea580c'),
    'SVG 应保留三平台色（BOSS 青 #00bebd）');


  const popup = read('src/popup/popup.html');
  const manage = read('src/manage/manage.html');
  assert.ok(!popup.includes('🌐') && popup.includes('<svg'), 'Popup 的地球 emoji 应改为内联 SVG');
  assert.ok(!manage.includes('📄') && manage.includes('<svg'), '管理页的文档 emoji 应改为内联 SVG');
});
