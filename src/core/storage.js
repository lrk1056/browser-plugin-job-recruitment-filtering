/**
 * chrome.storage 读写封装（除 chrome API 调用外，数据结构处理均为纯函数）。
 *
 * 存储结构（单一 key，保证原子性）：
 * {
 *   settings:  { version: 1, minSalaryK: 20, enabled: true },
 *   companies: [{ name, reason, createdAt }],
 *   jobs:      [{ key, jobId, company, title, location, salaryText, reason, createdAt }],
 *   keywords:  ['外包', '外派', '培训']
 * }
 * keywords 为字符串数组，不参与导入导出；用户主动清空为 [] 时必须保持空数组。
 *
 * UMD 风格：浏览器经典脚本挂载到 globalThis.BossFilterCore.storage，
 * Node 环境下 require('./storage.js') 可测试其中的纯函数。
 */
(function (root) {
  'use strict';

  var STORAGE_KEY = 'bossFilterData';
  var DEFAULT_SETTINGS = { version: 1, minSalaryK: 20, enabled: true };

  // 优先复用全局核心模块；Node 单测环境下退化为 require。
  var blacklistApi = null;
  if (root.BossFilterCore && root.BossFilterCore.blacklist) {
    blacklistApi = root.BossFilterCore.blacklist;
  } else if (typeof require === 'function') {
    blacklistApi = require('./blacklist.js');
  }
  if (!blacklistApi) {
    throw new Error('storage.js 依赖 blacklist.js，请先加载 blacklist.js');
  }

  /**
   * 创建一份全新的默认数据（深拷贝，避免共享引用）。
   * @returns {{settings: object, companies: Array, jobs: Array, keywords: Array<string>}} 默认数据
   */
  function createDefaultData() {
    return {
      settings: {
        version: DEFAULT_SETTINGS.version,
        minSalaryK: DEFAULT_SETTINGS.minSalaryK,
        enabled: DEFAULT_SETTINGS.enabled
      },
      companies: [],
      jobs: [],
      keywords: blacklistApi.sanitizeKeywords(blacklistApi.DEFAULT_TITLE_KEYWORDS)
    };
  }

  /**
   * 清洗配置：阈值限定 0~1000，非法值回退默认。
   * @param {*} raw 原始配置
   * @returns {{version: number, minSalaryK: number, enabled: boolean}} 合法配置
   */
  function sanitizeSettings(raw) {
    var data = raw && typeof raw === 'object' ? raw : {};
    var min = Number(data.minSalaryK);
    return {
      version: 1,
      minSalaryK: Number.isFinite(min) && min >= 0 && min <= 1000 ? min : DEFAULT_SETTINGS.minSalaryK,
      enabled: typeof data.enabled === 'boolean' ? data.enabled : DEFAULT_SETTINGS.enabled
    };
  }

  /**
   * 校验 settings.json 导入内容。
   * @param {*} raw 解析后的 JSON
   * @returns {{ok: boolean, error?: string, data?: object}} 校验结果
   */
  function validateSettingsBackup(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: '文件格式错误：根节点必须是 JSON 对象' };
    }
    if (typeof raw.minSalaryK === 'undefined' && typeof raw.enabled === 'undefined') {
      return { ok: false, error: '配置中未找到 minSalaryK 或 enabled 字段' };
    }
    return { ok: true, data: sanitizeSettings(raw) };
  }

  /**
   * 规范化整份数据，供读取/写入/导入统一使用。
   * keywords 升级兼容：undefined（老数据无此字段）/ 非数组脏值 → 默认副本；
   * 数组（含用户主动清空的 []）→ sanitizeKeywords，绝不回填默认。
   * @param {*} raw 原始数据
   * @returns {{settings: object, companies: Array, jobs: Array, keywords: Array<string>}} 规范化数据
   */
  function normalizeData(raw) {
    var data = raw && typeof raw === 'object' ? raw : {};
    var keywords;
    if (Array.isArray(data.keywords)) {
      keywords = blacklistApi.sanitizeKeywords(data.keywords);
    } else {
      // undefined 与脏值都回退默认副本；空数组走上面的分支，保持 []。
      keywords = blacklistApi.sanitizeKeywords(blacklistApi.DEFAULT_TITLE_KEYWORDS);
    }
    return {
      settings: sanitizeSettings(data.settings),
      companies: blacklistApi.sanitizeCompanyList(data.companies),
      jobs: blacklistApi.sanitizeJobList(data.jobs),
      keywords: keywords
    };
  }

  /**
   * 获取 chrome.storage.local 区域。
   * @returns {object} storage area
   */
  function getStorageArea() {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      throw new Error('当前环境不支持 chrome.storage.local');
    }
    return chrome.storage.local;
  }

  /**
   * 读取原始存储值。
   * @returns {Promise<*>} 原始数据
   */
  async function readRaw() {
    var area = getStorageArea();
    var result = await area.get(STORAGE_KEY);
    return result && result[STORAGE_KEY];
  }

  /**
   * 规范化后写回存储。
   * @param {object} data 待写入数据
   * @returns {Promise<object>} 实际写入的数据
   */
  async function writeData(data) {
    var area = getStorageArea();
    var normalized = normalizeData(data);
    var payload = {};
    payload[STORAGE_KEY] = normalized;
    await area.set(payload);
    return normalized;
  }

  /**
   * 读取全部数据。
   * @returns {Promise<object>} 全部数据
   */
  async function getAllData() {
    return normalizeData(await readRaw());
  }

  /**
   * 读取配置。
   * @returns {Promise<object>} 配置
   */
  async function getSettings() {
    return (await getAllData()).settings;
  }

  /**
   * 读取公司黑名单。
   * @returns {Promise<Array>} 公司黑名单
   */
  async function getCompanyBlacklist() {
    return (await getAllData()).companies;
  }

  /**
   * 读取职位黑名单。
   * @returns {Promise<Array>} 职位黑名单
   */
  async function getJobBlacklist() {
    return (await getAllData()).jobs;
  }

  /**
   * 读取岗位名称关键字黑名单。
   * @returns {Promise<Array<string>>} 关键字数组
   */
  async function getKeywords() {
    return (await getAllData()).keywords;
  }

  /**
   * 局部更新配置。
   * @param {object} patch 配置补丁
   * @returns {Promise<object>} 更新后的配置
   */
  async function setSettings(patch) {
    var data = await getAllData();
    var merged = Object.assign({}, data.settings, patch || {});
    data.settings = sanitizeSettings(merged);
    await writeData(data);
    return data.settings;
  }

  /**
   * 添加公司到黑名单（自动去重）。
   * @param {string} name 公司名
   * @param {string} reason 来源原因
   * @returns {Promise<object>} 新增/已存在的记录
   */
  async function addCompany(name, reason) {
    var clean = String(name == null ? '' : name).trim();
    if (!clean) {
      throw new Error('公司名不能为空');
    }
    var data = await getAllData();
    data.companies = blacklistApi.mergeCompanies(data.companies, [{
      name: clean,
      reason: reason || blacklistApi.DEFAULT_REASON,
      createdAt: blacklistApi.nowIso()
    }]);
    await writeData(data);
    return data.companies.find(function (item) {
      return blacklistApi.normalizeTextKey(item.name) === blacklistApi.normalizeTextKey(clean);
    });
  }

  /**
   * 从黑名单删除公司。
   * @param {string} name 公司名
   * @returns {Promise<Array>} 删除后的列表
   */
  async function removeCompany(name) {
    var key = blacklistApi.normalizeTextKey(name);
    var data = await getAllData();
    data.companies = data.companies.filter(function (item) {
      return blacklistApi.normalizeTextKey(item.name) !== key;
    });
    await writeData(data);
    return data.companies;
  }

  /**
   * 清空公司黑名单。
   * @returns {Promise<Array>} 空列表
   */
  async function clearCompanies() {
    var data = await getAllData();
    data.companies = [];
    await writeData(data);
    return data.companies;
  }

  /**
   * 添加职位到黑名单（优先 jobId 键）。
   * @param {object} jobInfo 职位信息
   * @param {string} reason 来源原因
   * @returns {Promise<object>} 新增/已存在的记录
   */
  async function addJob(jobInfo, reason) {
    var info = jobInfo && typeof jobInfo === 'object' ? jobInfo : {};
    var entry = {
      key: blacklistApi.makeJobKey(info),
      jobId: String(info.jobId == null ? '' : info.jobId).trim(),
      company: String(info.company == null ? '' : info.company).trim(),
      title: String(info.title == null ? '' : info.title).trim(),
      location: String(info.location == null ? '' : info.location).trim(),
      salaryText: String(info.salaryText == null ? '' : info.salaryText).trim(),
      reason: reason || blacklistApi.DEFAULT_REASON,
      createdAt: blacklistApi.nowIso()
    };
    if (!blacklistApi.isMeaningfulJobInfo(entry)) {
      throw new Error('无法识别该岗位信息，请使用「屏蔽此公司」');
    }
    var data = await getAllData();
    data.jobs = blacklistApi.mergeJobs(data.jobs, [entry]);
    await writeData(data);
    return data.jobs.find(function (item) {
      return item.key === entry.key;
    });
  }

  /**
   * 从黑名单删除职位。
   * @param {string} key 职位键
   * @returns {Promise<Array>} 删除后的列表
   */
  async function removeJob(key) {
    var clean = String(key == null ? '' : key).trim();
    var data = await getAllData();
    data.jobs = data.jobs.filter(function (item) {
      return item.key !== clean;
    });
    await writeData(data);
    return data.jobs;
  }

  /**
   * 清空职位黑名单。
   * @returns {Promise<Array>} 空列表
   */
  async function clearJobs() {
    var data = await getAllData();
    data.jobs = [];
    await writeData(data);
    return data.jobs;
  }

  /**
   * 添加岗位名称关键字（去重，忽略大小写与空白）。
   * @param {string} word 关键词
   * @returns {Promise<Array<string>>} 更新后的关键字数组
   */
  async function addKeyword(word) {
    var clean = typeof word === 'string' ? word.trim() : '';
    if (!clean) {
      throw new Error('关键词不能为空');
    }
    var data = await getAllData();
    var source = Array.isArray(data.keywords) ? data.keywords : [];
    data.keywords = blacklistApi.sanitizeKeywords(source.concat([clean]));
    await writeData(data);
    return data.keywords;
  }

  /**
   * 删除岗位名称关键字（按 normalizeFilterTerm 键比对，忽略大小写与空白）。
   * @param {string} word 关键词原值
   * @returns {Promise<Array<string>>} 更新后的关键字数组
   */
  async function removeKeyword(word) {
    var key = blacklistApi.normalizeFilterTerm(word);
    var data = await getAllData();
    data.keywords = data.keywords.filter(function (item) {
      return blacklistApi.normalizeFilterTerm(item) !== key;
    });
    await writeData(data);
    return data.keywords;
  }

  /**
   * 清空岗位名称关键字：置 [] 并写回，normalizeData 不得回填默认。
   * @returns {Promise<Array<string>>} 空数组
   */
  async function clearKeywords() {
    var data = await getAllData();
    data.keywords = [];
    await writeData(data);
    return data.keywords;
  }

  /**
   * 恢复默认岗位名称关键字。
   * @returns {Promise<Array<string>>} 默认关键字数组副本
   */
  async function resetKeywords() {
    var data = await getAllData();
    data.keywords = blacklistApi.sanitizeKeywords(blacklistApi.DEFAULT_TITLE_KEYWORDS);
    await writeData(data);
    return data.keywords;
  }

  /**
   * 导入备份（合并去重），可同时包含配置/公司/职位。
   * keywords 不在导入范围内：即使 backup 含 keywords 字段也一律忽略。
   * @param {{settings?: object, companies?: Array, jobs?: Array}} backup 备份数据
   * @returns {Promise<{companiesAdded: number, jobsAdded: number, total: object}>} 导入统计
   */
  async function importBackup(backup) {
    var incoming = backup && typeof backup === 'object' ? backup : {};
    var data = await getAllData();
    var beforeCompanies = data.companies.length;
    var beforeJobs = data.jobs.length;

    if (Array.isArray(incoming.companies)) {
      data.companies = blacklistApi.mergeCompanies(data.companies, incoming.companies);
    }
    if (Array.isArray(incoming.jobs)) {
      data.jobs = blacklistApi.mergeJobs(data.jobs, incoming.jobs);
    }
    if (incoming.settings && typeof incoming.settings === 'object') {
      data.settings = sanitizeSettings(Object.assign({}, data.settings, incoming.settings));
    }

    await writeData(data);
    return {
      companiesAdded: data.companies.length - beforeCompanies,
      jobsAdded: data.jobs.length - beforeJobs,
      total: { companies: data.companies.length, jobs: data.jobs.length }
    };
  }

  /**
   * 构造 companies.json 导出内容。
   * @param {object} data 全部数据
   * @returns {{version: number, updatedAt: string, companies: Array}} 备份对象
   */
  function buildCompanyBackup(data) {
    return {
      version: 1,
      updatedAt: blacklistApi.nowIso(),
      companies: blacklistApi.sanitizeCompanyList(data && data.companies)
    };
  }

  /**
   * 构造 jobs.json 导出内容。
   * @param {object} data 全部数据
   * @returns {{version: number, updatedAt: string, jobs: Array}} 备份对象
   */
  function buildJobBackup(data) {
    return {
      version: 1,
      updatedAt: blacklistApi.nowIso(),
      jobs: blacklistApi.sanitizeJobList(data && data.jobs)
    };
  }

  /**
   * 构造 settings.json 导出内容。
   * @param {object} data 全部数据
   * @returns {{version: number, minSalaryK: number, enabled: boolean}} 备份对象
   */
  function buildSettingsBackup(data) {
    var settings = sanitizeSettings(data && data.settings);
    return {
      version: 1,
      minSalaryK: settings.minSalaryK,
      enabled: settings.enabled
    };
  }

  /**
   * 订阅存储变化。
   * @param {function(object): void} onChanged 变化回调，参数为规范化后的新数据
   * @returns {function(): void} 取消订阅函数
   */
  function subscribe(onChanged) {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.onChanged) {
      return function () {};
    }
    var handler = function (changes, areaName) {
      if (areaName !== 'local' || !changes || !changes[STORAGE_KEY]) {
        return;
      }
      onChanged(normalizeData(changes[STORAGE_KEY].newValue));
    };
    chrome.storage.onChanged.addListener(handler);
    return function () {
      chrome.storage.onChanged.removeListener(handler);
    };
  }

  var api = {
    STORAGE_KEY: STORAGE_KEY,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    createDefaultData: createDefaultData,
    sanitizeSettings: sanitizeSettings,
    validateSettingsBackup: validateSettingsBackup,
    normalizeData: normalizeData,
    getAllData: getAllData,
    getSettings: getSettings,
    getCompanyBlacklist: getCompanyBlacklist,
    getJobBlacklist: getJobBlacklist,
    getKeywords: getKeywords,
    setSettings: setSettings,
    addCompany: addCompany,
    removeCompany: removeCompany,
    clearCompanies: clearCompanies,
    addJob: addJob,
    removeJob: removeJob,
    clearJobs: clearJobs,
    addKeyword: addKeyword,
    removeKeyword: removeKeyword,
    clearKeywords: clearKeywords,
    resetKeywords: resetKeywords,
    importBackup: importBackup,
    buildCompanyBackup: buildCompanyBackup,
    buildJobBackup: buildJobBackup,
    buildSettingsBackup: buildSettingsBackup,
    subscribe: subscribe
  };

  root.BossFilterCore = root.BossFilterCore || {};
  root.BossFilterCore.storage = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
