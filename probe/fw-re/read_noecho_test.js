'use strict';
// probe/fw-re/read_noecho_test.js — 验证假设: 读命令后第一个 GET 返回的就是块0(没有头回显)
// 做法: 发读命令后不做任何"回显校验", 直接连续 GET count 次, 再发 04 02 比对 32-bit 校验和。
// 只读, 不发写命令, 不改 app/。
const path = require('path');
const crypto = require('crypto');
const HID = require(path.join(__dirname, '..', '..', 'app', 'node_modules', 'node-hid'));
const { HidTransport } = require(path.join(__dirname, '..', '..', 'app', 'main', 'hid-transport'));

const CMD = parseInt(process.argv[2] || '0x10', 0);
const COUNT = parseInt(process.argv[3] || '10', 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hex = b => Buffer.from(b).toString('hex').replace(/(..)/g, '$1 ').trim();

const devs = HID.devices().filter(d => d.vendorId === 0x0C45 && d.productId === 0x8006 && d.interface === 0);
const kbd = devs.find(d => d.usagePage === 1 && d.usage === 6) || devs[0];
if (!kbd) { console.error('未找到设备'); process.exit(1); }

(async () => {
  const dev = new HidTransport(kbd.path).open();
  const set = async (p) => { dev.set(Buffer.from(p)); await sleep(20); };
  const blocks = [];
  try {
    await set([0x04, 0x18]); console.log('hb   ->', hex(dev.get() || []));
    await set([0x04, 0xab]); console.log('ab   ->', hex(dev.get() || []));
    dev.set(crypto.randomBytes(64)); await sleep(20);
    await set([0x04, 0x02]); console.log('st1  ->', hex(dev.get() || []));

    const header = [0x04, CMD, 0, 0, 0, 0, 0, 0, COUNT & 0xff, (COUNT >> 8) & 0xff];
    dev.set(Buffer.from(header));
    await sleep(20);                 // 只等待, 不读"回显"
    console.log('header SET, 不做回显校验, 直接连续 GET\n');

    for (let i = 0; i < COUNT; i++) {
      const r = dev.get();
      if (!r) { console.log(`  GET#${i}: null`); await sleep(20); continue; }
      const p = r.slice(1);
      blocks.push(Buffer.from(p));
      console.log(`  GET#${i}: ${hex(p.slice(0, 12))} ... ${hex(p.slice(-4))}`);
      await sleep(20);
    }

    await set([0x04, 0x02]);
    const s2 = dev.get();
    const joined = Buffer.concat(blocks);
    let sum = 0;
    for (const b of joined) sum = (sum + b) >>> 0;
    const devSum = s2 && s2.length >= 9 ? s2.readUInt32LE(5) : null;
    console.log(`\n共 ${blocks.length} 块 / ${joined.length} B`);
    console.log(`checksum: device=${devSum == null ? 'n/a' : '0x' + devSum.toString(16)} computed=0x${sum.toString(16)} -> ${devSum === sum ? 'MATCH' : 'MISMATCH'}`);
    // 键位: 找第一个非零 4 字节组
    const idx = joined.findIndex((v, i) => i % 4 === 0 && !(joined[i] === 0 && joined[i + 1] === 0 && joined[i + 2] === 0 && joined[i + 3] === 0));
    if (idx >= 0) console.log(`首个非零格: cell ${idx / 4} = ${hex(joined.slice(idx, idx + 4))}`);
    const aa = joined.indexOf(Buffer.from([0xaa, 0x55]));
    console.log('首个 AA55 偏移: ' + (aa < 0 ? '未找到' : '0x' + aa.toString(16)));
    await set([0x04, 0x18]); dev.get();
  } catch (e) {
    console.error('ERROR:', e.message); process.exitCode = 1;
  } finally { dev.close(); }
})();
