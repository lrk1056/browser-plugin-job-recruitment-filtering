/**
 * 夸克浏览器兼容入口。
 *
 * 夸克会把扩展的默认 Popup 嵌进 `quark://extensions/?entry=ext_panel#/` 的插件面板。
 * 该面板没有真实的 tab，导致夸克内置的 Quark AI 内容脚本在处理 `AI_TAB_READY` 时
 * 读取 `sender.tab.id` 抛错，并在扩展错误页留下
 * “Cannot read properties of undefined (reading 'id')”。
 *
 * 这里只在夸克环境下关闭默认 Popup，改为由工具栏点击打开一个独立的 popup 窗口；
 * 窗口本身是一个真实 tab，因此不会再触发上述内置脚本异常。Chrome / Edge 行为不变。
 * 不申请任何额外权限，也不联网。
 */
(function () {
  'use strict';

  var POPUP_PAGE = 'src/popup/popup.html';
  var POPUP_WIDTH = 420;
  var POPUP_HEIGHT = 680;

  function isQuark() {
    try {
      if (typeof navigator !== 'undefined' && /QuarkPC/i.test(navigator.userAgent || '')) {
        return true;
      }
      // 部分夸克版本会改写 UA；内置 chrome.quark 可作为兜底特征。
      return typeof chrome !== 'undefined' && !!chrome.quark;
    } catch (err) {
      return false;
    }
  }

  function popupUrl(tab) {
    var url = chrome.runtime.getURL(POPUP_PAGE);
    if (tab && tab.id != null) {
      // 独立窗口的活动 tab 是窗口自身；把工具栏点击时的来源 tab 带过去，
      // Popup 才能继续读取原页面的平台与统计。
      url += '?sourceTabId=' + encodeURIComponent(String(tab.id));
    }
    return url;
  }

  function openInTab(url) {
    try {
      var pending = chrome.tabs.create({ url: url });
      if (pending && typeof pending.catch === 'function') {
        pending.catch(function () {});
      }
    } catch (err) {
      // 环境不支持 tabs.create 时保持静默；不引入 window.open 等额外路径。
    }
  }

  function openPopupWindow(tab) {
    var url = popupUrl(tab);
    if (chrome.windows && typeof chrome.windows.create === 'function') {
      try {
        var pending = chrome.windows.create({
          url: url,
          type: 'popup',
          width: POPUP_WIDTH,
          height: POPUP_HEIGHT
        });
        if (pending && typeof pending.catch === 'function') {
          pending.catch(function () {
            openInTab(url);
          });
        }
        return;
      } catch (err) {
        // 降级为普通标签页，至少保证 Popup 可打开。
      }
    }
    openInTab(url);
  }

  function disableDefaultPopup() {
    if (!isQuark() || !chrome.action || typeof chrome.action.setPopup !== 'function') {
      return;
    }
    try {
      var pending = chrome.action.setPopup({ popup: '' });
      if (pending && typeof pending.catch === 'function') {
        pending.catch(function () {});
      }
    } catch (err) {
      // 旧版本没有 action.setPopup 时保持默认行为。
    }
  }

  disableDefaultPopup();

  if (chrome.runtime && chrome.runtime.onInstalled) {
    chrome.runtime.onInstalled.addListener(disableDefaultPopup);
  }
  if (chrome.runtime && chrome.runtime.onStartup) {
    chrome.runtime.onStartup.addListener(disableDefaultPopup);
  }

  if (chrome.action && chrome.action.onClicked && typeof chrome.action.onClicked.addListener === 'function') {
    chrome.action.onClicked.addListener(openPopupWindow);
  }
})();
