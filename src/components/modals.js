// Reusable Modals, Popovers, Context Menu & Dialogs for Frieren Manager

import { invoke, listen } from '../api.js';
import { icon, arcaneRingSvg } from '../icons.js';
import { t } from '../i18n.js';
import { state, notify, escapeHtml, normalizeCropRegion, normalizeWindowMode, resolveTargetSafe } from '../state.js';
import { showToast, syncAllSliders, syncSliderFill, closeCustomSelect } from '../motion.js';

let activeOutsideClick = null;
let activeModalCleanup = null;

export function closePopover() {
  closeCustomSelect();
  const host = document.getElementById('popover-host');
  if (host) host.innerHTML = '';
  if (activeOutsideClick) {
    document.removeEventListener('pointerdown', activeOutsideClick, true);
    activeOutsideClick = null;
  }
}

export function closeContextMenu() {
  const host = document.getElementById('context-menu-host');
  if (host) host.innerHTML = '';
}

export function closeModal() {
  closeCustomSelect();
  if (activeModalCleanup) {
    try { activeModalCleanup(); } catch {}
    activeModalCleanup = null;
  }
  const host = document.getElementById('modal-host');
  if (host) host.innerHTML = '';
}

export function closeDrawer() {
  closeCustomSelect();
  const host = document.getElementById('drawer-host');
  if (host) host.innerHTML = '';
}

export function closeAllOverlays() {
  closeCustomSelect();
  closeContextMenu();
  closePopover();
  closeModal();
  closeDrawer();
}

export function openModal({ title, iconName = 'sparkles', bodyHtml, footerHtml = '', large = false, onMount }) {
  closePopover();
  closeContextMenu();
  const host = document.getElementById('modal-host');
  if (!host) return;

  host.innerHTML = `
    <div class="modal-backdrop" id="active-modal-backdrop" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
      <div class="modal-card ${large ? 'modal-lg' : ''}">
        <div class="modal-head">
          <h3>${icon(iconName, 18)} <span>${escapeHtml(title)}</span></h3>
          <button type="button" class="win-btn" id="modal-close-x" aria-label="${escapeHtml(t('common.close'))}">
            ${icon('x', 16)}
          </button>
        </div>
        <div class="modal-body">${bodyHtml}</div>
        ${footerHtml ? `<div class="modal-foot">${footerHtml}</div>` : ''}
      </div>
    </div>
  `;

  const backdrop = document.getElementById('active-modal-backdrop');
  backdrop.addEventListener('pointerdown', (e) => {
    if (e.target === backdrop) closeModal();
  });
  document.getElementById('modal-close-x')?.addEventListener('click', closeModal);
  syncAllSliders(host);
  if (onMount) onMount(host);
}

export function openPopover(anchorEl, html, onMount) {
  closeContextMenu();
  const host = document.getElementById('popover-host');
  if (!host || !anchorEl) return;

  // Toggle if same anchor clicked again
  if (host.dataset.anchorId && host.dataset.anchorId === anchorEl.id && host.children.length) {
    closePopover();
    host.dataset.anchorId = '';
    return;
  }
  closePopover();
  host.dataset.anchorId = anchorEl.id || '';

  const rect = anchorEl.getBoundingClientRect();
  host.innerHTML = `<div class="popover-panel" id="active-popover">${html}</div>`;
  const panel = document.getElementById('active-popover');

  const pRect = panel.getBoundingClientRect();
  let left = rect.left;
  let top = rect.bottom + 8;
  if (left + pRect.width > window.innerWidth - 14) {
    left = Math.max(12, window.innerWidth - pRect.width - 14);
  }
  if (top + pRect.height > window.innerHeight - 14) {
    top = Math.max(12, rect.top - pRect.height - 8);
  }
  panel.style.left = `${left}px`;
  panel.style.top = `${top}px`;

  syncAllSliders(panel);
  if (onMount) onMount(panel);

  setTimeout(() => {
    activeOutsideClick = (e) => {
      if (e.target?.closest?.('#lb-select-menu')) return;
      if (!panel.contains(e.target) && !anchorEl.contains(e.target)) {
        closePopover();
        host.dataset.anchorId = '';
      }
    };
    document.addEventListener('pointerdown', activeOutsideClick, true);
  }, 0);
}

