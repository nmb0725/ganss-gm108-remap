'use strict';
// 单格变更签名 (主进程 protocol.js 与渲染层 app.js 共用同一份实现, 修复审查 #9)。
// 只取影响线协议编码的字段: target 仅展示用, 宏改名不算变更。
// UMD: Node 下 module.exports; 浏览器下挂到 window.entrySig (由 index.html <script> 加载)。
(function (root) {
  function entrySig(o) {
    switch (o.action) {
      case 'remap': return `r:${o.mod | 0}:${o.hid == null ? '' : o.hid}`;
      case 'mouse': return `m:${o.button}`;
      case 'media': return `u:${o.usage}`;
      case 'combo': return `c:${(o.keys || []).join(',')}`;
      case 'macro': return `k:${o.slot}:${o.mode | 0}:${o.mode === 1 ? o.loop | 0 : 0}`;
      case 'system': return `s:${o.code}`;
      default: return String(o.action);
    }
  }

  // 宏库线上签名: 按槽号排序, 只取影响线协议的字段 (slot + steps); 仅改宏名不算变更
  function macroLibSig(slots) {
    const norm = [...(slots || [])]
      .sort((a, b) => (a.slot | 0) - (b.slot | 0))
      .map(m => ({
        slot: m.slot | 0,
        steps: (m.steps || []).map(s => (
          s.wait != null
            ? { wait: s.wait | 0 }
            : s.mouse
              ? { mouse: s.mouse, down: s.down ? 1 : 0, delay: s.delay | 0 }
              : { hid: s.hid | 0, down: s.down ? 1 : 0, delay: s.delay | 0 }
        ))
      }));
    return JSON.stringify(norm);
  }

  if (typeof module === 'object' && module.exports) module.exports = { entrySig, macroLibSig };
  else { root.entrySig = entrySig; root.macroLibSig = macroLibSig; }
})(typeof window !== 'undefined' ? window : globalThis);
