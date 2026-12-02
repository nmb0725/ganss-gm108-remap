'use strict';
/* global KEYBOARD */
const $ = id => document.getElementById(id);
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// 单格/宏库变更签名: 与主进程共用 renderer/entry-sig.js (修复审查 #9)
const entrySig = window.entrySig;
const macroLibSig = window.macroLibSig;

const { CODE_MAP, MOD_BIT, MOD_HID, MOUSE_LABEL, CHIP_DEFS, modsLabel } = window.keymapCodes;
const { createKeyboardSvg, refreshKeyFace, refreshAllFaces, shortName } = window.keyboardView;
const i18n = window.i18n;

// ---- 全局状态 ----
let config = null;          // 正在编辑的配置 {schema,name,overrides}
let applied = null;         // 已下发到键盘的配置
let appliedMacros;          // 已下发到键盘的宏库; undefined=老档无此字段(设备宏状态未知)
let currentProfile = null;
let selKey = null;
let swapSource = null;
let device = { present: false };
let busy = false;           // 下发/还原进行中: 锁定写入相关按钮, 不查询固件版本 (修复审查 #17)
let appliedUnknown = false; // 键盘实际状态未知: 下次下发自动全量
let savedSnapshot = '[]';   // 当前草稿载入/保存时的 overrides 快照
let macLabels = false;      // Win/Alt vs ⌘/⌥ 键帽标识

const keyNameByCell = new Map(KEYBOARD.filter(k => k.cell != null).map(k => [k.cell, shortName(k)]));
const keyByCell = new Map(KEYBOARD.filter(k => k.cell != null).map(k => [k.cell, k]));
const FN_CELL = 96;

const draftDirty = () => !!config && JSON.stringify(config.overrides) !== savedSnapshot;
const actionOf = cell => ((config && config.overrides) || []).find(o => o.cell === cell)?.action || 'default';

const diffList = () => {
  const ap = new Map(((applied && applied.overrides) || []).filter(o => o.action !== 'default').map(o => [o.cell, entrySig(o)]));
  const cu = new Map(((config && config.overrides) || []).filter(o => o.action !== 'default').map(o => [o.cell, o]));
  const out = [];
  for (const [cell, o] of cu) if (ap.get(cell) !== entrySig(o)) out.push({ ...o, change: 'set' });
  for (const cell of ap.keys()) if (!cu.has(cell)) out.push({ cell, action: 'default', change: 'revert' });
  return out;
};

async function confirmDiscard(what) {
  if (!draftDirty()) return true;
  return askDialog({
    title: '放弃未保存的修改?',
    bodyHTML: `当前草稿有未保存的修改, ${esc(what)}将丢弃它们。<br>需要保留请先点"取消", 再"保存"或"另存为"。`,
    okText: '放弃修改',
    danger: true
  });
}

// ---- 状态栏 ----
let statusTimer = null;
function setStatus(msg, cls) {
  const el = $('status-text');
  el.textContent = msg;
  el.className = cls || '';
  clearTimeout(statusTimer);
  if (cls === 'ok') statusTimer = setTimeout(() => { el.className = ''; }, 6000);
}

// ---- 通用应用内弹窗 ----
function askDialog({ title, bodyHTML = '', input = null, okText = '确定', danger = false, hideCancel = false }) {
  return new Promise(resolve => {
    $('modal-title').textContent = title;
    $('modal-body').innerHTML = bodyHTML;
    $('modal-input-row').hidden = !input;
    $('modal-input').value = input ? (input.value || '') : '';
    $('modal-ok').textContent = okText;
    $('modal-ok').classList.toggle('danger', danger);
    $('modal-cancel').hidden = !!hideCancel;
    $('modal').hidden = false;
    if (input) setTimeout(() => $('modal-input').focus(), 0);
    const onKey = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
      else if (e.key === 'Enter' && input && document.activeElement === $('modal-input')) { e.preventDefault(); ok(); }
    };
    const done = v => {
      $('modal').hidden = true;
      $('modal-cancel').hidden = false;
      $('modal-ok').onclick = $('modal-cancel').onclick = null;
      document.removeEventListener('keydown', onKey, true);
      resolve(v);
    };
    const cancel = () => done(input ? null : false);
    const ok = () => done(input ? ($('modal-input').value.trim() || null) : true);
    document.addEventListener('keydown', onKey, true);
    $('modal-cancel').onclick = cancel;
    $('modal-ok').onclick = ok;
  });
}

// ---- 宏库 & 按键测试器实例 ----
const macroEditor = window.createMacroEditor({
  $, askDialog, setStatus, esc, keyNameByCell,
  getCurrentProfile: () => currentProfile,
  onLibChanged: () => { populateMacroPick(); refreshAllFaces({ config, macLabels }); markDirty(); },
  onDirtyChanged: () => { markDirty(); }
});
macroEditor.bindHost({
  getOverrides: () => (config && config.overrides) || [],
  removeMacroBindings: slot => {
    if (!config || !Array.isArray(config.overrides)) return;
    config.overrides = config.overrides.filter(o => !(o.action === 'macro' && o.slot === slot));
  }
});

const keyTester = window.createKeyTester({ $ });

function syncDirtyToMain() {
  if (window.api && window.api.setDirtyState) {
    window.api.setDirtyState(draftDirty() || macroEditor.isDirty());
  }
}

// ---- 键盘渲染 & 互换模式 ----
function cancelSwapMode() {
  if (!swapSource) return;
  if (swapSource._g) swapSource._g.classList.remove('swap-src');
  swapSource = null;
  $('keyboard').classList.remove('swap-mode');
  $('swap-banner').hidden = true;
}

function effectiveMapping(k) {
  const ov = (config.overrides || []).find(o => o.cell === k.cell);
  if (ov) {
    const copy = { ...ov };
    delete copy.cell;
    return copy;
  }
  if (k.hid == null) return null;
  if (k.hid >= 0xe0 && k.hid <= 0xe7) {
    return { action: 'remap', mod: 1 << (k.hid - 0xe0), hid: null, target: shortName(k) };
  }
  return { action: 'remap', mod: 0, hid: k.hid, target: shortName(k) };
}

function sameAsDefault(k, mapping) {
  if (!mapping || mapping.action === 'default') return true;
  if (mapping.action !== 'remap' || k.hid == null) return false;
  if (k.hid >= 0xe0 && k.hid <= 0xe7) {
    return mapping.hid == null && (mapping.mod | 0) === (1 << (k.hid - 0xe0));
  }
  return (mapping.mod | 0) === 0 && mapping.hid === k.hid;
}

function performSwap(k1, k2) {
  const m1 = effectiveMapping(k1);
  const m2 = effectiveMapping(k2);
  if (!m1 || !m2) {
    setStatus('其中一个键出厂没有标准 HID 键码，无法与默认键互换', 'err');
    return;
  }
  config.overrides = config.overrides.filter(o => o.cell !== k1.cell && o.cell !== k2.cell);
  if (!sameAsDefault(k1, m2)) config.overrides.push({ cell: k1.cell, ...m2 });
  if (!sameAsDefault(k2, m1)) config.overrides.push({ cell: k2.cell, ...m1 });
  refreshKeyFace(k1, { config, macLabels });
  refreshKeyFace(k2, { config, macLabels });
  markDirty();
  if (selKey) selectKey(k2, k2._g);
  setStatus(`已互换 ${shortName(k1)} ↔ ${shortName(k2)} (已加入草稿)`, 'ok');
}

function renderKeyboard() {
  createKeyboardSvg($('kb-svg'), {
    bindToGlobal: true,
    clipPrefix: 'kbclip',
    onClick: (k, g) => {
      if (swapSource) {
        if (k.cell == null) { setStatus('该键格号未定，不能作为互换目标', 'err'); return; }
        if (k.cell === swapSource.cell) { cancelSwapMode(); return; }
        const src = swapSource;
        cancelSwapMode();
        performSwap(src, k);
        return;
      }
      selectKey(k, g);
    }
  });
  refreshAllFaces({ config, macLabels });
}

