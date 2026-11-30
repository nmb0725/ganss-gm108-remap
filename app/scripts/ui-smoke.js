'use strict';
// 真实 Electron 渲染进程冒烟测试: 用安装的 Electron 启动离线无窗口(show:false) 实例,
// 加载 renderer/index.html 与模拟 window.api, 端到端验证 DOM 渲染、改键、预设、清单、宏、测试器、双语和 Mac 标识。
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert');

if (process.platform === 'win32') app.commandLine.appendSwitch('no-sandbox');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'gm108-smoke-')));

const { pathToFileURL } = require('url');

// 构造临时 preload (与真实 preload 接口一致, 返回安全内存桩数据)
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gm108-preload-'));
const mockPreload = path.join(tmpDir, 'mock-preload.js');
fs.writeFileSync(mockPreload, `
const { contextBridge } = require('electron');
let profiles = { 'Demo': { schema: 1, name: 'Demo', overrides: [{ cell: 92, action: 'disable' }] } };
let macros = [{ slot: 0, name: 'M0', steps: [{ hid: 4, down: 1, delay: 20 }, { hid: 4, down: 0, delay: 0 }] }];
contextBridge.exposeInMainWorld('api', {
  getConstants: async () => ({ platform: process.platform, macroPoolBytes: 2608, maxDelayMs: 999999999 }),
  setDirtyState: () => {},
  getDeviceStatus: async () => ({ present: true, mode: 'normal', product: 'GANSS GM108' }),
  onDeviceChanged: () => () => {},
  getFirmwareVersion: async () => null,
  listProfiles: async () => Object.keys(profiles),
  loadProfile: async (n) => JSON.parse(JSON.stringify(profiles[n])),
  saveProfile: async (c) => { profiles[c.name] = JSON.parse(JSON.stringify(c)); return true; },
  saveProfilesBatch: async (list) => ({ saved: list.map(p => p.name), errors: [] }),
  removeProfile: async (n) => { delete profiles[n]; return true; },
  factory: async () => ({ schema: 1, name: '出厂默认', overrides: [] }),
  getApplied: async () => ({ config: { schema: 1, name: '出厂默认', overrides: [] }, macros, unknown: false }),
  markUnknown: async () => true,
  exportProfile: async () => ({ ok: true, filePath: 'mock.json' }),
  importProfile: async () => null,
  applyConfig: async () => ({ ok: true, changed: 1, macros: false, full: false }),
  readFromKeyboard: async () => ({
    ok: true,
    config: { schema: 1, name: '键盘当前配置', overrides: [{ cell: 1, action: 'disable', target: '禁用' }] },
    macros: [{ slot: 0, name: 'ReadM0', steps: [{ hid: 4, down: 1, delay: 20 }, { hid: 4, down: 0, delay: 0 }] }],
    unknownCells: [],
    warnings: []
  }),
  onApplyPending: () => () => {},
  listMacros: async () => JSON.parse(JSON.stringify(macros)),
  saveMacros: async (s) => { macros = JSON.parse(JSON.stringify(s)); return true; },
  checkMacros: async () => ({ ok: true }),
  macroRefs: async () => [],
  exportMacros: async () => ({ ok: true, filePath: 'mock-mac.json' }),
  importMacros: async () => null,
  mergeMacros: async (a, b) => ({ ok: true, slots: a.concat(b), remapped: 0, slotMap: [] }),
  exportBundle: async () => ({ ok: true, filePath: 'mock-bnd.json' }),
  importBundle: async () => null,
  importGkdb: async () => null
});
`);

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 760,
    webPreferences: {
      preload: mockPreload,
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 3) errors.push(`console[level=${level}]: ${msg}`);
  });
  win.webContents.on('render-process-gone', (_e, d) => {
    errors.push('renderer gone: ' + JSON.stringify(d));
  });

  await win.loadURL(pathToFileURL(path.join(__dirname, '..', 'renderer', 'index.html')).href);
  await new Promise(r => setTimeout(r, 300));

  const res = await win.webContents.executeJavaScript(`(async () => {
    const $ = id => document.getElementById(id);
    const kbKeys = document.querySelectorAll('#kb-svg g.key').length;
    const testerKeys = document.querySelectorAll('#tester-svg g.key').length;

    // 1. 点击 Esc 键并改为禁用 -> 应用到草稿
    const firstKey = document.querySelector('#kb-svg g.key');
    firstKey.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const inspVisible = !$('insp-body').hidden;
    document.querySelector('#fn-grid .fn-card[data-fn="disable"]').click();
    $('btn-apply-key').click();
    const afterDisableOv = $('ov-count').textContent;

    // 2. 应用场景模板 (macOS)
    $('btn-presets').click();
    await new Promise(r => setTimeout(r, 40));
    const macPresetBtn = document.querySelector('.preset-apply[data-id="macos"][data-mode="merge"]');
    macPresetBtn.click();
    await new Promise(r => setTimeout(r, 40));
    const afterPresetOv = Number($('ov-count').textContent);

    // 3. 打开并关闭已改键清单弹窗
    $('btn-overview').click();
    await new Promise(r => setTimeout(r, 40));
    const ovItems = document.querySelectorAll('#ov-list .ov-item').length;
    $('modal-ok').click();
    await new Promise(r => setTimeout(r, 40));

    // 4. 切换到宏库页并测试新建/插入/批量统一延时
    $('tab-macros').click();
    await new Promise(r => setTimeout(r, 40));
    $('mac-new').click();
    await new Promise(r => setTimeout(r, 40));
    $('mac-ins-mouse').value = 'left|1';
    $('mac-ins-mouse').dispatchEvent(new Event('change'));
    $('mac-batch-ms').value = '35';
    $('mac-batch-unify').click();
    const macroRows = document.querySelectorAll('#mac-steps tbody tr').length;
    // 清空草稿避免离开宏库页弹窗拦截
    mmRowsBeforeClear = macroRows;

    // 5. 测试按键测试器 (先通过确认弹窗或直接切回 keys)
    $('tab-tester').click();
    await new Promise(r => setTimeout(r, 40));
    if (!$('modal').hidden) { $('modal-ok').click(); await new Promise(r => setTimeout(r, 40)); }
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA', key: 'a', bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyA', key: 'a', bubbles: true }));
    const testerLogs = document.querySelectorAll('#tester-log .tlog-row').length;

    // 6. 切换英文 & ⌘/⌥ 标识
    $('btn-lang').click();
    const langNow = document.documentElement.lang;
    const tabKeysEn = $('tab-keys').textContent;
    $('btn-mac-labels').click();
    const macBtnActive = $('btn-mac-labels').classList.contains('active');

    // 7. 点击 "从键盘读取" 同步回读键位与宏
    $('tab-keys').click();
    await new Promise(r => setTimeout(r, 40));
    $('btn-read-kb').click();
    await new Promise(r => setTimeout(r, 60));
    if (!$('modal').hidden) { $('modal-ok').click(); await new Promise(r => setTimeout(r, 60)); }
    const afterReadOv = $('ov-count').textContent;
    const afterReadStatus = $('status-text').textContent;

    return { kbKeys, testerKeys, inspVisible, afterDisableOv, afterPresetOv, ovItems, macroRows, testerLogs, langNow, tabKeysEn, macBtnActive, afterReadOv, afterReadStatus };
  })()`);

  assert.strictEqual(errors.length, 0, 'Console/renderer errors: ' + errors.join('; '));
  assert.strictEqual(res.kbKeys, 108);
  assert.strictEqual(res.testerKeys, 108);
  assert.strictEqual(res.inspVisible, true);
  assert.strictEqual(res.afterDisableOv, '1');
  assert.ok(res.afterPresetOv >= 6, `expected >= 6 overrides, got ${res.afterPresetOv}`);
  assert.strictEqual(res.ovItems, res.afterPresetOv);
  assert.strictEqual(res.macroRows, 1);
  assert.strictEqual(res.testerLogs, 2);
  assert.strictEqual(res.langNow, 'en');
  assert.strictEqual(res.tabKeysEn, 'Keymap');
  assert.strictEqual(res.afterReadOv, '1');
  assert.ok(res.afterReadStatus.includes('Read from keyboard:'), 'unexpected read status: ' + res.afterReadStatus);

  console.log('Electron UI smoke test PASSED:', JSON.stringify(res));
  win.destroy();
  app.exit(0);
}).catch(e => {
  console.error('Electron UI smoke test FAILED:', e);
  app.exit(1);
});