export function openContextMenu(clientX, clientY, items) {
  closeContextMenu();
  closePopover();
  const host = document.getElementById('context-menu-host');
  if (!host) return;

  const html = items
    .map((item, idx) =>
      item.sep
        ? `<div class="ctx-sep"></div>`
        : `<button type="button" class="ctx-item ${item.danger ? 'danger' : ''}" data-ctx-idx="${idx}">
            ${icon(item.icon || 'chevron-right', 14)}
            <span>${escapeHtml(item.label)}</span>
          </button>`
    )
    .join('');

  host.innerHTML = `<div class="context-menu" id="active-ctx-menu" role="menu">${html}</div>`;
  const menu = document.getElementById('active-ctx-menu');
  const rect = menu.getBoundingClientRect();
  const left = Math.min(clientX, window.innerWidth - rect.width - 10);
  const top = Math.min(clientY, window.innerHeight - rect.height - 10);
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, top)}px`;

  menu.querySelectorAll('[data-ctx-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = items[Number(btn.dataset.ctxIdx)];
      closeContextMenu();
      item?.onClick?.();
    });
  });

  const dismiss = (e) => {
    if (!menu.contains(e.target)) {
      closeContextMenu();
      document.removeEventListener('pointerdown', dismiss, true);
    }
  };
  setTimeout(() => document.addEventListener('pointerdown', dismiss, true), 0);
}

export function openConfirm({ title, message, danger = true, onConfirm }) {
  openModal({
    title,
    iconName: danger ? 'alert' : 'info',
    bodyHtml: `<p style="margin:0;color:var(--text-secondary);line-height:1.6;">${escapeHtml(message)}</p>`,
    footerHtml: `
      <button type="button" class="btn btn-ghost" id="confirm-cancel">${escapeHtml(t('common.cancel'))}</button>
      <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="confirm-ok">${escapeHtml(t('common.confirm'))}</button>
    `,
    onMount: (host) => {
      host.querySelector('#confirm-cancel')?.addEventListener('click', closeModal);
      host.querySelector('#confirm-ok')?.addEventListener('click', async () => {
        closeModal();
        await onConfirm?.();
      });
    },
  });
}

function previewBulkCookies(rawText) {
  const text = String(rawText || '').replace(/[\uFEFF\u200B-\u200D\u2060\u00A0]/g, '');
  const trimmed = text.trim();
  if (!trimmed) return { count: 0, duplicates: 0 };

  const seen = new Set();
  let duplicates = 0;
  const push = (val) => {
    const clean = String(val || '')
      .split(/[;"'`,}\]\u201C\u201D\s]/)[0]
      .trim();
    if (!clean) return;
    if (seen.has(clean)) duplicates += 1;
    else seen.add(clean);
  };

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const walk = (v) => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === 'object') {
          if (String(v.name || '').trim().toLowerCase() === '.roblosecurity' && typeof v.value === 'string') {
            push(v.value);
            return;
          }
          if (typeof v['.ROBLOSECURITY'] === 'string') push(v['.ROBLOSECURITY']);
          Object.values(v).forEach((child) => {
            if (child && typeof child === 'object') walk(child);
          });
        }
      };
      walk(parsed);
      if (seen.size > 0) return { count: seen.size, duplicates };
    } catch {}
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const matches = [...line.matchAll(/_\|WARNING:/g)];
    if (matches.length > 1) {
      for (let i = 0; i < matches.length; i += 1) {
        const start = matches[i].index;
        const end = i + 1 < matches.length ? matches[i + 1].index : line.length;
        push(line.slice(start, end));
      }
    } else if (matches.length === 1) {
      push(line.slice(matches[0].index));
    } else {
      const m = line.match(/\.roblosecurity\s*=\s*([^\s;"']+)/i);
      if (m) push(m[1]);
      else push(line);
    }
  }
  return { count: seen.size, duplicates };
}

// ---------- Add Account Modal (4 Tabs: Browser Login, Quick Code/QR, Cookie, Bulk Import) ----------
export function openAddAccountModal({ initialMode = 'browser', onSuccess } = {}) {
  const validModes = new Set(['browser', 'quick', 'single', 'bulk']);
  let mode = validModes.has(initialMode) ? initialMode : 'browser';
  let quickSession = null; // { code, privateKey, qrDataUrl, expirationTime, confirmUrl }
  let quickPollTimer = null;
  let quickCountdownTimer = null;
  let pollInFlight = false;
  let browserActive = false;
  let unlistenBrowser = null;
  let unlistenBulkProgress = null;
  let closed = false;

  const stopQuickTimers = (cancelRemote = false) => {
    clearInterval(quickPollTimer);
    clearInterval(quickCountdownTimer);
    quickPollTimer = null;
    quickCountdownTimer = null;
    pollInFlight = false;
    if (cancelRemote && quickSession) {
      const { code, privateKey } = quickSession;
      quickSession = null;
      invoke('auth_quick_login_cancel', { code, privateKey }).catch(() => {});
    }
  };

  const cleanupAll = () => {
    closed = true;
    stopQuickTimers(true);
    if (unlistenBrowser) {
      try { unlistenBrowser(); } catch {}
      unlistenBrowser = null;
    }
    if (unlistenBulkProgress) {
      try { unlistenBulkProgress(); } catch {}
      unlistenBulkProgress = null;
    }
    if (browserActive) {
      browserActive = false;
      invoke('auth_browser_login_cancel').catch(() => {});
    }
  };

  const formatSpacedCode = (code) => {
    const clean = String(code || '').replace(/\s+/g, '');
    if (clean.length === 6) return `${clean.slice(0, 3).split('').join(' ')} - ${clean.slice(3).split('').join(' ')}`;
    return clean.split('').join(' ');
  };

  const bodyHtml = `
    <div class="segmented" style="align-self:flex-start;flex-wrap:wrap;">
      <button type="button" class="seg-btn active" data-add-mode="browser">
        ${icon('monitor', 14)} ${escapeHtml(t('modals.tabBrowser'))}
      </button>
      <button type="button" class="seg-btn" data-add-mode="quick">
        ${icon('qr', 14)} ${escapeHtml(t('modals.tabQuick'))}
      </button>
      <button type="button" class="seg-btn" data-add-mode="single">
        ${icon('cookie', 14)} ${escapeHtml(t('modals.tabSingle'))}
      </button>
      <button type="button" class="seg-btn" data-add-mode="bulk">
        ${icon('upload', 14)} ${escapeHtml(t('modals.tabBulk'))}
      </button>
    </div>

    <!-- Tab 1: Browser Login -->
    <div id="add-browser-pane" class="browser-login-box">
      <div style="width:46px;height:46px;border-radius:14px;background:var(--accent-soft);border:1px solid var(--accent-border);color:var(--accent);display:grid;place-items:center;">
        ${icon('monitor', 22)}
      </div>
      <div style="font-weight:700;font-size:14.5px;">${escapeHtml(t('modals.browserLoginTitle'))}</div>
      <p style="margin:0;font-size:12.5px;color:var(--text-secondary);max-width:440px;line-height:1.5;">
        ${escapeHtml(t('modals.browserLoginDesc'))}
      </p>
      <div id="browser-login-status-row" class="hidden" style="display:flex;align-items:center;gap:8px;color:var(--accent);font-size:12.5px;font-weight:600;">
        <span class="spin-icon" style="display:inline-flex;">${icon('loader', 16)}</span>
        <span id="browser-login-status-text">${escapeHtml(t('modals.browserLoginWaiting'))}</span>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:4px;">
        <button type="button" class="btn btn-primary" id="btn-browser-login-start">
          ${icon('external-link', 15)} <span>${escapeHtml(t('modals.browserLoginStart'))}</span>
        </button>
        <button type="button" class="btn btn-danger hidden" id="btn-browser-login-cancel">
          ${icon('x', 15)} <span>${escapeHtml(t('modals.browserLoginCancel'))}</span>
        </button>
      </div>
    </div>

    <!-- Tab 2: Quick Login Code & QR -->
    <div id="add-quick-pane" class="quick-code-box hidden">
      <div style="font-weight:700;font-size:14px;">${escapeHtml(t('modals.quickLoginTitle'))}</div>
      <p style="margin:0;font-size:12px;color:var(--text-secondary);max-width:430px;">${escapeHtml(t('modals.quickLoginDesc'))}</p>
      <div id="quick-code-digits" class="quick-code-digits">--- - ---</div>
      <div class="quick-qr-wrap" id="quick-qr-wrap">
        <span class="spin-icon" style="color:#0F172A;">${icon('loader', 24)}</span>
      </div>
      <div id="quick-status-row" style="display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--text-secondary);">
        <span id="quick-status-text">${escapeHtml(t('modals.quickLoginWaiting'))}</span>
        <span class="badge mono" id="quick-countdown">05:00</span>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;">
        <button type="button" class="btn btn-sm btn-gold" id="btn-quick-copy">${icon('copy', 14)} ${escapeHtml(t('modals.quickLoginCopyCode'))}</button>
        <button type="button" class="btn btn-sm btn-soft" id="btn-quick-open-url">${icon('external-link', 14)} ${escapeHtml(t('modals.quickLoginOpenConfirm'))}</button>
        <button type="button" class="btn btn-sm btn-ghost" id="btn-quick-regen">${icon('refresh', 14)} ${escapeHtml(t('modals.quickLoginRegenerate'))}</button>
      </div>
    </div>

    <!-- Tab 3: Single Cookie -->
    <div id="add-single-pane" class="hidden" style="display:flex;flex-direction:column;gap:12px;">
      <div class="form-group">
        <label class="form-label" for="add-cookie-input">${escapeHtml(t('modals.cookieLabel'))}</label>
        <textarea id="add-cookie-input" class="textarea mono" rows="3" placeholder="${escapeHtml(t('modals.cookiePlaceholder'))}"></textarea>
        <div id="single-multi-hint" class="single-multi-hint hidden">
          <span id="single-multi-hint-text"></span>
          <button type="button" class="btn btn-xs btn-soft" id="btn-move-to-bulk">${icon('upload', 12)} ${escapeHtml(t('modals.moveToBulkBtn'))}</button>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm btn-soft" id="btn-validate-cookie">
            ${icon('shield-check', 14)} ${escapeHtml(t('modals.validateBtn'))}
          </button>
          <span id="cookie-validate-result" style="font-size:12px;color:var(--text-secondary);"></span>
        </div>
      </div>
      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label" for="add-place-input">${escapeHtml(t('modals.placeLabel'))}</label>
          <input id="add-place-input" class="input mono" placeholder="2753915549" />
        </div>
        <div class="form-group">
          <label class="form-label" for="add-note-input">${escapeHtml(t('modals.noteLabel'))}</label>
          <input id="add-note-input" class="input" placeholder="${escapeHtml(t('modals.notePlaceholder'))}" />
        </div>
      </div>
    </div>

    <!-- Tab 4: Bulk Cookie Import -->
    <div id="add-bulk-pane" class="hidden" style="display:flex;flex-direction:column;gap:12px;">
      <div class="form-group">
        <div class="bulk-tools-row">
          <label class="form-label" for="bulk-cookies-input" style="margin:0;">${escapeHtml(t('modals.bulkLabel'))}</label>
          <span class="badge mono" id="bulk-detected-badge">0 cookie</span>
        </div>
        <div class="bulk-tools-actions">
          <input type="file" id="bulk-file-input" accept=".txt,.csv,.json,.log" class="hidden" />
          <button type="button" class="btn btn-xs btn-soft" id="btn-bulk-load-file">
            ${icon('upload', 12)} <span>${escapeHtml(t('modals.bulkLoadFile'))}</span>
          </button>
          <button type="button" class="btn btn-xs btn-ghost" id="btn-bulk-paste">
            ${icon('copy', 12)} <span>${escapeHtml(t('modals.bulkPasteBtn'))}</span>
          </button>
          <button type="button" class="btn btn-xs btn-ghost" id="btn-bulk-clear">
            ${icon('trash', 12)} <span>${escapeHtml(t('modals.bulkClearBtn'))}</span>
          </button>
        </div>
        <textarea id="bulk-cookies-input" class="textarea mono" rows="6" placeholder="${escapeHtml(t('modals.bulkPlaceholder'))}"></textarea>
        <div style="font-size:11.5px;color:var(--text-muted);line-height:1.45;">
          ${escapeHtml(t('modals.bulkFormatHint'))}
        </div>
      </div>
      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label" for="bulk-place-input">${escapeHtml(t('modals.placeLabel'))}</label>
          <input id="bulk-place-input" class="input mono" placeholder="2753915549" />
        </div>
        <div class="form-group">
          <label class="form-label" for="bulk-note-input">${escapeHtml(t('modals.noteLabel'))}</label>
          <input id="bulk-note-input" class="input" placeholder="${escapeHtml(t('modals.notePlaceholder'))}" />
        </div>
      </div>
      <div id="bulk-progress-box" class="bulk-progress-box hidden">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;">
          <span id="bulk-progress-text" style="font-weight:600;color:var(--accent);"></span>
          <span id="bulk-progress-count" class="mono" style="color:var(--text-secondary);"></span>
        </div>
        <div class="bulk-progress-track"><div class="bulk-progress-fill" id="bulk-progress-fill" style="width:0%"></div></div>
      </div>
      <div id="bulk-result-box" class="bulk-result-box hidden"></div>
    </div>

    <div class="safety-banner">
      <span style="color:var(--gold);flex-shrink:0;margin-top:2px;">${icon('lock', 16)}</span>
      <div>
        <div style="font-weight:600;margin-bottom:2px;">${escapeHtml(t('modals.safetyTitle'))}</div>
        <div style="color:var(--text-secondary);line-height:1.45;">${escapeHtml(t('modals.safetyText'))}</div>
      </div>
    </div>
  `;

  openModal({
    title: t('modals.addTitle'),
    iconName: 'plus',
    bodyHtml,
    footerHtml: `
      <button type="button" class="btn btn-ghost" id="add-acc-cancel">${escapeHtml(t('common.cancel'))}</button>
      <button type="button" class="btn btn-primary hidden" id="add-acc-submit">${icon('plus', 15)} <span>${escapeHtml(t('modals.addSubmit'))}</span></button>
    `,
    onMount: (host) => {
      activeModalCleanup = cleanupAll;

      const startQuickLogin = async () => {
        stopQuickTimers(true);
        const digitsEl = host.querySelector('#quick-code-digits');
        const qrEl = host.querySelector('#quick-qr-wrap');
        const statusEl = host.querySelector('#quick-status-text');
        const cdEl = host.querySelector('#quick-countdown');
        if (digitsEl) digitsEl.textContent = '...';
        if (qrEl) qrEl.innerHTML = `<span class="spin-icon" style="color:#0F172A;">${icon('loader', 24)}</span>`;
        if (statusEl) statusEl.textContent = t('modals.quickLoginWaiting');

        try {
          const res = await invoke('auth_quick_login_create');
          quickSession = res;
          if (digitsEl) digitsEl.textContent = formatSpacedCode(res.code);
          if (qrEl) {
            qrEl.innerHTML = res.qrDataUrl
              ? `<img src="${res.qrDataUrl}" alt="Roblox Quick Login QR" referrerpolicy="no-referrer" />`
              : `<span style="color:#0F172A;font-size:12px;">QR N/A</span>`;
          }

          const rawExp = String(res.expirationTime || '').trim();
          const hasTz = /(Z|[+-]\d{2}:\d{2})$/i.test(rawExp);
          const normExp = rawExp ? (hasTz ? rawExp : `${rawExp.replace(/(\.\d{3})\d+/, '$1')}Z`) : '';
          const parsedExp = normExp ? Date.parse(normExp) : NaN;
          const expiresAt = Number.isFinite(parsedExp) && parsedExp > Date.now() + 10_000
            ? parsedExp
            : Date.now() + 5 * 60 * 1000;
          const updateCd = () => {
            const rem = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
            const mm = String(Math.floor(rem / 60)).padStart(2, '0');
            const ss = String(rem % 60).padStart(2, '0');
            if (cdEl) cdEl.textContent = `${mm}:${ss}`;
            if (rem <= 0) {
              stopQuickTimers(false);
              if (statusEl) statusEl.textContent = t('modals.quickLoginExpired');
            }
          };
          updateCd();
          quickCountdownTimer = setInterval(updateCd, 1000);

          quickPollTimer = setInterval(async () => {
            if (!quickSession || pollInFlight || closed) return;
            pollInFlight = true;
            try {
              const p = await invoke('auth_quick_login_poll', { code: quickSession.code, privateKey: quickSession.privateKey });
              if (!p || closed) return;
              if (p.status === 'UserLinked' && statusEl) {
                statusEl.innerHTML = `<span style="color:var(--accent);font-weight:600;">${escapeHtml(t('modals.quickLoginLinked', { name: p.accountName || 'Roblox' }))}</span>`;
              } else if (p.status === 'Completed' && p.account) {
                stopQuickTimers(false);
                quickSession = null;
                state.accounts = await invoke('accounts_load');
                notify('accounts');
                showToast({ kind: 'success', title: t('modals.tabQuick'), message: t('modals.quickLoginCompleted', { user: p.account.username }) });
                closeModal();
                onSuccess?.(p.account);
              } else if (p.status === 'Expired' || p.status === 'Cancelled' || p.status === 'Error') {
                stopQuickTimers(false);
                if (statusEl) statusEl.textContent = p.message || t('modals.quickLoginExpired');
              }
            } catch (err) {
              if (statusEl) statusEl.textContent = String(err?.message || err);
            } finally {
              pollInFlight = false;
            }
          }, 2500);
        } catch (err) {
          if (statusEl) statusEl.textContent = String(err?.message || err);
        }
      };

      const switchMode = (next) => {
        mode = next;
        host.querySelectorAll('[data-add-mode]').forEach((b) => b.classList.toggle('active', b.dataset.addMode === mode));
        host.querySelector('#add-browser-pane')?.classList.toggle('hidden', mode !== 'browser');
        host.querySelector('#add-quick-pane')?.classList.toggle('hidden', mode !== 'quick');
        host.querySelector('#add-single-pane')?.classList.toggle('hidden', mode !== 'single');
        host.querySelector('#add-bulk-pane')?.classList.toggle('hidden', mode !== 'bulk');
        const submitBtn = host.querySelector('#add-acc-submit');
        if (submitBtn) {
          submitBtn.classList.toggle('hidden', mode === 'browser' || mode === 'quick');
          const subLabel = submitBtn.querySelector('span');
          if (subLabel) subLabel.textContent = mode === 'single' ? t('modals.addSubmit') : t('modals.bulkSubmit');
        }
        if (mode === 'quick' && !quickSession) {
          startQuickLogin();
        } else if (mode !== 'quick' && quickSession) {
          stopQuickTimers(true);
        }
      };

      host.querySelectorAll('[data-add-mode]').forEach((btn) => {
        btn.addEventListener('click', () => switchMode(btn.dataset.addMode));
      });
      switchMode(mode);

      host.querySelector('#add-acc-cancel')?.addEventListener('click', closeModal);

      // Single cookie multi-line auto-detect helper
      const singleInput = host.querySelector('#add-cookie-input');
      const singleMultiHint = host.querySelector('#single-multi-hint');
      const singleMultiText = host.querySelector('#single-multi-hint-text');
      const bulkInput = host.querySelector('#bulk-cookies-input');
      const bulkBadge = host.querySelector('#bulk-detected-badge');
      const bulkProgressBox = host.querySelector('#bulk-progress-box');
      const bulkProgressText = host.querySelector('#bulk-progress-text');
      const bulkProgressCount = host.querySelector('#bulk-progress-count');
      const bulkProgressFill = host.querySelector('#bulk-progress-fill');
      const bulkResultBox = host.querySelector('#bulk-result-box');

      const refreshBulkBadge = () => {
        const { count, duplicates } = previewBulkCookies(bulkInput?.value || '');
        if (bulkBadge) {
          bulkBadge.textContent = duplicates > 0
            ? t('modals.bulkDetectedDups', { count, dups: duplicates })
            : t('modals.bulkDetected', { count });
          bulkBadge.classList.toggle('badge-accent', count > 0);
        }
      };

      singleInput?.addEventListener('input', () => {
        const { count } = previewBulkCookies(singleInput.value);
        if (count >= 2) {
          singleMultiHint?.classList.remove('hidden');
          if (singleMultiText) singleMultiText.textContent = t('modals.singleMultiDetected', { count });
        } else {
          singleMultiHint?.classList.add('hidden');
        }
      });

      host.querySelector('#btn-move-to-bulk')?.addEventListener('click', () => {
        if (bulkInput && singleInput) {
          bulkInput.value = singleInput.value;
          singleInput.value = '';
          singleMultiHint?.classList.add('hidden');
          refreshBulkBadge();
          switchMode('bulk');
        }
      });

      bulkInput?.addEventListener('input', refreshBulkBadge);

      const bulkFileInput = host.querySelector('#bulk-file-input');
      host.querySelector('#btn-bulk-load-file')?.addEventListener('click', () => bulkFileInput?.click());
      bulkFileInput?.addEventListener('change', async (ev) => {
        const file = ev.target.files?.[0];
        if (!file || !bulkInput) return;
        try {
          const text = await file.text();
          bulkInput.value = bulkInput.value.trim() ? `${bulkInput.value.trim()}\n${text}` : text;
          refreshBulkBadge();
          showToast({ kind: 'info', title: file.name, message: bulkBadge?.textContent || '' });
        } catch (err) {
          showToast({ kind: 'error', title: t('modals.bulkLoadFile'), message: String(err?.message || err) });
        } finally {
          bulkFileInput.value = '';
        }
      });

      host.querySelector('#btn-bulk-paste')?.addEventListener('click', async () => {
        try {
          const clip = await navigator.clipboard?.readText();
          if (clip && bulkInput) {
            bulkInput.value = bulkInput.value.trim() ? `${bulkInput.value.trim()}\n${clip}` : clip;
            refreshBulkBadge();
          }
        } catch {
          showToast({ kind: 'warning', title: t('modals.bulkPasteBtn'), message: 'Ctrl+V vào ô danh sách để dán.' });
        }
      });

      host.querySelector('#btn-bulk-clear')?.addEventListener('click', () => {
        if (bulkInput) bulkInput.value = '';
        bulkResultBox?.classList.add('hidden');
        bulkProgressBox?.classList.add('hidden');
        refreshBulkBadge();
      });

      listen('bulk-import-progress', (p) => {
        if (!p || closed) return;
        const total = Math.max(1, Number(p.total || 1));
        const done = Math.min(total, Number(p.done || 0));
        const pct = Math.round((done / total) * 100);
        bulkProgressBox?.classList.remove('hidden');
        if (bulkProgressFill) bulkProgressFill.style.width = `${pct}%`;
        if (bulkProgressCount) bulkProgressCount.textContent = `${done}/${total}`;
        if (bulkProgressText) {
          bulkProgressText.textContent = p.lastUser
            ? t('modals.bulkProgressUser', { user: p.lastUser, ok: p.added || 0, fail: p.failed || 0 })
            : t('modals.bulkProgressChecking', { done, total });
        }
      }).then((fn) => {
        if (closed) {
          try { fn?.(); } catch {}
        } else {
          unlistenBulkProgress = fn;
        }
      });

      // Browser Login wiring
      const startBtn = host.querySelector('#btn-browser-login-start');
      const cancelBtn = host.querySelector('#btn-browser-login-cancel');
      const statusRow = host.querySelector('#browser-login-status-row');
      const statusText = host.querySelector('#browser-login-status-text');

      listen('browser-login-status', async (payload) => {
        if (!payload) return;
        if (payload.status === 'open') {
          browserActive = true;
          statusRow?.classList.remove('hidden');
          cancelBtn?.classList.remove('hidden');
          if (startBtn) startBtn.disabled = true;
        } else if (payload.status === 'success' && payload.account) {
          browserActive = false;
          state.accounts = await invoke('accounts_load');
          notify('accounts');
          showToast({ kind: 'success', title: t('modals.tabBrowser'), message: t('modals.browserLoginSuccess', { user: payload.account.username }) });
          closeModal();
          onSuccess?.(payload.account);
        } else if (payload.status === 'cancelled' || payload.status === 'error') {
          browserActive = false;
          statusRow?.classList.add('hidden');
          cancelBtn?.classList.add('hidden');
          if (startBtn) startBtn.disabled = false;
          if (payload.status === 'error' && payload.message) {
            showToast({ kind: 'error', title: t('modals.tabBrowser'), message: payload.message });
          }
        }
      }).then((fn) => {
        if (closed) {
          try { fn?.(); } catch {}
        } else {
          unlistenBrowser = fn;
        }
      });

      startBtn?.addEventListener('click', async () => {
        startBtn.disabled = true;
        statusRow?.classList.remove('hidden');
        cancelBtn?.classList.remove('hidden');
        if (statusText) statusText.textContent = t('modals.browserLoginWaiting');
        try {
          browserActive = true;
          await invoke('auth_browser_login_start');
        } catch (err) {
          browserActive = false;
          startBtn.disabled = false;
          statusRow?.classList.add('hidden');
          cancelBtn?.classList.add('hidden');
          showToast({ kind: 'error', title: t('modals.tabBrowser'), message: String(err?.message || err) });
        }
      });

      cancelBtn?.addEventListener('click', async () => {
        browserActive = false;
        await invoke('auth_browser_login_cancel').catch(() => {});
        statusRow?.classList.add('hidden');
        cancelBtn?.classList.add('hidden');
        if (startBtn) startBtn.disabled = false;
      });

      // Quick Login buttons
      host.querySelector('#btn-quick-copy')?.addEventListener('click', async () => {
        if (!quickSession?.code) return;
        await navigator.clipboard?.writeText(quickSession.code);
        showToast({ kind: 'info', title: t('common.copied'), message: quickSession.code });
      });
      host.querySelector('#btn-quick-open-url')?.addEventListener('click', () => {
        const url = quickSession?.confirmUrl || 'https://www.roblox.com/crossdevicelogin/ConfirmCode';
        invoke('open_external', { url });
      });
      host.querySelector('#btn-quick-regen')?.addEventListener('click', () => startQuickLogin());

      // Cookie validate & submit
      host.querySelector('#btn-validate-cookie')?.addEventListener('click', async () => {
        const cookie = host.querySelector('#add-cookie-input')?.value.trim();
        const resEl = host.querySelector('#cookie-validate-result');
        if (!cookie) return;
        resEl.textContent = t('modals.validating');
        resEl.style.color = 'var(--text-secondary)';
        try {
          const info = await invoke('accounts_validate_cookie', { cookie });
          resEl.textContent = t('modals.verifiedAs', { display: info.displayName || info.username, user: info.username });
          resEl.style.color = 'var(--success)';
        } catch (err) {
          resEl.textContent = String(err?.message || err);
          resEl.style.color = 'var(--danger)';
        }
      });

      host.querySelector('#add-acc-submit')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          if (mode === 'single') {
            const cookie = host.querySelector('#add-cookie-input')?.value.trim();
            const rawTarget = host.querySelector('#add-place-input')?.value.trim() || '';
            const note = host.querySelector('#add-note-input')?.value.trim() || '';
            if (!cookie) throw new Error('Cookie không được để trống');

            const { placeId, serverLink } = await resolveTargetSafe(rawTarget, invoke, () => {
              showToast({ kind: 'warning', title: t('modals.addTitle'), message: t('accounts.targetFallbackWarn') });
            });

            const acc = await invoke('accounts_add', { cookie, placeId, serverLink, note });
            state.accounts = await invoke('accounts_load');
            notify('accounts');
            showToast({ kind: 'success', title: t('modals.addTitle'), message: `@${acc.username}` });
            closeModal();
            onSuccess?.(acc);
          } else {
            const cookiesText = bulkInput?.value.trim() || '';
            const rawTarget = host.querySelector('#bulk-place-input')?.value.trim() || '';
            const note = host.querySelector('#bulk-note-input')?.value.trim() || '';
            if (!cookiesText) throw new Error('Vui lòng dán hoặc tải ít nhất 1 cookie');

            const { placeId, serverLink } = await resolveTargetSafe(rawTarget, invoke, () => {
              showToast({ kind: 'warning', title: t('modals.tabBulk'), message: t('accounts.targetFallbackWarn') });
            });

            bulkResultBox?.classList.add('hidden');
            bulkProgressBox?.classList.remove('hidden');
            if (bulkProgressFill) bulkProgressFill.style.width = '8%';
            if (bulkProgressText) bulkProgressText.textContent = t('modals.validating');
            if (bulkProgressCount) bulkProgressCount.textContent = '';

            const res = await invoke('accounts_bulk_import', { cookiesText, placeId, serverLink, note });
            state.accounts = await invoke('accounts_load');
            notify('accounts');

            const okCount = res.added?.length || 0;
            const failCount = res.failed?.length || 0;
            const dupCount = res.skippedDuplicates || 0;
            const summary = [
              `+${okCount} OK`,
              dupCount ? `${dupCount} trùng` : '',
              failCount ? `${failCount} lỗi` : '',
            ].filter(Boolean).join(' · ');

            showToast({
              kind: failCount ? (okCount ? 'warning' : 'error') : 'success',
              title: t('modals.tabBulk'),
              message: summary,
            });
            onSuccess?.(res);

            if (failCount === 0) {
              closeModal();
            } else if (bulkResultBox) {
              if (bulkProgressFill) bulkProgressFill.style.width = '100%';
              bulkResultBox.classList.remove('hidden');
              bulkResultBox.innerHTML = `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
                  <strong style="font-size:12.5px;color:${okCount ? 'var(--warning)' : 'var(--danger)'};">${escapeHtml(summary)}</strong>
                  <span class="mono" style="font-size:11px;color:var(--text-muted);">${failCount} lỗi</span>
                </div>
                <div class="bulk-fail-list">
                  ${res.failed.map((msg) => `<div class="bulk-fail-item">${escapeHtml(msg)}</div>`).join('')}
                </div>
              `;
            }
          }
        } catch (err) {
          showToast({ kind: 'error', title: t('modals.addTitle'), message: String(err?.message || err) });
        } finally {
          btn.disabled = false;
        }
      });
    },
  });
}

