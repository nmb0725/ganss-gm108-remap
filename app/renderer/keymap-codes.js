'use strict';
// HID 键码映射、修饰键位与键帽紧凑显示规则 (UMD: 渲染层与单测共用)
(function (root) {
  const CODE_MAP = (() => {
    const m = {};
    const set = (code, hid, label) => { m[code] = { hid, label }; };
    for (let c = 65; c <= 90; c++) set('Key' + String.fromCharCode(c), 4 + c - 65, String.fromCharCode(c));
    for (let d = 1; d <= 9; d++) { set('Digit' + d, 29 + d, String(d)); set('Numpad' + d, 89 + d - 1, 'Num ' + d); }
    for (let i = 0; i < 12; i++) set('F' + (i + 1), 58 + i, 'F' + (i + 1));
    for (let i = 0; i < 12; i++) set('F' + (i + 13), 104 + i, 'F' + (i + 13));
    Object.entries({
      Digit0: [39, '0'], Backquote: [53, '`'], Minus: [45, '-'], Equal: [46, '='], Backspace: [42, '⌫'], Tab: [43, 'Tab'],
      BracketLeft: [47, '['], BracketRight: [48, ']'], Enter: [40, '⏎'], Backslash: [49, '\\'],
      Semicolon: [51, ';'], Quote: [52, "'"], Comma: [54, ','], Period: [55, '.'], Slash: [56, '/'],
      CapsLock: [57, 'Caps'], Escape: [41, 'Esc'], Space: [44, 'Space'],
      PrintScreen: [70, 'PrtSc'], ScrollLock: [71, 'ScrLk'], Pause: [72, 'Pause'],
      Insert: [73, 'Ins'], Home: [74, 'Home'], PageUp: [75, 'PgUp'], Delete: [76, 'Del'], End: [77, 'End'], PageDown: [78, 'PgDn'],
      ArrowRight: [79, '→'], ArrowLeft: [80, '←'], ArrowDown: [81, '↓'], ArrowUp: [82, '↑'],
      NumLock: [83, 'NumLk'], NumpadDivide: [84, 'Num /'], NumpadMultiply: [85, 'Num *'], NumpadSubtract: [86, 'Num -'],
      NumpadAdd: [87, 'Num +'], NumpadEnter: [88, 'Num ⏎'], Numpad0: [98, 'Num 0'], NumpadDecimal: [99, 'Num .'],
      ContextMenu: [101, '≡']
    }).forEach(([code, [hid, label]]) => set(code, hid, label));
    return m;
  })();

  const MOD_BIT = { ControlLeft: 0x01, ControlRight: 0x10, ShiftLeft: 0x02, ShiftRight: 0x20, AltLeft: 0x04, AltRight: 0x40, MetaLeft: 0x08, MetaRight: 0x80 };
  const MOD_HID = {
    ControlLeft: [0xe0, 'Ctrl'], ControlRight: [0xe4, '右Ctrl'],
    ShiftLeft: [0xe1, 'Shift'], ShiftRight: [0xe5, '右Shift'],
    AltLeft: [0xe2, 'Alt'], AltRight: [0xe6, '右Alt'],
    MetaLeft: [0xe3, 'Win'], MetaRight: [0xe7, '右Win']
  };
  const MOD_LABEL = [[0x01, 'Ctrl'], [0x10, '右Ctrl'], [0x04, 'Alt'], [0x40, '右Alt'], [0x02, 'Shift'], [0x20, '右Shift'], [0x08, 'Win'], [0x80, '右Win']];
  const modsLabel = m => MOD_LABEL.filter(([b]) => m & b).map(([, n]) => n).join(' + ');
  const CHIP_DEFS = [['Ctrl', 0x01, 0x10], ['Alt', 0x04, 0x40], ['Shift', 0x02, 0x20], ['Win', 0x08, 0x80]];
  const MOUSE_LABEL = { left: '鼠标左键', right: '鼠标右键', middle: '鼠标中键', back: '鼠标后退', forward: '鼠标前进', 'wheel-up': '滚轮上滚', 'wheel-down': '滚轮下滚' };
  const SYSTEM_LABEL = { power: '系统关机', sleep: '系统休眠', wake: '系统唤醒' };

  function hidLabel(hid) {
    if (hid == null) return '';
    const mh = Object.values(MOD_HID).find(v => v[0] === hid);
    if (mh) return mh[1];
    const c = Object.values(CODE_MAP).find(v => v.hid === hid);
    return c ? c.label : '0x' + Number(hid).toString(16);
  }

  // 窄键帽紧凑展示: 把 "Ctrl + Shift + Esc" 压缩为 "^⇧Esc", 保留完整文本在 SVG <title>
  function compactTargetLabel(target, keyWidth = 1) {
    if (!target) return '';
    const s = String(target).trim();
    const shortMap = {
      '右Ctrl': 'R^', 'Ctrl': '^', '右Alt': 'R⌥', 'Alt': '⌥', 'Option': '⌥',
      '右Shift': 'R⇧', 'Shift': '⇧', '右Win': 'R⌘', 'Win': '⌘', 'Cmd': '⌘',
      '鼠标左键': '左键', '鼠标右键': '右键', '鼠标中键': '中键',
      '鼠标后退': '后退', '鼠标前进': '前进', '滚轮上滚': '滚轮↑', '滚轮下滚': '滚轮↓',
      '系统关机': '关机', '系统休眠': '休眠', '系统唤醒': '唤醒',
      '调度中心 (Mission Control)': '调度中心', '启动台 (Launchpad)': '启动台',
      '地球键 🌐 (切换输入法)': '🌐输入法', '屏幕亮度 + (消费者码)': '亮度+', '屏幕亮度 − (消费者码)': '亮度−'
    };
    if ((keyWidth || 1) <= 1.25 && shortMap[s]) return shortMap[s];
    const maxLen = Math.max(6, Math.round((keyWidth || 1) * 6.5));
    if (s.length <= maxLen) return s;
    let c = s
      .replace(/右Ctrl\s*\+\s*/g, 'R^')
      .replace(/Ctrl\s*\+\s*/g, '^')
      .replace(/右Shift\s*\+\s*/g, 'R⇧')
      .replace(/Shift\s*\+\s*/g, '⇧')
      .replace(/右Alt\s*\+\s*/g, 'R⌥')
      .replace(/(?:Alt|Option)\s*\+\s*/g, '⌥')
      .replace(/右Win\s*\+\s*/g, 'R⌘')
      .replace(/(?:Win|Cmd)\s*\+\s*/g, '⌘')
      .replace(/\s*\+\s*/g, '+');
    if (c.length <= maxLen) return c;
    return c.slice(0, maxLen - 1) + '…';
  }

  function displayKeyLabel(k, macLabels) {
    if (!macLabels) return k.l;
    if (k.l === 'Win') return '⌘';
    if (k.l === 'Alt') return '⌥';
    return k.l;
  }

  const api = { CODE_MAP, MOD_BIT, MOD_HID, MOD_LABEL, modsLabel, CHIP_DEFS, MOUSE_LABEL, SYSTEM_LABEL, hidLabel, compactTargetLabel, displayKeyLabel };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.keymapCodes = api;
})(typeof window !== 'undefined' ? window : globalThis);
