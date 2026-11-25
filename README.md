# 多平台职位过滤清单（MV3 浏览器扩展）

在 BOSS 直聘、智联招聘、猎聘的职位列表页通过 **展示层 DOM 操作** 隐藏低薪职位、已拉黑公司/岗位。
纯前端 Chrome / Edge Manifest V3 扩展，无后端、无构建步骤。

## 支持平台

| 平台 | 适配页面 | 说明 |
| --- | --- | --- |
| BOSS 直聘 | <https://www.zhipin.com/web/geek/jobs?ka=header-jobs> | 原有支持与行为完全保留 |
| 智联招聘 | 推荐页 <https://www.zhaopin.com/jobs/?pageMode=recommend&jl=530&sl=25001%2C35000><br>SEO 城市页 <https://www.zhaopin.com/beijing/gaoxingnengjisuangongchengshi/> | 沿用同一套过滤、黑名单与统计逻辑 |
| 猎聘 | 搜索页 <https://www.liepin.com/zhaopin/><br>城市 SEO 页 <https://www.liepin.com/city-cd/zhaopin/> | 新增支持，数据独立分桶，橙色主题 |

**三个平台的数据完全隔离**：各自拥有独立的公司黑名单、岗位黑名单、关键词黑名单、薪资门槛与总开关。悬浮按钮、Popup、管理页的交互流程一致，但都只显示/维护**当前平台**的数据；平台差异除了内容脚本的卡片与字段识别规则，还体现在存储层的按平台分桶。不联网、不调用任何平台的官方屏蔽接口。

### 平台数据隔离

- **Popup**：在 BOSS 页面打开只显示 BOSS 的记录，在智联页面打开只显示智联的记录；头部有平台徽标。平台探测走当前活动标签页的**单一消息通道**：招聘页由 `content.js` 的 `BOSS_FILTER_STATS` 响应搭载 hostname；非招聘页由轻量信标脚本（注入两个主域的全部页面）应答 `BOSS_FILTER_PROBE` 回报当前 URL。Popup 按「URL 包含一级主域名 `zhipin.com` / `zhaopin.com`」判定，无需 `tabs` 权限、不读取 `tab.url`，也不依赖共享 storage 状态（避免离开平台页后残留旧平台）。
- **管理页**：标题栏用「BOSS直聘 / 智联招聘」分段控件切换平台，原有 4 个内容 Tab（公司 / 关键词 / 岗位 / 备份）不变；切换平台只换数据，不换操作入口。
- **跳转联动**：Popup 点「打开管理页」会带上 `?platform=boss|zhaopin|liepin&tab=company|job|keyword`，管理页自动落到对应平台与子项；关键字 Tab 内的「到管理页维护关键字」固定跳 `tab=keyword`。单独打开管理页则记住上次使用的平台。
- **主题色区分**：Popup 与管理页的主题色随当前平台自动切换——BOSS 为**青白色系**（主色 `#00bebd`）、智联为**蓝白色系**、猎聘为**橙白色系**；头部渐变、主按钮、强调边框、浅色信息态与页面底色统一联动，加深平台区分。
- **Popup 平台判定**：只要求 URL **包含一级主域名** `zhipin.com` / `zhaopin.com` / `liepin.com`（不要求严格边界匹配），因此在这三个站点的任意页面（含非招聘页）打开 Popup 都能正确识别平台与主题。
- **屏蔽按钮显示条件**：悬浮的「屏蔽公司 / 屏蔽岗位」按钮只在**招聘列表页**且识别到职位卡片时出现——BOSS 路径以 `/web/geek/jobs` 或 `/web/geek/recommend` 开头；智联路径以 `/jobs` 开头，或至少两段路径（如 `/beijing/xxx/`），并显式排除 `/jobdetail/`、`/companydetail/` 详情页；猎聘路径包含 `/zhaopin`（如 `/zhaopin/`、`/city-cd/zhaopin/`），并显式排除 `/job/`、`/a/` 详情页。非招聘页即使注入了信标也不会显示按钮或改动 DOM。
- **默认页**：当当前标签页不属于任何受支持平台时，Popup 显示中性灰蓝的「插件已就绪」引导页（提示前往 BOSS / 智联 / 猎聘职位列表页），不再错误地套用某一平台主题或展示其它平台的数据。
- **老数据迁移**：升级后首次读取会把原有混合数据整体迁入 **BOSS 桶**（记录补 `platform:"boss"`），智联从空开始，历史数据不丢失。
- **备份**：使用管理页「一键备份/恢复」，按平台隔离合并写入。

## 边界声明

- 只通过 `display:none` 隐藏不符合规则的职位卡片，或移除/隐藏其展示内容。
- **不**调用、依赖、模拟 BOSS 官方的公司隐私屏蔽功能。
- **不**拦截、篡改、伪造任何网络请求或官方 API。
- 所有数据仅保存在本机浏览器的 `chrome.storage.local` 中。

## 风控与边界说明

### 为什么不会触发账号级风控

本插件只在**页面展示层**工作：对职位卡片做 `display:none` 隐藏 / 恢复，并注入两个供用户手动点击的悬浮按钮。它**不**拦截、伪造或重放任何网络请求，**不**调用 BOSS 官方的隐私屏蔽 / 举报功能，**不**模拟登录、沟通、投递、刷新等任何自动化行为，也没有常驻轮询或定时任务；仅有一个事件驱动的夸克兼容 service worker（只在夸克下把默认 Popup 改为独立窗口，见下文）。因此不存在触发服务端账号风控的行为基础——平台看到的仍然是同一个真人用户在同一页面上正常浏览，仅仅是部分卡片在浏览器本地被隐藏。

### 已做的痕迹收敛

为尽量降低前端可检测的扩展痕迹与异常行为特征，已落实以下措施：

