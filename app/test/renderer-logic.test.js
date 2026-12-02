'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { test } = require('node:test');
const assert = require('node:assert');

const P = require('../main/protocol');
const CS = require('../main/config-store');
const { entrySig, macroLibSig } = require('../renderer/entry-sig');
const KC = require('../renderer/keymap-codes');
const { PRESETS, applyPresetToOverrides } = require('../renderer/presets');
const ML = require('../renderer/macro-logic');
const { DICT } = require('../renderer/i18n');

test('macroLibSig: 仅改宏名签名不变, 改步骤/槽号签名变化', () => {
  const a = [{ slot: 1, name: '旧名', steps: [{ hid: 4, down: 1, delay: 10 }] }];
  const b = [{ slot: 1, name: '新名', steps: [{ hid: 4, down: 1, delay: 10 }] }];
  const c = [{ slot: 1, name: '旧名', steps: [{ hid: 4, down: 1, delay: 20 }] }];
  assert.strictEqual(macroLibSig(a), macroLibSig(b));
  assert.notStrictEqual(macroLibSig(a), macroLibSig(c));
  assert.strictEqual(typeof entrySig({ action: 'disable' }), 'string');
  assert.strictEqual(entrySig({ action: 'system', code: 'sleep' }), 's:sleep');
});

test('keymap-codes: 包含 ContextMenu 与 F13-F24, 紧凑标签正确缩写', () => {
  assert.strictEqual(KC.CODE_MAP.ContextMenu.hid, 101);
  assert.strictEqual(KC.CODE_MAP.F13.hid, 104);
  assert.strictEqual(KC.CODE_MAP.F24.hid, 115);
  assert.strictEqual(KC.SYSTEM_LABEL.sleep, '系统休眠');
  assert.strictEqual(KC.compactTargetLabel('系统休眠', 1), '休眠');
  assert.strictEqual(KC.compactTargetLabel('Ctrl + Shift + Esc', 1), '^⇧Esc');
  assert.strictEqual(KC.compactTargetLabel('鼠标左键', 1), '左键');
  assert.ok(KC.compactTargetLabel('VeryLongCustomMacroName', 1).length <= 7);
});

test('keyboard-layout: 108 键唯一格号与 V1.16 固件格号校准 (\\=67, 左Shift=73)', () => {
  const src = fs.readFileSync(path.join(__dirname, '../renderer/keyboard-layout.js'), 'utf8');
  const ctx = { window: {} };
  vm.runInNewContext(src, ctx);
  const kb = ctx.window.KEYBOARD;
  assert.strictEqual(kb.length, 108);
  const cells = kb.map(k => k.cell);
  assert.ok(cells.every(c => Number.isInteger(c) && c >= 1 && c <= 143));
  assert.strictEqual(new Set(cells).size, 108);
  assert.strictEqual(kb.find(k => k.hid === 49).cell, 67, '反斜杠格号应为 67');
  assert.strictEqual(kb.find(k => k.hid === 225).cell, 73, '左 Shift 格号应为 73');
  assert.strictEqual(kb.find(k => k.hid === 229).cell, 84, '右 Shift 格号应为 84');
  assert.strictEqual(kb.find(k => k.l === 'Fn').cell, 96, 'Fn 格号应为 96');
});

test('presets: 所有内置场景预设均通过配置校验与协议编码', () => {
  assert.ok(PRESETS.length >= 4);
  for (const p of PRESETS) {
    const cfg = { schema: 1, name: p.id, overrides: applyPresetToOverrides([], p.overrides, 'replace') };
    assert.doesNotThrow(() => CS.validateConfig(cfg), p.id);
    assert.doesNotThrow(() => P.buildKeymap(cfg), p.id);
  }
  const merged = applyPresetToOverrides([{ cell: 1, action: 'disable' }], PRESETS[0].overrides, 'merge');
  assert.ok(merged.some(o => o.cell === 1 && o.action === 'disable'));
});

test('macro-logic: 录制规范化 / 批量延时 / 插入 / 拖拽重排 / 组合键展开', () => {
  // 开头孤立释放丢弃, 未释放补齐
  const norm = ML.mmNormalizeEvents([
    { kind: 'key', hid: 4, label: 'A', down: false, t: 10 },
    { kind: 'key', hid: 5, label: 'B', down: true, t: 20 },
    { kind: 'mouse', button: 'wheel-up', label: '滚轮上滚', down: true, t: 30 }
  ], 100);
  assert.strictEqual(norm.length, 3);
  assert.strictEqual(norm[0].hid, 5);
  assert.strictEqual(norm[2].down, false);
  assert.strictEqual(norm[2].t, 100);

  // 组合键展开 (Ctrl + C -> 4 步)
  const combo = ML.buildComboSteps(0x01, 6, 'C', { holdMs: 30, gapMs: 15 });
  assert.strictEqual(combo.length, 4);
  assert.deepStrictEqual(combo.map(s => [s.hid, s.down]), [[0xe0, true], [6, true], [6, false], [0xe0, false]]);

  // 插入 & 重排
  const ins = ML.insertRowsAt(combo, 0, [{ kind: 'delay', ms: 50 }]);
  assert.strictEqual(ins.rows.length, 5);
  assert.strictEqual(ins.rows[1].kind, 'delay');
  const reordered = ML.reorderRow(ins.rows, 1, 3);
  assert.strictEqual(reordered[3].kind, 'delay');

  // 批量延时
  const unified = ML.unifyDelays(combo, 25);
  assert.deepStrictEqual(unified.map(r => r.delay), [25, 25, 25, 0]);
  const scaled = ML.scaleDelays(unified, 2);
  assert.deepStrictEqual(scaled.map(r => r.delay), [50, 50, 50, 0]);
  const trimmed = ML.trimEdgeDelays([{ kind: 'delay', ms: 50 }, ...unified, { kind: 'delay', ms: 90 }]);
  assert.strictEqual(trimmed.length, 4);
  assert.strictEqual(trimmed[trimmed.length - 1].delay, 0);
});

test('i18n: 中英文词典 key 完全对齐且值非空', () => {
  const zhKeys = Object.keys(DICT.zh).sort();
  const enKeys = Object.keys(DICT.en).sort();
  assert.deepStrictEqual(zhKeys, enKeys);
  assert.ok(zhKeys.length >= 100);
  for (const k of zhKeys) {
    assert.ok(typeof DICT.zh[k] === 'string' && DICT.zh[k].length > 0, `zh.${k}`);
    assert.ok(typeof DICT.en[k] === 'string' && DICT.en[k].length > 0, `en.${k}`);
  }
});