// ---- 属性面板 ----
const capBox = $('remap-capture');
let capturing = false, liveMod = 0, pressedMod = 0, captured = null;

function normOv(ov) {
  let mod = 0, hid = null;
  if (ov.mod != null) mod = ov.mod | 0;
  if (ov.hid != null && ov.hid < 0xe0) hid = ov.hid;
  else if (ov.hid >= 0xe0 && ov.hid <= 0xe7 && !mod) mod = 1 << (ov.hid - 0xe0);
  const target = ov.target || '';
  const modOnly = mod && hid == null;
  const parts = target.split(' + ');
  return { mod, hid, target, mods: modOnly ? 0 : mod, keyLabel: modOnly ? target : parts[parts.length - 1] };
}

function renderRemapSlots() {
  const mod = capturing ? liveMod : (captured ? (captured.mods || 0) : 0);
  capBox.classList.toggle('mod', mod !== 0);
  document.querySelectorAll('#mod-chips .chip').forEach(c => {
    const [baseName, l, r] = CHIP_DEFS[Number(c.dataset.i)];
    const name = macLabels && baseName === 'Win' ? '⌘ Cmd' : (macLabels && baseName === 'Alt' ? '⌥ Alt' : baseName);
    const on = mod & (l | r);
    c.classList.toggle('on', !!on);
    c.textContent = (on && !(mod & l) && (mod & r)) ? '右' + baseName : name;
  });
  if (capturing) capBox.value = liveMod ? i18n.t('remapCapModWait') : i18n.t('remapCapWait');
  else capBox.value = captured ? (captured.keyLabel || captured.target || '') : '';
}

let fnSel = 'default';
const FN_HINT_KEY = {
  default: 'fnHintDefault',
  disable: 'fnHintDisable',
  remap: 'fnHintRemap',
  mouse: 'fnHintMouse',
  macro: 'fnHintMacro',
  combo: 'fnHintCombo',
  media: 'fnHintMedia',
  shortcut: 'fnHintShortcut'
};
function renderFnPanel() {
  $('fn-hint').textContent = FN_HINT_KEY[fnSel] ? i18n.t(FN_HINT_KEY[fnSel]) : '';
  document.querySelectorAll('#fn-grid .fn-card').forEach(c => c.classList.toggle('active', c.dataset.fn === fnSel));
  $('fn-remap').hidden = fnSel !== 'remap';
  $('fn-mouse').hidden = fnSel !== 'mouse';
  $('fn-combo').hidden = fnSel !== 'combo';
  $('fn-macro').hidden = fnSel !== 'macro';
  $('fn-media').hidden = fnSel !== 'media';
  $('fn-shortcut').hidden = fnSel !== 'shortcut';
}

let shortcutPick = null, mousePick = null, mediaPick = null, comboCap = null;
$('win-preset').addEventListener('change', e => {
  const v = e.target.value;
  if (!v) { shortcutPick = null; return; }
  if (v.startsWith('sys|')) {
    const [, code, target] = v.split('|');
    shortcutPick = { system: code, target };
    setStatus('已选系统电源键: ' + target + ' — 点"应用到草稿"', 'ok');
    return;
  }
  const [mod, hid, target] = v.split('|');
  shortcutPick = { mod: Number(mod), hid: Number(hid), target };
  setStatus('已选快捷键: ' + target + ' — 点"应用到草稿"', 'ok');
});
document.querySelectorAll('#fn-grid .fn-card').forEach(c => c.addEventListener('click', () => {
  if (c.classList.contains('off')) { setStatus(`「${c.textContent.trim()}」: ${c.title || 'GM108 固件不支持此功能'}`, 'err'); return; }
  fnSel = c.dataset.fn;
  renderFnPanel();
}));
$('remap-special').addEventListener('change', e => {
  const v = e.target.value;
  e.target.selectedIndex = 0;
  if (!v) return;
  const [mod, hid, target] = v.split('|');
  captured = { mod: Number(mod), hid: Number(hid), target, mods: Number(mod), keyLabel: target.split(' + ').pop() };
  renderRemapSlots();
  setStatus('目标键: ' + target + ' — 点"应用到草稿"', 'ok');
});
$('mouse-pick').addEventListener('change', e => {
  const v = e.target.value;
  mousePick = v ? { button: v, target: MOUSE_LABEL[v] } : null;
  if (mousePick) setStatus('已选鼠标功能: ' + mousePick.target + ' — 点"应用到草稿"', 'ok');
});
$('media-pick').addEventListener('change', e => {
  const v = e.target.value;
  mediaPick = v ? { usage: Number(v), target: e.target.selectedOptions[0].textContent.trim() } : null;
  if (mediaPick) setStatus('已选多媒体键: ' + mediaPick.target + ' — 点"应用到草稿"', 'ok');
});
$('macro-mode').addEventListener('change', e => {
  $('macro-loop-wrap').hidden = e.target.value !== '1';
});

const comboBox = $('combo-capture');
let comboCapturing = false;
function renderComboSlots() {
  document.querySelectorAll('.combo-slot').forEach((s, i) => {
    const label = comboCap && comboCap.labels[i];
    s.textContent = label || i18n.t('comboSlot', { n: i + 1 });
    s.classList.toggle('filled', !!label);
    s.classList.toggle('active', comboCapturing && i === (comboCap ? comboCap.keys.length : 0));
  });
}
comboBox.addEventListener('focus', () => {
  comboCapturing = true;
  if (!comboCap || comboCap.keys.length >= 3) comboCap = { keys: [], labels: [], target: '' };
  renderComboSlots();
});
comboBox.addEventListener('blur', () => {
  comboCapturing = false;
  if (comboCap && !comboCap.keys.length) comboCap = null;
  renderComboSlots();
});
document.querySelectorAll('.combo-slot').forEach(s => s.addEventListener('click', () => {
  const i = Number(s.dataset.i);
  if (comboCap && i < comboCap.keys.length) {
    comboCap.keys = comboCap.keys.slice(0, i);
    comboCap.labels = comboCap.labels.slice(0, i);
    comboCap.target = comboCap.labels.join(' + ');
  }
  comboBox.focus();
}));
capBox.hidden = false;
capBox.addEventListener('focus', () => {
  capturing = true; liveMod = 0; pressedMod = 0;
  capBox.classList.add('capturing');
  renderRemapSlots();
});
capBox.addEventListener('blur', () => {
  capturing = false;
  capBox.classList.remove('capturing');
  renderRemapSlots();
});

// ---- 全局键盘分发 (测试器 -> 宏编辑 -> 连击/改键捕捉) ----
document.addEventListener('keydown', e => {
  if (!$('modal').hidden) return;
  if (curView === 'tester' && keyTester.onKeyDown(e)) return;
  if (curView === 'macro' && macroEditor.handleKeyDown(e)) return;
  if (comboCapturing) {
    e.preventDefault(); e.stopPropagation();
    if (e.repeat) return;
    const mh = MOD_HID[e.code];
    const t = mh ? { hid: mh[0], label: mh[1] } : CODE_MAP[e.code];
    if (!t || comboCap.keys.length >= 3) return;
    comboCap.keys.push(t.hid); comboCap.labels.push(t.label);
    comboCap.target = comboCap.labels.join(' + ');
    renderComboSlots();
    if (comboCap.keys.length >= 3) comboBox.blur();
    return;
  }
  if (!capturing) return;
  e.preventDefault(); e.stopPropagation();
  if (e.repeat) return;
  if (MOD_BIT[e.code]) {
    liveMod |= MOD_BIT[e.code]; pressedMod |= MOD_BIT[e.code];
    renderRemapSlots();
    return;
  }
  const t = CODE_MAP[e.code];
  if (!t) { capBox.value = '未识别的键: ' + e.code; return; }
  captured = { mod: liveMod, mods: liveMod, hid: t.hid, keyLabel: t.label, target: (liveMod ? modsLabel(liveMod) + ' + ' : '') + t.label };
  setStatus('目标键: ' + captured.target + ' — 点"应用到草稿"', 'ok');
  capBox.blur();
}, true);

