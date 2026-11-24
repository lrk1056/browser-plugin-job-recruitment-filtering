/**
 * Popup 交互逻辑：阈值设置与关键字外显、黑名单双 Tab 展示（企业黑名单纯展示）、
 * 岗位黑名单管理、公司/岗位两类 JSON 导入导出与卸载前手动备份提醒。
 * 依赖 blacklist.js 与 storage.js（经典脚本按顺序加载）。
 */
(function () {
  'use strict';

  var core = (typeof globalThis !== 'undefined' && globalThis.BossFilterCore) || {};
  var storageApi = core.storage;
  var blacklistApi = core.blacklist;
  // font.js 提供 PUA 薪资解码；缺失时降级为原样返回，保证历史明文记录照常展示。
  var fontApi = core.font;
  // fields.js 提供字段拆分：历史记录 title/company 里吞进的薪资/地点在展示时反向拆出，不写回存储。
  var fieldsApi = core.fields;

  /**
   * 解码文本中的 PUA 字体字符，兼容历史乱码记录；对普通文本是安全的 no-op。
   * @param {*} value 原始值
   * @returns {string} 解码后的文本
   */
  function decodeFontText(value) {
    if (fontApi && typeof fontApi.decodeFontText === 'function') {
      return fontApi.decodeFontText(value);
    }
    return String(value == null ? '' : value);
  }

  /**
   * 按 id 获取元素。
   * @param {string} id 元素 id
   * @returns {HTMLElement|null} 元素
   */
  function $(id) {
    return document.getElementById(id);
  }

  var currentData = storageApi ? storageApi.createDefaultData() : null;
  var statusTimer = null;
  var pendingClear = new WeakMap();
  /**
   * 当前标签页所属平台。刚打开时为默认平台，loadStats() 搭载的平台信息异步确认后重新渲染。
   * 所有存储读写都携带该值，保证 BOSS / 智联数据互不混显。
   */
  var currentPlatform = (storageApi && storageApi.DEFAULT_PLATFORM) || 'boss';

  if (!storageApi || !blacklistApi) {
    document.addEventListener('DOMContentLoaded', function () {
      var bar = $('statusBar');
      if (bar) {
        bar.textContent = '核心模块加载失败，请重新安装扩展。';
        bar.className = 'status-bar status-error';
        bar.classList.add('visible');
      }
    });
    return;
  }

  /**
   * HTML 转义，防止用户数据破坏 Popup 结构。
   * @param {*} value 原始值
   * @returns {string} 转义后的文本
   */
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * 格式化时间。
   * @param {string} iso ISO 时间字符串
   * @returns {string} 简短可读时间
   */
  function formatDate(iso) {
    if (!iso) {
      return '';
    }
    var date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    return date.getFullYear() + '-' +
      String(date.getMonth() + 1).padStart(2, '0') + '-' +
      String(date.getDate()).padStart(2, '0');
  }

  /**
   * 薪资文本展示：空值统一显示占位符，绝不显示 null / undefined。
   * @param {*} value 薪资文本
   * @returns {string} 可展示文本
   */
  function displaySalary(value) {
    // 先解码历史记录里可能残留的 PUA 薪资字符，再判空；顺序不能反。
    var text = decodeFontText(value).trim();
    return text ? text : '—';
  }

  /**
   * 岗位记录展示副本：decode → normalize，把历史 title/company 里吞进的薪资与地点拆到对应字段。
   * 仅影响展示，不写回存储；key 保留原值，删除按钮仍精确命中存储记录。
   * @param {object} record 原始岗位记录
   * @returns {object} 仅供展示的浅拷贝
   */
  function normalizeJobForDisplay(record) {
    var source = record && typeof record === 'object' ? record : {};
    var decoded = {
      title: decodeFontText(source.title),
      company: decodeFontText(source.company),
      location: decodeFontText(source.location),
      salaryText: decodeFontText(source.salaryText)
    };
    // fields 缺失时仅解码，保持旧版本行为；normalize 结果只用于展示。
    var normalized = fieldsApi && typeof fieldsApi.normalizeJobFields === 'function'
      ? fieldsApi.normalizeJobFields(decoded)
      : decoded;
    // 历史错记录兼容：company 存成地点文本时不伪装成公司名，展示层置空由占位符承接；
    // 同一地点文本已由 normalizeJobFields 回填到 location，仍会正常显示。
    if (fieldsApi && typeof fieldsApi.isLikelyLocationText === 'function' &&
        fieldsApi.isLikelyLocationText(normalized.company)) {
      normalized.company = '';
    }
    return {
      key: source.key,
      title: normalized.title,
      company: normalized.company,
      location: normalized.location,
      salaryText: normalized.salaryText,
      reason: source.reason,
      createdAt: source.createdAt
    };
  }

  /**
   * 显示顶部状态条。
   * @param {string} message 文案
   * @param {string} type success / error / info
   */
  function showStatus(message, type) {
    var bar = $('statusBar');
    if (!bar) {
      return;
    }
    bar.textContent = message;
    bar.className = 'status-bar visible';
    if (type === 'error') {
      bar.classList.add('status-error');
    } else if (type === 'success') {
      bar.classList.add('status-success');
    }
    window.clearTimeout(statusTimer);
    statusTimer = window.setTimeout(function () {
      bar.className = 'status-bar';
    }, 3200);
  }

  /**
   * 安全查询当前标签页：无论 API 缺失、回调返回空值还是回调内抛错，
   * 都归一化为空数组交给调用方，避免任何形式的 undefined.id 逃逸到扩展错误页。
   * @param {function(Array): void} callback 接收标签数组的回调
   */
  function queryActiveTab(callback, onError) {
    if (typeof chrome === 'undefined' || !chrome.tabs || typeof chrome.tabs.query !== 'function') {
      callback([]);
      return;
    }
    try {
      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        try {
          void (chrome.runtime && chrome.runtime.lastError); // 消费 lastError，避免控制台告警
          callback(Array.isArray(tabs) ? tabs : []);
        } catch (err) {
          // 回调内任何异常都在此截断，不允许逃逸到扩展错误页
          if (typeof onError === 'function') {
            onError(err);
          }
        }
      });
    } catch (err) {
      callback([]);
      if (typeof onError === 'function') {
        onError(err);
      }
    }
  }

  /** 轻量信标写入的 storage key（见 src/content/platform-beacon.js）。 */
  var BEACON_KEY = 'bossFilterPlatformBeacon';

  /**
   * 读取平台信标：轻量 content script 在两个主域的任意页面写入当前 URL，
   * Popup 据此识别平台，无需读取 tab.url，也无需 tabs 权限。
   * @param {function(object|null): void} callback 接收信标对象或 null
   */
  function readBeacon(callback) {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local ||
        typeof chrome.storage.local.get !== 'function') {
      callback(null);
      return;
    }
    try {
      chrome.storage.local.get(BEACON_KEY, function (result) {
        try {
          void (chrome.runtime && chrome.runtime.lastError);
          callback(result && result[BEACON_KEY] ? result[BEACON_KEY] : null);
        } catch (err) {
          callback(null);
        }
      });
    } catch (err) {
      callback(null);
    }
  }

  /**
   * 支持的平台一级主域名。Popup 侧的 URL 校验只判断「是否包含一级主域名」，
   * 与内容脚本的招聘页路径/列表元素校验各司其职：
   * 只要当前标签页 URL 包含 zhipin.com / zhaopin.com，就按对应平台展示记录与主题。
   */
  var PLATFORM_MAIN_DOMAINS = [
    { platform: 'boss', domain: 'zhipin.com' },
    { platform: 'zhaopin', domain: 'zhaopin.com' }
  ];

  /**
   * 规范化平台标识：仅接受 boss / zhaopin，其余返回空串（表示未知平台）。
   * 注意：这里不再把未知值兜底成 boss，避免默认页被误判为某个平台。
   * @param {*} value 原始平台值
   * @returns {string} boss / zhaopin / ''
   */
  function normalizePlatform(value) {
    if (storageApi && typeof storageApi.normalizePlatform === 'function') {
      // storage 的 normalizePlatform 会把脏值兜底为 boss，这里只认两平台原值。
      var text = String(value == null ? '' : value).trim().toLowerCase();
      return text === 'boss' || text === 'zhaopin' ? text : '';
    }
    var lower = String(value == null ? '' : value).trim().toLowerCase();
    return lower === 'boss' || lower === 'zhaopin' ? lower : '';
  }

  /**
   * Popup 的平台判定：只判断 URL 是否包含一级主域名（zhipin.com / zhaopin.com），
   * 不做严格的主域名边界/路径匹配——那些校验由内容脚本在招聘页上完成。
   * 兼容传入完整 URL、hostname 或 content script 回报的 hostname。
   * @param {*} value URL 或 hostname
   * @returns {string} boss / zhaopin / ''
   */
  function platformFromDomain(value) {
    var text = String(value == null ? '' : value).toLowerCase();
    if (!text) {
      return '';
    }
    for (var i = 0; i < PLATFORM_MAIN_DOMAINS.length; i += 1) {
      if (text.indexOf(PLATFORM_MAIN_DOMAINS[i].domain) !== -1) {
        return PLATFORM_MAIN_DOMAINS[i].platform;
      }
    }
    return '';
  }

  /** 当前是否已确认处于受支持的平台页面。 */
  var platformKnown = false;
  /** 当前标签页主域（用于默认页展示）。 */
  var currentHost = '';

  /**
   * 渲染 Popup 头部的平台徽标与提示文案；未知平台时显示中性默认态。
   * @param {string} platform 平台标识，未知时传空串
   */
  function renderPlatformBadge(platform) {
    var known = platformKnown;
    // 在 body 上写平台标识，驱动 CSS 主题变量自动切换（BOSS 绿 / 智联蓝 / 默认灰）。
    if (document.body && typeof document.body.setAttribute === 'function') {
      document.body.setAttribute('data-platform', known ? platform : 'none');
    }
    var badge = $('platformBadge');
    if (badge) {
      badge.textContent = known
        ? (platform === 'zhaopin' ? '智联招聘' : 'BOSS直聘')
        : '未识别平台';
      badge.setAttribute('data-platform', known ? platform : 'none');
    }
    var hint = $('headerHint');
    if (hint) {
      hint.textContent = known
        ? '仅隐藏' + (platform === 'zhaopin' ? '智联' : 'BOSS') + '列表中的职位卡片，不干预网络请求'
        : '当前页面不在支持范围内';
    }
    // 默认页：隐藏平台相关的实操区，展示引导卡；已知平台时恢复。
    var main = $('platformMain');
    if (main) {
      main.hidden = !known;
    }
    var empty = $('noPlatformView');
    if (empty) {
      empty.hidden = known;
    }
    var host = $('noPlatformHost');
    if (host) {
      host.textContent = currentHost || '当前页面';
    }
  }

  /**
   * 应用探测到的平台与 hostname。平台以主域名为准，content 平台串仅作辅助校验。
   * 平台信息由 BOSS_FILTER_STATS 响应搭载（loadStats 内部已有 tabs.sendMessage），
   * 不新增消息通道，避免改动 lastError 消费次数与权限面。
   * @param {string} reportedPlatform content script 报告的平台串
   * @param {string} hostname content script 报告的 hostname
   */
  function applyDetectedPlatform(reportedPlatform, hostname) {
    var host = String(hostname == null ? '' : hostname).trim();
    if (host) {
      currentHost = host;
    }
    // 主域名是判定的唯一依据：hostname 存在但不属于支持主域时，直接判为未知，
    // 不再信任 content 上报的平台串（避免其错误结果把默认页误着色）。
    // 仅在 hostname 完全缺失时才用上报平台串做严格降级。
    var next = host ? platformFromDomain(host) : normalizePlatform(reportedPlatform);
    var known = Boolean(next);
    var changed = known && next !== currentPlatform;
    currentPlatform = known ? next : currentPlatform;
    platformKnown = known;
    renderPlatformBadge(currentPlatform);
    if (changed) {
      refresh().catch(function () {});
    }
  }

  /**
   * 通知 content script 刷新（storage.onChanged 之外的兜底通道）。
   * 扩展页面 → content script 必须用 tabs.sendMessage；query/sendMessage 只读 tab.id，无需 tabs 权限。
   */
  function notifyContent() {
    if (typeof chrome === 'undefined' || !chrome.tabs ||
        typeof chrome.tabs.sendMessage !== 'function') {
      return;
    }
    queryActiveTab(function (tabs) {
      var tab = tabs[0];
      if (!tab || tab.id == null) {
        return;
      }
      try {
        chrome.tabs.sendMessage(tab.id, { type: 'BOSS_FILTER_REFRESH' }, function () {
          try {
            void (chrome.runtime && chrome.runtime.lastError); // 无接收方时消费告警
          } catch (err) {
            // 忽略 lastError 读取异常
          }
        });
      } catch (err) {
        // 无接收方或环境不支持属于正常情况，静默忽略
      }
    });
  }

  /**
   * 读取当前职位页 content script 的扫描统计并显示。
   * 无职位页接收方时显示引导文案；统计行只外显「本次已扫描 / 隐藏」两项。
   */
  function loadStats() {
    var label = $('scanStats');
    var keywordHit = $('keywordHitStats');
    function setKeywordHit(count) {
      if (keywordHit) {
        keywordHit.textContent = '关键词命中 ' + (Number(count) || 0) + ' 条';
      }
    }
    function showNoStats() {
      if (label) {
        label.textContent = '本次已扫描 0 / 隐藏 0（请在职位列表页打开）';
      }
      setKeywordHit(0);
    }
    function showUnavailable() {
      if (label) {
        label.textContent = '本次统计暂不可用（请在职位列表页打开 Popup）';
      }
      setKeywordHit(0);
    }
    if (!label) {
      return;
    }
    // 扩展页面 → content script 必须用 tabs.sendMessage，runtime.sendMessage 到不了内容脚本。
    // query/sendMessage 只读 tab.id，不需要 tabs 权限。
    if (typeof chrome === 'undefined' || !chrome.tabs ||
        typeof chrome.tabs.sendMessage !== 'function') {
      label.textContent = '本次统计暂不可用（当前环境不支持消息通道）';
      setKeywordHit(0);
      return;
    }
    queryActiveTab(function (tabs) {
      var tab = tabs[0];
      if (!tab || tab.id == null) {
        showNoStats();
        return;
      }
      // 平台判定：优先读轻量信标 content script 写入的当前页面 URL（无需 tabs 权限），
      // 任意 zhipin.com / zhaopin.com 页面（含非招聘页）都能识别平台；
      // 读不到时再降级用招聘页内容脚本回报的 hostname。
      try {
        readBeacon(function (beacon) {
          if (beacon && beacon['url']) {
            var beaconPlatform = platformFromDomain(beacon['url']);
            if (beaconPlatform) {
              applyDetectedPlatform(beaconPlatform, beacon['url']);
            }
          }
        });
      } catch (err) {
        // 信标读取失败时忽略，走上报 hostname 通道。
      }
      try {
        chrome.tabs.sendMessage(tab.id, { type: 'BOSS_FILTER_STATS' }, function (response) {
          try {
            void (chrome.runtime && chrome.runtime.lastError);
            if (response && response.ok && response.stats) {
              var stats = response.stats;
              // 平台信息搭便车：BOSS_FILTER_STATS 已走 tabs.sendMessage，
              // 不新增消息/查询，避免额外 lastError 消费与权限占用。
              // hostname 为主域判定的依据，platform 串仅作无 hostname 时的降级。
              if (response.platform || response.hostname) {
                applyDetectedPlatform(response.platform, response.hostname);
              }
              var keywordCount = Number(stats.hiddenByKeyword) || 0;
              var hiddenCount = (Number(stats.hiddenBySalary) || 0) +
                (Number(stats.hiddenByBlacklist) || 0) + keywordCount;
              label.textContent = '本次已扫描 ' + stats.scanned + ' / 隐藏 ' + hiddenCount;
              setKeywordHit(keywordCount);
            } else {
              showNoStats();
            }
          } catch (err) {
            showNoStats();
          }
        });
      } catch (err) {
        showUnavailable();
      }
    }, showUnavailable);
  }

  /**
   * 渲染配置区。
   * @param {object} data 当前数据
   */
  function renderSettings(data) {
    $('toggleEnabled').checked = data.settings.enabled;
    $('minSalaryInput').value = String(data.settings.minSalaryK);
    var stateBadge = $('toggleState');
    stateBadge.textContent = data.settings.enabled ? '已开启' : '已关闭';
    stateBadge.className = data.settings.enabled ? 'badge badge-green' : 'badge badge-gray';
    $('salaryHint').textContent = data.settings.enabled
      ? '低于 ' + data.settings.minSalaryK + 'K 的职位将自动隐藏'
      : '当前已暂停过滤，黑名单与薪资规则均不生效';
  }

  /**
   * 渲染企业黑名单全量列表：Popup 只展示 name / reason / createdAt，不提供任何维护入口。
   * @param {Array} list 企业黑名单全量列表
   * @param {number} total 企业黑名单总数
   */
  function renderCompanies(list, total) {
    var box = $('companyList');
    $('companyCount').textContent = String(total);
    $('companyListCount').textContent = '当前显示 ' + list.length + ' / 共 ' + total + ' 条';
    if (list.length === 0) {
      box.innerHTML = '<div class="empty-state">暂无记录，请到管理页添加</div>';
      return;
    }
    box.innerHTML = list.map(function (item) {
      return '<div class="list-item">' +
        '<div class="item-main">' +
          '<div class="item-title">' + escapeHtml(decodeFontText(item.name)) + '</div>' +
          '<div class="item-meta">' + escapeHtml(item.reason || 'manual') + ' · ' + escapeHtml(formatDate(item.createdAt)) + '</div>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  /**
   * 渲染岗位名称关键字黑名单标签：动态值先 decode 再 escapeHtml；空数组显示占位文案。
   * @param {Array<string>} keywords 关键字数组
   */
  function renderKeywordTags(keywords) {
    var box = $('keywordTags');
    if (!box) {
      return;
    }
    var list = Array.isArray(keywords) ? keywords : [];
    if (list.length === 0) {
      box.innerHTML = '<span class="keyword-tag keyword-tag-empty">未设置关键词</span>';
      return;
    }
    box.innerHTML = list.map(function (word) {
      return '<span class="keyword-tag">' + escapeHtml(decodeFontText(word)) + '</span>';
    }).join('');
  }

  /**
   * 渲染职位黑名单全量列表，并展示屏蔽时薪资。
   * @param {Array} list 职位黑名单全量列表
   * @param {number} total 职位黑名单总数
   */
  function renderJobs(list, total) {
    var box = $('jobList');
    $('jobCount').textContent = String(total);
    $('jobListCount').textContent = '当前显示 ' + list.length + ' / 共 ' + total + ' 条';
    if (list.length === 0) {
      box.innerHTML = '<div class="empty-state">暂无记录，可在职位卡片上悬浮后点击「屏蔽岗位」</div>';
      return;
    }
    box.innerHTML = list.map(function (rawItem) {
      // 展示副本先 decode → normalize，反向拆出薪资/地点；key 保留存储原值用于删除匹配。
      var item = normalizeJobForDisplay(rawItem);
      var label = decodeFontText(item.title || item.key);
      var sub = [decodeFontText(item.company), decodeFontText(item.location)].filter(Boolean).join(' · ') || '无附加信息';
      return '<div class="list-item">' +
        '<div class="item-main">' +
          '<div class="item-title">' + escapeHtml(label) + '</div>' +
          '<div class="item-meta">' + escapeHtml(sub) + '</div>' +
          '<div class="item-salary">屏蔽时薪资：' + escapeHtml(displaySalary(item.salaryText)) + '</div>' +
          '<div class="item-key" title="' + escapeHtml(item.key) + '">' + escapeHtml(item.key) + '</div>' +
        '</div>' +
        '<button type="button" class="icon-btn" data-remove-job="' + escapeHtml(item.key) + '" title="删除">删除</button>' +
      '</div>';
    }).join('');
  }

  /**
   * 切换黑名单 Tab：只同步按钮态与面板可见性，不读写存储、不触发刷新。
   * @param {string} tab 目标 Tab 标识：company / job
   */
  function switchTab(tab) {
    var isCompany = tab === 'company';
    var tabCompany = $('tabCompany');
    var tabJob = $('tabJob');
    var panelCompany = $('panelCompany');
    var panelJob = $('panelJob');
    if (!tabCompany || !tabJob || !panelCompany || !panelJob) {
      return;
    }
    if (isCompany) {
      tabCompany.classList.add('is-active');
      tabJob.classList.remove('is-active');
    } else {
      tabJob.classList.add('is-active');
      tabCompany.classList.remove('is-active');
    }
    tabCompany.setAttribute('aria-selected', isCompany ? 'true' : 'false');
    tabJob.setAttribute('aria-selected', isCompany ? 'false' : 'true');
    panelCompany.hidden = !isCompany;
    panelJob.hidden = isCompany;
  }

  /**
   * 在新标签页打开独立黑名单管理页。
   * 不申请 tabs 权限：创建标签页本身无需 tabs 权限；若环境不支持则退化为 window.open。
   */
  function openManagePage() {
    var url = '../manage/manage.html';
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL) {
      url = chrome.runtime.getURL('src/manage/manage.html');
    }
    // 携带当前平台与用户正在看的 Tab：管理页据此自动落到对应平台标签。
    var activeTab = $('tabJob') && $('tabJob').classList.contains('is-active') ? 'job' : 'company';
    url += '?platform=' + encodeURIComponent(currentPlatform) + '&tab=' + encodeURIComponent(activeTab);
    if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
      try {
        chrome.tabs.create({ url: url });
        return;
      } catch (err) {
        // 退化为新窗口打开
      }
    }
    window.open(url, '_blank');
  }

  /**
   * 重新读取存储并渲染全部区域。
   */
  async function refresh() {
    currentData = await storageApi.getAllData(currentPlatform);
    renderSettings(currentData);
    renderCompanies(currentData.companies, currentData.companies.length);
    renderJobs(currentData.jobs, currentData.jobs.length);
    renderKeywordTags(currentData.keywords);
    loadStats();
  }

  /**
   * 触发浏览器下载 JSON 文件。
   * @param {object} data 导出对象
   * @param {string} filename 文件名
   */
  function downloadJson(data, filename) {
    var blob = new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  /**
   * 二次确认式清空按钮：第一次点击变成「确认清空？」，3 秒内第二次点击才执行。
   * @param {HTMLButtonElement} button 按钮
   * @param {function(): Promise<void>} action 清空动作
   * @param {string} successMessage 成功提示
   */
  function bindClearButton(button, action, successMessage) {
    var originalText = button.textContent;
    button.addEventListener('click', async function () {
      if (pendingClear.get(button) !== true) {
        pendingClear.set(button, true);
        button.textContent = '确认清空？';
        button.classList.add('confirming');
        window.setTimeout(function () {
          if (pendingClear.get(button) === true) {
            pendingClear.set(button, false);
            button.textContent = originalText;
            button.classList.remove('confirming');
          }
        }, 3000);
        return;
      }
      pendingClear.set(button, false);
      button.classList.remove('confirming');
      button.textContent = originalText;
      try {
        await action();
        await refresh();
        notifyContent();
        showStatus(successMessage, 'success');
      } catch (err) {
        showStatus('清空失败：' + (err && err.message ? err.message : '未知错误'), 'error');
      }
    });
  }

  /**
   * 处理文件导入。
   * @param {File} file 选择的文件
   * @param {string} kind companies / jobs
   */
  async function handleImportFile(file, kind) {
    try {
      var text = await file.text();
      var raw = JSON.parse(text);
      var payload = {};
      var result;

      if (kind === 'companies') {
        var companyCheck = blacklistApi.validateCompanyBackup(raw);
        if (!companyCheck.ok) {
          throw new Error(companyCheck.error);
        }
        payload.companies = companyCheck.data.companies;
      } else if (kind === 'jobs') {
        var jobCheck = blacklistApi.validateJobBackup(raw);
        if (!jobCheck.ok) {
          throw new Error(jobCheck.error);
        }
        payload.jobs = jobCheck.data.jobs;
      } else {
        throw new Error('未知的导入类型');
      }

      result = await storageApi.importBackup(payload, currentPlatform);
      await refresh();
      notifyContent();
      showStatus('导入成功：新增 ' + result.companiesAdded + ' 家公司、' + result.jobsAdded + ' 个岗位', 'success');
    } catch (err) {
      showStatus('导入失败：' + (err && err.message ? err.message : 'JSON 格式不正确'), 'error');
    }
  }

  /**
   * 绑定导入按钮与文件输入框。
   * @param {string} buttonId 按钮 id
   * @param {string} inputId 文件框 id
   * @param {string} kind 导入类型
   */
  function bindImport(buttonId, inputId, kind) {
    var button = $(buttonId);
    var input = $(inputId);
    button.addEventListener('click', function () {
      input.value = '';
      input.click();
    });
    input.addEventListener('change', function () {
      var file = input.files && input.files[0];
      if (file) {
        handleImportFile(file, kind);
      }
    });
  }

  /**
   * 绑定全部事件监听。
   */
  function bindEvents() {
    $('openManageBtn').addEventListener('click', openManagePage);

    ['tabCompany', 'tabJob'].forEach(function (tabId) {
      var tab = $(tabId);
      tab.addEventListener('click', function () {
        switchTab(tab.getAttribute('data-tab'));
      });
    });

    $('toggleEnabled').addEventListener('change', async function (event) {
      try {
        await storageApi.setSettings({ enabled: event.target.checked }, currentPlatform);
        await refresh();
        notifyContent();
        showStatus(event.target.checked ? '已开启过滤' : '已暂停过滤', 'success');
      } catch (err) {
        showStatus('保存失败：' + err.message, 'error');
      }
    });

    $('minSalaryInput').addEventListener('change', async function (event) {
      var value = Number(event.target.value);
      if (!Number.isFinite(value) || value < 0 || value > 1000) {
        showStatus('请输入 0 ~ 1000 之间的数字', 'error');
        await refresh();
        return;
      }
      try {
        await storageApi.setSettings({ minSalaryK: value }, currentPlatform);
        await refresh();
        notifyContent();
        showStatus('薪资门槛已更新为 ' + value + 'K', 'success');
      } catch (err) {
        showStatus('保存失败：' + err.message, 'error');
      }
    });

    /* 企业黑名单在 Popup 中只展示；添加 / 删除 / 清空请到管理页。 */
    $('jobList').addEventListener('click', async function (event) {
      var button = event.target.closest('[data-remove-job]');
      if (!button) {
        return;
      }
      try {
        await storageApi.removeJob(button.getAttribute('data-remove-job'), currentPlatform);
        await refresh();
        notifyContent();
        showStatus('已删除该职位记录', 'success');
      } catch (err) {
        showStatus('删除失败：' + err.message, 'error');
      }
    });

    bindClearButton($('jobClearBtn'), function () {
      return storageApi.clearJobs(currentPlatform);
    }, '职位黑名单已清空');
    $('refreshStatsBtn').addEventListener('click', loadStats);

    $('exportCompanies').addEventListener('click', function () {
      downloadJson(storageApi.buildCompanyBackup(currentData), 'companies.json');
      showStatus('已导出 ' + currentPlatform + ' 平台 companies.json', 'success');
    });
    $('exportJobs').addEventListener('click', function () {
      downloadJson(storageApi.buildJobBackup(currentData), 'jobs.json');
      showStatus('已导出 ' + currentPlatform + ' 平台 jobs.json', 'success');
    });

    bindImport('importCompaniesBtn', 'importCompaniesFile', 'companies');
    bindImport('importJobsBtn', 'importJobsFile', 'jobs');
  }

  document.addEventListener('DOMContentLoaded', function () {
    bindEvents();
    // 初始为未知平台（中性默认页），待统计响应带回主域名后再切换主题与数据桶。
    platformKnown = false;
    renderPlatformBadge(currentPlatform);
    refresh().catch(function (err) {
      showStatus('读取配置失败：' + err.message, 'error');
    });
    // 平台由 loadStats() 的统计响应搭载，探测到后自动切到对应数据桶。
    storageApi.subscribe(function () {
      refresh().catch(function () {});
    });
  });
})();
