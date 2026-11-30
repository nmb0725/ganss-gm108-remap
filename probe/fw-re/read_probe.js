'use strict';
// probe/fw-re/read_probe.js — 实机只读探针: 验证固件段读取 (0x05/0x10/0x12/0x14/0x16) 与 32-bit 校验和闭环
// 红线: 只发只读命令 (04 18 心跳 / 04 ab 握手 / 04 02 状态 / 04 05,10,12,14,16 读),
//       绝不下发 0x11/0x13/0x15/0x17 写命令, 不发 04 f0 提交。
// 用法: node probe/fw-re/read_probe.js [--cmd 0x10] [--count N] [--gets N] [--repeat K] [--decode] [--aa55] [--full]
const path = require('path');
const crypto = require('crypto');
const HID = require(path.join(__dirname, '..', '..', 'app', 'node_modules', 'node-hid'));
const { HidTransport } = require(path.join(__dirname, '..', '..', 'app', 'main', 'hid-transport'));
const { sumBytes32, decodeKeymap, decodeMacroSegment } = require(path.join(__dirname, '..', '..', 'app', 'main', 'protocol'));

const DEFAULT_COUNTS = { 0x05: 2, 0x10: 10, 0x12: 18, 0x14: 48, 0x16: 1 };

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const CMD = parseInt(arg('--cmd', '0x10'), 0);
const COUNT = parseInt(arg('--count', String(DEFAULT_COUNTS[CMD] ?? 10)), 10);
const GETS = parseInt(arg('--gets', String(COUNT)), 10);
const REPEAT = Math.max(1, parseInt(arg('--repeat', '1'), 10));
const NOHS = args.includes('--nohs');      // 跳过 ab 握手
const RESEND = args.includes('--resend');  // 每次 GET 前重发读命令
const FULL = args.includes('--full');      // 打印整块 64B
const DECODE = args.includes('--decode');  // 调用 protocol 解码 (0x10 键位 / 0x14 宏库)
const DELAY = parseInt(arg('--delay', '20'), 10); // GET 间隔 ms
const AA = args.includes('--aa55');        // 打印每块内所有 AA55 位置
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hex = b => Buffer.from(b).toString('hex').replace(/(..)/g, '$1 ').trim();

function findPath() {
  const ds = HID.devices().filter(d => d.vendorId === 0x0C45 && d.productId === 0x8006 && d.interface === 0);
  const kbd = ds.find(d => d.usagePage === 1 && d.usage === 6) || ds[0];
  if (!kbd) throw new Error('未找到 0C45:8006 MI_00 接口 (键盘是否插好? 官方老软件是否在运行?)');
  return kbd.path;
}

// 发 SET 并等 MCU 处理后再取应答 (避免 0ms GET 抢占共享 EP0 缓冲触发状态机提前推进)
async function roundtrip(dev, payload, label) {
  dev.set(Buffer.from(payload));
  await sleep(15);
  const r = dev.get();
  console.log(`  ${label}: SET ${hex(payload)}  ->  GET ${r ? hex(r) : 'null'}`);
  return r;
}

