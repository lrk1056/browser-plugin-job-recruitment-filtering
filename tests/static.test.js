'use strict';

/**
 * 静态审查（不启动浏览器）：manifest 结构、文件引用完整性、
 * DOM 标记一致性、过滤/恢复闭环、Popup XSS 转义。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(ROOT, p));

test('manifest.json：MV3 结构、权限边界与脚本引用完整', () => {
  const m = JSON.parse(read('manifest.json'));
  assert.equal(m.manifest_version, 3);
  assert.ok(m.permissions.includes('storage'), '需要 storage 权限');
  assert.ok(!m.host_permissions || m.host_permissions.length === 0, '不应申请 host_permissions');

  // 边界声明：不得申请网络拦截类权限，也不得有后台常驻脚本。
  ['webRequest', 'webRequestBlocking', 'declarativeNetRequest', 'proxy', 'tabs']
    .forEach((p) => assert.ok(!m.permissions.includes(p), `不应申请 ${p} 权限`));
  assert.deepEqual(m.background, { service_worker: 'src/background/background.js' },
    '仅允许夸克兼容 service worker');

  assert.ok(m.content_scripts.length >= 1);
  const cs = m.content_scripts[0];
  ['src/core/salary.js', 'src/core/blacklist.js', 'src/core/storage.js', 'src/content/content.js']
    .forEach((f) => assert.ok(cs.js.includes(f), `content_scripts 缺少 ${f}`));
  assert.ok(cs.js.includes('src/content/content.css') || cs.css.includes('src/content/content.css'));

  cs.js.concat(cs.css).forEach((f) => assert.ok(exists(f), `清单引用的文件不存在：${f}`));
  assert.ok(exists(m.action.default_popup), '默认 popup 文件不存在');
  Object.values(m.action.default_icon).forEach((f) => assert.ok(exists(f), `图标不存在：${f}`));
  Object.values(m.icons).forEach((f) => assert.ok(exists(f), `图标不存在：${f}`));
  assert.ok(cs.matches.some((s) => s.includes('/web/geek/jobs')), '应匹配职位列表页');
  assert.deepEqual(m.permissions, ['storage'], '权限必须精确等于 storage，不得扩张');
});

test('popup.html：脚本/CSS 引用存在，且 popup.js 绑定的 id 全部存在', () => {
  const html = read('src/popup/popup.html');
  const js = read('src/popup/popup.js');

  const scripts = Array.from(html.matchAll(/<script[^>]+src="([^"]+)"/g), (m) => m[1]);
  const styles = Array.from(html.matchAll(/<link[^>]+href="([^"]+)"/g), (m) => m[1]);
  scripts.concat(styles).forEach((ref) => {
    assert.ok(exists(path.join('src/popup', ref)), `popup 引用文件不存在：${ref}`);
  });
  assert.ok(scripts.some((s) => s.includes('blacklist.js')), 'popup 需加载 blacklist.js');
  assert.ok(scripts.some((s) => s.includes('storage.js')), 'popup 需加载 storage.js');

  const usedIds = Array.from(js.matchAll(/\$\('([^']+)'\)/g), (m) => m[1]);
  const missing = Array.from(new Set(usedIds)).filter((id) => !html.includes(`id="${id}"`));
  assert.deepEqual(missing, [], `popup.js 引用了 HTML 中不存在的 id：${missing.join(', ')}`);
});

test('content.js：隐藏/恢复闭环与黑名单防误恢复', () => {
  const js = read('src/content/content.js');
  assert.ok(/setAttribute\('data-jk-reason'/.test(js), '隐藏时应记录 reason 标记');
  assert.ok(/removeAttribute\('data-jk-reason'\)/.test(js), '恢复时应清除 reason 标记');
  assert.ok(/data-jk-prev-display/.test(js), '应保存隐藏前的 display 以便恢复');
  assert.ok(/getAttribute\('data-jk-hidden'\)/.test(js), '恢复只针对本插件隐藏的卡片');

  // 关键顺序：黑名单判断必须早于薪资判断，且配置变化时全量重算。
  const blacklistAt = js.indexOf('checkCardBlocked');
  const salaryAt = js.indexOf('shouldHideBySalary(info.salaryText');
  assert.ok(blacklistAt > 0 && salaryAt > blacklistAt, '黑名单判断应早于薪资判断');
  assert.ok(/function applyAllFilters/.test(js) && /applyCardFilter\(card\)/.test(js), '应全量重算已发现卡片');

  // 悬浮按钮：两个动作、捕获阶段阻止冒泡（方案 B 短文案）。
  assert.ok(js.includes("'屏蔽公司'") && js.includes("'屏蔽岗位'"));
  assert.ok(!js.includes("'屏蔽此公司'") && !js.includes("'屏蔽此岗位'"), '不应残留旧长文案');
  assert.ok(/addEventListener\('click', handleActionClick, true\)/.test(js), '点击应在捕获阶段处理');
});

test('content.css 与 content.js：属性标记一致', () => {
  const css = read('src/content/content.css');
  const js = read('src/content/content.js');
  ['jk-hidden-card', 'jk-actions', 'jk-action-btn',
    'jk-toast', 'data-jk-card']
    .forEach((token) => {
      assert.ok(js.includes(token), `JS 缺少标记 ${token}`);
      assert.ok(css.includes(token), `CSS 缺少对应样式 ${token}`);
    });
});

test('popup.js：用户数据写入 innerHTML 前经过 HTML 转义', () => {
  const js = read('src/popup/popup.js');
  assert.ok(/function escapeHtml/.test(js), '应提供 escapeHtml');
  [/\.replace\(\/&\/g, '&amp;'\)/, /\.replace\(\/<\/g, '&lt;'\)/, /\.replace\(\/>\/g, '&gt;'\)/,
    /\.replace\(\/"\/g, '&quot;'\)/, /\.replace\(\/'\/g, '&#39;'\)/]
    .forEach((re) => assert.ok(re.test(js), 'escapeHtml 转义不完整'));
  // QA 独立复核：公司名改为 decode → escapeHtml；旧字面量 escapeHtml(item.name)
  // 只属于被删掉的公司删除按钮，现改为断言等价的 decode→escapeHtml 形式。
  ['escapeHtml(decodeFontText(item.name))', 'escapeHtml(item.reason', 'escapeHtml(formatDate(item.createdAt))',
    'escapeHtml(item.key)', 'escapeHtml(label)', 'escapeHtml(sub)', 'escapeHtml(decodeFontText(word))']
    .forEach((s) => assert.ok(js.includes(s), `存在未转义的用户数据插入点：${s}`));
  assert.ok(!js.includes('data-remove-company="'), 'Popup 公司黑名单已改为纯展示');
  assert.ok(js.includes('data-remove-job="'), '职位删除按钮同理');
});

test('Bug 修复静态校验：content.js 不再把「不限」当薪资、不再有面议提取函数', () => {
  const js = read('src/content/content.js');
  assert.ok(!js.includes('extractNegotiableFromText'), '应删除 extractNegotiableFromText');
  assert.ok(!js.includes('/(面议|不限)/'), 'SALARY_TEXT_RE 不得再包含「不限」，否则「经验不限」会被当薪资');
  const salaryTextRe = js.match(/var SALARY_TEXT_RE = \/([^/]*)\//);
  assert.ok(salaryTextRe, '应保留真正的非数值薪资正则 SALARY_TEXT_RE');
  assert.ok(!salaryTextRe[1].includes('不限'), 'SALARY_TEXT_RE 不得匹配「不限」');
  assert.ok(/function parseExplicitSalary/.test(js), '应新增 parseExplicitSalary 只接受带单位的数值薪资');
  assert.ok(/function extractNumericSalaryText/.test(js), '应新增 extractNumericSalaryText');
});

test('诊断通道静态校验：[jk] scan 日志、BOSS_FILTER_STATS 消息与 Popup 统计行齐备', () => {
  const js = read('src/content/content.js');
  const html = read('src/popup/popup.html');
  const popupJs = read('src/popup/popup.js');

  assert.ok(js.includes('[jk] scan'), '应有中性日志 [jk] scan 供自查');
  assert.ok(js.includes('BOSS_FILTER_STATS'), 'content.js 应响应诊断消息');
  assert.ok(/function collectDiagnostics/.test(js), '应有诊断快照汇总函数');
  assert.ok(html.includes('id="scanStats"'), 'popup.html 应有 scanStats 统计行');
  assert.ok(html.includes('id="refreshStatsBtn"'), 'popup.html 应有刷新统计按钮');
  assert.ok(popupJs.includes('BOSS_FILTER_STATS'), 'popup.js 应请求诊断数据');
  assert.ok(/function loadStats/.test(popupJs), 'popup.js 应有 loadStats');
  assert.ok(html.includes('低于 5K 的职位将自动隐藏'), '默认阈值应为 5K');
  assert.ok(!html.includes('面议/不限及识别失败的薪资一律保留') &&
    !popupJs.includes('面议/不限及识别失败的薪资一律保留'), 'Popup 不应再外显该说明文案');
});

test('salary.js：fail-open 策略与 K/万单位优先级在源码中可核查', () => {
  const js = read('src/core/salary.js');
  assert.ok(/fail-open/.test(js), '应明确采用 fail-open 策略');
  assert.ok(/info\.isNegotiable \|\| !Number\.isFinite\(info\.lowerK\)/.test(js),
    '无法解析薪资时应直接放行');
  // 单位判定顺序：万 > K > 日 > 元/月，避免 /月 抢先匹配破坏 K/万薪资。
  const wanAt = js.indexOf("if (/万/.test(text))");
  const kAt = js.indexOf("if (/k/.test(text))");
  const dayAt = js.indexOf("if (/\\/(天|日)/.test(text))");
  const monthAt = js.indexOf("if (/\\/月|元\\/月/.test(text))");
  assert.ok(wanAt > 0 && kAt > wanAt && dayAt > kAt && monthAt > dayAt,
    'getUnitScale 判定顺序必须是 万 > K > 日 > 元/月');
});

// ===== 薪资 PUA 字体解码 BugFix 静态审查 =====

/** 提取具名函数的函数体语句（不含外层大括号），可用 new Function 还原执行。 */
function functionBody(js, name) {
  const start = js.indexOf('function ' + name + '(');
  if (start < 0) return null;
  const open = js.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < js.length; i += 1) {
    if (js[i] === '{') depth += 1;
    else if (js[i] === '}') {
      depth -= 1;
      if (depth === 0) return js.slice(open + 1, i);
    }
  }
  return null;
}

