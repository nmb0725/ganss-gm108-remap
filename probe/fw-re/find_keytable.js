'use strict';
// probe/fw-re/find_keytable.js — 在固件镜像里定位"格号 -> 默认 HID"表 (T4)
// 只读: 读取 keyboard-layout.js 的期望映射 (不改 app/), 在 bin 中做模式匹配打分。
// 用法: node probe/fw-re/find_keytable.js
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const BIN = path.join(ROOT, 'firmware', 'extracted', 'SN32F240B_32.bin');

// 载入布局定义 (它只是给 window.KEYBOARD 赋值)
global.window = {};
require(path.join(ROOT, 'app', 'renderer', 'keyboard-layout.js'));
const KB = global.window.KEYBOARD || [];
const exp = KB.filter(k => typeof k.cell === 'number' && typeof k.hid === 'number')
  .map(k => ({ cell: k.cell, hid: k.hid, l: k.l }));
console.log(`布局里带 hid 的键: ${exp.length} 个 (共 ${KB.length} 个键)`);
const cells = new Set(exp.map(e => e.cell));
const dup = exp.map(e => e.cell).filter((c, i, a) => a.indexOf(c) !== i);
if (dup.length) console.log('警告: 重复格号', dup);

const bin = fs.readFileSync(BIN);
const u8 = i => bin[i];
const u16 = i => bin[i] | (bin[i + 1] << 8);
const u32 = i => bin[i] | (bin[i + 1] << 8) | (bin[i + 2] << 16) | (bin[i + 3] << 24);

function scoreAt(off, enc) {
  let hit = 0, miss = 0;
  for (const e of exp) {
    const p = off + e.cell * enc;
    if (p < 0 || p + enc > bin.length) { miss++; continue; }
    const v = enc === 1 ? u8(p) : enc === 2 ? u16(p) : u32(p) & 0xff;
    if (v === e.hid) hit++; else miss++;
  }
  return { hit, miss };
}

const results = [];
for (const enc of [1, 2, 4]) {
  for (let off = 0; off + 144 * enc <= bin.length; off += 2) {
    const { hit } = scoreAt(off, enc);
    if (hit >= exp.length * 0.5) results.push({ off, enc, hit });
  }
}
results.sort((a, b) => b.hit - a.hit || (a.off - b.off));
console.log('\n候选窗口 (命中 >= 54/108):');
for (const r of results.slice(0, 8)) {
  console.log(`  off=0x${r.off.toString(16).toUpperCase()}  enc=${r.enc}B/cell  命中 ${r.hit}/${exp.length}`);
}
if (!results.length) console.log('  无');

// 打印最佳候选的前 24 格实测值 vs 期望
const top = results[0];
if (top) {
  console.log(`\n最佳候选 0x${top.off.toString(16)} enc=${top.enc}:`);
  const rows = exp.slice(0, 24).map(e => {
    const p = top.off + e.cell * top.enc;
    const v = top.enc === 1 ? u8(p) : top.enc === 2 ? u16(p) : u32(p) & 0xff;
    return `${e.l}(cell ${e.cell}) 期望 ${e.hid} 实测 ${v}${v === e.hid ? '' : ' <--'}`;
  });
  console.log(rows.join('\n'));
}
console.log(`\n缺失格号(未出现在布局里): ${[...Array(144).keys()].filter(c => !cells.has(c)).join(',')}`);