async function runOnce(dev, passIdx) {
  const tag = REPEAT > 1 ? `[pass ${passIdx + 1}/${REPEAT}] ` : '';

  console.log(`\n${tag}[1] heartbeat 04 18`);
  await roundtrip(dev, [0x04, 0x18], 'hb');
  await sleep(30);

  console.log(`\n${tag}[2] handshake 04 ab`);
  if (NOHS) console.log('  (--nohs 跳过)');
  else { await roundtrip(dev, [0x04, 0xab], 'begin'); await sleep(30); }

  console.log(`\n${tag}[3] challenge (64B random, 不读)`);
  dev.set(crypto.randomBytes(64));
  await sleep(30);

  console.log(`\n${tag}[4] status1 04 02`);
  await roundtrip(dev, [0x04, 0x02], 'status1');
  await sleep(30);

  const header = [0x04, CMD, 0, 0, 0, 0, 0, 0, COUNT & 0xff, (COUNT >> 8) & 0xff];
  console.log(`\n${tag}[5] read cmd 0x${CMD.toString(16)} count=${COUNT}`);
  dev.set(Buffer.from(header));
  console.log(`  read-header: SET ${hex(header)}  (无头回显, 等待 MCU 装填块 0)`);
  await sleep(Math.max(DELAY, 20));

  console.log(`\n${tag}[6] 连续 GET ${GETS} 次`);
  const blocks = [];
  for (let i = 0; i < GETS; i++) {
    if (RESEND) { dev.set(Buffer.from(header)); await sleep(15); }
    const r = dev.get();
    if (!r) { console.log(`  GET#${i}: null`); await sleep(DELAY); continue; }
    const payload = r.slice(1);
    blocks.push(Buffer.from(payload));
    const tail = payload.slice(-4);
    if (AA) {
      const pos = [];
      for (let k = 0; k + 1 < payload.length; k++) if (payload[k] === 0xAA && payload[k + 1] === 0x55) pos.push(k);
      console.log(`  GET#${i}: aa55@[${pos.join(',')}]  head=${hex(payload.slice(0, 8))}  last2=${hex(payload.slice(-2))}`);
    } else if (FULL) console.log(`  GET#${i}: ${hex(payload)}`);
    else console.log(`  GET#${i}: ${hex(payload.slice(0, 16))} ... ${hex(tail)}  (aa55@end=${tail[2] === 0xaa && tail[3] === 0x55})`);
    await sleep(DELAY);
  }

  console.log(`\n${tag}[7] status2 04 02 (关窗并校验 32-bit 字节和)`);
  const s2 = await roundtrip(dev, [0x04, 0x02], 'status2');
  const expectedSum = sumBytes32(blocks);
  if (s2 && s2.length >= 9) {
    const devSum = s2.readUInt32LE(5);
    const ok = devSum === expectedSum;
    console.log(`  checksum: device=0x${devSum.toString(16).padStart(8, '0')} (${devSum}), computed=0x${expectedSum.toString(16).padStart(8, '0')} (${expectedSum}) -> ${ok ? 'MATCH' : 'MISMATCH'}`);
  } else {
    console.log(`  checksum: 无法读取 status2 [5..8], 本地计算=0x${expectedSum.toString(16).padStart(8, '0')}`);
  }
  await sleep(30);

  console.log(`\n${tag}[8] final heartbeat 04 18`);
  await roundtrip(dev, [0x04, 0x18], 'final-hb');

  const joined = Buffer.concat(blocks);
  console.log(`\n${tag}汇总: ${blocks.length} 块 / ${joined.length} 字节; 前 8 字节: ${hex(joined.slice(0, 8))}`);
  const idx = joined.indexOf(Buffer.from([0xaa, 0x55]));
  console.log(`${tag}首个 AA 55 位置: ` + (idx < 0 ? '未找到' : '0x' + idx.toString(16)));
  return joined;
}

(async () => {
  const p = findPath();
  console.log('device:', p.split('#').slice(0, 3).join('#'));
  console.log(`params: cmd=0x${CMD.toString(16)} count=${COUNT} gets=${GETS} repeat=${REPEAT} decode=${DECODE}`);
  const dev = new HidTransport(p).open();
  try {
    const runs = [];
    for (let i = 0; i < REPEAT; i++) {
      if (i > 0) await sleep(80);
      runs.push(await runOnce(dev, i));
    }

    if (REPEAT > 1) {
      console.log('\n=== 多次重复读取一致性对比 ===');
      const base = runs[0];
      for (let i = 1; i < runs.length; i++) {
        if (runs[i].equals(base)) {
          console.log(`  pass #${i + 1} == pass #1: IDENTICAL (${base.length}B)`);
        } else {
          let diffs = 0, first = -1;
          const len = Math.max(base.length, runs[i].length);
          for (let k = 0; k < len; k++) {
            if (base[k] !== runs[i][k]) { if (first < 0) first = k; diffs++; }
          }
          console.log(`  pass #${i + 1} != pass #1: DIFF (${diffs} bytes differ, first @0x${first.toString(16)})`);
        }
      }
    }

    if (DECODE && runs[0] && runs[0].length) {
      console.log('\n=== 协议解码结果 ===');
      if (CMD === 0x10) {
        const km = decodeKeymap(runs[0]);
        console.log(`keymap: overrides=${km.overrides.length}, unknownCells=${km.unknownCells.length}, hasTrailer=${km.hasTrailer}`);
        for (const o of km.overrides) console.log(' ', JSON.stringify(o));
        if (km.unknownCells.length) console.log('  unknown:', km.unknownCells);
      } else if (CMD === 0x14) {
        const mac = decodeMacroSegment(runs[0]);
        console.log(`macros: count=${mac.macros.length}, hasTrailer=${mac.hasTrailer}, warnings=${mac.warnings.length}`);
        for (const m of mac.macros) console.log(`  slot=${m.slot} name=${m.name} steps=${m.steps.length}`);
        if (mac.warnings.length) console.log('  warnings:', mac.warnings);
      } else {
        console.log(`cmd 0x${CMD.toString(16)} 暂未提供解码器 (仅支持 0x10 / 0x14)`);
      }
    }
  } catch (e) {
    console.error('\nERROR:', e.message);
    process.exitCode = 1;
  } finally {
    dev.close();
  }
})();