/** 从源码还原 escapeHtml 为可执行函数，用真实实现而非复刻来验证 XSS。 */
function compileEscapeHtml(js) {
  const body = functionBody(js, 'escapeHtml');
  assert.ok(body, '找不到 escapeHtml 函数体');
  return new Function('value', body);
}

/** 构造 PUA 数字：n=0 → U+E031('0')。 */
const puaChar = (n) => String.fromCharCode(0xE031 + n);
const PUA_SAMPLE = puaChar(1) + puaChar(5) + '-' + puaChar(2) + puaChar(5) + 'K';

test('font.js 加载顺序：manifest / popup.html / manage.html 均把 font.js 置于业务脚本之前', () => {
  const m = JSON.parse(read('manifest.json'));
  const cs = m.content_scripts[0];
  assert.ok(cs.js.includes('src/core/font.js'), 'content_scripts 缺少 font.js');
  const fontAt = cs.js.indexOf('src/core/font.js');
  const salaryAt = cs.js.indexOf('src/core/salary.js');
  const contentAt = cs.js.indexOf('src/content/content.js');
  assert.ok(fontAt >= 0 && fontAt < salaryAt && salaryAt < contentAt,
    'content_scripts 加载顺序必须是 font.js → salary.js → content.js');

  [['src/popup/popup.html', 'popup.js'], ['src/manage/manage.html', 'manage.js']]
    .forEach(([htmlPath, bizScript]) => {
      const html = read(htmlPath);
      const scripts = Array.from(html.matchAll(/<script[^>]+src="([^"]+)"/g), (m2) => m2[1]);
      const fontIdx = scripts.findIndex((s) => s.includes('font.js'));
      const salaryIdx = scripts.findIndex((s) => s.includes('salary.js'));
      const bizIdx = scripts.findIndex((s) => s.endsWith(bizScript));
      assert.ok(fontIdx >= 0, `${htmlPath} 缺少 font.js 引用`);
      assert.ok(salaryIdx > fontIdx, `${htmlPath} 中 font.js 应早于 salary.js`);
      assert.ok(bizIdx > fontIdx, `${htmlPath} 中 font.js 应早于 ${bizScript}`);
      scripts.forEach((ref) => {
        assert.ok(exists(path.join(path.dirname(htmlPath), ref)), `${htmlPath} 引用文件不存在：${ref}`);
      });
    });
  assert.ok(exists('src/core/font.js'), 'font.js 文件本身必须存在');
});

