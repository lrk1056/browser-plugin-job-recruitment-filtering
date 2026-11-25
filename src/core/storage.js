/**
 * chrome.storage 读写封装（除 chrome API 调用外，数据结构处理均为纯函数）。
 *
 * ── v2 存储结构（按平台隔离）─────────────────────────────────────────────
 * {
 *   settings: {
 *     version: 2,
 *     platforms: {
 *       boss:     { minSalaryK: 5, enabled: true },
 *       zhaopin:  { minSalaryK: 5, enabled: true },
 *       liepin:   { minSalaryK: 5, enabled: true }
 *     }
 *   },
 *   platforms: {
 *     boss:     { companies: [...], jobs: [...], keywords: [...] },
 *     zhaopin:  { companies: [...], jobs: [...], keywords: [...] },
 *     liepin:   { companies: [...], jobs: [...], keywords: [...] }
 *   },
 *   lastPlatform: 'boss'
 * }
 *
 * ── v1 兼容 ────────────────────────────────────────────────────────────
 * 老数据（单一 companies/jobs/keywords/settings）在首次读取时整体迁入 boss 桶，
 * 记录补 platform:'boss'，设置复制为两个平台各一份；一次写回，绝不丢历史数据。
 *
 * ── 对外 API 兼容策略 ───────────────────────────────────────────────────
 * 所有老方法（getAllData / addCompany / setSettings ...）保留原名与参数顺序，
 * 末尾新增可选 platform 参数（省略时取 DEFAULT_PLATFORM），返回值形状不变。
 * getAllData(platform) 返回「扁平投影」：{settings, companies, jobs, keywords}，
 * 其中 settings 是该平台的设置，列表是该平台的列表——老调用方零改动即可继续工作。
 *
 * keywords 为字符串数组，不参与导入导出；用户主动清空为 [] 时必须保持空数组。
 *
 * UMD 风格：浏览器经典脚本挂载到 globalThis.BossFilterCore.storage，
 * Node 环境下 require('./storage.js') 可测试其中的纯函数。
 */
