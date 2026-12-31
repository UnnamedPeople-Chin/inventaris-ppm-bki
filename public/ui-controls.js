/* Shared Custom UI Controls for PPM BKI (Absensi & Inventaris) */
(function () {
  'use strict';

  const selectProtoDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  const inputProtoDesc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');

  const MONTHS_ID = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
  ];
  const MONTHS_SHORT_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const DAYS_SHORT_SUN = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
  const DAYS_HEAD_MON = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];
  const COLOR_PRESETS = [
    '#1e3a8a', '#0f172a', '#475569', '#94a3b8',
    '#ffffff', '#2563eb', '#0284c7', '#0d9488',
    '#059669', '#ca8a04', '#d97706', '#ea580c',
    '#e11d48', '#db2777', '#7c3aed', '#4f46e5'
  ];

  let activeCloser = null;
  let activePopoverEl = null;
  let activeTriggerWrap = null;
  let activeOpenedAt = 0;
  let activeOpenWidth = 0;
  let uidCounter = 1;
  let globalsReady = false;
  let observerTimer = 0;
  const pendingMutationRoots = new Set();

  function nextId(prefix) {
    return `${prefix}_${uidCounter++}`;
  }

  function closeActive(returnFocus) {
    if (typeof activeCloser === 'function') {
      const fn = activeCloser;
      activeCloser = null;
      activePopoverEl = null;
      activeTriggerWrap = null;
      activeOpenedAt = 0;
      activeOpenWidth = 0;
      fn(Boolean(returnFocus));
    }
  }

  function registerActive(popoverEl, wrapEl, closeFn) {
    if (activeCloser && activePopoverEl !== popoverEl) {
      closeActive(false);
    }
    activePopoverEl = popoverEl;
    activeTriggerWrap = wrapEl;
    activeOpenedAt = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    activeOpenWidth = window.innerWidth;
    activeCloser = closeFn;
  }

  function clearActiveIf(popoverEl) {
    if (activePopoverEl === popoverEl) {
      activeCloser = null;
      activePopoverEl = null;
      activeTriggerWrap = null;
      activeOpenedAt = 0;
      activeOpenWidth = 0;
    }
  }

  function getHost(el) {
    return (el && el.closest && el.closest('dialog, .swal2-container')) || document.body;
  }

  function tutupPopover(el, removeAfter = true) {
    if (!el) return;
    el.classList.remove('is-open');
    const finish = () => {
      if (el.classList.contains('is-open')) return;
      el.hidden = true;
      if (removeAfter && el.parentNode) el.remove();
    };
    if (document.documentElement.dataset.animasi === 'kurang') {
      finish();
    } else {
      setTimeout(finish, 145);
    }
  }

  function positionFixedPopover(popover, trigger, opts) {
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 6;
    const minW = opts && opts.minWidth ? opts.minWidth : rect.width;
    const estH = opts && opts.estHeight ? opts.estHeight : 310;
    const desiredW = Math.min(vw - 16, Math.max(rect.width, minW));
    const spaceBelow = vh - rect.bottom - gap - 10;
    const spaceAbove = rect.top - gap - 10;
    const placeTop = spaceBelow < Math.min(estH, 230) && spaceAbove > spaceBelow;

    let left = rect.left;
    if (opts && opts.alignRight) left = rect.right - desiredW;
    if (left + desiredW > vw - 8) left = Math.max(8, vw - desiredW - 8);
    if (left < 8) left = 8;

    popover.dataset.placement = placeTop ? 'top' : 'bottom';
    if (!opts || !opts.fixedWidth) {
      popover.style.width = `${Math.round(desiredW)}px`;
    }
    const trigCenterX = rect.left + rect.width / 2;
    const originX = Math.max(12, Math.min(desiredW - 12, Math.round(trigCenterX - left)));
    popover.style.transformOrigin = `${originX}px ${placeTop ? '100%' : '0%'}`;
    popover.style.left = `${Math.round(left)}px`;
    if (placeTop) {
      popover.style.top = 'auto';
      popover.style.bottom = `${Math.round(vh - rect.top + gap)}px`;
    } else {
      popover.style.bottom = 'auto';
      popover.style.top = `${Math.round(rect.bottom + gap)}px`;
    }
    return { placeTop, spaceBelow, spaceAbove, desiredW };
  }

  function hookValueProperty(el, protoDesc, onSet) {
    if (!el || !protoDesc || el.__uiValueHooked) return;
    el.__uiValueHooked = true;
    Object.defineProperty(el, 'value', {
      configurable: true,
      get() {
        return protoDesc.get.call(this);
      },
      set(v) {
        protoDesc.set.call(this, v);
        onSet(this);
      }
    });
  }

  function setNativeValueAndEmit(el, protoDesc, val, emitInput) {
    const cur = protoDesc.get.call(el);
    if (cur === val) return false;
    protoDesc.set.call(el, val);
    if (emitInput) el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  function getJakartaTodayIso() {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(new Date());
      if (/^\d{4}-\d{2}-\d{2}$/.test(parts)) return parts;
    } catch (_) {}
    const d = new Date();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${mm}-${dd}`;
  }

  function parseIsoDate(str) {
    const m = String(str || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    const probe = new Date(y, mo - 1, d);
    if (probe.getFullYear() !== y || probe.getMonth() !== mo - 1 || probe.getDate() !== d) return null;
    return { y, m: mo, d };
  }

  function formatIsoDate(y, m, d) {
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  function formatDisplayDateId(iso) {
    const p = parseIsoDate(iso);
    if (!p) return '';
    const dow = new Date(p.y, p.m - 1, p.d).getDay();
    return `${DAYS_SHORT_SUN[dow]}, ${p.d} ${MONTHS_SHORT_ID[p.m - 1]} ${p.y}`;
  }

  function parseTimeStr(str) {
    const m = String(str || '').trim().match(/^([01]?\d|2[0-3]):([0-5]\d)(?::\d{2})?$/);
    if (!m) return null;
    return {
      hh: String(Number(m[1])).padStart(2, '0'),
      mm: m[2]
    };
  }

  function attachInvalidRedirect(el, getVisualTarget, messageText) {
    if (el.__uiInvalidBound) return;
    el.__uiInvalidBound = true;
    const clearMsg = () => {
      const target = getVisualTarget();
      if (target) target.classList.remove('ui-control-invalid');
      const wrap = (el.closest && el.closest('.ui-file-wrap, .ui-date-wrap, .ui-time-wrap, .cs-wrap, .ui-num-wrap')) || el.parentElement;
      if (wrap && wrap.parentElement) {
        const msgEl = wrap.parentElement.querySelector(`.ui-invalid-msg[data-for="${CSS.escape(el.id || '')}"]`);
        if (msgEl) msgEl.remove();
      }
    };
    el.addEventListener('invalid', (e) => {
      e.preventDefault();
      const target = getVisualTarget();
      if (!target) return;
      target.classList.add('ui-control-invalid');
      if (messageText) {
        const wrap = (el.closest && el.closest('.ui-file-wrap, .ui-date-wrap, .ui-time-wrap, .cs-wrap, .ui-num-wrap')) || el.parentElement;
        if (wrap && wrap.parentElement) {
          if (!el.id) el.id = nextId('ui_ctrl');
          let msgEl = wrap.parentElement.querySelector(`.ui-invalid-msg[data-for="${CSS.escape(el.id)}"]`);
          if (!msgEl) {
            msgEl = document.createElement('div');
            msgEl.className = 'ui-invalid-msg';
            msgEl.setAttribute('role', 'alert');
            msgEl.dataset.for = el.id;
            wrap.insertAdjacentElement('afterend', msgEl);
          }
          msgEl.textContent = messageText;
        }
      }
      try { target.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (_) {}
      if (typeof target.focus === 'function') target.focus({ preventScroll: true });
      if (typeof window.showToast === 'function' && messageText) {
        window.showToast(messageText, 'warning');
      }
    });
    el.addEventListener('change', clearMsg);
    el.addEventListener('input', clearMsg);
  }

  function getFieldLabelText(el) {
    let lbl = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
    if (!lbl && el.closest) {
      const grp = el.closest('.form-group, .field-group');
      if (grp) lbl = grp.querySelector('label');
    }
    if (!lbl) return '';
    return String(lbl.textContent || '')
      .replace(/\([^)]*\)/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function buildValidationMsg(el) {
    const label = getFieldLabelText(el);
    const v = el.validity;
    if (v.valueMissing) {
      return label ? `${label} wajib diisi.` : 'Bidang ini wajib diisi.';
    }
    if (v.tooShort) {
      return `${label || 'Isian'} minimal ${el.minLength} karakter.`;
    }
    if (v.tooLong) {
      return `${label || 'Isian'} maksimal ${el.maxLength} karakter.`;
    }
    if (v.typeMismatch || v.patternMismatch) {
      return `Format ${label ? label.toLowerCase() : 'isian'} belum sesuai.`;
    }
    if (v.rangeUnderflow) {
      return `${label || 'Nilai'} minimal ${el.min}.`;
    }
    if (v.rangeOverflow) {
      return `${label || 'Nilai'} maksimal ${el.max}.`;
    }
    return el.validationMessage || 'Periksa kembali isian ini.';
  }

  function getInvalidAnchor(el) {
    return (el.closest && el.closest('.ui-file-wrap, .ui-date-wrap, .ui-time-wrap, .cs-wrap, .ui-num-wrap, .input-wrapper, .ui-pw-wrap')) || el;
  }

  function clearFieldValidation(el) {
    if (!el) return;
    el.classList.remove('ui-control-invalid', 'is-shaking');
    const anchor = getInvalidAnchor(el);
    const host = anchor.parentElement;
    if (host && el.id) {
      const msgEl = host.querySelector(`.ui-invalid-msg[data-for="${CSS.escape(el.id)}"]`);
      if (msgEl) msgEl.remove();
    }
  }

  function clearValidation(scope) {
    const root = scope && scope.querySelectorAll ? scope : document;
    root.querySelectorAll('.ui-control-invalid').forEach((el) => el.classList.remove('ui-control-invalid', 'is-shaking'));
    root.querySelectorAll('.ui-invalid-msg').forEach((el) => el.remove());
  }

  function showFieldValidation(el, msg) {
    if (!el.id) el.id = nextId('ui_ctrl');
    const anchor = getInvalidAnchor(el);
    const host = anchor.parentElement;
    if (!host) return;
    el.classList.add('ui-control-invalid');
    el.classList.remove('is-shaking');
    if (document.documentElement.dataset.animasi !== 'kurang') {
      void el.offsetWidth;
      el.classList.add('is-shaking');
      setTimeout(() => el.classList.remove('is-shaking'), 260);
    }
    let msgEl = host.querySelector(`.ui-invalid-msg[data-for="${CSS.escape(el.id)}"]`);
    if (!msgEl) {
      msgEl = document.createElement('div');
      msgEl.className = 'ui-invalid-msg';
      msgEl.setAttribute('role', 'alert');
      msgEl.dataset.for = el.id;
      anchor.insertAdjacentElement('afterend', msgEl);
    }
    msgEl.innerHTML = `<i class="fas fa-exclamation-circle" aria-hidden="true"></i><span></span>`;
    msgEl.lastElementChild.textContent = msg;
  }

  let invalidFocusedThisTurn = false;
  function bindGlobalValidation() {
    document.addEventListener('invalid', (e) => {
      const el = e.target;
      if (!(el instanceof HTMLElement) || el.__uiInvalidBound) return;
      if (el.hasAttribute('data-native-control')) return;
      e.preventDefault();
      showFieldValidation(el, buildValidationMsg(el));
      if (!invalidFocusedThisTurn) {
        invalidFocusedThisTurn = true;
        try { el.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (_) {}
        if (typeof el.focus === 'function') el.focus({ preventScroll: true });
        queueMicrotask(() => { invalidFocusedThisTurn = false; });
      }
    }, true);

    const onClear = (e) => {
      const el = e.target;
      if (el instanceof HTMLElement && (el.classList.contains('ui-control-invalid') || (el.id && document.querySelector(`.ui-invalid-msg[data-for="${CSS.escape(el.id)}"]`)))) {
        clearFieldValidation(el);
      }
    };
    document.addEventListener('input', onClear, true);
    document.addEventListener('change', onClear, true);
    document.addEventListener('reset', (e) => {
      if (e.target instanceof HTMLElement) clearValidation(e.target);
    }, true);
  }

  function enhancePasswordInput(inp) {
    if (!(inp instanceof HTMLInputElement)) return;
    if (inp.dataset.uiPwReady || inp.hasAttribute('data-native-control')) return;
    inp.dataset.uiPwReady = '1';

    let wrap = inp.parentElement;
    if (wrap && wrap.classList.contains('input-wrapper')) {
      wrap.classList.add('ui-pw-wrap');
    } else {
      wrap = document.createElement('div');
      wrap.className = 'ui-pw-wrap';
      inp.parentNode.insertBefore(wrap, inp);
      wrap.appendChild(inp);
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ui-pw-toggle';
    btn.setAttribute('aria-label', 'Tampilkan password');
    btn.setAttribute('aria-pressed', 'false');
    btn.setAttribute('title', 'Tampilkan password');
    btn.innerHTML = '<span class="ui-pw-eye" aria-hidden="true"><i class="fas fa-eye"></i></span><span class="ui-pw-eye-off" aria-hidden="true"><i class="fas fa-eye-slash"></i></span>';
    wrap.appendChild(btn);

    const setShown = (shown) => {
      inp.type = shown ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(shown));
      const lbl = shown ? 'Sembunyikan password' : 'Tampilkan password';
      btn.setAttribute('aria-label', lbl);
      btn.setAttribute('title', lbl);
    };

    btn.addEventListener('click', () => {
      const next = inp.type === 'password';
      const posStart = inp.selectionStart;
      const posEnd = inp.selectionEnd;
      setShown(next);
      inp.focus({ preventScroll: true });
      try {
        if (posStart !== null && posEnd !== null) inp.setSelectionRange(posStart, posEnd);
      } catch (_) {}
    });

    const form = inp.closest('form');
    if (form) {
      form.addEventListener('submit', () => setShown(false));
      form.addEventListener('reset', () => setShown(false));
    }
  }

  function bindGlobalEvents() {
    if (globalsReady) return;
    globalsReady = true;
    bindGlobalValidation();

    document.addEventListener('pointerdown', (e) => {
      if (!activePopoverEl) return;
      if (activePopoverEl.contains(e.target)) return;
      if (activeTriggerWrap && activeTriggerWrap.contains(e.target)) return;
      closeActive(false);
    });

    document.addEventListener('keydown', (e) => {
      if (!activePopoverEl) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeActive(true);
      } else if (e.key === 'Tab' && !activePopoverEl.contains(document.activeElement)) {
        closeActive(false);
      }
    });

    window.addEventListener('resize', () => {
      if (!activePopoverEl) return;
      if (Math.abs(window.innerWidth - activeOpenWidth) > 2) {
        closeActive(false);
      }
    });
    document.addEventListener('close', () => closeActive(false), true);
    document.addEventListener('scroll', (e) => {
      if (!activePopoverEl) return;
      if (activePopoverEl.classList.contains('is-sheet')) return;
      const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      if (now - activeOpenedAt < 250) return;
      if (e.target && e.target instanceof Node && activePopoverEl.contains(e.target)) return;
      closeActive(false);
    }, true);

    document.addEventListener('reset', (e) => {
      const target = e.target;
      setTimeout(() => syncAll(target instanceof HTMLElement ? target : document), 0);
    }, true);

    if (typeof MutationObserver === 'function' && document.body) {
      new MutationObserver((records) => {
        for (const r of records) {
          if (r.type !== 'childList' || r.addedNodes.length === 0) continue;
          const t = r.target;
          if (!(t instanceof Element)) continue;
          if (t.closest('.ui-popover, .cs-popover, .ui-tooltip, .ui-file-card, .ui-file-wrap, .toast-container, .ink-canvas, .cs-list, .html2canvas-container, #notifPanelList')) {
            continue;
          }
          for (const n of r.addedNodes) {
            if (!(n instanceof Element)) continue;
            if (n.matches('.ui-popover, .cs-popover, .ui-tooltip, .ui-popover-backdrop, .ink-canvas, .toast-item, .toast, .html2canvas-container, iframe')) {
              continue;
            }
            if (n.matches('select, input, [title]') || (n.querySelector && n.querySelector('select, input, [title]'))) {
              pendingMutationRoots.add(t === document.body ? n : t);
              if (t !== document.body) break;
            }
          }
        }
        if (pendingMutationRoots.size > 0 && !observerTimer) {
          observerTimer = requestAnimationFrame(() => {
            observerTimer = 0;
            const roots = [...pendingMutationRoots];
            pendingMutationRoots.clear();
            for (const root of roots) {
              if (!root.isConnected) continue;
              let nested = false;
              for (const other of roots) {
                if (other !== root && other.isConnected && other.contains(root)) {
                  nested = true;
                  break;
                }
              }
              if (!nested) enhanceAll(root);
            }
          });
        }
      }).observe(document.body, { childList: true, subtree: true });
    }
  }

  /* ==================== 1. CUSTOM SELECT ==================== */
  const selectInstances = new Map();

  function pruneDetachedSelects() {
    for (const [sel, inst] of selectInstances.entries()) {
      if (!sel.isConnected) {
        if (inst.observer) inst.observer.disconnect();
        selectInstances.delete(sel);
      }
    }
  }

  function isAutoWidthSelect(sel) {
    return Boolean(
      sel.closest('.left-controls, .right-controls, .bulk-bar, .pagination-left, .tpl-group-title') ||
      sel.classList.contains('table-limit') ||
      sel.classList.contains('table-filter') ||
      sel.classList.contains('chart-select') ||
      sel.classList.contains('tpl-weight-select') ||
      sel.classList.contains('page-size-select') ||
      (sel.parentElement && sel.parentElement.style && sel.parentElement.style.display === 'flex' && sel.parentElement.children.length > 1 && !sel.closest('.filter-bar, .form-grid, .field-group'))
    );
  }

  function isCompactSelect(sel) {
    return Boolean(
      sel.closest('tbody, .bulk-bar, .pagination-left, .left-controls, .right-controls, .tpl-group, .chart-section') ||
      sel.classList.contains('table-limit') ||
      sel.classList.contains('table-filter') ||
      sel.classList.contains('chart-select') ||
      sel.classList.contains('tpl-weight-select') ||
      sel.classList.contains('page-size-select')
    );
  }

  function syncSelectTrigger(inst) {
    const sel = inst.select;
    const selectedOpt = sel.options[sel.selectedIndex] || sel.options[0] || null;
    const text = selectedOpt ? String(selectedOpt.textContent || selectedOpt.value || '') : '';
    const isPlaceholder = !selectedOpt || selectedOpt.value === '';
    inst.triggerText.textContent = text || '-';
    inst.triggerText.classList.toggle('is-placeholder', isPlaceholder);
    inst.trigger.disabled = Boolean(sel.disabled);
    if (activePopoverEl === inst.popover) renderSelectOptions(inst);
  }

  function scrollSelectActiveIntoView(inst) {
    const target = inst.activeItem;
    if (!target) return;
    const listEl = inst.list;
    const tTop = target.offsetTop;
    const tBot = tTop + target.offsetHeight;
    if (tTop < listEl.scrollTop) listEl.scrollTop = tTop;
    else if (tBot > listEl.scrollTop + listEl.clientHeight) listEl.scrollTop = tBot - listEl.clientHeight;
  }

  function setSelectActiveIndex(inst, idx, skipScroll, itemsList) {
    const items = itemsList || [...inst.list.querySelectorAll('.cs-option:not([aria-disabled="true"])')];
    if (inst.activeItem && inst.activeItem.parentNode === inst.list) {
      inst.activeItem.classList.remove('is-active');
    } else if (!itemsList) {
      items.forEach((el) => el.classList.remove('is-active'));
    }
    if (items.length === 0) {
      inst.activeItem = null;
      return;
    }
    const clamped = Math.max(0, Math.min(items.length - 1, idx));
    const target = items[clamped];
    target.classList.add('is-active');
    inst.activeItem = target;
    if (!skipScroll) scrollSelectActiveIntoView(inst);
  }

  function renderSelectOptions(inst, skipScroll) {
    const sel = inst.select;
    const q = (inst.searchInput ? inst.searchInput.value : '').trim().toLowerCase();
    const opts = sel.options;
    const len = opts.length;
    const useSearch = len >= 8;
    inst.searchWrap.hidden = !useSearch;

    const frag = document.createDocumentFragment();
    const enabledItems = [];
    let selectedIdx = -1;
    const curVal = selectProtoDesc.get.call(sel);

    for (let i = 0; i < len; i++) {
      const o = opts[i];
      const textStr = o.textContent || o.value || '';
      if (q && !textStr.toLowerCase().includes(q)) continue;

      const li = document.createElement('li');
      li.className = 'cs-option';
      li.setAttribute('role', 'option');
      li.dataset.value = o.value;
      const isSel = o.value === curVal;
      li.setAttribute('aria-selected', isSel ? 'true' : 'false');
      if (o.disabled) {
        li.setAttribute('aria-disabled', 'true');
      } else {
        enabledItems.push(li);
        if (isSel && selectedIdx === -1) selectedIdx = enabledItems.length - 1;
      }

      const lbl = document.createElement('span');
      lbl.className = 'cs-option-label';
      lbl.textContent = textStr;

      const chk = document.createElement('i');
      chk.className = 'fas fa-check cs-check';
      chk.setAttribute('aria-hidden', 'true');

      li.appendChild(lbl);
      li.appendChild(chk);
      frag.appendChild(li);
    }

    if (frag.childNodes.length === 0) {
      inst.list.innerHTML = '<li class="cs-empty" role="presentation">Tidak ada pilihan yang cocok.</li>';
      inst.activeItem = null;
      return;
    }

    inst.list.innerHTML = '';
    inst.list.appendChild(frag);
    setSelectActiveIndex(inst, Math.max(0, selectedIdx), skipScroll, enabledItems);
  }

  function selectOptionValue(inst, value) {
    const sel = inst.select;
    const changed = selectProtoDesc.get.call(sel) !== value;
    selectProtoDesc.set.call(sel, value);
    syncSelectTrigger(inst);
    closeActive(true);
    if (changed) {
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function openSelectPopover(inst) {
    if (inst.select.disabled) return;
    if (activePopoverEl === inst.popover) {
      closeActive(true);
      return;
    }

    if (inst.searchInput) inst.searchInput.value = '';
    renderSelectOptions(inst, true);

    const host = getHost(inst.select);
    host.appendChild(inst.popover);
    inst.popover.hidden = false;
    const pos = positionFixedPopover(inst.popover, inst.trigger, {
      minWidth: isCompactSelect(inst.select) ? 168 : 210,
      estHeight: 280
    });
    const maxAvail = Math.max(130, Math.min(320, pos.placeTop ? pos.spaceAbove : pos.spaceBelow));
    const searchReserve = inst.searchWrap && !inst.searchWrap.hidden ? 52 : 0;
    inst.list.style.maxHeight = `${Math.max(96, maxAvail - searchReserve)}px`;
    scrollSelectActiveIntoView(inst);

    inst.trigger.setAttribute('aria-expanded', 'true');
    registerActive(inst.popover, inst.wrap, (returnFocus) => {
      inst.trigger.setAttribute('aria-expanded', 'false');
      tutupPopover(inst.popover, true);
      clearActiveIf(inst.popover);
      if (returnFocus && inst.trigger.isConnected && !inst.trigger.disabled) {
        inst.trigger.focus({ preventScroll: true });
      }
    });

    requestAnimationFrame(() => {
      if (activePopoverEl === inst.popover) inst.popover.classList.add('is-open');
    });

    if (inst.searchWrap && !inst.searchWrap.hidden && inst.searchInput) {
      inst.searchInput.focus({ preventScroll: true });
    }
  }

  function enhanceSelect(sel) {
    if (!(sel instanceof HTMLSelectElement)) return;
    // SweetAlert selalu menyiapkan <select> tersembunyi; kalau ikut diubah, muncul dropdown kosong di kotak konfirmasi.
    if (sel.hasAttribute('data-native-control') || sel.multiple || sel.classList.contains('swal2-select')) return;
    if (selectInstances.has(sel)) return;

    const wrap = document.createElement('div');
    wrap.className = 'cs-wrap';
    if (isAutoWidthSelect(sel)) wrap.classList.add('cs-auto-w');
    if (sel.id === 'tplPreviewItemSelect') wrap.classList.add('cs-tpl-preview');

    const parent = sel.parentNode;
    if (!parent) return;
    parent.insertBefore(wrap, sel);
    wrap.appendChild(sel);
    sel.classList.add('cs-native-hidden');
    sel.tabIndex = -1;
    sel.setAttribute('aria-hidden', 'true');

    const listId = nextId('cs_list');
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = `cs-trigger${isCompactSelect(sel) ? ' cs-compact' : ''}`;
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', listId);
    if (sel.id) trigger.dataset.forSelect = sel.id;

    const ariaLabel = sel.getAttribute('aria-label');
    if (ariaLabel) trigger.setAttribute('aria-label', ariaLabel);
    else if (sel.id) {
      const lbl = document.querySelector(`label[for="${CSS.escape(sel.id)}"]`);
      if (lbl) trigger.setAttribute('aria-label', lbl.textContent.trim());
    }

    const triggerText = document.createElement('span');
    triggerText.className = 'cs-trigger-text';

    const chevron = document.createElement('i');
    chevron.className = 'fas fa-chevron-down cs-chevron';
    chevron.setAttribute('aria-hidden', 'true');

    trigger.appendChild(triggerText);
    trigger.appendChild(chevron);
    wrap.appendChild(trigger);

    const popover = document.createElement('div');
    popover.className = 'cs-popover ui-popover';
    popover.hidden = true;

    const searchWrap = document.createElement('div');
    searchWrap.className = 'cs-search-wrap';
    searchWrap.hidden = true;
    searchWrap.innerHTML = '<i class="fas fa-search" aria-hidden="true"></i>';
    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.className = 'cs-search';
    searchInput.placeholder = 'Cari pilihan...';
    searchInput.setAttribute('aria-label', 'Cari pilihan');
    searchWrap.appendChild(searchInput);

    const list = document.createElement('ul');
    list.className = 'cs-list';
    list.id = listId;
    list.setAttribute('role', 'listbox');

    popover.appendChild(searchWrap);
    popover.appendChild(list);

    const inst = { select: sel, wrap, trigger, triggerText, popover, searchWrap, searchInput, list, activeItem: null, observer: null };

    list.addEventListener('click', (e) => {
      const li = e.target && e.target.closest ? e.target.closest('.cs-option') : null;
      if (!li || li.getAttribute('aria-disabled') === 'true') return;
      e.stopPropagation();
      selectOptionValue(inst, li.dataset.value);
    });

    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openSelectPopover(inst);
    });

    trigger.addEventListener('keydown', (e) => {
      if (activePopoverEl === inst.popover) {
        handleSelectKey(inst, e);
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openSelectPopover(inst);
      }
    });

    popover.addEventListener('keydown', (e) => handleSelectKey(inst, e));
    searchInput.addEventListener('input', () => renderSelectOptions(inst));

    sel.addEventListener('change', () => syncSelectTrigger(inst));
    hookValueProperty(sel, selectProtoDesc, () => syncSelectTrigger(inst));
    attachInvalidRedirect(sel, () => trigger, 'Pilih salah satu opsi yang tersedia.');

    const observer = new MutationObserver(() => syncSelectTrigger(inst));
    observer.observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
    inst.observer = observer;

    selectInstances.set(sel, inst);
    syncSelectTrigger(inst);
  }

  function handleSelectKey(inst, e) {
    const items = [...inst.list.querySelectorAll('.cs-option:not([aria-disabled="true"])')];
    const curIdx = inst.activeItem ? items.indexOf(inst.activeItem) : -1;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectActiveIndex(inst, curIdx + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectActiveIndex(inst, curIdx <= 0 ? items.length - 1 : curIdx - 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setSelectActiveIndex(inst, 0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setSelectActiveIndex(inst, items.length - 1);
    } else if (e.key === 'Enter') {
      if (inst.activeItem) {
        e.preventDefault();
        selectOptionValue(inst, inst.activeItem.dataset.value);
      }
    }
  }

  /* ==================== 2. CUSTOM DATE PICKER ==================== */
  const dateInstances = new Map();

  function syncDateTrigger(inst) {
    const inp = inst.input;
    const val = inputProtoDesc.get.call(inp);
    const label = formatDisplayDateId(val);
    inst.triggerText.textContent = label || inp.placeholder || 'Pilih tanggal...';
    inst.triggerText.classList.toggle('is-placeholder', !label);
    inst.trigger.disabled = Boolean(inp.disabled);
    const showClear = Boolean(val && !inp.required && !inp.disabled);
    inst.clearBtn.hidden = !showClear;
    inst.wrap.classList.toggle('has-clear', showClear);
  }

  function enhanceDateInput(inp) {
    if (!(inp instanceof HTMLInputElement) || inp.type !== 'date' || inp.hasAttribute('data-native-control')) return;
    if (dateInstances.has(inp)) {
      syncDateTrigger(dateInstances.get(inp));
      return;
    }

    const wrap = document.createElement('div');
    wrap.className = 'ui-date-wrap';
    const parent = inp.parentNode;
    if (!parent) return;
    parent.insertBefore(wrap, inp);
    wrap.appendChild(inp);
    inp.classList.add('ui-native-hidden');
    inp.tabIndex = -1;
    inp.setAttribute('aria-hidden', 'true');

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'ui-date-trigger';
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', 'false');
    if (inp.id) {
      trigger.dataset.forInput = inp.id;
      const lbl = document.querySelector(`label[for="${CSS.escape(inp.id)}"]`);
      if (lbl) trigger.setAttribute('aria-label', lbl.textContent.trim());
    }

    const icon = document.createElement('i');
    icon.className = 'fas fa-calendar-alt ui-date-icon';
    icon.setAttribute('aria-hidden', 'true');
    const triggerText = document.createElement('span');
    triggerText.className = 'ui-date-text';
    trigger.appendChild(icon);
    trigger.appendChild(triggerText);

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'ui-date-clear';
    clearBtn.setAttribute('aria-label', 'Kosongkan tanggal');
    clearBtn.hidden = true;
    clearBtn.innerHTML = '<i class="fas fa-times" aria-hidden="true"></i>';

    wrap.appendChild(trigger);
    wrap.appendChild(clearBtn);

    const popover = document.createElement('div');
    popover.className = 'ui-popover ui-date-popover';
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', 'Pilih tanggal');
    popover.hidden = true;

    const backdrop = document.createElement('div');
    backdrop.className = 'ui-popover-backdrop';
    backdrop.hidden = true;

    const inst = { input: inp, wrap, trigger, triggerText, clearBtn, popover, backdrop, viewY: 2026, viewM: 12, mode: 'day' };

    clearBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setNativeValueAndEmit(inp, inputProtoDesc, '', true);
      syncDateTrigger(inst);
      trigger.focus({ preventScroll: true });
    });

    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openDatePopover(inst);
    });

    trigger.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        openDatePopover(inst);
      }
    });

    backdrop.addEventListener('click', () => closeActive(true));
    inp.addEventListener('change', () => syncDateTrigger(inst));
    hookValueProperty(inp, inputProtoDesc, () => syncDateTrigger(inst));
    attachInvalidRedirect(inp, () => trigger, 'Tanggal wajib dipilih.');

    dateInstances.set(inp, inst);
    syncDateTrigger(inst);
  }

  function renderDatePopover(inst) {
    const inp = inst.input;
    const selectedIso = inputProtoDesc.get.call(inp);
    const todayIso = getJakartaTodayIso();
    const minIso = inp.min || '';
    const maxIso = inp.max || '';

    inst.popover.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'ui-cal-head';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'ui-cal-nav';
    prevBtn.setAttribute('aria-label', 'Sebelumnya');
    prevBtn.innerHTML = '<i class="fas fa-chevron-left" aria-hidden="true"></i>';
    prevBtn.addEventListener('click', () => {
      if (inst.mode === 'day') {
        inst.viewM -= 1;
        if (inst.viewM < 1) { inst.viewM = 12; inst.viewY -= 1; }
      } else if (inst.mode === 'month') {
        inst.viewY -= 1;
      } else {
        inst.viewY -= 12;
      }
      renderDatePopover(inst);
    });

    const titleBtn = document.createElement('button');
    titleBtn.type = 'button';
    titleBtn.className = 'ui-cal-title-btn';
    if (inst.mode === 'day') {
      titleBtn.innerHTML = `<span>${MONTHS_ID[inst.viewM - 1]} ${inst.viewY}</span><i class="fas fa-caret-down" aria-hidden="true"></i>`;
      titleBtn.addEventListener('click', () => { inst.mode = 'month'; renderDatePopover(inst); });
    } else if (inst.mode === 'month') {
      titleBtn.innerHTML = `<span>Tahun ${inst.viewY}</span><i class="fas fa-caret-down" aria-hidden="true"></i>`;
      titleBtn.addEventListener('click', () => { inst.mode = 'year'; renderDatePopover(inst); });
    } else {
      const startY = Math.floor(inst.viewY / 12) * 12;
      titleBtn.textContent = `${startY} - ${startY + 11}`;
      titleBtn.addEventListener('click', () => { inst.mode = 'day'; renderDatePopover(inst); });
    }

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'ui-cal-nav';
    nextBtn.setAttribute('aria-label', 'Berikutnya');
    nextBtn.innerHTML = '<i class="fas fa-chevron-right" aria-hidden="true"></i>';
    nextBtn.addEventListener('click', () => {
      if (inst.mode === 'day') {
        inst.viewM += 1;
        if (inst.viewM > 12) { inst.viewM = 1; inst.viewY += 1; }
      } else if (inst.mode === 'month') {
        inst.viewY += 1;
      } else {
        inst.viewY += 12;
      }
      renderDatePopover(inst);
    });

    head.appendChild(prevBtn);
    head.appendChild(titleBtn);
    head.appendChild(nextBtn);
    inst.popover.appendChild(head);

    if (inst.mode === 'day') {
      const wRow = document.createElement('div');
      wRow.className = 'ui-cal-weekdays';
      DAYS_HEAD_MON.forEach((d) => {
        const s = document.createElement('span');
        s.textContent = d;
        wRow.appendChild(s);
      });
      inst.popover.appendChild(wRow);

      const grid = document.createElement('div');
      grid.className = 'ui-cal-grid';
      const firstDow = (new Date(inst.viewY, inst.viewM - 1, 1).getDay() + 6) % 7;
      const dim = new Date(inst.viewY, inst.viewM, 0).getDate();
      const prevDim = new Date(inst.viewY, inst.viewM - 1, 0).getDate();
      const totalCells = Math.ceil((firstDow + dim) / 7) * 7;

      for (let i = 0; i < totalCells; i++) {
        let cy = inst.viewY;
        let cm = inst.viewM;
        let cd = 0;
        let outside = false;
        if (i < firstDow) {
          outside = true;
          cm -= 1;
          if (cm < 1) { cm = 12; cy -= 1; }
          cd = prevDim - (firstDow - 1 - i);
        } else if (i >= firstDow + dim) {
          outside = true;
          cm += 1;
          if (cm > 12) { cm = 1; cy += 1; }
          cd = i - (firstDow + dim) + 1;
        } else {
          cd = i - firstDow + 1;
        }
        const iso = formatIsoDate(cy, cm, cd);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ui-cal-day';
        if (outside) btn.classList.add('is-outside');
        if (iso === todayIso) btn.classList.add('is-today');
        if (iso === selectedIso) btn.classList.add('is-selected');
        if ((minIso && iso < minIso) || (maxIso && iso > maxIso)) btn.disabled = true;
        btn.textContent = String(cd);
        btn.addEventListener('click', () => {
          setNativeValueAndEmit(inp, inputProtoDesc, iso, true);
          syncDateTrigger(inst);
          closeActive(true);
        });
        grid.appendChild(btn);
      }
      inst.popover.appendChild(grid);
    } else if (inst.mode === 'month') {
      const mGrid = document.createElement('div');
      mGrid.className = 'ui-cal-ym-grid';
      MONTHS_SHORT_ID.forEach((lbl, idx) => {
        const mNum = idx + 1;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `ui-cal-ym-btn${mNum === inst.viewM ? ' is-current' : ''}`;
        btn.textContent = MONTHS_ID[idx];
        btn.addEventListener('click', () => {
          inst.viewM = mNum;
          inst.mode = 'day';
          renderDatePopover(inst);
        });
        mGrid.appendChild(btn);
      });
      inst.popover.appendChild(mGrid);
    } else {
      const yGrid = document.createElement('div');
      yGrid.className = 'ui-cal-ym-grid';
      const startY = Math.floor(inst.viewY / 12) * 12;
      for (let y = startY; y < startY + 12; y++) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `ui-cal-ym-btn${y === inst.viewY ? ' is-current' : ''}`;
        btn.textContent = String(y);
        btn.addEventListener('click', () => {
          inst.viewY = y;
          inst.mode = 'month';
          renderDatePopover(inst);
        });
        yGrid.appendChild(btn);
      }
      inst.popover.appendChild(yGrid);
    }

    const foot = document.createElement('div');
    foot.className = 'ui-cal-foot';

    const todayDisabled = Boolean((minIso && todayIso < minIso) || (maxIso && todayIso > maxIso));
    const todayBtn = document.createElement('button');
    todayBtn.type = 'button';
    todayBtn.className = 'ui-cal-foot-btn is-primary';
    todayBtn.textContent = 'Hari Ini';
    todayBtn.disabled = todayDisabled;
    todayBtn.addEventListener('click', () => {
      setNativeValueAndEmit(inp, inputProtoDesc, todayIso, true);
      syncDateTrigger(inst);
      closeActive(true);
    });
    foot.appendChild(todayBtn);

    if (!inp.required) {
      const clrBtn = document.createElement('button');
      clrBtn.type = 'button';
      clrBtn.className = 'ui-cal-foot-btn';
      clrBtn.textContent = 'Kosongkan';
      clrBtn.addEventListener('click', () => {
        setNativeValueAndEmit(inp, inputProtoDesc, '', true);
        syncDateTrigger(inst);
        closeActive(true);
      });
      foot.appendChild(clrBtn);
    }
    inst.popover.appendChild(foot);
  }

  function openDatePopover(inst) {
    if (inst.input.disabled) return;
    if (activePopoverEl === inst.popover) {
      closeActive(true);
      return;
    }

    const baseIso = parseIsoDate(inputProtoDesc.get.call(inst.input)) || parseIsoDate(getJakartaTodayIso()) || { y: 2026, m: 12, d: 1 };
    inst.viewY = baseIso.y;
    inst.viewM = baseIso.m;
    inst.mode = 'day';
    renderDatePopover(inst);

    const host = getHost(inst.input);
    const isSheet = window.innerWidth <= 640;
    inst.popover.classList.toggle('is-sheet', isSheet);
    if (isSheet) {
      host.appendChild(inst.backdrop);
      inst.backdrop.hidden = false;
    }
    host.appendChild(inst.popover);
    inst.popover.hidden = false;
    if (!isSheet) {
      positionFixedPopover(inst.popover, inst.trigger, { fixedWidth: true, minWidth: 304, estHeight: 332 });
    }
    inst.trigger.setAttribute('aria-expanded', 'true');

    registerActive(inst.popover, inst.wrap, (returnFocus) => {
      inst.trigger.setAttribute('aria-expanded', 'false');
      tutupPopover(inst.popover, true);
      tutupPopover(inst.backdrop, true);
      clearActiveIf(inst.popover);
      if (returnFocus && inst.trigger.isConnected && !inst.trigger.disabled) {
        inst.trigger.focus({ preventScroll: true });
      }
    });

    requestAnimationFrame(() => {
      if (activePopoverEl === inst.popover) {
        inst.popover.classList.add('is-open');
        if (isSheet) inst.backdrop.classList.add('is-open');
      }
    });
  }

  /* ==================== 3. CUSTOM TIME PICKER ==================== */
  const timeInstances = new Map();

  function syncTimeTrigger(inst) {
    const inp = inst.input;
    const raw = inputProtoDesc.get.call(inp);
    const parsed = parseTimeStr(raw);
    const display = parsed ? `${parsed.hh}:${parsed.mm}` : '';
    inst.triggerText.textContent = display || (inp.required ? 'Pilih jam...' : 'Opsional (HH:MM)');
    inst.triggerText.classList.toggle('is-placeholder', !display);
    inst.trigger.disabled = Boolean(inp.disabled);
    const showClear = Boolean(display && !inp.required && !inp.disabled);
    inst.clearBtn.hidden = !showClear;
    inst.wrap.classList.toggle('has-clear', showClear);
  }

  function enhanceTimeInput(inp) {
    if (!(inp instanceof HTMLInputElement) || inp.type !== 'time' || inp.hasAttribute('data-native-control')) return;
    if (timeInstances.has(inp)) {
      syncTimeTrigger(timeInstances.get(inp));
      return;
    }

    const wrap = document.createElement('div');
    wrap.className = 'ui-time-wrap';
    const parent = inp.parentNode;
    if (!parent) return;
    parent.insertBefore(wrap, inp);
    wrap.appendChild(inp);
    inp.classList.add('ui-native-hidden');
    inp.tabIndex = -1;
    inp.setAttribute('aria-hidden', 'true');

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'ui-time-trigger';
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', 'false');
    if (inp.id) {
      trigger.dataset.forInput = inp.id;
      const lbl = document.querySelector(`label[for="${CSS.escape(inp.id)}"]`);
      if (lbl) trigger.setAttribute('aria-label', lbl.textContent.trim());
    }

    const icon = document.createElement('i');
    icon.className = 'fas fa-clock ui-time-icon';
    icon.setAttribute('aria-hidden', 'true');
    const triggerText = document.createElement('span');
    triggerText.className = 'ui-time-text';
    trigger.appendChild(icon);
    trigger.appendChild(triggerText);

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'ui-time-clear';
    clearBtn.setAttribute('aria-label', 'Kosongkan jam');
    clearBtn.hidden = true;
    clearBtn.innerHTML = '<i class="fas fa-times" aria-hidden="true"></i>';

    wrap.appendChild(trigger);
    wrap.appendChild(clearBtn);

    const popover = document.createElement('div');
    popover.className = 'ui-popover ui-time-popover';
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', 'Pilih jam');
    popover.hidden = true;

    const inst = { input: inp, wrap, trigger, triggerText, clearBtn, popover, draftH: '06', draftM: '00' };

    clearBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setNativeValueAndEmit(inp, inputProtoDesc, '', true);
      syncTimeTrigger(inst);
      trigger.focus({ preventScroll: true });
    });

    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openTimePopover(inst);
    });

    trigger.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        openTimePopover(inst);
      }
    });

    inp.addEventListener('change', () => syncTimeTrigger(inst));
    hookValueProperty(inp, inputProtoDesc, () => syncTimeTrigger(inst));
    attachInvalidRedirect(inp, () => trigger, 'Jam wajib diisi.');

    timeInstances.set(inp, inst);
    syncTimeTrigger(inst);
  }

  function openTimePopover(inst) {
    if (inst.input.disabled) return;
    if (activePopoverEl === inst.popover) {
      closeActive(true);
      return;
    }

    const parsed = parseTimeStr(inputProtoDesc.get.call(inst.input)) || { hh: '06', mm: '00' };
    inst.draftH = parsed.hh;
    inst.draftM = parsed.mm;

    inst.popover.innerHTML = '';

    const manualRow = document.createElement('div');
    manualRow.className = 'ui-time-manual-row';
    const manualLbl = document.createElement('span');
    manualLbl.className = 'ui-time-manual-label';
    manualLbl.textContent = 'Ketik Jam';
    const manualInp = document.createElement('input');
    manualInp.type = 'text';
    manualInp.className = 'ui-time-manual-input';
    manualInp.maxLength = 5;
    manualInp.placeholder = 'HH:MM';
    manualInp.value = `${inst.draftH}:${inst.draftM}`;
    manualInp.setAttribute('aria-label', 'Ketik waktu HH:MM');
    manualRow.appendChild(manualLbl);
    manualRow.appendChild(manualInp);
    inst.popover.appendChild(manualRow);

    const cols = document.createElement('div');
    cols.className = 'ui-time-cols';

    const hCol = document.createElement('div');
    hCol.innerHTML = '<div class="ui-time-col-head">Jam</div>';
    const hList = document.createElement('div');
    hList.className = 'ui-time-col-list';
    for (let h = 0; h < 24; h++) {
      const hs = String(h).padStart(2, '0');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `ui-time-opt${hs === inst.draftH ? ' is-selected' : ''}`;
      b.dataset.val = hs;
      b.textContent = hs;
      b.addEventListener('click', () => {
        inst.draftH = hs;
        manualInp.value = `${inst.draftH}:${inst.draftM}`;
        hList.querySelectorAll('.ui-time-opt').forEach((x) => x.classList.toggle('is-selected', x.dataset.val === hs));
      });
      hList.appendChild(b);
    }
    hCol.appendChild(hList);

    const mCol = document.createElement('div');
    mCol.innerHTML = '<div class="ui-time-col-head">Menit</div>';
    const mList = document.createElement('div');
    mList.className = 'ui-time-col-list';
    const mins = [];
    for (let m = 0; m < 60; m += 5) mins.push(String(m).padStart(2, '0'));
    if (!mins.includes(inst.draftM)) {
      mins.push(inst.draftM);
      mins.sort();
    }
    for (const ms of mins) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `ui-time-opt${ms === inst.draftM ? ' is-selected' : ''}`;
      b.dataset.val = ms;
      b.textContent = ms;
      b.addEventListener('click', () => {
        inst.draftM = ms;
        manualInp.value = `${inst.draftH}:${inst.draftM}`;
        mList.querySelectorAll('.ui-time-opt').forEach((x) => x.classList.toggle('is-selected', x.dataset.val === ms));
      });
      mList.appendChild(b);
    }
    mCol.appendChild(mList);

    cols.appendChild(hCol);
    cols.appendChild(mCol);
    inst.popover.appendChild(cols);

    const applyDraft = () => {
      const p = parseTimeStr(manualInp.value) || { hh: inst.draftH, mm: inst.draftM };
      setNativeValueAndEmit(inst.input, inputProtoDesc, `${p.hh}:${p.mm}`, true);
      syncTimeTrigger(inst);
      closeActive(true);
    };

    manualInp.addEventListener('input', () => {
      const rawDigits = manualInp.value.replace(/[^\d:]/g, '');
      const p = parseTimeStr(rawDigits);
      if (p) {
        inst.draftH = p.hh;
        inst.draftM = p.mm;
        hList.querySelectorAll('.ui-time-opt').forEach((x) => x.classList.toggle('is-selected', x.dataset.val === p.hh));
        mList.querySelectorAll('.ui-time-opt').forEach((x) => x.classList.toggle('is-selected', x.dataset.val === p.mm));
      }
    });
    manualInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyDraft();
      }
    });

    const foot = document.createElement('div');
    foot.className = 'ui-time-foot';
    if (!inst.input.required) {
      const clrBtn = document.createElement('button');
      clrBtn.type = 'button';
      clrBtn.className = 'ui-cal-foot-btn';
      clrBtn.textContent = 'Kosongkan';
      clrBtn.addEventListener('click', () => {
        setNativeValueAndEmit(inst.input, inputProtoDesc, '', true);
        syncTimeTrigger(inst);
        closeActive(true);
      });
      foot.appendChild(clrBtn);
    } else {
      const spacer = document.createElement('span');
      foot.appendChild(spacer);
    }

    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'ui-cal-foot-btn is-solid';
    okBtn.textContent = 'Terapkan';
    okBtn.addEventListener('click', applyDraft);
    foot.appendChild(okBtn);
    inst.popover.appendChild(foot);

    const host = getHost(inst.input);
    host.appendChild(inst.popover);
    inst.popover.hidden = false;
    positionFixedPopover(inst.popover, inst.trigger, { fixedWidth: true, minWidth: 246, estHeight: 288 });
    inst.trigger.setAttribute('aria-expanded', 'true');

    registerActive(inst.popover, inst.wrap, (returnFocus) => {
      inst.trigger.setAttribute('aria-expanded', 'false');
      tutupPopover(inst.popover, true);
      clearActiveIf(inst.popover);
      if (returnFocus && inst.trigger.isConnected && !inst.trigger.disabled) {
        inst.trigger.focus({ preventScroll: true });
      }
    });

    requestAnimationFrame(() => {
      if (activePopoverEl !== inst.popover) return;
      inst.popover.classList.add('is-open');
      const selH = hList.querySelector('.is-selected');
      const selM = mList.querySelector('.is-selected');
      if (selH) selH.scrollIntoView({ block: 'center' });
      if (selM) selM.scrollIntoView({ block: 'center' });
    });
  }

  /* ==================== 4. CUSTOM FILE DROPZONE ==================== */
  const fileInstances = new Map();

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function revokeFilePreview(inst) {
    if (inst.objectUrl) {
      URL.revokeObjectURL(inst.objectUrl);
      inst.objectUrl = '';
    }
  }

  function renderFileState(inst) {
    const inp = inst.input;
    const f = inp.files && inp.files[0];
    revokeFilePreview(inst);
    if (inp.parentNode !== inst.wrap) inst.wrap.insertBefore(inp, inst.displayHost);
    inst.displayHost.innerHTML = '';

    if (!f) {
      const isImg = String(inp.accept || '').toLowerCase().includes('image');
      const zone = document.createElement('label');
      zone.className = 'ui-file-zone';
      zone.setAttribute('for', inp.id);
      zone.tabIndex = 0;
      zone.innerHTML = `
        <span class="ui-file-zone-icon"><i class="fas ${isImg ? 'fa-cloud-upload-alt' : 'fa-file-upload'}" aria-hidden="true"></i></span>
        <span class="ui-file-zone-title">${isImg ? 'Pilih Foto atau Tarik ke Sini' : 'Pilih File atau Tarik ke Sini'}</span>
        <span class="ui-file-zone-hint">${isImg ? 'Format JPG / PNG / WebP' : (inp.accept || 'Pilih berkas dari perangkat')}</span>
      `;
      inp.classList.remove('ui-native-hidden');
      inp.classList.add('ui-file-native-overlay');
      inp.tabIndex = -1;
      zone.appendChild(inp);
      zone.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          inp.click();
        }
      });
      bindDropEvents(zone, inst);
      inst.displayHost.appendChild(zone);
      inst.focusTarget = zone;
      return;
    }

    inp.classList.remove('ui-file-native-overlay');
    inp.classList.add('ui-native-hidden');

    const card = document.createElement('div');
    card.className = 'ui-file-card';

    if (f.type && f.type.startsWith('image/')) {
      inst.objectUrl = URL.createObjectURL(f);
      const img = document.createElement('img');
      img.className = 'ui-file-thumb';
      img.alt = f.name;
      img.src = inst.objectUrl;
      card.appendChild(img);
    } else {
      const box = document.createElement('span');
      box.className = 'ui-file-icon-box';
      box.innerHTML = '<i class="fas fa-file-code" aria-hidden="true"></i>';
      card.appendChild(box);
    }

    const meta = document.createElement('div');
    meta.className = 'ui-file-meta';
    const nameEl = document.createElement('div');
    nameEl.className = 'ui-file-name';
    nameEl.textContent = f.name;
    const sizeEl = document.createElement('div');
    sizeEl.className = 'ui-file-size';
    sizeEl.textContent = formatBytes(f.size);
    meta.appendChild(nameEl);
    meta.appendChild(sizeEl);
    card.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'ui-file-actions';
    const changeBtn = document.createElement('label');
    changeBtn.className = 'ui-file-btn';
    changeBtn.setAttribute('for', inp.id);
    changeBtn.tabIndex = 0;
    changeBtn.textContent = 'Ganti';
    changeBtn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        inp.click();
      }
    });

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'ui-file-btn is-danger';
    clearBtn.textContent = 'Hapus';
    clearBtn.addEventListener('click', () => {
      inputProtoDesc.set.call(inp, '');
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    });

    actions.appendChild(changeBtn);
    actions.appendChild(clearBtn);
    card.appendChild(actions);
    bindDropEvents(card, inst);
    inst.displayHost.appendChild(card);
    inst.focusTarget = changeBtn;
  }

  function bindDropEvents(el, inst) {
    el.addEventListener('dragenter', (e) => {
      e.preventDefault();
      el.classList.add('is-dragover');
    });
    el.addEventListener('dragover', (e) => {
      e.preventDefault();
      el.classList.add('is-dragover');
    });
    el.addEventListener('dragleave', (e) => {
      if (!el.contains(e.relatedTarget)) el.classList.remove('is-dragover');
    });
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.classList.remove('is-dragover');
      const files = e.dataTransfer && e.dataTransfer.files;
      if (!files || files.length === 0) return;
      try {
        const dt = new DataTransfer();
        dt.items.add(files[0]);
        inst.input.files = dt.files;
        inst.input.dispatchEvent(new Event('change', { bubbles: true }));
      } catch (_) {}
    });
  }

  function enhanceFileInput(inp) {
    if (!(inp instanceof HTMLInputElement) || inp.type !== 'file' || inp.hasAttribute('data-native-control')) return;
    if (inp.style.display === 'none' || inp.hidden || inp.classList.contains('hidden')) return;
    if (fileInstances.has(inp)) {
      renderFileState(fileInstances.get(inp));
      return;
    }

    if (!inp.id) inp.id = nextId('ui_file');
    const wrap = document.createElement('div');
    wrap.className = 'ui-file-wrap';
    const parent = inp.parentNode;
    if (!parent) return;
    parent.insertBefore(wrap, inp);
    wrap.appendChild(inp);
    inp.tabIndex = -1;
    inp.setAttribute('aria-hidden', 'true');

    const displayHost = document.createElement('div');
    wrap.appendChild(displayHost);

    const inst = { input: inp, wrap, displayHost, objectUrl: '', focusTarget: null };
    inp.addEventListener('change', () => renderFileState(inst));
    hookValueProperty(inp, inputProtoDesc, () => renderFileState(inst));
    attachInvalidRedirect(inp, () => inst.focusTarget, 'Berkas wajib dilampirkan.');

    fileInstances.set(inp, inst);
    renderFileState(inst);
  }

  /* ==================== 5. CUSTOM NUMBER STEPPER ==================== */
  const numberInstances = new Map();

  function stepDecimalPlaces(n) {
    const s = String(n);
    const idx = s.indexOf('.');
    return idx >= 0 ? s.length - idx - 1 : 0;
  }

  function syncNumberButtons(inst) {
    const inp = inst.input;
    const raw = inputProtoDesc.get.call(inp);
    const cur = parseFloat(raw);
    const min = inp.min !== '' ? parseFloat(inp.min) : -Infinity;
    const max = inp.max !== '' ? parseFloat(inp.max) : Infinity;
    const dis = Boolean(inp.disabled || inp.readOnly);
    inst.minusBtn.disabled = dis || (Number.isFinite(cur) && cur <= min);
    inst.plusBtn.disabled = dis || (Number.isFinite(cur) && cur >= max);
  }

  function stepNumberValue(inst, dir) {
    const inp = inst.input;
    const step = parseFloat(inp.step) || 1;
    const min = inp.min !== '' ? parseFloat(inp.min) : -Infinity;
    const max = inp.max !== '' ? parseFloat(inp.max) : Infinity;
    const raw = parseFloat(inputProtoDesc.get.call(inp));
    const base = Number.isFinite(raw) ? raw : (Number.isFinite(min) ? min : 0);
    const prec = Math.max(stepDecimalPlaces(step), stepDecimalPlaces(base));
    let next = Number((base + dir * step).toFixed(prec));
    if (next < min) next = min;
    if (next > max) next = max;
    setNativeValueAndEmit(inp, inputProtoDesc, String(next), true);
    syncNumberButtons(inst);
  }

  function enhanceNumberInput(inp) {
    if (!(inp instanceof HTMLInputElement) || inp.type !== 'number' || inp.hasAttribute('data-native-control')) return;
    if (numberInstances.has(inp)) {
      syncNumberButtons(numberInstances.get(inp));
      return;
    }

    const wrap = document.createElement('div');
    const isCompact = inp.id === 'tpl_grid_gap' || Boolean(inp.closest('.tpl-group, tbody')) || (inp.style.width && parseInt(inp.style.width, 10) <= 80);
    wrap.className = `ui-num-wrap${isCompact ? ' ui-num-compact' : ''}`;
    const parent = inp.parentNode;
    if (!parent) return;

    const minusBtn = document.createElement('button');
    minusBtn.type = 'button';
    minusBtn.className = 'ui-num-btn';
    minusBtn.setAttribute('aria-label', 'Kurangi nilai');
    minusBtn.innerHTML = '<i class="fas fa-minus" aria-hidden="true"></i>';

    const plusBtn = document.createElement('button');
    plusBtn.type = 'button';
    plusBtn.className = 'ui-num-btn';
    plusBtn.setAttribute('aria-label', 'Tambah nilai');
    plusBtn.innerHTML = '<i class="fas fa-plus" aria-hidden="true"></i>';

    parent.insertBefore(wrap, inp);
    wrap.appendChild(minusBtn);
    wrap.appendChild(inp);
    wrap.appendChild(plusBtn);

    inp.classList.add('ui-num-input');
    if (isCompact) {
      inp.style.removeProperty('width');
      inp.style.removeProperty('padding');
      inp.style.removeProperty('border');
      inp.style.removeProperty('border-radius');
    }

    const inst = { input: inp, wrap, minusBtn, plusBtn };
    minusBtn.addEventListener('click', () => stepNumberValue(inst, -1));
    plusBtn.addEventListener('click', () => stepNumberValue(inst, 1));
    inp.addEventListener('input', () => syncNumberButtons(inst));
    inp.addEventListener('change', () => syncNumberButtons(inst));
    hookValueProperty(inp, inputProtoDesc, () => syncNumberButtons(inst));

    numberInstances.set(inp, inst);
    syncNumberButtons(inst);
  }

  /* ==================== 6. CUSTOM SEARCH INPUT ==================== */
  const searchInstances = new Map();

  function syncSearchClear(inst) {
    const val = inputProtoDesc.get.call(inst.input);
    inst.clearBtn.hidden = !val || inst.input.disabled;
  }

  function enhanceSearchInput(inp) {
    if (!(inp instanceof HTMLInputElement) || inp.hasAttribute('data-native-control')) return;
    const isSearch = inp.type === 'search' || inp.classList.contains('table-search');
    if (!isSearch) return;
    if (searchInstances.has(inp)) {
      syncSearchClear(searchInstances.get(inp));
      return;
    }

    const wrap = document.createElement('div');
    wrap.className = `ui-search-wrap${inp.classList.contains('table-search') ? ' ui-search-table' : ''}`;
    const parent = inp.parentNode;
    if (!parent) return;

    const icon = document.createElement('i');
    icon.className = 'fas fa-search ui-search-icon';
    icon.setAttribute('aria-hidden', 'true');

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'ui-search-clear';
    clearBtn.setAttribute('aria-label', 'Bersihkan pencarian');
    clearBtn.hidden = true;
    clearBtn.innerHTML = '<i class="fas fa-times" aria-hidden="true"></i>';

    parent.insertBefore(wrap, inp);
    wrap.appendChild(icon);
    wrap.appendChild(inp);
    wrap.appendChild(clearBtn);
    inp.classList.add('ui-search-input');

    const inst = { input: inp, wrap, clearBtn };
    clearBtn.addEventListener('click', () => {
      setNativeValueAndEmit(inp, inputProtoDesc, '', true);
      syncSearchClear(inst);
      inp.focus({ preventScroll: true });
    });
    inp.addEventListener('input', () => syncSearchClear(inst));
    inp.addEventListener('change', () => syncSearchClear(inst));
    hookValueProperty(inp, inputProtoDesc, () => syncSearchClear(inst));

    searchInstances.set(inp, inst);
    syncSearchClear(inst);
  }

  /* ==================== 7. CUSTOM RANGE SLIDER ==================== */
  const rangeInstances = new Set();

  function syncRangeTrack(inp) {
    const min = inp.min !== '' ? parseFloat(inp.min) : 0;
    const max = inp.max !== '' ? parseFloat(inp.max) : 100;
    const cur = parseFloat(inputProtoDesc.get.call(inp));
    const span = max - min;
    const pct = span > 0 && Number.isFinite(cur)
      ? Math.max(0, Math.min(100, ((cur - min) / span) * 100))
      : 0;
    const pctStr = `${pct.toFixed(1)}%`;
    if (inp.dataset.uiRangePct !== pctStr) {
      inp.dataset.uiRangePct = pctStr;
      inp.style.setProperty('--range-pct', pctStr);
    }
  }

  function enhanceRangeInput(inp) {
    if (!(inp instanceof HTMLInputElement) || inp.type !== 'range' || inp.hasAttribute('data-native-control')) return;
    if (rangeInstances.has(inp)) {
      syncRangeTrack(inp);
      return;
    }
    inp.classList.add('ui-range');
    inp.addEventListener('input', () => syncRangeTrack(inp));
    inp.addEventListener('change', () => syncRangeTrack(inp));
    hookValueProperty(inp, inputProtoDesc, () => syncRangeTrack(inp));
    rangeInstances.add(inp);
    syncRangeTrack(inp);
  }

  /* ==================== 8. CUSTOM COLOR PICKER ==================== */
  const colorInstances = new Map();

  function normalizeHexColor(v) {
    const m = String(v || '').trim().match(/^#?([0-9a-fA-F]{6})$/);
    return m ? `#${m[1].toLowerCase()}` : '#1e3a8a';
  }

  function hexToRgb(hex) {
    const h = normalizeHexColor(hex).slice(1);
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16)
    };
  }

  function rgbToHsv(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    let h = 0;
    const s = max === 0 ? 0 : d / max;
    const v = max;
    if (d !== 0) {
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
      else if (max === g) h = ((b - r) / d + 2) * 60;
      else h = ((r - g) / d + 4) * 60;
    }
    return { h, s, v };
  }

  function hsvToHex(h, s, v) {
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; }
    else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; }
    else { r = c; b = x; }
    const toHex = (n) => Math.round((n + m) * 255).toString(16).padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  }

  function syncColorTrigger(inst) {
    const hex = normalizeHexColor(inputProtoDesc.get.call(inst.input));
    inst.swatch.style.backgroundColor = hex;
    inst.hexLabel.textContent = hex.toUpperCase();
    inst.trigger.disabled = Boolean(inst.input.disabled);
  }

  function enhanceColorInput(inp) {
    if (!(inp instanceof HTMLInputElement) || inp.type !== 'color' || inp.hasAttribute('data-native-control')) return;
    if (colorInstances.has(inp)) {
      syncColorTrigger(colorInstances.get(inp));
      return;
    }

    const wrap = document.createElement('div');
    wrap.className = 'ui-color-wrap';
    const parent = inp.parentNode;
    if (!parent) return;
    parent.insertBefore(wrap, inp);
    wrap.appendChild(inp);
    inp.classList.add('ui-native-hidden');
    inp.tabIndex = -1;
    inp.setAttribute('aria-hidden', 'true');

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'ui-color-trigger';
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', 'false');
    if (inp.getAttribute('aria-label')) trigger.setAttribute('aria-label', inp.getAttribute('aria-label'));

    const swatch = document.createElement('span');
    swatch.className = 'ui-color-swatch';
    const hexLabel = document.createElement('span');
    trigger.appendChild(swatch);
    trigger.appendChild(hexLabel);
    wrap.appendChild(trigger);

    const popover = document.createElement('div');
    popover.className = 'ui-popover ui-color-popover';
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', 'Pilih warna');
    popover.hidden = true;

    const inst = { input: inp, wrap, trigger, swatch, hexLabel, popover, hsv: { h: 220, s: 0.78, v: 0.54 } };

    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openColorPopover(inst);
    });

    inp.addEventListener('change', () => syncColorTrigger(inst));
    inp.addEventListener('input', () => syncColorTrigger(inst));
    hookValueProperty(inp, inputProtoDesc, () => syncColorTrigger(inst));

    colorInstances.set(inp, inst);
    syncColorTrigger(inst);
  }

  function openColorPopover(inst) {
    if (inst.input.disabled) return;
    if (activePopoverEl === inst.popover) {
      closeActive(true);
      return;
    }

    const curHex = normalizeHexColor(inputProtoDesc.get.call(inst.input));
    const rgb = hexToRgb(curHex);
    inst.hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
    inst.popover.innerHTML = '';

    const svWrap = document.createElement('div');
    svWrap.className = 'ui-cp-sv-wrap';
    const canvas = document.createElement('canvas');
    canvas.className = 'ui-cp-canvas';
    canvas.width = 210;
    canvas.height = 120;
    const cursor = document.createElement('span');
    cursor.className = 'ui-cp-cursor';
    svWrap.appendChild(canvas);
    svWrap.appendChild(cursor);

    const hueSlider = document.createElement('input');
    hueSlider.type = 'range';
    hueSlider.min = '0';
    hueSlider.max = '360';
    hueSlider.value = String(Math.round(inst.hsv.h));
    hueSlider.className = 'ui-cp-hue';
    hueSlider.setAttribute('aria-label', 'Pilih corak warna');
    hueSlider.setAttribute('data-native-control', '1');

    const swatches = document.createElement('div');
    swatches.className = 'ui-cp-swatches';

    const hexRow = document.createElement('div');
    hexRow.className = 'ui-cp-hex-row';
    const preview = document.createElement('span');
    preview.className = 'ui-cp-preview';
    const hexInput = document.createElement('input');
    hexInput.type = 'text';
    hexInput.className = 'ui-cp-hex-input';
    hexInput.maxLength = 7;
    hexInput.setAttribute('aria-label', 'Kode hex warna');
    hexRow.appendChild(preview);
    hexRow.appendChild(hexInput);

    inst.popover.appendChild(svWrap);
    inst.popover.appendChild(hueSlider);
    inst.popover.appendChild(swatches);
    inst.popover.appendChild(hexRow);

    const ctx = canvas.getContext('2d');
    const drawSv = () => {
      const pure = hsvToHex(inst.hsv.h, 1, 1);
      ctx.fillStyle = pure;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const wg = ctx.createLinearGradient(0, 0, canvas.width, 0);
      wg.addColorStop(0, 'rgba(255,255,255,1)');
      wg.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = wg;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const bg = ctx.createLinearGradient(0, 0, 0, canvas.height);
      bg.addColorStop(0, 'rgba(0,0,0,0)');
      bg.addColorStop(1, 'rgba(0,0,0,1)');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      cursor.style.left = `${(inst.hsv.s * 100).toFixed(1)}%`;
      cursor.style.top = `${((1 - inst.hsv.v) * 100).toFixed(1)}%`;
    };

    const updateUI = (hex, emit) => {
      const norm = normalizeHexColor(hex);
      preview.style.backgroundColor = norm;
      hexInput.value = norm.toUpperCase();
      swatches.querySelectorAll('.ui-cp-dot').forEach((d) => d.classList.toggle('is-active', d.dataset.hex === norm));
      drawSv();
      if (emit) {
        setNativeValueAndEmit(inst.input, inputProtoDesc, norm, true);
        syncColorTrigger(inst);
      }
    };

    COLOR_PRESETS.forEach((pHex) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'ui-cp-dot';
      dot.dataset.hex = pHex;
      dot.style.backgroundColor = pHex;
      dot.setAttribute('aria-label', `Warna ${pHex.toUpperCase()}`);
      dot.addEventListener('click', () => {
        const pr = hexToRgb(pHex);
        inst.hsv = rgbToHsv(pr.r, pr.g, pr.b);
        hueSlider.value = String(Math.round(inst.hsv.h));
        updateUI(pHex, true);
      });
      swatches.appendChild(dot);
    });

    const handleSvPointer = (ev) => {
      const r = svWrap.getBoundingClientRect();
      if (!r.width || !r.height) return;
      inst.hsv.s = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
      inst.hsv.v = Math.max(0, Math.min(1, 1 - (ev.clientY - r.top) / r.height));
      updateUI(hsvToHex(inst.hsv.h, inst.hsv.s, inst.hsv.v), true);
    };

    let dragging = false;
    svWrap.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      dragging = true;
      if (svWrap.setPointerCapture) svWrap.setPointerCapture(e.pointerId);
      handleSvPointer(e);
    });
    svWrap.addEventListener('pointermove', (e) => {
      if (dragging) handleSvPointer(e);
    });
    svWrap.addEventListener('pointerup', () => { dragging = false; });
    svWrap.addEventListener('pointercancel', () => { dragging = false; });

    hueSlider.addEventListener('input', () => {
      inst.hsv.h = Number(hueSlider.value) || 0;
      updateUI(hsvToHex(inst.hsv.h, inst.hsv.s, inst.hsv.v), true);
    });

    hexInput.addEventListener('input', () => {
      const m = hexInput.value.trim().match(/^#?([0-9a-fA-F]{6})$/);
      if (m) {
        const hex = `#${m[1].toLowerCase()}`;
        const pr = hexToRgb(hex);
        inst.hsv = rgbToHsv(pr.r, pr.g, pr.b);
        hueSlider.value = String(Math.round(inst.hsv.h));
        updateUI(hex, true);
      }
    });

    updateUI(curHex, false);

    const host = getHost(inst.input);
    host.appendChild(inst.popover);
    inst.popover.hidden = false;
    positionFixedPopover(inst.popover, inst.trigger, { fixedWidth: true, alignRight: true, minWidth: 236, estHeight: 270 });
    inst.trigger.setAttribute('aria-expanded', 'true');

    registerActive(inst.popover, inst.wrap, (returnFocus) => {
      inst.trigger.setAttribute('aria-expanded', 'false');
      tutupPopover(inst.popover, true);
      clearActiveIf(inst.popover);
      if (returnFocus && inst.trigger.isConnected && !inst.trigger.disabled) {
        inst.trigger.focus({ preventScroll: true });
      }
    });

    requestAnimationFrame(() => {
      if (activePopoverEl === inst.popover) inst.popover.classList.add('is-open');
    });
  }

  /* ==================== 9. CHECKBOXES & SWITCHES ==================== */
  function enhanceCheckbox(inp) {
    if (!(inp instanceof HTMLInputElement) || inp.type !== 'checkbox' || inp.hasAttribute('data-native-control')) return;
    if (inp.classList.contains('ui-switch') || inp.classList.contains('ui-check')) return;
    const isSwitch = inp.hasAttribute('data-ui-switch') ||
      /^(syncAutoCheck|bqCutLines|bqShowKelas|sync_auto_sync|tpl_)/.test(inp.id || '');
    if (isSwitch) {
      inp.classList.add('ui-switch');
      inp.setAttribute('role', 'switch');
      inp.style.removeProperty('width');
      inp.style.removeProperty('height');
    } else {
      inp.classList.add('ui-check');
    }
  }

  /* ==================== 10. CUSTOM TOOLTIP ==================== */
  let tooltipEl = null;
  let tooltipTarget = null;
  let tooltipBound = false;

  function ensureTooltipEl() {
    if (!tooltipEl) {
      tooltipEl = document.createElement('div');
      tooltipEl.className = 'ui-tooltip';
      tooltipEl.setAttribute('role', 'tooltip');
    }
    return tooltipEl;
  }

  function hideTooltip() {
    tooltipTarget = null;
    if (!tooltipEl) return;
    tooltipEl.classList.remove('is-visible');
    if (tooltipEl.parentNode) tooltipEl.remove();
  }

  function showTooltipFor(el) {
    if (!el || el.disabled) return;
    const text = el.getAttribute('data-ui-tooltip');
    if (!text) return;
    const tip = ensureTooltipEl();
    tip.textContent = text;
    const host = getHost(el);
    host.appendChild(tip);
    const rect = el.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = rect.left + rect.width / 2 - tipRect.width / 2;
    if (left < 8) left = 8;
    if (left + tipRect.width > vw - 8) left = Math.max(8, vw - tipRect.width - 8);
    let top = rect.top - tipRect.height - 8;
    if (top < 8) top = Math.min(vh - tipRect.height - 8, rect.bottom + 8);
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
    tooltipTarget = el;
    requestAnimationFrame(() => {
      if (tooltipTarget === el) tip.classList.add('is-visible');
    });
  }

  function bindTooltipGlobals() {
    if (tooltipBound) return;
    tooltipBound = true;
    const canHover = window.matchMedia && window.matchMedia('(hover: hover)').matches;
    if (canHover) {
      document.addEventListener('pointerover', (e) => {
        if (e.pointerType && e.pointerType !== 'mouse') return;
        const target = e.target && e.target.closest ? e.target.closest('[data-ui-tooltip]') : null;
        if (!target) return;
        if (target !== tooltipTarget) showTooltipFor(target);
      });
      document.addEventListener('pointerout', (e) => {
        if (!tooltipTarget) return;
        const rel = e.relatedTarget;
        if (!rel || !tooltipTarget.contains(rel)) hideTooltip();
      });
    }
    document.addEventListener('focusin', (e) => {
      const target = e.target && e.target.closest ? e.target.closest('[data-ui-tooltip]') : null;
      if (target && target.matches(':focus-visible')) showTooltipFor(target);
    });
    document.addEventListener('focusout', () => hideTooltip());
    document.addEventListener('pointerdown', () => hideTooltip());
    document.addEventListener('scroll', () => hideTooltip(), true);
  }

  function convertOneTitle(el) {
    if (!el || el.tagName === 'IFRAME' || el.hasAttribute('data-native-control')) return;
    const t = (el.getAttribute('title') || '').trim();
    el.removeAttribute('title');
    if (!t) return;
    el.setAttribute('data-ui-tooltip', t);
    if (!el.getAttribute('aria-label') && !el.textContent.trim()) {
      el.setAttribute('aria-label', t);
    }
  }

  function convertTitles(root) {
    const scope = root && root.querySelectorAll ? root : document;
    if (scope instanceof Element && scope.hasAttribute('title')) {
      convertOneTitle(scope);
    }
    scope.querySelectorAll('[title]').forEach(convertOneTitle);
  }

  /* ==================== 11. CUSTOM CONFIRM ==================== */
  function confirmDialog(opts) {
    const cfg = typeof opts === 'string' ? { title: 'Konfirmasi', text: opts } : (opts || {});
    if (typeof window.Swal !== 'undefined' && typeof window.Swal.fire === 'function') {
      return window.Swal.fire({
        title: cfg.title || 'Konfirmasi',
        text: cfg.html ? undefined : (cfg.text || ''),
        html: cfg.html || undefined,
        icon: cfg.icon || 'warning',
        showCancelButton: true,
        reverseButtons: true,
        confirmButtonColor: cfg.confirmButtonColor || undefined,
        confirmButtonText: cfg.confirmButtonText || 'Ya, Lanjutkan',
        cancelButtonText: cfg.cancelButtonText || 'Batal',
        preConfirm: typeof cfg.preConfirm === 'function' ? cfg.preConfirm : undefined
      });
    }

    return new Promise((resolve) => {
      const backdrop = document.createElement('div');
      backdrop.className = 'ui-confirm-backdrop';
      const card = document.createElement('div');
      card.className = 'ui-confirm-card';
      card.setAttribute('role', 'alertdialog');
      card.setAttribute('aria-modal', 'true');

      const title = document.createElement('div');
      title.className = 'ui-confirm-title';
      title.textContent = cfg.title || 'Konfirmasi';

      const body = document.createElement('div');
      body.className = 'ui-confirm-body';
      if (cfg.html) body.innerHTML = cfg.html;
      else body.textContent = cfg.text || 'Lanjutkan tindakan ini?';

      const actions = document.createElement('div');
      actions.className = 'ui-confirm-actions';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn-secondary btn-outline btn-sm';
      cancelBtn.textContent = cfg.cancelButtonText || 'Batal';
      const okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.className = 'btn btn-primary btn-sm';
      okBtn.textContent = cfg.confirmButtonText || 'Ya, Lanjutkan';

      actions.appendChild(cancelBtn);
      actions.appendChild(okBtn);
      card.appendChild(title);
      card.appendChild(body);
      card.appendChild(actions);
      backdrop.appendChild(card);

      const finish = (confirmed) => {
        const val = confirmed && typeof cfg.preConfirm === 'function' ? cfg.preConfirm() : undefined;
        backdrop.remove();
        document.removeEventListener('keydown', onKey);
        resolve({ isConfirmed: Boolean(confirmed), value: val });
      };
      const onKey = (e) => {
        if (e.key === 'Escape') finish(false);
      };
      document.addEventListener('keydown', onKey);
      cancelBtn.addEventListener('click', () => finish(false));
      okBtn.addEventListener('click', () => finish(true));
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) finish(false);
      });
      document.body.appendChild(backdrop);
      okBtn.focus();
    });
  }

  function enhanceInputEl(inp) {
    if (inp.type === 'date') enhanceDateInput(inp);
    else if (inp.type === 'time') enhanceTimeInput(inp);
    else if (inp.type === 'file') enhanceFileInput(inp);
    else if (inp.type === 'number') enhanceNumberInput(inp);
    else if (inp.type === 'range') enhanceRangeInput(inp);
    else if (inp.type === 'color') enhanceColorInput(inp);
    else if (inp.type === 'checkbox') enhanceCheckbox(inp);
    else if (inp.type === 'password') enhancePasswordInput(inp);
    else if (inp.type === 'search' || inp.classList.contains('table-search')) enhanceSearchInput(inp);
  }

  /* ==================== PUBLIC ENTRYPOINTS ==================== */
  function enhanceAll(root) {
    bindGlobalEvents();
    bindTooltipGlobals();
    if (selectInstances.size > 40) pruneDetachedSelects();
    const scope = root && root.querySelectorAll ? root : document;
    if (scope instanceof Element && scope !== document.body) {
      if (scope.tagName === 'SELECT') enhanceSelect(scope);
      else if (scope.tagName === 'INPUT') enhanceInputEl(scope);
    }
    scope.querySelectorAll('select').forEach(enhanceSelect);
    scope.querySelectorAll('input').forEach(enhanceInputEl);
    convertTitles(scope);
  }

  function syncAll(root) {
    const scope = root && root.querySelectorAll ? root : document;
    for (const [sel, inst] of selectInstances.entries()) {
      if (!sel.isConnected) {
        if (inst.observer) inst.observer.disconnect();
        selectInstances.delete(sel);
        continue;
      }
      if (scope === document || scope.contains(sel)) syncSelectTrigger(inst);
    }
    for (const [inp, inst] of dateInstances.entries()) {
      if (!inp.isConnected) { dateInstances.delete(inp); continue; }
      if (scope === document || scope.contains(inp)) syncDateTrigger(inst);
    }
    for (const [inp, inst] of timeInstances.entries()) {
      if (!inp.isConnected) { timeInstances.delete(inp); continue; }
      if (scope === document || scope.contains(inp)) syncTimeTrigger(inst);
    }
    for (const [inp, inst] of fileInstances.entries()) {
      if (!inp.isConnected) { revokeFilePreview(inst); fileInstances.delete(inp); continue; }
      if (scope === document || scope.contains(inp)) renderFileState(inst);
    }
    for (const [inp, inst] of numberInstances.entries()) {
      if (!inp.isConnected) { numberInstances.delete(inp); continue; }
      if (scope === document || scope.contains(inp)) syncNumberButtons(inst);
    }
    for (const [inp, inst] of searchInstances.entries()) {
      if (!inp.isConnected) { searchInstances.delete(inp); continue; }
      if (scope === document || scope.contains(inp)) syncSearchClear(inst);
    }
    for (const inp of rangeInstances.values()) {
      if (!inp.isConnected) { rangeInstances.delete(inp); continue; }
      if (scope === document || scope.contains(inp)) syncRangeTrack(inp);
    }
    for (const [inp, inst] of colorInstances.entries()) {
      if (!inp.isConnected) { colorInstances.delete(inp); continue; }
      if (scope === document || scope.contains(inp)) syncColorTrigger(inst);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => enhanceAll(document));
  } else {
    enhanceAll(document);
  }

  window.PPMControls = {
    enhanceAll,
    syncAll,
    select: {
      enhance: enhanceSelect,
      enhanceAll: (r) => (r || document).querySelectorAll('select').forEach(enhanceSelect),
      syncAll: (r) => syncAll(r),
      closeAll: () => closeActive(false)
    },
    date: { enhance: enhanceDateInput, format: formatDisplayDateId },
    time: { enhance: enhanceTimeInput },
    file: { enhance: enhanceFileInput },
    number: { enhance: enhanceNumberInput },
    search: { enhance: enhanceSearchInput },
    range: { enhance: enhanceRangeInput, sync: syncRangeTrack },
    color: { enhance: enhanceColorInput },
    tooltip: { convertTitles, hide: hideTooltip },
    confirm: confirmDialog,
    clearValidation
  };
})();
