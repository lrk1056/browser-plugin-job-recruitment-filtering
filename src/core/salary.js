/**
 * 薪资文本解析（纯函数，不依赖 chrome API 与 DOM）。
 *
 * 采用 UMD 风格：
 * - 浏览器经典脚本中挂载到 globalThis.BossFilterCore.salary，供 content script 与 Popup 共用；
 * - Node 环境下可通过 require('./salary.js') 直接做单元测试。
 */
(function (root) {
  'use strict';

  /** 表示「无法判断薪资」的关键词。 */
  var NEGOTIABLE_RE = /面议|面谈|不限|不详|保密|negotiable/i;
  /** 「3K以下」这类上限表达。 */
  var LOW_RE = /以下|以内/;
  /** 「50K以上 / 50K起」这类下限表达。 */
  var HIGH_RE = /以上|起|往上/;

  /**
   * 把各种写法的薪资文本规范化：全角转半角、统一连接号、去掉逗号和空白。
   * @param {string} input 原始薪资文本
   * @returns {string} 规范化后的小写文本
   */
  function normalizeSalaryText(input) {
    var text = typeof input === 'string' ? input : '';
    // 全角 ASCII（！～￥ 等）转半角
    text = text.replace(/[\uFF01-\uFF5E]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    });
    // 波浪线、各种连接号统一成 '-'
    text = text.replace(/[～~〜﹣－—–−﹘]/g, '-');
    // 「16至21K」「16到21K」统一成区间写法
    text = text.replace(/[至到]/g, '-');
    // 千分位逗号、空格不参与解析
    text = text.replace(/[,，\s\u00A0]/g, '');
    return text.toLowerCase();
  }

  /** 明确以「面议」开头、允许「面议·13薪」等后缀的文本。 */
  var NEGOTIABLE_ONLY_RE = /^面议(?:[/·（(].*)?$/;
  /** 后缀里若出现真实薪资信号（单位 / 区间），仍交给数值下限规则。 */
  var NUMERIC_SALARY_SIGNAL_RE = /\d+(?:\.\d+)?(?:k|万|元)|\d+(?:\.\d+)?[-~～〜﹣－—–−﹘至到]\d+/i;

  /**
   * 判断薪资文本是否明确为「面议」。
   * 只认面议，不把「不限」「经验不限」等扩大成面议语义；带数值薪资的文本
   * （例如「面议15-25K」）仍交给数值下限规则处理，避免影响原有判断。
   * @param {string} input 原始薪资文本
   * @returns {boolean} 是否明确为面议
   */
  function isNegotiableSalaryText(input) {
    var normalized = normalizeSalaryText(input);
    return NEGOTIABLE_ONLY_RE.test(normalized) && !NUMERIC_SALARY_SIGNAL_RE.test(normalized);
  }

  /**
   * 根据文本单位计算换算系数，统一换算为「K/月」。
   * @param {string} text 规范化后的文本
   * @returns {number} 换算系数
   */
  function getUnitScale(text) {
    // 单位判定顺序很关键：先识别已带 K/万 的写法，再处理「元/月」「元/天」。
    // 否则「16-21K/月」会被 /\/月/ 误判为元/月，换算成 0.016K 而被错误隐藏。
    if (/万/.test(text)) {
      return 10; // 1 万 = 10 K，「1.5-2万/月」同样按 15K-20K 处理
    }
    if (/k/.test(text)) {
      return 1; // 文本已显式带 K，单位就是 K/月，后面的「/月」只是重复说明
    }
    if (/\/(天|日)/.test(text)) {
      return 21.75 / 1000; // 日薪按每月 21.75 个工作日折算为月薪 K
    }
    if (/\/月|元\/月/.test(text)) {
      return 1 / 1000; // 元/月 → K
    }
    // BOSS 列表薪资默认单位为 K，例如「16-21」即 16K-21K
    return 1;
  }

  /**
   * 保留两位小数，避免浮点误差影响比较。
   * @param {number} value 原始数值
   * @returns {number} 四舍五入后的数值
   */
  function roundK(value) {
    return Math.round(Number(value) * 100) / 100;
  }

  /**
   * 解析薪资文本，返回下限与上限（单位 K/月）。
   *
   * 策略说明：
   * 1. 区间（16-21K / 16~21K / 16至21K）取第一个数字作为下限；
   * 2. 「3K以下」下限按 0 处理（会被阈值过滤），上限保留为 3；
   * 3. 「50K以上 / 50K起」下限即 50，上限无意义，与下限保持一致；
   * 4. 「面议 / 不限 / 空」无法判断薪资：isNegotiable = true、lowerK = 0，
   *    是否隐藏由 shouldHideBySalary 的 fail-open 策略决定（一律保留）。
   *
   * @param {string} input 原始薪资文本
   * @returns {{raw: string, normalized: string, lowerK: number, upperK: number, isNegotiable: boolean}}
   */
  function parseSalaryInfo(input) {
    var raw = typeof input === 'string' ? input : '';
    var normalized = normalizeSalaryText(raw);
    var negotiable = NEGOTIABLE_RE.test(normalized) || normalized.length === 0;
    var scale = getUnitScale(normalized);
    var numbers = normalized.match(/\d+(?:\.\d+)?/g) || [];
    var values = numbers.map(function (n) {
      return Number(n) * scale;
    }).filter(function (n) {
      return Number.isFinite(n);
    });

    var lowerK = 0;
    var upperK = 0;
    if (!negotiable && values.length > 0) {
      if (LOW_RE.test(normalized)) {
        // 「3K以下」：下限视为 0，上限是文本中出现的数字
        lowerK = 0;
        upperK = values[0];
      } else {
        lowerK = values[0];
        upperK = values.length > 1 ? values[1] : values[0];
      }
      if (HIGH_RE.test(normalized)) {
        // 「50K以上」只有下限，上限记成与下限相同
        upperK = lowerK;
      }
    }

    return {
      raw: raw,
      normalized: normalized,
      lowerK: roundK(lowerK),
      upperK: roundK(upperK),
      isNegotiable: negotiable || values.length === 0
    };
  }

  /**
   * 只取薪资下限（单位 K）。
   * @param {string} input 原始薪资文本
   * @returns {number} 下限 K
   */
  function parseSalaryLowerBoundK(input) {
    return parseSalaryInfo(input).lowerK;
  }

  /**
   * 判断某个薪资是否应被过滤。
   *
   * 采用 fail-open（保守放行）策略：只有明确解析出数值下限、且下限 < 阈值时才隐藏。
   * 空文本、面议/不限、异常格式、脏数据等一律保留，避免解析失败导致整页职位被误杀；
   * 面议是否隐藏由独立开关控制，本函数不改变原有下限判断。
   *
   * @param {string} salaryText 卡片上的薪资文本
   * @param {number} thresholdK 用户设定的最低薪资（单位 K）
   * @returns {boolean} true 表示需要隐藏
   */
  function shouldHideBySalary(salaryText, thresholdK) {
    var threshold = Number(thresholdK);
    if (!Number.isFinite(threshold) || threshold <= 0) {
      return false; // 阈值为 0（或未配置）时不做薪资过滤
    }
    var info = parseSalaryInfo(salaryText);
    if (info.isNegotiable || !Number.isFinite(info.lowerK)) {
      return false; // 无法解析出明确数值下限：保守放行，绝不误杀
    }
    return info.lowerK < threshold;
  }

  var api = {
    normalizeSalaryText: normalizeSalaryText,
    isNegotiableSalaryText: isNegotiableSalaryText,
    parseSalaryInfo: parseSalaryInfo,
    parseSalaryLowerBoundK: parseSalaryLowerBoundK,
    shouldHideBySalary: shouldHideBySalary
  };

  root.BossFilterCore = root.BossFilterCore || {};
  root.BossFilterCore.salary = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      normalizeSalaryText: normalizeSalaryText,
      isNegotiableSalaryText: isNegotiableSalaryText,
      parseSalaryInfo: parseSalaryInfo,
      parseSalaryLowerBoundK: parseSalaryLowerBoundK,
      shouldHideBySalary: shouldHideBySalary
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