- **DOM 标记中性化**：注入页面的 `data-*` 属性与 class / id 统一改用中性前缀 `jk-`（如 `data-jk-card`、`data-jk-reason`、`jk-hidden-card`），不再出现 `boss` / `filter` 等暴露插件意图的字样；控制台日志也改为中性标签。Toast 文案仍为中文，但仅作为用户可见的界面文字，元素 id / class 已中性化。
- **观察范围收敛**：`MutationObserver` 挂在 `documentElement` 上，**只监听 `childList + subtree`**，不再监听 `characterData`；回调里按卡片 / 列表容器选择器过滤节点，只有相关增删才触发防抖重扫。挂到 `documentElement` 而非某个列表容器，是为了耐受站内路由对 `<head>` / 列表区域的整体替换——旧容器上的观察者会随容器一起失效。搜索框输入、聊天输入等无关文本变化不会触发回调；薪资文本就地变化由配置变化时的全量重算路径覆盖。
- **样式自愈（无需手动刷新）**：从首页 / 推荐页经站内跳转到职位列表页时，站点可能替换 `<head>` 并移除 manifest 注入的 `content.css`，导致悬浮按钮退化成浏览器默认灰框。`content.js` 内嵌一份与 `content.css` 逐字一致的样式副本（由 `tests/spa-navigation.test.js` 强制同步），先于按钮注入写入固定 id 的 `<style jk-runtime-style>`；全局观察者发现样式节点失联即重建，`popstate` 路由回退与每次卡片扫描也会顺带校验。全程不调用 `fetch` / XHR，不产生任何网络请求。
- **首屏注入不依赖异步配置**：`init()` 先做一次纯 DOM 的**即时首扫**（发现卡片并注入按钮），随后才异步读取 `chrome.storage` 套用真实阈值 / 开关 / 黑名单。原因是 `content_scripts` 以 `document_idle` 注入时 `window.load` 往往已派发、且首次 `storage` 读取可能挂起，若把首次扫描挂在 `await getAllData()` 之后，就会出现「卡片已显示但按钮不出现、刷新后才恢复」。配置就绪前 `configReady=false`，卡片一律不隐藏，避免用默认 5K 阈值产生可见闪烁；`readyState==='complete'` 时不再注册永远不会被触发的 `load` 监听。由 `tests/first-paint.test.js` 防回归。
- **权限最小化**：`manifest.json` 只申请 `storage` 权限，已移除 `host_permissions`（`content_scripts.matches` 已足以在目标页注入），无 `webRequest` / `declarativeNetRequest` / `proxy` / `tabs` 等网络拦截类权限。`background` 仅包含一个事件驱动的夸克兼容 service worker，不常驻轮询、不联网。独立管理页通过 `options_ui` 注册，未新增任何权限。
- **层级收敛**：悬浮按钮与 Toast 的 `z-index` 从接近最大值的 `2147483000` 降为 `10000`，避免遮挡平台自身的弹窗与登录框。

### 合规提示

- 请遵守 BOSS 直聘、智联招聘等对应平台的服务条款与相关规则；本插件仅用于**个人**筛选职位信息，不得用于批量采集、商业化分发或任何规避平台正常管理的用途。
- 插件依赖页面 DOM 结构识别卡片。BOSS 实测节点为：卡片 `div.job-card-wrap`（早期版本为 `.job-card-wrapper`，两者均兼容）、职位名称 `.job-name`、薪资 `.job-salary`、**公司名 `.boss-name`**、城市·区域 `.company-location`、技能标签 `ul.tag-list li`。若平台改版导致**公司名抓不到或抓成地点**，优先检查 `src/content/content.js` 里 `PLATFORM_ADAPTERS.boss.fieldSelectors.company`（`.boss-name` 必须排在宽泛的 `[class*="company"]` 之前）；地点异常则看 `fieldSelectors.location`。若卡片识别失效，再检查 `cardSelectors`。
- **智联招聘推荐页是左右分栏**：职位卡片只在左侧 `div.job-list-panel` 内的 `div.job-card`；右侧 `div.job-detail-panel` 是职位详情，虽然同样含职位名与薪资文本，但**不是职位卡片**，插件已通过 `listScopeSelector` / `excludeScopeSelector` 把识别范围限定在列表容器内并硬排除详情面板，不会在详情区注入按钮或误隐藏。旧版 / 搜索页的 `joblist-box__item` 等结构仍作为兼容回退保留。若平台改版导致识别失效，只需调整 `src/content/content.js` 里 `PLATFORM_ADAPTERS.zhaopin` 的 `cardSelectors` 与作用域字段，BOSS 分支与过滤逻辑不受影响。
- **智联招聘注入范围**：`content_scripts.matches` 为 `https://www.zhaopin.com/jobs*` 与 `https://www.zhaopin.com/*/*`，覆盖推荐页与 `/城市/关键词/` 形式的 SEO 城市搜索页（如 `/beijing/gaoxingnengjisuangongchengshi/`）；同时用 `exclude_matches` 排除 `/jobdetail/*`、`/companydetail/*` 与 `*/*.htm*` 详情类页面，避免在职位详情、公司详情等非列表页注入按钮。若某类页面仍未被识别，先在 `chrome://extensions` 确认该页 URL 是否落在上述匹配范围内，再调整 `PLATFORM_ADAPTERS.zhaopin` 的选择器。
- **猎聘列表页选择器**：新版卡片在 `.left-list-box .job-list-item`（字段 `.job-title` / `.salary` / `.company-name` / `.area`），旧版 `ul.sojob-list > li`、`.sojob-item-main`、`.text-warning` 作为兼容回退。薪资必须优先取精确的 `.salary`（`.job-salary` 在猎聘命中的是侧栏「相似职位」）；详情页 `/job/<id>.shtml` 与 `/a/<id>.shtml` 不匹配注入。若改版导致识别失效，只需调整 `src/content/content.js` 中 `PLATFORM_ADAPTERS.liepin`。
- **SEO 城市页的薪资常为「登录查看」**：这类服务端渲染页面常见薪资显示为 `-元` 或「查看薪资」，薪资解析不到时按 fail-open 策略保留该职位（只对其生效黑名单与关键词规则），不会因为薪资无法解析而误隐藏。
- 所有配置与黑名单数据**只保存在本机 `chrome.storage.local`**，不上传、不外发、不产生任何网络回传。
- **薪资字体解码只在本地进行**：BOSS 用私有区（PUA）字体字符加密薪资数字，插件仅在脚本取到字符串后做本地解码，用于薪资判断与界面展示；不联网、不修改页面原始 DOM 文本、不调用或触碰任何 BOSS 官方功能。

