'use strict';
// 宏编辑器纯逻辑函数 (UMD: 浏览器与 Node 单测共用)
(function (root) {
  const MAX_DELAY = 99999999;
  const MAC_POOL_BYTES_DEFAULT = 2544;

  const delayRecs = ms => Math.ceil((ms || 0) / 0x0FFFFFFF);
  const stepsBytes = steps => (steps && steps.length)
    ? 8 + steps.reduce((n, st) => n + (st.wait != null ? 4 * delayRecs(st.wait) : 4 + 4 * delayRecs(st.delay)), 0)
    : 0;
  const fmtMs = ms => ms >= 1000 ? (ms / 1000).toFixed(ms >= 10000 ? 1 : 2).replace(/\.?0+$/, '') + ' s' : ms + ' ms';
  const macroDuration = steps => (steps || []).reduce((t, st) => t + (st.wait != null ? st.wait : (st.delay || 0)), 0);

  function stepToRow(s, { hidLabel, mouseLabel } = {}) {
    if (s.wait != null) return { kind: 'delay', ms: s.wait | 0 };
    if (s.mouse) return { kind: 'mouse', button: s.mouse, down: !!s.down, delay: s.delay | 0, label: (mouseLabel && mouseLabel[s.mouse]) || s.mouse };
    return { kind: 'key', hid: s.hid, down: !!s.down, delay: s.delay | 0, label: hidLabel ? hidLabel(s.hid) : ('0x' + Number(s.hid).toString(16)) };
  }

  function draftToSteps(rows) {
    const out = [];
    for (const r of (rows || [])) {
      const delay = Math.max(0, Math.min(MAX_DELAY, Math.round(r.delay || 0)));
      if (r.kind === 'delay') {
        if (!out.length) return null;
        out.push({ wait: Math.max(1, Math.min(MAX_DELAY, Math.round(r.ms || 0))) });
      } else if (r.kind === 'mouse') {
        out.push({ mouse: r.button, down: r.down ? 1 : 0, delay });
      } else {
        out.push({ hid: r.hid, down: r.down ? 1 : 0, delay });
      }
    }
    return out;
  }

  // 修复审查 #25: 去掉开头孤立的"释放", 为没松开的按键/鼠标按钮补"释放"
  function mmNormalizeEvents(ev, stopT) {
    const down = new Map();
    const out = [];
    const keyOf = e => (e.kind === 'mouse' ? 'm:' + e.button : 'k:' + e.hid);
    for (const e of (ev || [])) {
      const k = keyOf(e);
      if (e.kind === 'mouse' && (e.button === 'wheel-up' || e.button === 'wheel-down')) {
        out.push({ ...e, down: true });
        continue;
      }
      if (e.down) {
        if (down.has(k)) continue;
        down.set(k, e);
        out.push(e);
      } else if (down.has(k)) {
        down.delete(k);
        out.push(e);
      }
    }
    for (const [, d] of down) {
      out.push({ ...d, down: false, t: stopT });
    }
    return out;
  }

  function insertRowsAt(rows, afterIndex, newRows) {
    const copy = rows.slice();
    const pos = (afterIndex != null && afterIndex >= 0 && afterIndex < copy.length) ? afterIndex + 1 : copy.length;
    copy.splice(pos, 0, ...newRows);
    return { rows: copy, nextSelected: pos + newRows.length - 1 };
  }

  function reorderRow(rows, fromIdx, toIdx) {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= rows.length || toIdx >= rows.length) return rows.slice();
    const copy = rows.slice();
    const [item] = copy.splice(fromIdx, 1);
    copy.splice(toIdx, 0, item);
    return copy;
  }

  function unifyDelays(rows, ms, { keepLastZero = true } = {}) {
    const val = Math.max(0, Math.min(MAX_DELAY, Math.round(Number(ms) || 0)));
    return (rows || []).map((r, i, arr) => {
      if (r.kind === 'delay') return { ...r, ms: Math.max(1, val) };
      if (keepLastZero && i === arr.length - 1) return { ...r, delay: 0 };
      return { ...r, delay: val };
    });
  }

  function scaleDelays(rows, factor) {
    const f = Number(factor);
    if (!Number.isFinite(f) || f <= 0) return (rows || []).slice();
    return (rows || []).map(r => {
      if (r.kind === 'delay') return { ...r, ms: Math.max(1, Math.min(MAX_DELAY, Math.round((r.ms || 1) * f))) };
      return { ...r, delay: Math.max(0, Math.min(MAX_DELAY, Math.round((r.delay || 0) * f))) };
    });
  }

  function trimEdgeDelays(rows) {
    if (!rows || !rows.length) return [];
    const copy = rows.map(r => ({ ...r }));
    while (copy.length && copy[0].kind === 'delay') copy.shift();
    while (copy.length && copy[copy.length - 1].kind === 'delay') copy.pop();
    if (copy.length) copy[copy.length - 1].delay = 0;
    return copy;
  }

  // 把捕获到的修饰位 + 主键展开成 按下修饰 -> 按下主键 -> 释放主键 -> 释放修饰
  const MOD_ORDER = [
    [0x01, 0xe0, 'Ctrl'], [0x10, 0xe4, '右Ctrl'],
    [0x02, 0xe1, 'Shift'], [0x20, 0xe5, '右Shift'],
    [0x04, 0xe2, 'Alt'], [0x40, 0xe6, '右Alt'],
    [0x08, 0xe3, 'Win'], [0x80, 0xe7, '右Win']
  ];
  function buildComboSteps(modMask, hid, keyLabel, { holdMs = 30, gapMs = 15 } = {}) {
    const mods = MOD_ORDER.filter(([bit]) => (modMask | 0) & bit);
    const out = [];
    for (const [, mHid, mLabel] of mods) {
      out.push({ kind: 'key', hid: mHid, label: mLabel, down: true, delay: gapMs });
    }
    if (hid != null) {
      out.push({ kind: 'key', hid, label: keyLabel || ('0x' + hid.toString(16)), down: true, delay: holdMs });
      out.push({ kind: 'key', hid, label: keyLabel || ('0x' + hid.toString(16)), down: false, delay: mods.length ? gapMs : 10 });
    } else if (out.length) {
      out[out.length - 1].delay = holdMs;
    }
    for (let i = mods.length - 1; i >= 0; i--) {
      const [, mHid, mLabel] = mods[i];
      out.push({ kind: 'key', hid: mHid, label: mLabel, down: false, delay: i === 0 ? 10 : gapMs });
    }
    return out;
  }

  const api = {
    MAX_DELAY, MAC_POOL_BYTES_DEFAULT,
    delayRecs, stepsBytes, fmtMs, macroDuration,
    stepToRow, draftToSteps, mmNormalizeEvents,
    insertRowsAt, reorderRow, unifyDelays, scaleDelays, trimEdgeDelays, buildComboSteps
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.macroLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
