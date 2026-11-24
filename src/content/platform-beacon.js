/**
 * 轻量平台信标 content script。
 *
 * 职责单一：在 BOSS / 智联两个主域的**任意页面**注入，把当前页面 URL 写入
 * chrome.storage.local 的固定 key，供 Popup 读取以判断当前平台。
 * 不操作 DOM、不注入按钮、不读取任何业务数据，不改变页面的过滤/屏蔽行为。
 *
 * 为什么不用 tab.url：读取 tab.url 需要 tabs 权限；信标方式保持权限仅 storage。
 * 为什么单独脚本：招聘页过滤 content.js 只在招聘页路径注入，非招聘页（如智联首页）
 * 需要识别平台但不能显示屏蔽按钮，因此用一个独立的全域轻量脚本上报 URL。
 */
(function () {
  'use strict';

  var BEACON_KEY = 'bossFilterPlatformBeacon';

  function writeBeacon() {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      return;
    }
    var payload = {};
    payload[BEACON_KEY] = {
      url: (typeof location !== 'undefined' && location && location.href) ? String(location.href) : '',
      hostname: (typeof location !== 'undefined' && location && location.hostname)
        ? String(location.hostname) : '',
      updatedAt: Date.now()
    };
    try {
      chrome.storage.local.set(payload);
    } catch (err) {
      // 存储不可用时静默降级：Popup 仍能通过招聘页 content.js 的 hostname 识别。
    }
  }

  // 立即写入，并在站内路由（pushState / popstate）后更新。
  writeBeacon();

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('popstate', writeBeacon);
  }
})();