document.addEventListener('keyup', e => {
  if (!$('modal').hidden) return;
  if (curView === 'tester' && keyTester.onKeyUp(e)) return;
  if (curView === 'macro' && macroEditor.handleKeyUp(e)) return;
  if (!capturing || !MOD_BIT[e.code]) return;
  e.preventDefault(); e.stopPropagation();
  liveMod &= ~MOD_BIT[e.code];
  if (liveMod || captured) return;
  if (pressedMod) {
    captured = { mod: pressedMod, mods: 0, hid: null, keyLabel: modsLabel(pressedMod), target: modsLabel(pressedMod) };
    setStatus('目标键: ' + captured.target + ' — 点"应用到草稿"', 'ok');
    capBox.blur();
  }
}, true);

window.addEventListener('blur', () => {
  if (macroEditor.isRecording()) {
    macroEditor.mmStopRec();
    setStatus('窗口失去焦点, 已自动停止录制 (未松开的键已补"释放")', 'err');
  }
});

function selectKey(k, g) {
  if (selKey && selKey._g) selKey._g.classList.remove('sel');
  selKey = k;
  if (g) g.classList.add('sel');
  $('insp-empty').hidden = true;
  $('insp-body').hidden = false;
  const editable = k.cell != null;
  $('insp-key').textContent = window.keymapCodes.displayKeyLabel(k, macLabels);
  $('insp-cell').textContent = editable ? i18n.t('cellPrefix', { cell: k.cell }) : i18n.t('cellUnknown');
  const CONF = { v: [i18n.t('confV'), 'v'], i: [i18n.t('confI'), 'i'], '?': [i18n.t('confQ'), 'q'] };
  const [cTxt, cCls] = CONF[k.conf] || CONF['?'];
  $('insp-conf').textContent = cTxt; $('insp-conf').className = 'conf ' + cCls;
  if (!editable) setStatus(shortName(k) + ': 该键格号未定, 本期不可编辑', 'err');
  else setStatus(`已选中 ${shortName(k)} (格号 ${k.cell})`);
  $('win-preset').selectedIndex = 0; $('remap-special').selectedIndex = 0;
  const act = editable ? actionOf(k.cell) : 'default';
  fnSel = ['default', 'remap', 'mouse', 'combo', 'macro', 'media', 'disable'].includes(act) ? act : 'default';
  const ov = (config.overrides || []).find(o => o.cell === k.cell);
  captured = act === 'remap' && ov ? normOv(ov) : null;
  renderRemapSlots();
  mousePick = act === 'mouse' && ov ? { button: ov.button, target: ov.target } : null;
  $('mouse-pick').value = mousePick ? mousePick.button : '';
  mediaPick = act === 'media' && ov ? { usage: ov.usage, target: ov.target } : null;
  $('media-pick').value = mediaPick ? String(mediaPick.usage) : '';
  comboCap = act === 'combo' && ov ? { keys: ov.keys.slice(), labels: (ov.target || '').split(' + '), target: ov.target || '' } : null;
  renderComboSlots();
  populateMacroPick();
  $('macro-pick').value = act === 'macro' && ov ? String(ov.slot) : '';
  const mMode = act === 'macro' && ov ? (ov.mode | 0) : 0;
  $('macro-mode').value = String(mMode);
  $('macro-loop').value = act === 'macro' && ov ? (ov.loop | 0 || 1) : 1;
  $('macro-loop-wrap').hidden = mMode !== 1;
  shortcutPick = null; $('win-preset').selectedIndex = 0;
  if (act === 'remap' && ov) {
    const opt = [...$('win-preset').options].find(o => o.value && o.value.startsWith(`${ov.mod | 0}|${ov.hid}|`));
    if (opt) {
      fnSel = 'shortcut'; $('win-preset').value = opt.value;
      const [m, h, t] = opt.value.split('|'); shortcutPick = { mod: +m, hid: +h, target: t };
    }
  } else if (act === 'system' && ov) {
    const opt = [...$('win-preset').options].find(o => o.value && o.value.startsWith(`sys|${ov.code}|`));
    fnSel = 'shortcut';
    if (opt) $('win-preset').value = opt.value;
    shortcutPick = { system: ov.code, target: ov.target || (opt ? opt.value.split('|')[2] : ov.code) };
  }
  renderFnPanel();
  $('btn-apply-key').disabled = !editable;
  $('btn-swap').disabled = !editable;
}

$('btn-swap').addEventListener('click', () => {
  if (!selKey || selKey.cell == null) return;
  cancelSwapMode();
  swapSource = selKey;
  if (swapSource._g) swapSource._g.classList.add('swap-src');
  $('keyboard').classList.add('swap-mode');
  $('swap-banner-text').textContent = i18n.t('swapBannerText', { key: shortName(swapSource) });
  $('swap-banner').hidden = false;
});
$('btn-swap-cancel').addEventListener('click', cancelSwapMode);

$('btn-apply-key').addEventListener('click', () => {
  if (!selKey || selKey.cell == null) return;
  const act = fnSel;
  const idx = config.overrides.findIndex(o => o.cell === selKey.cell);
  let entry = { cell: selKey.cell, action: act };
  if (act === 'remap') {
    if (!captured) { setStatus('请先按下目标键/组合键, 或从下拉选择', 'err'); return; }
    const selfMod = (selKey.hid >= 0xe0 && selKey.hid <= 0xe7) && captured.hid == null && captured.mod === (1 << (selKey.hid - 0xe0));
    const selfKey = captured.mod === 0 && captured.hid === (selKey.hid || -1);
    if (selfMod || selfKey) { setStatus('目标与自身相同, 请按别的键', 'err'); return; }
    entry = { cell: selKey.cell, action: 'remap', target: captured.target, mod: captured.mod, hid: captured.hid };
  } else if (act === 'mouse') {
    if (!mousePick) { setStatus('请先在上方选择鼠标功能', 'err'); return; }
    entry = { cell: selKey.cell, action: 'mouse', button: mousePick.button, target: mousePick.target };
  } else if (act === 'media') {
    if (!mediaPick) { setStatus('请先在上方选择多媒体键', 'err'); return; }
    entry = { cell: selKey.cell, action: 'media', usage: mediaPick.usage, target: mediaPick.target };
  } else if (act === 'shortcut') {
    if (!shortcutPick) { setStatus('请先选择一个快捷键', 'err'); return; }
    entry = shortcutPick.system
      ? { cell: selKey.cell, action: 'system', code: shortcutPick.system, target: shortcutPick.target }
      : { cell: selKey.cell, action: 'remap', target: shortcutPick.target, mod: shortcutPick.mod, hid: shortcutPick.hid };
  } else if (act === 'combo') {
    if (!comboCap || !comboCap.keys.length) { setStatus('请先在输入框依次按下 1~3 个键', 'err'); return; }
    entry = { cell: selKey.cell, action: 'combo', keys: comboCap.keys, target: comboCap.target };
  } else if (act === 'macro') {
    const v = $('macro-pick').value;
    if (v === '') { setStatus('请先选择一个宏槽 (可点"编辑宏库 →"新建)', 'err'); return; }
    const mode = $('macro-mode').value | 0;
    let loop = 0;
    if (mode === 1) {
      loop = $('macro-loop').value | 0;
      if (loop < 1 || loop > 255) { setStatus('播放次数需在 1~255 之间', 'err'); return; }
    }
    const m = macroEditor.getLib().find(x => x.slot === Number(v));
    entry = { cell: selKey.cell, action: 'macro', slot: Number(v), mode, loop, target: (m && m.name) || ('槽' + v) };
  }
  if (act === 'default') { if (idx >= 0) config.overrides.splice(idx, 1); }
  else if (idx >= 0) config.overrides[idx] = entry;
  else config.overrides.push(entry);
  refreshKeyFace(selKey, { config, macLabels });
  markDirty();
  const what = act === 'default' ? '恢复默认' : act === 'disable' ? '禁用' : (entry.target || act);
  setStatus(`已加入草稿: ${shortName(selKey)} → ${what}  (共 ${diffList().length} 处待写入)`, 'ok');
});

