/**
 * 独立黑名单管理页交互（四 Tab 版）：
 * - 公司黑名单 / 岗位黑名单两个列表 Tab，各自独立筛选、排序、分页、滚动位置与空状态；
 * - 岗位名称关键字黑名单 Tab，添加 / 删除 / 恢复默认 / 清空，仅内存 scrollTop，无筛选排序分页；
 * - 备份与恢复独立 Tab，承载公司/岗位两类导入导出与卸载前手动备份静态提醒；
 * - Tab 状态只存在内存 tabState 中，不写 chrome.storage，刷新页面即重置；
 * - 筛选 / 排序 / 分页 / 切 Tab 一律只改展示，绝不调用任何写 storage 的 API。
 * 依赖 blacklist.js / salary.js / storage.js（经典脚本按依赖顺序加载）；不新增权限、不联网。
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
  // salary.js 只用于岗位列表「薪资下限」排序；缺失时该字段按 0 处理，不影响其它排序。
  var salaryApi = core.salary;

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

  /**
   * 规范化平台标识：复用 storage 暴露的 normalizePlatform，缺失时本地降级。
   * @param {*} value 原始值
   * @returns {string} boss / zhaopin
   */
  function normalizePlatform(value) {
    if (storageApi && typeof storageApi.normalizePlatform === 'function') {
      return storageApi.normalizePlatform(value);
    }
    var text = String(value == null ? '' : value).trim().toLowerCase();
    return text === 'zhaopin' || text === 'liepin' ? text : 'boss';
  }

  /**
   * 读取 URL 查询参数（扩展页面 location.search 可用；测试无 location 时安全返回空）。
   * @param {string} key 参数名
   * @returns {string|null} 值
   */
  function readQueryParam(key) {
    var href = '';
    try {
      href = (typeof location !== 'undefined' && location && location.search)
        ? String(location.search) : '';
    } catch (err) {
      href = '';
    }
    if (!href) {
      return null;
    }
    var matched = new RegExp('[?&]' + key + '=([^&#]*)').exec(href);
    if (!matched) {
      return null;
    }
    try {
      return decodeURIComponent(matched[1].replace(/\+/g, ' '));
    } catch (err) {
      return matched[1];
    }
  }

  /**
   * 更新平台徽标与分段按钮状态。
   * @param {string} platform 平台标识
   */
  function renderPlatformState(platform) {
    // 在 body 上写平台标识，驱动 CSS 主题变量自动切换（BOSS 绿 / 智联蓝）。
    if (document.body && typeof document.body.setAttribute === 'function') {
      document.body.setAttribute('data-platform', platform);
    }
    var badge = $('jkPlatformBadge');
    if (badge) {
      badge.textContent = platform === 'zhaopin' ? '智联招聘' : (platform === 'liepin' ? '猎聘' : 'BOSS直聘');
    }
    var platformLabel = platform === 'zhaopin' ? '智联招聘' : (platform === 'liepin' ? '猎聘' : 'BOSS直聘');
    var currentName = $('jkCurrentPlatformName');
    if (currentName) {
      currentName.textContent = platformLabel;
    }
    ['jkPlatformBoss', 'jkPlatformZhaopin', 'jkPlatformLiepin'].forEach(function (id) {
      var button = $(id);
      if (!button) {
        return;
      }
      var active = button.getAttribute('data-platform') === platform;
      // 用 add/remove 而非 toggle：兼容轻量 DOM shim（部分测试环境未提供 toggle）。
      if (active) {
        button.classList.add('is-active');
      } else {
        button.classList.remove('is-active');
      }
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  /**
   * 渲染一级模块导航态：平台管理 / 备份与恢复。
   * body[data-module] 驱动 CSS 隐藏/显示二级子导航与 Tab 栏，不改变面板 hidden 语义。
   * @param {string} module platform / backup
   */
  function renderModuleState(module) {
    currentModule = module === 'backup' ? 'backup' : 'platform';
    if (document.body && typeof document.body.setAttribute === 'function') {
      document.body.setAttribute('data-module', currentModule);
    }
    ['jkModulePlatform', 'jkModuleBackup'].forEach(function (id) {
      var button = $(id);
      if (!button) {
        return;
      }
      var active = button.getAttribute('data-module') === currentModule;
      if (active) {
        button.classList.add('is-active');
      } else {
        button.classList.remove('is-active');
      }
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  /**
   * 切换一级模块。切到 backup 时同步选中原 backup Tab（保持既有面板可见性语义），
   * 切回 platform 时恢复进入前的黑名单子 Tab。
   * @param {string} module platform / backup
   */
  function switchModule(module) {
    var next = module === 'backup' ? 'backup' : 'platform';
    if (next === currentModule) {
      return;
    }
    renderModuleState(next);
    if (next === 'backup') {
      switchTab('backup');
    } else if (activeTab === 'backup') {
      // 从备份返回平台管理时，若当前停在 backup Tab，回落到公司黑名单。
      switchTab('company');
    }
  }

  /**
   * 切换平台：记住选择并重新读取数据渲染（Tab 状态保持，不重置）。
   * @param {string} platform 目标平台
   */
  async function switchPlatform(platform) {
    var next = normalizePlatform(platform);
    if (next === currentPlatform) {
      return;
    }
    currentPlatform = next;
    renderPlatformState(next);
    if (storageApi && typeof storageApi.setLastPlatform === 'function') {
      try {
        await storageApi.setLastPlatform(next);
      } catch (err) {
        // 记住平台失败不影响本次切换。
      }
    }
    await refresh();
  }

  /* ── 每个 Tab 独立状态：只在内存中，刷新即重置，绝不写入 chrome.storage ── */
  var tabState = {
    company: {
      filter: { company: '' },
      sort: { field: 'createdAt', dir: 'desc' },
      page: 1,
      pageSize: 20,
      scrollTop: 0
    },
    keyword: {
      scrollTop: 0
    },
    job: {
      filter: { company: '', title: '' },
      sort: { field: 'createdAt', dir: 'desc' },
      page: 1,
      pageSize: 20,
      scrollTop: 0
    },
    backup: {
      scrollTop: 0
    }
  };
  // 固定 Tab 顺序与 id 映射：不用 querySelectorAll，兼容轻量 DOM 环境。
  var TAB_KEYS = ['company', 'keyword', 'job', 'backup'];
  var TAB_BUTTON_IDS = {
    company: 'jkTabCompany', keyword: 'jkTabKeyword', job: 'jkTabJob', backup: 'jkTabBackup'
  };
  var TAB_PANEL_IDS = {
    company: 'jkPanelCompany', keyword: 'jkPanelKeyword', job: 'jkPanelJob', backup: 'jkPanelBackup'
  };
  var TAB_SCROLL_IDS = {
    company: 'jkCompanyScroll', keyword: 'jkKeywordScroll', job: 'jkJobScroll', backup: 'jkBackupScroll'
  };

  var currentData = storageApi ? storageApi.createDefaultData() : null;
  var activeTab = 'company';
  var statusTimer = null;
  var pendingClear = new WeakMap();
  /** 当前管理平台：所有列表 / 设置 / 导入导出都限定在该平台桶内。 */
  var currentPlatform = (storageApi && storageApi.DEFAULT_PLATFORM) || 'boss';
  /**
   * 一级模块：platform（平台管理，其下三个黑名单为子级）/ backup（备份与恢复，与平台管理平级）。
   * 仅影响导航层级与 body[data-module] 样式；不改变 activeTab 与各面板的既有语义。
   */
  var currentModule = 'platform';

  if (!storageApi || !blacklistApi) {
    document.addEventListener('DOMContentLoaded', function () {
      var bar = $('jkStatus');
      if (bar) {
        bar.textContent = '核心模块加载失败，请重新安装扩展。';
        bar.className = 'jk-status visible jk-status-error';
      }
    });
    return;
  }

  /**
   * HTML 转义：所有用户数据进入 innerHTML 前必须经过此处。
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
   * 通知 content script 刷新（storage.onChanged 之外的兜底通道）。
   */
  function notifyContent() {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
      return;
    }
    try {
      var result = chrome.runtime.sendMessage({ type: 'BOSS_FILTER_REFRESH' });
      if (result && typeof result.catch === 'function') {
        result.catch(function () {}); // 没有接收方时忽略
      }
    } catch (err) {
      // 无接收方会抛错，属于正常情况
    }
  }

  /**
   * 显示顶部状态条。
   * @param {string} message 文案
   * @param {string} type success / error / info
   */
  function showStatus(message, type) {
    var bar = $('jkStatus');
    if (!bar) {
      return;
    }
    bar.textContent = message;
    bar.className = 'jk-status visible';
    if (type === 'error') {
      bar.classList.add('jk-status-error');
    } else if (type === 'success') {
      bar.classList.add('jk-status-success');
    }
    window.clearTimeout(statusTimer);
    statusTimer = window.setTimeout(function () {
      bar.className = 'jk-status';
    }, 3200);
  }

  /**
   * 构造公司黑名单表格行：列 = 公司名称 / 来源 / 加入时间 / 操作。
   * 地点与薪资对公司记录无意义，已从该表移除，不再显示占位符「—」。
   * @param {object} item 公司记录
   * @returns {string} 行 HTML
   */
  function companyRow(item) {
    return '<tr>' +
      '<td class="jk-name">' + escapeHtml(decodeFontText(item.name)) + '</td>' +
      '<td>' + escapeHtml(item.reason || 'manual') + '</td>' +
      '<td class="jk-muted">' + escapeHtml(formatDate(item.createdAt)) + '</td>' +
      '<td><button type="button" class="jk-btn jk-btn-delete" data-jk-remove-company="' +
        escapeHtml(item.name) + '">删除</button></td>' +
    '</tr>';
  }

  /**
   * 岗位记录展示前的兜底解码与字段拆分：把历史 PUA 乱码还原为明文，
   * 并把历史 title/company 里吞进的薪资/地点反向拆到对应展示字段（不写回存储）。
   * key 保留存储原值，确保删除按钮仍能精确命中历史记录。
   * @param {object} record 原始岗位记录
   * @returns {object} 仅供展示的浅拷贝
   */
  function decodeJobForDisplay(record) {
    if (!record || typeof record !== 'object') {
      return record;
    }
    // decode → normalize 顺序不可颠倒；fields 缺失时仅解码，保持旧行为。
    var decoded = {
      title: decodeFontText(record.title),
      company: decodeFontText(record.company),
      location: decodeFontText(record.location),
      salaryText: decodeFontText(record.salaryText)
    };
    var normalized = fieldsApi && typeof fieldsApi.normalizeJobFields === 'function'
      ? fieldsApi.normalizeJobFields(decoded)
      : decoded;
    // 历史错记录兼容：company 存成地点文本时不伪装成公司名，公司列显示占位符；
    // 同一地点文本已由 normalizeJobFields 回填到 location，地点列照常显示。
    if (fieldsApi && typeof fieldsApi.isLikelyLocationText === 'function' &&
        fieldsApi.isLikelyLocationText(normalized.company)) {
      normalized.company = '';
    }
    return {
      key: record.key,
      title: normalized.title,
      company: normalized.company,
      location: normalized.location,
      salaryText: normalized.salaryText,
      reason: record.reason,
      createdAt: record.createdAt
    };
  }

  /**
   * 构造岗位黑名单表格行：列 = 岗位名称 / 公司 / 地点 / 屏蔽时薪资 / 来源 / 加入时间 / 操作。
   * 所有动态字段进入 innerHTML 前均先 decode/normalize 再 escapeHtml。
   * @param {object} item 岗位记录（已由 decodeJobForDisplay 解码并拆分展示字段）
   * @returns {string} 行 HTML
   */
  function jobRow(item) {
    var name = decodeFontText(item.title || item.key);
    // 公司名只由独立「公司」列承载，岗位名输出纯标题，避免一行内重复显示。
    var companyCell = item.company ? escapeHtml(item.company) : '—';
    return '<tr>' +
      '<td class="jk-name">' + escapeHtml(name) + '</td>' +
      '<td class="jk-muted">' + companyCell + '</td>' +
      '<td class="jk-muted">' + escapeHtml(item.location || '—') + '</td>' +
      '<td>' + escapeHtml(displaySalary(item.salaryText)) + '</td>' +
      '<td>' + escapeHtml(item.reason || 'manual') + '</td>' +
      '<td class="jk-muted">' + escapeHtml(formatDate(item.createdAt)) + '</td>' +
      '<td><button type="button" class="jk-btn jk-btn-delete" data-jk-remove-job="' +
        escapeHtml(item.key) + '">删除</button></td>' +
    '</tr>';
  }

  /* ── 排序：只作用于展示副本，不改 currentData、不写 storage ────────── */

  /**
   * 文本比较：优先按中文 localeCompare，环境不支持时回退字典序。
   * @param {*} left 左值
   * @param {*} right 右值
   * @returns {number} -1 / 0 / 1
   */
  function compareText(left, right) {
    var a = String(left == null ? '' : left);
    var b = String(right == null ? '' : right);
    if (typeof a.localeCompare === 'function') {
      return a.localeCompare(b, 'zh-CN');
    }
    return a < b ? -1 : (a > b ? 1 : 0);
  }

  /**
   * 数值按大小比较，其余按文本比较。
   * @param {*} left 左值
   * @param {*} right 右值
   * @returns {number} 比较结果
   */
  function compareValues(left, right) {
    if (typeof left === 'number' && typeof right === 'number') {
      return left - right;
    }
    return compareText(left, right);
  }

  /**
   * 公司列表排序：名称 / 加入时间 × 升降序；用原始下标打破平局，保证结果稳定。
   * @param {Array} rows 筛选后的公司记录
   * @param {{field: string, dir: string}} sort 排序条件
   * @returns {Array} 排序后的展示副本
   */
  function sortCompanyRows(rows, sort) {
    var dir = sort.dir === 'asc' ? 1 : -1;
    return rows.slice().map(function (row, index) {
      return { row: row, index: index, name: decodeFontText(row && row.name) };
    }).sort(function (a, b) {
      var left = sort.field === 'name' ? a.name : (a.row && a.row.createdAt);
      var right = sort.field === 'name' ? b.name : (b.row && b.row.createdAt);
      var cmp = compareValues(left, right);
      return cmp !== 0 ? cmp * dir : a.index - b.index;
    }).map(function (entry) {
      return entry.row;
    });
  }

  /**
   * 薪资下限排序键：先解码 PUA，再交给 salary.parseSalaryLowerBoundK；缺失按 0 处理。
   * @param {object} record 已 decode/normalize 的展示记录
   * @returns {number} 薪资下限 K
   */
  function salaryLowerForSort(record) {
    var text = decodeFontText(record && record.salaryText);
    if (salaryApi && typeof salaryApi.parseSalaryLowerBoundK === 'function') {
      var value = salaryApi.parseSalaryLowerBoundK(text);
      return Number.isFinite(value) ? value : 0;
    }
    return 0;
  }

  /**
   * 岗位列表排序：岗位名 / 公司 / 加入时间 / 薪资下限 × 升降序。
   * 文本字段取 decodeJobForDisplay 的展示副本；不改动存储原值。
   * @param {Array} rows 筛选后的岗位记录
   * @param {{field: string, dir: string}} sort 排序条件
   * @returns {Array} 排序后的展示副本
   */
  function sortJobRows(rows, sort) {
    var dir = sort.dir === 'asc' ? 1 : -1;
    return rows.slice().map(function (row, index) {
      return { row: row, display: decodeJobForDisplay(row), index: index };
    }).sort(function (a, b) {
      var left;
      var right;
      if (sort.field === 'salaryLower') {
        left = salaryLowerForSort(a.display);
        right = salaryLowerForSort(b.display);
      } else if (sort.field === 'title') {
        left = a.display.title;
        right = b.display.title;
      } else if (sort.field === 'company') {
        left = a.display.company;
        right = b.display.company;
      } else {
        left = a.row && a.row.createdAt;
        right = b.row && b.row.createdAt;
      }
      var cmp = compareValues(left, right);
      return cmp !== 0 ? cmp * dir : a.index - b.index;
    }).map(function (entry) {
      return entry.row;
    });
  }

  /**
   * 分页切片并夹取页码；pageSize=0 表示「全部」，此时只有一页。
   * 删除导致页码越界时回退到最后一页。
   * @param {Array} rows 已排序的展示副本
   * @param {number} pageSize 每页条数，0 表示全部
   * @param {number} page 期望页码
   * @returns {{visible: Array, page: number, pageCount: number, total: number}} 分页结果
   */
  function paginateRows(rows, pageSize, page) {
    var total = rows.length;
    var size = Number(pageSize) > 0 ? Number(pageSize) : 0;
    var pageCount = size > 0 ? Math.max(1, Math.ceil(total / size)) : 1;
    var safePage = Math.min(Math.max(1, Number(page) || 1), pageCount);
    var start = size > 0 ? (safePage - 1) * size : 0;
    var visible = size > 0 ? rows.slice(start, start + size) : rows.slice();
    return { visible: visible, page: safePage, pageCount: pageCount, total: total };
  }

  /* ── 渲染：每次都渲染两个列表（隐藏面板也渲染），切 Tab 无需重新读数据 ── */

  /**
   * 渲染公司列表：更新表格行、空状态、计数与分页控件。
   * @param {{companies: Array}} filtered filterBlacklist 的公司筛选结果
   */
  function renderCompanyList(filtered) {
    var state = tabState.company;
    var sorted = sortCompanyRows(filtered.companies, state.sort);
    var paged = paginateRows(sorted, state.pageSize, state.page);
    state.page = paged.page;

    var rowsHtml = paged.visible.map(companyRow).join('');
    $('jkCompanyRows').innerHTML = rowsHtml;
    $('jkCompanyEmpty').hidden = rowsHtml.length > 0;
    $('jkCompanyEmpty').textContent = currentData.companies.length === 0
      ? '暂无公司记录，可在卡片上点「屏蔽此公司」或在上方手动添加'
      : '无匹配结果，请调整筛选条件';
    $('jkCompanyCount').textContent = String(currentData.companies.length);
    $('jkCompanyListCount').textContent = '当前显示 ' + paged.visible.length + ' / 共 ' + paged.total + ' 条';
    $('jkCompanyPageInfo').textContent = '第 ' + paged.page + ' / ' + paged.pageCount + ' 页';
    $('jkCompanyPrevPage').disabled = paged.page <= 1;
    $('jkCompanyNextPage').disabled = paged.page >= paged.pageCount;
  }

  /**
   * 渲染岗位列表：展示前 decode → normalize，历史混合文本反向拆出薪资与地点。
   * @param {{jobs: Array}} filtered filterBlacklist 的岗位筛选结果
   */
  function renderJobList(filtered) {
    var state = tabState.job;
    var sorted = sortJobRows(filtered.jobs, state.sort);
    var paged = paginateRows(sorted, state.pageSize, state.page);
    state.page = paged.page;

    var rowsHtml = paged.visible.map(decodeJobForDisplay).map(jobRow).join('');
    $('jkJobRows').innerHTML = rowsHtml;
    $('jkJobEmpty').hidden = rowsHtml.length > 0;
    $('jkJobEmpty').textContent = currentData.jobs.length === 0
      ? '暂无岗位记录，可在职位卡片上点「屏蔽此岗位」添加'
      : '无匹配结果，请调整筛选条件';
    $('jkJobCount').textContent = String(currentData.jobs.length);
    $('jkJobListCount').textContent = '当前显示 ' + paged.visible.length + ' / 共 ' + paged.total + ' 条';
    $('jkJobPageInfo').textContent = '第 ' + paged.page + ' / ' + paged.pageCount + ' 页';
    $('jkJobPrevPage').disabled = paged.page <= 1;
    $('jkJobNextPage').disabled = paged.page >= paged.pageCount;
  }

  /**
   * 渲染岗位名称关键字黑名单：每个关键词一个可删除 chip，并更新计数与空状态。
   * 所有动态值先 decode 再 escapeHtml 后进入 innerHTML；空状态用 textContent。
   */
  function renderKeywordList() {
    var list = Array.isArray(currentData.keywords) ? currentData.keywords : [];
    var box = $('jkKeywordList');
    if (box) {
      box.innerHTML = list.map(function (word) {
        var decoded = decodeFontText(word);
        return '<span class="jk-keyword-chip">' +
          '<span class="jk-keyword-label">' + escapeHtml(decoded) + '</span>' +
          '<button type="button" class="jk-keyword-remove" data-jk-remove-keyword="' +
            escapeHtml(decoded) + '" title="删除关键词" aria-label="删除关键词 ' +
            escapeHtml(decoded) + '">×</button>' +
        '</span>';
      }).join('');
    }
    var count = $('jkKeywordCount');
    if (count) {
      count.textContent = String(list.length);
    }
    var empty = $('jkKeywordEmpty');
    if (empty) {
      empty.hidden = list.length > 0;
      empty.textContent = '暂无关键词，岗位名称将不按关键词过滤';
    }
  }

  /**
   * 按各 Tab 各自的 state 重新渲染展示；绝不调用任何写 storage 的 API。
   */
  function render() {
    var companyState = tabState.company;
    var jobState = tabState.job;
    var companyFiltered = blacklistApi.filterBlacklist(currentData, {
      type: 'company', company: companyState.filter.company, title: ''
    });
    var jobFiltered = blacklistApi.filterBlacklist(currentData, {
      type: 'job', company: jobState.filter.company, title: jobState.filter.title
    });
    renderCompanyList(companyFiltered);
    renderKeywordList();
    renderJobList(jobFiltered);
  }

  /**
   * 刷新左侧平台列表的真实条数：读取三个平台各自的黑名单数量，
   * 与当前所展示平台无关，避免显示与数据不符的写死数字。
   * storage.getAllData 在测试 mock 中忽略 platform 参数，读取失败时保留占位符。
   */
  async function renderPlatformCounts() {
    if (!storageApi || typeof storageApi.getAllData !== 'function') {
      return;
    }
    var counts = { boss: null, zhaopin: null, liepin: null };
    var keys = ['boss', 'zhaopin', 'liepin'];
    for (var i = 0; i < keys.length; i += 1) {
      try {
        var data = await storageApi.getAllData(keys[i]);
        counts[keys[i]] = {
          companies: Array.isArray(data.companies) ? data.companies.length : 0,
          jobs: Array.isArray(data.jobs) ? data.jobs.length : 0
        };
      } catch (err) {
        counts[keys[i]] = null;
      }
    }
    var ids = { boss: 'jkCountBoss', zhaopin: 'jkCountZhaopin', liepin: 'jkCountLiepin' };
    keys.forEach(function (key) {
      var el = $(ids[key]);
      if (!el) {
        return;
      }
      var c = counts[key];
      el.textContent = c ? ('公司 ' + c.companies + ' · 岗位 ' + c.jobs) : '—';
    });
  }

  /**
   * 重新读取存储并渲染全部区域；只有用户显式增删/清空/导入时才会走到这里。
   */
  async function refresh() {
    currentData = await storageApi.getAllData(currentPlatform);
    render();
    renderPlatformCounts();
  }

  /**
   * 读取指定 Tab 的筛选控件并把页码重置为第 1 页；只影响展示。
   * @param {string} tab company / job
   */
  function applyFilter(tab) {
    if (tab === 'company') {
      tabState.company.filter.company = ($('jkFilterCompany').value || '');
      tabState.company.page = 1;
    } else if (tab === 'job') {
      tabState.job.filter.company = ($('jkJobFilterCompany').value || '');
      tabState.job.filter.title = ($('jkFilterTitle').value || '');
      tabState.job.page = 1;
    } else {
      return;
    }
    render();
  }

  /**
   * 只重置本 Tab 的筛选 / 排序 / 分页，不动其它 Tab 的 state 与控件。
   * @param {string} tab company / job
   */
  function resetTabFilter(tab) {
    if (tab === 'company') {
      var company = tabState.company;
      company.filter.company = '';
      company.sort.field = 'createdAt';
      company.sort.dir = 'desc';
      company.page = 1;
      company.pageSize = 20;
      $('jkFilterCompany').value = '';
      $('jkCompanySortField').value = 'createdAt';
      $('jkCompanySortDir').value = 'desc';
      $('jkCompanyPageSize').value = '20';
    } else if (tab === 'job') {
      var job = tabState.job;
      job.filter.company = '';
      job.filter.title = '';
      job.sort.field = 'createdAt';
      job.sort.dir = 'desc';
      job.page = 1;
      job.pageSize = 20;
      $('jkJobFilterCompany').value = '';
      $('jkFilterTitle').value = '';
      $('jkJobSortField').value = 'createdAt';
      $('jkJobSortDir').value = 'desc';
      $('jkJobPageSize').value = '20';
    } else {
      return;
    }
    render();
  }

  /**
   * 把三个 Tab 按钮 / 面板的选中态与 hidden 同步到指定 Tab。
   * @param {string} tab company / keyword / job / backup
   */
  function applyTabVisibility(tab) {
    TAB_KEYS.forEach(function (key) {
      var selected = key === tab;
      var button = $(TAB_BUTTON_IDS[key]);
      var panel = $(TAB_PANEL_IDS[key]);
      if (button) {
        if (selected) {
          button.classList.add('is-active');
          button.setAttribute('aria-selected', 'true');
          button.setAttribute('tabindex', '0');
        } else {
          button.classList.remove('is-active');
          button.setAttribute('aria-selected', 'false');
          button.setAttribute('tabindex', '-1');
        }
      }
      if (panel) {
        panel.hidden = !selected;
      }
    });
  }

  /**
   * 切换 Tab：记录离开面板的 scrollTop、恢复进入面板的 scrollTop，
   * 只改可见性与焦点，不读写 storage、不改动任何列表 state。
   * @param {string} tab company / keyword / job / backup
   */
  function switchTab(tab) {
    if (TAB_KEYS.indexOf(tab) === -1 || tab === activeTab) {
      return;
    }
    var leavingScroll = $(TAB_SCROLL_IDS[activeTab]);
    if (leavingScroll && typeof leavingScroll.scrollTop === 'number') {
      tabState[activeTab].scrollTop = leavingScroll.scrollTop;
    }
    activeTab = tab;
    applyTabVisibility(tab);
    var enteringScroll = $(TAB_SCROLL_IDS[tab]);
    if (enteringScroll) {
      enteringScroll.scrollTop = tabState[tab].scrollTop || 0;
    }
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


  /* ── 集中备份与恢复（C 方案） ─────────────────────────────────────── */
  var BACKUP_PLATFORMS = ['boss', 'zhaopin', 'liepin'];
  var BACKUP_DIMS = [
    { key: 'companies', name: '公司黑名单' },
    { key: 'jobs', name: '岗位黑名单' },
    { key: 'keywords', name: '关键词黑名单' }
  ];
  var PLATFORM_LABELS = { boss: 'BOSS直聘', zhaopin: '智联招聘', liepin: '猎聘' };
  var FULL_FORMAT = (storageApi && storageApi.FULL_FORMAT) || 'job-filter-unified-backup';
  var MATRIX_FORMAT = (storageApi && storageApi.MATRIX_FORMAT) || 'job-filter-dimension';

  /** 是否具备 v2 集中备份 API（老测试 mock 可能没有）。 */
  function hasV2Backup() {
    return storageApi && typeof storageApi.buildFullBackup === 'function' &&
      typeof storageApi.validateBackupFile === 'function' &&
      typeof storageApi.importFullBackup === 'function';
  }

  function showValidation(id, ok, reason, hint, extra) {
    var box = $(id);
    if (!box) {
      return;
    }
    box.hidden = false;
    box.className = 'jk-validation ' + (ok ? 'ok' : 'err');
    box.innerHTML = ok
      ? '<b>✓ ' + escapeHtml(extra || '校验通过') + '</b>'
      : '<b>✗ 校验失败：' + escapeHtml(reason || '未知原因') + '</b>' +
        '<span>' + escapeHtml(hint || '请检查文件内容后重试。') + '</span>';
  }

  function setProgress(id, rows) {
    var box = $(id);
    if (!box) {
      return;
    }
    if (!rows || !rows.length) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    box.hidden = false;
    box.innerHTML = rows.map(function (r) {
      return '<div class="p-row"><span class="p-name">' + escapeHtml(r.name) + '</span>' +
        '<span class="p-state ' + (r.state || '') + '">' + escapeHtml(r.text) + '</span></div>';
    }).join('');
  }

  function renderResultTable(perPlatform, overall, skippedPlatforms) {
    var html = '<div class="jk-result-msg ok">恢复完成：共写入 <b>' + overall.added +
      '</b> 项，跳过 <b>' + overall.skipped + '</b> 项重复数据。</div>' +
      '<table><thead><tr><th>平台</th><th>写入</th><th>跳过</th><th>说明</th></tr></thead><tbody>';
    BACKUP_PLATFORMS.forEach(function (key) {
      var r = perPlatform[key];
      if (!r) {
        html += '<tr class="skipped"><td>' + PLATFORM_LABELS[key] + '</td><td>—</td><td>—</td><td>未选择 / 文件无此平台</td></tr>';
      } else {
        html += '<tr><td>' + PLATFORM_LABELS[key] + '</td><td>' + r.added + '</td><td>' + r.skipped + '</td><td>已处理</td></tr>';
      }
    });
    html += '<tr class="total"><td>合计</td><td>' + overall.added + '</td><td>' + overall.skipped + '</td><td></td></tr></tbody></table>';
    return html;
  }

  /** 渲染平台 × 维度矩阵（读取各平台真实条数）。 */
  async function renderBackupMatrix() {
    var body = document.querySelector ? document.querySelector('.jk-matrix-body') : null;
    if (!body || !hasV2Backup()) {
      return;
    }
    var counts = {};
    for (var i = 0; i < BACKUP_PLATFORMS.length; i += 1) {
      var key = BACKUP_PLATFORMS[i];
      try {
        var data = await storageApi.getAllData(key);
        counts[key] = {
          companies: Array.isArray(data.companies) ? data.companies.length : 0,
          jobs: Array.isArray(data.jobs) ? data.jobs.length : 0,
          keywords: Array.isArray(data.keywords) ? data.keywords.length : 0
        };
      } catch (err) {
        counts[key] = { companies: 0, jobs: 0, keywords: 0 };
      }
    }
    body.innerHTML = BACKUP_PLATFORMS.map(function (key) {
      return '<tr><td><b>' + PLATFORM_LABELS[key] + '</b></td>' + BACKUP_DIMS.map(function (dim) {
        var n = counts[key][dim.key];
        return '<td><span class="badge">' + n + ' 条</span>' +
          '<div class="jk-matrix-actions">' +
          '<button type="button" class="jk-btn jk-btn-ghost" data-dim-export="' + key + '|' + dim.key + '">导出</button>' +
          '<button type="button" class="jk-btn jk-btn-ghost" data-dim-import="' + key + '|' + dim.key + '">导入</button>' +
          '</div></td>';
      }).join('') + '</tr>';
    }).join('');
  }

  /** 维度矩阵：导出单平台单维度。 */
  function exportDimension(platform, kind) {
    if (!hasV2Backup()) {
      showStatus('当前环境不支持维度备份', 'error');
      return;
    }
    storageApi.getAllData(platform).then(function (data) {
      var backup = storageApi.buildDimensionBackup(platform, kind, data);
      var filename = 'dimension-' + platform + '-' + kind + '.json';
      downloadJson(backup, filename);
      showStatus('已导出 ' + filename, 'success');
    }).catch(function (err) {
      showStatus('导出失败：' + err.message, 'error');
    });
  }

  /** 维度矩阵：选择文件 → 校验 → 确认 → 导入。 */
  function bindDimensionImport(platform, kind) {
    var input = $('jkDimensionImportFile');
    if (!input) {
      return;
    }
    input.value = '';
    input._meta = { platform: platform, kind: kind };
    input.click();
  }

  /** 读取文件文本并解析 JSON；失败返回 null 并展示错误。 */
  function readBackupFile(file, validationId, expectedFormat) {
    return file.text().then(function (text) {
      var raw;
      try {
        raw = JSON.parse(text);
      } catch (err) {
        showValidation(validationId, false, 'JSON 解析失败：' + err.message,
          '请确认选择的是本插件导出的 .json 文件，且文件内容完整。');
        return null;
      }
      var check = storageApi.validateBackupFile(raw, expectedFormat);
      if (!check.ok) {
        showValidation(validationId, false, check.reason, check.hint);
        return null;
      }
      showValidation(validationId, true, null, null, '校验通过：' + (check.format === FULL_FORMAT ? '一键总备份' : '维度矩阵备份') + ' v2，可以执行' + (expectedFormat === FULL_FORMAT ? '恢复' : '导入') + '。');
      return { raw: raw, check: check };
    });
  }

  /** 一键备份：组装三平台总备份并下载。 */
  function fullBackup() {
    if (!hasV2Backup()) {
      showStatus('当前环境不支持一键备份', 'error');
      return;
    }
    var all = {};
    var keys = storageApi.SUPPORTED_PLATFORMS || BACKUP_PLATFORMS;
    Promise.all(keys.map(function (k) { return storageApi.getAllData(k); })).then(function (list) {
      keys.forEach(function (k, i) { all[k] = list[i]; });
      var backup = storageApi.buildFullBackup(all);
      var filename = 'job-filter-backup-' + new Date().toISOString().slice(0, 10) + '.json';
      downloadJson(backup, filename);
      showStatus('已导出一键总备份 ' + filename, 'success');
      setProgress('jkFullProgress', keys.map(function (k) {
        return { name: PLATFORM_LABELS[k] || k, text: '已备份', state: 'done' };
      }));
    }).catch(function (err) {
      showStatus('一键备份失败：' + err.message, 'error');
    });
  }


  /** 打开二次确认弹层，onOk 在用户确认后调用。 */
  function openConfirm(title, bodyHtml, onOk) {
    var mask = $('jkConfirmMask');
    if (!mask) {
      // 无弹层节点时降级：直接执行（兼容极简测试 DOM）。
      onOk();
      return;
    }
    $('jkConfirmTitle').textContent = title;
    $('jkConfirmBody').innerHTML = bodyHtml;
    mask.hidden = false;
    var okBtn = $('jkConfirmOk');
    var cancelBtn = $('jkConfirmCancel');
    function cleanup() {
      mask.hidden = true;
      okBtn.removeEventListener('click', onOkClick);
      cancelBtn.removeEventListener('click', onCancelClick);
    }
    function onOkClick() { cleanup(); onOk(); }
    function onCancelClick() { cleanup(); }
    okBtn.addEventListener('click', onOkClick);
    cancelBtn.addEventListener('click', onCancelClick);
  }

  /**
   * 绑定全部事件监听。
   */
  function bindEvents() {
    // 一级模块导航：平台管理 / 备份与恢复（平级）。
    ['jkModulePlatform', 'jkModuleBackup'].forEach(function (id) {
      var button = $(id);
      if (button) {
        button.addEventListener('click', function () {
          switchModule(button.getAttribute('data-module'));
        });
      }
    });
    renderModuleState(currentModule);
    // 平台分段切换：只换数据桶，内容 Tab 与筛选状态保持不变。
    ['jkPlatformBoss', 'jkPlatformZhaopin', 'jkPlatformLiepin'].forEach(function (id) {
      var button = $(id);
      if (button) {
        button.addEventListener('click', function () {
          switchPlatform(button.getAttribute('data-platform'));
        });
      }
    });
    renderPlatformState(currentPlatform);
    // Tab 切换：只切面板可见性；滚动位置在进入/离开时由 tabState 保存恢复。
    applyTabVisibility(activeTab);
    TAB_KEYS.forEach(function (key) {
      var button = $(TAB_BUTTON_IDS[key]);
      if (button) {
        button.addEventListener('click', function () {
          switchTab(key);
        });
      }
    });

    /* ── 公司 Tab：筛选 / 排序 / 分页 / 维护 ── */
    $('jkFilterCompany').addEventListener('input', function () {
      applyFilter('company');
    });
    $('jkCompanySortField').addEventListener('change', function () {
      tabState.company.sort.field = $('jkCompanySortField').value || 'createdAt';
      tabState.company.page = 1;
      render();
    });
    $('jkCompanySortDir').addEventListener('change', function () {
      tabState.company.sort.dir = $('jkCompanySortDir').value || 'desc';
      tabState.company.page = 1;
      render();
    });
    $('jkCompanyResetFilter').addEventListener('click', function () {
      resetTabFilter('company');
    });
    $('jkCompanyPageSize').addEventListener('change', function () {
      var value = $('jkCompanyPageSize').value;
      tabState.company.pageSize = value === 'all' ? 0 : (Number(value) || 20);
      tabState.company.page = 1;
      render();
    });
    $('jkCompanyPrevPage').addEventListener('click', function () {
      tabState.company.page = Math.max(1, tabState.company.page - 1);
      render();
    });
    $('jkCompanyNextPage').addEventListener('click', function () {
      tabState.company.page = tabState.company.page + 1;
      render();
    });

    async function addCompany() {
      var input = $('jkCompanyInput');
      var name = input.value.trim();
      if (!name) {
        showStatus('请先输入公司名', 'error');
        return;
      }
      try {
        await storageApi.addCompany(name, 'manual', currentPlatform);
        input.value = '';
        await refresh();
        showStatus('已加入公司黑名单：' + name, 'success');
      } catch (err) {
        showStatus('添加失败：' + err.message, 'error');
      }
    }

    $('jkAddCompany').addEventListener('click', addCompany);
    $('jkCompanyInput').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        addCompany();
      }
    });

    /* ── 岗位名称关键字 Tab：添加 / 删除 / 恢复默认 / 清空 ── */
    async function addKeyword() {
      var input = $('jkKeywordInput');
      var word = input.value.trim();
      if (!word) {
        showStatus('请先输入关键词', 'error');
        return;
      }
      try {
        await storageApi.addKeyword(word, currentPlatform);
        input.value = '';
        await refresh();
        notifyContent();
        showStatus('已加入关键词：' + word, 'success');
      } catch (err) {
        showStatus('添加失败：' + err.message, 'error');
      }
    }

    $('jkAddKeyword').addEventListener('click', addKeyword);
    $('jkKeywordInput').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        addKeyword();
      }
    });
    $('jkResetKeywords').addEventListener('click', async function () {
      try {
        await storageApi.resetKeywords(currentPlatform);
        await refresh();
        notifyContent();
        showStatus('已恢复默认关键词', 'success');
      } catch (err) {
        showStatus('恢复失败：' + err.message, 'error');
      }
    });
    $('jkKeywordList').addEventListener('click', async function (event) {
      var button = event.target.closest('[data-jk-remove-keyword]');
      if (!button) {
        return;
      }
      try {
        await storageApi.removeKeyword(button.getAttribute('data-jk-remove-keyword'), currentPlatform);
        await refresh();
        notifyContent();
        showStatus('已删除该关键词', 'success');
      } catch (err) {
        showStatus('删除失败：' + err.message, 'error');
      }
    });
    // 复用现有二次确认清空 helper；把 notifyContent 放进 action，company/job 调用一字未动。
    bindClearButton($('jkClearKeywords'), async function () {
      await storageApi.clearKeywords(currentPlatform);
      notifyContent();
    }, '关键词已清空');

    /* ── 岗位 Tab：筛选 / 排序 / 分页 ── */
    $('jkJobFilterCompany').addEventListener('input', function () {
      applyFilter('job');
    });
    $('jkFilterTitle').addEventListener('input', function () {
      applyFilter('job');
    });
    $('jkJobSortField').addEventListener('change', function () {
      tabState.job.sort.field = $('jkJobSortField').value || 'createdAt';
      tabState.job.page = 1;
      render();
    });
    $('jkJobSortDir').addEventListener('change', function () {
      tabState.job.sort.dir = $('jkJobSortDir').value || 'desc';
      tabState.job.page = 1;
      render();
    });
    $('jkJobResetFilter').addEventListener('click', function () {
      resetTabFilter('job');
    });
    $('jkJobPageSize').addEventListener('change', function () {
      var value = $('jkJobPageSize').value;
      tabState.job.pageSize = value === 'all' ? 0 : (Number(value) || 20);
      tabState.job.page = 1;
      render();
    });
    $('jkJobPrevPage').addEventListener('click', function () {
      tabState.job.page = Math.max(1, tabState.job.page - 1);
      render();
    });
    $('jkJobNextPage').addEventListener('click', function () {
      tabState.job.page = tabState.job.page + 1;
      render();
    });

    // 删除事件委托仍挂在 jkRows 上，覆盖两个列表 Tab 的 tbody。
    $('jkRows').addEventListener('click', async function (event) {
      var companyBtn = event.target.closest('[data-jk-remove-company]');
      if (companyBtn) {
        try {
          await storageApi.removeCompany(companyBtn.getAttribute('data-jk-remove-company'), currentPlatform);
          await refresh();
          showStatus('已删除该公司记录', 'success');
        } catch (err) {
          showStatus('删除失败：' + err.message, 'error');
        }
        return;
      }
      var jobBtn = event.target.closest('[data-jk-remove-job]');
      if (jobBtn) {
        try {
          await storageApi.removeJob(jobBtn.getAttribute('data-jk-remove-job'), currentPlatform);
          await refresh();
          showStatus('已删除该岗位记录', 'success');
        } catch (err) {
          showStatus('删除失败：' + err.message, 'error');
        }
      }
    });

    bindClearButton($('jkClearCompanies'), function () {
      return storageApi.clearCompanies(currentPlatform);
    }, '公司黑名单已清空');
    bindClearButton($('jkClearJobs'), function () {
      return storageApi.clearJobs(currentPlatform);
    }, '岗位黑名单已清空');

    /* ── 备份 Tab：两类导入导出（仅此 Tab 拥有） ── */
    $('jkExportCompanies').addEventListener('click', function () {
      downloadJson(storageApi.buildCompanyBackup(currentData), 'companies.json');
      showStatus('已导出 ' + currentPlatform + ' 平台 companies.json', 'success');
    });
    $('jkExportJobs').addEventListener('click', function () {
      downloadJson(storageApi.buildJobBackup(currentData), 'jobs.json');
      showStatus('已导出 ' + currentPlatform + ' 平台 jobs.json', 'success');
    });

    bindImport('jkImportCompanies', 'jkImportCompaniesFile', 'companies');
    bindImport('jkImportJobs', 'jkImportJobsFile', 'jobs');

    /* ── 集中备份与恢复（C 方案）事件绑定 ── */
    if (hasV2Backup()) {
      renderBackupMatrix(); // 异步渲染，不阻塞初始化

      $('jkFullExport').addEventListener('click', fullBackup);

      // 一键恢复：选文件 → 校验 → 二次确认 → 按选中平台恢复
      $('jkFullImportBtn').addEventListener('click', function () {
        var input = $('jkFullImportFile');
        input.value = '';
        input.click();
      });
      $('jkFullImportFile').addEventListener('change', function () {
        var file = this.files && this.files[0];
        if (!file) { return; }
        readBackupFile(file, 'jkFullValidation', FULL_FORMAT).then(function (res) {
          if (!res) { return; }
          var check = res.check;
          var platforms = check.platforms || BACKUP_PLATFORMS;
          var body = '<div>文件：<b>' + escapeHtml(file.name) + '</b>（v' + Number(res.raw.version) + '）</div>' +
            '<div>包含平台：' + platforms.map(function (k) { return PLATFORM_LABELS[k] || k; }).join(' / ') + '</div>' +
            '<div>将恢复到：<b>全部三个平台</b>（重复项跳过，不覆盖本地）</div>' +
            '<div class="warn">重要：只合并去重，不会删除或覆盖本地已有记录；空关键词数组不会清空本地关键词。</div>';
          openConfirm('确认一键恢复', body, function () {
            var rows = platforms.map(function (k) { return { name: PLATFORM_LABELS[k] || k, text: '恢复中…', state: 'run' }; });
            setProgress('jkFullProgress', rows);
            storageApi.importFullBackup(res.raw, platforms).then(function (result) {
              rows.forEach(function (r) { r.text = '完成'; r.state = 'done'; });
              setProgress('jkFullProgress', rows);
              var box = $('jkFullResult');
              box.hidden = false;
              box.innerHTML = renderResultTable(result.perPlatform, result.overall);
              refresh().catch(function () {});
              showStatus('恢复完成：写入 ' + result.overall.added + ' 项，跳过 ' + result.overall.skipped + ' 项', 'success');
            }).catch(function (err) {
              rows.forEach(function (r) { r.text = '失败：' + err.message; r.state = 'err'; });
              setProgress('jkFullProgress', rows);
              showStatus('恢复失败：' + err.message, 'error');
            });
          });
        });
      });

      // 维度矩阵：导出each cell
      var matrixBody = document.querySelector ? document.querySelector('.jk-matrix-body') : null;
      if (matrixBody) matrixBody.addEventListener('click', function (e) {
        var exp = e.target.closest('[data-dim-export]');
        if (exp) {
          var parts = exp.getAttribute('data-dim-export').split('|');
          exportDimension(parts[0], parts[1]);
          return;
        }
        var imp = e.target.closest('[data-dim-import]');
        if (imp) {
          var ip = imp.getAttribute('data-dim-import').split('|');
          bindDimensionImport(ip[0], ip[1]);
        }
      });

      // 维度导入：选文件 → 校验（kind/platform 必须与格子一致）→ 二次确认 → 导入
      $('jkDimensionImportFile').addEventListener('change', function () {
        var file = this.files && this.files[0];
        var meta = this._meta || {};
        if (!file) { return; }
        readBackupFile(file, 'jkMatrixValidation', MATRIX_FORMAT).then(function (res) {
          if (!res) { return; }
          var check = res.check;
          if (check.platform !== meta.platform || check.kind !== meta.kind) {
            showValidation('jkMatrixValidation', false,
              '备份维度不匹配：文件为 ' + check.platform + '/' + check.kind + '，目标为 ' + meta.platform + '/' + meta.kind,
              '请导出对应平台与维度的备份，或点击正确的矩阵格子。');
            return;
          }
          var body = '<div>文件：<b>' + escapeHtml(file.name) + '</b>（v' + Number(res.raw.version) + '）</div>' +
            '<div>目标：<b>' + (PLATFORM_LABELS[meta.platform] || meta.platform) + ' · ' +
              (BACKUP_DIMS.filter(function(d){return d.key===meta.kind})[0]||{}).name + '</b></div>' +
            '<div class="warn">重复项跳过，不覆盖本地已有数据。</div>';
          openConfirm('确认维度导入', body, function () {
            setProgress('jkMatrixProgress', [{ name: '导入', text: '处理中…', state: 'run' }]);
            storageApi.importDimensionBackup(res.raw).then(function (r) {
              setProgress('jkMatrixProgress', [{ name: '导入', text: '完成', state: 'done' }]);
              var box = $('jkMatrixResult');
              box.hidden = false;
              box.innerHTML = '<div class="jk-result-msg ok">导入完成：写入 <b>' + r.added +
                '</b> 项，跳过 <b>' + r.skipped + '</b> 项重复数据。</div>';
              renderBackupMatrix();
              refresh().catch(function () {});
              showStatus('维度导入完成：写入 ' + r.added + ' 项', 'success');
            }).catch(function (err) {
              setProgress('jkMatrixProgress', [{ name: '导入', text: '失败：' + err.message, state: 'err' }]);
              showStatus('维度导入失败：' + err.message, 'error');
            });
          });
        });
      });
    }
  }

  /**
   * 解析初始平台与 Tab：URL 参数（Popup 跳转）优先，其次上次使用平台，最后默认。
   * 拆成独立异步函数，保持 DOMContentLoaded 回调同步执行，兼容轻量 DOM 测试环境。
   */
  async function resolveInitialState() {
    var urlPlatform = readQueryParam('platform');
    var urlTab = readQueryParam('tab');
    if (urlPlatform) {
      currentPlatform = normalizePlatform(urlPlatform);
    } else if (storageApi && typeof storageApi.getLastPlatform === 'function') {
      try {
        currentPlatform = normalizePlatform(await storageApi.getLastPlatform());
      } catch (err) {
        // 读取上次平台失败时保持默认平台。
      }
    }
    if (urlTab && TAB_KEYS.indexOf(urlTab) !== -1) {
      activeTab = urlTab;
    }
    // 一级模块：module 参数优先；兼容旧参数 tab=backup（等价于 module=backup）。
    var urlModule = readQueryParam('module');
    if (urlModule === 'backup' || (!urlModule && urlTab === 'backup')) {
      currentModule = 'backup';
      activeTab = 'backup';
    } else if (urlModule === 'platform' || urlTab) {
      currentModule = 'platform';
      if (activeTab === 'backup') {
        activeTab = 'company';
      }
    }
    var platformChanged = currentPlatform !== (storageApi && storageApi.DEFAULT_PLATFORM || 'boss');
    renderPlatformState(currentPlatform);
    renderModuleState(currentModule);
    applyTabVisibility(activeTab);
    // 平台/标签与默认值一致时复用同步 refresh 的结果，避免重复读取。
    if (platformChanged || urlTab) {
      await refresh();
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    bindEvents();
    resolveInitialState().catch(function (err) {
      showStatus('读取配置失败：' + (err && err.message ? err.message : '未知错误'), 'error');
    });
    refresh().catch(function (err) {
      showStatus('读取配置失败：' + err.message, 'error');
    });
    storageApi.subscribe(function () {
      refresh().catch(function () {});
    });
  });
})();
