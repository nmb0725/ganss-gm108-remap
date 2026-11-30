'use strict';
/* global KEYBOARD */
// 实时按键测试器视图 (#view-tester): 验证改键/组合键/F13-F19/连击/宏在 OS 层实际收到的按键事件
(function (root) {
  function createKeyTester({ $ }) {
    const { CODE_MAP, MOD_BIT, MOD_HID } = root.keymapCodes;
    let active = false;
    let lastTime = 0;
    let testedCount = 0;
    const testedSet = new Set();
    const keyNodeByHid = new Map();
    const pressedMods = new Set();

    function init() {
      const items = root.keyboardView.createKeyboardSvg($('tester-svg'), { clipPrefix: 'tclip' });
      keyNodeByHid.clear();
      for (const { k, g } of items) {
        if (k.hid != null) keyNodeByHid.set(k.hid, { k, g });
      }
      $('tester-clear').addEventListener('click', reset);
    }

    function reset() {
      testedSet.clear();
      testedCount = 0;
      lastTime = 0;
      pressedMods.clear();
      for (const { g } of keyNodeByHid.values()) {
        g.classList.remove('pressing', 'tested');
      }
      $('tester-log').innerHTML = '';
      $('tester-count').textContent = root.i18n ? root.i18n.t('testerCount', { n: 0 }) : '已测按键: 0';
      renderMods();
    }

    function renderMods() {
      const flags = [
        ['Ctrl', e => e === 'ControlLeft' || e === 'ControlRight'],
        ['Shift', e => e === 'ShiftLeft' || e === 'ShiftRight'],
        ['Alt', e => e === 'AltLeft' || e === 'AltRight'],
        ['Win/Cmd', e => e === 'MetaLeft' || e === 'MetaRight']
      ];
      document.querySelectorAll('#tester-mods .chip').forEach((el, idx) => {
        const fn = flags[idx] && flags[idx][1];
        const on = fn ? [...pressedMods].some(fn) : false;
        el.classList.toggle('on', on);
      });
    }

    function codeToHid(code) {
      if (MOD_HID[code]) return MOD_HID[code][0];
      if (CODE_MAP[code]) return CODE_MAP[code].hid;
      return null;
    }

    function appendLog(down, e, hid, dt) {
      const box = $('tester-log');
      const row = document.createElement('div');
      row.className = 'tlog-row ' + (down ? 'dn' : 'up');
      const dir = document.createElement('span');
      dir.className = 'tlog-dir';
      dir.textContent = down ? '↓' : '↑';
      const code = document.createElement('span');
      code.className = 'tlog-code';
      code.textContent = e.code || '(no-code)';
      const key = document.createElement('span');
      key.className = 'tlog-key';
      key.textContent = e.key === ' ' ? 'Space' : (e.key || '');
      const usage = document.createElement('span');
      usage.className = 'tlog-hid';
      usage.textContent = hid != null ? '0x' + hid.toString(16).padStart(2, '0') : '—';
      const delta = document.createElement('span');
      delta.className = 'tlog-dt';
      delta.textContent = dt == null ? '' : `+${dt} ms`;
      row.append(dir, code, key, usage, delta);
      box.prepend(row);
      while (box.children.length > 120) box.removeChild(box.lastChild);
    }

    function onKey(down, e) {
      if (!active) return false;
      e.preventDefault();
      e.stopPropagation();
      if (down && e.repeat) return true;
      const now = Date.now();
      const dt = lastTime ? now - lastTime : null;
      lastTime = now;
      const hid = codeToHid(e.code);
      if (MOD_BIT[e.code]) {
        if (down) pressedMods.add(e.code);
        else pressedMods.delete(e.code);
        renderMods();
      }
      if (hid != null) {
        const node = keyNodeByHid.get(hid);
        if (node) {
          node.g.classList.toggle('pressing', down);
          if (down) {
            node.g.classList.add('tested');
            if (!testedSet.has(hid)) {
              testedSet.add(hid);
              testedCount = testedSet.size;
              $('tester-count').textContent = root.i18n ? root.i18n.t('testerCount', { n: testedCount }) : `已测按键: ${testedCount}`;
            }
          }
        }
      }
      appendLog(down, e, hid, dt);
      return true;
    }

    function setActive(on) {
      active = !!on;
      if (!active) {
        pressedMods.clear();
        for (const { g } of keyNodeByHid.values()) g.classList.remove('pressing');
        renderMods();
      }
    }

    return { init, reset, setActive, onKeyDown: e => onKey(true, e), onKeyUp: e => onKey(false, e) };
  }

  root.createKeyTester = createKeyTester;
})(window);
