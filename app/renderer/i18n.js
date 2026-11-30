'use strict';
// 轻量中/英双语词典 (UMD: 浏览器挂 window.i18n, Node 可直接 require 做键位一致性测试)
(function (root) {
  const DICT = {
    zh: {
      appTitle: 'GANSS GM108 改键工具',
      tabKeys: '按键映射',
      tabMacros: '宏库',
      tabTester: '按键测试',
      btnFactory: '一键还原',
      btnFactoryTitle: '清除键盘上所有改键, 恢复出厂默认',
      btnMacLabels: '⌘/⌥',
      btnMacLabelsTitle: '切换 Win/Alt 与 ⌘/⌥ 键帽标识',
      btnLangTitle: 'Switch to English',
      btnHelpTitle: '帮助 / 救援',
      detecting: '检测设备中…',
      notConnected: '未检测到 GM108 (请插好键盘)',
      bootMode: 'BOOT 救援模式 — 请用官方固件工具重刷',
      suspectBusy: '上次下发超时 — 请拔插键盘后再操作',
      connectedSuffix: ' 已连接',
      profileLabel: '配置档',
      currentKbState: '键盘当前状态',
      currentKbItem: '⌨ 键盘当前状态',
      btnNew: '新建',
      btnDup: '复制',
      btnImport: '导入…',
      btnExport: '导出…',
      btnDel: '删除',
      btnBundleExport: '导出配置包…',
      btnBundleImport: '导入配置包…',
      btnGkdbImport: '从老软件 .gkdb 导入…',
      btnSave: '保存',
      btnSaveAs: '另存为…',
      btnPresets: '场景模板',
      btnOverview: '已改键清单',
      legendRemap: '改键',
      legendMouse: '鼠标',
      legendMacro: '宏',
      legendCombo: '连击',
      legendMedia: '多媒体',
      legendDisable: '禁用',
      inspEmptyTitle: '点击键盘上的一个键',
      inspEmptyHint: '为它设置新功能。修改先进入草稿, 点右下角"写入到键盘"才会生效。',
      inspSwapBtn: '互换…',
      inspSwapTitle: '与另一个键互换当前映射',
      fnTitle: '功能',
      fnDefault: '默认',
      fnRemap: '键盘功能',
      fnMouse: '鼠标',
      fnMacro: '宏',
      fnCombo: '连击',
      fnShortcut: '快捷键',
      fnMedia: '多媒体',
      fnDisable: '禁用',
      btnApplyKey: '应用到草稿',
      applyBtn: '写入到键盘',
      statusReady: '就绪',
      macLibTitle: '宏库',
      macLibSub: '存放在键盘里, 所有配置档共用 · 100 槽',
      macNew: '+ 新建',
      macExpBtn: '导出宏库…',
      macImpBtn: '导入宏库…',
      macStorage: '存储空间',
      macEmptyTitle: '选择左侧的宏, 或点"+ 新建"',
      macEmptyHint: '录制一段按键 → 调整间隔 → 保存 → 在"按键映射"里把它绑到某个键上。',
      macNamePh: '宏名称',
      macDup: '复制',
      macDel: '删除此宏',
      macSave: '保存宏',
      macRecStart: '开始录制',
      macRecStop: '停止录制',
      macRecMouse: '同时录制鼠标点击/滚轮',
      macRecTip: '录制时键盘输入由本工具接管, 实时记录按下/释放和间隔。勾选鼠标后可在下方抓捕区录制点击与滚轮。',
      macRecMousePad: '鼠标录制抓捕区 (在此区域点击/滚轮)',
      macInsTitle: '插入步骤 (在选中行后, 或末尾)',
      macInsKey: '+ 按键',
      macInsCombo: '+ 组合键',
      macInsDelay: '+ 延时',
      macBatchTitle: '批量延时调整',
      macBatchUnify: '统一',
      macBatchHalf: '0.5× 加速',
      macBatchDouble: '2× 减速',
      macBatchTrim: '清尾延时',
      macStatTitle: '统计',
      macClear: '清空步骤',
      testerHint: '按下任意实体键，实时高亮键帽并查看系统收到的键码 / 修饰键 / 间隔（本页按键仅用于测试，不会触发改键写入）。',
      testerClear: '清除记录',
      testerCount: '已测按键: {n}',
      testerModTitle: '当前修饰键',
      helpTitle: '帮助 / 救援',
      helpClose: '关闭',
      modalCancel: '取消'
    },
    en: {
      appTitle: 'GANSS GM108 Remap Tool',
      tabKeys: 'Keymap',
      tabMacros: 'Macros',
      tabTester: 'Key Tester',
      btnFactory: 'Factory Reset',
      btnFactoryTitle: 'Clear all remaps/disables and restore factory defaults',
      btnMacLabels: '⌘/⌥',
      btnMacLabelsTitle: 'Toggle Win/Alt vs ⌘/⌥ keycap labels',
      btnLangTitle: '切换为中文',
      btnHelpTitle: 'Help / Recovery',
      detecting: 'Detecting device…',
      notConnected: 'GM108 not detected (plug in keyboard)',
      bootMode: 'BOOT Rescue Mode — Reflash with official tool',
      suspectBusy: 'Last write timed out — Replug keyboard first',
      connectedSuffix: ' Connected',
      profileLabel: 'Profile',
      currentKbState: 'Keyboard State',
      currentKbItem: '⌨ Keyboard State',
      btnNew: 'New',
      btnDup: 'Clone',
      btnImport: 'Import…',
      btnExport: 'Export…',
      btnDel: 'Delete',
      btnBundleExport: 'Export Bundle…',
      btnBundleImport: 'Import Bundle…',
      btnGkdbImport: 'Import .gkdb…',
      btnSave: 'Save',
      btnSaveAs: 'Save As…',
      btnPresets: 'Presets',
      btnOverview: 'Changes',
      legendRemap: 'Remap',
      legendMouse: 'Mouse',
      legendMacro: 'Macro',
      legendCombo: 'Sequence',
      legendMedia: 'Media',
      legendDisable: 'Disable',
      inspEmptyTitle: 'Click a key on the keyboard',
      inspEmptyHint: 'Configure its action. Changes stay in draft until you click "Write to Keyboard".',
      inspSwapBtn: 'Swap…',
      inspSwapTitle: 'Swap mapping with another key',
      fnTitle: 'Action',
      fnDefault: 'Default',
      fnRemap: 'Key / Combo',
      fnMouse: 'Mouse',
      fnMacro: 'Macro',
      fnCombo: 'Sequence',
      fnShortcut: 'Shortcut',
      fnMedia: 'Media',
      fnDisable: 'Disable',
      btnApplyKey: 'Apply to Draft',
      applyBtn: 'Write to Keyboard',
      statusReady: 'Ready',
      macLibTitle: 'Macro Library',
      macLibSub: 'Stored in keyboard, shared across profiles · 100 slots',
      macNew: '+ New',
      macExpBtn: 'Export…',
      macImpBtn: 'Import…',
      macStorage: 'Storage',
      macEmptyTitle: 'Select a macro on the left, or click "+ New"',
      macEmptyHint: 'Record keys → adjust delays → Save → bind to a key on Keymap.',
      macNamePh: 'Macro name',
      macDup: 'Clone',
      macDel: 'Delete',
      macSave: 'Save Macro',
      macRecStart: 'Start Recording',
      macRecStop: 'Stop Recording',
      macRecMouse: 'Also record mouse clicks/wheel',
      macRecTip: 'Keyboard input is captured during recording. When mouse recording is checked, click/scroll in the capture pad below.',
      macRecMousePad: 'Mouse capture pad (click / scroll here)',
      macInsTitle: 'Insert step (after selected row, or end)',
      macInsKey: '+ Key',
      macInsCombo: '+ Combo',
      macInsDelay: '+ Delay',
      macBatchTitle: 'Batch Delay Tools',
      macBatchUnify: 'Set All',
      macBatchHalf: '0.5× Faster',
      macBatchDouble: '2× Slower',
      macBatchTrim: 'Trim Tail',
      macStatTitle: 'Summary',
      macClear: 'Clear Steps',
      testerHint: 'Press any physical key to highlight its keycap and inspect OS events (code, key, modifiers, HID usage, delta ms).',
      testerClear: 'Clear Log',
      testerCount: 'Tested keys: {n}',
      testerModTitle: 'Active Modifiers',
      helpTitle: 'Help / Recovery',
      helpClose: 'Close',
      modalCancel: 'Cancel'
    }
  };

  let curLang = 'zh';
  try {
    const saved = typeof localStorage !== 'undefined' && localStorage.getItem('gm108-lang');
    if (saved === 'zh' || saved === 'en') curLang = saved;
  } catch {}

  function t(key, vars) {
    let s = (DICT[curLang] && DICT[curLang][key]) || DICT.zh[key] || key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) s = s.replaceAll('{' + k + '}', String(v));
    }
    return s;
  }

  function getLang() { return curLang; }

  function setLang(lang) {
    if (lang !== 'zh' && lang !== 'en') return;
    curLang = lang;
    try { if (typeof localStorage !== 'undefined') localStorage.setItem('gm108-lang', lang); } catch {}
    applyI18n();
  }

  function applyI18n() {
    if (typeof document === 'undefined') return;
    document.documentElement.lang = curLang === 'en' ? 'en' : 'zh-CN';
    document.querySelectorAll('[data-i18n]').forEach(el => {
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll('[data-i18n-title]').forEach(el => {
      el.title = t(el.dataset.i18nTitle);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
      el.placeholder = t(el.dataset.i18nPlaceholder);
    });
    const langBtn = document.getElementById('btn-lang');
    if (langBtn) langBtn.textContent = curLang === 'zh' ? 'EN' : '中';
  }

  const api = { DICT, t, getLang, setLang, applyI18n };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.i18n = api;
})(typeof window !== 'undefined' ? window : globalThis);
