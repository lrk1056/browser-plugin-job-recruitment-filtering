/**
 * 黑名单匹配与数据规范化（纯函数，不依赖 chrome API 与 DOM）。
 *
 * UMD 风格：浏览器经典脚本挂载到 globalThis.BossFilterCore.blacklist，
 * Node 环境可通过 require('./blacklist.js') 直接做单元测试。
 */
(function (root) {
  'use strict';

  var DEFAULT_REASON = 'manual';
  // 公司名比对时忽略空白、常见标点与大小写，降低人工维护的数据不一致带来的漏筛。
  var IGNORED_PUNCT_RE = /[\s\u3000()（）\[\]【】·.,，。!！?？\-—_/\\]/g;
  // 岗位名称关键字黑名单的默认词：冻结常量，任何使用方都必须通过 sanitizeKeywords 取独立副本，
  // 避免外部改写污染默认值。
  var DEFAULT_TITLE_KEYWORDS = Object.freeze(['外包', '外派', '培训']);

  /**
   * 生成用于比对的公司名标准化键。
   * @param {string} value 公司名
   * @returns {string} 标准化键
   */
  function normalizeTextKey(value) {
    return String(value == null ? '' : value).replace(IGNORED_PUNCT_RE, '').toLowerCase();
  }

  /**
   * 生成 ISO 时间字符串。
   * @returns {string} ISO 时间
   */
  function nowIso() {
    return new Date().toISOString();
  }

  /**
   * 生成职位唯一键：优先 jobId，回退「公司|职位|地点」组合键。
   * @param {{jobId?: string, company?: string, title?: string, location?: string}} info 职位信息
   * @returns {string} 职位键
   */
  function makeJobKey(info) {
    var data = info && typeof info === 'object' ? info : {};
    var rawId = String(data.jobId == null ? '' : data.jobId).trim();
    if (rawId) {
      return rawId.indexOf('jobId:') === 0 ? rawId : 'jobId:' + rawId;
    }
    var parts = ['company', 'title', 'location'].map(function (field) {
      return String(data[field] == null ? '' : data[field]).trim();
    });
    return parts.join('|');
  }

  /**
   * 判断职位信息是否足以构成有效黑名单记录。
   * @param {object} info 职位信息
   * @returns {boolean} 是否有效
   */
  function isMeaningfulJobInfo(info) {
    var data = info && typeof info === 'object' ? info : {};
    var jobId = String(data.jobId == null ? '' : data.jobId).trim();
    var company = String(data.company == null ? '' : data.company).trim();
    var title = String(data.title == null ? '' : data.title).trim();
    var location = String(data.location == null ? '' : data.location).trim();
    return Boolean(jobId || (company && title) || (company && location));
  }

  /**
   * 公司名是否命中黑名单。
   * @param {string} companyName 卡片上的公司名
   * @param {Array<object|string>} companyList 公司黑名单
   * @returns {boolean} 是否命中
   */
  function isCompanyBlocked(companyName, companyList) {
    var key = normalizeTextKey(companyName);
    if (!key) {
      return false;
    }
    var list = Array.isArray(companyList) ? companyList : [];
    return list.some(function (item) {
      var name = typeof item === 'string' ? item : (item && item.name);
      return normalizeTextKey(name) === key;
    });
  }

  /**
   * 职位是否命中黑名单。
   * @param {object} jobInfo 卡片职位信息
   * @param {Array<object|string>} jobList 职位黑名单
   * @returns {boolean} 是否命中
   */
  function isJobBlocked(jobInfo, jobList) {
    if (!isMeaningfulJobInfo(jobInfo)) {
      return false;
    }
    var key = makeJobKey(jobInfo);
    var list = Array.isArray(jobList) ? jobList : [];
    return list.some(function (item) {
      if (!item) {
        return false;
      }
      if (typeof item === 'string') {
        return item.trim() === key;
      }
      if (item.key && String(item.key).trim() === key) {
        return true;
      }
      // 兼容旧数据：只有 company/title/location 而没有 key 的记录
      if (!item.key && isMeaningfulJobInfo(item)) {
        return makeJobKey(item) === key;
      }
      return false;
    });
  }

  /**
   * 综合判断卡片是否被黑名单命中。
   * @param {object} cardInfo 卡片信息
   * @param {{companyBlacklist?: Array, jobBlacklist?: Array}} ctx 黑名单上下文
   * @returns {{blocked: boolean, reason: string, matchedCompany: string, matchedKey: string}}
   */
  function checkCardBlocked(cardInfo, ctx) {
    var info = cardInfo && typeof cardInfo === 'object' ? cardInfo : {};
    var context = ctx && typeof ctx === 'object' ? ctx : {};
    if (isCompanyBlocked(info.company, context.companyBlacklist)) {
      return { blocked: true, reason: 'company', matchedCompany: info.company, matchedKey: '' };
    }
    if (isJobBlocked(info, context.jobBlacklist)) {
      return { blocked: true, reason: 'job', matchedCompany: '', matchedKey: makeJobKey(info) };
    }
    return { blocked: false, reason: '', matchedCompany: '', matchedKey: '' };
  }

  /**
   * 清洗并去重公司黑名单。
   * @param {Array<object|string>} list 原始列表
   * @returns {Array<{name: string, reason: string, createdAt: string}>} 干净列表
   */
  function sanitizeCompanyList(list) {
    var seen = Object.create(null);
    var result = [];
    var source = Array.isArray(list) ? list : [];
    for (var i = 0; i < source.length; i += 1) {
      var item = source[i];
      var name = typeof item === 'string'
        ? item.trim()
        : (item && typeof item.name === 'string' ? item.name.trim() : '');
      if (!name) {
        continue;
      }
      var key = normalizeTextKey(name);
      if (!key || seen[key]) {
        continue;
      }
      seen[key] = true;
      result.push({
        name: name,
        reason: item && typeof item === 'object' && typeof item.reason === 'string' ? item.reason : DEFAULT_REASON,
        createdAt: item && typeof item === 'object' && typeof item.createdAt === 'string' ? item.createdAt : nowIso()
      });
    }
    return result;
  }

  /**
   * 清洗并去重职位黑名单。
   * @param {Array<object|string>} list 原始列表
   * @returns {Array<object>} 干净列表
   */
  function sanitizeJobList(list) {
    var seen = Object.create(null);
    var result = [];
    var source = Array.isArray(list) ? list : [];
    for (var i = 0; i < source.length; i += 1) {
      var item = source[i];
      var data = typeof item === 'string' ? { key: item } : (item && typeof item === 'object' ? item : null);
      if (!data) {
        continue;
      }
      var jobId = data.jobId == null ? '' : String(data.jobId).trim();
      var company = data.company == null ? '' : String(data.company).trim();
      var title = data.title == null ? '' : String(data.title).trim();
      var location = data.location == null ? '' : String(data.location).trim();
      var rawKey = data.key == null ? '' : String(data.key).trim();
      var key = rawKey || makeJobKey({ jobId: jobId, company: company, title: title, location: location });
      if (!key || key === '||' || key === 'jobId:' || seen[key]) {
        continue;
      }
      seen[key] = true;
      result.push({
        key: key,
        jobId: jobId,
        company: company,
        title: title,
        location: location,
        reason: typeof data.reason === 'string' ? data.reason : DEFAULT_REASON,
        createdAt: typeof data.createdAt === 'string' ? data.createdAt : nowIso(),
        // 屏蔽时的原始薪资片段；旧记录无此字段时回退为空串，展示层统一显示占位符。
        salaryText: typeof data.salaryText === 'string' ? data.salaryText : ''
      });
    }
    return result;
  }

  /**
   * 合并两份公司黑名单并去重（保留先出现的记录）。
   * @param {Array} existing 现有列表
   * @param {Array} incoming 待合并列表
   * @returns {Array} 合并结果
   */
  function mergeCompanies(existing, incoming) {
    return sanitizeCompanyList((Array.isArray(existing) ? existing : []).concat(Array.isArray(incoming) ? incoming : []));
  }

  /**
   * 合并两份职位黑名单并去重。
   * @param {Array} existing 现有列表
   * @param {Array} incoming 待合并列表
   * @returns {Array} 合并结果
   */
  function mergeJobs(existing, incoming) {
    return sanitizeJobList((Array.isArray(existing) ? existing : []).concat(Array.isArray(incoming) ? incoming : []));
  }

  /**
   * 校验 companies.json 导入内容。
   * @param {*} raw 解析后的 JSON 对象
   * @returns {{ok: boolean, error?: string, data?: {version: number, updatedAt: string, companies: Array}}}
   */
  function validateCompanyBackup(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: '文件格式错误：根节点必须是 JSON 对象' };
    }
    if (!Array.isArray(raw.companies)) {
      return { ok: false, error: '文件格式错误：缺少 companies 数组' };
    }
    var companies = sanitizeCompanyList(raw.companies);
    if (companies.length === 0 && raw.companies.length > 0) {
      return { ok: false, error: '文件中没有有效的公司记录（name 不能为空）' };
    }
    return {
      ok: true,
      data: {
        version: 1,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : nowIso(),
        companies: companies
      }
    };
  }

  /**
   * 校验 jobs.json 导入内容。
   * @param {*} raw 解析后的 JSON 对象
   * @returns {{ok: boolean, error?: string, data?: {version: number, updatedAt: string, jobs: Array}}}
   */
  function validateJobBackup(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: '文件格式错误：根节点必须是 JSON 对象' };
    }
    if (!Array.isArray(raw.jobs)) {
      return { ok: false, error: '文件格式错误：缺少 jobs 数组' };
    }
    var jobs = sanitizeJobList(raw.jobs);
    if (jobs.length === 0 && raw.jobs.length > 0) {
      return { ok: false, error: '文件中没有有效的职位记录（需要 key 或 公司+职位 字段）' };
    }
    return {
      ok: true,
      data: {
        version: 1,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : nowIso(),
        jobs: jobs
      }
    };
  }

  /**
   * 规范化筛选词：去掉全部空白（含全角空格）、统一小写，用于包含匹配。
   * @param {*} value 原始输入
   * @returns {string} 规范化后的筛选词
   */
  function normalizeFilterTerm(value) {
    return String(value == null ? '' : value).replace(/[\s\u3000]/g, '').toLowerCase();
  }

  /**
   * 判断文本是否包含筛选词；筛选词为空时视为不过滤。
   * @param {*} value 待匹配文本
   * @param {string} term 规范化后的筛选词
   * @returns {boolean} 是否匹配
   */
  function containsFilterTerm(value, term) {
    if (!term) {
      return true;
    }
    return normalizeFilterTerm(value).indexOf(term) !== -1;
  }

  /**
   * 按 类型 / 公司名 / 岗位名 筛选黑名单，只产出展示结果，绝不修改原始数据。
   *
   * - type=all：同时返回筛选后的 companies 与 jobs；
   * - type=company：只返回 companies，jobs 为空数组；
   * - type=job：只返回 jobs，companies 为空数组；
   * - company 筛选词：对公司黑名单匹配 name，对岗位黑名单匹配 company；
   * - title 筛选词：只对岗位黑名单的 title 生效（公司记录没有岗位字段）；
   * - 薪资区间仅作为展示字段，不参与筛选。
   *
   * 兼容两种调用形态：
   *   filterBlacklist({ companies, jobs }, { type, company, title })
   *   filterBlacklist({ companies, jobs, filter: { type, company, title } })
   *
   * @param {object} data 含 companies / jobs 的数据对象
   * @param {object} filter 筛选条件 {type:'all'|'company'|'job', company, title}
   * @returns {{companies: Array, jobs: Array}} 筛选后的列表（元素为原对象引用，仅用于只读展示）
   */
  function filterBlacklist(data, filter) {
    var source = data && typeof data === 'object' ? data : {};
    var conditions = filter && typeof filter === 'object'
      ? filter
      : (source.filter && typeof source.filter === 'object' ? source.filter : {});
    var type = conditions.type === 'company' || conditions.type === 'job' ? conditions.type : 'all';
    var companyTerm = normalizeFilterTerm(conditions.company);
    var titleTerm = normalizeFilterTerm(conditions.title);

    var companies = type === 'job' ? [] : (Array.isArray(source.companies) ? source.companies : []).filter(function (item) {
      var name = typeof item === 'string' ? item : (item && item.name);
      return containsFilterTerm(name, companyTerm);
    });

    var jobs = type === 'company' ? [] : (Array.isArray(source.jobs) ? source.jobs : []).filter(function (item) {
      var job = typeof item === 'string'
        ? { company: item, title: item }
        : (item && typeof item === 'object' ? item : {});
      return containsFilterTerm(job.company, companyTerm) && containsFilterTerm(job.title, titleTerm);
    });

    return { companies: companies, jobs: jobs };
  }

  /**
   * 清洗并去重岗位名称关键字黑名单。
   * 只保留字符串、trim 后非空；按 normalizeFilterTerm（去所有空白 + 小写）键去重，保留首次出现的原样。
   * @param {*} list 原始列表
   * @returns {Array<string>} 干净的关键字数组
   */
  function sanitizeKeywords(list) {
    var seen = Object.create(null);
    var result = [];
    var source = Array.isArray(list) ? list : [];
    for (var i = 0; i < source.length; i += 1) {
      var item = source[i];
      if (typeof item !== 'string') {
        continue;
      }
      var word = item.trim();
      if (!word) {
        continue;
      }
      var key = normalizeFilterTerm(word);
      if (!key || seen[key]) {
        continue;
      }
      seen[key] = true;
      result.push(word);
    }
    return result;
  }

  /**
   * 岗位名称是否命中任一黑名单关键字。
   * 规则：包含匹配，忽略大小写与空白；关键字为空数组 / 非数组 / 标题为空时一律不命中（不过滤）。
   * @param {*} title 岗位名称（明文）
   * @param {Array<string>} keywords 关键字数组
   * @returns {string} 命中的原始关键字字符串；无命中返回空串
   */
  function containsAnyKeyword(title, keywords) {
    var keywordList = Array.isArray(keywords) ? keywords : [];
    if (keywordList.length === 0) {
      return '';
    }
    var normalizedTitle = normalizeFilterTerm(title);
    if (!normalizedTitle) {
      return '';
    }
    for (var i = 0; i < keywordList.length; i += 1) {
      var word = keywordList[i];
      if (typeof word !== 'string') {
        continue;
      }
      var term = normalizeFilterTerm(word);
      if (term && normalizedTitle.indexOf(term) !== -1) {
        return word;
      }
    }
    return '';
  }

  /**
   * 岗位名称是否应被关键字黑名单过滤（containsAnyKeyword 的布尔封装）。
   * @param {*} title 岗位名称（明文）
   * @param {Array<string>} keywords 关键字数组
   * @returns {boolean} 是否命中
   */
  function isTitleBlockedByKeyword(title, keywords) {
    return Boolean(containsAnyKeyword(title, keywords));
  }

  var api = {
    DEFAULT_REASON: DEFAULT_REASON,
    normalizeTextKey: normalizeTextKey,
    nowIso: nowIso,
    makeJobKey: makeJobKey,
    isMeaningfulJobInfo: isMeaningfulJobInfo,
    isCompanyBlocked: isCompanyBlocked,
    isJobBlocked: isJobBlocked,
    checkCardBlocked: checkCardBlocked,
    sanitizeCompanyList: sanitizeCompanyList,
    sanitizeJobList: sanitizeJobList,
    mergeCompanies: mergeCompanies,
    mergeJobs: mergeJobs,
    validateCompanyBackup: validateCompanyBackup,
    validateJobBackup: validateJobBackup,
    filterBlacklist: filterBlacklist,
    normalizeFilterTerm: normalizeFilterTerm,
    DEFAULT_TITLE_KEYWORDS: DEFAULT_TITLE_KEYWORDS,
    sanitizeKeywords: sanitizeKeywords,
    containsAnyKeyword: containsAnyKeyword,
    isTitleBlockedByKeyword: isTitleBlockedByKeyword
  };

  root.BossFilterCore = root.BossFilterCore || {};
  root.BossFilterCore.blacklist = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