## 安装

1. 打开 Chrome / Edge，地址栏输入 `chrome://extensions`（Edge 为 `edge://extensions`）。
2. 打开右上角「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择本目录（`job-filter-list/`）。
4. 打开目标页面：BOSS 直聘 <https://www.zhipin.com/web/geek/jobs?ka=header-jobs>，或智联招聘 <https://www.zhaopin.com/jobs/?pageMode=recommend&jl=530&sl=25001%2C35000>。
5. 点击工具栏图标打开 Popup 进行设置。

### 夸克浏览器兼容

夸克会把扩展默认 Popup 嵌入 `quark://extensions/?entry=ext_panel#/` 的插件面板。该面板没有真实标签页，夸克内置的 Quark AI 内容脚本在读取 `sender.tab.id` 时会抛错，并在扩展错误页留下 `Cannot read properties of undefined (reading 'id')`。

本扩展在 `src/background/background.js` 中做了最小兼容：**仅在夸克环境**关闭默认 Popup，工具栏点击改为打开独立的 popup 窗口，并通过 `?sourceTabId=` 把点击时的来源标签页带入窗口，平台识别、统计与筛选功能保持不变。Chrome / Edge 仍使用原生默认 Popup，行为不变；不新增权限、不联网。

夸克安装步骤：打开 `quark://extensions`（或菜单中的「插件管理」）→ 开启开发者模式 → 加载已解压的扩展程序 → 选择本目录。代码更新后同样点一次「重新加载」。

> **代码更新后**：在 `chrome://extensions` 对本扩展点一次「重新加载」。这是浏览器加载新扩展代码的唯一方式，
> 与「刷新网页」不同；完成这一次重载后，之后从首页 / 推荐页站内跳转到职位列表页无需再手动刷新网页，
> 悬浮按钮样式会自动恢复，Popup 也不会再出现 `tabs.id` 报错。

### 验证步骤（重载后首次进入即可见按钮）

1. 在 `chrome://extensions` 点本扩展「重新加载」，确认无错误角标。
2. 新开标签页，直接打开目标列表页 `<https://www.zhipin.com/web/geek/jobs?ka=header-jobs>`，
   **不要刷新**：首屏卡片渲染后，悬浮任一卡片应立即看到右侧中部的「屏蔽公司 / 屏蔽岗位」按钮。
3. 从 BOSS 首页点「职位」进入列表页，同样不刷新，按钮应正常出现且不是浏览器默认灰框。
4. 打开 Popup：统计行显示「本次已扫描 N / 隐藏 M」，`N` 与当前卡片数一致；管理页错误列表不再新增 `tabs.id` 报错。
5. 在 Popup 关闭总开关或改薪资阈值，卡片隐藏 / 恢复应即时生效（配置异步到位后自动重算）。

## 使用

### 功能点与截图索引

| 功能点 | 说明 | 截图 |
| --- | --- | --- |
| 薪资门槛 | 按薪资区间下限过滤，默认 5K，无法解析时保留 | [面板](assets/popup-salary-threshold.png) |
| 悬浮屏蔽按钮 | 卡片右侧中部「图标 + 文字」同行按钮，一键屏蔽公司/岗位 | [列表效果](assets/list-hover-actions.png) |
| 企业黑名单 | Popup 只展示，管理页集中维护 | [Popup](assets/popup-company-blacklist.png) · [管理页](assets/manage-company-blacklist.png) |
| 岗位名称关键字黑名单 | 岗位名包含任一关键词即过滤，默认外包/外派/培训 | [管理页](assets/manage-keywords.png) |
| 岗位黑名单 | 保存并显示屏蔽时的原始薪资明文（PUA 解码） | [Popup](assets/popup-job-blacklist.png) · [管理页](assets/manage-job-blacklist.png) |
| 备份与恢复 | 公司/岗位两类 JSON 独立导入导出 + 卸载前手动备份提醒 | [管理页](assets/manage-backup.png) |
| 诊断统计 | 本次已扫描 / 隐藏；关键词命中数在「关键字」Tab 内 | [统计行](assets/popup-salary-threshold.png) |

> 以下截图均由本仓库的真实页面渲染并注入示例数据生成，图片位于 `assets/`，README 使用相对路径引用。

### 1. 薪资门槛

![薪资门槛与诊断统计](assets/popup-salary-threshold.png)

*图：Popup 的薪资门槛面板。顶部为总开关，面板内含最低薪资输入与统计行「本次已扫描 N / 隐藏 M」；关键字标签与命中数已移至独立「关键字」Tab。*