// ---------- Edit Account Modal ----------
export function openEditAccountModal(account) {
  openModal({
    title: t('modals.editTitle', { name: account.username }),
    iconName: 'edit',
    bodyHtml: `
      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label" for="edit-place">Place ID</label>
          <input id="edit-place" class="input mono" value="${escapeHtml(account.placeId || '')}" placeholder="2753915549" />
        </div>
        <div class="form-group">
          <label class="form-label" for="edit-server">VIP / Share Link</label>
          <input id="edit-server" class="input" value="${escapeHtml(account.serverLink || '')}" placeholder="https://www.roblox.com/share?..." />
        </div>
      </div>

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label" for="edit-fps">${escapeHtml(t('modals.fpsOverride'))}</label>
          <input id="edit-fps" type="number" min="5" max="240" class="input mono" value="${account.fpsCap ?? ''}" placeholder="Mixer default" />
        </div>
        <div class="form-group">
          <label class="form-label" for="edit-gfx">${escapeHtml(t('modals.graphicsOverride'))}</label>
          <input id="edit-gfx" type="number" min="1" max="21" class="input mono" value="${account.graphicsLevel ?? ''}" placeholder="Mixer default" />
        </div>
      </div>

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label" for="edit-winmode">${escapeHtml(t('modals.windowMode'))}</label>
          ${(() => {
            const wm = normalizeWindowMode(account.windowMode);
            return `<select id="edit-winmode" class="select">
              <option value="normal" ${wm === 'normal' ? 'selected' : ''}>${escapeHtml(t('settings.winNormal'))}</option>
              <option value="small" ${wm === 'small' ? 'selected' : ''}>${escapeHtml(t('settings.winSmall'))}</option>
              <option value="min" ${wm === 'min' ? 'selected' : ''}>${escapeHtml(t('settings.winMinimized'))}</option>
              <option value="hide" ${wm === 'hide' ? 'selected' : ''}>${escapeHtml(t('settings.winHidden'))}</option>
            </select>`;
          })()}
        </div>
        <div class="form-group">
          <label class="form-label" for="edit-priority">${escapeHtml(t('modals.cpuPriority'))}</label>
          <select id="edit-priority" class="select">
            <option value="efficiency" ${account.cpuPriority === 'efficiency' ? 'selected' : ''}>${escapeHtml(t('settings.bgCpuEfficiency'))}</option>
            <option value="idle" ${account.cpuPriority === 'idle' ? 'selected' : ''}>Idle</option>
            <option value="below_normal" ${account.cpuPriority === 'below_normal' ? 'selected' : ''}>Below Normal</option>
            <option value="normal" ${!account.cpuPriority || account.cpuPriority === 'normal' ? 'selected' : ''}>Normal</option>
            <option value="above_normal" ${account.cpuPriority === 'above_normal' ? 'selected' : ''}>Above Normal</option>
            <option value="high" ${account.cpuPriority === 'high' ? 'selected' : ''}>High</option>
          </select>
        </div>
      </div>

      <div class="form-row-2">
        <div class="form-group">
          <label class="form-label" for="edit-ram">${escapeHtml(t('modals.ramLimit'))}</label>
          <input id="edit-ram" type="number" min="256" max="8192" step="64" class="input mono" value="${account.ramLimitMb ?? ''}" placeholder="e.g. 1200" />
        </div>
        <div class="form-group">
          <label class="form-label" for="edit-note">${escapeHtml(t('modals.noteLabel'))}</label>
          <input id="edit-note" class="input" value="${escapeHtml(account.note || '')}" />
        </div>
      </div>

      <label style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;cursor:pointer;">
        <span class="form-label" style="margin:0;">${escapeHtml(t('modals.autoRelaunchAcc'))}</span>
        <span class="lb-switch">
          <input type="checkbox" id="edit-relaunch" ${account.autoRelaunch ? 'checked' : ''} />
          <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
        </span>
      </label>
    `,
    footerHtml: `
      <button type="button" class="btn btn-ghost" id="edit-cancel">${escapeHtml(t('common.cancel'))}</button>
      <button type="button" class="btn btn-primary" id="edit-save">${icon('check', 15)} ${escapeHtml(t('common.save'))}</button>
    `,
    onMount: (host) => {
      host.querySelector('#edit-cancel')?.addEventListener('click', closeModal);
      host.querySelector('#edit-save')?.addEventListener('click', async () => {
        const fpsVal = host.querySelector('#edit-fps').value.trim();
        const gfxVal = host.querySelector('#edit-gfx').value.trim();
        const ramVal = host.querySelector('#edit-ram').value.trim();
        const patch = {
          placeId: host.querySelector('#edit-place').value.trim(),
          serverLink: host.querySelector('#edit-server').value.trim(),
          fpsCap: fpsVal ? Number(fpsVal) : null,
          graphicsLevel: gfxVal ? Number(gfxVal) : null,
          windowMode: host.querySelector('#edit-winmode').value,
          cpuPriority: host.querySelector('#edit-priority').value,
          ramLimitMb: ramVal ? Number(ramVal) : null,
          note: host.querySelector('#edit-note').value.trim(),
          autoRelaunch: host.querySelector('#edit-relaunch').checked,
        };
        try {
          const updated = await invoke('accounts_update', { id: account.id, patch });
          state.accounts = state.accounts.map((a) => (a.id === updated.id ? updated : a));
          if (state.instances.some((i) => i.accountId === account.id) && patch.cpuPriority) {
            await invoke('roblox_set_priority', { accountId: account.id, priority: patch.cpuPriority }).catch(() => {});
          }
          notify('accounts');
          showToast({ kind: 'success', title: `@${account.username}`, message: t('common.save') });
          closeModal();
        } catch (err) {
          showToast({ kind: 'error', title: 'Error', message: String(err?.message || err) });
        }
      });
    },
  });
}

