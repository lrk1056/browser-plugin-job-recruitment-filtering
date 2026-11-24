/**
 * 职位卡片字段拆分纯函数（不依赖 DOM / chrome API）。
 *
 * 背景：BOSS 真实卡片结构下，标题节点常把薪资粘进岗位名（如「中级java开发工程师15-25K」），
 * 公司节点常把地点当成公司名（如「北京·海淀区·紫竹桥」），导致落库后 salaryText / location
 * 字段为空、管理页两列显示「-」。本模块提供可独立单测的拆分函数，供 content 源头修复与
 * Popup / 管理页的历史记录展示兜底共用。
 *
 * UMD 风格：
 * - 浏览器经典脚本挂载到 globalThis.BossFilterCore.fields；
 * - Node 环境下可直接 require('./fields.js') 做单元测试。
 *
 * 可选依赖 font.js（PUA 解码）与 salary.js（规范化/数值校验）：浏览器中优先复用全局模块，
 * Node 下按同目录 require；任一缺失时降级为 no-op / 宽松校验，保证拆分功能仍可用。
 */
(function (root) {
  'use strict';

  var core = root.BossFilterCore || {};
  var fontApi = core.font || null;
  var salaryApi = core.salary || null;

  if (typeof require === 'function') {
    if (!fontApi) {
      try {
        fontApi = require('./font.js');
      } catch (err) {
        fontApi = null;
      }
    }
    if (!salaryApi) {
      try {
        salaryApi = require('./salary.js');
      } catch (err) {
        salaryApi = null;
      }
    }
  }

  /**
   * 解码文本中的 PUA 数字；font.js 缺失时安全降级为原样返回。
   * @param {*} text 原始文本
   * @returns {string} 解码后的文本
   */
  function decode(text) {
    if (fontApi && typeof fontApi.decodeFontText === 'function') {
      return fontApi.decodeFontText(text);
    }
    return String(text == null ? '' : text);
  }

  /**
   * 轻量薪资规范化降级实现（salary.js 缺失时使用）。
   * 与 salary.js 的 normalizeSalaryText 保持同一口径：全角、连接号、逗号与空白、大小写。
   * @param {*} text 原始文本
   * @returns {string} 规范化后的小写文本
   */
  function normalizeFallback(text) {
    var value = String(text == null ? '' : text);
    value = value.replace(/[\uFF01-\uFF5E]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    });
    value = value.replace(/[～~〜﹣－—–−﹘]/g, '-').replace(/[至到]/g, '-');
    value = value.replace(/[,，\s\u00A0]/g, '');
    return value.toLowerCase();
  }

  /**
   * 调用 salary.js 的规范化；缺失时走本地降级实现。
   * @param {*} text 原始文本
   * @returns {string} 规范化文本
   */
  function normalizeSalary(text) {
    if (salaryApi && typeof salaryApi.normalizeSalaryText === 'function') {
      return salaryApi.normalizeSalaryText(text);
    }
    return normalizeFallback(text);
  }

  /**
   * 判断薪资片段是否「可解析出明确数值下限」；salary.js 缺失时按是否含数字宽松判断。
   * @param {string} token 候选薪资片段
   * @returns {boolean} 是否是可采纳的数值薪资
   */
  function isNumericSalaryToken(token) {
    if (salaryApi && typeof salaryApi.parseSalaryInfo === 'function') {
      var info = salaryApi.parseSalaryInfo(token);
      return !info.isNegotiable && Number.isFinite(info.lowerK);
    }
    return /\d/.test(token);
  }

  /**
   * 薪资片段正则（在原始文本上匹配，覆盖 BOSS 常见写法）。
   * 关键：数值写法必须带 k/万/元 单位或明确区间，避免把「3-5年经验」「15工程师」误当薪资。
   * 顺序：元/月 → 区间 → 单值+以上以下 → 面议类 → 单值+单位。
   * @type {RegExp}
   */
  var SALARY_TOKEN_RE = new RegExp([
    '\\d+(?:\\.\\d+)?\\s*元\\s*/\\s*(?:月|天|日)',
    '\\d+(?:\\.\\d+)?\\s*(?:[kK万])?\\s*[-~～〜﹣－—–−﹘至到]\\s*\\d+(?:\\.\\d+)?\\s*[kK万](?:\\s*[·•]\\s*\\d+\\s*薪)?',
    '\\d+(?:\\.\\d+)?\\s*[kK万]\\s*(?:以下|以上|起)',
    '(?:面议|面谈|不详|保密)',
    '\\d+(?:\\.\\d+)?\\s*[kK万]'
  ].join('|'), 'g');

  /** 非数值薪资写法：这类片段没有数值下限，但仍是合法的薪资展示文本。 */
  var NON_NUMERIC_SALARY_RE = /(?:面议|面谈|不详|保密)/;

  /** 城市名前缀：命中即认为首段是城市，配合分隔符可判定为地点模式。 */
  var CITY_RE = /^(北京|上海|广州|深圳|杭州|成都|南京|武汉|西安|重庆|天津|苏州|长沙|郑州|东莞|青岛|沈阳|宁波|昆明|无锡|佛山|合肥|大连|福州|厦门|哈尔滨|济南|温州|石家庄|南宁|长春|泉州|贵阳|南昌|常州|太原|烟台|兰州|珠海|中山|惠州|嘉兴|南通|徐州|扬州|台州|绍兴|潍坊|洛阳|保定|唐山|廊坊|湖州|汕头|江门|漳州|三亚|海口|乌鲁木齐|呼和浩特|银川|西宁|拉萨|香港|澳门|台北)/;
  /** 省份 / 自治区写法，作为地点首段的补充判定。 */
  var PROVINCE_RE = /^[\u4e00-\u9fa5]{2,8}(?:省|自治区|市)$/;
  /** 明显的公司名后缀：命中则整段保留为公司名，绝不拆成地点。 */
  var COMPANY_SUFFIX_RE = /(公司|科技|集团|有限|网络|信息|研究院|研究所|中心|工作室|商城|医院|学校|银行|保险|传媒|咨询|实业|贸易|发展|控股|股份|企业|事务所|工厂|商店)/;
  /** 行政区后缀：地点末段特征。 */
  var DISTRICT_SUFFIX_RE = /(区|县|市|镇|街道|新区|开发区|高新区)$/;

  /**
   * 清洗剥离后的标题：合并空白、去掉残留的「·13薪」与首尾分隔符。
   * @param {string} text 剥离薪资后的文本
   * @returns {string} 干净标题
   */
  function cleanTitle(text) {
    return String(text == null ? '' : text)
      .replace(/\s+/g, ' ')
      .replace(/[·•・]\s*\d+\s*薪/g, '')
      .replace(/^[·•・\-\s|、/]+|[·•・\-\s|、/]+$/g, '')
      .trim();
  }

  /**
   * 从「岗位名 + 薪资」混合文本中拆出薪资片段，返回剥离薪资后的纯标题。
   * PUA 需调用方（或本模块 font.js）先解码；提取不到时 title 原样、salaryText 为空串。
   *
   * @param {*} text 混合文本
   * @returns {{title: string, salaryText: string}} 纯标题与薪资片段（保留原文写法）
   */
  function splitSalaryFromTitle(text) {
    var raw = decode(text);
    if (!raw) {
      return { title: '', salaryText: '' };
    }
    var matches = raw.match(SALARY_TOKEN_RE) || [];
    if (matches.length === 0) {
      return { title: raw, salaryText: '' };
    }

    // 优先采纳第一个可解析出数值下限的薪资；面议类作为有效展示文本兜底。
    var salaryText = '';
    for (var i = 0; i < matches.length; i += 1) {
      var token = String(matches[i]).trim();
      if (!token) {
        continue;
      }
      if (NON_NUMERIC_SALARY_RE.test(token)) {
        if (!salaryText) {
          salaryText = token;
        }
        continue;
      }
      if (isNumericSalaryToken(token)) {
        salaryText = token;
        break;
      }
    }
    if (!salaryText) {
      salaryText = String(matches[0]).trim();
    }

    return {
      title: cleanTitle(raw.replace(SALARY_TOKEN_RE, '')),
      salaryText: salaryText
    };
  }

  /**
   * 从「地点被当成公司名」的混合文本中拆出地点。
   *
   * 仅当文本明显是地点模式时才拆：
   * 1. 含 ·/•/・/连字符分隔 2~4 段，且首段像城市或省份；
   * 2. 无分隔符但首段是城市且整体以行政区后缀结尾（如「北京海淀区」）。
   * 含公司后缀（公司/科技/集团/有限/网络/信息等）的整段一律当公司名，避免误拆。
   *
   * @param {*} text 混合文本
   * @returns {{company: string, location: string}} 纯公司名与地点（地点为空表示未拆出）
   */
  function splitLocationFromCompany(text) {
    var raw = decode(text);
    if (!raw) {
      return { company: '', location: '' };
    }
    // 公司后缀优先：明显是公司名时不拆，避免误伤「北京字节跳动科技有限公司」。
    if (COMPANY_SUFFIX_RE.test(raw)) {
      return { company: raw, location: '' };
    }

    var parts = raw.split(/[·•・\-—–]/)
      .map(function (segment) { return String(segment).trim(); })
      .filter(function (segment) { return segment.length > 0; });
    if (parts.length >= 2 && parts.length <= 4) {
      var first = parts[0];
      if (CITY_RE.test(first) || PROVINCE_RE.test(first)) {
        return { company: '', location: raw };
      }
    }

    // 无分隔符的连续地点：末尾是行政区后缀，且从城市/省份开头。
    if (DISTRICT_SUFFIX_RE.test(raw) && (CITY_RE.test(raw) || PROVINCE_RE.test(raw))) {
      return { company: '', location: raw };
    }

    return { company: raw, location: '' };
  }

  /**
   * 判断文本是否「明显是地点而不是公司名」。
   *
   * 复用 splitLocationFromCompany 的判定口径：能被拆出地点、且拆不出公司名时视为地点文本。
   * 供展示层识别历史脏数据（company 字段被存成了地点），避免把地点伪装成公司名展示。
   * 含「公司 / 科技 / 集团 / 有限」等后缀的正常公司名一律返回 false。
   *
   * @param {*} text 待判断文本
   * @returns {boolean} 是否明显是地点文本
   */
  function isLikelyLocationText(text) {
    var split = splitLocationFromCompany(text);
    return Boolean(split.location) && !split.company;
  }

  /**
   * 完整清洗岗位字段：decode → 从标题拆薪资 → 地点副本回填 → 回填空薪资。
   *
   * 关键语义（公司名提取错误 BugFix）：传入的非空 company / salaryText 一律原样保留，
   * 绝不因为「看起来像地点」而清空。此前这里无条件执行 company = splitLocationFromCompany(company).company，
   * 一旦公司节点抓错（命中 .company-location 等地点容器）就会把 company 清成空串，
   * 直接导致「公司黑名单名称不对」与「岗位黑名单公司名没获取到」两个问题。
   *
   * 历史脏数据（company 存的是地点文本）不做有损还原：仅把同一文本回填到空的 location
   * 供展示使用，company 原值仍保留；展示层通过 isLikelyLocationText 识别后显示占位符，
   * 不会把地点当成正确公司名。原文里没有真公司名，无法自动还原。
   *
   * 不修改入参，返回全新对象。
   *
   * @param {{title?: *, company?: *, location?: *, salaryText?: *}} input 原始字段
   * @returns {{title: string, company: string, location: string, salaryText: string}} 清洗结果
   */
  function normalizeJobFields(input) {
    var data = input && typeof input === 'object' ? input : {};
    var title = decode(data.title);
    var company = decode(data.company);
    var location = decode(data.location);
    var salaryText = decode(data.salaryText);

    // 薪资只从 title 拆出并填补空缺；传入的非空 salaryText 一律原样保留。
    var salarySplit = splitSalaryFromTitle(title);
    title = salarySplit.title;
    if (!salaryText && salarySplit.salaryText) {
      salaryText = salarySplit.salaryText;
    }

    // 公司名绝不被清空：只在「company 是地点文本且 location 为空」时，
    // 把地点副本补进 location 供两列展示，company 本身保持原值不动。
    if (company && !location) {
      var locationSplit = splitLocationFromCompany(company);
      if (locationSplit.location) {
        location = locationSplit.location;
      }
    }

    return {
      title: title,
      company: company,
      location: location,
      salaryText: salaryText
    };
  }

  var api = {
    splitSalaryFromTitle: splitSalaryFromTitle,
    splitLocationFromCompany: splitLocationFromCompany,
    isLikelyLocationText: isLikelyLocationText,
    normalizeJobFields: normalizeJobFields
  };

  root.BossFilterCore = root.BossFilterCore || {};
  root.BossFilterCore.fields = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