- 默认阈值 **5K/月**，可在 Popup 中修改（0 ~ 1000，支持小数）。
- 规则：**只在明确解析出数值下限时才做判断**；下限 < 阈值隐藏，无法解析的一律保留（fail-open）。
  - `16~21K` → 下限 16，阈值 20 时隐藏（即使上限 21 > 20）。
  - `20-50k` → 下限 20，阈值 20 时保留。
  - `16-21K/月`、`16K-21K`、`16至21K`、`16-21K·13薪` → 均解析为 16K-21K，下限 16。
  - `3K以下` → 下限按 0 处理 → 隐藏。
  - `50K以上` → 下限 50 → 保留。
  - `1.5-2万` → 自动换算为 15K-20K → 下限 15。
  - `面议 / 面谈 / 不限 / 空 / 经验不限 / 格式异常 / 解析失败` → **一律保留，绝不隐藏**。
- 阈值设为 **0** 时完全关闭薪资过滤（仅黑名单生效），可作为误判时的一键自救手段。
- 顶部总开关可一键暂停/恢复全部过滤规则（含黑名单）。

### 2. 悬浮屏蔽按钮

![职位列表悬浮按钮](assets/list-hover-actions.png)

*图：鼠标悬浮首张卡片时，右侧中部同一行出现「屏蔽公司 / 屏蔽岗位」按钮；低于阈值（示例为 5K）的岗位与命中关键词的岗位已在本地隐藏。*

鼠标悬浮在职位卡片上，卡片**右侧中部**同一行水平出现两个「图标 + 文字」轻量按钮（避开右上角薪资区，减少遮挡）：

| 按钮 | 行为 |
| --- | --- |
| 屏蔽公司 | 将公司名加入公司黑名单，立即隐藏该公司全部岗位 |
| 屏蔽岗位 | 优先用页面中的 jobId 作为识别键；取不到时回退「公司+职位标题+地点」组合键，立即隐藏该卡片 |

两按钮以 `title` 保留完整说明（分别为「隐藏该公司的所有职位」「仅隐藏当前职位」）。
按钮点击事件在捕获阶段 `preventDefault + stopPropagation`，不会触发卡片跳转。
点击「屏蔽岗位」时，会把该卡片解析出的**原始薪资文本**一并写入岗位黑名单记录（字段 `salaryText`），
供 Popup 与管理页展示。

### 3. 黑名单管理与筛选

管理页采用**两层模块结构**：
- 一级模块：**平台管理** 与 **备份与恢复**（平级）。
- 「平台管理」采用**左侧平台列表 + 右侧黑名单内容**布局：在左侧列表中选择 BOSS 直聘 / 智联招聘 / 猎聘，右侧即显示该平台的公司 / 关键词 / 岗位黑名单子项。平台选择在平台管理页内完成，Header 只保留只读平台徽标，不再提供全局平台切换。
- 右侧只保留**一套**黑名单导航（原有 Tab：公司 / 关键词 / 岗位）；「备份与恢复」已在顶部一级模块中提供，Tab 栏里的旧入口不再显示。左侧平台列表下的条数为读取各平台真实数据后的展示，不是写死值；三个黑名单仍归属当前所选平台，数据隔离不变。
- 路由：`?module=platform|backup&platform=...&tab=...`；旧参数 `?tab=backup` / `?platform=...&tab=company` 仍兼容。

Popup 内**企业黑名单与岗位名称关键字只展示不维护**（维护请到管理页），职位黑名单仍可查看与维护；「打开管理页」跳转会带 `module=platform` 与当前 Tab。

**截图速览**

![Popup 企业黑名单](assets/popup-company-blacklist.png)

*图：Popup「企业黑名单」Tab，只展示记录，不提供添加入口；维护请到管理页。*

![管理页公司黑名单](assets/manage-company-blacklist.png)

*图：管理页「公司黑名单」Tab，带独立筛选、排序、分页与手动添加入口。*

![管理页岗位名称关键字黑名单](assets/manage-keywords.png)

*图：管理页「岗位名称关键字黑名单」Tab，默认关键词以标签 chip 展示，可添加、删除、恢复默认与清空。*

![Popup 岗位黑名单](assets/popup-job-blacklist.png)

*图：Popup「岗位黑名单」Tab，展示公司、地点与屏蔽时薪资明文，可单条删除或清空。*

Popup 的三个黑名单通过**等宽 Tab**切换：**岗位 / 公司 / 关键字**。关键字 Tab 以标签 chips 列出当前关键词，并在顶部显示「关键词命中 N 条」与「仅统计当前页面」的说明；标签区限高滚动，词量增大时不会撑高弹窗。此页只读，底部「到管理页维护关键字」直达管理页的对应子项。

![管理页岗位黑名单](assets/manage-job-blacklist.png)

*图：管理页「岗位黑名单」Tab，独立表格列出岗位名称、公司、地点、屏蔽时薪资、来源与加入时间。*

- **岗位名称关键字黑名单**：默认关键词为 **外包、外派、培训**。规则是岗位名称**只要包含任一关键词即自动过滤**（包含匹配，忽略大小写与空白；关键词为空数组时不过滤）。配置入口在独立管理页**第四个 Tab「岗位名称关键字黑名单」**，支持添加、单条删除、恢复默认、清空；Popup 的「关键字」Tab 会以标签 chips + 命中统计（仅当前页面）外显当前关键词，只读展示，维护入口跳转管理页。关键词**不随备份导出**，重装后恢复默认。
每条岗位记录会保存**屏蔽时的原始薪资文本**（如 `16-21K`、`20-50k`、`面议`；无法识别或旧记录无该字段时显示 `—`），
兼容历史数据，不会因缺少该字段而报错或被清洗丢弃。
BOSS 薪资数字实际是字体加密字符（如 `-K`），插件已在提取与展示两处统一解码；
**历史屏蔽记录无需重新屏蔽**，Popup 与管理页在展示时会自动把乱码还原成明文（如 `15-25K`）。

