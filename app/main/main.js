const { app, BrowserWindow, ipcMain, dialog, screen, Menu } = require('electron');
const path = require('path');
const fs = require('fs');

// 关闭 Chromium 子进程沙箱 (2026-11-24 用户要求, 便于直接运行 win-unpacked\ 里的程序):
//   在这台电脑上从 L: 盘启动时沙箱起不来, GPU / 渲染进程一启动就退出, 表现为闪退。
//   必须在 app ready 之前调用。风险评估: 界面只加载本地文件 (CSP default-src 'self'),
//   contextIsolation 开启、nodeIntegration 关闭, 不加载任何网页, 关闭沙箱的影响很小。
// 只在 Windows 上关 (macOS / Linux 上 Chromium 沙箱正常, 没必要放弃这层隔离)。
if (process.platform === 'win32') app.commandLine.appendSwitch('no-sandbox');

// 通过环境变量 GM108_DISABLE_GPU=1 关闭硬件加速 (界面只有 SVG, 关掉无影响)
if (process.env.GM108_DISABLE_GPU === '1' || process.argv.includes('--disable-gpu')) {
  app.disableHardwareAcceleration();
}

const { createDeviceMonitor } = require('./device-watcher');
const {
  ConfigStore, MacroStore, factoryDefault, validateConfig, sanitizeProfileName,
  exportMacroLibraryText, importMacroLibraryText,
  exportBundleText, importBundleText, importProfileOrBundleText, mergeMacros
} = require('./config-store');
const { buildKeymap, buildMacroSegments, decodeKeymap, decodeMacroSegment, decodeDeviceInfo, MACRO_POOL_BYTES, MAX_DELAY_MS } = require('./protocol');
const { parseGkdb } = require('./gkdb-importer');
const { createWorkerRunner } = require('./worker-runner');
const { readAppliedDoc, writeAppliedDoc, markUnknown, planApply, appliedAfter } = require('./apply-service');

// 单实例锁: 防止两个实例同时操作键盘 (修复审查 #6: quit 是异步的, 必须立即退出, 不能继续注册 IPC)
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let win = null;
// 设备监视: 异步单航班枚举, 不阻塞主线程 (主线程卡住 = 整个窗口失去响应)
const watcher = createDeviceMonitor();
const findGm108 = () => watcher.refresh();
let store = null;
let macroStore = null;
let appliedFile = null;
let applying = false;
let rendererDirty = false;
let forceClose = false;
// 下发硬超时后: worker 可能仍阻塞在 native 调用里占着设备句柄。直到观察到键盘拔插才允许再次打开设备 (修复审查 #3)
let suspectDeviceBusy = false;
let sawUnplugSinceSuspect = false;

const send = (ch, ...a) => { if (win && !win.isDestroyed()) win.webContents.send(ch, ...a); };

// HID 阻塞调用一律进 worker 线程, 主进程事件循环不冻结
const runHidWorker = createWorkerRunner({ onPending: () => send('apply:pending') });

function installMacMenu() {
  if (process.platform !== 'darwin') return;
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about', label: '关于 GM108 Remap' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit', label: '退出 GM108 Remap' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    }
  ];
  if (!app.isPackaged) {
    template.push({
      label: '开发',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' }
      ]
    });
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  // 默认尺寸按屏幕可用区域收缩 (高 DPI 缩放下 1080p 只有约 720 逻辑像素高, 固定 860 会被裁掉底部)
  const wa = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.min(1360, wa.width - 40),
    height: Math.min(780, wa.height - 40), // 键盘功能面板内容变少后, 默认窗口高度从 900 下调
    minWidth: 1000,
    minHeight: 560,
    center: true,
    title: 'GANSS GM108 改键工具',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    backgroundColor: '#16181d',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.on('close', (e) => {
    if (applying) {
      e.preventDefault();
      dialog.showMessageBox(win, {
        type: 'warning',
        title: '正在写入键盘',
        message: '正在向键盘写入固件配置，请等待完成后再关闭窗口，避免中断写入。'
      });
      return;
    }
    if (rendererDirty && !forceClose) {
      e.preventDefault();
      dialog.showMessageBox(win, {
        type: 'question',
        buttons: ['取消', '直接退出'],
        defaultId: 0,
        cancelId: 0,
        title: '有未保存的修改',
        message: '当前草稿或宏库中有未保存的修改，确定要退出吗？'
      }).then(res => {
        if (res.response === 1) {
          forceClose = true;
          if (win && !win.isDestroyed()) win.close();
        }
      }).catch(() => {});
    }
  });
  win.on('closed', () => { win = null; forceClose = false; });
}

