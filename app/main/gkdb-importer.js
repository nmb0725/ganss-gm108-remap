'use strict';
// 官方老软件 GamingKeyboard.gkdb 导入器: 解析宏库 (MacroSummary/FWMacroSummary/MacroStep) 与配置档 (ProfileSummary/KeyCustomization)。
const { readSqliteTables } = require('./sqlite-reader');
const { MIN_CELL, MAX_CELL, MACRO_SLOTS } = require('./protocol');

// Windows Virtual-Key (VK) -> [USB HID usage (page 07), 显示名称]
const VK_TO_HID = (() => {
  const m = new Map();
  const add = (vk, hid, label) => m.set(vk, [hid, label]);
  for (let c = 65; c <= 90; c++) add(c, 4 + c - 65, String.fromCharCode(c)); // A..Z
  for (let d = 1; d <= 9; d++) add(48 + d, 29 + d, String(d));             // 1..9
  add(48, 39, '0');
  for (let i = 0; i < 12; i++) add(112 + i, 58 + i, 'F' + (i + 1));         // F1..F12
  for (let i = 0; i < 12; i++) add(124 + i, 104 + i, 'F' + (i + 13));       // F13..F24
  add(96, 98, 'Num 0');
  for (let d = 1; d <= 9; d++) add(96 + d, 89 + d - 1, 'Num ' + d);         // Numpad 1..9
  Object.entries({
    8: [42, '⌫'], 9: [43, 'Tab'], 13: [40, '⏎'], 16: [225, 'Shift'], 17: [224, 'Ctrl'], 18: [226, 'Alt'],
    19: [72, 'Pause'], 20: [57, 'Caps'], 27: [41, 'Esc'], 32: [44, 'Space'],
    33: [75, 'PgUp'], 34: [78, 'PgDn'], 35: [77, 'End'], 36: [74, 'Home'],
    37: [80, '←'], 38: [82, '↑'], 39: [79, '→'], 40: [81, '↓'],
    44: [70, 'PrtSc'], 45: [73, 'Ins'], 46: [76, 'Del'],
    91: [227, 'Win'], 92: [231, '右Win'], 93: [101, '≡'],
    106: [85, 'Num *'], 107: [87, 'Num +'], 109: [86, 'Num -'], 110: [99, 'Num .'], 111: [84, 'Num /'],
    144: [83, 'NumLk'], 145: [71, 'ScrLk'],
    160: [225, 'Shift'], 161: [229, '右Shift'], 162: [224, 'Ctrl'], 163: [228, '右Ctrl'],
    164: [226, 'Alt'], 165: [230, '右Alt'],
    186: [51, ';'], 187: [46, '='], 188: [54, ','], 189: [45, '-'],
    190: [55, '.'], 191: [56, '/'], 192: [53, '`'],
    219: [47, '['], 220: [49, '\\'], 221: [48, ']'], 222: [52, "'"]
  }).forEach(([vk, pair]) => add(Number(vk), pair[0], pair[1]));
  return m;
})();

const GKDB_MOUSE_BTN = ['left', 'right', 'middle', 'back', 'forward'];