- **字段拆分与历史兜底**：BOSS 真实卡片里，岗位名常把薪资粘在一起（如 `中级java开发工程师15-25K`），
  公司名位置常写入地点（如 `北京·海淀区·紫竹桥`），导致落库后薪资/地点字段为空。插件在源头提取与展示两处都做拆分：
  - 薪资从岗位名中识别带 `K/万/元` 单位或「面议」的片段，支持 `15-25K`、`16~21K`、`20-50k`、
    `1.5-2万`、`3K以下`、`面议` 等；识别不到时岗位名原样保留、薪资为空（按 fail-open 放行）。
  - 地点仅在文本明显是地点模式时才拆：`·`/`•` 分隔且首段是城市/省份，或末段是 `区/县/市/镇/街道`；
    含 `公司/科技/集团/有限/网络/信息` 等后缀的整段一律当公司名，不会把 `北京字节跳动科技有限公司` 误拆。
  - 拆分逻辑集中在 `src/core/fields.js`（纯函数、可 Node 单测）。展示层兜底只改展示、不写回存储，
    **历史记录无需重新屏蔽**即可在「地点」「屏蔽时薪资」两列看到正确数据；删除键始终用存储原值。
  - **公司名只取 `.boss-name`**：BOSS 卡片里公司名节点是 `.boss-name`，地点节点是 `.company-location`。
    早期版本缺少 `.boss-name` 选择器，会落到宽泛的 `[class*="company"]` 抓到地点文本，
    再被拆分逻辑清空 company，造成「公司黑名单名称不对」「岗位黑名单公司名没获取到」。
    现在 company 一旦取到非空值就**原样保留、绝不因看起来像地点而清空**；
    `normalizeJobFields` 不会再有损覆盖传入的公司名。
- **历史错记录的补救**：此前已存错的记录（公司列为空，或公司列存成「北京·海淀区·紫竹桥」这类地点文本）
  无法自动还原——原始记录里本就没有真公司名。展示层会把明显是地点的 company 显示为 `—`，
  不会把地点伪装成公司名。修正办法二选一：
  1. 在管理页/Popup 的岗位黑名单里**单条删除**该记录，回到职位列表页重新点「屏蔽岗位」；
  2. 用「手动添加公司」把正确的公司名加入公司黑名单，按公司维度屏蔽（无需逐条重加岗位）。
  地点与薪资字段的历史拆分兜底仍然有效，删除键始终使用存储原值。

- **独立管理页**：打开方式二选一——
  1. 地址栏输入 `chrome://extensions`（Edge 为 `edge://extensions`）→ 找到本扩展 →「详细信息 / 扩展选项」→ 打开选项页；
  2. 直接点击 Popup 顶部的「打开管理页」按钮（新标签页打开）。

  管理页采用**四 Tab 结构**：**公司黑名单** / **岗位名称关键字黑名单** / **岗位黑名单** / **备份与恢复**（早期版本的顺序与全称，便于检索历史说明）。

当前界面显示顺序为简称：**岗位** / **公司** / **岗位关键字** / **备份与恢复**；前三项是「平台管理」模块下按平台隔离的黑名单子项，备份与恢复为平级一级模块。
  - 两个列表 Tab 各自维护一张独立表格：公司表列公司名称 / 来源 / 加入时间 / 操作（不再有对公司无意义的地点、薪资占位符）；岗位表列岗位名称 / 公司 / 地点 / 屏蔽时薪资 / 来源 / 加入时间 / 操作，岗位记录按 **jobId 或「公司+职位+地点」** 识别。各自带独立计数、空状态、单条删除与二次确认清空；手动添加公司只在公司 Tab。
  - **岗位名称关键字 Tab**：以标签 chip 列出当前关键词，可添加、单条删除、恢复默认、二次确认清空；无筛选 / 排序 / 分页（词量小）。Popup 的公司与关键字均只展示，维护入口只在这里。
  - **列表与备份彻底分离**：两类（公司黑名单、职位黑名单）JSON 导出 / 导入与「卸载前手动备份」静态提醒只存在于「备份与恢复」Tab，两个列表 Tab 不含任何备份控件；提醒为纯静态文案，不含按钮或弹窗。
  - 宽表格适配大屏与窄屏横向滚动；切换 Tab 只切换面板可见性，不改变任何存储数据。
- **每个 Tab 状态自管**：四个 Tab 的滚动位置（两个列表 Tab 另有筛选、排序、分页）分别保存在内存 `tabState` 中，**切走再切回原样保留、互不串扰**；状态**不写入 `chrome.storage`，刷新页面即重置**。
  - 公司 Tab：仅「公司名称」；点击「公司名称 / 加入时间」表头切换排序，再次点击同一表头切换升 / 降序。
  - 关键字 Tab：只有内存 `scrollTop`，无筛选 / 排序 / 分页字段。
  - 岗位 Tab：「公司名称 + 岗位名称」两个关键词；点击「岗位名称 / 公司 / 屏蔽时薪资 / 加入时间」表头排序，薪资下限先做 PUA 解码再用 `salary.parseSalaryLowerBoundK` 解析，缺失按 0；再次点击同一表头切换升 / 降序。
  - 每个 Tab 自带每页条数（10 / 20 / 50 / 全部）、上一页 / 下一页 / 页码，改筛选或排序回到第 1 页，删除导致越界时回退到最后一页；各自的「当前显示 X / 共 Y 条」计数与「暂无记录 / 无匹配结果」提示。
  - **表头排序**：可排序列头显示 `↕` 占位，当前排序列高亮并显示 `↑ / ↓`，同时写入 `aria-sort`；地点、来源、操作等列不响应点击。排序只切换展示顺序，不改存储数据。