app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

app.on('before-quit', (e) => {
  if (applying) e.preventDefault();
});

app.whenReady().then(() => {
  store = new ConfigStore(path.join(app.getPath('userData'), 'profiles'));
  macroStore = new MacroStore(path.join(app.getPath('userData'), 'macros.json'));
  appliedFile = path.join(app.getPath('userData'), 'applied.json');
  installMacMenu();
  createWindow();
  watcher.start(status => {
    if (suspectDeviceBusy) {
      if (!status.present) sawUnplugSinceSuspect = true;
      else if (sawUnplugSinceSuspect) { suspectDeviceBusy = false; sawUnplugSinceSuspect = false; }
    }
    send('device:changed', { ...status, suspectBusy: suspectDeviceBusy });
  });
});

app.on('window-all-closed', () => {
  watcher.stop();
  app.quit();
});

ipcMain.on('app:dirty-state', (_e, dirty) => { rendererDirty = !!dirty; });
ipcMain.handle('app:constants', () => ({
  platform: process.platform,
  macroPoolBytes: MACRO_POOL_BYTES,
  maxDelayMs: MAX_DELAY_MS
}));

// ---- 设备 ----
// 渲染层查询状态: 优先返回缓存, 不额外触发枚举 (还没有结果时才等第一次枚举)
ipcMain.handle('device:get-status', async () => {
  const cur = watcher.current();
  const st = cur.pending ? await watcher.refresh() : cur;
  return { ...st, suspectBusy: suspectDeviceBusy };
});
// 固件 0x4EB0 已证实 04 02 [5..8] 为 32-bit 校验和而非版本, 连接时不再发送无效探测。设备信息改由"只读设备体检"(04 05)读取
ipcMain.handle('device:version', () => null);

// ---- 配置档 ----
ipcMain.handle('cfg:list', () => store.list());
ipcMain.handle('cfg:load', (_e, name) => store.load(name));
ipcMain.handle('cfg:save', (_e, cfg) => { store.save(cfg); return true; });
ipcMain.handle('cfg:save-batch', (_e, profiles) => {
  const existing = store.list();
  const saved = [], errors = [];
  for (const p of (profiles || [])) {
    try {
      const name = sanitizeProfileName(p.name, existing);
      const copy = { schema: 1, name, overrides: p.overrides || [] };
      store.save(copy);
      existing.push(name);
      saved.push(name);
    } catch (e) {
      errors.push(`${p && p.name ? p.name : '?'}: ${e.message}`);
    }
  }
  return { saved, errors };
});
ipcMain.handle('cfg:remove', (_e, name) => { store.remove(name); return true; });
ipcMain.handle('cfg:factory', () => factoryDefault());
ipcMain.handle('cfg:applied', () => {
  const d = readAppliedDoc(appliedFile);
  return { config: d.config, macros: d.macros, unknown: d.unknown, reason: d.reason };
});
// 修复审查 5.2: 用过老软件/换过电脑 => 本地基线不可信, 手动标记未知, 下次自动全量下发
ipcMain.handle('cfg:mark-unknown', () => { markUnknown(appliedFile, '用户手动标记'); return true; });

