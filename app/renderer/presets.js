'use strict';
// 一键场景预设模板 (应用到草稿, 不直接写键盘)
(function (root) {
  const PRESETS = [
    {
      id: 'macos',
      nameZh: 'macOS 适配 (⌘/⌥ 互换 + 亮度/调度/地球)',
      nameEn: 'macOS Layout (⌘/⌥ Swap + Brightness / Mission Control)',
      descZh: '将左 Win ↔ 左 Alt 互换为 Cmd / Option，ScrLk/Pause 设为亮度 −/+，自定义键设为调度中心，菜单键设为地球键 (切换输入法)。',
      descEn: 'Swap Left Win ↔ Left Alt (Cmd / Option), ScrLk/Pause → Brightness −/+, Custom → Mission Control, Menu → Globe.',
      overrides: [
        { cell: 92, action: 'remap', mod: 0x04, hid: null, target: 'Alt' },
        { cell: 93, action: 'remap', mod: 0x08, hid: null, target: 'Win' },
        { cell: 113, action: 'remap', mod: 0, hid: 71, target: '亮度 − (F14)' },
        { cell: 115, action: 'remap', mod: 0, hid: 72, target: '亮度 + (F15)' },
        { cell: 109, action: 'media', usage: 671, target: '调度中心 (Mission Control)' },
        { cell: 97, action: 'media', usage: 669, target: '地球键 🌐 (切换输入法)' }
      ]
    },
    {
      id: 'dev-esc',
      nameZh: '开发者 (Caps → Esc, 菜单 → 右Ctrl)',
      nameEn: 'Developer (Caps → Esc, Menu → Right Ctrl)',
      descZh: 'Vim / 终端高频优化：Caps 改为 Esc，菜单键改为右 Ctrl。',
      descEn: 'Vim / terminal friendly: Caps Lock → Esc, Context Menu → Right Ctrl.',
      overrides: [
        { cell: 55, action: 'remap', mod: 0, hid: 41, target: 'Esc' },
        { cell: 97, action: 'remap', mod: 0x10, hid: null, target: '右Ctrl' }
      ]
    },
    {
      id: 'dev-ctrl',
      nameZh: 'HHKB 风格 (Caps ↔ 左Ctrl)',
      nameEn: 'HHKB Style (Caps → Left Ctrl, Right Ctrl → Caps)',
      descZh: '将 Caps Lock 改为左 Ctrl，把右 Ctrl 改为 Caps Lock 保留大小写切换。',
      descEn: 'Map Caps Lock to Left Ctrl and Right Ctrl to Caps Lock.',
      overrides: [
        { cell: 55, action: 'remap', mod: 0x01, hid: null, target: 'Ctrl' },
        { cell: 98, action: 'remap', mod: 0, hid: 57, target: 'Caps' }
      ]
    },
    {
      id: 'gaming',
      nameZh: '游戏防误触 (禁用左 Win + 菜单 + Caps)',
      nameEn: 'Gaming Mode (Disable Left Win, Menu & Caps)',
      descZh: '禁用左 Win、菜单键和 Caps Lock，防止游戏切出桌面或误触大写。',
      descEn: 'Disable Left Win, Context Menu, and Caps Lock to avoid accidental interruptions.',
      overrides: [
        { cell: 55, action: 'disable' },
        { cell: 92, action: 'disable' },
        { cell: 97, action: 'disable' }
      ]
    }
  ];

  function applyPresetToOverrides(existingOverrides, presetOverrides, mode = 'merge') {
    const base = mode === 'replace' ? [] : (existingOverrides || []).map(o => ({ ...o }));
    const map = new Map(base.map(o => [o.cell, o]));
    for (const o of presetOverrides) map.set(o.cell, { ...o });
    return [...map.values()].sort((a, b) => a.cell - b.cell);
  }

  const api = { PRESETS, applyPresetToOverrides };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.gmPresets = api;
})(typeof window !== 'undefined' ? window : globalThis);