- **筛选**：Popup 已移除「黑名单筛选」区，岗位、公司、关键字三个黑名单改为通过 Tab 切换查看；管理页改为按 Tab 分开筛选。
  - 公司名称、岗位名称均为**包含匹配**，忽略大小写与空白；「岗位名称」只对岗位黑名单生效（公司记录没有岗位字段）。
  - **岗位名称关键字过滤**：按岗位名称明文做包含匹配（忽略大小写与空白），命中任一关键词即隐藏；过滤顺序为**公司/岗位黑名单 → 关键字 → 薪资**，总开关关闭时一并暂停。
  - **薪资区间仅作为展示字段，不参与筛选**（岗位 Tab 的薪资下限只用于排序）。
  - 筛选 / 排序 / 分页 / 滚动 / Tab 切换**只影响展示，不会修改、删除任何实际存储的数据**；只有单条删除、清空、手动添加、导入等用户显式操作才会写存储。

### 4. JSON 导入导出

两类数据各自独立导出/导入（Popup 与管理页均可操作），**仅公司与岗位两类可导入导出**：

![备份与恢复](assets/manage-backup.png)

*图：管理页「备份与恢复」Tab。两个列表 Tab 不含备份控件，此处集中提供两类 JSON 的导出 / 导入，并显示卸载前手动备份提醒。*

- `companies.json`：公司黑名单
- `jobs.json`：职位黑名单（含 `salaryText` 字段）

导入为**合并去重**，不会覆盖现有记录；导入前会做格式校验，失败时在页面顶部显示错误原因。
清洗、去重、导入校验、导出各环节均保留 `salaryText`；旧记录无该字段时以空串补齐。
配置（薪资阈值与开关）只保存在本机，不提供导入导出；重装后在 Popup 里重新设置即可。
**岗位名称关键字黑名单不随备份导出**：`buildCompanyBackup` / `buildJobBackup` / `buildSettingsBackup` 与 `importBackup` 均不处理该字段，即使导入文件里含 `keywords` 也会被忽略；重装后关键词自动恢复为默认值（外包、外派、培训）。

### 5. 诊断统计（自查全屏蔽）

Popup 的「薪资门槛」面板底部有一行统计：**本次已扫描 N / 隐藏 M**（可点「刷新」重新读取）。弹窗通过 `chrome.tabs.sendMessage` 向当前标签页的内容脚本读取统计；需先打开职位列表页再打开弹窗，或点「刷新」重读，否则显示引导文案。

- `本次已扫描`：当前职位页识别到的职位卡片数。
- `隐藏`：因薪资规则、公司/岗位黑名单或关键字黑名单隐藏的卡片数（各项规则合计）。
- `关键词命中 N 条`：关键字黑名单命中的卡片数，显示在 Popup「关键字」Tab 顶部的概览条中。

薪资识别失败的卡片仍按 fail-open 策略**全部保留**，不会因识别失败被误杀；该数值不再在弹窗统计行外显，仅在下方 DevTools 诊断日志中保留（content script 内部字段 `salaryUnrecognized`）。

也可以打开 DevTools（F12）→ Console 面板，输入 `[jk] scan` 过滤，查看形如
`[jk] scan: scanned=30, hiddenSalary=6, hiddenBlacklist=0, hiddenKeyword=2, salaryUnrecognized=2` 的中性日志；
日志只在统计数值变化时输出，不会刷屏。若发现「隐藏」数接近「已扫描」数，说明阈值可能设得过高，
把阈值改为 **0** 即可立刻解除薪资过滤并恢复全部卡片。

### 6. 卸载与备份建议

Chrome / Edge 的 Manifest V3 **无法拦截、取消或延迟浏览器原生卸载**：卸载瞬间扩展代码已被清除，也没有 `onUninstall` 事件；
`setUninstallURL` 只在卸载**完成后**打开 http(s) 页面，既读不到任何本地数据，还会引入网络请求。因此本扩展**不使用** `setUninstallURL`，
也**不尝试**拦截原生卸载——任何插件内交互都来不及替你保存数据，因此页面只保留静态文字提醒，不提供按钮或弹窗。

扩展只在 Popup 与独立管理页的「备份与恢复」区各放一条**纯静态文字提醒**，如实说明这一点；该提醒不读数据、不弹窗、不导航、不联网、不绑定任何事件。提醒的页面位置见 [备份与恢复截图](assets/manage-backup.png)。

- **数据随卸载被浏览器清除**：所有配置与黑名单只存在本机 `chrome.storage.local`，浏览器卸载扩展时会一并清掉，且无法在卸载过程中导出。
- **卸载前请手动备份**：务必在卸载**之前**，到管理页「备份与恢复」用「一键备份全部」导出总备份文件（含三平台公司/岗位/关键词）。
- **重装后用一键恢复**：重新安装扩展后，用「一键恢复」导入该文件即可（合并去重，不覆盖已有数据）。配置（薪资阈值与开关）不提供导入导出。

## Popup 路由切换验证

Popup 已修复「离开平台页残留旧平台」与「跨平台切换闪烁」两个问题（单一消息探测通道 + 探测序号守卫 + 幂等渲染 + 标签页切换/导航监听）。

- **自动化运行时验证**（真实执行 `popup.js`，模拟标签页切换与异步响应时序）：
  ```bash
  node tests/verify-route-switch.manual.js
  ```
  覆盖 4 个场景：BOSS→普通网页重置默认页、BOSS→智联稳定不闪烁、延迟旧响应被丢弃、非招聘平台页（仅信标）识别平台。`node --test tests/*.test.js` 不包含该文件的断言，需单独运行。
- **浏览器手动验证步骤**：
  1. 加载扩展到 Chrome，打开 BOSS 招聘列表页，点插件图标 → Popup 显示 **BOSS 青色界面**。
  2. 保持 Popup 打开，把同一标签页（或切换到另一标签页）导航到 `https://example.com`，Popup 应立即变为**中性默认页**（未识别平台）。
  3. 切到智联招聘 `https://www.zhaopin.com/jobs/...` 并打开 Popup → 显示**智联蓝色界面**，且只切换一次、无绿蓝反复闪烁。
  4. 在 BOSS 与智联标签页之间用 `Ctrl/Cmd+Tab` 快速来回切换，Popup 每次都稳定显示对应平台的唯一界面。

