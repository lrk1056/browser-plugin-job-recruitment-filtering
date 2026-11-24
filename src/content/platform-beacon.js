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

  /**
   * 轻量平台信标 content script（消息应答版）。
   *
   * 不向共享 storage 写入任何状态——此前写入单一 key 的做法会在用户离开平台页面后
   * 残留旧 URL，导致 Popup 误判；也造成多条异步读取路径相互竞态而闪烁。
   * 现在改为被动应答 Popup 的 BOSS_FILTER_PROBE 消息，直接回报本页 URL，
   * 使 Popup 始终以「当前活动标签页」为准，天然避免跨标签页污染与陈旧状态。
   */

  function currentUrl() {
    return (typeof location !== 'undefined' && location && location.href)
      ? String(location.href) : '';
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
      if (message && message.type === 'BOSS_FILTER_PROBE') {
        if (typeof sendResponse === 'function') {
          sendResponse({
            ok: true,
            url: currentUrl(),
            hostname: (typeof location !== 'undefined' && location && location.hostname)
              ? String(location.hostname) : ''
          });
        }
        return false;
      }
      return false;
    });
  }
})();
