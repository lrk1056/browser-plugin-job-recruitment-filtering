/**
 * BOSS 直聘 / 智联招聘职位列表页「展示层」过滤 content script。
 *
 * 边界：只做 DOM 显示/隐藏与悬浮按钮注入，不拦截、篡改、模拟任何网络请求，
 * 不调用任何平台的官方屏蔽接口；平台差异仅体现在 PLATFORM_ADAPTERS 的识别规则中。
 */
(function () {
  'use strict';

  var core = (typeof globalThis !== 'undefined' && globalThis.BossFilterCore) || {};
  var salaryApi = core.salary;
  var blacklistApi = core.blacklist;
  var storageApi = core.storage;
  // font.js 为薪资字体解码模块；若环境未加载（如旧版本升级过程），解码退化为原样返回，
  // 明文薪资不受影响，保证过滤逻辑在任何情况下都能继续工作。
  var fontApi = core.font;
  // fields.js 提供「薪资/地点从混合文本中拆分」的纯函数；缺失时降级为原样返回，
  // 兼容旧测试 mock 与旧版本升级过程，绝不因模块缺失中断过滤。
  var fieldsApi = core.fields;
  // platform.js 提供统一的平台标识规范化；缺失时降级为 content 内置的 detectPlatform 结果。
  var platformApi = core.platform;

  if (!salaryApi || !blacklistApi || !storageApi) {
    console.error('[jk] 核心模块未加载，插件初始化失败。');
    return;
  }

  /**
   * 解码文本中的 PUA 数字字符：BOSS 薪资靠 @font-face 渲染，textContent 拿到的是加密码点。
   * core.font 缺失时做安全降级（明文 no-op），绝不因解码模块缺失而中断过滤。
   * @param {*} text 原始文本
   * @returns {string} 解码后的文本
   */
  function decodeFontText(text) {
    if (fontApi && typeof fontApi.decodeFontText === 'function') {
      return fontApi.decodeFontText(text);
    }
    return String(text == null ? '' : text);
  }

  /**
   * 平台适配表：只替换「卡片/字段/ID/容器」识别规则，过滤与交互逻辑完全共用。
   * boss 分支逐字保留原有数组与正则，确保 BOSS 直聘行为零变化；
   * zhaopin 分支按智联招聘列表页实测类名配置，作为新增平台的最小适配层。
   */
  var PLATFORM_ADAPTERS = {
    boss: {
      id: 'boss',
      // 卡片根节点：wrap 优先，兼容早期 wrapper。
      cardSelectors: [
        '.job-list-box .job-card-wrap',
        '.job-card-wrap',
        '.job-list-box .job-card-wrapper',
        '.job-list-container .job-card-wrap',
        '.job-list-container .job-card-wrapper',
        '.job-card-wrapper',
        'li[class*="job-card"]',
        '[class*="job-card-wrapper"]',
        '[class*="job-card"]'
      ],
      // 公司名 .boss-name 必须排在宽泛的 [class*="company"] 之前，避免抓成地点。
      fieldSelectors: {
        salary: [
          '.job-salary',
          '.salary',
          '[class*="job-salary"]',
          '[class*="salary"]',
          '.job-card-body span'
        ],
        title: [
          '.job-name',
          '.job-title',
          '[class*="job-name"]',
          '[class*="job-title"]',
          'h3',
          'h2'
        ],
        company: [
          '.boss-name',
          '[class*="boss-name"]',
          '.company-name',
          '[class*="company-name"]',
          '.company-text',
          '[class*="company"]',
          '.job-card-footer'
        ],
        location: [
          '.company-location',
          '.job-location',
          '[class*="company-location"]',
          '[class*="job-location"]',
          '[class*="location"]',
          '[class*="area"]',
          '.job-info'
        ]
      },
      jobIdAttrs: [
        'data-jobid',
        'data-job-id',
        'data-jobId',
        'data-lid',
        'data-position-id',
        'data-id'
      ],
      fallbackSeedSelector: 'a[href*="job_detail"], [class*="salary"]',
      detailLinkSelector: 'a[href*="job_detail"], a[href*="jobId"], a[href*="lid"]',
      detailIdPattern: /job_detail\/([^/?#\s]+)/i,
      queryIdPattern: /[?&](?:jobId|jobid|lid)=([^&#\s]+)/i,
      containerSelectors: ['.job-list-box', '.job-list-container']
    },
    zhaopin: {
      id: 'zhaopin',
      // 推荐页是左右分栏：职位卡片只存在于左侧 .job-list-panel 内的 .job-card；
      // 右侧 .job-detail-panel 是职位详情，同样带职位名与薪资文本，必须排除，
      // 否则「从薪资节点向上找容器」的兜底会把详情面板误判成卡片，
      // 悬浮按钮与隐藏标记就会落在错误的容器上（路径不对）。
      listScopeSelector: '.job-list-panel',
      excludeScopeSelector: '.job-detail-panel',
      cardSelectors: [
        '.job-list-panel .job-card',
        '.job-card',
        // 以下为旧版 / 搜索页结构的兼容回退，排在真实结构之后。
        '.joblist-box__item',
        '.joblist-box__iteminfo',
        '.joblist-item',
        '.j_joblist > div',
        '[class*="joblist-box__item"]',
        '[class*="joblist-item"]'
      ],
      fieldSelectors: {
        // 新版列表使用 .job-card__*；旧版推荐页与 SEO 页仍保留 .jobinfo__* 等类名。
        salary: ['.job-card__salary', '.jobinfo__salary', '.sal', '.job-salary', '[class*="salary"]'],
        title: ['.job-card__title-main', '.jobinfo__name', '.jname', '.job-title', '.jobname', '[class*="job-name"]', 'h3'],
        company: ['.job-card__company-name', '.companyinfo__name', '.cname', '.company-name', '[class*="company-name"]', '[class*="company"]'],
        location: ['.job-card__location', '.jobinfo__other-info-item', '.area .shrink-0', '.joblist-item-bot .area', '[class*="location"]', '[class*="area"]']
      },
      jobIdAttrs: [
        'data-jobid',
        'data-job-id',
        'data-jobId',
        'data-position-id',
        'data-id'
      ],
      fallbackSeedSelector: 'a[href*="/jobdetail/"], a[href*="job_detail"], [class*="salary"]',
      detailLinkSelector: 'a[href*="/jobdetail/"], a[href*="job_detail"], a[href*="/job/"]',
      detailIdPattern: /\/jobdetail\/([^/?#\s]+)/i,
      queryIdPattern: /[?&](?:jobId|jobid|positionId)=([^&#\s]+)/i,
      // 智联部分岗位带「代招」标签；新版列表把它渲染成图片，旧版 / A-B 页面也可能是文本。
      // 只有适配层声明这些标识的平台才支持代招过滤。
      agencyLabelText: '代招',
      agencyLabelImageMarkers: ['tagdaizhao'],
      containerSelectors: ['.job-list-panel', '.positionlist', '.j_joblist', '.joblist-box']
    },
    liepin: {
      id: 'liepin',
      // 新版搜索页职位卡片在 .left-list-box .job-list-item 内；
      // 旧版结构为 ul.sojob-list > li / .sojob-item-main，作为兼容回退。
      cardSelectors: [
        '.left-list-box .job-list-item',
        '.job-list-item',
        'ul.sojob-list > li',
        '.sojob-item-main',
        '[class*="job-list-item"]'
      ],
      fieldSelectors: {
        // 猎聘薪资精确 class="salary"（不是 job-salary，那命中的是相似职位侧栏）。
        salary: ['.salary', '.text-warning', '.job-salary', '[class*="salary"]'],
        title: ['.job-title', '.job-info h3 a', '.job-info h3', '[class*="job-title"]', 'h3'],
        // .company-name 在新旧结构都存在；旧版为 .company-name a。
        company: ['.company-name a', '.company-name', '.company-info', '[class*="company-name"]', '[class*="company"]'],
        location: ['.area', '.job-info .area', '[class*="location"]', '[class*="area"]']
      },
      jobIdAttrs: [
        'data-jobid',
        'data-job-id',
        'data-jobId',
        'data-id'
      ],
      fallbackSeedSelector: 'a[href*="/job/"], a[href*="/a/"], [class*="salary"]',
      detailLinkSelector: 'a[href*="/job/"], a[href*="/a/"], a[href*=".shtml"]',
      // 猎聘详情链接：/job/<id>.shtml（企业直招）与 /a/<id>.shtml（猎头职位）
      detailIdPattern: /\/(?:job|a)\/([^/?#\s]+?)(?:\.shtml)?(?:[?#]|$)/i,
      queryIdPattern: /[?&](?:jobId|jobid|job_id)=([^&#\s]+)/i,
      containerSelectors: ['.left-list-box', 'ul.sojob-list', '.job-list-box']
    }
  };

  /**
   * 严格判断 hostname 是否属于指定主域名及其子域（*.domain）。
   * 规则：host 等于主域，或以「.主域」结尾；避免 evil-zhaopin.com 这类
   * 仅后缀相同、但并非该主域子域的伪装域名被误判。
   * @param {string} host 主机名（小写）
   * @param {string} domain 主域名，如 zhaopin.com
   * @returns {boolean} 是否命中
   */
  function isHostOfDomain(host, domain) {
    var h = String(host == null ? '' : host).toLowerCase().replace(/^\.+|\.+$/g, '');
    var d = String(domain == null ? '' : domain).toLowerCase().replace(/^\.+|\.+$/g, '');
    return h === d || h.slice(-(d.length + 1)) === '.' + d;
  }

  /**
   * 按当前站点选择适配层，严格按主域名边界匹配：
   * - *.zhaopin.com（含 zhaopin.com 本身）→ 智联
   * - *.liepin.com（含 liepin.com 本身）→ 猎聘
   * - *.zhipin.com（含 zhipin.com 本身）→ BOSS
   * - 其它域名 / Node 无 location 的环境 → 默认 BOSS 分支（不误判为其它平台）。
   */
  function detectPlatform() {
    var host = '';
    try {
      host = (typeof location !== 'undefined' && location && location.hostname)
        ? String(location.hostname) : '';
    } catch (err) {
      host = '';
    }
    // 优先用注入的 platformApi 做同样的严格主域匹配；缺失时用本地 isHostOfDomain。
    if (platformApi && typeof platformApi.normalizePlatform === 'function' &&
        typeof platformApi.platformFromUrl === 'function') {
      var key = platformApi.platformFromUrl(host);
      return PLATFORM_ADAPTERS[platformApi.normalizePlatform(key)] || PLATFORM_ADAPTERS.boss;
    }
    if (isHostOfDomain(host, 'zhaopin.com')) {
      return PLATFORM_ADAPTERS.zhaopin;
    }
    if (isHostOfDomain(host, 'liepin.com')) {
      return PLATFORM_ADAPTERS.liepin;
    }
    return PLATFORM_ADAPTERS.boss;
  }

  // 平台对象是后续所有选择器与消息通道的基础；极端降级环境下也回退到 BOSS 适配层，
  // 避免 platform 为空时读取 .id / .cardSelectors 抛错并显示在扩展错误页。
  var platform = detectPlatform() || PLATFORM_ADAPTERS.boss;
  /** 稳定平台标识（boss / zhaopin / liepin），供 storage 分桶与消息通道使用。 */
  var PLATFORM_ID = (platform && platform.id) || 'boss';
  var CARD_SELECTORS = platform.cardSelectors;
  var FIELD_SELECTORS = platform.fieldSelectors;
  var JOBID_ATTRS = platform.jobIdAttrs;

  /**
   * 是否是可显示「屏蔽公司 / 屏蔽岗位」悬浮按钮的招聘页面。
   * 规则（按平台）：
   * - BOSS：路径以 /web/geek/jobs 或 /web/geek/recommend 开头；
   * - 智联：路径以 /jobs 开头，或路径段数 >= 2（如 /beijing/gaoxingnengjisuangongchengshi/）；
   * - 猎聘：路径以 /zhaopin/ 开头，或城市页 /city-xxx/zhaopin/、常见搜索页 /xxx/zhaopin/。
   * 轻量 DOM / Node 测试环境可能没有 location.pathname：此时无法判定路径，
   * 保持 fail-open（由后续的卡片识别决定是否注入按钮），与 detectPlatform 的降级策略一致。
   * @returns {boolean} 是否为招聘页路径
   */
  function isRecruitPage() {
    var pathname = '';
    try {
      pathname = (typeof location !== 'undefined' && location && location.pathname)
        ? String(location.pathname) : '';
    } catch (err) {
      pathname = '';
    }
    if (!pathname) {
      return true; // 无路径信息时降级为「由卡片识别决定」
    }
    var path = pathname.toLowerCase().replace(/\/+$/, '');
    if (PLATFORM_ID === 'boss') {
      return path.indexOf('/web/geek/jobs') === 0 || path.indexOf('/web/geek/recommend') === 0;
    }
    if (PLATFORM_ID === 'liepin') {
      // /zhaopin/xxx、/city-xxx/zhaopin/、/xxx/zhaopin/ 等招聘列表路径；
      // 详情页 /job/<id>.shtml、/a/<id>.shtml 不算列表页。
      if (path.indexOf('/job/') === 0 || path.indexOf('/a/') === 0) {
        return false;
      }
      return path.indexOf('/zhaopin') !== -1;
    }
    // 智联详情/公司页不属于招聘列表页，显式排除（与 manifest exclude_matches 一致）。
    if (path.indexOf('/jobdetail/') === 0 || path.indexOf('/companydetail/') === 0) {
      return false;
    }
    // 智联：/jobs 前缀，或至少两段路径（/xxx/xxx）。
    if (path.indexOf('/jobs') === 0) {
      return true;
    }
    var segments = path.split('/').filter(Boolean);
    return segments.length >= 2;
  }

  /** 当前页面是否为招聘页路径（结果稳定，初始化时计算一次）。 */
  var RECRUIT_PAGE = isRecruitPage();

  /**
   * 明确带单位的数值薪资片段正则。
   * 配合 salary.js 的 normalizeSalaryText 使用：全角、各种连接号、大小写 K、空格均已被规范化；
   * 保留原始字符类是为了让 isValidCard 直接检测未规范化的卡片文本。
   * 只匹配带 k/万/元 单位的数值，避免把「经验不限」「3-5年经验」误当作薪资。
   */
  var SALARY_NUM_RE = /(\d+(?:\.\d+)?(?:[kK万])?\s*[-~～〜﹣－—–−﹘至到]\s*\d+(?:\.\d+)?\s*[kK万])|(\d+(?:\.\d+)?\s*[kK万]\s*(?:以下|以上|起))|(\d+(?:\.\d+)?\s*元\s*\/\s*(?:月|天|日))|(\d+(?:\.\d+)?\s*[kK万])/;
  /** 真正的非数值薪资写法；不再用「不限」，否则「经验不限」会被误识别为薪资。 */
  var SALARY_TEXT_RE = /(面议|面谈|不详|保密)/;

  /** 当前内存中的数据快照。 */
  var state = storageApi.createDefaultData();
  /**
   * 真实配置是否已从 storage 就绪。
   * 就绪前即时首扫只注入按钮、不套用默认阈值隐藏卡片，
   * 避免「先按默认 5K 隐藏、再按用户配置恢复」的可见闪烁。
   */
  var configReady = false;
  /** 已处理过的卡片集合。 */
  var knownCards = new Set();
  /** 卡片信息缓存，避免每次过滤都重新解析 DOM。 */
  var cardInfoCache = new WeakMap();
  var scanTimer = null;
  var toastTimer = null;
  var unsubscribeStorage = null;
  /** 诊断快照：当前已知卡片的扫描与过滤统计，供 Popup 自查与中性 console 输出。 */
  var diagnostics = {
    scanned: 0,
    hiddenBySalary: 0,
    hiddenByBlacklist: 0,
    hiddenByKeyword: 0,
    hiddenByAgency: 0,
    salaryUnrecognized: 0
  };
  var lastDiagnosticKey = '';

  /**
   * 运行时样式自愈。
   *
   * 背景：BOSS 从首页/推荐页通过站内路由跳到职位列表页时，站点会替换 <head> 或大段 DOM，
   * manifest 注入的 content.css 可能随之被移除，按钮退化成浏览器默认样式（截图中的灰框按钮）。
   * 刷新页面会重新注入样式，但这不是用户可接受的解决方式。
   *
   * 方案：content.js 自己维护一份带固定 id 的 <style>，并挂在 documentElement 上的全局
   * MutationObserver 监测「样式节点被删 / <head> 被整体替换」。一旦发现缺失立即重建；
   * 完整样式内嵌于本文件并与 content.css 保持逐字一致，不使用任何网络/资源读取 API。
   */
  var RUNTIME_STYLE_ID = 'jk-runtime-style';
  var runtimeStyleEl = null;
  var globalObserver = null;

  /**
   * 完整运行时样式：内容逐字复制自 src/content/content.css，由
   * tests/spa-navigation.test.js 断言两者完全一致，避免手动同步遗漏。
   * 内嵌而非 fetch：项目红线禁止任何网络/资源读取 API。
   */
  var RUNTIME_CSS = `/**
 * content script 专属样式，全部以中性的 jk- 前缀作用域化，
 * 不影响页面其它元素，也不向页面暴露扩展意图。
 */

/* 隐藏被过滤的卡片：inline display:none + 该 class 双重保险，避免页面样式覆盖。 */
.jk-hidden-card {
  display: none !important;
}

/* 悬浮操作区（图标 + 文字横排）：默认透明且不可点击，鼠标进入卡片后淡入。
 * 定位在卡片右侧中部（top:50% + translateY(-50%) 垂直居中），避开右上角薪资区；
 * 两个操作项同一行水平排列，flex-wrap:nowrap 保证任何状态下都不换行。
 * 入场动画沿用 translateX 位移，避免覆盖垂直居中的 translateY。 */
.jk-actions {
  position: absolute;
  top: 50%;
  right: 6px;
  z-index: 10000;
  display: flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  opacity: 0;
  transform: translate(4px, -50%);
  pointer-events: none;
  transition: opacity 0.16s ease, transform 0.16s ease;
}

[data-jk-card]:hover > .jk-actions,
[data-jk-card]:focus-within > .jk-actions {
  opacity: 1;
  transform: translate(0, -50%);
  pointer-events: auto;
}

/* 按钮视觉贴近 BOSS 轻量风格：白底、蓝字、细边框、轻阴影。
 * inline-flex + align-items:center 让图标与文字同一行垂直居中对齐；
 * white-space:nowrap + flex-shrink:0 保证文案与图标在各状态下都不换行、不被压缩。 */
.jk-action-btn {
  appearance: none;
  -webkit-appearance: none;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
  margin: 0;
  padding: 6px 9px;
  border: 1px solid #d9e2f2;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.97);
  color: #2563eb;
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.2;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.14);
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
}

/* 图标用内联 SVG（data URI）+ mask，颜色取 currentColor：
 * 默认态跟随蓝/红文字，hover 态随文字转白，各状态下图标与文字配色始终一致；
 * 不引入任何外部请求；两个动作各用一枚语义图标，风格与尺寸统一。 */
.jk-action-btn::before {
  content: '';
  display: inline-block;
  flex: 0 0 auto;
  width: 13px;
  height: 13px;
  background-color: currentColor;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  -webkit-mask-position: center;
  mask-position: center;
  -webkit-mask-size: contain;
  mask-size: contain;
}

/* 公司：建筑轮廓。 */
.jk-action-btn[data-jk-action="company"]::before {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='4' y='3' width='16' height='18' rx='1'/%3E%3Cpath d='M9 7h1M14 7h1M9 11h1M14 11h1M9 15h1M14 15h1M10 21v-3h4v3'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='4' y='3' width='16' height='18' rx='1'/%3E%3Cpath d='M9 7h1M14 7h1M9 11h1M14 11h1M9 15h1M14 15h1M10 21v-3h4v3'/%3E%3C/svg%3E");
}

/* 岗位：文档轮廓。 */
.jk-action-btn[data-jk-action="job"]::before {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 3h8l4 4v14H6z'/%3E%3Cpath d='M14 3v4h4M9 12h6M9 16h6'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 3h8l4 4v14H6z'/%3E%3Cpath d='M14 3v4h4M9 12h6M9 16h6'/%3E%3C/svg%3E");
}

.jk-action-btn:hover {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
  box-shadow: 0 4px 12px rgba(37, 99, 235, 0.32);
}

.jk-action-btn:active {
  transform: translateY(1px);
}

.jk-action-btn-danger {
  color: #dc2626;
  border-color: #f3d1d1;
}

.jk-action-btn-danger:hover {
  background: #dc2626;
  border-color: #dc2626;
  color: #ffffff;
  box-shadow: 0 4px 12px rgba(220, 38, 38, 0.3);
}

/* 操作成功提示 */
.jk-toast {
  position: fixed;
  top: 24px;
  left: 50%;
  z-index: 10000;
  display: none;
  max-width: 80vw;
  padding: 10px 16px;
  transform: translateX(-50%);
  border-radius: 8px;
  background: rgba(17, 24, 39, 0.94);
  color: #ffffff;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 13px;
  line-height: 1.5;
  text-align: center;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.22);
  pointer-events: none;
}
`;

  /**
   * DOM 标记中性化说明：注入页面的标记统一改用中性前缀 jk-，不再出现暴露意图的字样。
   * 下表记录新旧标记的语义对应（读写顺序未变，便于回归核对；旧前缀不再写出，避免残留指纹串）：
   *   data-jk-card          = 旧「已处理卡片」标记：已注入按钮的卡片
   *   data-jk-hidden        = 旧「已标记隐藏」标记：本插件隐藏的卡片（恢复只针对此标记）
   *   data-jk-reason        = 旧「隐藏原因」标记：salary / company / job / keyword
   *   data-jk-prev-display  = 旧「隐藏前 display」标记：保存隐藏前的 inline display
   *   data-jk-ui            = 旧「本插件 UI」标记：识别卡片时跳过
   *   data-jk-action        = 旧「动作」标记：悬浮按钮 company / job
   *   .jk-actions / .jk-action-btn / .jk-action-btn-danger /
   *   .jk-hidden-card / .jk-toast = 旧的同名样式类与 toast id
   * 注意：globalThis.BossFilterCore 是 MV3 content script 隔离世界内的全局，
   * 页面 JS 默认访问不到，不属于页面可见指纹，故保持不变。
   */

  /**
   * 清理文本：合并空白并去首尾空格。
   * @param {*} value 原始文本
   * @returns {string} 干净文本
   */
  function cleanText(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  }

  /**
   * 字段节点是否包含有效短文本。
   * @param {Element} el 候选节点
   * @returns {boolean} 是否有效
   */
  function isValidField(el) {
    if (!el || el === document.body || el.nodeType !== 1) {
      return false;
    }
    var text = cleanText(el.textContent);
    return text.length > 0 && text.length < 120;
  }

  /**
   * 按选择器列表取第一个有效节点。
   * @param {Element} root 根节点
   * @param {string[]} selectors 选择器列表
   * @returns {Element|null} 命中的节点
   */
  function findFirst(root, selectors) {
    for (var i = 0; i < selectors.length; i += 1) {
      var el = null;
      try {
        el = root.querySelector(selectors[i]);
      } catch (err) {
        continue; // 某些老版本浏览器可能不支持个别选择器
      }
      if (isValidField(el)) {
        return el;
      }
    }
    return null;
  }

  /**
   * 节点是否落在「非职位列表」作用域内（如智联右侧 .job-detail-panel 详情面板）。
   * 详情面板同样含职位名与薪资文本，若当作卡片会注入按钮并执行过滤，属于错误路径。
   * 未配置 excludeScopeSelector 的平台（BOSS）一律放行，行为零变化。
   * @param {Element} el 候选节点
   * @returns {boolean} 是否位于被排除的作用域内
   */
  function isInExcludedScope(el) {
    if (!platform.excludeScopeSelector || !el || typeof el.closest !== 'function') {
      return false;
    }
    try {
      return Boolean(el.closest(platform.excludeScopeSelector));
    } catch (err) {
      return false; // 选择器异常时 fail-open，不误排除真实卡片
    }
  }

  /**
   * 节点是否位于职位列表容器内。页面存在 listScope 容器时才启用强约束，
   * 容器尚未渲染（首屏 / 旧版页面）时回退为不约束，避免整页漏识别。
   * @param {Element} el 候选节点
   * @returns {boolean} 是否需要按列表作用域限定
   */
  function isListScopeActive() {
    if (!platform.listScopeSelector || typeof document.querySelector !== 'function') {
      return false;
    }
    try {
      return Boolean(document.querySelector(platform.listScopeSelector));
    } catch (err) {
      return false;
    }
  }

  function isInListScope(el) {
    if (!platform.listScopeSelector || !el || typeof el.closest !== 'function') {
      return true;
    }
    try {
      return Boolean(el.closest(platform.listScopeSelector));
    } catch (err) {
      return true; // 选择器异常时 fail-open
    }
  }

  /**
   * 判断节点是否像一张职位卡片。
   * @param {Element} el 候选节点
   * @returns {boolean} 是否像卡片
   */
  function isValidCard(el) {
    if (!el || el.nodeType !== 1 || el === document.body || el === document.documentElement) {
      return false;
    }
    if (el.hasAttribute('data-jk-ui')) {
      return false;
    }
    // 平台作用域约束：详情面板硬排除；列表容器存在时只认容器内的卡片。
    if (isInExcludedScope(el)) {
      return false;
    }
    if (isListScopeActive() && !isInListScope(el)) {
      return false;
    }
    var text = cleanText(el.textContent);
    if (!text || text.length > 5000) {
      return false;
    }
    // 薪资数字可能是 PUA 加密码点，先解码再判断是否像薪资卡片，避免真实卡片被漏识别。
    text = decodeFontText(text);
    return SALARY_NUM_RE.test(text) || SALARY_TEXT_RE.test(text) || Boolean(el.querySelector('[class*="salary"]'));
  }

  /**
   * 多选择器 + 外层优先识别当前文档中的职位卡片。
   * @param {Document|Element} root 扫描根节点
   * @returns {Element[]} 卡片列表
   */
  function discoverCards(root) {
    for (var i = 0; i < CARD_SELECTORS.length; i += 1) {
      var nodes = [];
      try {
        nodes = Array.prototype.slice.call(root.querySelectorAll(CARD_SELECTORS[i]));
      } catch (err) {
        continue;
      }
      var valid = nodes.filter(isValidCard);
      if (valid.length > 0) {
        // 若选择器同时命中外层卡片和内层装饰节点，只保留最外层。
        var outermost = valid.filter(function (node) {
          return !valid.some(function (other) {
            return other !== node && other.contains(node);
          });
        });
        return Array.from(new Set(outermost));
      }
    }
    return findCardsFallback(root);
  }

  /**
   * 兜底发现策略：从薪资节点或职位详情链接向上寻找同时含薪资的容器。
   * @param {Document|Element} root 扫描根节点
   * @returns {Element[]} 卡片列表
   */
  function findCardsFallback(root) {
    var seeds = [];
    try {
      seeds = Array.prototype.slice.call(root.querySelectorAll(platform.fallbackSeedSelector));
    } catch (err) {
      return [];
    }
    var found = new Set();
    seeds.forEach(function (seed) {
      var node = seed;
      for (var depth = 0; depth < 6 && node && node !== document.body; depth += 1) {
        node = node.parentElement;
        if (!node) {
          break;
        }
        if (!isValidCard(node)) {
          continue;
        }
        // 含多个薪资节点的通常是整个列表容器，跳过。
        if (node.querySelectorAll('[class*="salary"]').length > 1) {
          continue;
        }
        found.add(node);
        break;
      }
    });
    return Array.from(found);
  }

  /**
   * 从卡片中提取 jobId：优先数据属性，其次详情链接，最后交给组合键回退。
   * @param {Element} card 卡片节点
   * @returns {string} jobId 或空串
   */
  function findJobId(card) {
    var i;
    for (i = 0; i < JOBID_ATTRS.length; i += 1) {
      var value = card.getAttribute(JOBID_ATTRS[i]);
      if (value && value.trim()) {
        return value.trim();
      }
    }
    for (i = 0; i < 4; i += 1) {
      var node = card.querySelector('[' + JOBID_ATTRS[i] + ']');
      if (node) {
        var inner = node.getAttribute(JOBID_ATTRS[i]);
        if (inner && inner.trim()) {
          return inner.trim();
        }
      }
    }
    var links = card.querySelectorAll(platform.detailLinkSelector);
    for (i = 0; i < links.length; i += 1) {
      var href = links[i].getAttribute('href') || '';
      var match = href.match(platform.detailIdPattern);
      if (match) {
        return match[1].replace(/\.html?$/i, '');
      }
      match = href.match(platform.queryIdPattern);
      if (match) {
        return match[1];
      }
    }
    return '';
  }

  /**
   * 从文本中提取「明确带单位」的数值薪资片段。
   * 复用 salary.js 的规范化逻辑，使 16-21K / 16~21K / 16～21K / 16至21K /
   * 16K-21K / 16-21K/月 / 16-21K·13薪 / 1.5-2万 / 3K以下 等写法统一命中。
   * 非数值写法（面议/不限/经验不限等）一律返回空串，交由过滤层 fail-open 放行。
   * @param {string} text 原始文本
   * @returns {string} 规范化后的薪资片段，找不到时为空串
   */
  function extractNumericSalaryText(text) {
    var normalized = salaryApi.normalizeSalaryText(text);
    var match = normalized.match(SALARY_NUM_RE);
    return match ? match[0] : '';
  }

  /**
   * 提取并复核薪资文本：只有 salary.js 明确解析出数值（非面议/无限）时才采纳。
   * @param {string} text 原始文本（薪资节点或整张卡片）
   * @returns {string} 可安全用于过滤的薪资文本，无法识别时为空串
   */
  function parseExplicitSalary(text) {
    var fragment = extractNumericSalaryText(text);
    if (!fragment) {
      return '';
    }
    var info = salaryApi.parseSalaryInfo(fragment);
    if (info.isNegotiable || !Number.isFinite(info.lowerK)) {
      return '';
    }
    return fragment;
  }

  /**
   * 从薪资节点提取明确写着「面议」的展示文本，供「面议过滤」开关使用。
   * 只检查薪资节点，不扫描整张卡片，避免把「经验不限」等非薪资文案误当面议。
   * @param {string} text 薪资节点原始文本（已解码 PUA）
   * @returns {string} 面议文本；不是面议时为空串
   */
  function parseNegotiableSalary(text) {
    if (typeof salaryApi.isNegotiableSalaryText !== 'function') {
      return '';
    }
    var raw = cleanText(text);
    return raw && salaryApi.isNegotiableSalaryText(raw) ? raw : '';
  }

  /**
   * 卡片内是否带有平台声明的「代招」标签。
   * 只在适配层显式声明 agencyLabelText 的平台启用（目前仅智联），且只认完整的
   * 标签文本，不把标题里出现「代招」两个字当成标签。岗位名 / 公司名等字段节点
   * 本身即使恰好叫「代招」也不计入，但会继续检查它们的子节点，兼容标签嵌在
   * 信息行里的结构。
   * @param {Element} card 卡片节点
   * @returns {boolean} 是否带代招标签
   */
  function hasAgencyLabel(card) {
    var label = platform.agencyLabelText;
    var imageMarkers = platform.agencyLabelImageMarkers || [];
    if ((!label && !imageMarkers.length) || !card || !card.children) {
      return false;
    }
    // 地点信息行有可能就是承载「代招」标签的节点，因此不排除 location；
    // 薪资、岗位名、公司名本身恰好叫「代招」时不能当成标签。
    var excluded = [];
    ['salary', 'title', 'company'].forEach(function (key) {
      var node = findFirst(card, FIELD_SELECTORS[key] || []);
      if (node) {
        excluded.push(node);
      }
    });
    function isAgencyImage(node) {
      if (!imageMarkers.length || String(node.tagName || '').toUpperCase() !== 'IMG') {
        return false;
      }
      var src = [
        node.getAttribute('src'),
        node.getAttribute('data-src'),
        node.getAttribute('srcset'),
        node.src
      ].join(' ').toLowerCase();
      return imageMarkers.some(function (marker) {
        return src.indexOf(String(marker).toLowerCase()) !== -1;
      });
    }
    var found = false;
    function walk(node) {
      if (found || !node || node.nodeType !== 1) {
        return;
      }
      if (isAgencyImage(node)) {
        found = true;
        return;
      }
      if (label && excluded.indexOf(node) === -1 && cleanText(node.textContent) === label) {
        found = true;
        return;
      }
      var children = node.children || [];
      for (var i = 0; i < children.length; i += 1) {
        walk(children[i]);
        if (found) {
          return;
        }
      }
    }
    walk(card);
    return found;
  }

  /**
   * 解析卡片中的结构化信息（带 WeakMap 缓存）。
   * @param {Element} card 卡片节点
   * @returns {{jobId: string, company: string, title: string, location: string, salaryText: string}}
   */
  function getCardInfo(card) {
    if (cardInfoCache.has(card)) {
      return cardInfoCache.get(card);
    }
    var salaryNode = findFirst(card, FIELD_SELECTORS.salary);
    var titleNode = findFirst(card, FIELD_SELECTORS.title);
    var companyNode = findFirst(card, FIELD_SELECTORS.company);
    var locationNode = findFirst(card, FIELD_SELECTORS.location);

    // 优先从专门的薪资节点提取，其次回退整张卡片文本；数值薪资只接受明确片段，
    // 「面议」则只在薪资节点上单独保留，供可选的「面议过滤」判断。
    // 不再从整卡片文本提取「不限/面议」，也不再把任意 span 文本当作薪资，
    // 避免「经验不限」「3-5年经验」被误判为薪资而触发隐藏。
    // 关键：先解码 PUA 字体字符，再交给薪资解析，否则加密码点无法命中 SALARY_NUM_RE，
    // 会走到 fail-open 全放行，导致薪资过滤在真实页面失效；新屏蔽记录也会存成乱码。
    var salaryText = salaryNode ? parseExplicitSalary(decodeFontText(salaryNode.textContent)) : '';
    // 面议没有数值，parseExplicitSalary 会返回空串；这里单独保留薪资节点里的
    // 「面议」原文，供「面议过滤」开关判断，同时不改变原有的数值下限过滤口径。
    if (!salaryText && salaryNode) {
      salaryText = parseNegotiableSalary(decodeFontText(salaryNode.textContent));
    }
    if (!salaryText) {
      salaryText = parseExplicitSalary(decodeFontText(card.textContent));
    }
    // 岗位名 / 公司名 / 地点同样先解码，避免薪资 PUA 混进标题后落库成乱码；对明文是 no-op。
    var titleRaw = titleNode ? cleanText(decodeFontText(titleNode.textContent)) : '';
    var companyRaw = companyNode ? cleanText(decodeFontText(companyNode.textContent)) : '';
    var locationRaw = locationNode ? cleanText(decodeFontText(locationNode.textContent)) : '';

    // 字段拆分：真实卡片结构下 title 常吞进薪资；公司名已从平台专属节点提取，
    // 因此 normalizeJobFields 只会从 title 剥薪资、把地点文本副本补进空的 location，
    // 绝不会再清空传入的非空 company。core.fields 缺失时降级为原样返回，不中断过滤。
    var fields = fieldsApi && typeof fieldsApi.normalizeJobFields === 'function'
      ? fieldsApi.normalizeJobFields({
          title: titleRaw,
          company: companyRaw,
          location: locationRaw,
          salaryText: salaryText
        })
      : { title: titleRaw, company: companyRaw, location: locationRaw, salaryText: salaryText };

    var title = fields.title;
    var company = fields.company;
    var location = fields.location;
    // salaryText 仍优先用薪资节点/卡片解析出的结果；仅当其为空时采纳从 title 拆出的片段。
    // 拆出片段统一再过一次 parseExplicitSalary，保持小写口径与「只认明确数值」的过滤策略一致。
    if (!salaryText && fields.salaryText) {
      salaryText = parseExplicitSalary(fields.salaryText) || fields.salaryText;
    }

    // 地点节点可能把真公司名也包含进来（例如 .job-info），去掉后作为组合键的一部分。
    // 若 company 本身就是地点文本（选择器抓错或历史脏数据），不得用它去裁剪 location，
    // 否则 location 会被整段清空——这也是「地点列显示 —」的连带根因。
    var companyIsLocation = fieldsApi && typeof fieldsApi.isLikelyLocationText === 'function'
      ? fieldsApi.isLikelyLocationText(company)
      : false;
    if (company && !companyIsLocation && location.indexOf(company) !== -1) {
      location = location.split(company).join('');
    }
    location = cleanText(location.replace(/^[·•|/、\-\s]+|[·•|/、\-\s]+$/g, ''));

    var info = {
      jobId: findJobId(card),
      company: company,
      title: title,
      location: location,
      salaryText: salaryText,
      // 平台标识随职位信息一起流转：屏蔽落库时写入对应平台桶，Popup 消息通道也复用它。
      platform: PLATFORM_ID
    };
    cardInfoCache.set(card, info);
    return info;
  }

  /**
   * 取得样式注入宿主：<head> 不可用时回退 documentElement。
   * @returns {Element|null} 宿主节点
   */
  function styleHost() {
    return (document.head && document.head.nodeType === 1) ? document.head : document.documentElement;
  }

  /**
   * 写入（或重建）运行时样式节点，幂等。
   * 用 isConnected 判断节点是否仍属于文档：<head> 被整体替换时旧节点会失联，必须重建。
   * @param {string} text 样式文本
   */
  function writeRuntimeStyle(text) {
    if (!text || !document || typeof document.createElement !== 'function') {
      return;
    }
    var host = styleHost();
    if (!host || typeof host.appendChild !== 'function') {
      return;
    }
    var style = runtimeStyleEl;
    // <head> 被整体替换后，旧节点 isConnected 变 false；此时按 id 重新找回或直接新建。
    if (style && style.isConnected === false) {
      style = typeof document.getElementById === 'function'
        ? document.getElementById(RUNTIME_STYLE_ID)
        : null;
      if (style && style.isConnected === false) {
        style = null;
      }
    }
    if (!style && typeof document.getElementById === 'function') {
      style = document.getElementById(RUNTIME_STYLE_ID);
    }
    if (!style) {
      style = document.createElement('style');
      style.id = RUNTIME_STYLE_ID;
      if (typeof style.setAttribute === 'function') {
        style.setAttribute('data-jk-ui', '1');
      }
      host.appendChild(style);
      runtimeStyleEl = style;
    }
    if (style.textContent !== text) {
      style.textContent = text;
    }
  }

  /**
   * 确保运行时样式存在。样式文本已内嵌，直接写入即可，重复调用幂等。
   */
  function ensureRuntimeStyle() {
    writeRuntimeStyle(RUNTIME_CSS);
  }

  /**
   * 判断节点增删是否与职位卡片或列表容器相关，用于过滤高频无关 DOM 变动。
   * @param {Node} node 增删节点
   * @param {string} cardSelector 卡片选择器合集
   * @returns {boolean} 是否需要重扫
   */
  function isCardRelatedNode(node, cardSelector) {
    if (!node || node.nodeType !== 1) {
      return false;
    }
    if (node.id === RUNTIME_STYLE_ID) {
      return false;
    }
    try {
      if (node.matches && node.matches(cardSelector)) {
        return true;
      }
      if (node.querySelector && node.querySelector(cardSelector)) {
        return true;
      }
      if (node.matches && node.matches('head,body,' + platform.containerSelectors.join(','))) {
        return true;
      }
    } catch (err) {
      return false;
    }
    return false;
  }

  /**
   * 若卡片本身是 static 定位，改为 relative，以便悬浮按钮绝对定位在卡片内。
   * 只设置 inline style，不改页面 class，尽量不破坏原布局。
   * 方案 B：操作区改到卡片右侧中部，仍依赖 relative 作为定位基准。
   * @param {Element} card 卡片节点
   */
  function ensureCardPosition(card) {
    try {
      if (window.getComputedStyle(card).position === 'static') {
        card.style.setProperty('position', 'relative');
      }
    } catch (err) {
      // 计算样式不可用时忽略，按钮仍可显示在卡片右上角附近
    }
  }

  /**
   * 向卡片注入两个悬浮操作按钮（仅一次）。
   * @param {Element} card 卡片节点
   */
  function injectActions(card) {
    var alreadyInjected = Array.prototype.some.call(card.children, function (child) {
      return child && child.classList && child.classList.contains('jk-actions');
    });
    if (alreadyInjected) {
      return;
    }

    var box = document.createElement('div');
    box.className = 'jk-actions';
    box.setAttribute('data-jk-ui', '1');

    var companyBtn = document.createElement('button');
    companyBtn.type = 'button';
    companyBtn.className = 'jk-action-btn';
    companyBtn.setAttribute('data-jk-action', 'company');
    companyBtn.textContent = '屏蔽公司';
    companyBtn.title = '隐藏该公司的所有职位';

    var jobBtn = document.createElement('button');
    jobBtn.type = 'button';
    jobBtn.className = 'jk-action-btn jk-action-btn-danger';
    jobBtn.setAttribute('data-jk-action', 'job');
    jobBtn.textContent = '屏蔽岗位';
    jobBtn.title = '仅隐藏当前职位';

    box.appendChild(companyBtn);
    box.appendChild(jobBtn);
    card.appendChild(box);
  }

  /**
   * 隐藏卡片，并记录隐藏前的 display 以便正确恢复。
   * @param {Element} card 卡片节点
   * @param {string} reason 隐藏原因：salary / company / job / keyword / agency
   */
  function hideCard(card, reason) {
    if (card.getAttribute('data-jk-hidden') !== '1') {
      card.setAttribute('data-jk-prev-display', card.style.display || '');
    }
    card.setAttribute('data-jk-hidden', '1');
    card.setAttribute('data-jk-reason', reason || 'salary');
    card.style.display = 'none';
    card.classList.add('jk-hidden-card');
  }

  /**
   * 恢复卡片显示。只恢复由本插件隐藏的卡片，避免影响页面自身隐藏的元素。
   * @param {Element} card 卡片节点
   */
  function showCard(card) {
    if (card.getAttribute('data-jk-hidden') !== '1') {
      return;
    }
    card.style.display = card.getAttribute('data-jk-prev-display') || '';
    card.removeAttribute('data-jk-prev-display');
    card.removeAttribute('data-jk-hidden');
    card.removeAttribute('data-jk-reason');
    card.classList.remove('jk-hidden-card');
  }

  /**
   * 汇总当前已知卡片的过滤诊断数据（只统计仍连接在文档中的卡片）。
   * hiddenByBlacklist 只统计 company / job；keyword 与 agency 分别单独计数。
   * @returns {{scanned: number, hiddenBySalary: number, hiddenByBlacklist: number, hiddenByKeyword: number, hiddenByAgency: number, salaryUnrecognized: number}} 快照
   */
  function collectDiagnostics() {
    var snapshot = {
      scanned: 0,
      hiddenBySalary: 0,
      hiddenByBlacklist: 0,
      hiddenByKeyword: 0,
      hiddenByAgency: 0,
      salaryUnrecognized: 0
    };
    knownCards.forEach(function (card) {
      if (!card.isConnected) {
        return;
      }
      snapshot.scanned += 1;
      if (card.getAttribute('data-jk-hidden') === '1') {
        var reason = card.getAttribute('data-jk-reason');
        if (reason === 'salary') {
          snapshot.hiddenBySalary += 1;
        } else if (reason === 'keyword') {
          snapshot.hiddenByKeyword += 1;
        } else if (reason === 'agency') {
          snapshot.hiddenByAgency += 1;
        } else {
          snapshot.hiddenByBlacklist += 1;
        }
      }
      var info = cardInfoCache.get(card);
      if (!info || !info.salaryText) {
        snapshot.salaryUnrecognized += 1;
      }
    });
    return snapshot;
  }

  /**
   * 发布诊断快照：仅在数值变化时输出一条中性日志，避免滚动加载时刷屏。
   * 日志可用浏览器 DevTools 的 Console 面板以 [jk] scan 关键字过滤查看。
   */
  function publishDiagnostics() {
    diagnostics = collectDiagnostics();
    var key = [diagnostics.scanned, diagnostics.hiddenBySalary,
      diagnostics.hiddenByBlacklist, diagnostics.hiddenByKeyword,
      diagnostics.hiddenByAgency, diagnostics.salaryUnrecognized].join('/');
    if (key === lastDiagnosticKey) {
      return;
    }
    lastDiagnosticKey = key;
    console.info('[jk] scan: scanned=' + diagnostics.scanned +
      ', hiddenSalary=' + diagnostics.hiddenBySalary +
      ', hiddenBlacklist=' + diagnostics.hiddenByBlacklist +
      ', hiddenKeyword=' + diagnostics.hiddenByKeyword +
      ', hiddenAgency=' + diagnostics.hiddenByAgency +
      ', salaryUnrecognized=' + diagnostics.salaryUnrecognized);
  }

  /**
   * 对单张卡片执行过滤判断。
   * @param {Element} card 卡片节点
   */
  function applyCardFilter(card) {
    // 配置尚未就绪：首扫已完成按钮注入，但不能用默认阈值误隐藏卡片，
    // 等 reloadStateAndApply() 写入真实配置后再统一套用规则。
    if (!configReady) {
      showCard(card);
      return;
    }
    var info = getCardInfo(card);
    if (!state.settings.enabled) {
      // 总开关关闭时暂停全部过滤（含黑名单），并在 Popup 中明确说明。
      showCard(card);
      return;
    }
    var blocked = blacklistApi.checkCardBlocked(info, {
      companyBlacklist: state.companies,
      jobBlacklist: state.jobs
    });
    if (blocked.blocked) {
      hideCard(card, blocked.reason);
      return;
    }
    // 关键字过滤在黑名单之后、薪资之前：命中即隐藏并记录 keyword 原因。
    // info.title 已由 getCardInfo 完成 decodeFontText + 字段拆分，是明文；
    // 总开关关闭时上面的 showCard + return 已覆盖，关键词规则自然一并暂停。
    var hit = blacklistApi.containsAnyKeyword(info.title, state.keywords);
    if (hit) {
      hideCard(card, 'keyword');
      return;
    }
    // 面议过滤是独立于薪资下限的开关：只隐藏明确写着「面议」的岗位，
    // 不改变 shouldHideBySalary 的判断，也不把「不限」等文本扩大成面议。
    if (state.settings.hideNegotiable === true &&
        typeof salaryApi.isNegotiableSalaryText === 'function' &&
        salaryApi.isNegotiableSalaryText(info.salaryText)) {
      hideCard(card, 'salary');
      return;
    }
    // 代招过滤只在智联适配层声明 agencyLabelText 时生效；关闭时完全不参与判断，
    // 后续薪资门槛仍按原规则执行。
    if (state.settings.hideAgency === true && hasAgencyLabel(card)) {
      hideCard(card, 'agency');
      return;
    }
    if (salaryApi.shouldHideBySalary(info.salaryText, state.settings.minSalaryK)) {
      hideCard(card, 'salary');
      return;
    }
    showCard(card);
  }

  /**
   * 对已发现的所有卡片重新执行过滤（配置变化、屏蔽操作后调用）。
   */
  function applyAllFilters() {
    Array.from(knownCards).forEach(function (card) {
      if (!card.isConnected) {
        knownCards.delete(card);
        return;
      }
      applyCardFilter(card);
    });
    publishDiagnostics();
  }

  /**
   * 扫描新增卡片并对全部已知卡片重新过滤。
   */
  function scanAndFilter() {
    // 每次扫描都顺带校验样式：即使浏览器未派发观察者回调，也能在下次卡片变动时恢复。
    ensureRuntimeStyle();
    var cards = discoverCards(document);
    cards.forEach(function (card) {
      if (!knownCards.has(card)) {
        knownCards.add(card);
        card.setAttribute('data-jk-card', '1');
        // 只在招聘页路径且确实识别到职位卡片时注入悬浮按钮；
        // 非招聘页（如智联首页 / 详情页）即便出现形似卡片的节点也不显示屏蔽按钮。
        if (RECRUIT_PAGE) {
          ensureCardPosition(card);
          injectActions(card);
        }
      }
      applyCardFilter(card);
    });
    Array.from(knownCards).forEach(function (card) {
      if (!card.isConnected) {
        knownCards.delete(card);
      }
    });
    publishDiagnostics();
  }

  /**
   * 防抖触发重新扫描（滚动加载、翻页、筛选切换）。
   */
  function scheduleScan() {
    if (scanTimer) {
      return;
    }
    scanTimer = window.setTimeout(function () {
      scanTimer = null;
      scanAndFilter();
    }, 120);
  }

  /**
   * 页面内轻提示。
   * @param {string} message 提示文案
   */
  function showToast(message) {
    var toast = document.getElementById('jk-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'jk-toast';
      toast.className = 'jk-toast';
      toast.setAttribute('data-jk-ui', '1');
      (document.body || document.documentElement).appendChild(toast);
    }
    toast.textContent = message;
    toast.style.display = 'block';
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toast.style.display = 'none';
    }, 2200);
  }

  /**
   * 悬浮按钮点击处理：捕获阶段阻止冒泡，避免触发卡片跳转。
   * @param {Event} event 点击事件
   */
  async function handleActionClick(event) {
    var target = event.target;
    var btn = target && target.nodeType === 1 ? target.closest('.jk-action-btn') : null;
    if (!btn) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    var card = btn.closest('[data-jk-card]');
    if (!card) {
      return;
    }
    var info = getCardInfo(card);
    var action = btn.getAttribute('data-jk-action');

    try {
      if (action === 'company') {
        if (!info.company) {
          showToast('未识别到公司名，无法屏蔽');
          return;
        }
        await storageApi.addCompany(info.company, 'manual', PLATFORM_ID);
        state.companies = await storageApi.getCompanyBlacklist(PLATFORM_ID);
        showToast('已屏蔽公司：' + info.company);
      } else if (action === 'job') {
        // info 由 getCardInfo() 生成，已携带 salaryText；addJob 将其随记录一并落库，供列表与管理页展示。
        // info 已携带平台标识（见 getCardInfo），addJob 会据此写入对应平台桶；
        // 保留两参数调用形式，兼容依赖该字面量的回归测试。
        var entry = await storageApi.addJob(info, 'manual');
        state.jobs = await storageApi.getJobBlacklist(PLATFORM_ID);
        showToast('已屏蔽岗位：' + (entry && entry.key ? entry.key : ''));
      } else {
        return;
      }
      applyAllFilters();
    } catch (err) {
      console.error('[jk] 屏蔽操作失败', err);
      showToast('操作失败：' + (err && err.message ? err.message : '未知错误'));
    }
  }

  /**
   * 重新读取存储并刷新全部卡片。
   */
  async function reloadStateAndApply() {
    try {
      state = await storageApi.getAllData(PLATFORM_ID);
      configReady = true;
      // 只重新套用过滤规则，不重复注入按钮：按钮已在 init() 的即时首扫中完成，
      // 且首次扫描绝不能依赖异步 storage —— 扩展重载后首次读取可能挂起，
      // 若把 scanAndFilter 挂在 await 之后，卡片已渲染但按钮会一直不出现。
      applyAllFilters();
    } catch (err) {
      console.error('[jk] 读取配置失败', err);
    }
  }

  /**
   * 启动全局 MutationObserver：观察 documentElement 的节点增删。
   *
   * 相比旧版「只观察职位列表容器」，全局观察有两个必要原因：
   * 1. 站内路由跳转会整体替换 <head> / 列表容器，旧容器上的观察者会随之失效；
   * 2. 运行时样式节点被移除时必须第一时间重建，否则按钮退化为浏览器默认样式。
   *
   * 仍然只监听 childList，不监听 characterData；回调里先做低成本的样式检查，
   * 再用选择器过滤节点，只有与卡片/列表容器相关的变动才触发防抖重扫。
   */
  function setupObserver() {
    if (typeof MutationObserver === 'undefined') {
      return;
    }
    var target = document.documentElement || document.body;
    if (!target) {
      return;
    }
    var cardSelector = CARD_SELECTORS.join(',');
    globalObserver = new MutationObserver(function (records) {
      // 样式缺失（含 <head> 被整体替换）立即自愈，不等下一次扫描。
      if (!runtimeStyleEl || runtimeStyleEl.isConnected === false ||
          (typeof document.getElementById === 'function' &&
           document.getElementById(RUNTIME_STYLE_ID) !== runtimeStyleEl)) {
        ensureRuntimeStyle();
      }
      for (var i = 0; i < records.length; i += 1) {
        var record = records[i];
        if (record.type !== 'childList') {
          continue;
        }
        var nodes = Array.prototype.slice.call(record.addedNodes)
          .concat(Array.prototype.slice.call(record.removedNodes));
        if (nodes.some(function (node) {
              return isCardRelatedNode(node, cardSelector);
            })) {
          scheduleScan();
          return;
        }
      }
    });
    globalObserver.observe(target, {
      childList: true,
      subtree: true
    });
  }

  /**
   * SPA 路由跳转（pushState / popstate）后主动重扫并校验样式。
   * 只注册事件监听，不改写 history 方法，避免触碰页面脚本行为。
   */
  function watchRouteChanges() {
    if (typeof window.addEventListener !== 'function') {
      return;
    }
    window.addEventListener('popstate', function () {
      ensureRuntimeStyle();
      scheduleScan();
    });
  }

  /**
   * 初始化：样式就位 → 注册事件/观察者 → 即时首扫 → 异步套用配置。
   *
   * 时序要点（重载后首次进入列表页不显示按钮的根因修复）：
   * - document_idle 注入时，window.load 往往已经派发，不能再依赖它做首扫；
   * - chrome.storage 首次读取可能挂起，不能把按钮注入挂在 await 之后；
   * - 因此先用纯 DOM 的即时首扫把按钮装上，再由 storage 回调只重算过滤规则。
   */
  function init() {
    // 必须在注入任何按钮之前就位：站内跳转后样式可能已被移除，先自愈再渲染。
    ensureRuntimeStyle();
    document.addEventListener('click', handleActionClick, true);
    setupObserver();
    watchRouteChanges();

    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
        // 该消息类型仅在扩展内部（隔离世界）流转，不会注入页面 DOM。
        // 保留 BOSS_FILTER_REFRESH 与 popup.js 的 notifyContent 对齐；已移除暴露意图的小写别名。
        if (message && message.type === 'BOSS_FILTER_REFRESH') {
          reloadStateAndApply();
          return false;
        }
        // 平台标识通道：Popup 打开时读取当前标签页所属平台（无需 tabs 权限读取 URL）。
        if (message && message.type === 'BOSS_FILTER_PLATFORM') {
          if (typeof sendResponse === 'function') {
            sendResponse({ ok: true, platform: PLATFORM_ID });
          }
          return false;
        }
        // 诊断数据通道：Popup 打开时读取当前职位页的扫描统计。
        if (message && message.type === 'BOSS_FILTER_STATS') {
          if (typeof sendResponse === 'function') {
            // 平台信息搭便车：Popup 无需新增 tabs 消息/查询即可确认当前平台。
            // hostname 为页面真实主域（ground truth），Popup 据此按主域名判定平台，
            // 不信任可能被误判的平台字符串，避免后缀伪装域名造成错误着色。
            var host = '';
            try {
              host = (typeof location !== 'undefined' && location && location.hostname)
                ? String(location.hostname) : '';
            } catch (err) {
              host = '';
            }
            sendResponse({ ok: true, platform: PLATFORM_ID, hostname: host, stats: collectDiagnostics() });
          }
          return false;
        }
        return false;
      });
    }

    try {
      unsubscribeStorage = storageApi.subscribe(function () {
        reloadStateAndApply();
      });
    } catch (err) {
      console.warn('[jk] 存储变化监听注册失败', err);
    }

    // 即时首扫：只依赖已存在的 DOM，立即发现卡片并注入按钮。
    // 这是「重载后首次进入列表页就必须看到按钮」的关键——绝不能等 storage。
    scanAndFilter();
    // 异步套用真实配置（阈值 / 开关 / 黑名单）；即便读取慢或失败，按钮也已就位。
    reloadStateAndApply();
    // document_idle 注入时 load 事件通常已派发，届时再监听永远不会触发；
    // 只有 load 尚未完成时才需要这个兜底入口。
    if (document.readyState !== 'complete' && typeof window.addEventListener === 'function') {
      window.addEventListener('load', scanAndFilter);
    }

    // 页面卸载时释放观察者与订阅，避免监听器泄漏。
    window.addEventListener('pagehide', function () {
      if (globalObserver) {
        globalObserver.disconnect();
      }
      if (unsubscribeStorage) {
        unsubscribeStorage();
      }
      window.clearTimeout(scanTimer);
      window.clearTimeout(toastTimer);
    });
  }

  init();
})();