// ---- 宏库 (设备全局, 与配置档无关) ----
ipcMain.handle('macro:list', () => macroStore.load());
ipcMain.handle('macro:save', (_e, slots) => { macroStore.save(slots); return true; });
ipcMain.handle('macro:refs', (_e, slot) => store.macroRefs(slot));
// 修复审查 #21: 保存前用协议层同一套编码检查容量/合法性
ipcMain.handle('macro:check', (_e, slots) => {
  try { buildMacroSegments(slots); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('cfg:export', async (_e, cfg) => {
  try {
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: '导出配置档', defaultPath: (cfg.name || 'ganss-config') + '.json',
      filters: [{ name: 'GM108 配置', extensions: ['json'] }]
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    fs.writeFileSync(filePath, store.exportText(cfg));
    return { ok: true, filePath };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
ipcMain.handle('cfg:import', async () => {
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: '导入配置档 / 配置包', filters: [{ name: 'GM108 配置 / 配置包', extensions: ['json'] }], properties: ['openFile']
    });
    if (canceled || !filePaths.length) return null;
    const text = fs.readFileSync(filePaths[0], 'utf8');
    const res = importProfileOrBundleText(text);
    return { kind: res.kind, config: res.profile, profile: res.profile, macros: res.macros, badName: res.badName, error: res.error };
  } catch (e) {
    return { error: e.message };
  }
});

// ---- 宏库导出 / 导入 / 合并 ----
ipcMain.handle('macro:export', async (_e, slots) => {
  try {
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: '导出宏库', defaultPath: 'gm108-macros.json',
      filters: [{ name: 'GM108 宏库', extensions: ['json'] }]
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    fs.writeFileSync(filePath, exportMacroLibraryText(slots));
    return { ok: true, filePath };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
ipcMain.handle('macro:import', async () => {
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: '导入宏库', filters: [{ name: 'GM108 宏库', extensions: ['json'] }], properties: ['openFile']
    });
    if (canceled || !filePaths.length) return null;
    const text = fs.readFileSync(filePaths[0], 'utf8');
    return { slots: importMacroLibraryText(text) };
  } catch (e) {
    return { error: e.message };
  }
});
ipcMain.handle('macro:merge', (_e, existing, incoming, mode) => {
  try {
    const res = mergeMacros(existing, incoming, mode);
    return { ok: true, slots: res.slots, remapped: res.remapped, slotMap: [...res.slotMap.entries()] };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ---- 配置包 (配置档 + 关联宏) 与老软件 .gkdb 导入 ----
ipcMain.handle('bundle:export', async (_e, cfg, opts = {}) => {
  try {
    const lib = macroStore.load();
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: '导出配置包 (配置档 + 宏)', defaultPath: (cfg.name || 'ganss-bundle') + '.gm108.json',
      filters: [{ name: 'GM108 配置包', extensions: ['json'] }]
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    fs.writeFileSync(filePath, exportBundleText(cfg, lib, opts));
    return { ok: true, filePath };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
ipcMain.handle('bundle:import', async () => {
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: '导入配置包', filters: [{ name: 'GM108 配置包', extensions: ['json'] }], properties: ['openFile']
    });
    if (canceled || !filePaths.length) return null;
    const text = fs.readFileSync(filePaths[0], 'utf8');
    return importBundleText(text);
  } catch (e) {
    return { error: e.message };
  }
});
ipcMain.handle('gkdb:import', async () => {
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: '选择老软件数据库 (GamingKeyboard.gkdb)',
      filters: [{ name: 'GM108 数据库', extensions: ['gkdb', 'db', 'sqlite'] }, { name: '所有文件', extensions: ['*'] }],
      properties: ['openFile']
    });
    if (canceled || !filePaths.length) return null;
    return parseGkdb(filePaths[0]);
  } catch (e) {
    return { error: e.message };
  }
});

// ---- 下发 (安全流程) ----
ipcMain.handle('keymap:apply', async (_e, cfg, opts = {}) => {
  if (applying) return { ok: false, error: '已有下发在进行' };
  if (suspectDeviceBusy) return { ok: false, error: '上次下发超时, 键盘可能仍被占用。请拔插键盘后再试' };
  try { validateConfig(cfg, { requireName: false }); } catch (e) { return { ok: false, error: e.message }; }
  const prevDoc = readAppliedDoc(appliedFile);
  let lib;
  try { lib = macroStore.load(); } catch (e) { return { ok: false, error: '宏库读取失败: ' + e.message }; }
  const effectiveLib = opts.clearMacros ? [] : lib;
  const plan = planApply({
    cfg,
    prevDoc,
    lib: effectiveLib,
    force: !!opts.force,
    forceKeymap: !!opts.forceKeymap,
    forceMacros: opts.clearMacros ? true : (opts.forceKeymap ? false : undefined)
  });
  if (plan.nothing) return { ok: false, error: '没有需要下发的变更' };
  const s = await findGm108();
  if (s.mode === 'boot') return { ok: false, error: '键盘处于 BOOT 救援模式, 禁止下发' };
  if (!s.present) return { ok: false, error: '未检测到键盘' };
  // 宏库是全局的、配置档可导入导出 => 可能出现绑定指向空槽, 下发前拦截
  const libSlots = new Set(effectiveLib.map(m => m.slot));
  const badBind = (cfg.overrides || []).find(o => o.action === 'macro' && !libSlots.has(o.slot | 0));
  if (badBind) return { ok: false, error: `格 ${badBind.cell} 绑定的宏槽 ${badBind.slot} 在宏库中不存在, 请先"管理宏库…"新建该槽或把该键改绑/恢复默认` };
  let seg, macroSeg = null;
  try {
    seg = buildKeymap(cfg);
    if (plan.macrosChanged) macroSeg = buildMacroSegments(effectiveLib);
  } catch (e) { return { ok: false, error: e.message }; }
  applying = true;
  watcher.pause();
  try {
    const r = await runHidWorker('apply', s.path, {
      segHex: seg.toString('hex'),
      macro15Hex: macroSeg && macroSeg.seg15.toString('hex'),
      macro17Hex: macroSeg && macroSeg.seg17.toString('hex'),
      verify: !!opts.verify
    });
    if (r.stuck) { suspectDeviceBusy = true; sawUnplugSinceSuspect = false; }
    let warn = null;
    if (r.ok && opts.clearMacros) {
      try { macroStore.save([]); } catch (e) { warn = '键盘已清空宏，但本地宏库清理失败: ' + e.message; }
    }
    const doc = appliedAfter({ result: r, cfg, lib: effectiveLib, prevDoc, macrosWritten: !!macroSeg });
    if (doc) {
      try { writeAppliedDoc(appliedFile, doc); }
      catch (e) { warn = (warn ? warn + '；' : '') + '本地状态文件写入失败: ' + e.message; }
    }
    if (!r.ok) return { ok: false, error: r.error, stuck: !!r.stuck, unknown: !!(doc && doc.unknown), warn };
    return { ok: true, changed: plan.changed, macros: !!macroSeg, full: plan.full, verified: !!(r.result && r.result.verified), warn };
  } finally {
    applying = false;
    watcher.resume();
  }
});

// ---- 只读回读 (04 10 键位 + 04 14 宏库, 带 32-bit 校验和验证) ----
ipcMain.handle('keymap:read', async () => {
  if (applying) return { ok: false, error: '已有下发或读取在进行' };
  if (suspectDeviceBusy) return { ok: false, error: '上次操作超时, 键盘可能仍被占用。请拔插键盘后再试' };
  const s = await findGm108();
  if (s.mode === 'boot') return { ok: false, error: '键盘处于 BOOT 救援模式, 无法读取' };
  if (!s.present) return { ok: false, error: '未检测到键盘' };
  applying = true;
  watcher.pause();
  try {
    const r = await runHidWorker('read', s.path, {}, 35000);
    if (r.stuck) { suspectDeviceBusy = true; sawUnplugSinceSuspect = false; }
    if (!r.ok) return { ok: false, error: r.error, stuck: !!r.stuck };
    const km = decodeKeymap(Buffer.from(r.result.keymapHex, 'hex'));
    const mac = decodeMacroSegment(Buffer.from(r.result.macroHex, 'hex'));
    let localBySlot = new Map();
    try {
      for (const m of macroStore.load()) localBySlot.set(m.slot, m);
    } catch {}
    const macros = mac.macros.map(m => {
      const local = localBySlot.get(m.slot);
      const sameSteps = local && JSON.stringify(local.steps) === JSON.stringify(m.steps);
      return sameSteps ? { ...m, name: local.name } : m;
    });
    const config = { schema: 1, name: '键盘当前配置', overrides: km.overrides };
    let warn = null;
    try {
      macroStore.save(macros);
    } catch (e) {
      warn = '读取成功但本地宏库保存失败: ' + e.message;
    }
    try {
      writeAppliedDoc(appliedFile, { at: Date.now(), config, macros });
    } catch (e) {
      warn = (warn ? warn + '；' : '') + '本地状态文件更新失败: ' + e.message;
    }
    return {
      ok: true,
      config,
      macros,
      hasTrailer: km.hasTrailer,
      macroHasTrailer: mac.hasTrailer,
      unknownCells: km.unknownCells,
      warnings: mac.warnings,
      keymapChecksum: r.result.keymapChecksum,
      macroChecksum: r.result.macroChecksum,
      warn
    };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  } finally {
    applying = false;
    watcher.resume();
  }
});

// ---- 只读设备体检 (04 05 设备信息 + 04 16 参数段 + 04 10 键位 + 04 14 宏库, 不改本地文件) ----
ipcMain.handle('device:diagnostics', async () => {
  if (applying) return { ok: false, error: '已有下发或读取在进行' };
  if (suspectDeviceBusy) return { ok: false, error: '上次操作超时, 键盘可能仍被占用。请拔插键盘后再试' };
  const s = await findGm108();
  if (s.mode === 'boot') return { ok: false, error: '键盘处于 BOOT 救援模式, 无法体检' };
  if (!s.present) return { ok: false, error: '未检测到键盘' };
  applying = true;
  watcher.pause();
  try {
    const r = await runHidWorker('diagnostics', s.path, {}, 40000);
    if (r.stuck) { suspectDeviceBusy = true; sawUnplugSinceSuspect = false; }
    if (!r.ok) return { ok: false, error: r.error, stuck: !!r.stuck };
    const infoBuf = Buffer.from(r.result.infoHex, 'hex');
    const info = decodeDeviceInfo(infoBuf);
    const paramBuf = Buffer.from(r.result.paramHex, 'hex');
    const paramByte0Hex = paramBuf.length ? '0x' + paramBuf[0].toString(16).padStart(2, '0') : null;
    const paramHasTrailer = paramBuf.length >= 64 && paramBuf[62] === 0xaa && paramBuf[63] === 0x55;
    const km = decodeKeymap(Buffer.from(r.result.keymapHex, 'hex'));
    const mac = decodeMacroSegment(Buffer.from(r.result.macroHex, 'hex'));
    const usedBytes = mac.macros.reduce((sum, m) => sum + 8 + m.steps.reduce((n, st) => (
      n + (st.wait != null ? 4 * Math.ceil((st.wait || 0) / 0x0FFFFFFF) : 4 + 4 * Math.ceil((st.delay || 0) / 0x0FFFFFFF))
    ), 0), 0);
    return {
      ok: true,
      hbMs: r.result.hbMs,
      info: { ...info, checksum: r.result.infoChecksum },
      param: { byte0Hex: paramByte0Hex, hasTrailer: paramHasTrailer, checksum: r.result.paramChecksum },
      keymap: {
        overrideCount: km.overrides.length,
        unknownCellsCount: km.unknownCells.length,
        hasTrailer: km.hasTrailer,
        checksum: r.result.keymapChecksum
      },
      macros: {
        macroCount: mac.macros.length,
        usedBytes,
        maxBytes: MACRO_POOL_BYTES,
        warningsCount: mac.warnings.length,
        checksum: r.result.macroChecksum
      }
    };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  } finally {
    applying = false;
    watcher.resume();
  }
});