// ---- 状态栏 / 差异 ----
const effectiveMacroState = () => {
  const prev = macroEditor.previewEffectiveLib();
  const lib = (prev && prev.ok) ? prev.lib : macroEditor.getLib();
  return { prev, lib };
};
const libDirty = () => {
  const { prev, lib } = effectiveMacroState();
  if (prev && prev.dirty && !prev.ok) return true;
  return appliedMacros === undefined
    ? lib.length > 0
    : macroLibSig(lib) !== macroLibSig(appliedMacros || []);
};

function markDirty() {
  const n = diffList().length, md = libDirty(), { lib } = effectiveMacroState();
  const macTxt = !md ? '' : appliedMacros === undefined ? i18n.t('diffSummaryMacUnsync', { n: lib.length }) : i18n.t('diffSummaryMacCount', { n: lib.length });
  $('diff-summary').textContent =
    (n ? i18n.t('diffSummaryPending', { n }) : '') + (macTxt ? (n ? ' + ' : (appliedMacros === undefined ? '' : (i18n.getLang() === 'en' ? 'Pending: ' : '待下发变更: '))) + macTxt : '');
  $('diff-summary').title = appliedMacros === undefined && md
    ? '本工具还没有成功写入过宏库 (或上次写入未完成), 无法确认键盘里的宏和本地宏库是否一致。点"写入到键盘"同步一次后此提示消失。' : '';
  const canWrite = !busy && device.present && device.mode === 'normal' && !device.suspectBusy;
  $('apply-btn').disabled = !((n || md || appliedUnknown) && canWrite);
  $('btn-read-kb').disabled = !canWrite;
  $('btn-factory').disabled = !canWrite;
  document.querySelectorAll('.btn-diag').forEach(b => { b.disabled = !canWrite; });
  if (appliedUnknown) $('diff-summary').textContent = i18n.t('diffSummaryUnknown');
  $('cur-profile').textContent = currentProfile || i18n.t('currentKbState');
  const state = appliedUnknown ? 'unknown' : (n || md) ? 'diff' : 'ok';
  const what = [n ? (i18n.getLang() === 'en' ? `${n} key(s)` : `${n} 处按键`) : '', md ? (i18n.getLang() === 'en' ? 'macros' : '宏库') : ''].filter(Boolean).join(' + ');
  const badge = $('sync-badge');
  badge.className = 'sync-badge ' + state;
  badge.textContent = state === 'unknown' ? i18n.t('syncUnknown')
    : state === 'diff' ? i18n.t('syncDiff')
    : i18n.t('syncOk');
  badge.title = state === 'unknown' ? i18n.t('syncTitleUnknown') : state === 'diff' ? i18n.t('syncTitleDiff', { what }) : i18n.t('syncTitleOk');
  $('dirty-hint').textContent = draftDirty() ? i18n.t('draftDirtyHint') : '';
  $('dirty-hint').className = 'dirty-hint' + (draftDirty() ? ' warn' : '');
  $('tab-macro-count').textContent = lib.length ? String(lib.length) : '';
  const ovCount = ((config && config.overrides) || []).filter(o => o.action !== 'default').length;
  $('ov-count').textContent = ovCount ? String(ovCount) : '';
  syncDirtyToMain();
}

// ---- 帮助 / 救援页 ----
$('btn-help').addEventListener('click', () => { $('help').hidden = false; });
$('help-close').addEventListener('click', () => { $('help').hidden = true; });
$('help').addEventListener('click', e => { if (e.target === $('help')) $('help').hidden = true; });

// ---- 下发确认 ----
const actLabel = o => o.action === 'disable' ? i18n.t('actDisable') : o.action === 'default' ? i18n.t('actDefault')
  : ({ remap: i18n.t('actPrefixRemap'), mouse: i18n.t('actPrefixMouse'), media: i18n.t('actPrefixMedia'), combo: i18n.t('actPrefixCombo'), macro: i18n.t('actPrefixMacro'), system: i18n.t('actPrefixSystem') })[o.action] + (o.target || '') +
    (o.action === 'macro' && o.mode === 1 ? ` (×${o.loop})` : o.action === 'macro' && o.mode === 2 ? ` (${i18n.t('macroMode2')})` : '');

$('apply-btn').addEventListener('click', async () => {
  if (busy) return;
  if (macroEditor.isDirty()) {
    macroEditor.mmStopRec();
    const prev = macroEditor.previewEffectiveLib();
    if (!prev.ok) {
      setStatus('宏未保存: ' + prev.error, 'err');
      return;
    }
    const chk = await window.api.checkMacros(prev.lib);
    if (!chk.ok) {
      setStatus('宏未保存: ' + chk.error + ' — 请删减步骤或删除不用的宏', 'err');
      return;
    }
  }
  const diff = diffList(), { lib } = effectiveMacroState(), macUnsaved = macroEditor.isDirty();
  if (!diff.length && !libDirty() && !appliedUnknown) return;
  const unverified = diff.filter(o => { const k = keyByCell.get(o.cell); return k && k.conf !== 'v' && o.change === 'set'; });
  const fnTouched = diff.some(o => o.cell === FN_CELL && o.change === 'set');
  let verifyPref = true;
  try { const v = localStorage.getItem('gm108-verify-after-write'); if (v !== null) verifyPref = v === '1'; } catch {}
  const body = (appliedUnknown ? '<div class="chg warn">键盘当前状态未知, 本次将<b>全量写入</b>当前配置的全部按键与宏库。</div>' : '') +
    diff.map(o => {
      const k = keyByCell.get(o.cell);
      const warn = k && k.conf !== 'v' && o.change === 'set' ? ' <span class="warn">⚠ 推断格号</span>' : '';
      return `<div class="chg">#${o.cell} ${esc(keyNameByCell.get(o.cell) || '未知键')} → ${esc(actLabel(o))}${warn}</div>`;
    }).join('') +
    (libDirty() ? `<div class="chg">${appliedMacros === undefined ? '同步宏库' : '宏库更新'}: 共 ${lib.length} 个宏${macUnsaved ? ' (含当前编辑中的宏，将自动保存)' : ''}, 将写入键盘 (全局, 所有配置档共用)</div>` : '') +
    (unverified.length ? `<p class="warn">⚠ ${unverified.length} 个键的格号是按行规律推断的, 尚未实测, 可能作用到别的键。写入后请逐个试按确认。</p>` : '') +
    (fnTouched ? '<p class="warn">⚠ 你修改了 Fn 键: 禁用或改键后将失去整个 Fn 层 (含 Fn 组合功能), 只能用本工具恢复。</p>' : '') +
    `<label class="modal-check"><input type="checkbox" id="apply-verify-after" ${verifyPref ? 'checked' : ''} /> ${esc(i18n.t('applyVerifyLabel'))}</label>` +
    '<p style="margin-top:10px">下发期间请勿拔线或操作键盘。</p>';
  const title = appliedUnknown ? i18n.t('applyTitleUnknown') : i18n.t('applyTitleDiff', { n: diff.length, mac: libDirty() ? (i18n.getLang() === 'en' ? ' + Macros' : ' + 宏库') : '' });
  if (!await askDialog({ title, bodyHTML: body, okText: i18n.t('applyConfirmBtn'), danger: true })) return;
  const verify = !!($('apply-verify-after') && $('apply-verify-after').checked);
  try { localStorage.setItem('gm108-verify-after-write', verify ? '1' : '0'); } catch {}
  if (macroEditor.isDirty()) {
    const sr = await macroEditor.saveCurrent({ silent: true });
    if (!sr || !sr.ok) return;
  }
  await runApply(config, { verify }, '正在下发…请勿触碰键盘/线缆', r => {
    applied = JSON.parse(JSON.stringify(config));
    appliedMacros = JSON.parse(JSON.stringify(macroEditor.getLib()));
    if (currentProfile === null) savedSnapshot = JSON.stringify(config.overrides || []);
    setStatus(`下发成功: ${r.full ? '全量写入 ' : ''}${r.changed} 个键已更新${r.macros ? ' · 宏库已同步' : ''}${r.verified ? i18n.t('applyVerifiedTag') : ''}${r.warn ? ' (警告: ' + r.warn + ')' : ''}`, r.warn ? 'err' : 'ok');
  });
});