// ---------- Group Create / Edit Modal ----------
const GROUP_COLORS = ['#67B8FF', '#E8C374', '#A78BFA', '#34D399', '#38BDF8', '#F87171', '#F472B6'];

export function openGroupModal(group = null) {
  const isEdit = Boolean(group);
  let selectedColor = group?.color || GROUP_COLORS[0];
  const memberSet = new Set(group?.accountIds || []);

  const membersHtml = state.accounts.length
    ? state.accounts
        .map(
          (acc) => `
      <label style="display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:8px;background:var(--glass-input);border:1px solid var(--glass-border);cursor:pointer;">
        <input type="checkbox" class="acc-check" data-grp-member="${escapeHtml(acc.id)}" ${memberSet.has(acc.id) ? 'checked' : ''} />
        <span style="font-weight:600;font-size:13px;">${escapeHtml(acc.username)}</span>
        <span style="font-size:11.5px;color:var(--text-muted);margin-left:auto;">${escapeHtml(acc.note || `ID ${acc.userId}`)}</span>
      </label>`
        )
        .join('')
    : `<p style="margin:0;font-size:12.5px;color:var(--text-muted);">${escapeHtml(t('groups.noAccountsToAdd'))}</p>`;

  openModal({
    title: isEdit ? t('groups.modalEditTitle') : t('groups.modalCreateTitle'),
    iconName: 'layers',
    bodyHtml: `
      <div class="form-group">
        <label class="form-label" for="grp-name">${escapeHtml(t('groups.nameLabel'))}</label>
        <input id="grp-name" class="input" value="${escapeHtml(group?.name || '')}" placeholder="${escapeHtml(t('groups.namePlaceholder'))}" />
      </div>

      <div class="form-group">
        <label class="form-label">${escapeHtml(t('groups.colorLabel'))}</label>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${GROUP_COLORS.map(
            (c) => `<button type="button" class="swatch-dot" data-grp-color="${c}" aria-label="Color ${c}" style="width:28px;height:28px;background:${c};cursor:pointer;${c === selectedColor ? 'box-shadow:0 0 0 2px var(--bg-base), 0 0 0 4px ' + c : ''}"></button>`
          ).join('')}
        </div>
      </div>

      <div class="form-group">
        <label class="form-label" for="grp-target">${escapeHtml(t('groups.targetLabel'))}</label>
        <input id="grp-target" class="input mono" value="${escapeHtml(group?.serverLink || group?.placeId || '')}" placeholder="2753915549 / https://www.roblox.com/share?..." />
      </div>

      <div class="form-group">
        <div class="slider-labels">
          <span class="form-label">${escapeHtml(t('groups.staggerSlider'))}</span>
          <span class="mono" id="grp-stagger-val">${group?.staggerMs ?? 3000} ms</span>
        </div>
        <input id="grp-stagger" type="range" class="lb-slider" min="500" max="10000" step="250" value="${group?.staggerMs ?? 3000}" />
      </div>

      <div class="form-group">
        <label class="form-label">${escapeHtml(t('groups.membersLabel'))}</label>
        <div style="display:flex;flex-direction:column;gap:6px;max-height:190px;overflow-y:auto;">${membersHtml}</div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-ghost" id="grp-cancel">${escapeHtml(t('common.cancel'))}</button>
      <button type="button" class="btn btn-primary" id="grp-save">${icon('check', 15)} ${escapeHtml(t('groups.saveGroup'))}</button>
    `,
    onMount: (host) => {
      host.querySelectorAll('[data-grp-color]').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedColor = btn.dataset.grpColor;
          host.querySelectorAll('[data-grp-color]').forEach((b) => {
            b.style.boxShadow = b.dataset.grpColor === selectedColor ? `0 0 0 2px var(--bg-base), 0 0 0 4px ${selectedColor}` : '';
          });
        });
      });

      const stagger = host.querySelector('#grp-stagger');
      stagger?.addEventListener('input', () => {
        syncSliderFill(stagger);
        host.querySelector('#grp-stagger-val').textContent = `${stagger.value} ms`;
      });

      host.querySelector('#grp-cancel')?.addEventListener('click', closeModal);
      host.querySelector('#grp-save')?.addEventListener('click', async () => {
        const name = host.querySelector('#grp-name').value.trim();
        if (!name) return showToast({ kind: 'warning', title: t('groups.nameLabel'), message: t('groups.namePlaceholder') });

        const rawTarget = host.querySelector('#grp-target').value.trim();
        const { placeId, serverLink } = await resolveTargetSafe(rawTarget, invoke, () => {
          showToast({ kind: 'warning', title: name, message: t('accounts.targetFallbackWarn') });
        });

        const accountIds = Array.from(host.querySelectorAll('[data-grp-member]:checked')).map((el) => el.dataset.grpMember);
        const payload = {
          id: group?.id || `grp-${Date.now()}`,
          name,
          color: selectedColor,
          accountIds,
          placeId,
          serverLink,
          staggerMs: Number(stagger.value || 3000),
        };
        try {
          state.groups = await invoke('groups_save', { group: payload });
          notify('groups');
          showToast({ kind: 'success', title: name, message: t('groups.saveGroup') });
          closeModal();
        } catch (err) {
          showToast({ kind: 'error', title: 'Error', message: String(err?.message || err) });
        }
      });
    },
  });
}

