'use strict';
/* global KEYBOARD */
// SVG 键盘渲染与键帽刷新 (同时支持主映射键盘与按键测试器键盘)
(function (root) {
  const SVGNS = 'http://www.w3.org/2000/svg';
  const U = 44;
  const SPEAKER = 'M4 9.5v5h3.5l4.5 3.8V5.7L7.5 9.5z';
  const KEY_ICONS = {
    'vol-up': [SPEAKER, 'M15.5 12h5', 'M18 9.5v5'],
    'vol-down': [SPEAKER, 'M15.5 12h5'],
    mute: [SPEAKER, 'M15.5 9.5l5 5', 'M20.5 9.5l-5 5'],
    custom: ['M12 4.5l2.2 4.6 5 .6-3.7 3.4 1 5-4.5-2.5-4.5 2.5 1-5-3.7-3.4 5-.6z']
  };
  const shortName = k => (k.tip || k.l).split(' (')[0];

  function createKeyboardSvg(svg, { onClick, bindToGlobal = false, clipPrefix = 'kclip' } = {}) {
    svg.innerHTML = '';
    const W = 24.2 * U, H = 6 * U + 8;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const defs = document.createElementNS(SVGNS, 'defs');
    svg.appendChild(defs);

    const items = [];
    KEYBOARD.forEach((k, idx) => {
      const g = document.createElementNS(SVGNS, 'g');
      g.setAttribute('class', 'key');
      const x = k.x * U, y = k.y * U + 4;
      const w = (k.w || 1) * U - 4, h = (k.h || 1) * U - 4;

      const cpId = `${clipPrefix}-${idx}`;
      const cp = document.createElementNS(SVGNS, 'clipPath');
      cp.setAttribute('id', cpId);
      const cpRect = document.createElementNS(SVGNS, 'rect');
      cpRect.setAttribute('x', x + 2);
      cpRect.setAttribute('y', y + 2);
      cpRect.setAttribute('width', Math.max(4, w - 4));
      cpRect.setAttribute('height', Math.max(4, h - 4));
      cpRect.setAttribute('rx', 4);
      cp.appendChild(cpRect);
      defs.appendChild(cp);

      const rect = document.createElementNS(SVGNS, 'rect');
      rect.setAttribute('x', x); rect.setAttribute('y', y);
      rect.setAttribute('width', w); rect.setAttribute('height', h); rect.setAttribute('rx', 6);
      g.appendChild(rect);

      const inner = document.createElementNS(SVGNS, 'g');
      inner.setAttribute('clip-path', `url(#${cpId})`);
      g.appendChild(inner);

      const t = document.createElementNS(SVGNS, 'text');
      t.setAttribute('class', 'main');
      t.setAttribute('x', x + w / 2);
      t.setAttribute('y', y + h / 2);
      inner.appendChild(t);

      if (k.icon && KEY_ICONS[k.icon]) {
        const ic = document.createElementNS(SVGNS, 'g');
        ic.setAttribute('class', 'kicon');
        for (const d of KEY_ICONS[k.icon]) {
          const p = document.createElementNS(SVGNS, 'path');
          p.setAttribute('d', d);
          ic.appendChild(p);
        }
        const cx = x + w / 2, cy = y + h / 2, sz = 20;
        ic.setAttribute('transform', `translate(${cx - sz / 2} ${cy - sz / 2}) scale(${sz / 24})`);
        inner.appendChild(ic);
      } else {
        t.textContent = k.l;
      }

      const s = document.createElementNS(SVGNS, 'text');
      s.setAttribute('class', 'sub');
      s.setAttribute('x', x + w / 2);
      s.setAttribute('y', y + h / 2 + 10);
      inner.appendChild(s);

      if (k.conf !== 'v') g.classList.add('unc');
      const tip = document.createElementNS(SVGNS, 'title');
      tip.textContent = shortName(k) + (k.cell != null ? ` | 格号 ${k.cell}` : ' | 格号未定');
      g.appendChild(tip);

      if (onClick) g.addEventListener('click', () => onClick(k, g));
      svg.appendChild(g);
      if (bindToGlobal) k._g = g;
      items.push({ k, g });
    });
    return items;
  }

  function formatFullOverride(ov) {
    if (!ov || ov.action === 'default') return '';
    if (ov.action === 'disable') return '禁用';
    const prefix = ({ remap: '改键→', mouse: '鼠标→', media: '多媒体→', combo: '连击→', macro: '宏→', system: '电源→' })[ov.action] || '';
    let extra = '';
    if (ov.action === 'macro') {
      extra = ov.mode === 1 ? ` (播放${ov.loop}次)` : ov.mode === 2 ? ' (再按键时停止)' : '';
    }
    return prefix + (ov.target || '') + extra;
  }

  function refreshKeyFace(k, { config, macLabels = false } = {}) {
    if (!k._g) return;
    const { compactTargetLabel, displayKeyLabel } = root.keymapCodes;
    const ov = k.cell != null ? ((config && config.overrides) || []).find(o => o.cell === k.cell) : null;
    const act = ov ? ov.action : 'default';
    const g = k._g;
    g.dataset.act = act;
    g.classList.toggle('dis', act === 'disable');
    g.classList.toggle('remap', act !== 'default' && act !== 'disable');
    const main = g.querySelector('text.main');
    const sub = g.querySelector('text.sub');
    const tip = g.querySelector('title');
    const cy = k.y * U + 4 + ((k.h || 1) * U - 4) / 2;
    let subStr = '';
    const icon = g.querySelector('g.kicon');
    const baseLabel = displayKeyLabel(k, macLabels);
    const label = icon ? '' : baseLabel;
    if (act === 'disable') main.textContent = '✕';
    else if (act !== 'default') {
      main.textContent = label;
      subStr = compactTargetLabel(ov.target || '', k.w || 1);
    } else {
      main.textContent = label;
      if (k.conf === '?') subStr = '?';
    }
    sub.textContent = subStr;
    main.setAttribute('y', cy - (subStr ? 6 : 0));
    sub.setAttribute('y', cy + 10);
    if (icon) {
      icon.style.display = act === 'disable' ? 'none' : '';
      const cx = k.x * U + ((k.w || 1) * U - 4) / 2, sz = 20;
      icon.setAttribute('transform', `translate(${cx - sz / 2} ${cy - sz / 2 - (subStr ? 6 : 0)}) scale(${sz / 24})`);
    }
    if (tip) {
      const ovText = formatFullOverride(ov);
      tip.textContent = shortName(k)
        + (k.cell != null ? ` | 格号 ${k.cell}` : ' | 格号未定')
        + (ovText ? `\n${ovText}` : '');
    }
  }

  function refreshAllFaces(opts) {
    for (const k of KEYBOARD) refreshKeyFace(k, opts);
  }

  root.keyboardView = { createKeyboardSvg, refreshKeyFace, refreshAllFaces, shortName };
})(window);