async function runApply(cfg, opts, pendingMsg, onOk) {
  busy = true; markDirty();
  setStatus(pendingMsg);
  const t0 = Date.now();
  const el = document.createElement('span'); el.id = 'apply-elapsed';
  $('status-text').append('  ', el);
  const tick = setInterval(() => { el.textContent = `已用 ${Math.round((Date.now() - t0) / 1000)} 秒`; }, 500);
  let r;
  try { r = await window.api.applyConfig(cfg, opts); }
  catch (e) { r = { ok: false, error: e.message }; }
  clearInterval(tick);
  busy = false;
  if (r.ok) { appliedUnknown = false; await onOk(r); }
  else {
    if (r.unknown) appliedUnknown = true;
    if (r.stuck) device = { ...device, suspectBusy: true };
    setStatus('下发中止: ' + r.error + (r.unknown ? ' — 键盘状态已标记为未知, 下次将全量写入' : ''), 'err');
  }
  markDirty();
  return r;
}

// ---- 从键盘读取 (只读 04 10 键位 + 04 14 宏库) ----
$('btn-read-kb').addEventListener('click', async () => {
  if (busy) return;
  if (!await confirmDiscard(i18n.t('btnReadKb'))) return;
  busy = true; markDirty();
  setStatus(i18n.t('readKbReading'));
  const t0 = Date.now();
  const el = document.createElement('span'); el.id = 'apply-elapsed';
  $('status-text').append('  ', el);
  const tick = setInterval(() => { el.textContent = `${Math.round((Date.now() - t0) / 1000)}s`; }, 500);
  let r;
  try { r = await window.api.readFromKeyboard(); }
  catch (e) { r = { ok: false, error: e.message }; }
  clearInterval(tick);
  busy = false;
  if (!r || !r.ok) {
    if (r && r.stuck) device = { ...device, suspectBusy: true };
    setStatus(i18n.t('readKbFail', { err: (r && r.error) || '未知错误' }), 'err');
    markDirty();
    return;
  }
  appliedUnknown = false;
  applied = JSON.parse(JSON.stringify(r.config));
  appliedMacros = JSON.parse(JSON.stringify(r.macros || []));
  macroEditor.setLib(JSON.parse(JSON.stringify(r.macros || [])));
  macroEditor.mmEdit(null);
  populateMacroPick();
  loadConfig(JSON.parse(JSON.stringify(r.config)), null);
  const notes = [];
  if (r.unknownCells && r.unknownCells.length) notes.push(`${r.unknownCells.length} 个未识别格`);
  if (r.warnings && r.warnings.length) notes.push(`${r.warnings.length} 条宏警告`);
  if (r.warn) notes.push(r.warn);
  const baseMsg = i18n.t('readKbOk', { k: (r.config.overrides || []).length, m: (r.macros || []).length });
  setStatus(notes.length ? `${baseMsg} (${notes.join('；')})` : baseMsg, notes.length ? 'err' : 'ok');
  markDirty();
});

// ---- 一键还原 (恢复出厂设置) ----
$('btn-factory').addEventListener('click', async () => {
  if (busy) return;
  if (!await confirmDiscard(i18n.t('btnFactory'))) return;
  const ok = await askDialog({
    title: i18n.t('factoryTitle'),
    bodyHTML: i18n.t('factoryBody'),
    okText: i18n.t('factoryConfirm'),
    danger: true
  });
  if (!ok) return;
  const clearMacros = !!($('factory-clear-macros') && $('factory-clear-macros').checked);
  const factory = await window.api.factory();
  await runApply(factory, { forceKeymap: true, clearMacros }, '正在恢复出厂…请勿触碰键盘/线缆', async (r) => {
    applied = JSON.parse(JSON.stringify(factory));
    if (clearMacros) {
      macroEditor.setLib([]);
      appliedMacros = [];
      macroEditor.mmEdit(null);
      populateMacroPick();
    } else if (r.macros) {
      appliedMacros = JSON.parse(JSON.stringify(macroEditor.getLib()));
    }
    loadConfig(JSON.parse(JSON.stringify(applied)), null);
    await refreshProfiles();
    setStatus('已恢复出厂设置' + (clearMacros ? ' (宏库已清空)' : '') + (r.warn ? ' — ' + r.warn : ''), r.warn ? 'err' : 'ok');
  });
});

// ---- 标记键盘状态未知 & 只读设备体检 ----
document.querySelectorAll('.btn-mark-unknown').forEach(btn => btn.addEventListener('click', async () => {
  if (!await askDialog({ title: '标记键盘状态未知?', bodyHTML: '适用于: 用老软件改过键盘、换了电脑、或怀疑本工具记录的"键盘当前状态"不准。<br>标记后, 下次"写入到键盘"会把当前配置的全部按键和宏库<b>全量</b>写入, 不再只写差异。', okText: i18n.t('modalOk') })) return;
  await window.api.markUnknown();
  await loadAppliedDoc();
  markDirty();
  setStatus('已标记键盘状态未知: 下次写入将全量下发', 'ok');
}));

const hex32 = v => '0x' + ((v >>> 0).toString(16).padStart(8, '0'));
document.querySelectorAll('.btn-diag').forEach(btn => btn.addEventListener('click', async () => {
  if (busy || !window.api.runDiagnostics) return;
  const boxes = [...document.querySelectorAll('.diag-result')];
  busy = true; markDirty();
  boxes.forEach(b => { b.hidden = false; b.className = 'diag-result'; b.textContent = i18n.t('diagRunning'); });
  let r;
  try { r = await window.api.runDiagnostics(); }
  catch (e) { r = { ok: false, error: e.message }; }
  busy = false;
  if (!r || !r.ok) {
    if (r && r.stuck) device = { ...device, suspectBusy: true };
    const msg = i18n.t('diagFail', { err: (r && r.error) || '未知错误' });
    boxes.forEach(b => { b.hidden = false; b.className = 'diag-result err'; b.textContent = msg; });
    markDirty();
    return;
  }
  const info = r.info || {}, param = r.param || {}, km = r.keymap || {}, mac = r.macros || {};
  const html = [
    `<div class="diag-ok">✓ 只读体检通过 · 心跳 ${r.hbMs == null ? '—' : r.hbMs + ' ms'}</div>`,
    `<div>04 05 设备信息: VID=${esc(info.vidHex)} PID=${esc(info.pidHex)} · 疑似版本=${esc(info.versionGuess || '未知')} (bytes ${esc(info.versionBytesHex)}) · csum ${hex32(info.checksum)}</div>`,
    `<div>04 16 参数段: byte0=${esc(param.byte0Hex)} · trailer=${param.hasTrailer ? 'AA55' : '无'} · csum ${hex32(param.checksum)}</div>`,
    `<div>04 10 键位段: 改键 ${km.overrideCount} 项 · 未识别 ${km.unknownCellsCount} · trailer=${km.hasTrailer ? 'AA55' : '无'} · csum ${hex32(km.checksum)}</div>`,
    `<div>04 14 宏库段: ${mac.macroCount} 个宏 (${mac.usedBytes}/${mac.maxBytes} B) · 警告 ${mac.warningsCount} · csum ${hex32(mac.checksum)}</div>`
  ].join('');
  boxes.forEach(b => { b.hidden = false; b.className = 'diag-result'; b.innerHTML = html; });
  if (info.versionGuess) $('fw-ver').textContent = i18n.t('fwPrefix') + info.versionGuess;
  markDirty();
}));