## 集中备份与恢复

管理页「备份与恢复」一级模块只保留**全局一键备份 / 恢复**：

- **一键总备份**（`format: job-filter-unified-backup`）：单个文件包含 BOSS / 智联 / 猎聘三平台的公司、岗位、关键词黑名单（不含设置）；界面内展示该格式的 JSON 预览。
- **前置校验**：选择文件后立即校验结构与格式、平台数据完整性；失败会阻止恢复并给出**具体原因 + 修正提示**，通过后才弹二次确认执行。
- **冲突策略**：仅跳过重复项（按归一化名称 / job key / 关键词键），不覆盖本地已有数据；空关键词数组不会清空本地。
- **结果反馈**：按平台和整体展示写入 / 跳过数量。
- 管理页与 Popup 不再提供旧的两类文件导入导出，仅保留一键备份/恢复。

> 维度矩阵与旧版两类文件备份均已移除，界面与 API 只保留一键备份/恢复这一条干净路径。

## JSON 数据格式

插件使用一键备份格式（由「一键备份全部」导出、「一键恢复」导入）：

```json
{
  "format": "job-filter-unified-backup",
  "updatedAt": "2026-11-25T04:00:00.000Z",
  "includes": ["companies", "jobs", "keywords"],
  "platforms": {
    "boss": {
      "companies": [{ "name": "示例科技", "reason": "manual", "createdAt": "2026-11-25T04:00:00.000Z", "platform": "boss" }],
      "jobs": [{ "key": "jobId:xxx", "jobId": "xxx", "company": "示例科技", "title": "JAVA开发", "location": "北京", "salaryText": "16-21K", "reason": "manual", "createdAt": "2026-11-25T04:00:00.000Z", "platform": "boss" }],
      "keywords": ["外包", "外派", "培训"]
    },
    "zhaopin": { "companies": [], "jobs": [], "keywords": [] },
    "liepin": { "companies": [], "jobs": [], "keywords": [] }
  }
}
```

说明：
- `keywords` 为空数组时原样保留，不会被回填为默认词；
- 导入/恢复为合并去重（按归一化公司名 / job key / 关键词键），只跳过重复项，不覆盖本地已有数据；
- 恢复前会校验结构与格式，失败时阻止操作并给出具体原因与修正提示。

旧版 `companies.json` / `jobs.json` 两类文件已不再支持。

## 目录结构

```
job-filter-list/
├── manifest.json                 # MV3 清单（权限仅 storage；options_ui 指向管理页；content_scripts 覆盖三平台招聘页 + 全域信标）
├── assets/                       # README 功能截图（Popup、管理页四 Tab、列表页悬浮按钮）
├── icons/                        # 工具栏图标
├── src/
│   ├── core/
│   │   ├── font.js               # 薪资 PUA 字体解码纯函数（UMD，可 Node require 单测）
│   │   ├── salary.js             # 薪资解析纯函数（UMD，可 Node require 单测）
│   │   ├── fields.js             # 薪资拆分/地点识别/公司名保留的纯函数（UMD，可 Node require 单测）
│   │   ├── blacklist.js          # 黑名单匹配 / 校验 / 合并去重 / 筛选 + 关键字匹配纯函数（UMD）
│   │   └── storage.js            # chrome.storage 封装：按平台分桶（boss/zhaopin）按平台隔离（UMD）
│   ├── content/
│   │   ├── content.js            # 三平台适配表 + 招聘页路径判定 + 卡片识别、过滤、悬浮按钮、MutationObserver
│   │   ├── platform-beacon.js    # 轻量信标：注入两平台全域页面，消息应答 BOSS_FILTER_PROBE 回报当前 URL（不写 storage、不操作 DOM）
│   │   └── content.css           # 作用域化的悬浮按钮与隐藏样式
│   ├── popup/
│   │   ├── popup.html            # Popup 结构（含岗位/公司/关键字三个 Tab、管理页入口；平台徽标 + 三平台默认引导页）
│   │   ├── popup.js              # Popup 交互（含三 Tab 切换、单一消息探测 + 序号守卫 + 幂等渲染 + tab 切换监听、按平台展示黑名单与主题、跳转带平台参数）
│   │   └── popup.css             # Popup 样式（平台主题变量、默认引导页）
│   └── manage/
│       ├── manage.html           # 管理页（一级模块：平台管理/备份与恢复；平台模块下三个黑名单子项 + 三平台切换）
│       ├── manage.js             # 管理页交互（按平台读写数据、URL 参数跳转、记住上次平台、每 Tab 自管状态）
│       └── manage.css            # 管理页平台分段、Tab、关键字 chips、分页与大屏表格样式
├── tests/
│   ├── platform-isolation.test.js # 平台隔离专项回归（迁移 / 分桶 / 主题 / 跳转 / 路由切换契约）
│   ├── route-switch.harness.js    # 路由切换运行时验证用 DOM/chrome shim
│   └── verify-route-switch.manual.js # 运行时验证脚本（重置默认页 / 防闪烁 / 竞态 / 信标降级）
├── prototype/
│   └── platform-isolation.html   # 方案选择原型（管理页 3 布局 + Popup 效果，静态可交互）
└── README.md
```

## 实现说明

- **核心模块 UMD 化**：MV3 content script 不是 ES Module，因此 `src/core/*.js` 采用 UMD 风格：
  浏览器中挂载到 `globalThis.BossFilterCore`，Node 中可通过 `require()` 直接单测。
  manifest、Popup 与管理页均按 `font → salary → fields → blacklist → storage → 业务脚本` 的顺序加载，无 import 路径问题。
