'use strict';

/**
 * 悬浮操作按钮「图标 + 文字横排」专项回归测试。
 *
 * 沿革：旧实现两个中文长按钮绝对定位在卡片右上角（top:8px/right:8px）压住薪资；
 * 方案 B 缩短文案并移到卡片右侧中部；本轮在此基础上改为「图标 + 文字」组合、
 * 两个操作项恢复同一行水平排列，保持功能、点击行为与状态切换不变。
 *
 * 本测试用静态断言锁定改动边界：
 * - 文案、title、data-jk-action、捕获阶段阻止跳转均保留（DOM 结构未动）；
 * - 操作区定位右中 + 水平同行 + 不换行 + 图标/文字对齐稳定；
 * - 图标为内联 SVG + currentColor，不引入外部请求；
 * - 权限仍仅 storage，过滤逻辑与中性标记不受影响。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/** 截取 .jk-actions 规则块（到下一个 } 为止）。 */
function ruleBlock(css, selector) {
  const at = css.indexOf(selector);
  assert.ok(at >= 0, `CSS 缺少选择器 ${selector}`);
  const open = css.indexOf('{', at);
  const close = css.indexOf('}', open);
  assert.ok(open > 0 && close > open, `${selector} 规则块不完整`);
  return css.slice(open, close);
}

test('方案 B：按钮文案缩短且旧长文案不得复活', () => {
  const js = read('src/content/content.js');
  assert.ok(js.includes("companyBtn.textContent = '屏蔽公司';"), '公司按钮应为短文案「屏蔽公司」');
  assert.ok(js.includes("jobBtn.textContent = '屏蔽岗位';"), '岗位按钮应为短文案「屏蔽岗位」');
  assert.ok(!js.includes('屏蔽此公司') && !js.includes('屏蔽此岗位'), '旧长文案不得残留');
});

test('方案 B：title 完整说明与 data-jk-action 语义保留', () => {
  const js = read('src/content/content.js');
  assert.ok(js.includes("companyBtn.title = '隐藏该公司的所有职位'"), '公司按钮 title 说明应保留');
  assert.ok(js.includes("jobBtn.title = '仅隐藏当前职位'"), '岗位按钮 title 说明应保留');
  assert.ok(js.includes("companyBtn.setAttribute('data-jk-action', 'company')"));
  assert.ok(js.includes("jobBtn.setAttribute('data-jk-action', 'job')"));
  // 点击仍在捕获阶段处理，避免触发卡片跳转。
  assert.ok(/addEventListener\('click', handleActionClick, true\)/.test(js));
});

test('方案 B：操作区定位到卡片右侧中部（不再压右上角薪资）', () => {
  const css = read('src/content/content.css');
  const block = ruleBlock(css, '.jk-actions {');

  assert.ok(/top:\s*50%/.test(block), '应垂直居中：top:50%');
  assert.ok(/right:\s*\d+px/.test(block), '应靠右定位');
  assert.ok(/translate\([^)]*-50%\)/.test(block), '应保留 translateY(-50%) 实现垂直居中');

  // 旧右上角定位（top:8px）不得复活。
  assert.ok(!/top:\s*8px/.test(block), '不得回到旧 top:8px 右上角定位');

  // hover / focus-within 仍负责显示，且动画位移改写为 translateX 不覆盖居中。
  const hoverBlock = ruleBlock(css, '[data-jk-card]:hover > .jk-actions,');
  assert.ok(/opacity:\s*1/.test(hoverBlock), '悬浮时应显示');
  assert.ok(/pointer-events:\s*auto/.test(hoverBlock), '悬浮时应可点击');
  assert.ok(/translate\([^)]*-50%\)/.test(hoverBlock), '悬浮态须保留 -50% 垂直居中');
});