// ---- 场景模板 & 已改键清单/Diff ----
$('btn-presets').addEventListener('click', async () => {
  const { PRESETS, applyPresetToOverrides } = window.gmPresets;
  const isEn = i18n.getLang() === 'en';
  const html = `<div class="modal-list">${PRESETS.map(p => `
    <div class="preset-item" data-preset="${esc(p.id)}">
      <div class="preset-head">
        <b>${esc(isEn ? p.nameEn : p.nameZh)}</b>
        <span class="inline" style="display:flex;gap:6px">
          <button class="small preset-apply" data-id="${esc(p.id)}" data-mode="merge">${esc(i18n.t('presetMerge'))}</button>
          <button class="small preset-apply" data-id="${esc(p.id)}" data-mode="replace">${esc(i18n.t('presetReplace'))}</button>
        </span>
      </div>
      <div class="hint">${esc(isEn ? p.descEn : p.descZh)}</div>
    </div>`).join('')}</div>`;
  const dlgPromise = askDialog({ title: i18n.t('presetTitle'), bodyHTML: html, okText: i18n.t('modalClose'), hideCancel: true });
  setTimeout(() => {
    document.querySelectorAll('.preset-apply').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = PRESETS.find(x => x.id === btn.dataset.id);
        if (!p) return;
        config.overrides = applyPresetToOverrides(config.overrides, p.overrides, btn.dataset.mode);
        refreshAllFaces({ config, macLabels });
        if (selKey) selectKey(selKey, selKey._g);
        markDirty();
        $('modal-ok').click();
        setStatus(`已应用模板「${isEn ? p.nameEn : p.nameZh}」到草稿 — 点右下角"写入到键盘"生效`, 'ok');
      });
    });
  }, 0);
  await dlgPromise;
});

$('btn-overview').addEventListener('click', async () => {
  const profiles = await window.api.listProfiles();
  const opts = [`<option value="">${esc(i18n.t('ovOnlyDraft'))}</option>`, `<option value="__applied__">${esc(i18n.t('ovCompareApplied'))}</option>`]
    .concat(profiles.map(n => `<option value="${esc(n)}">${esc(i18n.getLang() === 'en' ? 'Diff vs: ' : '对比: ')}${esc(n)}</option>`));
  const body = `<div class="diff-toolbar">
      <span class="hint" style="white-space:nowrap">${esc(i18n.t('ovCompareLabel'))}</span>
      <select id="ov-compare-sel">${opts.join('')}</select>
    </div>
    <div id="ov-list" class="modal-list"></div>`;

  const renderOvList = async (cmpName) => {
    const box = $('ov-list');
    if (!box) return;
    if (!cmpName) {
      const list = [...(config.overrides || [])].sort((a, b) => a.cell - b.cell);
      if (!list.length) { box.innerHTML = `<p class="hint">${esc(i18n.t('ovEmpty'))}</p>`; return; }
      box.innerHTML = list.map(o => `
        <div class="ov-item">
          <span class="ov-key">${esc(keyNameByCell.get(o.cell) || '#' + o.cell)}</span>
          <span class="ov-act">${esc(actLabel(o))}</span>
          <button class="small ov-jump" data-cell="${o.cell}">${esc(i18n.t('ovJump'))}</button>
          <button class="small danger-text ov-revert" data-cell="${o.cell}">${esc(i18n.t('ovRevert'))}</button>
        </div>`).join('');
      box.querySelectorAll('.ov-jump').forEach(b => b.addEventListener('click', () => {
        const k = keyByCell.get(Number(b.dataset.cell));
        $('modal-ok').click();
        if (k) selectKey(k, k._g);
      }));
      box.querySelectorAll('.ov-revert').forEach(b => b.addEventListener('click', () => {
        const cell = Number(b.dataset.cell);
        config.overrides = config.overrides.filter(o => o.cell !== cell);
        const k = keyByCell.get(cell);
        if (k) refreshKeyFace(k, { config, macLabels });
        if (selKey && selKey.cell === cell) selectKey(selKey, selKey._g);
        markDirty();
        renderOvList('');
      }));
      return;
    }
    let baseCfg;
    try {
      baseCfg = cmpName === '__applied__' ? applied : await window.api.loadProfile(cmpName);
    } catch (e) {
      box.innerHTML = `<p class="danger-text">读取对比配置失败: ${esc(e.message)}</p>`;
      return;
    }
    const baseMap = new Map(((baseCfg && baseCfg.overrides) || []).filter(o => o.action !== 'default').map(o => [o.cell, o]));
    const curMap = new Map((config.overrides || []).filter(o => o.action !== 'default').map(o => [o.cell, o]));
    const cells = [...new Set([...baseMap.keys(), ...curMap.keys()])].sort((a, b) => a - b);
    const diffs = [];
    for (const c of cells) {
      const a = baseMap.get(c), b = curMap.get(c);
      if (a && !b) diffs.push({ cell: c, kind: 'del', text: `${actLabel(a)} → ${i18n.t('actDefault')}` });
      else if (!a && b) diffs.push({ cell: c, kind: 'add', text: `${actLabel(b)}` });
      else if (entrySig(a) !== entrySig(b)) diffs.push({ cell: c, kind: 'chg', text: `${actLabel(a)} → ${actLabel(b)}` });
    }
    if (!diffs.length) { box.innerHTML = `<p class="hint">${esc(i18n.t('ovSame'))}</p>`; return; }
    box.innerHTML = diffs.map(d => `
      <div class="ov-item">
        <span class="diff-badge ${d.kind}">${esc(d.kind === 'add' ? i18n.t('ovBadgeAdd') : d.kind === 'del' ? i18n.t('ovBadgeDel') : i18n.t('ovBadgeChg'))}</span>
        <span class="ov-key">${esc(keyNameByCell.get(d.cell) || '#' + d.cell)}</span>
        <span class="ov-act">${esc(d.text)}</span>
      </div>`).join('');
  };

  const p = askDialog({ title: i18n.t('ovTitle'), bodyHTML: body, okText: i18n.t('modalClose'), hideCancel: true });
  setTimeout(() => {
    renderOvList('');
    const sel = $('ov-compare-sel');
    if (sel) sel.addEventListener('change', () => renderOvList(sel.value));
  }, 0);
  await p;
});

// ---- 配置档 ----
async function loadAppliedDoc() {
  const d = await window.api.getApplied();
  applied = d.config; appliedMacros = d.macros; appliedUnknown = !!d.unknown;
  if (d.unknown) setStatus('键盘当前状态未知' + (d.reason ? ` (${d.reason})` : '') + ': 下次写入将全量下发', 'err');
  return applied;
}

async function refreshProfiles() {
  const list = await window.api.listProfiles();
  const ul = $('profile-list');
  ul.innerHTML = '';
  const items = ['__applied__', ...list];
  for (const name of items) {
    const li = document.createElement('li');
    li.textContent = name === '__applied__' ? i18n.t('currentKbItem') : name;
    if (name === currentProfile || (name === '__applied__' && currentProfile === null)) li.classList.add('active');
    li.addEventListener('click', async () => {
      if (name === currentProfile || (name === '__applied__' && currentProfile === null)) return;
      if (!await confirmDiscard('切换配置档')) return;
      try {
        if (name === '__applied__') loadConfig(JSON.parse(JSON.stringify(await loadAppliedDoc())), null);
        else loadConfig(await window.api.loadProfile(name), name);
        profilesPop.hidden = true;
      } catch (e) {
        setStatus('载入配置档失败: ' + e.message, 'err');
      }
    });
    ul.appendChild(li);
  }
}

function loadConfig(cfg, name, { keepDirty = false } = {}) {
  cancelSwapMode();
  config = cfg;
  currentProfile = name;
  if (!keepDirty) savedSnapshot = JSON.stringify(cfg.overrides || []);
  document.querySelectorAll('#profile-list li').forEach(li => li.classList.toggle('active', li.textContent === (name || i18n.t('currentKbItem'))));
  refreshAllFaces({ config, macLabels });
  if (selKey) selectKey(selKey, selKey._g);
  markDirty();
}

async function saveAsNew(initCfg, title) {
  const name = await askDialog({ title, input: { value: (initCfg.name && initCfg.name !== '出厂默认' ? initCfg.name : '我的配置') }, okText: '保存' });
  if (!name) return;
  const cfg = JSON.parse(JSON.stringify(initCfg)); cfg.name = name;
  try {
    await window.api.saveProfile(cfg);
    currentProfile = name;
    config = cfg;
    savedSnapshot = JSON.stringify(cfg.overrides);
    await refreshProfiles();
    markDirty();
    setStatus(`已保存: ${name}`, 'ok');
  } catch (e) { setStatus('保存失败: ' + e.message, 'err'); }
}