// ---------- Interactive Crop Region Selector Modal ----------
export function openCropModal(account) {
  let crop = normalizeCropRegion(account.cropRegion);

  openModal({
    title: t('tracking.captureModalTitle', { name: account.username }),
    iconName: 'crop',
    large: true,
    bodyHtml: `
      <p style="margin:0;font-size:12.5px;color:var(--text-secondary);">${escapeHtml(t('tracking.captureModalHint'))}</p>
      <div class="crop-stage" id="crop-stage">
        <img id="crop-preview-img" alt="Window capture preview" />
        <div class="crop-selection-box hidden" id="crop-box"></div>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <span class="badge badge-accent mono" id="crop-readout"></span>
        <div style="display:flex;gap:8px;">
          <button type="button" class="btn btn-sm" id="crop-refresh">${icon('refresh', 14)} ${escapeHtml(t('tracking.refreshPreview'))}</button>
          <button type="button" class="btn btn-sm btn-ghost" id="crop-reset">${icon('rotate-ccw', 14)} ${escapeHtml(t('tracking.resetCrop'))}</button>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-ghost" id="crop-cancel">${escapeHtml(t('common.cancel'))}</button>
      <button type="button" class="btn btn-primary" id="crop-save">${icon('check', 15)} ${escapeHtml(t('tracking.saveCrop'))}</button>
    `,
    onMount: (host) => {
      const stage = host.querySelector('#crop-stage');
      const img = host.querySelector('#crop-preview-img');
      const box = host.querySelector('#crop-box');
      const readout = host.querySelector('#crop-readout');

      const updateBox = () => {
        if (!crop) {
          box.classList.add('hidden');
          readout.textContent = t('tracking.cropFull');
          return;
        }
        box.classList.remove('hidden');
        box.style.left = `${(crop.x * 100).toFixed(2)}%`;
        box.style.top = `${(crop.y * 100).toFixed(2)}%`;
        box.style.width = `${(crop.width * 100).toFixed(2)}%`;
        box.style.height = `${(crop.height * 100).toFixed(2)}%`;
        readout.textContent = `X:${Math.round(crop.x * 100)}% Y:${Math.round(crop.y * 100)}% · ${Math.round(crop.width * 100)}% × ${Math.round(crop.height * 100)}%`;
      };

      const loadCapture = async () => {
        try {
          const dataUrl = await invoke('tracking_capture_preview', { accountId: account.id });
          if (dataUrl && dataUrl.startsWith('data:image')) img.src = dataUrl;
        } catch (err) {
          showToast({ kind: 'warning', title: t('tracking.cropBtn'), message: String(err?.message || err) });
        }
      };

      let dragging = false;
      let startX = 0;
      let startY = 0;

      const relPoint = (e) => {
        const r = stage.getBoundingClientRect();
        return {
          x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
          y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
        };
      };

      stage.addEventListener('pointerdown', (e) => {
        dragging = true;
        stage.setPointerCapture(e.pointerId);
        const p = relPoint(e);
        startX = p.x;
        startY = p.y;
        crop = { x: p.x, y: p.y, width: 0.02, height: 0.02 };
        updateBox();
      });

      stage.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const p = relPoint(e);
        const x = Math.min(startX, p.x);
        const y = Math.min(startY, p.y);
        const width = Math.abs(p.x - startX);
        const height = Math.abs(p.y - startY);
        crop = width > 0.015 && height > 0.015 ? { x, y, width, height } : null;
        updateBox();
      });

      stage.addEventListener('pointerup', () => {
        dragging = false;
      });

      host.querySelector('#crop-refresh')?.addEventListener('click', loadCapture);
      host.querySelector('#crop-reset')?.addEventListener('click', () => {
        crop = null;
        updateBox();
      });
      host.querySelector('#crop-cancel')?.addEventListener('click', closeModal);
      host.querySelector('#crop-save')?.addEventListener('click', async () => {
        try {
          const updated = await invoke('accounts_update', { id: account.id, patch: { cropRegion: crop } });
          state.accounts = state.accounts.map((a) => (a.id === updated.id ? updated : a));
          notify('accounts');
          showToast({ kind: 'success', title: account.username, message: t('tracking.saveCrop') });
          closeModal();
        } catch (err) {
          showToast({ kind: 'error', title: 'Error', message: String(err?.message || err) });
        }
      });

      updateBox();
      loadCapture();
    },
  });
}