test('content.js：薪资提取前先解码 PUA（decode → parse 顺序不可颠倒）', () => {
  const js = read('src/content/content.js');
  assert.ok(/function decodeFontText/.test(js), 'content.js 应提供本地 decodeFontText 封装');
  const decodeDef = js.indexOf('function decodeFontText(');
  const extractDef = js.indexOf('function extractNumericSalaryText(');
  const parseDef = js.indexOf('function parseExplicitSalary(');
  assert.ok(decodeDef > 0 && decodeDef < extractDef && extractDef < parseDef,
    '函数定义顺序应为 decodeFontText → extractNumericSalaryText → parseExplicitSalary');

  // 调用点：decode 作为 parseExplicitSalary 的实参，即解码发生在解析之前。
  assert.ok(js.includes('parseExplicitSalary(decodeFontText(salaryNode.textContent))'),
    '薪资节点必须先 decode 再 parseExplicitSalary');
  assert.ok(js.includes('parseExplicitSalary(decodeFontText(card.textContent))'),
    '整卡片回退路径必须先 decode 再 parseExplicitSalary');

  // isValidCard 同样先解码再判断是否像薪资卡片，避免 PUA 卡片被漏识别。
  const isValidBody = functionBody(js, 'isValidCard');
  assert.ok(isValidBody, '找不到 isValidCard');
  assert.ok(isValidBody.indexOf('decodeFontText') >= 0 &&
    isValidBody.indexOf('decodeFontText') < isValidBody.indexOf('SALARY_NUM_RE'),
    'isValidCard 中 decode 必须早于薪资正则判断');

  // 落库字段全部先解码。
  ['companyNode', 'titleNode', 'locationNode'].forEach((node) => {
    assert.ok(js.includes(`decodeFontText(${node}.textContent)`), `${node} 应解码后再落库`);
  });

  // 降级路径：core.font 缺失时 no-op，不中断过滤。
  const decodeBody = functionBody(js, 'decodeFontText');
  assert.ok(decodeBody.includes('fontApi && typeof fontApi.decodeFontText'),
    'core.font 缺失时应安全降级为 no-op');
  assert.ok(decodeBody.includes("String(text == null ? '' : text)"), '降级路径应返回原字符串');
});

