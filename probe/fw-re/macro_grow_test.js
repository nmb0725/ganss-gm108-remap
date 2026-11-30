'use strict';
// probe/fw-re/macro_grow_test.js — 阶段 B: 宏库扩容可控写入验证 (25 块)，写完回读校验，随后恢复原宏库
// 用法: node probe/fw-re/macro_grow_test.js [--blocks 25] [--steps 270] [--no-restore]
// 红线: 只写宏段 (04 f0 + 17 段 + 15 段)，不动键位段；写前自动备份原宏库到临时文件。
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const HID = require(path.join(__dirname, '..', '..', 'app', 'node_modules', 'node-hid'));
const { HidTransport } = require(path.join(__dirname, '..', '..', 'app', 'main', 'hid-transport'));
const P = require(path.join(__dirname, '..', '..', 'app', 'main', 'protocol'));

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const BLOCKS = parseInt(arg('--blocks', '25'), 10);
const STEPS = parseInt(arg('--steps', String((BLOCKS - 1) * 16 - 12)), 10);
const NO_RESTORE = args.includes('--no-restore');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hex8 = b => Buffer.from(b).subarray(0, 8).toString('hex').replace(/(..)/g, '$1 ');

function findPath() {
  const ds = HID.devices().filter(d => d.vendorId === 0x0C45 && d.productId === 0x8006 && d.interface === 0);
  const kbd = ds.find(d => d.usagePage === 1 && d.usage === 6) || ds[0];
  if (!kbd) throw new Error('未找到 0C45:8006 MI_00 (键盘是否插好/老软件是否在跑?)');
  return kbd.path;
}

// 读一个段: SET(header) 后不自作回显, 直接 GET n 次, 再 status2 校验和
async function readSegment(dev, cmd, blocks) {
  dev.set([0x04, 0x18]); await sleep(20); dev.get();
  dev.set([0x04, 0xab]); await sleep(20); dev.get();
  dev.set(crypto.randomBytes(64)); await sleep(20);
  dev.set([0x04, 0x02]); await sleep(20); dev.get();
  const header = [0x04, cmd, 0, 0, 0, 0, 0, 0, blocks & 0xff, (blocks >> 8) & 0xff];
  dev.set(header); await sleep(25);
  const parts = [];
  for (let i = 0; i < blocks; i++) {
    const r = dev.get();
    if (!r) throw new Error(`读块 ${i} 失败(null)`);
    parts.push(Buffer.from(r.slice(1)));
    await sleep(20);
  }
  dev.set([0x04, 0x02]); await sleep(20);
  const s2 = dev.get();
  const joined = Buffer.concat(parts);
  let sum = 0; for (const b of joined) sum = (sum + b) >>> 0;
  const devSum = s2 && s2.length >= 9 ? s2.readUInt32LE(5) : null;
  dev.set([0x04, 0x18]); await sleep(20); dev.get();
  return { data: joined, devSum, sum, ok: devSum === sum };
}

(async () => {
  const devPath = findPath();
  console.log('device:', devPath.split('#').slice(0, 3).join('#'));
  const dev = new HidTransport(devPath).open();
  try {
    // ---- 1. 备份 ----
    console.log('\n[1] 备份原宏库');
    const orig = await readSegment(dev, 0x14, 48);
    const orig17 = await readSegment(dev, 0x16, 1);
    console.log(`  0x14: ${orig.data.length}B checksum ${orig.ok ? 'MATCH' : 'MISMATCH'}; 0x16: ${orig17.data.length}B ${orig17.ok ? 'MATCH' : 'MISMATCH'}`);
    if (!orig.ok || !orig17.ok) throw new Error('备份阶段校验和失配, 中止');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(os.tmpdir(), `gm108-macro-backup-${stamp}.bin`);
    fs.writeFileSync(backupPath, Buffer.concat([orig17.data, orig.data]));
    console.log('  备份已存:', backupPath);

    // ---- 2. 构造目标宏库 ----
    console.log(`\n[2] 构造测试宏: ${STEPS} 步 (目标 ${BLOCKS} 块)`);
    const steps = [];
    for (let i = 0; i < STEPS; i++) steps.push({ hid: (i % 2) ? 0x04 : 0x05, down: (i % 2) ? 0 : 1, delay: 0 });
    steps.push({ hid: 0x05, down: 0, delay: 0 });
    const built = P.buildMacroSegments([{ slot: 0, name: 'GROW', steps }]);
    console.log(`  buildMacroSegments -> ${built.blocks} 块 / ${built.seg15.length}B (请求 ${BLOCKS} 块)`);
    if (built.blocks !== BLOCKS) { console.log(`  [WARN] 实际块数 ${built.blocks} 与目标 ${BLOCKS} 不同, 以实际为准`); }

    // ---- 3. 写入 ----
    console.log('\n[3] 写入宏库 (f0 -> 17 段 -> 15 段)');
    const t0 = Date.now();
    await P.runMacroWriteSession(dev, built.seg15, built.seg17, {});
    console.log(`  写入会话完成, 用时 ${Date.now() - t0}ms`);

    // ---- 4. 回读校验 ----
    console.log('\n[4] 回读校验');
    const back = await readSegment(dev, 0x14, 48);
    console.log(`  checksum: device=${back.devSum == null ? 'n/a' : '0x' + back.devSum.toString(16)} computed=0x${back.sum.toString(16)} -> ${back.ok ? 'MATCH' : 'MISMATCH'}`);
    const head = back.data.subarray(0, built.seg15.length);
    const same = head.equals(built.seg15);
    console.log(`  前 ${head.length}B 与写入内容: ${same ? 'IDENTICAL' : 'DIFF'}`);
    if (!same) {
      let first = -1;
      for (let k = 0; k < head.length; k++) if (head[k] !== built.seg15[k]) { first = k; break; }
      console.log(`  首个差异偏移: ${first < 0 ? '无' : '0x' + first.toString(16)}`);
    }
    const mac = P.decodeMacroSegment(back.data);
    console.log(`  decode: macros=${mac.macros.length}, warnings=${mac.warnings.length}` +
      (mac.macros[0] ? `, slot=${mac.macros[0].slot} steps=${mac.macros[0].steps.length}` : ''));

    // ---- 5. 恢复 ----
    if (!NO_RESTORE) {
      console.log('\n[5] 恢复原宏库');
      const o17 = orig17.data.subarray(0, 64);
      const o15 = orig.data.subarray(0, 48 * 64);
      await P.runMacroWriteSession(dev, o15, o17, {});
      const chk = await readSegment(dev, 0x14, 48);
      console.log(`  恢复后 checksum ${chk.ok ? 'MATCH' : 'MISMATCH'}; 与备份一致: ${chk.data.equals(o15) ? 'YES' : 'NO'}`);
    } else {
      console.log('\n[5] --no-restore, 保留测试宏 (备份见上)');
    }
    console.log('\nDONE');
  } catch (e) {
    console.error('\nERROR:', e.message);
    process.exitCode = 1;
  } finally { dev.close(); }
})();