// ---------- Help & Shortcuts Modal ----------
export function openHelpModal() {
  openModal({
    title: t('modals.helpTitle'),
    iconName: 'help',
    bodyHtml: `
      <div style="display:flex;align-items:center;gap:14px;padding:12px;border-radius:12px;background:var(--accent-soft);border:1px solid var(--accent-border);">
        <div style="color:var(--gold);flex-shrink:0;">${icon('sparkles', 24)}</div>
        <div>
          <div style="font-weight:700;font-size:14px;">Frieren Manager v${escapeHtml(state.appInfo.version || '1.0.0')}</div>
          <div style="font-size:12px;color:var(--text-secondary);">Sousou no Frieren Glassmorphic Multi-Instance · AES-256-GCM + DPAPI</div>
        </div>
      </div>

      <div>
        <div class="form-label" style="margin-bottom:8px;">${escapeHtml(t('modals.shortcutsHeading'))}</div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-radius:8px;background:var(--glass-input);border:1px solid var(--glass-border);">
            <span style="font-size:12.5px;">${escapeHtml(t('modals.scTabs'))}</span>
            <span style="display:flex;gap:4px;"><span class="kbd">1</span><span class="kbd">–</span><span class="kbd">7</span></span>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-radius:8px;background:var(--glass-input);border:1px solid var(--glass-border);">
            <span style="font-size:12.5px;">${escapeHtml(t('modals.scSearchLogs'))}</span>
            <span style="display:flex;gap:4px;"><span class="kbd">Ctrl</span><span class="kbd">F</span></span>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-radius:8px;background:var(--glass-input);border:1px solid var(--glass-border);">
            <span style="font-size:12.5px;">${escapeHtml(t('modals.scEsc'))}</span>
            <span class="kbd">Esc</span>
          </div>
        </div>
      </div>

      <div class="safety-banner">
        <span style="color:var(--gold);">${icon('shield', 16)}</span>
        <div style="font-size:12px;color:var(--text-secondary);line-height:1.5;">${escapeHtml(t('modals.safetyText'))}</div>
      </div>
    `,
    footerHtml: `<button type="button" class="btn btn-primary" id="help-ok">${escapeHtml(t('common.close'))}</button>`,
    onMount: (host) => host.querySelector('#help-ok')?.addEventListener('click', closeModal),
  });
}

