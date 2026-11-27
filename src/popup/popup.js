/**
 * Popup 交互逻辑：阈值设置、面议 / 代招过滤与关键字外显、黑名单 Tab 展示（企业黑名单纯展示）、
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
   * 兼容不同 Chrome 版本：部分 tabs API 在回调模式下仍可能返回 Promise。
   * 统一消费拒绝，避免异常逃逸到 chrome://extensions 的错误列表。
   * @param {*} result API 返回值
   * @param {function(Error): void} [onReject] 拒绝回调
   */
  function consumePromise(result, onReject) {
    if (result && typeof result.catch === 'function') {
      result.catch(function (err) {
        if (typeof onReject === 'function') {
          onReject(err);
        }
      });
    }
  }

  /**
   * 安全查询当前标签页：无论 API 缺失、回调返回空值、回调内抛错还是
   * Promise 拒绝，都归一化为空数组交给调用方，避免 undefined.id 逃逸到扩展错误页。
   * @param {function(Array): void} callback 接收标签数组的回调
   * @param {function(Error): void} [onError] 通道异常回调
   */
  function queryActiveTab(callback, onError) {
    if (typeof chrome === 'undefined' || !chrome.tabs || typeof chrome.tabs.query !== 'function') {
      callback([]);
      return;
    }
    var finished = false;
    function finish(tabs, err) {
      if (finished) {
        return;
      }
      finished = true;
      // 先让调用方按「无标签页」兜底，再由 onError 覆盖成「通道不可用」文案，
      // 与既有异常分支的最终提示保持一致。
      try {
        callback(Array.isArray(tabs) ? tabs : []);
      } catch (callbackErr) {
        if (!err) {
          err = callbackErr;
        }
      }
      if (err && typeof onError === 'function') {
        onError(err);
      }
    }
    try {
      var maybePromise = chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        try {
          void (chrome.runtime && chrome.runtime.lastError); // 消费 lastError，避免控制台告警
          finish(tabs);
        } catch (err) {
          // 回调内任何异常都在此截断，不允许逃逸到扩展错误页
          finish([], err);
        }
      });
      consumePromise(maybePromise, function (err) {
        finish([], err);
      });
    } catch (err) {
      finish([], err);
    }
  }

  /**
   * 支持的平台一级主域名。Popup 侧的 URL 校验只判断「是否包含一级主域名」，
   * 与内容脚本的招聘页路径/列表元素校验各司其职：
   * 只要当前标签页 URL 包含 zhipin.com / zhaopin.com，就按对应平台展示记录与主题。
   */
  var PLATFORM_MAIN_DOMAINS = [
    { platform: 'boss', domain: 'zhipin.com' },
    { platform: 'zhaopin', domain: 'zhaopin.com' },
    { platform: 'liepin', domain: 'liepin.com' }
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
      return text === 'boss' || text === 'zhaopin' || text === 'liepin' ? text : '';
    }
    var lower = String(value == null ? '' : value).trim().toLowerCase();
    return lower === 'boss' || lower === 'zhaopin' || lower === 'liepin' ? lower : '';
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
  /** 平台探测序号：每次发起新探测自增，过期响应一律丢弃，杜绝切换平台时的闪烁。 */
  var detectSeq = 0;

  /**
   * 渲染 Popup 头部的平台徽标与提示文案；未知平台时显示中性默认态。
   * @param {string} platform 平台标识，未知时传空串
   */
  /** 上一次已渲染的平台态，用于幂等渲染：同一平台重复更新不产生任何 DOM 写入，杜绝闪烁。 */
  var lastRenderedKey = null;

  function renderPlatformBadge(platform) {
    var known = platformKnown;
    var value = known ? platform : 'none';
    // 幂等：状态未变化（含重复探测、storage 变化引起的二次渲染）时直接返回，
    // 不重写 body/badge，避免切换平台时同一值被反复写入造成视觉闪烁。
    var key = value + '|' + currentHost;
    if (key === lastRenderedKey) {
      return;
    }
    lastRenderedKey = key;

    // 在 body 上写平台标识，驱动 CSS 主题变量自动切换（BOSS 青 / 智联蓝 / 默认灰）。
    if (document.body && typeof document.body.setAttribute === 'function') {
      document.body.setAttribute('data-platform', value);
    }
    var badge = $('platformBadge');
    if (badge) {
      badge.textContent = known
        ? (platform === 'zhaopin' ? '智联招聘' : (platform === 'liepin' ? '猎聘' : 'BOSS直聘'))
        : '未识别平台';
      badge.setAttribute('data-platform', value);
    }
    var hint = $('headerHint');
    if (hint) {
      hint.textContent = known
        ? '仅隐藏' + (platform === 'zhaopin' ? '智联' : (platform === 'liepin' ? '猎聘' : 'BOSS')) + '列表中的职位卡片，不干预网络请求'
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
    // 代招是智联特有标签：开关只在智联页面出现，其它平台和默认页不展示。
    var agencyRow = $('agencyFilterRow');
    if (agencyRow) {
      agencyRow.hidden = !(known && platform === 'zhaopin');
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
    // 主域名是判定的唯一依据：hostname 存在但不属于支持主域时，直接判为未知，
    // 不再信任 content 上报的平台串（避免其错误结果把默认页误着色）。
    // 仅在 hostname 完全缺失时才用上报平台串做严格降级。
    var next = host ? platformFromDomain(host) : normalizePlatform(reportedPlatform);
    var known = Boolean(next);

    // 离开平台页面（无有效响应）时清空宿主与平台标记，立即回到默认页；
    // 不再保留上一次访问平台的任何状态，避免“停留在上次平台”。
    currentHost = host || '';
    var platformChanged = next !== currentPlatform;
    currentPlatform = known ? next : (storageApi && storageApi.DEFAULT_PLATFORM) || 'boss';
    platformKnown = known;

    renderPlatformBadge(currentPlatform);
    // 仅在平台真正变化时重载对应平台数据；未知平台只切 UI，不读写黑名单。
    if (known && platformChanged) {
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
        var pending = chrome.tabs.sendMessage(tab.id, { type: 'BOSS_FILTER_REFRESH' }, function () {
          try {
            void (chrome.runtime && chrome.runtime.lastError); // 无接收方时消费告警
          } catch (err) {
            // 忽略 lastError 读取异常
          }
        });
        consumePromise(pending, function () {
          // Chrome 在标签页已关闭等场景可能以 Promise 拒绝；静默忽略。
        });
      } catch (err) {
        // 无接收方或环境不支持属于正常情况，静默忽略
      }
    });
  }