(function (root) {
  'use strict';

  var STORAGE_KEY = 'bossFilterData';
  var DEFAULT_SETTINGS = { version: 1, minSalaryK: 5, enabled: true };
  var SCHEMA_VERSION = 2;

  // 优先复用全局核心模块；Node 单测环境下退化为 require。
  var blacklistApi = null;
  var platformApi = null;
  if (root.BossFilterCore && root.BossFilterCore.blacklist) {
    blacklistApi = root.BossFilterCore.blacklist;
  } else if (typeof require === 'function') {
    blacklistApi = require('./blacklist.js');
  }
  try {
    platformApi = (root.BossFilterCore && root.BossFilterCore.platform)
      || (typeof require === 'function' ? require('./platform.js') : null);
  } catch (err) {
    platformApi = null;
  }
  if (!blacklistApi) {
    throw new Error('storage.js 依赖 blacklist.js，请先加载 blacklist.js');
  }
  // platform.js 缺失时（老页面 / 旧测试 mock）内建最小降级，不影响功能。
  var DEFAULT_PLATFORM = platformApi ? platformApi.DEFAULT_PLATFORM : 'boss';
  var SUPPORTED = platformApi ? platformApi.SUPPORTED : ['boss', 'zhaopin', 'liepin'];

  /**
   * 规范化平台标识。
   * @param {*} value 原始值
   * @returns {string} boss / zhaopin / liepin
   */
  function normalizePlatform(value) {
    if (platformApi && typeof platformApi.normalizePlatform === 'function') {
      return platformApi.normalizePlatform(value);
    }
    var text = String(value == null ? '' : value).trim().toLowerCase();
    return SUPPORTED.indexOf(text) !== -1 ? text : DEFAULT_PLATFORM;
  }

  /**
   * 创建单平台数据桶。
   * @returns {{companies: Array, jobs: Array, keywords: Array<string>}} 空桶
   */
  function createPlatformBucket() {
    return {
      companies: [],
      jobs: [],
      keywords: blacklistApi.sanitizeKeywords(blacklistApi.DEFAULT_TITLE_KEYWORDS)
    };
  }

  /**
   * 创建一份全新的默认数据（扁平投影，供老调用方使用；深拷贝避免共享引用）。
   * @param {string} [platform] 平台，省略时为默认平台
   * @returns {{settings: object, companies: Array, jobs: Array, keywords: Array<string>}} 默认数据
   */
  function createDefaultData(platform) {
    var key = normalizePlatform(platform);
    return {
      settings: Object.assign({ version: DEFAULT_SETTINGS.version }, sanitizeSettings(null), { platform: key }),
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
   * 规范化单平台设置：只取 minSalaryK / enabled，忽略其它字段。
   * @param {*} raw 原始设置
   * @returns {{minSalaryK: number, enabled: boolean}} 合法设置
   */
  function normalizePlatformSettings(raw) {
    var clean = sanitizeSettings(raw);
    return { minSalaryK: clean.minSalaryK, enabled: clean.enabled };
  }

  /**
   * 给列表记录补 platform 字段（已存在则保留原值但规范化）。
   * @param {Array} list 记录列表
   * @param {string} platform 平台
   * @returns {Array} 补字段后的新列表
   */
  function tagPlatform(list, platform) {
    return (Array.isArray(list) ? list : []).map(function (item) {
      var copy = Object.assign({}, item);
      copy.platform = platform;
      return copy;
    });
  }

  /**
   * 规范化单个数据桶：keywords 升级兼容同旧版（数组含 [] 时绝不回填默认）。
   * @param {*} raw 原始数据桶
   * @param {string} platform 平台
   * @returns {{companies: Array, jobs: Array, keywords: Array<string>}} 规范化桶
   */
  function normalizeBucket(raw, platform) {
    var data = raw && typeof raw === 'object' ? raw : {};
    var keywords;
    if (Array.isArray(data.keywords)) {
      keywords = blacklistApi.sanitizeKeywords(data.keywords);
    } else {
      keywords = blacklistApi.sanitizeKeywords(blacklistApi.DEFAULT_TITLE_KEYWORDS);
    }
    return {
      companies: tagPlatform(blacklistApi.sanitizeCompanyList(data.companies), platform),
      jobs: tagPlatform(blacklistApi.sanitizeJobList(data.jobs), platform),
      keywords: keywords
    };
  }

  /**
   * 规范化整份存储：v1 → v2 迁移在此完成（纯函数，不写 storage）。
   * 判定依据：raw 无 platforms 字段即视为 v1，整体迁入 boss 桶。
   * @param {*} raw 原始存储值
   * @returns {object} v2 规范化存储对象
   */
  function normalizeStore(raw) {
    var data = raw && typeof raw === 'object' ? raw : {};
    var isV2 = data.platforms && typeof data.platforms === 'object' && !Array.isArray(data.platforms);

    // 按 SUPPORTED 动态生成平台桶，新增平台（如 liepin）只需登记到 SUPPORTED。
    var settingsMap = {};
    var buckets = {};
    var sourceSettings;
    SUPPORTED.forEach(function (key) {
      settingsMap[key] = null;
      buckets[key] = null;
    });

    if (isV2) {
      // v2 内部把按平台设置存在 platformSettings；兼容早期写入到 settings.platforms 的数据。
      var rawSettings = data.platformSettings && typeof data.platformSettings === 'object'
        ? data.platformSettings
        : (data.settings && data.settings.platforms && typeof data.settings.platforms === 'object'
          ? data.settings.platforms : {});
      SUPPORTED.forEach(function (key) {
        settingsMap[key] = normalizePlatformSettings(rawSettings[key] || data.settings);
        buckets[key] = normalizeBucket(data.platforms[key], key);
      });
    } else {
      // v1 迁移：老数据整体归 boss；其余平台（zhaopin/liepin）从干净默认开始。
      sourceSettings = sanitizeSettings(data.settings);
      SUPPORTED.forEach(function (key) {
        settingsMap[key] = normalizePlatformSettings(key === 'boss' ? sourceSettings : null);
        buckets[key] = normalizeBucket(key === 'boss' ? {
          companies: tagPlatform(data.companies, 'boss'),
          jobs: tagPlatform(data.jobs, 'boss'),
          keywords: data.keywords
        } : null, key);
      });
    }

    return {
      version: SCHEMA_VERSION,
      settings: { version: SCHEMA_VERSION, platforms: settingsMap },
      platformSettings: settingsMap,
      platforms: buckets,
      lastPlatform: normalizePlatform(data.lastPlatform || DEFAULT_PLATFORM)
    };
  }

  /**
   * 把 v2 存储投影成老调用方熟悉的扁平结构（含平台所属设置）。
   * @param {object} store 规范化存储对象
   * @param {string} platform 平台
   * @returns {{settings: object, companies: Array, jobs: Array, keywords: Array<string>}} 扁平数据
   */
  function projectStore(store, platform) {
    var key = normalizePlatform(platform);
    var settings = store.settings.platforms[key] || normalizePlatformSettings(null);
    var bucket = store.platforms[key] || createPlatformBucket();
    return {
      settings: Object.assign({ version: DEFAULT_SETTINGS.version, platform: key }, settings),
      companies: bucket.companies.slice(),
      jobs: bucket.jobs.slice(),
      keywords: bucket.keywords.slice()
    };
  }

  /**
   * 构建写入 payload：把扁平数据合并回 v2 存储。
   * @param {object} store 当前 v2 存储对象
   * @param {string} platform 平台
   * @param {object} data 扁平数据（getAllData 的返回形状）
   * @returns {object} 新的 v2 存储对象
   */
  function mergeProjected(store, platform, data) {
    var key = normalizePlatform(platform);
    var next = normalizeStore(store);
    next.settings.platforms[key] = normalizePlatformSettings(data && data.settings);
    next.platforms[key] = normalizeBucket(data, key);
    next.lastPlatform = key;
    return next;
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
   *
   * 顶层同时保留一份 boss 桶的「镜像字段」（companies/jobs/keywords/settings），
   * 供仍按 v1 结构直读 storage 的旧代码/测试使用；权威数据在 platforms 内，
   * 每次写入都由 normalizeStore 重新生成镜像，保证两边永不失步。
   * @param {object} store 待写入的 v2 存储对象
   * @returns {Promise<object>} 规范化后的存储对象
   */
  async function writeStore(store) {
    var area = getStorageArea();
    var normalized = normalizeStore(store);
    var payload = Object.assign({}, normalized);
    // v1 镜像：始终映射 boss 桶，兼容旧版直接读取 bossFilterData.companies 的消费者。
    var boss = projectStore(normalized, 'boss');
    payload.companies = boss.companies;
    payload.jobs = boss.jobs;
    payload.keywords = boss.keywords;
    // 顶层 settings 是 v1 镜像（boss 平台），v2 按平台设置保存在 platformSettings。
    payload.platformSettings = normalized.platformSettings;
    payload.settings = Object.assign({}, boss.settings);
    delete payload.settings.platform;
    delete payload.settings.platforms;
    payload.lastPlatform = normalized.lastPlatform;
    var wrapper = {};
    wrapper[STORAGE_KEY] = payload;
    await area.set(wrapper);
    return normalized;
  }

  /**
   * 读取并规范化整份 v2 存储；首次读到 v1 数据时顺带迁移写回。
   * @returns {Promise<object>} v2 存储对象
   */
  async function getStore() {
    var raw = await readRaw();
    var isV2 = raw && raw.platforms && typeof raw.platforms === 'object' && !Array.isArray(raw.platforms);
    var normalized = normalizeStore(raw);
    if (!isV2) {
      // 迁移写回：保证后续所有读取都走 v2 分支，且老数据不丢。
      await writeStore(normalized);
    }
    return normalized;
  }

  /**
   * 读取全部数据（扁平投影，默认 boss 平台，保持老调用方零改动）。
   * @param {string} [platform] 平台
   * @returns {Promise<object>} 扁平数据
   */
  async function getAllData(platform) {
    var key = normalizePlatform(platform || DEFAULT_PLATFORM);
    return projectStore(await getStore(), key);
  }

  /**
   * 读取指定平台的完整数据（扁平投影）。
   * @param {string} platform 平台
   * @returns {Promise<object>} 扁平数据
   */
  async function getPlatformData(platform) {
    return getAllData(platform);
  }

  /**
   * 读取配置（默认平台）。
   * @param {string} [platform] 平台
   * @returns {Promise<object>} 配置
   */
  async function getSettings(platform) {
    return (await getAllData(platform)).settings;
  }

  /**
   * 读取公司黑名单（默认平台）。
   * @param {string} [platform] 平台
   * @returns {Promise<Array>} 公司黑名单
   */
  async function getCompanyBlacklist(platform) {
    return (await getAllData(platform)).companies;
  }

  /**
   * 读取职位黑名单（默认平台）。
   * @param {string} [platform] 平台
   * @returns {Promise<Array>} 职位黑名单
   */
  async function getJobBlacklist(platform) {
    return (await getAllData(platform)).jobs;
  }

  /**
   * 读取岗位名称关键字黑名单（默认平台）。
   * @param {string} [platform] 平台
   * @returns {Promise<Array<string>>} 关键字数组
   */
  async function getKeywords(platform) {
    return (await getAllData(platform)).keywords;
  }

  /**
   * 局部更新配置（默认平台）。
   * @param {object} patch 配置补丁
   * @param {string} [platform] 平台
   * @returns {Promise<object>} 更新后的配置
   */
  async function setSettings(patch, platform) {
    var key = normalizePlatform(platform || DEFAULT_PLATFORM);
    var store = await getStore();
    var current = projectStore(store, key).settings;
    var merged = Object.assign({}, current, patch || {});
    var nextSettings = sanitizeSettings(merged);
    var next = normalizeStore(store);
    next.settings.platforms[key] = normalizePlatformSettings(nextSettings);
    next.lastPlatform = key;
    await writeStore(next);
    return Object.assign({ version: DEFAULT_SETTINGS.version, platform: key }, nextSettings);
  }

  /**
   * 写入整份平台扁平数据（内部使用；导出供高级场景）。
   * @param {object} data 扁平数据
   * @param {string} [platform] 平台，默认取 data.settings.platform
   */
  async function writePlatformData(data, platform) {
    var key = normalizePlatform(platform || (data && data.settings && data.settings.platform) || DEFAULT_PLATFORM);
    var store = await getStore();
    await writeStore(mergeProjected(store, key, data));
  }

  /**
   * 修改指定平台数据桶的通用动作。
   * @param {string} platform 平台
   * @param {function(object): *} mutator 接收扁平数据的修改函数，返回要回传的值
   * @returns {Promise<*>} mutator 的返回值
   */
  async function mutatePlatform(platform, mutator) {
    var key = normalizePlatform(platform || DEFAULT_PLATFORM);
    var store = await getStore();
    var data = projectStore(store, key);
    var result = await mutator(data);
    await writeStore(mergeProjected(store, key, data));
    return result;
  }

  /**
   * 添加公司到黑名单（自动去重）。
   * @param {string} name 公司名
   * @param {string} reason 来源原因
   * @param {string} [platform] 平台，省略时为默认平台
   * @returns {Promise<object>} 新增/已存在的记录
   */
  async function addCompany(name, reason, platform) {
    var clean = String(name == null ? '' : name).trim();
    if (!clean) {
      throw new Error('公司名不能为空');
    }
    var key = normalizePlatform(platform || DEFAULT_PLATFORM);
    return mutatePlatform(key, function (data) {
      data.companies = blacklistApi.mergeCompanies(data.companies, [{
        name: clean,
        reason: reason || blacklistApi.DEFAULT_REASON,
        platform: key,
        createdAt: blacklistApi.nowIso()
      }]);
      return data.companies.find(function (item) {
        return blacklistApi.normalizeTextKey(item.name) === blacklistApi.normalizeTextKey(clean);
      });
    });
  }

  /**
   * 从黑名单删除公司。
   * @param {string} name 公司名
   * @param {string} [platform] 平台
   * @returns {Promise<Array>} 删除后的列表
   */
  async function removeCompany(name, platform) {
    var key = normalizePlatform(platform || DEFAULT_PLATFORM);
    return mutatePlatform(key, function (data) {
      var normalized = blacklistApi.normalizeTextKey(name);
      data.companies = data.companies.filter(function (item) {
        return blacklistApi.normalizeTextKey(item.name) !== normalized;
      });
      return data.companies;
    });
  }

  /**
   * 清空公司黑名单（指定平台）。
   * @param {string} [platform] 平台
   * @returns {Promise<Array>} 空列表
   */
  async function clearCompanies(platform) {
    var key = normalizePlatform(platform || DEFAULT_PLATFORM);
    return mutatePlatform(key, function (data) {
      data.companies = [];
      return data.companies;
    });
  }

  /**
   * 添加职位到黑名单（优先 jobId 键）。
   * @param {object} jobInfo 职位信息
   * @param {string} reason 来源原因
   * @param {string} [platform] 平台
   * @returns {Promise<object>} 新增/已存在的记录
   */
  async function addJob(jobInfo, reason, platform) {
    var info = jobInfo && typeof jobInfo === 'object' ? jobInfo : {};
    var key = normalizePlatform(platform || info.platform || DEFAULT_PLATFORM);
    var entry = {
      key: blacklistApi.makeJobKey(info),
      jobId: String(info.jobId == null ? '' : info.jobId).trim(),
      company: String(info.company == null ? '' : info.company).trim(),
      title: String(info.title == null ? '' : info.title).trim(),
      location: String(info.location == null ? '' : info.location).trim(),
      salaryText: String(info.salaryText == null ? '' : info.salaryText).trim(),
      reason: reason || blacklistApi.DEFAULT_REASON,
      platform: key,
      createdAt: blacklistApi.nowIso()
    };
    if (!blacklistApi.isMeaningfulJobInfo(entry)) {
      throw new Error('无法识别该岗位信息，请使用「屏蔽此公司」');
    }
    return mutatePlatform(key, function (data) {
      data.jobs = blacklistApi.mergeJobs(data.jobs, [entry]);
      var merged = data.jobs.find(function (item) {
        return item.key === entry.key;
      });
      return merged;
    });
  }

  /**
   * 从黑名单删除职位。
   * @param {string} key 职位键
   * @param {string} [platform] 平台
   * @returns {Promise<Array>} 删除后的列表
   */
  async function removeJob(key, platform) {
    return mutatePlatform(platform, function (data) {
      var clean = String(key == null ? '' : key).trim();
      data.jobs = data.jobs.filter(function (item) {
        return item.key !== clean;
      });
      return data.jobs;
    });
  }

  /**
   * 清空职位黑名单（指定平台）。
   * @param {string} [platform] 平台
   * @returns {Promise<Array>} 空列表
   */
  async function clearJobs(platform) {
    return mutatePlatform(platform, function (data) {
      data.jobs = [];
      return data.jobs;
    });
  }

  /**
   * 添加岗位名称关键字（去重，忽略大小写与空白）。
   * @param {string} word 关键词
   * @param {string} [platform] 平台
   * @returns {Promise<Array<string>>} 更新后的关键字数组
   */
  async function addKeyword(word, platform) {
    var clean = typeof word === 'string' ? word.trim() : '';
    if (!clean) {
      throw new Error('关键词不能为空');
    }
    return mutatePlatform(platform, function (data) {
      var source = Array.isArray(data.keywords) ? data.keywords : [];
      data.keywords = blacklistApi.sanitizeKeywords(source.concat([clean]));
      return data.keywords;
    });
  }

  /**
   * 删除岗位名称关键字（按 normalizeFilterTerm 键比对，忽略大小写与空白）。
   * @param {string} word 关键词原值
   * @param {string} [platform] 平台
   * @returns {Promise<Array<string>>} 更新后的关键字数组
   */
  async function removeKeyword(word, platform) {
    return mutatePlatform(platform, function (data) {
      var normalized = blacklistApi.normalizeFilterTerm(word);
      data.keywords = data.keywords.filter(function (item) {
        return blacklistApi.normalizeFilterTerm(item) !== normalized;
      });
      return data.keywords;
    });
  }

  /**
   * 清空岗位名称关键字：置 [] 并写回，normalizeData 不得回填默认。
   * @param {string} [platform] 平台
   * @returns {Promise<Array<string>>} 空数组
   */
  async function clearKeywords(platform) {
    return mutatePlatform(platform, function (data) {
      data.keywords = [];
      return data.keywords;
    });
  }

  /**
   * 恢复默认岗位名称关键字。
   * @param {string} [platform] 平台
   * @returns {Promise<Array<string>>} 默认关键字数组副本
   */
  async function resetKeywords(platform) {
    return mutatePlatform(platform, function (data) {
      data.keywords = blacklistApi.sanitizeKeywords(blacklistApi.DEFAULT_TITLE_KEYWORDS);
      return data.keywords;
    });
  }

  /**
   * 导入备份（合并去重），可同时包含配置/公司/职位。
   * keywords 不在导入范围内：即使 backup 含 keywords 字段也一律忽略。
   * @param {{settings?: object, companies?: Array, jobs?: Array}} backup 备份数据
   * @param {string} [platform] 目标平台，默认 boss
   * @returns {Promise<{companiesAdded: number, jobsAdded: number, total: object}>} 导入统计
   */
  async function importBackup(backup, platform) {
    var incoming = backup && typeof backup === 'object' ? backup : {};
    var key = normalizePlatform(platform || (incoming.platform) || DEFAULT_PLATFORM);
    return mutatePlatform(key, function (data) {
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

      return {
        companiesAdded: data.companies.length - beforeCompanies,
        jobsAdded: data.jobs.length - beforeJobs,
        total: { companies: data.companies.length, jobs: data.jobs.length }
      };
    });
  }

  /**
   * 构造 companies.json 导出内容。
   * @param {object} data 全部数据（扁平投影）
   * 导出结构保持 v1 不变（不额外写入 platform 字段），平台上下文由文件名承载，
   * 兼容既有备份校验测试；导入时按当前平台写入。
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
   * @param {object} data 全部数据（扁平投影）
   * 导出结构保持 v1 不变（不额外写入 platform 字段），平台上下文由文件名承载。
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
   * @param {object} data 全部数据（扁平投影）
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


  /* ── v2 集中备份：维度矩阵格式 与 一键总备份格式 ────────────────────── */

  var MATRIX_FORMAT = 'job-filter-dimension';
  var FULL_FORMAT = 'job-filter-unified-backup';
  var BACKUP_VERSION = 2;

  /**
   * 构造「维度矩阵」导出对象（单平台 + 单维度）。
   * 格式：{format:'job-filter-dimension', version:2, platform, kind, companies|jobs|keywords}
   * @param {string} platform 平台
   * @param {string} kind companies / jobs / keywords
   * @param {object} data 该平台扁平数据
   * @returns {object} 维度备份对象
   */
  function buildDimensionBackup(platform, kind, data) {
    var key = normalizePlatform(platform);
    var src = data || {};
    var out = {
      format: MATRIX_FORMAT,
      version: BACKUP_VERSION,
      platform: key,
      kind: kind,
      updatedAt: blacklistApi.nowIso()
    };
    if (kind === 'companies') {
      out.companies = blacklistApi.sanitizeCompanyList(src.companies);
    } else if (kind === 'jobs') {
      out.jobs = blacklistApi.sanitizeJobList(src.jobs);
    } else if (kind === 'keywords') {
      // keywords 必须保留空数组（用户主动清空），绝不回填默认。
      out.keywords = blacklistApi.sanitizeKeywords(Array.isArray(src.keywords) ? src.keywords : []);
    }
    return out;
  }

  /**
   * 构造「一键总备份」导出对象（三平台 + 三维度）。
   * @param {{boss: object, zhaopin: object, liepin: object}} allData 各平台扁平数据
   * @returns {object} 总备份对象
   */
  function buildFullBackup(allData) {
    var platforms = {};
    SUPPORTED.forEach(function (key) {
      var d = (allData && allData[key]) || {};
      platforms[key] = {
        companies: blacklistApi.sanitizeCompanyList(d.companies),
        jobs: blacklistApi.sanitizeJobList(d.jobs),
        // 空数组原样保留，不能回填默认关键词。
        keywords: blacklistApi.sanitizeKeywords(Array.isArray(d.keywords) ? d.keywords : [])
      };
    });
    return {
      format: FULL_FORMAT,
      version: BACKUP_VERSION,
      updatedAt: blacklistApi.nowIso(),
      includes: ['companies', 'jobs', 'keywords'],
      platforms: platforms
    };
  }

  /**
   * 通用格式校验：先判结构，再按格式分派；任何失败都返回 {ok:false, reason, hint}，
   * 调用方必须据此阻止后续导入/恢复操作。
   * @param {*} raw 解析后的 JSON
   * @param {string} expectedFormat 期望格式：MATRIX_FORMAT / FULL_FORMAT
   * @returns {{ok: boolean, reason?: string, hint?: string, format?: string, ...}}
   */
  function validateBackupFile(raw, expectedFormat) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, reason: '文件内容必须是 JSON 对象', hint: '请选择由本插件导出的 .json 备份文件。' };
    }
    var format = raw.format;
    if (format !== MATRIX_FORMAT && format !== FULL_FORMAT) {
      // 兼容旧 v1 文件：只有 companies / jobs 键、无 format 字段。
      if (!format && (Array.isArray(raw.companies) || Array.isArray(raw.jobs))) {
        return {
          ok: false,
          reason: '这是旧版 v1 备份（无格式标识），无法用于当前维度矩阵/一键恢复',
          hint: '请在上方「维度矩阵」中选择对应的历史兼容入口，或使用 v2 备份文件。'
        };
      }
      return {
        ok: false,
        reason: '无法识别的备份格式' + (format ? '（format=' + String(format) + '）' : ''),
        hint: '需要 format 为 ' + MATRIX_FORMAT + ' 或 ' + FULL_FORMAT + '。'
      };
    }
    if (expectedFormat && format !== expectedFormat) {
      return {
        ok: false,
        reason: '备份类型不匹配：文件为 ' + format + '，当前操作需要 ' + expectedFormat,
        hint: format === FULL_FORMAT
          ? '请改用「一键恢复」入口导入该文件。'
          : '请改用「维度矩阵导入」入口导入该文件。'
      };
    }
    if (Number(raw.version) !== BACKUP_VERSION) {
      return {
        ok: false,
        reason: '备份版本不支持：version=' + String(raw.version) + '，当前支持 v' + BACKUP_VERSION,
        hint: '请确认文件是否由更新版本的插件生成。'
      };
    }
    if (format === MATRIX_FORMAT) {
      if (SUPPORTED.indexOf(normalizePlatform(raw.platform)) === -1) {
        return { ok: false, reason: '平台字段无效：' + String(raw.platform), hint: '平台应为 boss / zhaopin / liepin。' };
      }
      var kind = raw.kind;
      if (['companies', 'jobs', 'keywords'].indexOf(kind) === -1) {
        return { ok: false, reason: '维度字段无效：' + String(kind), hint: 'kind 应为 companies / jobs / keywords。' };
      }
      var field = kind === 'companies' ? 'companies' : (kind === 'jobs' ? 'jobs' : 'keywords');
      if (!Array.isArray(raw[field])) {
        return { ok: false, reason: '缺少 ' + field + ' 数组', hint: '该维度的数据数组缺失或不是数组。' };
      }
      return { ok: true, format: format, platform: normalizePlatform(raw.platform), kind: kind, data: raw };
    }
    // FULL_FORMAT
    if (!raw.platforms || typeof raw.platforms !== 'object' || Array.isArray(raw.platforms)) {
      return { ok: false, reason: '总备份缺少 platforms 对象', hint: '文件结构不完整，请重新导出。' };
    }
    var missing = [];
    SUPPORTED.forEach(function (key) {
      var block = raw.platforms[key];
      if (!block || typeof block !== 'object' ||
          !Array.isArray(block.companies) || !Array.isArray(block.jobs) || !Array.isArray(block.keywords)) {
        missing.push(key);
      }
    });
    if (missing.length) {
      return {
        ok: false,
        reason: '总备份缺少平台数据：' + missing.join(' / '),
        hint: '每个平台都必须包含 companies / jobs / keywords 三个数组。'
      };
    }
    return { ok: true, format: format, platforms: SUPPORTED.slice(), data: raw };
  }

  /**
   * 导入维度备份（仅写入指定维度，其它维度不动）。
   * @param {object} backup 已通过 validateBackupFile 的维度备份
   * @returns {Promise<{added: number, skipped: number, total: number}>} 统计
   */
  async function importDimensionBackup(backup) {
    var key = normalizePlatform(backup.platform);
    var kind = backup.kind;
    return mutatePlatform(key, function (data) {
      var before;
      var after;
      if (kind === 'companies') {
        before = data.companies.length;
        data.companies = blacklistApi.mergeCompanies(data.companies, backup.companies);
        after = data.companies.length;
      } else if (kind === 'jobs') {
        before = data.jobs.length;
        data.jobs = blacklistApi.mergeJobs(data.jobs, backup.jobs);
        after = data.jobs.length;
      } else {
        before = data.keywords.length;
        var merged = data.keywords.slice();
        backup.keywords.forEach(function (word) {
          if (blacklistApi.normalizeFilterTerm) {
            var norm = blacklistApi.normalizeFilterTerm(word);
            var exists = merged.some(function (x) { return blacklistApi.normalizeFilterTerm(x) === norm; });
            if (!exists) merged.push(word);
          } else if (merged.indexOf(word) === -1) {
            merged.push(word);
          }
        });
        data.keywords = blacklistApi.sanitizeKeywords(merged);
        after = data.keywords.length;
      }
      return { added: after - before, skipped: before + (kind === 'companies' ? backup.companies.length : (kind === 'jobs' ? backup.jobs.length : backup.keywords.length)) - after, total: after };
    });
  }

  /**
   * 一键恢复：按勾选平台把总备份中的三维度合并进去（重复项跳过，不覆盖）。
   * @param {object} backup 已通过校验的总备份
   * @param {string[]} platforms 目标平台列表
   * @returns {Promise<object>} 按平台与整体的写入/跳过统计
   */
  async function importFullBackup(backup, platforms) {
    var targets = (Array.isArray(platforms) ? platforms : SUPPORTED.slice())
      .map(normalizePlatform).filter(function (v, i, arr) { return arr.indexOf(v) === i; });
    var result = { perPlatform: {}, overall: { added: 0, skipped: 0 } };
    for (var i = 0; i < targets.length; i += 1) {
      var key = targets[i];
      var block = backup.platforms[key] || {};
      var r = await mutatePlatform(key, function (data) {
        var stat = { added: 0, skipped: 0 };
        // 公司
        var cIn = Array.isArray(block.companies) ? block.companies : [];
        var cBefore = data.companies.length;
        data.companies = blacklistApi.mergeCompanies(data.companies, cIn);
        stat.added += data.companies.length - cBefore;
        stat.skipped += Math.max(0, cIn.length - (data.companies.length - cBefore));
        // 岗位
        var jIn = Array.isArray(block.jobs) ? block.jobs : [];
        var jBefore = data.jobs.length;
        data.jobs = blacklistApi.mergeJobs(data.jobs, jIn);
        stat.added += data.jobs.length - jBefore;
        stat.skipped += Math.max(0, jIn.length - (data.jobs.length - jBefore));
        // 关键词
        var kIn = Array.isArray(block.keywords) ? block.keywords : [];
        var kBefore = data.keywords.length;
        var merged = data.keywords.slice();
        kIn.forEach(function (word) {
          var norm = blacklistApi.normalizeFilterTerm ? blacklistApi.normalizeFilterTerm(word) : String(word);
          var exists = merged.some(function (x) {
            return (blacklistApi.normalizeFilterTerm ? blacklistApi.normalizeFilterTerm(x) : String(x)) === norm;
          });
          if (!exists) merged.push(word);
        });
        data.keywords = blacklistApi.sanitizeKeywords(merged);
        stat.added += data.keywords.length - kBefore;
        stat.skipped += Math.max(0, kIn.length - (data.keywords.length - kBefore));
        return stat;
      });
      result.perPlatform[key] = r;
      result.overall.added += r.added;
      result.overall.skipped += r.skipped;
    }
    return result;
  }

  /**
   * 获取/设置「上次使用平台」（管理页单独打开时的默认平台）。
   * @returns {Promise<string>} 平台标识
   */
  async function getLastPlatform() {
    return normalizePlatform((await getStore()).lastPlatform);
  }

  /**
   * 设置上次使用平台。
   * @param {string} platform 平台
   * @returns {Promise<string>} 已写入的平台
   */
  async function setLastPlatform(platform) {
    var key = normalizePlatform(platform);
    var store = await getStore();
    store.lastPlatform = key;
    await writeStore(store);
    return key;
  }

  /**
   * 订阅存储变化。
   * @param {function(object): void} onChanged 变化回调，参数为规范化后的扁平数据（默认平台）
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
      var normalized = normalizeStore(changes[STORAGE_KEY].newValue);
      // 兼容老回调：只传默认平台的扁平投影；新场景可用 getAllData(platform) 自行读取。
      onChanged(projectStore(normalized, normalized.lastPlatform));
    };
    chrome.storage.onChanged.addListener(handler);
    return function () {
      chrome.storage.onChanged.removeListener(handler);
    };
  }

  var api = {
    STORAGE_KEY: STORAGE_KEY,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    DEFAULT_PLATFORM: DEFAULT_PLATFORM,
    SUPPORTED_PLATFORMS: SUPPORTED,
    createDefaultData: createDefaultData,
    sanitizeSettings: sanitizeSettings,
    validateSettingsBackup: validateSettingsBackup,
    normalizeData: function (raw) { return projectStore(normalizeStore(raw), DEFAULT_PLATFORM); },
    normalizeStore: normalizeStore,
    projectStore: projectStore,
    getAllData: getAllData,
    getPlatformData: getPlatformData,
    getSettings: getSettings,
    getCompanyBlacklist: getCompanyBlacklist,
    getJobBlacklist: getJobBlacklist,
    getKeywords: getKeywords,
    setSettings: setSettings,
    writePlatformData: writePlatformData,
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
    MATRIX_FORMAT: MATRIX_FORMAT,
    FULL_FORMAT: FULL_FORMAT,
    BACKUP_VERSION: BACKUP_VERSION,
    buildDimensionBackup: buildDimensionBackup,
    buildFullBackup: buildFullBackup,
    validateBackupFile: validateBackupFile,
    importDimensionBackup: importDimensionBackup,
    importFullBackup: importFullBackup,
    getLastPlatform: getLastPlatform,
    setLastPlatform: setLastPlatform,
    subscribe: subscribe
  };

  root.BossFilterCore = root.BossFilterCore || {};
  root.BossFilterCore.storage = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
