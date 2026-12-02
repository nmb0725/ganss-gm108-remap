'use strict';
// HID 工作线程: 所有阻塞式 node-hid 调用都在这里跑, 防止卡死主进程导致界面发白。
// 协议逻辑/熔断规则全部复用 main/protocol.js (纯函数, 可在 worker 里安全运行)。
const { parentPort } = require('worker_threads');
const { HidTransport } = require('./hid-transport');
const {
  BLOCK_BYTES, ProtocolAbort,
  runKeymapSession, runMacroWriteSession, runKeymapReadSession, runMacroReadSession,
  runDeviceInfoReadSession, runParamReadSession, probeHeartbeat
} = require('./protocol');

function fail(e) { return { ok: false, error: e.message || String(e), step: e.step || null }; }

parentPort.on('message', async (msg) => {
  if (msg.op === 'version') {
    parentPort.postMessage({ id: msg.id, ok: true, result: null });
    return;
  }
  const t = new HidTransport(msg.path);
  try {
    t.open();
    if (msg.op === 'apply') {
      const segBuf = Buffer.from(msg.segHex, 'hex');
      const r = await runKeymapSession(t, segBuf);
      // 进度: 键位段会话已通过全部校验 (不代表已落盘), 供主进程处理"键位成功/宏失败"的部分成功
      parentPort.postMessage({ id: msg.id, progress: 'keymap-ok' });
      // 宏库有变更时追加宏段会话 (金样时序: f0 → 17 → 15), 熔断规则一致
      const seg15Buf = msg.macro15Hex ? Buffer.from(msg.macro15Hex, 'hex') : null;
      if (seg15Buf) await runMacroWriteSession(t, seg15Buf, Buffer.from(msg.macro17Hex, 'hex'));
      if (msg.verify) {
        parentPort.postMessage({ id: msg.id, progress: 'verifying' });
        const km = await runKeymapReadSession(t);
        if (!km.segment.equals(segBuf)) {
          throw new ProtocolAbort('verify-keymap', '键位回读与写入数据不一致，请拔插后检查');
        }
        let macVerifyChecksum = null;
        if (seg15Buf) {
          const blockCount = seg15Buf.length / BLOCK_BYTES;
          const mac = await runMacroReadSession(t, { blockCount });
          if (!mac.segment.equals(seg15Buf)) {
            throw new ProtocolAbort('verify-macro', '宏库回读与写入数据不一致，请拔插后检查');
          }
          macVerifyChecksum = mac.checksum;
        }
        r.verified = true;
        r.verifyKeymapChecksum = km.checksum;
        r.verifyMacroChecksum = macVerifyChecksum;
      }
      parentPort.postMessage({ id: msg.id, ok: true, result: r });
    } else if (msg.op === 'read') {
      const km = await runKeymapReadSession(t);
      parentPort.postMessage({ id: msg.id, progress: 'keymap-read-ok' });
      const mac = await runMacroReadSession(t);
      parentPort.postMessage({
        id: msg.id,
        ok: true,
        result: {
          keymapHex: km.segment.toString('hex'),
          keymapChecksum: km.checksum,
          macroHex: mac.segment.toString('hex'),
          macroChecksum: mac.checksum
        }
      });
    } else if (msg.op === 'diagnostics') {
      const hbMs = probeHeartbeat(t);
      const info = await runDeviceInfoReadSession(t);
      const param = await runParamReadSession(t);
      const km = await runKeymapReadSession(t);
      const mac = await runMacroReadSession(t);
      parentPort.postMessage({
        id: msg.id,
        ok: true,
        result: {
          hbMs,
          infoHex: info.segment.toString('hex'),
          infoChecksum: info.checksum,
          paramHex: param.segment.toString('hex'),
          paramChecksum: param.checksum,
          keymapHex: km.segment.toString('hex'),
          keymapChecksum: km.checksum,
          macroHex: mac.segment.toString('hex'),
          macroChecksum: mac.checksum
        }
      });
    } else {
      parentPort.postMessage({ id: msg.id, ok: false, error: '未知操作: ' + msg.op });
    }
  } catch (e) {
    parentPort.postMessage({ id: msg.id, ...fail(e) });
  } finally {
    t.close();
  }
});