/**
   * 顺序降级探测：统计消息无响应时，向轻量信标请求当前页 URL。
   * 与主探测共用 detectSeq 序号守卫，过期响应一律忽略；
   * 无任何响应时重置为默认页，杜绝“离开平台后残留”。
   * @param {number} tabId 当前标签页 id
   * @param {number} seq 本轮探测序号
   * @param {function(): void} onNone 无统计时的文案兜底
   */
  function probePlatform(tabId, seq) {
    if (seq !== detectSeq) {
      return;
    }
    if (typeof chrome === 'undefined' || !chrome.tabs || typeof chrome.tabs.sendMessage !== 'function') {
      applyDetectedPlatform('', '');
      return;
    }
    try {
      var pending = chrome.tabs.sendMessage(tabId, { type: 'BOSS_FILTER_PROBE' }, function (probe) {
        try {
          void (chrome.runtime && chrome.runtime.lastError);
          if (seq !== detectSeq) {
            return;
          }
          var url = probe && probe['url'] ? String(probe['url']) : '';
          if (platformFromDomain(url)) {
            // 非招聘的平台页面：识别平台但不显示统计。
            applyDetectedPlatform('', url);
          } else {
            applyDetectedPlatform('', '');
          }
        } catch (err) {
          applyDetectedPlatform('', '');
        }
      });
      consumePromise(pending, function () {
        applyDetectedPlatform('', '');
      });
    } catch (err) {
      applyDetectedPlatform('', '');
    }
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
        applyDetectedPlatform('', '');
        showNoStats();
        return;
      }
      // 单一平台判定通道：向「当前活动标签页」的 content script 请求统计，
      // 响应中搭载该页 hostname / platform。用序号守卫丢弃过期响应，
      // 无有效响应时立即重置默认页——避免离开平台页面后残留旧平台，
      // 也避免信标(storage)与统计(message)两条异步路径相互竞态造成闪烁。
      var seq = ++detectSeq;
      try {
        var pending = chrome.tabs.sendMessage(tab.id, { type: 'BOSS_FILTER_STATS' }, function (response) {
          try {
            void (chrome.runtime && chrome.runtime.lastError);
            if (seq !== detectSeq) {
              return; // 过期响应（标签页已切换 / 新一轮探测已发起），忽略
            }
            if (response && response.ok && response.stats) {
              var stats = response.stats;
              // 由当前页 hostname 判定平台；无 hostname 时用上报平台串降级。
              applyDetectedPlatform(response.platform, response.hostname);
              var keywordCount = Number(stats.hiddenByKeyword) || 0;
              var hiddenCount = (Number(stats.hiddenBySalary) || 0) +
                (Number(stats.hiddenByBlacklist) || 0) + keywordCount +
                (Number(stats.hiddenByAgency) || 0);
              label.textContent = '本次已扫描 ' + stats.scanned + ' / 隐藏 ' + hiddenCount;
              setKeywordHit(keywordCount);
            } else {
              // 统计无响应：立即显示无统计文案，再顺序降级探测信标拿当前页 URL。
              showNoStats();
              probePlatform(tab.id, seq);
            }
          } catch (err) {
            showNoStats();
            probePlatform(tab.id, seq);
          }
        });
        consumePromise(pending, function () {
          showUnavailable();
          probePlatform(tab.id, seq);
        });
      } catch (err) {
        showUnavailable();
        probePlatform(tab.id, seq);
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
    var hideNegotiable = $('hideNegotiableToggle');
    if (hideNegotiable) {
      hideNegotiable.checked = data.settings.hideNegotiable === true;
    }
    var hideAgency = $('hideAgencyToggle');
    if (hideAgency) {
      hideAgency.checked = data.settings.hideAgency === true;
    }
    var stateBadge = $('toggleState');
    stateBadge.textContent = data.settings.enabled ? '已开启' : '已关闭';
    stateBadge.className = data.settings.enabled ? 'badge badge-green' : 'badge badge-gray';
    var hint = '低于 ' + data.settings.minSalaryK + 'K 的职位将自动隐藏';
    if (data.settings.hideNegotiable === true) {
      hint += '；薪资为「面议」的职位也会隐藏';
    }
    if (platformKnown && currentPlatform === 'zhaopin' && data.settings.hideAgency === true) {
      hint += '；带「代招」标签的职位也会隐藏';
    }
    $('salaryHint').textContent = data.settings.enabled
      ? hint
      : '当前已暂停过滤，所有规则均不生效';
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
    var count = $('keywordCount');
    var list = Array.isArray(keywords) ? keywords : [];
    if (count) {
      count.textContent = String(list.length);
    }
    if (!box) {
      return;
    }
    if (list.length === 0) {
      box.innerHTML = '<div class="keyword-empty">未设置关键词，当前不做关键词过滤</div>';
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

  /** Popup 黑名单 Tab 顺序与 id 映射：默认落在岗位 Tab。 */
  var POPUP_TAB_KEYS = ['job', 'company', 'keyword'];
  var POPUP_TAB_BUTTON_IDS = {
    job: 'tabJob', company: 'tabCompany', keyword: 'tabKeyword'
  };
  var POPUP_TAB_PANEL_IDS = {
    job: 'panelJob', company: 'panelCompany', keyword: 'panelKeyword'
  };

  /**
   * 切换黑名单 Tab：只同步按钮态与面板可见性，不读写存储、不触发刷新。
   * @param {string} tab 目标 Tab 标识：job / company / keyword
   */
  function switchTab(tab) {
    if (POPUP_TAB_KEYS.indexOf(tab) === -1) {
      return;
    }
    POPUP_TAB_KEYS.forEach(function (key) {
      var selected = key === tab;
      var button = $(POPUP_TAB_BUTTON_IDS[key]);
      var panel = $(POPUP_TAB_PANEL_IDS[key]);
      if (button) {
        if (selected) {
          button.classList.add('is-active');
        } else {
          button.classList.remove('is-active');
        }
        button.setAttribute('aria-selected', selected ? 'true' : 'false');
      }
      if (panel) {
        panel.hidden = !selected;
      }
    });
  }

  /**
   * 读取当前激活的 Tab 标识，供「打开管理页」携带对应子项。
   * 所有按钮都未命中时回退到岗位 Tab。
   * @returns {string} job / company / keyword
   */
  function getActiveTabKey() {
    for (var i = 0; i < POPUP_TAB_KEYS.length; i += 1) {
      var key = POPUP_TAB_KEYS[i];
      var button = $(POPUP_TAB_BUTTON_IDS[key]);
      if (button && button.classList.contains('is-active')) {
        return key;
      }
    }
    return 'job';
  }

  /**
   * 在新标签页打开 URL；兼容 tabs.create 返回 Promise 或直接抛错的浏览器版本。
   * 失败时消费 Promise 拒绝并退化为 window.open，避免未处理拒绝出现在扩展错误页。
   * @param {string} url 目标地址
   */
  function openUrlInNewTab(url) {
    if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
      try {
        var created = chrome.tabs.create({ url: url });
        consumePromise(created, function () {
          window.open(url, '_blank');
        });
        return;
      } catch (err) {
        // 退化为新窗口打开
      }
    }
    window.open(url, '_blank');
  }

  /**
   * 在新标签页打开独立黑名单管理页。
   * 不申请 tabs 权限：创建标签页本身无需 tabs 权限；若环境不支持则退化为 window.open。
   * @param {string} [tabOverride] 指定落在哪个子 Tab；缺省沿用 Popup 当前 Tab
   */
  function openManagePage(tabOverride) {
    var url = '../manage/manage.html';
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL) {
      url = chrome.runtime.getURL('src/manage/manage.html');
    }
    // 携带当前平台与用户正在看的 Tab，并显式声明一级模块为「平台管理」：
    // 三个黑名单是平台模块下的子项，备份与恢复为平级一级模块，需从管理页顶部单独进入。
    // 直接绑定 click 时事件对象会作为第一参传入，因此只接受字符串显式指定。
    var forcedTab = typeof tabOverride === 'string' ? tabOverride : '';
    var activeTab = forcedTab || getActiveTabKey();
    url += '?module=platform&platform=' + encodeURIComponent(currentPlatform) +
      '&tab=' + encodeURIComponent(activeTab);
    openUrlInNewTab(url);
  }

  /**
   * 默认页「打开管理页」：不指定平台上下文，交给管理页使用上次平台或默认平台。
   * 仅显式声明一级模块为「平台管理」，不携带 platform / tab 参数。
   */
  function openDefaultManagePage() {
    var url = '../manage/manage.html';
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL) {
      url = chrome.runtime.getURL('src/manage/manage.html');
    }
    url += '?module=platform';
    openUrlInNewTab(url);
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
   * 绑定全部事件监听。
   */
  function bindEvents() {
    var defaultManageBtn = $('noPlatformManageBtn');
    if (defaultManageBtn) {
      defaultManageBtn.addEventListener('click', openDefaultManagePage);
    }
    $('openManageBtn').addEventListener('click', openManagePage);

    POPUP_TAB_KEYS.forEach(function (key) {
      var tab = $(POPUP_TAB_BUTTON_IDS[key]);
      if (!tab) {
        return;
      }
      tab.addEventListener('click', function () {
        switchTab(key);
      });
    });

    var keywordManageBtn = $('keywordManageBtn');
    if (keywordManageBtn) {
      keywordManageBtn.addEventListener('click', function () {
        openManagePage('keyword');
      });
    }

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

    var hideNegotiableToggle = $('hideNegotiableToggle');
    if (hideNegotiableToggle) {
      hideNegotiableToggle.addEventListener('change', async function (event) {
        try {
          await storageApi.setSettings({ hideNegotiable: event.target.checked }, currentPlatform);
          await refresh();
          notifyContent();
          showStatus(event.target.checked ? '已开启面议过滤' : '已关闭面议过滤', 'success');
        } catch (err) {
          showStatus('保存失败：' + err.message, 'error');
        }
      });
    }

    var hideAgencyToggle = $('hideAgencyToggle');
    if (hideAgencyToggle) {
      hideAgencyToggle.addEventListener('change', async function (event) {
        // 防御性判断：开关只在智联页面可见，其它平台不写入该设置。
        if (!platformKnown || currentPlatform !== 'zhaopin') {
          return;
        }
        try {
          await storageApi.setSettings({ hideAgency: event.target.checked }, currentPlatform);
          await refresh();
          notifyContent();
          showStatus(event.target.checked ? '已开启代招过滤' : '已关闭代招过滤', 'success');
        } catch (err) {
          showStatus('保存失败：' + err.message, 'error');
        }
      });
    }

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

  }

  /**
   * 监听标签页切换 / 导航：Popup 打开期间若用户切到其它标签页或当前页发生导航，
   * 立即重新探测当前活动页平台，保证 UI 始终与当前 URL 一致。
   * 这些事件只触发 loadStats()（内部走唯一的守卫探测通道），不直接改平台状态，
   * 因此不会与初始化探测竞态。
   */
  function watchTabChanges() {
    if (typeof chrome === 'undefined' || !chrome.tabs) {
      return;
    }
    var onActivated = function () {
      loadStats();
    };
    var onUpdated = function (tabId, changeInfo, tab) {
      // 只关心导航（URL 变化）与加载完成；且限当前活动标签页，避免后台页干扰。
      if (!changeInfo || (!changeInfo.url && changeInfo.status !== 'complete')) {
        return;
      }
      queryActiveTab(function (tabs) {
        var active = tabs[0];
        if (active && active.id === tabId) {
          loadStats();
        }
      });
    };
    try {
      if (chrome.tabs.onActivated && typeof chrome.tabs.onActivated.addListener === 'function') {
        chrome.tabs.onActivated.addListener(onActivated);
      }
      if (chrome.tabs.onUpdated && typeof chrome.tabs.onUpdated.addListener === 'function') {
        chrome.tabs.onUpdated.addListener(onUpdated);
      }
      // Popup 关闭时移除监听，避免残留回调。
      window.addEventListener('unload', function () {
        try {
          if (chrome.tabs.onActivated && typeof chrome.tabs.onActivated.removeListener === 'function') {
            chrome.tabs.onActivated.removeListener(onActivated);
          }
          if (chrome.tabs.onUpdated && typeof chrome.tabs.onUpdated.removeListener === 'function') {
            chrome.tabs.onUpdated.removeListener(onUpdated);
          }
        } catch (err) {
          // 卸载阶段忽略清理异常
        }
      });
    } catch (err) {
      // 环境不支持事件 API 时降级：仍由初次 loadStats() 决定平台。
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    bindEvents();
    // 初始为未知平台（中性默认页），首次 loadStats() 探测后再切换主题与数据桶。
    platformKnown = false;
    renderPlatformBadge(currentPlatform);
    refresh().catch(function (err) {
      showStatus('读取配置失败：' + err.message, 'error');
    });
    // 平台由 refresh() 内部的 loadStats() 统计响应搭载，探测后自动切到对应数据桶；
    // 不在此处额外调用 loadStats()，避免重复发消息与重复探测。
    // 监听标签页切换与导航，Popup 打开期间始终跟随当前活动页 URL。
    watchTabChanges();
    storageApi.subscribe(function () {
      refresh().catch(function () {});
    });
  });
})();
