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
  getConstants: async () => ({ platform: process.platform, macroPoolBytes: 2544, maxDelayMs: 999999999 }),
  setDirtyState: () => {},
  getDeviceStatus: async () => ({ present: true, mode: 'normal', product: 'GANSS GM108' }),
  onDeviceChanged: () => () => {},
  getFirmwareVersion: async () => null,
  runDiagnostics: async () => ({
    ok: true,
    hbMs: 3,
    info: { vidHex: '0x0C45', pidHex: '0x8006', versionBytesHex: '16 01', versionGuess: '1.16', checksum: 0x35c },
    param: { byte0Hex: '0x0a', hasTrailer: true, checksum: 0x109 },
    keymap: { overrideCount: 1, unknownCellsCount: 0, hasTrailer: true, checksum: 0x1a3 },
    macros: { macroCount: 1, usedBytes: 24, maxBytes: 2544, warningsCount: 0, checksum: 0x2cd8 }
  }),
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
  applyConfig: async (_cfg, opts) => ({ ok: true, changed: 1, macros: false, full: false, verified: !!(opts && opts.verify) }),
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
    const lShiftCell = window.KEYBOARD.find(k => k.hid === 225)?.cell;
    const backslashCell = window.KEYBOARD.find(k => k.hid === 49)?.cell;
    const hasDupBundleBtns = !!($('btn-bundle-import') || $('btn-bundle-export'));
    const hasUnifiedImportExport = !!($('btn-import') && $('btn-export'));

    // 1. 点击 Esc 键并改为禁用 -> 应用到草稿
    const firstKey = document.querySelector('#kb-svg g.key');
    firstKey.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const inspVisible = !$('insp-body').hidden;
    document.querySelector('#fn-grid .fn-card[data-fn="disable"]').click();
    $('btn-apply-key').click();
    const afterDisableOv = $('ov-count').textContent;

    // 1b. 测试系统电源功能 (快捷键 -> 系统休眠) 应用与回显恢复
    const secondKey = document.querySelectorAll('#kb-svg g.key')[1];
    secondKey.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    document.querySelector('#fn-grid .fn-card[data-fn="shortcut"]').click();
    $('win-preset').value = 'sys|sleep|系统休眠';
    $('win-preset').dispatchEvent(new Event('change'));
    $('btn-apply-key').click();
    const sysActAfterApply = secondKey.dataset.act;
    firstKey.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    secondKey.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const sysShortcutRestored = document.querySelector('#fn-grid .fn-card[data-fn="shortcut"]').classList.contains('active')
      && $('win-preset').value === 'sys|sleep|系统休眠';
    document.querySelector('#fn-grid .fn-card[data-fn="default"]').click();
    $('btn-apply-key').click();
    firstKey.dispatchEvent(new MouseEvent('click', { bubbles: true }));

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

    // 4. 切换到宏库页并测试新建/插入/批量统一延时/未保存直接写入键盘
    $('tab-macros').click();
    await new Promise(r => setTimeout(r, 40));
    $('mac-new').click();
    await new Promise(r => setTimeout(r, 40));
    $('mac-ins-mouse').value = 'left|1';
    $('mac-ins-mouse').dispatchEvent(new Event('change'));
    $('mac-batch-ms').value = '35';
    $('mac-batch-unify').click();
    const macroRows = document.querySelectorAll('#mac-steps tbody tr').length;
    const macDirtyBeforeApply = $('mac-dirty-hint').textContent;
    const applyEnabledWithMacroDraft = !$('apply-btn').disabled;
    $('apply-btn').click();
    await new Promise(r => setTimeout(r, 40));
    if (!$('modal').hidden) { $('modal-ok').click(); await new Promise(r => setTimeout(r, 60)); }
    const applyStatusAfterWrite = $('status-text').textContent;
    const macDirtyAfterApply = $('mac-dirty-hint').textContent;
    const diffSummaryAfterApply = $('diff-summary').textContent;
    const dirtyHintAfterApply = $('dirty-hint').textContent;
    const syncBadgeOkAfterApply = $('sync-badge').classList.contains('ok');

    // 4b. 打开帮助页验证固件 Fn 速查表与只读设备体检
    $('btn-help').click();
    await new Promise(r => setTimeout(r, 40));
    const fnTableRows = document.querySelectorAll('#help-body-zh .fn-ref-table tbody tr').length;
    document.querySelector('#help-body-zh .btn-diag').click();
    await new Promise(r => setTimeout(r, 60));
    const diagText = document.querySelector('#help-body-zh .diag-result').textContent;
    const fwVerAfterDiag = $('fw-ver').textContent;
    $('help-close').click();
    await new Promise(r => setTimeout(r, 30));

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

    return {
      kbKeys, testerKeys, lShiftCell, backslashCell, hasDupBundleBtns, hasUnifiedImportExport,
      inspVisible, afterDisableOv, sysActAfterApply, sysShortcutRestored, afterPresetOv, ovItems,
      macroRows, macDirtyBeforeApply, applyEnabledWithMacroDraft,
      applyStatusAfterWrite, macDirtyAfterApply, diffSummaryAfterApply, dirtyHintAfterApply, syncBadgeOkAfterApply,
      fnTableRows, diagText, fwVerAfterDiag,
      testerLogs, langNow, tabKeysEn, macBtnActive, afterReadOv, afterReadStatus
    };
  })()`);

  assert.strictEqual(errors.length, 0, 'Console/renderer errors: ' + errors.join('; '));
  assert.strictEqual(res.kbKeys, 108);
  assert.strictEqual(res.testerKeys, 108);
  assert.strictEqual(res.lShiftCell, 73);
  assert.strictEqual(res.backslashCell, 67);
  assert.strictEqual(res.hasDupBundleBtns, false);
  assert.strictEqual(res.hasUnifiedImportExport, true);
  assert.strictEqual(res.inspVisible, true);
  assert.strictEqual(res.afterDisableOv, '1');
  assert.strictEqual(res.sysActAfterApply, 'system');
  assert.strictEqual(res.sysShortcutRestored, true);
  assert.ok(res.afterPresetOv >= 6, `expected >= 6 overrides, got ${res.afterPresetOv}`);
  assert.strictEqual(res.ovItems, res.afterPresetOv);
  assert.strictEqual(res.macroRows, 1);
  assert.ok(res.macDirtyBeforeApply.length > 0, 'expected non-empty mac-dirty-hint before apply');
  assert.strictEqual(res.applyEnabledWithMacroDraft, true);
  assert.ok(res.applyStatusAfterWrite.includes('回读校验通过'), 'expected verified tag in status: ' + res.applyStatusAfterWrite);
  assert.strictEqual(res.macDirtyAfterApply, '');
  assert.strictEqual(res.diffSummaryAfterApply, '');
  assert.strictEqual(res.dirtyHintAfterApply, '');
  assert.strictEqual(res.syncBadgeOkAfterApply, true);
  assert.ok(res.fnTableRows >= 8, 'expected >= 8 rows in firmware Fn table');
  assert.ok(res.diagText.includes('0x0C45') && res.diagText.includes('1.16'), 'unexpected diagText: ' + res.diagText);
  assert.ok(res.fwVerAfterDiag.includes('1.16'), 'unexpected fwVerAfterDiag: ' + res.fwVerAfterDiag);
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