- **健壮的 DOM 识别**：卡片根节点、薪资、标题、公司、地点、jobId 均使用多重选择器回退；
  最坏情况下从薪资节点/详情链接向上遍历寻找卡片容器。
- **Popup 平台探测（单一通道 + 防闪烁）**：Popup 只向当前活动标签页发一条 `BOSS_FILTER_STATS`：招聘页的 `content.js` 用响应搭载 hostname；无响应时顺序降级向轻量信标发 `BOSS_FILTER_PROBE` 取当前页 URL；两者都无响应则重置默认页。每轮探测有 `detectSeq` 序号守卫，标签页切换后的过期响应一律丢弃；`renderPlatformBadge` 幂等渲染，同一平台态不重复写 DOM；并监听 `tabs.onActivated` / `tabs.onUpdated` 在 Popup 打开期间跟随当前 URL。全程不读 `tab.url`、不写共享平台状态，权限仍仅 `storage`。详见「Popup 路由切换验证」。
- **响应式更新**：`MutationObserver` 挂在 `documentElement` 上观察节点增删（`childList + subtree`，不监听文本变化），
  覆盖滚动加载、翻页、筛选切换及站内路由造成的 DOM 整体替换；`chrome.storage.onChanged` + `chrome.tabs.sendMessage` 双通道保证 Popup 修改后即时生效
  （扩展页面给内容脚本发消息必须用 `tabs.sendMessage`，`runtime.sendMessage` 到不了内容脚本；两者只读 `tab.id`，无需 tabs 权限）。
  `tabs.query` 结果统一经 `queryActiveTab` 安全包装：非法数组 / 空 tab / `tab.id == null` / 回调异常一律拦截，
  不会再向扩展错误页抛出 `Cannot read properties of undefined (reading 'id')`。
- **正确恢复**：每张被隐藏的卡片记录中性标记 `data-jk-reason`（语义等同旧的 `data-boss-filter-reason`），
  配置变化时重新计算全部卡片，黑名单隐藏的卡片不会被误恢复；总开关关闭时暂停全部规则。
- **fail-open 防误杀**：`shouldHideBySalary` 仅在解析出明确数值下限且低于阈值时返回 `true`；
  空文本、面议/不限、异常格式一律放行。`getCardInfo` 只采纳带 k/万/元 单位的数值薪资片段，
  绝不会把「经验不限」这类普通文案当作薪资。单位换算先判 K/万再判「/月」，`16-21K/月` 正确解析为 16K-21K。
- **薪资字段全链路**：`getCardInfo().salaryText` → `storage.addJob()` 落库 → `sanitizeJobList / mergeJobs / validateJobBackup`
  清洗与导入保留 → `buildJobBackup` 导出 → Popup / 管理页转义后展示；旧记录以空串兼容。
- **字段拆分纯函数**：`src/core/fields.js` 提供 `splitSalaryFromTitle` / `splitLocationFromCompany` /
  `isLikelyLocationText` / `normalizeJobFields`，执行 decode → 拆薪资 → 地点副本回填 → 回填空薪资。
  content 源头用其从 title 剥薪资，Popup / 管理页用其对历史记录做展示兜底（只改展示、不写回存储，删除键保留原值）。
  **公司名语义**：传入的非空 company 一律原样保留，绝不因看起来像地点而清空；仅当地点是空字段时，
  把地点文本副本补进 location 供展示，company 原值不动。展示层用 `isLikelyLocationText` 识别历史脏数据，
  把实为地点的 company 显示为占位符而非伪装成公司名。公司名本身由 `.boss-name` 专门节点提取，
  含 `公司/科技/集团/有限/网络/信息` 等后缀的整段一律保留为公司名，避免误伤正常公司名。
- **薪资 PUA 字体解码**：BOSS 服务端返回的薪资数字被替换成 Unicode 私有使用区（PUA）字符，页面靠
  `@font-face` 字体渲染成正常数字，而脚本 `textContent` 读到的是加密码点。`src/core/font.js` 采用
  `数字 = 码点 - 0xE031` 的规律，把 `U+E031~U+E03A` 连续还原为 `0~9`（映射基点集中在常量
  `PUA_DIGIT_BASE`，若 BOSS 更换字体映射只需修改该处）。content 在薪资提取前解码，使过滤真正命中明文
  并把明文落库；Popup / 管理页在展示前兜底解码，历史乱码记录也能正常显示。解码对普通文本是 no-op，
  仅作用于本地字符串，不联网、不改页面原始 DOM 文本、不触碰官方功能。
- **纯函数筛选**：`blacklist.filterBlacklist(data, filter)` 不依赖 DOM / chrome API，可被 Node 直接 require 单测；
  仅产出展示结果，绝不写回存储。
- **关键字过滤纯函数**：`sanitizeKeywords` / `containsAnyKeyword` / `isTitleBlockedByKeyword` 同为纯函数；
  包含匹配、忽略大小写与空白，命中时返回原始关键词便于诊断，空数组不过滤。默认词由冻结常量
  `DEFAULT_TITLE_KEYWORDS` 提供，每次取用都经 `sanitizeKeywords` 生成独立副本。
  数据顶层 `keywords` 字段的升级兼容：`undefined` / 非数组回退默认副本，数组（含用户主动清空的 `[]`）原样清洗保留。
  在一键备份中，`keywords` 按平台独立进入备份文件；空数组原样保留，不被回填。
- **诊断通道**：content script 在内存中维护扫描统计，Pop-up 通过 `BOSS_FILTER_STATS` 消息读取；
  不写 storage、不新增权限，日志使用中性 `[jk] scan` 前缀；关键字命中单独计入 `hiddenByKeyword`。
