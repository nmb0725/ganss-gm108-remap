'use strict';
// probe/fw-re/read_probe.js — 实机只读探针: 验证固件是否存在"段读取"命令 (0x10/0x12/0x14/0x16)
// 红线: 只发只读命令 (04 18 心跳 / 04 ab 握手 / 04 02 状态 / 04 10..16 读), 绝不下发
//       0x11/0x13/0x15/0x17 写命令, 不发 04 f0 提交。不修改 app/ 任何文件, 只 require 其传输层。
// 用法: node probe/fw-re/read_probe.js [--cmd 0x10] [--count 9] [--gets 12]
const path = require('path');
const HID = require(path.join(__dirname, '..', '..', 'app', 'node_modules', 'node-hid'));
const { HidTransport } = require(path.join(__dirname, '..', '..', 'app', 'main', 'hid-transport'));

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const CMD = parseInt(arg('--cmd', '0x10'), 0);
const COUNT = parseInt(arg('--count', '9'), 10);
const GETS = parseInt(arg('--gets', '12'), 10);
const NOHS = args.includes('--nohs');      // 跳过 ab 握手
const RESEND = args.includes('--resend');  // 每次 GET 前重发读命令
const FULL = args.includes('--full');      // 打印整块 64B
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

// 发 SET 并取应答 (沿用 app 的 65B 封装与滞留重读)
function roundtrip(dev, payload, label) {
  dev.set(Buffer.from(payload));
  const r = dev.get();
  console.log(`  ${label}: SET ${hex(payload)}  ->  GET ${r ? hex(r) : 'null'}`);
  return r;
}

(async () => {
  const p = findPath();
  console.log('device:', p.split('#').slice(0, 3).join('#'));
  const dev = new HidTransport(p).open();
  try {
    console.log('\n[1] heartbeat 04 18');
    roundtrip(dev, [0x04, 0x18], 'hb');
    await sleep(30);

    console.log('\n[2] handshake 04 ab');
    if (NOHS) console.log('  (--nohs 跳过)');
    else { roundtrip(dev, [0x04, 0xab], 'begin'); await sleep(30); }

    console.log('\n[3] challenge (64B random, 不读)');
    dev.set(require('crypto').randomBytes(64));
    await sleep(30);

    console.log('\n[4] status 04 02');
    roundtrip(dev, [0x04, 0x02], 'status');
    await sleep(30);

    const header = [0x04, CMD, 0, 0, 0, 0, 0, 0, COUNT & 0xff, (COUNT >> 8) & 0xff];
    console.log(`\n[5] read cmd 0x${CMD.toString(16)} count=${COUNT}`);
    roundtrip(dev, header, 'read-header');
    await sleep(30);

    console.log(`\n[6] 连续 GET ${GETS} 次, 观察是否返回数据块`);
    const blocks = [];
    for (let i = 0; i < GETS; i++) {
      if (RESEND) { dev.set(Buffer.from(header)); await sleep(15); }
      const r = dev.get();
      if (!r) { console.log(`  GET#${i}: null`); await sleep(20); continue; }
      const payload = r.slice(1);
      blocks.push(Buffer.from(payload));
      const tail = payload.slice(-4);
      if (AA) {
        const pos = [];
        for (let k = 0; k + 1 < payload.length; k++) if (payload[k] === 0xAA && payload[k + 1] === 0x55) pos.push(k);
        console.log(`  GET#${i}: aa55@[${pos.join(',')}]  head=${hex(payload.slice(0, 8))}  last2=${hex(payload.slice(-2))}`);
      } else if (FULL) console.log(`  GET#${i}: ${hex(payload)}`);
      else console.log(`  GET#${i}: ${hex(payload.slice(0, 16))} ... ${hex(tail)}  (aa55@end=${tail[2] === 0xaa && tail[3] === 0x55})`);
      if (r) { blocks.push(Buffer.from(payload)); }
      await sleep(DELAY);
    }
    if (blocks.length) {
      const joined = Buffer.concat(blocks);
      console.log(`\n共 ${blocks.length} 块 / ${joined.length} 字节; 前 8 字节: ${hex(joined.slice(0, 8))}`);
      const idx = joined.indexOf(Buffer.from([0xaa, 0x55]));
      console.log('首个 AA 55 位置: ' + (idx < 0 ? '未找到' : '0x' + idx.toString(16)));
    }
  } catch (e) {
    console.error('\nERROR:', e.message);
    process.exitCode = 1;
  } finally {
    dev.close();
  }
})();