test('展示层：displaySalary / 公司名 / 岗位名 / meta 均为 decode → escapeHtml，删除键保留原值', () => {
  const popup = read('src/popup/popup.js');
  const manage = read('src/manage/manage.js');

  // 两个展示页的薪资展示都先 decode 再判空；结果进入 innerHTML 前再 escapeHtml。
  [popup, manage].forEach((js) => {
    const body = functionBody(js, 'displaySalary');
    assert.ok(body, '缺少 displaySalary');
    assert.ok(body.indexOf('decodeFontText') >= 0 && body.indexOf('decodeFontText') < body.indexOf('.trim()'),
      'displaySalary 必须先 decode 再判空');
    assert.ok(js.includes('escapeHtml(displaySalary(item.salaryText))'),
      'displaySalary 结果进入 innerHTML 前必须 escapeHtml');
  });

  // popup.js：公司名、职位 label、sub meta 均先 decode 再由 escapeHtml 包裹。
  assert.ok(popup.includes('escapeHtml(decodeFontText(item.name))'), 'popup 公司名应 decode → escapeHtml');
  const renderJobsBody = functionBody(popup, 'renderJobs');
  assert.ok(renderJobsBody, '找不到 renderJobs');
  assert.ok(renderJobsBody.includes('var label = decodeFontText(item.title || item.key)'), 'label 应先 decode');
  assert.ok(renderJobsBody.includes('var sub = [decodeFontText(item.company), decodeFontText(item.location)]'), 'meta 应先 decode');
  assert.ok(renderJobsBody.indexOf('var label = decodeFontText') < renderJobsBody.indexOf('escapeHtml(label)'),
    'label 的 decode 必须早于 escapeHtml');
  assert.ok(renderJobsBody.indexOf('var sub = [decodeFontText') < renderJobsBody.indexOf('escapeHtml(sub)'),
    'meta 的 decode 必须早于 escapeHtml');

  // manage.js：companyRow / jobRow 同样先 decode 再 escapeHtml。
  assert.ok(manage.includes('escapeHtml(decodeFontText(item.name))'), 'manage 公司名应 decode → escapeHtml');
  const jobRowBody = functionBody(manage, 'jobRow');
  assert.ok(jobRowBody, '找不到 jobRow');
  assert.ok(jobRowBody.includes('var name = decodeFontText(item.title || item.key)'), 'jobRow 名称应先 decode');
  assert.ok(jobRowBody.indexOf('decodeFontText(item.title || item.key)') < jobRowBody.indexOf('escapeHtml(name)'),
    'jobRow 的 decode 必须早于 escapeHtml');

  // 删除键保留存储原值，不能用解码后的展示值，否则历史乱码记录将删不掉。
  const decodeJobBody = functionBody(manage, 'decodeJobForDisplay');
  assert.ok(decodeJobBody.includes('key: record.key'), '管理页展示拷贝必须保留原始 key');
  assert.ok(popup.includes(`data-remove-job="' + escapeHtml(item.key)`), 'popup 删除键应使用原值 item.key');
  // Popup 公司黑名单已改为纯展示：公司删除键随之移除；管理页仍保留公司删除能力。
  assert.ok(!popup.includes('data-remove-company='), 'popup 不得残留公司删除按钮');
  assert.match(manage, /data-jk-remove-company="'\s*\+\s*escapeHtml\(item\.name\)/,
    'manage 公司删除键应使用存储原值');
  assert.ok(jobRowBody.includes('escapeHtml(item.key)'), 'manage 岗位删除键应使用原值 item.key');
  assert.ok(!jobRowBody.includes('decodeFontText(item.key)'), '删除键不得被解码');
});