$('btn-new').addEventListener('click', async () => {
  if (!await confirmDiscard('新建配置档')) return;
  const factory = await window.api.factory();
  const name = await askDialog({ title: '新建配置档 (基于出厂默认)', input: { value: '我的配置' }, okText: '创建' });
  if (!name) return;
  factory.name = name;
  try {
    await window.api.saveProfile(factory);
    loadConfig(factory, name);
    await refreshProfiles();
    setStatus(`已新建: ${name} (尚未下发)`, 'ok');
  } catch (e) { setStatus('新建失败: ' + e.message, 'err'); }
});

$('btn-dup').addEventListener('click', async () => {
  if (!await confirmDiscard('复制配置档')) return;
  const base = (currentProfile || config.name || '配置');
  await saveAsNew(config, `复制配置档「${base}」为`);
});

$('btn-saveas').addEventListener('click', () => saveAsNew(config, '另存为新配置档'));
$('btn-save').addEventListener('click', async () => {
  if (!currentProfile) return saveAsNew(config, '保存为新配置档');
  const cfg = JSON.parse(JSON.stringify(config)); cfg.name = currentProfile;
  try { await window.api.saveProfile(cfg); savedSnapshot = JSON.stringify(cfg.overrides); markDirty(); setStatus(`已保存: ${currentProfile}`, 'ok'); }
  catch (e) { setStatus('保存失败: ' + e.message, 'err'); }
});

$('btn-del').addEventListener('click', async () => {
  if (!currentProfile) { setStatus('“键盘当前状态”是只读视图, 无需删除'); return; }
  if (!await askDialog({ title: `删除配置档「${currentProfile}」?`, bodyHTML: '仅删除存档, 不影响键盘上已生效的配置。', okText: '删除', danger: true })) return;
  try {
    await window.api.removeProfile(currentProfile);
    currentProfile = null;
    await refreshProfiles();
    loadConfig(JSON.parse(JSON.stringify(applied)), null);
    setStatus('已删除', 'ok');
  } catch (e) { setStatus('删除失败: ' + e.message, 'err'); }
});

$('btn-export').addEventListener('click', async () => {
  const usedSlots = new Set(((config && config.overrides) || []).filter(o => o.action === 'macro').map(o => o.slot | 0));
  const usedMacros = macroEditor.getLib().filter(m => usedSlots.has(m.slot | 0));
  let asBundle = false;
  if (usedMacros.length > 0) {
    const bodyHTML = `<label class="modal-check"><input type="checkbox" id="exp-inc-macros" checked /> ${esc(i18n.t('exportIncludeMacros', { m: usedMacros.length }))}</label>`;
    const ok = await askDialog({ title: i18n.t('exportTitle'), bodyHTML, okText: i18n.t('exportConfirmBtn') });
    if (!ok) return;
    asBundle = !!($('exp-inc-macros') && $('exp-inc-macros').checked);
  }
  if (asBundle) {
    const r = await window.api.exportBundle(config, { allMacros: false });
    if (r && r.ok) setStatus('已导出配置包 (配置档 + 关联宏): ' + r.filePath, 'ok');
    else if (r && !r.canceled && r.error) setStatus('导出配置包失败: ' + r.error, 'err');
  } else {
    const r = await window.api.exportProfile(config);
    if (r && r.ok) setStatus('已导出配置档: ' + r.filePath, 'ok');
    else if (r && !r.canceled && r.error) setStatus('导出配置档失败: ' + r.error, 'err');
  }
});

$('btn-import').addEventListener('click', async () => {
  if (!await confirmDiscard('导入配置')) return;
  const r = await window.api.importProfile();
  if (!r) return;
  const prof = r.profile || r.config;
  if (r.error && !prof) return setStatus('导入失败: ' + r.error, 'err');
  const macros = r.macros || [];
  if (macros.length) {
    let mode = 'merge';
    if (macroEditor.getLib().length) {
      const bodyHTML = `<p>配置包内含 <b>${macros.length}</b> 个宏，本地已有 <b>${macroEditor.getLib().length}</b> 个宏，请选择导入方式：</p>`
        + `<label class="modal-check"><input type="radio" name="bnd-imp-mode" value="merge" checked /> ${esc(i18n.t('macroImpModeMerge'))}</label>`
        + `<label class="modal-check"><input type="radio" name="bnd-imp-mode" value="replace" /> ${esc(i18n.t('macroImpModeReplace'))}</label>`;
      const ok = await askDialog({
        title: `配置包内含 ${macros.length} 个宏`,
        bodyHTML,
        okText: i18n.t('macroImpBtn')
      });
      if (!ok) return;
      const pickedMode = document.querySelector('input[name="bnd-imp-mode"]:checked');
      if (pickedMode && pickedMode.value === 'replace') mode = 'replace';
    }
    try {
      const { remapped, profiles } = await applyImportedMacrosAndRemap(macros, [prof], mode);
      loadConfig(profiles[0], null);
      savedSnapshot = '__imported__';
      populateMacroPick();
      markDirty();
      const extra = remapped ? ` (${remapped} 个宏槽冲突已自动重映射)` : '';
      setStatus(r.badName ? `配置包已载入${extra}, 但${r.error} — 保存时请重命名` : `配置包导入成功${extra} (未保存, 可另存为)`, r.badName ? 'err' : 'ok');
    } catch (e) {
      setStatus('导入配置包失败: ' + e.message, 'err');
    }
    return;
  }
  loadConfig(prof, null);
  savedSnapshot = '__imported__';
  markDirty();
  setStatus(r.badName ? `导入成功, 但${r.error} — 保存时请重新命名` : '导入成功 (未保存, 可另存为)', r.badName ? 'err' : 'ok');
});

async function applyImportedMacrosAndRemap(incomingMacros, targetProfiles, mode) {
  if (!incomingMacros || !incomingMacros.length) return { remapped: 0, profiles: targetProfiles };
  const curLib = macroEditor.getLib();
  const res = await window.api.mergeMacros(curLib, incomingMacros, mode);
  if (!res.ok) throw new Error(res.error);
  await window.api.saveMacros(res.slots);
  macroEditor.setLib(res.slots);
  const slotMap = new Map(res.slotMap || []);
  const remappedProfiles = targetProfiles.map(p => {
    const copy = JSON.parse(JSON.stringify(p));
    for (const o of (copy.overrides || [])) {
      if (o.action === 'macro' && slotMap.has(o.slot | 0)) o.slot = slotMap.get(o.slot | 0);
    }
    return copy;
  });
  return { remapped: res.remapped, profiles: remappedProfiles };
}

