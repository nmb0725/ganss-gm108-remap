'use strict';
// 宏库编辑器控制器: 录制(可选含鼠标)、选行插入、拖拽排序、批量延时、组合键插入、导入/导出/克隆、未保存防护
(function (root) {
  function createMacroEditor(ctx) {
    const { $, askDialog, setStatus, onLibChanged, onDirtyChanged } = ctx;
    const { CODE_MAP, MOD_BIT, MOD_HID, MOUSE_LABEL, modsLabel, hidLabel } = root.keymapCodes;
    const ML = root.macroLogic;

    let macroLib = [];
    let mmSel = null;
    let mmDraft = [];
    let mmRec = null;
    let mmInsCapturing = false;
    let mmComboCapturing = false;
    let mmComboMod = 0;
    let mmSelectedIdx = -1;
    let mmSavedSig = 'null';
    let dragFromIdx = -1;
    let macPoolBytes = ML.MAC_POOL_BYTES_DEFAULT;
    let getOverrides = () => [];
    let removeMacroBindings = () => {};

    const toRow = s => ML.stepToRow(s, { hidLabel, mouseLabel: MOUSE_LABEL });
    const draftSig = () => {
      if (mmSel == null) return 'null';
      const name = $('mac-name').value.trim();
      return JSON.stringify({ slot: mmSel, name, rows: mmDraft });
    };
    const isDirty = () => {
      if (mmSel == null) return false;
      const saved = macroLib.some(m => m.slot === mmSel);
      if (!saved && !mmDraft.length && !$('mac-name').value.trim()) return false;
      return draftSig() !== mmSavedSig;
    };
    const notifyDirty = () => { if (onDirtyChanged) onDirtyChanged(); };

    function setPoolBytes(bytes) {
      if (Number.isInteger(bytes) && bytes > 0) macPoolBytes = bytes;
      mmUpdateMeter();
    }

    function setLib(lib) {
      macroLib = Array.isArray(lib) ? lib : [];
      mmRenderList();
    }
    const getLib = () => macroLib;

    function boundCount(slot) {
      return (getOverrides() || []).filter(o => o.action === 'macro' && o.slot === slot).length;
    }

    function mmSetInsEnabled(on) {
      for (const id of ['mac-ins-mouse', 'mac-ins-key', 'mac-ins-combo', 'mac-ins-delay', 'mac-clear', 'mac-save', 'mac-del', 'mac-dup', 'mac-batch-unify', 'mac-batch-half', 'mac-batch-double', 'mac-batch-trim']) {
        const el = $(id);
        if (el) el.disabled = !on;
      }
      if (on) mmRenderList();
    }

    function mmUpdateMeter() {
      const others = macroLib.filter(m => m.slot !== mmSel).reduce((n, m) => n + ML.stepsBytes(m.steps), 0);
      const cur = mmSel == null ? 0 : ML.stepsBytes(ML.draftToSteps(mmDraft) || []);
      const used = others + cur;
      $('mac-meter-text').textContent = `${used} / ${macPoolBytes} B`;
      $('mac-meter-bar').style.width = Math.min(100, used / macPoolBytes * 100) + '%';
      $('mac-meter-bar').classList.toggle('full', used > macPoolBytes);
      return used;
    }

    function mmRenderList() {
      const t = root.i18n ? root.i18n.t : k => k;
      const ul = $('mac-slots');
      ul.innerHTML = '';
      const items = macroLib.map(m => ({ slot: m.slot, name: m.name, steps: m.steps, saved: true }));
      if (mmSel != null && !macroLib.some(m => m.slot === mmSel)) {
        items.push({ slot: mmSel, name: $('mac-name').value.trim() || t('macSlotEditing'), steps: [], saved: false });
      }
      items.sort((a, b) => a.slot - b.slot);
      if (!items.length) {
        const li = document.createElement('li');
        li.className = 'empty-li'; li.textContent = t('macSlotEmpty');
        ul.appendChild(li);
      }
      for (const m of items) {
        const li = document.createElement('li');
        if (m.slot === mmSel) li.classList.add('active');
        if (!m.saved) li.classList.add('unsaved');
        const no = document.createElement('span'); no.className = 'slot-no'; no.textContent = m.slot;
        const nm = document.createElement('span'); nm.className = 'm-name'; nm.textContent = m.name;
        const meta = document.createElement('span'); meta.className = 'm-meta';
        if (m.saved) {
          const b = boundCount(m.slot);
          meta.textContent = t('macSlotMeta', { n: m.steps.length, dur: ML.fmtMs(ML.macroDuration(m.steps)) });
          if (b) { const sp = document.createElement('span'); sp.className = 'bound'; sp.textContent = t('macSlotBound', { b }); meta.appendChild(sp); }
        } else meta.textContent = t('macSlotEditing');
        li.append(no, nm, meta);
        li.addEventListener('click', async () => {
          if (m.slot === mmSel || mmRec) return;
          if (!await confirmDiscardMacro('切换宏槽')) return;
          mmEdit(m.slot);
        });
        ul.appendChild(li);
      }
      const has = mmSel != null;
      $('mac-empty').hidden = has; $('mac-editor').hidden = !has;
      if (has) $('mac-slot-tag').textContent = t('macSlotTag', { slot: mmSel });
      const savedEntry = has && macroLib.some(m => m.slot === mmSel);
      $('mac-del').disabled = !!mmRec || !savedEntry;
      $('mac-dup').disabled = !!mmRec || !has || !mmDraft.length;
      mmUpdateMeter();
    }

    function mmRenderSteps() {
      const trFn = root.i18n ? root.i18n.t : k => k;
      const tb = $('mac-steps').tBodies[0];
      tb.innerHTML = '';
      const rec = !!mmRec;
      if (mmSelectedIdx >= mmDraft.length) mmSelectedIdx = mmDraft.length - 1;
      if (!mmDraft.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.className = 'empty'; td.colSpan = 7;
        td.textContent = rec ? trFn('macStepsRecEmpty') : trFn('macStepsEmpty');
        tr.appendChild(td); tb.appendChild(tr);
      }
      const last = mmDraft.length - 1;
      let t = 0;
      mmDraft.forEach((st, i) => {
        const tr = document.createElement('tr');
        const isDelay = st.kind === 'delay';
        tr.className = (isDelay ? 'row-delay' : (st.down ? 'ev-down' : 'ev-up')) + (i === mmSelectedIdx ? ' row-sel' : '');
        tr.draggable = !rec;

        tr.addEventListener('click', (e) => {
          if (e.target.closest('button, input')) return;
          mmSelectedIdx = mmSelectedIdx === i ? -1 : i;
          mmRenderSteps();
        });
        tr.addEventListener('dragstart', (e) => {
          if (rec) { e.preventDefault(); return; }
          dragFromIdx = i;
          tr.classList.add('dragging');
          if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); }
        });
        tr.addEventListener('dragend', () => {
          dragFromIdx = -1;
          tb.querySelectorAll('tr').forEach(r => r.classList.remove('dragging', 'drag-over'));
        });
        tr.addEventListener('dragover', (e) => {
          if (rec || dragFromIdx < 0 || dragFromIdx === i) return;
          e.preventDefault();
          tr.classList.add('drag-over');
        });
        tr.addEventListener('dragleave', () => tr.classList.remove('drag-over'));
        tr.addEventListener('drop', (e) => {
          if (rec || dragFromIdx < 0 || dragFromIdx === i) return;
          e.preventDefault();
          tr.classList.remove('drag-over');
          mmDraft = ML.reorderRow(mmDraft, dragFromIdx, i);
          mmSelectedIdx = i;
          dragFromIdx = -1;
          mmRenderSteps();
        });

        const cell = cls => { const td = document.createElement('td'); if (cls) td.className = cls; tr.appendChild(td); return td; };
        const delB = document.createElement('button'); delB.textContent = '✕'; delB.title = '删除这一步'; delB.disabled = rec;
        delB.addEventListener('click', () => {
          mmDraft.splice(i, 1);
          if (mmSelectedIdx >= mmDraft.length) mmSelectedIdx = mmDraft.length - 1;
          mmRenderSteps();
        });
        cell('del-cell').appendChild(delB);
        cell('idx').textContent = i + 1;
        const pill = document.createElement('span');
        pill.className = 'pill ' + (isDelay ? 'delay' : st.down ? 'down' : 'up');
        pill.textContent = isDelay ? trFn('evDelay') : st.down ? trFn('evDown') : trFn('evUp');
        cell('ev').appendChild(pill);
        const kc = cell('k');
        if (!isDelay) {
          const cap = document.createElement('span');
          cap.className = 'kcap' + (st.kind === 'mouse' ? ' mouse' : '');
          cap.textContent = st.label;
          kc.appendChild(cap);
        }
        const dl = cell('dl');
        const inp = document.createElement('input');
        inp.className = 'dl'; inp.type = 'number'; inp.min = '0'; inp.max = String(ML.MAX_DELAY); inp.step = '10';
        inp.value = isDelay ? st.ms : st.delay; inp.disabled = rec;
        inp.addEventListener('input', e => {
          const v = Math.max(0, Math.min(ML.MAX_DELAY, Math.round(Number(e.target.value) || 0)));
          if (isDelay) st.ms = v || 1; else st.delay = v;
          const dirtyHint = $('mac-dirty-hint');
          if (dirtyHint) {
            const d = isDirty();
            dirtyHint.textContent = d ? trFn('macDirtyHint') : '';
            dirtyHint.className = 'dirty-hint' + (d ? ' warn' : '');
          }
          mmUpdateMeter();
          notifyDirty();
        });
        inp.addEventListener('change', e => {
          const v = Math.max(0, Math.min(ML.MAX_DELAY, Math.round(Number(e.target.value) || 0)));
          if (isDelay) st.ms = v || 1; else st.delay = v;
          mmRenderSteps();
        });
        const unit = document.createElement('span'); unit.className = 'unit'; unit.textContent = 'ms';
        dl.append(inp, unit);
        cell('t').textContent = isDelay ? '' : '@ ' + ML.fmtMs(t);
        t += isDelay ? st.ms : st.delay;
        const ops = cell('ops');
        const btn = (txt, title, dis, fn) => {
          const b = document.createElement('button'); b.textContent = txt; b.title = title; b.disabled = rec || dis;
          b.addEventListener('click', fn); ops.appendChild(b);
        };
        const move = to => { mmDraft = ML.reorderRow(mmDraft, i, to); mmSelectedIdx = to; mmRenderSteps(); };
        btn('⤒', '移到顶部', i === 0, () => move(0));
        btn('↑', '上移', i === 0, () => move(i - 1));
        btn('↓', '下移', i === last, () => move(i + 1));
        btn('⤓', '移到底部', i === last, () => move(mmDraft.length - 1));
        tb.appendChild(tr);
      });

      const steps = ML.draftToSteps(mmDraft);
      const sum = $('mac-summary');
      sum.innerHTML = '';
      const add = (label, val, bad) => {
        const sp = document.createElement('span');
        if (bad) sp.className = 'bad';
        if (label) sp.append(label + ' ');
        const b = document.createElement('b'); b.textContent = val; sp.appendChild(b); sum.appendChild(sp);
      };
      const evs = mmDraft.filter(r => r.kind !== 'delay').length;
      add(trFn('statEvents'), String(evs));
      add(trFn('statDuration'), ML.fmtMs(t));
      if (steps) add(trFn('statBytes'), ML.stepsBytes(steps) + ' B');
      else add('', trFn('statFirstNotDelay'), true);
      const used = mmUpdateMeter();
      if (used > macPoolBytes) add('', trFn('statOverflow', { n: used - macPoolBytes }), true);

      const dirtyHint = $('mac-dirty-hint');
      if (dirtyHint) {
        const d = isDirty();
        dirtyHint.textContent = d ? trFn('macDirtyHint') : '';
        dirtyHint.className = 'dirty-hint' + (d ? ' warn' : '');
      }
      const dupBtn = $('mac-dup');
      if (dupBtn) dupBtn.disabled = !!mmRec || mmSel == null || !mmDraft.length;
      notifyDirty();
    }

    function mmEdit(slot) {
      mmStopRec();
      mmSel = slot;
      mmSelectedIdx = -1;
      const m = slot == null ? null : macroLib.find(x => x.slot === slot);
      mmDraft = m ? m.steps.map(toRow) : [];
      $('mac-name').value = m ? m.name : '';
      mmSavedSig = draftSig();
      mmRenderList(); mmRenderSteps();
    }

    async function confirmDiscardMacro(what) {
      if (!isDirty()) return true;
      return askDialog({
        title: '放弃未保存的宏修改?',
        bodyHTML: `当前正在编辑的宏有未保存修改，${what}将丢失这些修改。`,
        okText: '放弃修改',
        danger: true
      });
    }

    function mmLive() {
      const ev = mmRec.events;
      mmDraft = ev.map((e, i) => ({
        kind: e.kind || 'key',
        hid: e.hid,
        button: e.button,
        label: e.label,
        down: e.down,
        delay: Math.min(ML.MAX_DELAY, i + 1 < ev.length ? ev[i + 1].t - e.t : 0)
      }));
      mmRenderSteps();
      const wrap = $('mac-steps-wrap');
      wrap.scrollTop = wrap.scrollHeight;
    }

    function mmStopRec() {
      if (!mmRec) return;
      const stopT = Date.now(), ev = ML.mmNormalizeEvents(mmRec.events, stopT);
      mmRec = null;
      $('mac-rec').classList.remove('recording');
      $('mac-rec').querySelector('span').textContent = root.i18n ? root.i18n.t('macRecStart') : '开始录制';
      $('mac-mouse-pad').hidden = true;
      mmSetInsEnabled(true);
      if (ev.length) {
        mmDraft = ev.map((e, i) => ({
          kind: e.kind || 'key',
          hid: e.hid,
          button: e.button,
          label: e.label,
          down: e.down,
          delay: Math.min(ML.MAX_DELAY, i + 1 < ev.length ? ev[i + 1].t - e.t : Math.max(0, stopT - e.t))
        }));
        setStatus(`录制完成: ${ev.length} 个事件`, 'ok');
      }
      mmRenderSteps();
    }

    function insertRows(newRows) {
      const res = ML.insertRowsAt(mmDraft, mmSelectedIdx, newRows);
      mmDraft = res.rows;
      mmSelectedIdx = res.nextSelected;
      mmRenderSteps();
    }

    // 录制鼠标抓捕区事件
    const pad = $('mac-mouse-pad');
    const MOUSE_BTN_MAP = { 0: 'left', 1: 'middle', 2: 'right', 3: 'back', 4: 'forward' };
    if (pad) {
      pad.addEventListener('contextmenu', e => e.preventDefault());
      pad.addEventListener('mousedown', e => {
        if (!mmRec || !$('mac-rec-mouse').checked) return;
        e.preventDefault();
        const button = MOUSE_BTN_MAP[e.button];
        if (!button) return;
        mmRec.events.push({ kind: 'mouse', button, label: MOUSE_LABEL[button], down: true, t: Date.now() });
        mmLive();
      });
      pad.addEventListener('mouseup', e => {
        if (!mmRec || !$('mac-rec-mouse').checked) return;
        e.preventDefault();
        const button = MOUSE_BTN_MAP[e.button];
        if (!button) return;
        mmRec.events.push({ kind: 'mouse', button, label: MOUSE_LABEL[button], down: false, t: Date.now() });
        mmLive();
      });
      pad.addEventListener('wheel', e => {
        if (!mmRec || !$('mac-rec-mouse').checked || e.deltaY === 0) return;
        e.preventDefault();
        const button = e.deltaY < 0 ? 'wheel-up' : 'wheel-down';
        mmRec.events.push({ kind: 'mouse', button, label: MOUSE_LABEL[button], down: true, t: Date.now() });
        mmLive();
      }, { passive: false });
    }

    // 工具栏按钮绑定
    $('mac-name').addEventListener('input', () => {
      if (mmSel != null && !macroLib.some(m => m.slot === mmSel)) mmRenderList();
      const dirtyHint = $('mac-dirty-hint');
      if (dirtyHint) {
        const d = isDirty();
        dirtyHint.textContent = d ? (root.i18n ? root.i18n.t('macDirtyHint') : '● 未保存') : '';
        dirtyHint.className = 'dirty-hint' + (d ? ' warn' : '');
      }
      notifyDirty();
    });

    $('mac-clear').addEventListener('click', async () => {
      if (!mmDraft.length || mmRec) return;
      if (!await askDialog({ title: '清空所有步骤?', bodyHTML: '只清空编辑中的草稿, 点"保存宏"前不会影响宏库。', okText: '清空', danger: true })) return;
      mmDraft = []; mmSelectedIdx = -1; mmRenderSteps();
    });

    const findFreeSlot = () => {
      const used = new Set(macroLib.map(m => m.slot));
      for (let i = 0; i < 100; i++) if (!used.has(i)) return i;
      return -1;
    };

    $('mac-new').addEventListener('click', async () => {
      if (mmRec) return;
      if (!await confirmDiscardMacro('新建宏')) return;
      const slot = findFreeSlot();
      if (slot < 0) return setStatus('100 个宏槽已满', 'err');
      mmEdit(slot);
      $('mac-name').value = '';
      mmSavedSig = draftSig();
      $('mac-name').focus();
      notifyDirty();
    });

    $('mac-dup').addEventListener('click', async () => {
      if (mmRec || mmSel == null || !mmDraft.length) return;
      if (!await confirmDiscardMacro('复制到新槽')) return;
      const slot = findFreeSlot();
      if (slot < 0) return setStatus('100 个宏槽已满', 'err');
      const srcRows = mmDraft.map(r => ({ ...r }));
      const baseName = ($('mac-name').value.trim() || `宏${mmSel}`) + ' 副本';
      mmEdit(slot);
      mmDraft = srcRows;
      $('mac-name').value = baseName.slice(0, 16);
      mmRenderList(); mmRenderSteps();
      setStatus(`已复制到草稿槽 ${slot}, 请点"保存宏"`, 'ok');
    });

    $('mac-rec').addEventListener('click', () => {
      if (mmRec) return mmStopRec();
      mmRec = { events: [] };
      mmDraft = [];
      mmSelectedIdx = -1;
      mmSetInsEnabled(false);
      $('mac-rec').classList.add('recording');
      $('mac-rec').querySelector('span').textContent = root.i18n ? root.i18n.t('macRecStop') : '停止录制';
      $('mac-mouse-pad').hidden = !$('mac-rec-mouse').checked;
      $('mac-rec').blur();
      mmRenderSteps();
    });

    $('mac-rec-mouse').addEventListener('change', () => {
      if (mmRec) $('mac-mouse-pad').hidden = !$('mac-rec-mouse').checked;
    });

    $('mac-ins-mouse').addEventListener('change', e => {
      const v = e.target.value;
      e.target.selectedIndex = 0;
      if (!v || mmRec) return;
      const [button, down] = v.split('|');
      const wheel = button.startsWith('wheel');
      insertRows([{ kind: 'mouse', button, down: wheel || down === '1', delay: wheel || down !== '1' ? 10 : 50, label: MOUSE_LABEL[button] }]);
      setStatus(`已插入: ${MOUSE_LABEL[button]}`, 'ok');
    });

    $('mac-ins-key').addEventListener('click', () => {
      if (mmRec) return;
      mmInsCapturing = true; mmComboCapturing = false;
      $('mac-ins-capture').focus();
      setStatus('插入键: 请按下要插入的键 (将插入一对 按下+释放)', 'ok');
    });
    $('mac-ins-combo').addEventListener('click', () => {
      if (mmRec) return;
      mmComboCapturing = true; mmInsCapturing = false; mmComboMod = 0;
      $('mac-ins-capture').focus();
      setStatus('插入组合键: 请按下目标组合键 (例如 Ctrl+C)', 'ok');
    });
    $('mac-ins-capture').addEventListener('blur', () => {
      if (mmInsCapturing || mmComboCapturing) {
        mmInsCapturing = false; mmComboCapturing = false; mmComboMod = 0;
        setStatus('已取消插入按键', '');
      }
    });

    $('mac-ins-delay').addEventListener('click', async () => {
      if (mmRec) return;
      const v = await askDialog({ title: '插入延时 (毫秒)', input: { value: '100' }, okText: '插入' });
      if (v == null) return;
      const ms = Math.round(Number(v));
      if (!Number.isFinite(ms) || ms < 1 || ms > ML.MAX_DELAY) return setStatus(`延时要填 1~${ML.MAX_DELAY} 之间的毫秒数`, 'err');
      insertRows([{ kind: 'delay', ms }]);
    });

    // 批量延时调整
    $('mac-batch-unify').addEventListener('click', () => {
      if (mmRec || !mmDraft.length) return;
      const v = Math.max(0, Math.min(ML.MAX_DELAY, Math.round(Number($('mac-batch-ms').value) || 0)));
      mmDraft = ML.unifyDelays(mmDraft, v, { keepLastZero: true });
      mmRenderSteps();
      setStatus(`已将步骤间隔统一为 ${v} ms`, 'ok');
    });
    $('mac-batch-half').addEventListener('click', () => {
      if (mmRec || !mmDraft.length) return;
      mmDraft = ML.scaleDelays(mmDraft, 0.5);
      mmRenderSteps();
      setStatus('已将延时缩短为 0.5×', 'ok');
    });
    $('mac-batch-double').addEventListener('click', () => {
      if (mmRec || !mmDraft.length) return;
      mmDraft = ML.scaleDelays(mmDraft, 2);
      mmRenderSteps();
      setStatus('已将延时延长为 2×', 'ok');
    });
    $('mac-batch-trim').addEventListener('click', () => {
      if (mmRec || !mmDraft.length) return;
      mmDraft = ML.trimEdgeDelays(mmDraft);
      mmRenderSteps();
      setStatus('已清除首尾多余延时', 'ok');
    });

    function previewEffectiveLib() {
      if (!isDirty() || mmSel == null) return { ok: true, dirty: false, lib: macroLib };
      if (!mmDraft.length) return { ok: false, dirty: true, error: '宏还没有步骤, 请先录制', lib: macroLib };
      const steps = ML.draftToSteps(mmDraft);
      if (!steps) return { ok: false, dirty: true, error: '第一行不能是延时 — 等待必须跟在某个按键/鼠标事件之后', lib: macroLib };
      const name = $('mac-name').value.trim() || `宏${mmSel}`;
      const nextLib = [...macroLib.filter(x => x.slot !== mmSel), { slot: mmSel, name, steps }].sort((a, b) => a.slot - b.slot);
      return { ok: true, dirty: true, lib: nextLib, slot: mmSel, name, steps };
    }

    async function saveCurrent({ silent = false } = {}) {
      if (mmSel == null) {
        const msg = '请先"新建宏"或选择一个槽';
        setStatus(msg, 'err');
        return { ok: false, error: msg };
      }
      mmStopRec();
      const prev = previewEffectiveLib();
      if (!prev.dirty) return { ok: true, lib: macroLib };
      if (!prev.ok) {
        setStatus(prev.error, 'err');
        return { ok: false, error: prev.error };
      }
      const { lib: nextLib, name, steps } = prev;
      const chk = await window.api.checkMacros(nextLib);
      if (!chk.ok) {
        setStatus('宏未保存: ' + chk.error + ' — 请删减步骤或删除不用的宏', 'err');
        return { ok: false, error: chk.error };
      }
      try {
        await window.api.saveMacros(nextLib);
      } catch (e) {
        setStatus('保存宏库失败: ' + e.message, 'err');
        return { ok: false, error: e.message };
      }
      macroLib = nextLib;
      mmDraft = steps.map(toRow);
      $('mac-name').value = name;
      mmSavedSig = draftSig();
      mmRenderList(); mmRenderSteps();
      if (onLibChanged) onLibChanged(macroLib);
      if (!silent) setStatus(`宏「${name}」已保存到槽 ${mmSel} — 点底部"写入到键盘"才会生效`, 'ok');
      return { ok: true, lib: macroLib };
    }

    $('mac-save').addEventListener('click', () => saveCurrent());

    $('mac-del').addEventListener('click', async () => {
      if (mmSel == null) return;
      const m = macroLib.find(x => x.slot === mmSel);
      if (!m) return;
      const bound = (getOverrides() || []).filter(o => o.action === 'macro' && o.slot === mmSel);
      const esc = ctx.esc;
      let extra = bound.length
        ? `<br><br>当前草稿里有 <b>${bound.length}</b> 个键 (${esc(bound.map(o => ctx.keyNameByCell.get(o.cell) || '格' + o.cell).join(', '))}) 绑定了该宏, 删除后这些键将恢复默认功能。`
        : '';
      let refs = [];
      try { refs = (await window.api.macroRefs(mmSel)).filter(n => n !== ctx.getCurrentProfile()); } catch {}
      if (refs.length) {
        extra += `<br><br><span class="warn">⚠ 另有配置档 ${refs.map(n => '「' + esc(n) + '」').join(' ')} 也绑定了这个宏。</span>`
          + '这些配置档不会被修改: 写入它们时会提示宏槽不存在; 如果之后新建的宏占用了这个槽号, 它们会改为播放新宏。';
      }
      if (!await askDialog({ title: `删除槽 ${mmSel}「${m.name}」?`, bodyHTML: '删除宏库中该槽的数据, 点"写入到键盘"后在键盘上生效。' + extra, okText: '删除', danger: true })) return;
      removeMacroBindings(mmSel);
      const deleted = mmSel;
      const nextLib = macroLib.filter(x => x.slot !== deleted);
      try { await window.api.saveMacros(nextLib); }
      catch (e) { return setStatus('删除失败: ' + e.message, 'err'); }
      macroLib = nextLib;
      mmSel = macroLib.length ? macroLib[0].slot : null;
      mmEdit(mmSel);
      if (onLibChanged) onLibChanged(macroLib);
      setStatus(`已删除槽 ${deleted}`, 'ok');
    });

    // 导出 / 导入宏库
    $('mac-export').addEventListener('click', async () => {
      if (!macroLib.length) return setStatus('当前宏库为空，无需导出', 'err');
      const r = await window.api.exportMacros(macroLib);
      if (r && r.ok) setStatus('已导出宏库到: ' + r.filePath, 'ok');
      else if (r && !r.canceled && r.error) setStatus('导出宏库失败: ' + r.error, 'err');
    });

    $('mac-import').addEventListener('click', async () => {
      const trFn = root.i18n ? root.i18n.t : k => k;
      if (!await confirmDiscardMacro('导入宏库')) return;
      const r = await window.api.importMacros();
      if (!r) return;
      if (r.error) return setStatus('导入宏库失败: ' + r.error, 'err');
      const incoming = r.slots || [];
      if (!incoming.length) return setStatus('导入文件中没有宏', 'err');
      let mode = 'merge';
      if (macroLib.length) {
        const bodyHTML = `<p>当前本地已有 <b>${macroLib.length}</b> 个宏，请选择导入方式：</p>`
          + `<label class="modal-check"><input type="radio" name="mac-imp-mode" value="merge" checked /> ${trFn('macroImpModeMerge')}</label>`
          + `<label class="modal-check"><input type="radio" name="mac-imp-mode" value="replace" /> ${trFn('macroImpModeReplace')}</label>`;
        const ok = await askDialog({
          title: trFn('macroImpTitle', { n: incoming.length }),
          bodyHTML,
          okText: trFn('macroImpBtn'),
          danger: false
        });
        if (!ok) return;
        const picked = document.querySelector('input[name="mac-imp-mode"]:checked');
        if (picked && picked.value === 'replace') mode = 'replace';
      }
      const res = await window.api.mergeMacros(macroLib, incoming, mode);
      if (!res.ok) return setStatus('合并宏库失败: ' + res.error, 'err');
      try { await window.api.saveMacros(res.slots); }
      catch (e) { return setStatus('保存宏库失败: ' + e.message, 'err'); }
      macroLib = res.slots;
      mmEdit(macroLib.length ? macroLib[0].slot : null);
      if (onLibChanged) onLibChanged(macroLib);
      setStatus(`已导入 ${incoming.length} 个宏${mode === 'replace' ? ' (已替换本地宏库)' : res.remapped ? ` (${res.remapped} 个因槽位冲突已自动重映射)` : ''}`, 'ok');
    });

    // 键盘事件处理 (由 app.js 统一分发或在 document 上处理)
    function handleKeyDown(e) {
      if (mmRec) {
        e.preventDefault(); e.stopPropagation();
        if (e.repeat) return true;
        const mh = MOD_HID[e.code];
        const t = mh ? { hid: mh[0], label: mh[1] } : CODE_MAP[e.code];
        if (t) { mmRec.events.push({ kind: 'key', hid: t.hid, label: t.label, down: true, t: Date.now() }); mmLive(); }
        return true;
      }
      if (mmInsCapturing) {
        e.preventDefault(); e.stopPropagation();
        if (e.repeat) return true;
        mmInsCapturing = false;
        $('mac-ins-capture').blur();
        const mh = MOD_HID[e.code];
        const t = mh ? { hid: mh[0], label: mh[1] } : CODE_MAP[e.code];
        if (!t) { setStatus('插入键: 未识别的键 ' + e.code, 'err'); return true; }
        insertRows([
          { kind: 'key', hid: t.hid, label: t.label, down: true, delay: 50 },
          { kind: 'key', hid: t.hid, label: t.label, down: false, delay: 10 }
        ]);
        setStatus(`已插入 ${t.label} (按下+释放)`, 'ok');
        return true;
      }
      if (mmComboCapturing) {
        e.preventDefault(); e.stopPropagation();
        if (e.repeat) return true;
        if (MOD_BIT[e.code]) {
          mmComboMod |= MOD_BIT[e.code];
          setStatus('插入组合键: ' + (modsLabel(mmComboMod) || '') + ' + …', '');
          return true;
        }
        const t = CODE_MAP[e.code];
        mmComboCapturing = false;
        const mod = mmComboMod;
        mmComboMod = 0;
        $('mac-ins-capture').blur();
        if (!t) { setStatus('插入组合键: 未识别的键 ' + e.code, 'err'); return true; }
        const steps = ML.buildComboSteps(mod, t.hid, t.label);
        insertRows(steps);
        const desc = (mod ? modsLabel(mod) + ' + ' : '') + t.label;
        setStatus(`已展开插入组合键: ${desc} (${steps.length} 步)`, 'ok');
        return true;
      }
      return false;
    }

    function handleKeyUp(e) {
      if (mmRec) {
        e.preventDefault(); e.stopPropagation();
        const mh = MOD_HID[e.code];
        const t = mh ? { hid: mh[0], label: mh[1] } : CODE_MAP[e.code];
        if (t) { mmRec.events.push({ kind: 'key', hid: t.hid, label: t.label, down: false, t: Date.now() }); mmLive(); }
        return true;
      }
      if (mmComboCapturing && MOD_BIT[e.code]) {
        e.preventDefault(); e.stopPropagation();
        const mod = mmComboMod;
        mmComboCapturing = false;
        mmComboMod = 0;
        $('mac-ins-capture').blur();
        if (mod) {
          const steps = ML.buildComboSteps(mod, null, null);
          insertRows(steps);
          setStatus(`已展开插入修饰键: ${modsLabel(mod)} (${steps.length} 步)`, 'ok');
        }
        return true;
      }
      return false;
    }

    return {
      setPoolBytes,
      setLib,
      getLib,
      isDirty,
      previewEffectiveLib,
      saveCurrent,
      isRecording: () => !!mmRec,
      getSelectedSlot: () => mmSel,
      mmEdit,
      mmStopRec,
      mmRenderList,
      mmRenderSteps,
      confirmDiscardMacro,
      handleKeyDown,
      handleKeyUp,
      bindHost({ getOverrides: go, removeMacroBindings: rmb }) {
        getOverrides = go;
        removeMacroBindings = rmb;
      }
    };
  }

  root.createMacroEditor = createMacroEditor;
})(window);