test('XSS 审查：PUA + <img onerror> 恶意字段在 innerHTML 前先 decode 再 escapeHtml', () => {
  const font = require('../src/core/font.js');
  const rawSalary = PUA_SAMPLE + '<img src=x onerror=alert(1)>';
  const rawCompany = '<img src=x onerror=alert(1)>' + puaChar(3) + puaChar(0) + '公司';

  [['src/popup/popup.js', 'popup'], ['src/manage/manage.js', 'manage']].forEach(([file, label]) => {
    const escapeHtml = compileEscapeHtml(read(file));
    [rawSalary, rawCompany].forEach((raw) => {
      // 模拟展示层顺序：先 decodeFontText，再 escapeHtml，最后拼进 innerHTML。
      const decoded = font.decodeFontText(raw);
      const out = escapeHtml(decoded);
      assert.ok(!out.includes('<') && !out.includes('>'), `${label}: 输出不得含真实尖括号`);
      assert.ok(!/<img\b/i.test(out), `${label}: 不得生成真实 img 标签`);
      assert.ok(out.includes('&lt;img') && out.includes('&gt;'), `${label}: 应转义为 &lt;img...&gt;`);
      assert.ok(!font.hasPuaDigits(out), `${label}: 解码后不应残留 PUA`);
    });
    // 反向证明：仅 decode 不 escape 会留下真实标签，顺序不可颠倒。
    assert.ok(/<img\b/i.test(font.decodeFontText(rawSalary)), 'decode 本身不负责转义，必须再 escapeHtml');
  });
});

test('README：font.js 目录项、映射规律与历史记录兼容说明齐备', () => {
  const readme = read('README.md');
  assert.ok(readme.includes('font.js'), '目录结构应列出 font.js');
  assert.ok(/0xE031|U\+E031/.test(readme), '应说明映射基点');
  assert.ok(/U\+E031~U\+E03A/.test(readme) && /数字\s*=\s*码点\s*-\s*0xE031/.test(readme),
    '应说明「数字 = 码点 - 0xE031」的映射规律');
  assert.ok(readme.includes('历史屏蔽记录无需重新屏蔽'), '应说明历史乱码记录免重屏蔽');
  assert.ok(/乱码/.test(readme) && /解码/.test(readme), '应说明乱码在本地解码的机制');
});