function parseGkdb(input) {
  const tables = readSqliteTables(input);
  const warnings = [];
  const fwMacroRows = tables.FWMacroSummary || [];
  const macroSumRows = tables.MacroSummary || [];
  const macroStepRows = tables.MacroStep || [];
  const profileRows = tables.ProfileSummary || [];
  const keyRows = tables.KeyCustomization || [];

  // 1. 宏槽映射 (Index -> Name)
  const slotByName = new Map();
  const slotEntries = [];
  for (const r of fwMacroRows) {
    const slot = Number(r.Index);
    const name = typeof r.Name === 'string' ? r.Name.trim() : '';
    if (!Number.isInteger(slot) || slot < 0 || slot >= MACRO_SLOTS || !name) continue;
    slotByName.set(name, slot);
    slotEntries.push({ slot, name });
  }
  slotEntries.sort((a, b) => a.slot - b.slot);

  const stepCountByName = new Map();
  for (const r of macroSumRows) {
    if (r.Name) stepCountByName.set(String(r.Name), Number(r.StepCount));
  }

  const stepsByName = new Map();
  for (const r of macroStepRows) {
    const name = String(r.Name || '');
    if (!stepsByName.has(name)) stepsByName.set(name, []);
    stepsByName.get(name).push({ idx: Number(r.StepIndex), step: String(r.Step || '') });
  }

  const macros = [];
  for (const { slot, name } of slotEntries) {
    const rawList = (stepsByName.get(name) || []).sort((a, b) => a.idx - b.idx);
    const limit = stepCountByName.has(name) ? stepCountByName.get(name) : rawList.length;
    const filtered = rawList.filter(x => x.idx < limit);
    const steps = [];
    let broken = false;
    for (const item of filtered) {
      const parts = item.step.split(',').map(s => s.trim());
      const kind = Number(parts[0]);
      if (kind === 0) {
        const vk = Number(parts[1]);
        const isUp = Number(parts[2]);
        const mapped = VK_TO_HID.get(vk);
        if (!mapped) { warnings.push(`宏「${name}」含未映射 VK ${vk}, 已跳过`); broken = true; break; }
        steps.push({ hid: mapped[0], down: isUp === 0 ? 1 : 0, delay: 0 });
      } else if (kind === 1) {
        const btnIdx = Number(parts[1]);
        const isUp = Number(parts[2]);
        if (btnIdx === 5) {
          steps.push({ mouse: isUp === 0 ? 'wheel-up' : 'wheel-down', down: 1, delay: 0 });
        } else if (GKDB_MOUSE_BTN[btnIdx]) {
          steps.push({ mouse: GKDB_MOUSE_BTN[btnIdx], down: isUp === 0 ? 1 : 0, delay: 0 });
        } else {
          warnings.push(`宏「${name}」含未知鼠标码 ${btnIdx}, 已跳过`); broken = true; break;
        }
      } else if (kind === 3) {
        const ms = Math.max(0, Math.round(Number(parts[1]) || 0));
        if (!ms) continue;
        const prev = steps[steps.length - 1];
        if (prev && prev.wait == null && prev.delay === 0) prev.delay = ms;
        else if (steps.length) steps.push({ wait: ms });
        else warnings.push(`宏「${name}」开头延时 ${ms}ms 已忽略`);
      } else {
        warnings.push(`宏「${name}」含未知步骤 "${item.step}"`);
      }
    }
    if (!broken && steps.length) macros.push({ slot, name, steps });
  }

  // 2. 配置档
  const keysByProfile = new Map();
  for (const r of keyRows) {
    const p = String(r.ProfileName || '');
    if (!keysByProfile.has(p)) keysByProfile.set(p, []);
    keysByProfile.get(p).push(r);
  }

  const profileList = profileRows.length
    ? profileRows.map(r => ({ name: String(r.Name), isActive: !!r.IsActive }))
    : [...keysByProfile.keys()].map((name, i) => ({ name, isActive: i === 0 }));

  const profiles = [];
  for (const p of profileList) {
    const overrides = [];
    const seenCells = new Set();
    const rows = (keysByProfile.get(p.name) || []).sort((a, b) => Number(a.KeyIndex) - Number(b.KeyIndex));
    for (const r of rows) {
      const cell = Number(r.KeyIndex);
      const def = String(r.Definition || '').trim();
      if (!def || def.startsWith('0?')) continue;
      if (!Number.isInteger(cell) || cell < MIN_CELL || cell > MAX_CELL) {
        warnings.push(`配置「${p.name}」格号 ${r.KeyIndex} 越界 (${def}), 已跳过`);
        continue;
      }
      if (seenCells.has(cell)) continue;
      const parts = def.split('?');
      const kind = parts[0];
      if (kind === '8') {
        overrides.push({ cell, action: 'disable' });
        seenCells.add(cell);
      } else if (kind === '1') {
        const vk = Number(parts[1]);
        const mapped = VK_TO_HID.get(vk);
        if (!mapped) {
          warnings.push(`配置「${p.name}」格 ${cell} 改键 VK ${vk} 未支持, 已跳过`);
          continue;
        }
        const [hid, label] = mapped;
        if (hid >= 0xe0 && hid <= 0xe7) {
          overrides.push({ cell, action: 'remap', mod: 1 << (hid - 0xe0), hid: null, target: label });
        } else {
          overrides.push({ cell, action: 'remap', mod: 0, hid, target: label });
        }
        seenCells.add(cell);
      } else if (kind === '3') {
        const mName = parts[1] || '';
        const slot = slotByName.get(mName);
        if (slot == null) {
          warnings.push(`配置「${p.name}」格 ${cell} 引用的宏「${mName}」未找到槽号, 已跳过`);
          continue;
        }
        const modeRaw = Number(parts[2]) || 0;
        const mode = (modeRaw === 0 || modeRaw === 1 || modeRaw === 2) ? modeRaw : 0;
        const loop = mode === 1 ? Math.max(1, Math.min(255, Number(parts[3]) || 1)) : 0;
        overrides.push({ cell, action: 'macro', slot, mode, loop, target: mName });
        seenCells.add(cell);
      } else {
        warnings.push(`配置「${p.name}」格 ${cell} 定义 "${def}" 暂不支持, 已跳过`);
      }
    }
    profiles.push({ name: p.name, isActive: p.isActive, overrides });
  }

  return { profiles, macros, warnings };
}

module.exports = { parseGkdb, VK_TO_HID };