test('图标+文字：两个操作项同一行水平排列，且各状态不换行', () => {
  const css = read('src/content/content.css');
  const block = ruleBlock(css, '.jk-actions {');

  // 水平同行：显式 row，且不允许换行。
  assert.ok(/flex-direction:\s*row/.test(block), '应水平排列（flex-direction:row）');
  assert.ok(/flex-wrap:\s*nowrap/.test(block), 'flex-wrap:nowrap 保证不换行');
  assert.ok(!/flex-direction:\s*column/.test(block), '不得回到竖排');
  assert.ok(/align-items:\s*center/.test(block), '操作项应垂直居中对齐');

  // 按钮自身：inline-flex + 垂直居中 + nowrap + 不压缩，保证布局稳定。
  const btnBlock = ruleBlock(css, '.jk-action-btn {');
  assert.ok(/display:\s*inline-flex/.test(btnBlock), '按钮应为 inline-flex 让图标与文字同行');
  assert.ok(/align-items:\s*center/.test(btnBlock), '按钮内图标与文字应垂直居中');
  assert.ok(/white-space:\s*nowrap/.test(btnBlock), '按钮文案不得换行');
  assert.ok(/flex:\s*0 0 auto/.test(btnBlock), '按钮不得被压缩变形');
  assert.ok(/gap:\s*\d+px/.test(btnBlock), '图标与文字应有统一间距');
});

test('图标+文字：图标为内联 SVG + currentColor，无外部请求且状态配色一致', () => {
  const css = read('src/content/content.css');

  // 伪元素图标：背景取 currentColor，随文字在默认/hover 状态同步变色。
  const iconBase = ruleBlock(css, '.jk-action-btn::before {');
  assert.ok(/background-color:\s*currentColor/.test(iconBase), '图标颜色应取 currentColor 以跟随状态');
  assert.ok(/flex:\s*0 0 auto/.test(iconBase), '图标不得被压缩');
  assert.ok(/width:\s*\d+px/.test(iconBase) && /height:\s*\d+px/.test(iconBase), '图标应有固定统一尺寸');
  assert.ok(/mask-repeat/.test(iconBase) && /mask-size:\s*contain/.test(iconBase), '图标应作为遮罩等比显示');

  // 两个动作各有一枚公司/岗位语义图标，均为内联 data URI，不含外链。
  ['company', 'job'].forEach((action) => {
    const iconRule = ruleBlock(css, `.jk-action-btn[data-jk-action="${action}"]::before {`);
    assert.ok(/mask-image:\s*url\("data:image\/svg\+xml,/.test(iconRule),
      `${action} 图标应为内联 SVG data URI`);
    // 只拦截真正的外部 url() 引用；SVG 的 xmlns='http://www.w3.org/2000/svg' 是命名空间标识，不算外链。
    assert.ok(!/url\(\s*['"]?https?:\/\//.test(iconRule), `${action} 图标不得引用外部 url()`);
    assert.ok(!/url\(\s*['"]?\/\//.test(iconRule), `${action} 图标不得引用协议相对外链`);
    assert.ok(/%23/.test(iconRule), 'SVG 中的 # 应编码为 %23 以保证 data URI 合法');
  });

  // DOM 结构未动：textContent 仍是纯文字，点击行为断言不受影响。
  const js = read('src/content/content.js');
  assert.ok(js.includes("companyBtn.textContent = '屏蔽公司';"));
  assert.ok(js.includes("jobBtn.textContent = '屏蔽岗位';"));
});

test('方案 B：权限与过滤边界零越界', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.deepEqual(manifest.permissions, ['storage'], '权限仍应仅 storage');
  assert.deepEqual(manifest.background, { service_worker: 'src/background/background.js' },
    '仅允许夸克兼容 service worker');
  assert.ok(!manifest.host_permissions || manifest.host_permissions.length === 0, '不得申请 host_permissions');

  const js = read('src/content/content.js');
  // 过滤顺序未变：黑名单早于薪资，关键词位于两者之间。
  const blacklistAt = js.indexOf('checkCardBlocked(info');
  const keywordAt = js.indexOf('containsAnyKeyword(info.title');
  const salaryAt = js.indexOf('shouldHideBySalary(info.salaryText');
  assert.ok(blacklistAt > 0 && keywordAt > blacklistAt && salaryAt > keywordAt,
    '过滤顺序应为 黑名单 → 关键词 → 薪资，未被布局改动破坏');
});