$('btn-gkdb-import').addEventListener('click', async () => {
  if (!await confirmDiscard('导入 .gkdb')) return;
  const r = await window.api.importGkdb();
  if (!r) return;
  if (r.error) return setStatus('解析 .gkdb 失败: ' + r.error, 'err');
  const profiles = r.profiles || [];
  const macros = r.macros || [];
  const warnings = r.warnings || [];
  if (!profiles.length && !macros.length) return setStatus('.gkdb 中未发现可导入的配置或宏', 'err');
  const profOpts = profiles.map((p, i) => `<option value="${i}" ${p.isActive ? 'selected' : ''}>${esc(p.name)} (${p.overrides.length} 项改动${p.isActive ? ', 当前活跃' : ''})</option>`).join('');
  const warnHtml = warnings.length ? `<div class="gkdb-warn"><b>兼容提示 (${warnings.length}):</b><br>${warnings.slice(0, 15).map(esc).join('<br>')}</div>` : '';
  const body = `<div class="gkdb-box">
      <div>${i18n.t('gkdbFound', { p: profiles.length, m: macros.length })}</div>
      ${profiles.length ? `<label class="field-label">${esc(i18n.t('gkdbPickProfile'))}</label><select id="gkdb-prof-sel">${profOpts}</select>` : ''}
      ${profiles.length > 1 ? `<label class="modal-check"><input type="checkbox" id="gkdb-save-all" /> ${esc(i18n.t('gkdbSaveAll'))}</label>` : ''}
      ${macros.length ? `<label class="modal-check"><input type="checkbox" id="gkdb-inc-macros" checked /> ${esc(i18n.t('gkdbIncMacros', { m: macros.length }))}</label>` : ''}
      ${warnHtml}
    </div>`;
  const ok = await askDialog({ title: i18n.t('gkdbTitle'), bodyHTML: body, okText: i18n.t('gkdbImportBtn') });
  if (!ok) return;
  const pIdx = $('gkdb-prof-sel') ? Number($('gkdb-prof-sel').value) : -1;
  const incMacros = $('gkdb-inc-macros') ? $('gkdb-inc-macros').checked : false;
  const saveAll = !!($('gkdb-save-all') && $('gkdb-save-all').checked);
  let allTargets = profiles.map(p => ({ schema: 1, name: p.name, overrides: p.overrides }));
  if (!allTargets.length) allTargets = [JSON.parse(JSON.stringify(config))];
  try {
    let remapped = 0;
    if (incMacros && macros.length) {
      const res = await applyImportedMacrosAndRemap(macros, allTargets, 'merge');
      remapped = res.remapped;
      allTargets = res.profiles;
    }
    let batchSaved = 0;
    if (saveAll && window.api.saveProfilesBatch) {
      const nonEmpty = allTargets.filter(p => (p.overrides || []).length > 0);
      if (nonEmpty.length) {
        const br = await window.api.saveProfilesBatch(nonEmpty);
        batchSaved = (br && br.saved) ? br.saved.length : 0;
        await refreshProfiles();
      }
    }
    const picked = pIdx >= 0 && allTargets[pIdx] ? allTargets[pIdx] : allTargets[0];
    loadConfig(picked, null);
    savedSnapshot = '__imported__';
    populateMacroPick();
    markDirty();
    setStatus(
      `已从 .gkdb 导入「${picked.name}」`
      + (incMacros ? ` + ${macros.length} 个宏` : '')
      + (remapped ? ` (${remapped} 个槽已重映射)` : '')
      + (batchSaved ? `，并另存 ${batchSaved} 个非空配置档` : ''),
      'ok'
    );
  } catch (e) {
    setStatus('导入 .gkdb 失败: ' + e.message, 'err');
  }
});

// ---- 配置档弹出层 ----
const profilesPop = $('profiles-pop');
$('btn-profiles').addEventListener('click', e => { e.stopPropagation(); profilesPop.hidden = !profilesPop.hidden; });
document.addEventListener('click', e => {
  if (profilesPop.hidden) return;
  if (profilesPop.contains(e.target) && !e.target.closest('li, button')) return;
  if ($('btn-profiles').contains(e.target)) return;
  profilesPop.hidden = true;
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (!profilesPop.hidden) profilesPop.hidden = true;
    if (swapSource) cancelSwapMode();
  }
});

function populateMacroPick() {
  const sel = $('macro-pick'), cur = sel.value;
  sel.innerHTML = `<option value="">${esc(i18n.t('optMacroPh'))}</option>`;
  for (const m of macroEditor.getLib()) {
    const o = document.createElement('option');
    o.value = String(m.slot); o.textContent = i18n.t('macSlotOption', { slot: m.slot, name: m.name });
    sel.appendChild(o);
  }
  if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
}

// ---- 视图切换: 按键映射 | 宏库 | 按键测试 ----
let curView = 'keys';
async function showView(v) {
  if (v === curView) return;
  if (curView === 'macro') {
    macroEditor.mmStopRec();
    if (!await macroEditor.confirmDiscardMacro('离开宏库页')) return;
  }
  cancelSwapMode();
  curView = v;
  $('view-keys').hidden = v !== 'keys';
  $('mac-mgr').hidden = v !== 'macro';
  $('view-tester').hidden = v !== 'tester';
  keyTester.setActive(v === 'tester');
  document.querySelectorAll('#tabs .tab').forEach(t => t.classList.toggle('active', t.dataset.view === v));
  if (v === 'macro') {
    const lib = macroEditor.getLib();
    if (macroEditor.getSelectedSlot() == null && lib.length) macroEditor.mmEdit(lib[0].slot);
    else { macroEditor.mmRenderList(); macroEditor.mmRenderSteps(); }
  } else if (v === 'keys') {
    populateMacroPick(); refreshAllFaces({ config, macLabels }); markDirty();
  }
}

document.querySelectorAll('#tabs .tab').forEach(t => t.addEventListener('click', () => showView(t.dataset.view)));
$('btn-mac-lib').addEventListener('click', async () => {
  const v = $('macro-pick').value;
  await showView('macro');
  if (v !== '' && Number(v) !== macroEditor.getSelectedSlot() && await macroEditor.confirmDiscardMacro('切换宏槽')) {
    macroEditor.mmEdit(Number(v));
  }
});

// ---- Mac 键帽标识 & 语言切换 ----
function applyMacLabelState(on) {
  macLabels = !!on;
  $('btn-mac-labels').classList.toggle('active', macLabels);
  refreshAllFaces({ config, macLabels });
  renderRemapSlots();
  if (selKey) $('insp-key').textContent = window.keymapCodes.displayKeyLabel(selKey, macLabels);
}

$('btn-mac-labels').addEventListener('click', () => {
  const next = !macLabels;
  try { localStorage.setItem('gm108-mac-labels', next ? '1' : '0'); } catch {}
  applyMacLabelState(next);
});

$('btn-lang').addEventListener('click', () => {
  i18n.setLang(i18n.getLang() === 'zh' ? 'en' : 'zh');
  renderDevice(device);
  refreshProfiles();
  populateMacroPick();
  if (selKey) selectKey(selKey, selKey._g);
  if (swapSource) $('swap-banner-text').textContent = i18n.t('swapBannerText', { key: shortName(swapSource) });
  macroEditor.mmRenderList();
  macroEditor.mmRenderSteps();
  markDirty();
});

// ---- 设备状态 ----
function renderDevice(s) {
  device = s;
  const badge = $('device-badge');
  badge.classList.remove('on', 'boot', 'off');
  if (!s.present) {
    badge.classList.add('off');
    badge.querySelector('.txt').textContent = s.error || i18n.t('notConnected');
    $('fw-ver').textContent = '';
  } else if (s.mode === 'boot') {
    badge.classList.add('boot');
    badge.querySelector('.txt').textContent = i18n.t('bootMode');
    $('fw-ver').textContent = '';
  } else if (s.suspectBusy) {
    badge.classList.add('boot');
    badge.querySelector('.txt').textContent = i18n.t('suspectBusy');
  } else {
    badge.classList.add('on');
    badge.querySelector('.txt').textContent = (s.product || 'GANSS GM108') + i18n.t('connectedSuffix');
  }
  markDirty();
}
window.api.onDeviceChanged(renderDevice);
window.api.onApplyPending(() => {
  const el = $('apply-elapsed');
  setStatus('键盘应答较慢, 仍在等待… 请勿拔线; 软件不会中途打断写入, 最长约 2 分钟后给出结果', 'err');
  if (el) $('status-text').append('  ', el);
});

// ---- 启动 ----
window.addEventListener('error', e => setStatus('界面脚本错误: ' + e.message + ' @' + (e.lineno || '?'), 'err'));
(async () => {
  i18n.applyI18n();
  const consts = window.api.getConstants ? await window.api.getConstants() : { platform: 'win32', macroPoolBytes: 2544 };
  macroEditor.setPoolBytes(consts.macroPoolBytes);
  let savedMacLbl = null;
  try { savedMacLbl = localStorage.getItem('gm108-mac-labels'); } catch {}
  macLabels = savedMacLbl != null ? savedMacLbl === '1' : consts.platform === 'darwin';
  $('btn-mac-labels').classList.toggle('active', macLabels);

  macroEditor.setLib(await window.api.listMacros());
  await loadAppliedDoc();
  config = JSON.parse(JSON.stringify(applied));
  savedSnapshot = JSON.stringify(config.overrides);
  populateMacroPick();
  renderKeyboard();
  keyTester.init();
  await refreshProfiles();
  renderDevice(await window.api.getDeviceStatus());
  markDirty();
})();
