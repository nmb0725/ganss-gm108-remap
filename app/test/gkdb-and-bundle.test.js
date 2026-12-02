'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const P = require('../main/protocol');
const CS = require('../main/config-store');
const { readSqliteTables, parseCreateTableColumns } = require('../main/sqlite-reader');
const { parseGkdb } = require('../main/gkdb-importer');

const GKDB_PATH = path.join(__dirname, '..', '..', 'probe', 'gkdb-backup-1124.gkdb');
const GOLDEN_MACRO = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'golden-macro.json'), 'utf8'));

test('sqlite-reader: 解析 CREATE TABLE 列名 (含方括号与表级约束)', () => {
  const cols = parseCreateTableColumns('CREATE TABLE FWMacroSummary([Index] INT PRIMARY KEY NOT NULL,Name TEXT, PRIMARY KEY([Index]))');
  assert.deepStrictEqual(cols, ['Index', 'Name']);
});

test('sqlite-reader & gkdb-importer: 解析 probe/gkdb-backup-1124.gkdb 并逐字节匹配金样宏库', () => {
  const tables = readSqliteTables(GKDB_PATH);
  assert.strictEqual(tables.ProfileSummary.length, 4);
  assert.strictEqual(tables.MacroSummary.length, 11);

  const res = parseGkdb(GKDB_PATH);
  assert.deepStrictEqual(res.warnings, []);
  assert.strictEqual(res.profiles.length, 4);
  assert.strictEqual(res.macros.length, 11);

  const p0 = res.profiles.find(p => p.name === 'Profile0');
  assert.strictEqual(p0.overrides.length, 10);
  assert.deepStrictEqual(p0.overrides.find(o => o.cell === 92), { cell: 92, action: 'disable' });
  assert.deepStrictEqual(p0.overrides.find(o => o.cell === 74), { cell: 74, action: 'macro', slot: 1, mode: 0, loop: 0, target: 'ctrrrl1' });

  const p1 = res.profiles.find(p => p.name === 'Profile1');
  assert.strictEqual(p1.overrides.length, 42);
  assert.strictEqual(p1.overrides.find(o => o.cell === 56).mode, 2);

  // GROUPR StepCount=5 (第6条失效延时 3,3000 必须被截断)
  const groupr = res.macros.find(m => m.name === 'GROUPR');
  assert.strictEqual(groupr.steps.length, 3);
  assert.strictEqual(groupr.steps[2].delay, 0);

  // gkdb-backup-1124.gkdb 中的槽 9 (RRR holding) 含 3 条连续 {wait:52}, 其余槽 0..8 与早期抓包金样完全一致
  const rrr = res.macros.find(m => m.slot === 9);
  assert.deepStrictEqual(rrr.steps.slice(-3), [{ wait: 52 }, { wait: 52 }, { wait: 52 }]);
  const matchedGolden = res.macros.slice(0, 10).map(m => m.slot === 9
    ? { ...m, steps: [
      { hid: 0x15, down: 1, delay: 1000 }, { hid: 0x15, down: 0, delay: 1000 },
      { hid: 0x15, down: 1, delay: 1000 }, { hid: 0x15, down: 0, delay: 0 }
    ] }
    : m);
  const { seg15, seg17 } = P.buildMacroSegments(matchedGolden);
  const blocks15 = [];
  for (let i = 0; i < 13; i++) blocks15.push(seg15.subarray(i * 64, (i + 1) * 64).toString('hex'));
  assert.deepStrictEqual(blocks15, GOLDEN_MACRO.blocks15);
  assert.strictEqual(seg17.toString('hex'), GOLDEN_MACRO.blocks17[0]);

  // 槽 10 鼠标宏包含全部 5 按钮 + 上下滚轮
  const mouse = res.macros.find(m => m.slot === 10);
  assert.strictEqual(mouse.name, 'mouse');
  assert.ok(mouse.steps.some(s => s.mouse === 'wheel-down'));
});

test('宏库导出导入 & 冲突合并 & 绑定重映射', () => {
  const libA = [
    { slot: 0, name: 'A0', steps: [{ hid: 4, down: 1, delay: 10 }, { hid: 4, down: 0, delay: 0 }] },
    { slot: 1, name: 'A1', steps: [{ hid: 5, down: 1, delay: 10 }, { hid: 5, down: 0, delay: 0 }] }
  ];
  const txt = CS.exportMacroLibraryText(libA);
  const back = CS.importMacroLibraryText(txt);
  assert.strictEqual(back.length, 2);

  const incoming = [
    { slot: 0, name: 'B0', steps: [{ hid: 6, down: 1, delay: 10 }, { hid: 6, down: 0, delay: 0 }] },
    { slot: 5, name: 'B5', steps: [{ hid: 7, down: 1, delay: 10 }, { hid: 7, down: 0, delay: 0 }] }
  ];
  const merged = CS.mergeMacros(libA, incoming, 'merge');
  assert.strictEqual(merged.remapped, 1);
  assert.strictEqual(merged.slotMap.get(0), 2);
  assert.strictEqual(merged.slotMap.get(5), 5);
  assert.deepStrictEqual(merged.slots.map(m => m.slot), [0, 1, 2, 5]);

  const cfg = { schema: 1, name: 't', overrides: [{ cell: 10, action: 'macro', slot: 0, mode: 0 }, { cell: 11, action: 'macro', slot: 5, mode: 0 }] };
  const remappedCfg = CS.remapMacroBindings(cfg, merged.slotMap);
  assert.strictEqual(remappedCfg.overrides[0].slot, 2);
  assert.strictEqual(remappedCfg.overrides[1].slot, 5);

  const replaced = CS.mergeMacros(libA, incoming, 'replace');
  assert.strictEqual(replaced.remapped, 0);
  assert.deepStrictEqual(replaced.slots.map(m => m.slot), [0, 5]);
});