// ---------- App Password Modal ----------
export function openPasswordModal() {
  openModal({
    title: t('modals.passwordTitle'),
    iconName: 'key',
    bodyHtml: `
      <div class="form-group">
        <label class="form-label" for="pw-new">${escapeHtml(t('modals.passwordNew'))}</label>
        <input id="pw-new" type="password" class="input" autocomplete="new-password" />
      </div>
      <div class="form-group">
        <label class="form-label" for="pw-confirm">${escapeHtml(t('modals.passwordConfirm'))}</label>
        <input id="pw-confirm" type="password" class="input" autocomplete="new-password" />
      </div>
      <div id="pw-err" style="color:var(--danger);font-size:12px;min-height:16px;"></div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-ghost" id="pw-cancel">${escapeHtml(t('common.cancel'))}</button>
      <button type="button" class="btn btn-primary" id="pw-save">${icon('lock', 14)} ${escapeHtml(t('common.save'))}</button>
    `,
    onMount: (host) => {
      host.querySelector('#pw-cancel')?.addEventListener('click', closeModal);
      host.querySelector('#pw-save')?.addEventListener('click', async () => {
        const p1 = host.querySelector('#pw-new').value;
        const p2 = host.querySelector('#pw-confirm').value;
        const errEl = host.querySelector('#pw-err');
        if (p1 !== p2) {
          errEl.textContent = t('modals.passwordMismatch');
          return;
        }
        try {
          await invoke('enc_set_password', { password: p1 ? p1 : null });
          state.encStatus = await invoke('enc_status');
          notify('security');
          showToast({ kind: 'success', title: t('modals.passwordTitle'), message: t('common.save') });
          closeModal();
        } catch (err) {
          errEl.textContent = String(err?.message || err);
        }
      });
    },
  });
}

