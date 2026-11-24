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

test('v1 老数据迁移：整体进入 boss 桶，zhaopin 从干净默认开始', async () => {
  reset({
    version: 1,
    settings: { minSalaryK: 9, enabled: false },
    companies: [{ name: '老公司', reason: 'manual' }],
    jobs: [{ key: 'old:1', company: '老公司', title: '旧岗位', salaryText: '15-20K' }],
    keywords: ['外包']
  });
  const boss = await storage.getAllData('boss');
  assert.equal(boss.settings.minSalaryK, 9, '老阈值迁移到 boss');
  assert.equal(boss.settings.enabled, false, '老开关迁移到 boss');
  assert.deepEqual(boss.companies.map((x) => x.name), ['老公司']);
  assert.equal(boss.jobs[0].salaryText, '15-20K');
  assert.deepEqual(boss.keywords, ['外包']);
  assert.equal(boss.companies[0].platform, 'boss', '记录补平台标识');

  const zhaopin = await storage.getAllData('zhaopin');
  assert.equal(zhaopin.companies.length, 0, '智联不应看到 BOSS 老数据');
  assert.equal(zhaopin.jobs.length, 0);
  assert.equal(zhaopin.settings.minSalaryK, 5, '智联用默认阈值');
  assert.equal(zhaopin.settings.enabled, true, '智联用默认开关');
});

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
  assert.equal(zhaopin.minSalaryK, 12);
  assert.equal(zhaopin.enabled, false);

  // 再次局部更新 boss，不应影响 zhaopin
  await storage.setSettings({ minSalaryK: 30 }, 'boss');
  assert.equal((await storage.getSettings('boss')).minSalaryK, 30);
  assert.equal((await storage.getSettings('zhaopin')).minSalaryK, 12);
});

test('导入按目标平台写入，另一平台不变', async () => {
  reset();
  await storage.addCompany('原有公司', 'manual', 'boss');
  const result = await storage.importBackup({ companies: [{ name: '新导入公司' }] }, 'zhaopin');
  assert.equal(result.companiesAdded, 1);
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
});

test('Popup：平台徽标与跳转参数', () => {
  const html = read('src/popup/popup.html');
  const js = read('src/popup/popup.js');
  assert.ok(html.includes('id="platformBadge"'), 'Popup 应有平台徽标');
  assert.ok(js.includes('applyDetectedPlatform(response.platform)'), '应从统计响应读取平台');
  assert.ok(js.includes("'?platform=' + encodeURIComponent(currentPlatform)"),
    '打开管理页应携带 platform 参数');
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

// ===== 主题色：按平台自动切换（BOSS 绿 / 智联 蓝） =====

for (const [label, cssPath, jsPath, prefix] of [
  ['Popup', 'src/popup/popup.css', 'src/popup/popup.js', '--'],
  ['管理页', 'src/manage/manage.css', 'src/manage/manage.js', '--jk-']
]) {
  test(`${label}：主题色按 data-platform 切换，BOSS 绿 / 智联 蓝`, () => {
    const css = read(cssPath);
    const js = read(jsPath);

    // body 上写平台标识，驱动主题切换
    assert.ok(js.includes('document.body.setAttribute(\'data-platform\', platform)'),
      `${jsPath} 应在平台上变更时更新 body 的 data-platform`);

    // 默认 :root 为绿色系（BOSS），zhaopin 覆盖为蓝色系
    assert.ok(css.includes(`${prefix}primary: #16a34a`), `${cssPath} 默认主色应为 BOSS 绿`);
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
