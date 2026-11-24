/**
 * BOSS 薪资字体（PUA 私有区字符）解码纯函数。
 *
 * 背景：BOSS 服务端返回的薪资数字被替换成 Unicode 私有使用区（PUA）字符，
 * 浏览器靠页面自带的 @font-face 字体（kanzhun-mix）把它们渲染成正常数字，
 * 但脚本通过 textContent 读到的是加密后的码点，表现为「-K」这类乱码。
 * 本模块把 PUA 数字码点还原为普通数字，供提取与展示两层共用。
 *
 * UMD 风格：
 * - 浏览器经典脚本中挂载到 globalThis.BossFilterCore.font，供 content / Popup / 管理页共用；
 * - Node 环境下可通过 require('./font.js') 直接做单元测试。
 * 本模块不依赖 DOM / chrome API，是输入不变、输出可预测的纯函数。
 */
(function (root) {
  'use strict';

  /**
   * PUA 数字映射基点：U+E031 → '0'，U+E032 → '1' …… U+E03A → '9'。
   * 若 BOSS 更换字体映射，只需改这里（以及下方连续区间常数 PUA_DIGIT_LAST）。
   * @type {number}
   */
  var PUA_DIGIT_BASE = 0xE031;
  /** 映射区间末码点：基点 + 9，即 U+E03A。 */
  var PUA_DIGIT_LAST = PUA_DIGIT_BASE + 9;
  /** 普通字符 '0' 的码点，用于把相对偏移换算成数字字符。 */
  var DIGIT_ZERO = 0x30;
  /** 单个 PUA 数字字符的匹配式，供 hasPuaDigits 诊断使用。 */
  var PUA_DIGIT_RE = /[\uE031-\uE03A]/;

  /**
   * 把文本中的 PUA 数字还原为普通数字，其余字符（普通数字、中文、K、连字符、空格等）原样保留。
   * 非字符串输入统一返回空串，与项目其它纯函数的容错策略一致。
   * @param {*} text 原始文本
   * @returns {string} 解码后的文本
   */
  function decodeFontText(text) {
    if (typeof text !== 'string') {
      return '';
    }
    var result = '';
    for (var i = 0; i < text.length; i += 1) {
      var code = text.charCodeAt(i);
      if (code >= PUA_DIGIT_BASE && code <= PUA_DIGIT_LAST) {
        result += String.fromCharCode(DIGIT_ZERO + (code - PUA_DIGIT_BASE));
      } else {
        result += text.charAt(i);
      }
    }
    return result;
  }

  /**
   * 判断文本是否包含 PUA 数字字符，便于诊断与单元测试；非字符串返回 false。
   * @param {*} text 原始文本
   * @returns {boolean} 是否包含 PUA 数字
   */
  function hasPuaDigits(text) {
    if (typeof text !== 'string') {
      return false;
    }
    return PUA_DIGIT_RE.test(text);
  }

  var api = {
    PUA_DIGIT_BASE: PUA_DIGIT_BASE,
    decodeFontText: decodeFontText,
    hasPuaDigits: hasPuaDigits
  };

  root.BossFilterCore = root.BossFilterCore || {};
  root.BossFilterCore.font = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