// ---------- Backup Export / Import Modal (Argon2id Cross-PC Password + Legacy DPAPI) ----------
export async function openBackupModal(mode = 'export') {
  if (mode === 'export') {
    let payload = '';
    openModal({
      title: t('modals.backupExportTitle'),
      iconName: 'download',
      bodyHtml: `
        <div class="form-group">
          <label class="form-label" for="bk-export-pw">${escapeHtml(t('modals.backupPasswordLabel'))}</label>
          <div style="display:flex;gap:8px;">
            <input id="bk-export-pw" type="password" class="input" autocomplete="new-password" placeholder="${escapeHtml(t('modals.backupPasswordPlaceholder'))}" />
            <button type="button" class="btn btn-sm btn-primary" id="bk-gen">${icon('lock', 14)} ${escapeHtml(t('modals.backupGenerate'))}</button>
          </div>
        </div>
        <textarea id="backup-out" class="textarea" rows="8" readonly placeholder="..."></textarea>
      `,
      footerHtml: `
        <button type="button" class="btn btn-ghost" id="bk-close">${escapeHtml(t('common.close'))}</button>
        <button type="button" class="btn btn-soft" id="bk-copy" disabled>${icon('copy', 14)} ${escapeHtml(t('modals.copyBackup'))}</button>
        <button type="button" class="btn btn-primary" id="bk-dl" disabled>${icon('download', 14)} ${escapeHtml(t('modals.downloadBackup'))}</button>
      `,
      onMount: (host) => {
        const outEl = host.querySelector('#backup-out');
        const pwEl = host.querySelector('#bk-export-pw');
        const copyBtn = host.querySelector('#bk-copy');
        const dlBtn = host.querySelector('#bk-dl');
        const genBtn = host.querySelector('#bk-gen');

        const doGenerate = async () => {
          const pw = pwEl?.value || '';
          if (genBtn) genBtn.disabled = true;
          try {
            payload = await invoke('backup_export', { password: pw ? pw : null });
            if (outEl) outEl.value = payload;
            if (copyBtn) copyBtn.disabled = !payload;
            if (dlBtn) dlBtn.disabled = !payload;
          } catch (err) {
            showToast({ kind: 'error', title: 'Backup', message: String(err?.message || err) });
          } finally {
            if (genBtn) genBtn.disabled = false;
          }
        };

        genBtn?.addEventListener('click', doGenerate);
        host.querySelector('#bk-close')?.addEventListener('click', closeModal);
        copyBtn?.addEventListener('click', async () => {
          if (!payload) return;
          await navigator.clipboard?.writeText(payload);
          showToast({ kind: 'success', title: t('common.copied') });
        });
        dlBtn?.addEventListener('click', () => {
          if (!payload) return;
          const blob = new Blob([payload], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `frieren-backup-${new Date().toISOString().slice(0, 10)}.frieren-backup`;
          a.click();
          URL.revokeObjectURL(url);
        });
      },
    });
  } else {
    openModal({
      title: t('modals.backupImportTitle'),
      iconName: 'upload',
      bodyHtml: `
        <p style="margin:0;font-size:12.5px;color:var(--text-secondary);">${escapeHtml(t('modals.backupPasteHint'))}</p>
        <textarea id="backup-in" class="textarea" rows="6" placeholder='{"version":1,...}'></textarea>
        <div class="form-group">
          <label class="form-label" for="bk-import-pw">${escapeHtml(t('modals.backupPasswordLabel'))}</label>
          <input id="bk-import-pw" type="password" class="input" autocomplete="current-password" placeholder="${escapeHtml(t('modals.backupImportPasswordPlaceholder'))}" />
        </div>
        <div id="bk-import-err" style="color:var(--danger);font-size:12px;min-height:16px;"></div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-ghost" id="bk-cancel">${escapeHtml(t('common.cancel'))}</button>
        <button type="button" class="btn btn-primary" id="bk-import">${icon('upload', 14)} ${escapeHtml(t('settings.importBackup'))}</button>
      `,
      onMount: (host) => {
        const errEl = host.querySelector('#bk-import-err');
        const pwEl = host.querySelector('#bk-import-pw');
        host.querySelector('#bk-cancel')?.addEventListener('click', closeModal);
        host.querySelector('#bk-import')?.addEventListener('click', async (e) => {
          const payload = host.querySelector('#backup-in').value.trim();
          const password = pwEl?.value || '';
          if (!payload) return;
          if (errEl) errEl.textContent = '';
          const btn = e.currentTarget;
          btn.disabled = true;
          try {
            const res = await invoke('backup_import', { payload, password: password ? password : null });
            state.accounts = await invoke('accounts_load');
            state.groups = await invoke('groups_load');
            state.settings = await invoke('settings_load');
            notify('settings-imported');
            notify('accounts');
            notify('groups');
            notify('settings');
            showToast({ kind: 'success', title: t('modals.backupImportTitle'), message: `+${res.imported}` });
            closeModal();
          } catch (err) {
            const msg = String(err?.message || err);
            if (msg.includes('BACKUP_PASSWORD_REQUIRED')) {
              if (errEl) errEl.textContent = t('modals.backupPasswordRequired');
              pwEl?.focus();
            } else {
              if (errEl) errEl.textContent = msg;
              showToast({ kind: 'error', title: t('modals.backupImportTitle'), message: msg });
            }
          } finally {
            btn.disabled = false;
          }
        });
      },
    });
  }
}

export { arcaneRingSvg };