test('配置包导出导入: 仅打包引用到的宏并支持 BAD_NAME 容错', () => {
  const cfg = { schema: 1, name: '游戏档', overrides: [{ cell: 20, action: 'macro', slot: 1, mode: 0, target: 'A1' }] };
  const lib = [
    { slot: 0, name: '未用', steps: [{ hid: 4, down: 1, delay: 0 }] },
    { slot: 1, name: 'A1', steps: [{ hid: 5, down: 1, delay: 0 }] }
  ];
  const bundleTxt = CS.exportBundleText(cfg, lib, { allMacros: false });
  const parsed = CS.importBundleText(bundleTxt);
  assert.strictEqual(parsed.badName, false);
  assert.strictEqual(parsed.profile.name, '游戏档');
  assert.deepStrictEqual(parsed.macros.map(m => m.slot), [1]);

  const badNameBundle = JSON.stringify({ schema: 1, kind: 'gm108-bundle', profile: { schema: 1, name: '../bad', overrides: [] }, macros: [] });
  const badRes = CS.importBundleText(badNameBundle);
  assert.strictEqual(badRes.badName, true);
});

test('importProfileOrBundleText: 自动识别单配置档与配置包并处理 BAD_NAME / 非法 JSON', () => {
  const store = new CS.ConfigStore(os.tmpdir());
  const singleTxt = store.exportText({ schema: 1, name: '单配置', overrides: [{ cell: 1, action: 'disable' }] });
  const singleRes = CS.importProfileOrBundleText(singleTxt);
  assert.strictEqual(singleRes.kind, 'profile');
  assert.strictEqual(singleRes.badName, false);
  assert.strictEqual(singleRes.profile.name, '单配置');
  assert.deepStrictEqual(singleRes.macros, []);

  const badSingleTxt = JSON.stringify({ schema: 1, name: '../bad', overrides: [] });
  const badSingleRes = CS.importProfileOrBundleText(badSingleTxt);
  assert.strictEqual(badSingleRes.kind, 'profile');
  assert.strictEqual(badSingleRes.badName, true);

  const cfg = { schema: 1, name: '包配置', overrides: [{ cell: 20, action: 'macro', slot: 1, mode: 0, target: 'A1' }] };
  const lib = [{ slot: 1, name: 'A1', steps: [{ hid: 5, down: 1, delay: 0 }] }];
  const bundleTxt = CS.exportBundleText(cfg, lib);
  const bundleRes = CS.importProfileOrBundleText(bundleTxt);
  assert.strictEqual(bundleRes.kind, 'bundle');
  assert.strictEqual(bundleRes.badName, false);
  assert.strictEqual(bundleRes.profile.name, '包配置');
  assert.strictEqual(bundleRes.macros.length, 1);

  assert.throws(() => CS.importProfileOrBundleText('{not-json'), /合法 JSON/);
});

test('sanitizeProfileName & 应用图标魔数校验', () => {
  assert.strictEqual(CS.sanitizeProfileName('Profile 0 / test!', []), 'Profile_0_test');
  assert.strictEqual(CS.sanitizeProfileName('!!!', []), 'Profile');
  assert.strictEqual(CS.sanitizeProfileName('游戏', ['游戏', '游戏_2']), '游戏_3');
  assert.ok(CS.sanitizeProfileName('A'.repeat(40), ['A'.repeat(32)]).length <= 32);

  const buildDir = path.join(__dirname, '..', 'build');
  const png = fs.readFileSync(path.join(buildDir, 'icon.png'));
  assert.strictEqual(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const ico = fs.readFileSync(path.join(buildDir, 'icon.ico'));
  assert.strictEqual(ico.readUInt16LE(0), 0);
  assert.strictEqual(ico.readUInt16LE(2), 1);
  assert.strictEqual(ico.readUInt16LE(4), 5);
  const icns = fs.readFileSync(path.join(buildDir, 'icon.icns'));
  assert.strictEqual(icns.subarray(0, 4).toString('ascii'), 'icns');
  assert.strictEqual(icns.readUInt32BE(4), icns.length);
});
