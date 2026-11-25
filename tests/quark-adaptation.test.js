'use strict';

/**
 * 夸克浏览器兼容专项：
 * - 夸克插件面板没有真实 tab，内置 Quark AI 内容脚本读取 sender.tab.id 会报错；
 * - 适配方式：仅夸克环境关闭默认 Popup，改由工具栏点击打开独立 popup 窗口，并带上来源 tab；
 * - Chrome / Edge 不改变默认 Popup 行为；不新增权限、不联网。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function flush() { await tick(); await tick(); }

const BACKGROUND_JS = 'src/background/background.js';
const EXT_URL = 'chrome-extension://fake/src/popup/popup.html';

/** 在隔离上下文中执行 background.js，返回可观测的 chrome mock。 */
function loadBackground(options = {}) {
  const calls = {
    setPopup: [], windowsCreate: [], tabsCreate: [],
    installed: [], startup: []
  };
  const listeners = {};
  const chrome = {
    runtime: {
      getURL(p) { return 'chrome-extension://fake/' + p; },
      onInstalled: { addListener(fn) { calls.installed.push(fn); } },
      onStartup: { addListener(fn) { calls.startup.push(fn); } }
    },
    action: {
      setPopup(args) {
        calls.setPopup.push(JSON.parse(JSON.stringify(args)));
        if (options.setPopupRejects) return Promise.reject(new Error('setPopup rejected'));
        return Promise.resolve();
      },
      onClicked: { addListener(fn) { listeners.click = fn; } }
    },
    windows: {
      create(args) {
        calls.windowsCreate.push(JSON.parse(JSON.stringify(args)));
        if (options.windowsCreateThrows) throw new Error('windows boom');
        if (options.windowsCreateRejects) return Promise.reject(new Error('windows rejected'));
        return Promise.resolve({ id: 1 });
      }
    },
    tabs: {
      create(args) {
        calls.tabsCreate.push(JSON.parse(JSON.stringify(args)));
        return Promise.resolve({ id: 2 });
      }
    }
  };
  if (options.noWindowsApi) delete chrome.windows;
  const sandbox = {
    chrome,
    navigator: { userAgent: options.ua || '' },
    console
  };
  vm.createContext(sandbox);
  vm.runInContext(read(BACKGROUND_JS), sandbox, { filename: BACKGROUND_JS });
  return { calls, listeners };
}

test('夸克适配：识别 QuarkPC，关闭默认 Popup 并注册工具栏点击', () => {
  const { calls, listeners } = loadBackground({ ua: 'Mozilla/5.0 Chrome/144 QuarkPC/7.5.4.1068' });
  assert.deepEqual(calls.setPopup, [{ popup: '' }], '夸克下应关闭默认 Popup');
  assert.equal(typeof listeners.click, 'function', '应注册 action.onClicked');
});

test('夸克适配：点击工具栏打开独立 popup 窗口并携带来源 tab', async () => {
  const { calls, listeners } = loadBackground({ ua: 'QuarkPC/7.5.4.1068' });
  listeners.click({ id: 4321 });
  await flush();
  assert.equal(calls.windowsCreate.length, 1, '应调用 windows.create');
  assert.deepEqual(calls.windowsCreate[0], {
    url: EXT_URL + '?sourceTabId=4321',
    type: 'popup',
    width: 420,
    height: 680
  });
  assert.deepEqual(calls.tabsCreate, [], '窗口创建成功时不应再开普通标签页');
});

test('夸克适配：没有来源 tab 时不拼接参数', async () => {
  const { calls, listeners } = loadBackground({ ua: 'QuarkPC/7.5.4.1068' });
  listeners.click({});
  await flush();
  assert.equal(calls.windowsCreate[0].url, EXT_URL);
});

test('夸克适配：windows.create 失败时降级为标签页，仍不联网', async () => {
  for (const options of [
    { ua: 'QuarkPC/7.5.4.1068', windowsCreateThrows: true },
    { ua: 'QuarkPC/7.5.4.1068', windowsCreateRejects: true },
    { ua: 'QuarkPC/7.5.4.1068', noWindowsApi: true }
  ]) {
    const { calls, listeners } = loadBackground(options);
    listeners.click({ id: 99 });
    await flush();
    assert.equal(calls.tabsCreate.length, 1, '应降级为 tabs.create');
    assert.equal(calls.tabsCreate[0].url, EXT_URL + '?sourceTabId=99');
  }
});

test('Chrome / Edge：不改默认 Popup 行为，也不写 storage', () => {
  const { calls, listeners } = loadBackground({ ua: 'Mozilla/5.0 Chrome/144.0.0.0 Safari/537.36' });
  assert.deepEqual(calls.setPopup, [], '非夸克环境不得关闭默认 Popup');
  assert.equal(typeof listeners.click, 'function', '监听器仅作兜底，不改变默认 Popup');
  assert.deepEqual(calls.windowsCreate, []);
  assert.deepEqual(calls.tabsCreate, []);
});

test('静态边界：manifest 只多出夸克兼容 service worker，权限仍严格 storage', () => {
  const m = JSON.parse(read('manifest.json'));
  assert.deepEqual(m.permissions, ['storage']);
  assert.deepEqual(m.background, { service_worker: BACKGROUND_JS });
  assert.equal(m.action.default_popup, 'src/popup/popup.html');
  assert.ok(!m.host_permissions || m.host_permissions.length === 0);
  assert.ok(!m.optional_permissions);
  const code = read(BACKGROUND_JS).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
  ['fetch(', 'XMLHttpRequest', 'WebSocket', 'chrome.runtime.sendMessage']
    .forEach((needle) => assert.ok(!code.includes(needle), `后台不得出现 ${needle}`));
});
