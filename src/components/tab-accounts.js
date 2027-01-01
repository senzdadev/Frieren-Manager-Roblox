// Tab 1: Accounts (Tài khoản)
// Full Boblox Manager parity + Frieren Glassmorphic Cards + Live Previews + Popovers

import { invoke, listen } from '../api.js';
import { icon, arcaneRingSvg } from '../icons.js';
import { t } from '../i18n.js';
import { state, notify, getInstance, escapeHtml, resolveTargetSafe } from '../state.js';
import { showToast, tweenNumber, applyStaggerCascade, syncAllSliders } from '../motion.js';
import {
  openAddAccountModal,
  openEditAccountModal,
  openPopover,
  closePopover,
  openContextMenu,
  openConfirm,
} from './modals.js';

function getFilteredAccounts() {
  const q = state.accountsSearch.trim().toLowerCase();
  return state.accounts.filter((acc) => {
    const inst = getInstance(acc.id);
    if (state.accountsFilter === 'running' && !inst) return false;
    if (state.accountsFilter === 'idle' && inst) return false;
    if (!q) return true;
    return (
      (acc.username || '').toLowerCase().includes(q) ||
      (acc.displayName || '').toLowerCase().includes(q) ||
      String(acc.userId || '').includes(q) ||
      (acc.note || '').toLowerCase().includes(q) ||
      (acc.placeId || '').includes(q)
    );
  });
}

function renderStatusBadge(inst) {
  if (!inst) {
    return `<span class="badge"><span class="status-dot"></span>${escapeHtml(t('accounts.statusIdle'))}</span>`;
  }
  if (inst.health === 'hung') {
    return `<span class="badge badge-danger"><span class="status-dot"></span>${escapeHtml(t('accounts.healthHung'))}</span>`;
  }
  if (inst.health === 'disconnected') {
    return `<span class="badge badge-danger"><span class="status-dot"></span>${escapeHtml(t('accounts.healthDisconnected'))}</span>`;
  }
  if (inst.health === 'relaunching') {
    return `<span class="badge badge-accent"><span class="status-dot"></span>${escapeHtml(t('accounts.healthRelaunching'))}</span>`;
  }
  if (inst.hidden) {
    return `<span class="badge badge-hidden"><span class="status-dot"></span>${escapeHtml(t('accounts.statusHidden'))}</span>`;
  }
  if (inst.minimized) {
    return `<span class="badge badge-min"><span class="status-dot"></span>${escapeHtml(t('accounts.statusMinimized'))}</span>`;
  }
  return `<span class="badge badge-running"><span class="status-dot live"></span>${escapeHtml(t('accounts.statusRunning'))}</span>`;
}

function renderAccountCard(acc, idx) {
  const inst = getInstance(acc.id);
  const preview = state.previews[acc.id];
  const isSelected = state.selectedAccountIds.has(acc.id);
  const initials = (acc.displayName || acc.username || '?').slice(0, 2).toUpperCase();
  const statusRingCls = !inst ? '' : inst.hidden ? 'hidden' : inst.minimized ? 'min' : 'running';
  const targetLabel = acc.serverLink
    ? 'VIP / Share Link'
    : acc.placeId
    ? `Place ${acc.placeId}`
    : t('accounts.noTarget');

  let previewHtml = '';
  if (inst && state.accountsView !== 'compact') {
    if (inst.hidden) {
      previewHtml = `<div class="acc-preview">${icon('eye-off', 16)} <span>${escapeHtml(t('accounts.previewHidden'))}</span></div>`;
    } else if (preview === 'MIN' || inst.minimized) {
      previewHtml = `<div class="acc-preview">${icon('minimize2', 16)} <span>${escapeHtml(t('accounts.previewMinimized'))}</span></div>`;
    } else {
      const hasImg = typeof preview === 'string' && preview.startsWith('data:image');
      previewHtml = `
        <div class="acc-preview">
          <img class="acc-preview-img ${hasImg ? '' : 'hidden'}" src="${hasImg ? preview : ''}" alt="${escapeHtml(acc.username)} live preview" />
          <div class="acc-preview-placeholder ${hasImg ? 'hidden' : ''}" style="display:flex;align-items:center;gap:6px;">
            ${icon('monitor', 15)} <span>${escapeHtml(t('accounts.previewWaiting'))}</span>
          </div>
          <div class="acc-preview-overlay">
            <span class="badge badge-running mono">PID ${inst.pid}</span>
            <span class="badge mono" data-inst-preview-ram="${escapeHtml(acc.id)}">${inst.ramMb || 0} MB</span>
          </div>
        </div>`;
    }
  }

  return `
    <article class="glass-card account-card stagger-item ${inst ? 'is-running' : ''} ${isSelected ? 'is-selected' : ''}" draggable="true" data-acc-id="${escapeHtml(acc.id)}" style="--stagger-delay:${Math.min(idx * 28, 280)}ms;">
      <div class="account-head">
        ${state.multiSelectMode ? `<input type="checkbox" class="acc-check" data-select-acc="${escapeHtml(acc.id)}" ${isSelected ? 'checked' : ''} aria-label="Select ${escapeHtml(acc.username)}" />` : ''}
        <div class="acc-avatar-wrap">
          ${acc.avatarUrl ? `<img src="${escapeHtml(acc.avatarUrl)}" alt="${escapeHtml(acc.username)}" loading="lazy" referrerpolicy="no-referrer" data-fallback-next="1" /><span class="hidden">${escapeHtml(initials)}</span>` : `<span>${escapeHtml(initials)}</span>`}
          <span class="acc-status-ring ${statusRingCls}"></span>
        </div>
        <div class="acc-identity">
          <div class="acc-name" title="${escapeHtml(acc.displayName || acc.username)}">${escapeHtml(acc.username)}</div>
          <div class="acc-meta">
            <span class="mono">#${escapeHtml(acc.userId)}</span>
            ${inst ? `<span class="mono" data-inst-ram="${escapeHtml(acc.id)}">· ${inst.ramMb || 0}MB</span>` : ''}
          </div>
        </div>
        ${renderStatusBadge(inst)}
      </div>

      ${previewHtml}

      <div class="acc-tags">
        <span class="acc-target-pill" title="${escapeHtml(acc.serverLink || acc.placeId || '')}">
          ${icon(acc.serverLink ? 'link' : 'globe', 12)}
          <span>${escapeHtml(targetLabel)}</span>
        </span>
        ${
          inst
            ? `<span class="badge ${inst.cpuPriority === 'balanced' ? 'badge-accent' : inst.isForeground || inst.cpuPriority === 'efficiency' ? 'badge-running' : ''}" data-inst-health="${escapeHtml(acc.id)}" title="${escapeHtml(inst.cpuPriority || 'normal')}">
                 ${inst.cpuPriority === 'efficiency' && !inst.isForeground ? icon('leaf', 11) + ' ' : ''}
                 ${escapeHtml(
                   inst.cpuPriority === 'balanced'
                     ? t('accounts.healthBalanced', { ram: inst.ramMb || 0 })
                     : inst.isForeground
                     ? t('accounts.healthForeground')
                     : inst.cpuPriority === 'efficiency'
                     ? t('accounts.healthEco', { ram: inst.ramMb || 0 })
                     : t('accounts.healthBackground', { ram: inst.ramMb || 0 })
                 )}
               </span>`
            : ''
        }
        ${inst && state.settings.ramLockEnabled && !state.settings.headlessMode ? `<span class="badge badge-accent mono">${escapeHtml(t('accounts.ramLockBadge', { mb: state.settings.ramLockMb || 200 }))}</span>` : ''}
        ${inst && inst.relaunchCount > 0 ? `<span class="badge badge-danger" title="${escapeHtml(inst.lastCrashReason || '')}">${escapeHtml(t('accounts.relaunchBadge', { count: inst.relaunchCount }))}</span>` : ''}
        ${acc.fpsCap ? `<span class="badge mono">${acc.fpsCap} FPS</span>` : ''}
        ${acc.autoRelaunch ? `<span class="badge badge-accent" title="Auto-Relaunch">${icon('refresh', 11)}</span>` : ''}
      </div>

      ${acc.note ? `<div class="acc-note" title="${escapeHtml(acc.note)}">${escapeHtml(acc.note)}</div>` : ''}

      <div class="acc-actions">
        ${
          inst
            ? `<button type="button" class="btn btn-sm btn-danger btn-launch-main" data-acc-stop="${escapeHtml(acc.id)}">
                 ${icon('stop', 13)} <span>${escapeHtml(t('accounts.stop'))}</span>
               </button>
               <button type="button" class="btn btn-sm btn-icon-sm" data-acc-relaunch="${escapeHtml(acc.id)}" title="${escapeHtml(t('accounts.relaunchNow'))}" aria-label="${escapeHtml(t('accounts.relaunchNow'))}">
                 ${icon('refresh', 14)}
               </button>
               <button type="button" class="btn btn-sm btn-icon-sm" data-acc-win="focus" data-id="${escapeHtml(acc.id)}" title="${escapeHtml(t('accounts.focus'))}" aria-label="${escapeHtml(t('accounts.focus'))}">
                 ${icon('crosshair', 14)}
               </button>
               <button type="button" class="btn btn-sm btn-icon-sm" data-acc-win="${inst.hidden ? 'unhide' : 'hide'}" data-id="${escapeHtml(acc.id)}" title="${escapeHtml(inst.hidden ? t('accounts.unhide') : t('accounts.hide'))}" aria-label="${escapeHtml(inst.hidden ? t('accounts.unhide') : t('accounts.hide'))}">
                 ${icon(inst.hidden ? 'eye' : 'eye-off', 14)}
               </button>`
            : `<button type="button" class="btn btn-sm btn-primary btn-launch-main" data-acc-launch="${escapeHtml(acc.id)}">
                 ${icon('play', 13)} <span>${escapeHtml(t('accounts.launch'))}</span>
               </button>`
        }
        <button type="button" class="btn btn-sm btn-icon-sm btn-ghost" data-acc-edit="${escapeHtml(acc.id)}" title="${escapeHtml(t('accounts.edit'))}" aria-label="${escapeHtml(t('accounts.edit'))}">
          ${icon('edit', 14)}
        </button>
        <button type="button" class="btn btn-sm btn-icon-sm btn-ghost" data-acc-del="${escapeHtml(acc.id)}" title="${escapeHtml(t('accounts.delete'))}" aria-label="${escapeHtml(t('accounts.delete'))}">
          ${icon('trash', 14)}
        </button>
      </div>
    </article>
  `;
}

let circuitBreakerListenerWired = false;
function ensureCircuitBreakerListener() {
  if (circuitBreakerListenerWired) return;
  circuitBreakerListenerWired = true;
  listen('watchdog-circuit-breaker', (payload) => {
    const count = payload?.count ?? 0;
    const windowSecs = payload?.windowSecs ?? 60;
    showToast({
      kind: 'error',
      title: t('accounts.circuitBreakerTitle'),
      message: t('accounts.circuitBreakerDesc', { count, windowSecs }),
      duration: 8000,
    });
  }).catch(() => {
    circuitBreakerListenerWired = false;
  });
}

export function renderAccountsTab(container) {
  if (!container) return;
  ensureCircuitBreakerListener();
  const activeEl = document.activeElement;
  const focusId = activeEl && container.contains(activeEl) && (activeEl.id === 'global-target-input' || activeEl.id === 'accounts-search-input') ? activeEl.id : null;
  const selStart = focusId ? activeEl.selectionStart : null;
  const selEnd = focusId ? activeEl.selectionEnd : null;
  if (container.classList.contains('stagger-animate') && !container.classList.contains('animating')) {
    container.classList.remove('stagger-animate');
  }

  const filtered = getFilteredAccounts();
  const runningCount = state.instances.length;
  const s = state.settings;

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-wrap">
        <h1 class="page-title">
          <span>${escapeHtml(t('accounts.title'))}</span>
          <span class="count-pill">${escapeHtml(t('accounts.savedCount', { count: state.accounts.length }))}</span>
          ${runningCount ? `<span class="count-pill live">${escapeHtml(t('accounts.runningCount', { count: runningCount }))}</span>` : ''}
        </h1>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" class="btn btn-soft btn-sm" id="btn-bulk-import-open">
          ${icon('upload', 14)} <span>${escapeHtml(t('accounts.bulkImportBtn'))}</span>
        </button>
        <button type="button" class="btn btn-success btn-sm" id="btn-launch-all" ${state.accounts.length ? '' : 'disabled'}>
          ${icon('play', 14)} <span>${escapeHtml(t('accounts.launchAll'))}</span>
        </button>
        <button type="button" class="btn btn-danger btn-sm" id="btn-kill-all" ${runningCount ? '' : 'disabled'}>
          ${icon('power', 14)} <span>${escapeHtml(t('accounts.killAll'))}</span>
        </button>
      </div>
    </div>

    <!-- Global Place ID / Server Link Bar -->
    <div class="glass-card target-bar">
      <div class="input-with-icon">
        ${icon('link', 15)}
        <input id="global-target-input" class="input mono" value="${escapeHtml(state.globalTargetInput)}" placeholder="${escapeHtml(t('accounts.targetPlaceholder'))}" />
      </div>
      <button type="button" class="btn btn-sm btn-ghost" id="btn-clear-target">${escapeHtml(t('accounts.clearTarget'))}</button>
      <button type="button" class="btn btn-sm btn-soft" id="btn-apply-all-target">${icon('check', 14)} ${escapeHtml(t('accounts.applyAll'))}</button>
    </div>

    <!-- Telemetry & Control Bar -->
    <div class="glass-card controls-bar">
      <div class="telemetry-strip">
        <div class="gauge-item">
          <span class="gauge-icon">${icon('cpu', 15)}</span>
          <div class="gauge-meta">
            <div class="gauge-top"><span class="gauge-label">CPU</span><span class="gauge-val" id="gauge-cpu-val">${Math.round(state.stats.cpuPercent)}%</span></div>
            <div class="gauge-track"><div class="gauge-fill" id="gauge-cpu-bar" style="width:${Math.min(100, state.stats.cpuPercent)}%"></div></div>
          </div>
        </div>
        <div class="gauge-item">
          <span class="gauge-icon" style="color:var(--gold);">${icon('ram', 15)}</span>
          <div class="gauge-meta">
            <div class="gauge-top"><span class="gauge-label">RAM</span><span class="gauge-val" id="gauge-ram-val">${Math.round(state.stats.ramPercent)}%</span></div>
            <div class="gauge-track"><div class="gauge-fill" id="gauge-ram-bar" style="width:${Math.min(100, state.stats.ramPercent)}%"></div></div>
          </div>
        </div>
        <div class="gauge-item">
          <span class="gauge-icon" style="color:var(--success);">${icon('gauge', 15)}</span>
          <div class="gauge-meta">
            <div class="gauge-top"><span class="gauge-label">GPU</span><span class="gauge-val" id="gauge-gpu-val">${Math.round(state.stats.gpuPercent)}%</span></div>
            <div class="gauge-track"><div class="gauge-fill" id="gauge-gpu-bar" style="width:${Math.min(100, state.stats.gpuPercent)}%"></div></div>
          </div>
        </div>
      </div>

      <div class="controls-actions">
        <label class="afk-pill" style="cursor:pointer;">
          ${icon('shield-check', 14)}
          <span>${escapeHtml(t('accounts.antiAfk'))}</span>
          <span class="lb-switch" style="transform:scale(0.84);">
            <input type="checkbox" id="quick-antiafk" ${s.antiAfkEnabled ? 'checked' : ''} />
            <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
          </span>
        </label>
        <label class="afk-pill ${s.antiOverloadMode ? 'active-glow' : ''}" style="cursor:pointer;">
          ${icon('cpu', 14)}
          <span>${escapeHtml(t('accounts.antiOverload'))}</span>
          <span class="lb-switch" style="transform:scale(0.84);">
            <input type="checkbox" id="quick-anti-overload" ${s.antiOverloadMode ? 'checked' : ''} />
            <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
          </span>
        </label>
        <label class="afk-pill ${s.headlessMode ? 'active-glow' : ''}" style="cursor:pointer;">
          ${icon('eye-off', 14)}
          <span>${escapeHtml(t('accounts.headlessQuick'))}</span>
          <span class="lb-switch" style="transform:scale(0.84);">
            <input type="checkbox" id="quick-headless" ${s.headlessMode ? 'checked' : ''} />
            <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
          </span>
        </label>
        <label class="afk-pill ${s.equalTabMode !== false ? 'active-glow' : ''}" style="cursor:pointer;">
          ${icon('sliders', 14)}
          <span>${escapeHtml(t('accounts.equalTabsQuick'))}</span>
          <span class="lb-switch" style="transform:scale(0.84);">
            <input type="checkbox" id="quick-equal-tabs" ${s.equalTabMode !== false ? 'checked' : ''} />
            <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
          </span>
        </label>
        <label class="afk-pill ${s.ramLockEnabled ? 'active-glow' : ''}" style="cursor:pointer;">
          ${icon('lock', 14)}
          <span>${escapeHtml(t('accounts.ramLockQuick', { mb: s.ramLockMb || 200 }))}</span>
          <span class="lb-switch" style="transform:scale(0.84);">
            <input type="checkbox" id="quick-ram-lock" ${s.ramLockEnabled ? 'checked' : ''} />
            <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
          </span>
        </label>
        <label class="afk-pill ${s.autoRelaunch ? 'active-glow' : ''}" style="cursor:pointer;">
          ${icon('refresh', 14)}
          <span>${escapeHtml(t('accounts.autoRelaunchQuick'))}</span>
          <span class="lb-switch" style="transform:scale(0.84);">
            <input type="checkbox" id="quick-autorelaunch" ${s.autoRelaunch ? 'checked' : ''} />
            <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
          </span>
        </label>
        <button type="button" class="btn btn-sm" id="btn-tile-popover">
          ${icon('grid', 14)} <span>${escapeHtml(t('accounts.tileWindows'))}</span>
        </button>
        <button type="button" class="btn btn-sm" id="btn-perf-popover">
          ${icon('zap', 14)} <span>${escapeHtml(t('accounts.performance'))}</span>
        </button>
        <button type="button" class="btn btn-sm ${state.multiSelectMode ? 'btn-soft' : ''}" id="btn-multi-toggle">
          ${icon('check-square', 14)} <span>${escapeHtml(t('accounts.multiSelect'))}</span>
        </button>
      </div>
    </div>

    <!-- Search, Filter & View Mode Toolbar -->
    <div class="sub-toolbar">
      <div class="sub-toolbar-left" style="flex:1;min-width:220px;">
        <div class="input-with-icon" style="max-width:340px;">
          ${icon('search', 15)}
          <input id="accounts-search-input" class="input" value="${escapeHtml(state.accountsSearch)}" placeholder="${escapeHtml(t('accounts.searchPlaceholder'))}" />
        </div>
        <div class="segmented" role="group" aria-label="Status filter">
          <button type="button" class="seg-btn ${state.accountsFilter === 'all' ? 'active' : ''}" data-acc-filter="all">${escapeHtml(t('accounts.filterAll'))}</button>
          <button type="button" class="seg-btn ${state.accountsFilter === 'running' ? 'active' : ''}" data-acc-filter="running">${escapeHtml(t('accounts.filterRunning'))}</button>
          <button type="button" class="seg-btn ${state.accountsFilter === 'idle' ? 'active' : ''}" data-acc-filter="idle">${escapeHtml(t('accounts.filterIdle'))}</button>
        </div>
      </div>

      <div class="sub-toolbar-right">
        <div class="segmented" role="group" aria-label="View mode">
          <button type="button" class="seg-btn ${state.accountsView === 'detailed' ? 'active' : ''}" data-acc-view="detailed">${icon('layout-list', 13)} ${escapeHtml(t('accounts.viewDetailed'))}</button>
          <button type="button" class="seg-btn ${state.accountsView === 'card' ? 'active' : ''}" data-acc-view="card">${icon('grid', 13)} ${escapeHtml(t('accounts.viewCard'))}</button>
          <button type="button" class="seg-btn ${state.accountsView === 'compact' ? 'active' : ''}" data-acc-view="compact">${icon('list', 13)} ${escapeHtml(t('accounts.viewCompact'))}</button>
        </div>
      </div>
    </div>

    <!-- Bulk Action Bar (Visible in Multi-Select Mode) -->
    ${
      state.multiSelectMode
        ? `<div class="glass-card bulk-bar">
             <div style="display:flex;align-items:center;gap:10px;">
               <span class="badge badge-accent">${escapeHtml(t('accounts.selectedCount', { count: state.selectedAccountIds.size }))}</span>
               <button type="button" class="btn btn-xs btn-ghost" id="bulk-select-all">${escapeHtml(t('accounts.selectAll'))}</button>
               <button type="button" class="btn btn-xs btn-ghost" id="bulk-clear">${escapeHtml(t('accounts.clearSelection'))}</button>
             </div>
             <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
               <button type="button" class="btn btn-xs btn-primary" id="bulk-launch" ${state.selectedAccountIds.size ? '' : 'disabled'}>${icon('play', 12)} ${escapeHtml(t('accounts.launchSelected'))}</button>
               <button type="button" class="btn btn-xs btn-danger" id="bulk-stop" ${state.selectedAccountIds.size ? '' : 'disabled'}>${icon('stop', 12)} ${escapeHtml(t('accounts.stopSelected'))}</button>
               <button type="button" class="btn btn-xs" id="bulk-tile" ${state.selectedAccountIds.size ? '' : 'disabled'}>${icon('grid', 12)} ${escapeHtml(t('accounts.tileSelected'))}</button>
               <button type="button" class="btn btn-xs btn-danger" id="bulk-del" ${state.selectedAccountIds.size ? '' : 'disabled'}>${icon('trash', 12)} ${escapeHtml(t('accounts.deleteSelected'))}</button>
             </div>
           </div>`
        : ''
    }

    <!-- Accounts Grid -->
    <div class="accounts-grid view-${state.accountsView}" id="accounts-grid">
      ${filtered.map((acc, idx) => renderAccountCard(acc, idx)).join('')}
      <button type="button" class="glass-card add-account-card stagger-item" id="btn-add-account-card" style="--stagger-delay:${Math.min(filtered.length * 28, 280)}ms;">
        <span class="add-account-icon">${icon('plus', 20)}</span>
        <div>
          <div style="font-weight:700;font-size:14px;color:var(--text-primary);">${escapeHtml(t('accounts.addAccount'))}</div>
          <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">${escapeHtml(t('accounts.addAccountHint'))}</div>
        </div>
      </button>
    </div>

    ${
      state.accounts.length > 0 && filtered.length === 0
        ? `<div class="glass-card empty-state" style="margin-top:14px;">
             <div class="arcane-watermark">${arcaneRingSvg(160)}</div>
             <p>${escapeHtml(t('accounts.emptySearch'))}</p>
           </div>`
        : ''
    }
  `;

  bindAccountsEvents(container);

  if (focusId) {
    const next = container.querySelector(`#${focusId}`);
    if (next) {
      next.focus();
      if (selStart !== null && selEnd !== null) next.setSelectionRange(selStart, selEnd);
    }
  }
}

export function patchAccountMetricsInPlace(deltas) {
  if (!Array.isArray(deltas)) return;
  for (const d of deltas) {
    const id = d.accountId;
    if (!id) continue;
    const esc = CSS.escape(id);
    const ramMb = d.ramMb ?? 0;
    const ramEl = document.querySelector(`[data-inst-ram="${esc}"]`);
    if (ramEl) ramEl.textContent = `· ${ramMb}MB`;
    const prevRamEl = document.querySelector(`[data-inst-preview-ram="${esc}"]`);
    if (prevRamEl) prevRamEl.textContent = `${ramMb} MB`;
    const healthEl = document.querySelector(`[data-inst-health="${esc}"]`);
    if (healthEl) {
      const isFg = Boolean(d.isForeground);
      const prio = d.cpuPriority || 'normal';
      healthEl.title = prio;
      healthEl.classList.toggle('badge-accent', prio === 'balanced');
      healthEl.classList.toggle('badge-running', prio !== 'balanced' && (isFg || prio === 'efficiency'));
      const label =
        prio === 'balanced'
          ? t('accounts.healthBalanced', { ram: ramMb })
          : isFg
          ? t('accounts.healthForeground')
          : prio === 'efficiency'
          ? t('accounts.healthEco', { ram: ramMb })
          : t('accounts.healthBackground', { ram: ramMb });
      healthEl.innerHTML = `${prio === 'efficiency' && !isFg ? icon('leaf', 11) + ' ' : ''}${escapeHtml(label)}`;
    }
  }
}

export function updateTelemetryDom(stats) {
  const cpuVal = document.getElementById('gauge-cpu-val');
  const cpuBar = document.getElementById('gauge-cpu-bar');
  const ramVal = document.getElementById('gauge-ram-val');
  const ramBar = document.getElementById('gauge-ram-bar');
  const gpuVal = document.getElementById('gauge-gpu-val');
  const gpuBar = document.getElementById('gauge-gpu-bar');

  if (cpuVal) tweenNumber(cpuVal, stats.cpuPercent, (v) => `${Math.round(v)}%`);
  if (cpuBar) {
    cpuBar.style.width = `${Math.min(100, Math.max(0, stats.cpuPercent))}%`;
    cpuBar.classList.toggle('warn', stats.cpuPercent > 80);
  }
  if (ramVal) tweenNumber(ramVal, stats.ramPercent, (v) => `${Math.round(v)}%`);
  if (ramBar) {
    ramBar.style.width = `${Math.min(100, Math.max(0, stats.ramPercent))}%`;
    ramBar.classList.toggle('warn', stats.ramPercent > 85);
  }
  if (gpuVal) tweenNumber(gpuVal, stats.gpuPercent, (v) => `${Math.round(v)}%`);
  if (gpuBar) {
    gpuBar.style.width = `${Math.min(100, Math.max(0, stats.gpuPercent))}%`;
    gpuBar.classList.toggle('warn', stats.gpuPercent > 85);
  }
}

function bindAccountsEvents(container) {
  // Global Target Bar
  const targetInput = container.querySelector('#global-target-input');
  targetInput?.addEventListener('input', () => {
    state.globalTargetInput = targetInput.value;
  });
  container.querySelector('#btn-clear-target')?.addEventListener('click', () => {
    state.globalTargetInput = '';
    targetInput.value = '';
    targetInput.focus();
  });
  container.querySelector('#btn-apply-all-target')?.addEventListener('click', async () => {
    const raw = targetInput.value.trim();
    try {
      const { placeId, serverLink } = await resolveTargetSafe(raw, invoke, () => {
        showToast({ kind: 'warning', title: t('accounts.applyAll'), message: t('accounts.targetFallbackWarn') });
      });
      state.accounts = await invoke('accounts_set_all_target', { placeId, serverLink });
      notify('accounts');
      showToast({ kind: 'success', title: t('accounts.applyAll'), message: serverLink ? 'VIP Link' : placeId || t('accounts.noTarget') });
    } catch (err) {
      showToast({ kind: 'error', title: 'Error', message: String(err?.message || err) });
    }
  });

  // Search, Filter, View Mode
  const searchEl = container.querySelector('#accounts-search-input');
  searchEl?.addEventListener('input', () => {
    const pos = searchEl.selectionStart;
    state.accountsSearch = searchEl.value;
    renderAccountsTab(container);
    const next = container.querySelector('#accounts-search-input');
    if (next) {
      next.focus();
      next.setSelectionRange(pos, pos);
    }
  });

  container.querySelectorAll('[data-acc-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.accountsFilter = btn.dataset.accFilter;
      renderAccountsTab(container);
      applyStaggerCascade(container);
    });
  });

  container.querySelectorAll('[data-acc-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.accountsView = btn.dataset.accView;
      try { localStorage.setItem('frieren_accounts_view', state.accountsView); } catch {}
      renderAccountsTab(container);
      applyStaggerCascade(container);
    });
  });

  // Quick Anti-AFK Toggle
  container.querySelector('#quick-antiafk')?.addEventListener('change', async (e) => {
    const antiAfkEnabled = e.target.checked;
    state.settings = await invoke('settings_save', { patch: { antiAfkEnabled } });
    notify('settings');
    showToast({ kind: 'info', title: t('accounts.antiAfk'), message: antiAfkEnabled ? 'ON' : 'OFF' });
  });

  // Quick Anti-Overload Toggle
  container.querySelector('#quick-anti-overload')?.addEventListener('change', async (e) => {
    const enabled = e.target.checked;
    try {
      state.settings = await invoke('perf_set_anti_overload', { enabled });
      const mx = await invoke('mixer_read').catch(() => null);
      if (mx) state.mixer = { ...state.mixer, ...mx };
      notify('settings');
      notify('mixer');
      renderAccountsTab(container);
      const modeLabel = state.settings.backgroundCpuMode === 'efficiency'
        ? 'EcoQoS'
        : state.settings.backgroundCpuMode === 'idle'
        ? 'BG Idle'
        : state.settings.backgroundCpuMode === 'below_normal'
        ? 'BG Below Normal'
        : 'Normal';
      showToast({
        kind: enabled ? 'success' : 'info',
        title: t('accounts.antiOverload'),
        message: enabled ? `${state.settings.farmFpsCap || 30} FPS · ${modeLabel}` : 'OFF',
      });
    } catch (err) {
      e.target.checked = !enabled;
      showToast({ kind: 'error', title: t('accounts.antiOverload'), message: String(err?.message || err) });
    }
  });

  // Quick Headless 2.0 (Ultra-Light AFK) Toggle
  container.querySelector('#quick-headless')?.addEventListener('change', async (e) => {
    const enabled = e.target.checked;
    try {
      state.settings = await invoke('perf_set_headless', { enabled });
      const mx = await invoke('mixer_read').catch(() => null);
      if (mx) state.mixer = { ...state.mixer, ...mx };
      notify('settings');
      notify('mixer');
      renderAccountsTab(container);
      showToast({
        kind: enabled ? 'success' : 'info',
        title: t('accounts.headlessQuick'),
        message: enabled
          ? `${state.settings.farmFpsCap || 12} FPS · Min ~0% GPU · ~${state.settings.ecoTargetRamMb || 160}MB`
          : 'OFF',
      });
    } catch (err) {
      e.target.checked = !enabled;
      showToast({ kind: 'error', title: t('accounts.headlessQuick'), message: String(err?.message || err) });
    }
  });

  // Quick RAM Lock (200-400 MB) Toggle
  container.querySelector('#quick-ram-lock')?.addEventListener('change', async (e) => {
    const enabled = e.target.checked;
    const targetMb = state.settings.ramLockMb || 200;
    try {
      state.settings = await invoke('perf_set_ram_lock', { enabled, targetMb });
      notify('settings');
      renderAccountsTab(container);
      showToast({
        kind: enabled ? 'success' : 'info',
        title: t('settings.ramLockTitle'),
        message: enabled ? t('accounts.ramLockBadge', { mb: state.settings.ramLockMb || 200 }) : 'OFF',
      });
    } catch (err) {
      e.target.checked = !enabled;
      showToast({ kind: 'error', title: t('settings.ramLockTitle'), message: String(err?.message || err) });
    }
  });

  // Quick Equal Multi-Tab Parity Toggle
  container.querySelector('#quick-equal-tabs')?.addEventListener('change', async (e) => {
    const equalTabMode = e.target.checked;
    state.settings = await invoke('settings_save', { patch: { equalTabMode } });
    notify('settings');
    renderAccountsTab(container);
    showToast({
      kind: equalTabMode ? 'success' : 'info',
      title: t('accounts.equalTabsQuick'),
      message: equalTabMode ? t('settings.equalTabModeOnToast') : 'OFF',
    });
  });

  // Quick Auto-Relaunch Toggle
  container.querySelector('#quick-autorelaunch')?.addEventListener('change', async (e) => {
    const autoRelaunch = e.target.checked;
    state.settings = await invoke('settings_save', { patch: { autoRelaunch } });
    notify('settings');
    renderAccountsTab(container);
    showToast({ kind: 'info', title: t('accounts.autoRelaunchQuick'), message: autoRelaunch ? 'ON' : 'OFF' });
  });

  // Launch All / Kill All
  container.querySelector('#btn-launch-all')?.addEventListener('click', async (e) => {
    const ids = state.accounts.filter((a) => !getInstance(a.id)).map((a) => a.id);
    if (!ids.length) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await invoke('roblox_launch_many', { accountIds: ids, placeId: null, serverLink: null });
      showToast({ kind: 'success', title: t('accounts.launchAll'), message: `${res.queued} accounts` });
    } catch (err) {
      showToast({ kind: 'error', title: t('accounts.launchAll'), message: String(err?.message || err) });
    } finally {
      btn.disabled = false;
    }
  });

  container.querySelector('#btn-kill-all')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await invoke('roblox_kill_all');
      showToast({ kind: 'warning', title: t('accounts.killAll'), message: `${res.killed} stopped` });
    } catch (err) {
      showToast({ kind: 'error', title: t('accounts.killAll'), message: String(err?.message || err) });
    } finally {
      btn.disabled = false;
    }
  });

  // Smart Multi-Screen Visual Grid Picker Popover
  container.querySelector('#btn-tile-popover')?.addEventListener('click', async (e) => {
    const anchor = e.currentTarget;
    const s = state.settings;
    const savedMode = String(s.tileMode || 'auto');
    const BUILTIN_MODES = new Set(['auto', 'grid:2x2', 'grid:3x2', 'grid:3x3', 'master', 'fixed']);
    const customMatch = /^grid:(\d+)x(\d+)$/i.exec(savedMode);
    let customCols = customMatch ? Math.max(1, Math.min(8, Number(customMatch[1]))) : 4;
    let customRows = customMatch ? Math.max(1, Math.min(8, Number(customMatch[2]))) : 2;
    let selectedMode = BUILTIN_MODES.has(savedMode) ? savedMode : 'custom-grid';
    let selectedMonitor = Number(s.tileMonitor ?? -1);
    const monitors = (await invoke('roblox_list_monitors').catch(() => [])) || [];

    const getSelectedMon = () => {
      if (selectedMonitor >= 0) return monitors.find((m) => m.index === selectedMonitor) || monitors[0] || null;
      return monitors.find((m) => m.primary) || monitors[0] || null;
    };

    const buildPresetsHtml = () => {
      const mon = getSelectedMon();
      const isPortrait = mon?.aspectClass === 'portrait';
      const masterSvg = isPortrait
        ? `<svg class="grid-preset-svg" viewBox="0 0 34 22" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><rect x="1.5" y="1.5" width="31" height="12" rx="1.4" fill="currentColor" fill-opacity="0.22"/><rect x="1.5" y="15.2" width="9.3" height="5.3" rx="1"/><rect x="12.3" y="15.2" width="9.3" height="5.3" rx="1"/><rect x="23.2" y="15.2" width="9.3" height="5.3" rx="1"/></svg>`
        : `<svg class="grid-preset-svg" viewBox="0 0 34 22" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><rect x="1.5" y="1.5" width="19" height="19" rx="1.4" fill="currentColor" fill-opacity="0.22"/><rect x="22.5" y="1.5" width="10" height="5.2" rx="1"/><rect x="22.5" y="8.4" width="10" height="5.2" rx="1"/><rect x="22.5" y="15.3" width="10" height="5.2" rx="1"/></svg>`;
      const presets = [
        {
          mode: 'auto',
          label: t('accounts.tilePresetAuto'),
          svg: `<svg class="grid-preset-svg" viewBox="0 0 34 22" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><rect x="1.5" y="1.5" width="14" height="9" rx="1.5" fill="currentColor" fill-opacity="0.22"/><rect x="18.5" y="1.5" width="14" height="9" rx="1.5"/><rect x="1.5" y="12.5" width="14" height="8" rx="1.5"/><rect x="18.5" y="12.5" width="14" height="8" rx="1.5" fill="currentColor" fill-opacity="0.18"/></svg>`,
        },
        {
          mode: 'grid:2x2',
          label: t('accounts.tilePreset2x2Full'),
          svg: `<svg class="grid-preset-svg" viewBox="0 0 34 22" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><rect x="1.5" y="1.5" width="14.5" height="8.5" rx="1.2"/><rect x="18" y="1.5" width="14.5" height="8.5" rx="1.2"/><rect x="1.5" y="12" width="14.5" height="8.5" rx="1.2"/><rect x="18" y="12" width="14.5" height="8.5" rx="1.2"/></svg>`,
        },
        {
          mode: 'grid:3x2',
          label: t('accounts.tilePreset3x2Full'),
          svg: `<svg class="grid-preset-svg" viewBox="0 0 34 22" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><rect x="1.5" y="1.5" width="9" height="8.5" rx="1"/><rect x="12.5" y="1.5" width="9" height="8.5" rx="1"/><rect x="23.5" y="1.5" width="9" height="8.5" rx="1"/><rect x="1.5" y="12" width="9" height="8.5" rx="1"/><rect x="12.5" y="12" width="9" height="8.5" rx="1"/><rect x="23.5" y="12" width="9" height="8.5" rx="1"/></svg>`,
        },
        {
          mode: 'grid:3x3',
          label: t('accounts.tilePreset3x3Full'),
          svg: `<svg class="grid-preset-svg" viewBox="0 0 34 22" fill="none" stroke="currentColor" stroke-width="1.1" aria-hidden="true"><rect x="1.5" y="1.5" width="9" height="5" rx="0.8"/><rect x="12.5" y="1.5" width="9" height="5" rx="0.8"/><rect x="23.5" y="1.5" width="9" height="5" rx="0.8"/><rect x="1.5" y="8.5" width="9" height="5" rx="0.8"/><rect x="12.5" y="8.5" width="9" height="5" rx="0.8"/><rect x="23.5" y="8.5" width="9" height="5" rx="0.8"/><rect x="1.5" y="15.5" width="9" height="5" rx="0.8"/><rect x="12.5" y="15.5" width="9" height="5" rx="0.8"/><rect x="23.5" y="15.5" width="9" height="5" rx="0.8"/></svg>`,
        },
        {
          mode: 'master',
          label: t('accounts.tilePresetMaster'),
          svg: masterSvg,
        },
        {
          mode: 'custom-grid',
          label: t('accounts.tilePresetCustomGrid'),
          svg: `<svg class="grid-preset-svg" viewBox="0 0 34 22" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><rect x="1.5" y="1.5" width="6.5" height="8.5" rx="0.9" fill="currentColor" fill-opacity="0.2"/><rect x="9.8" y="1.5" width="6.5" height="8.5" rx="0.9"/><rect x="18.1" y="1.5" width="6.5" height="8.5" rx="0.9"/><rect x="26.4" y="1.5" width="6.1" height="8.5" rx="0.9"/><rect x="1.5" y="12" width="6.5" height="8.5" rx="0.9"/><rect x="9.8" y="12" width="6.5" height="8.5" rx="0.9"/><rect x="18.1" y="12" width="6.5" height="8.5" rx="0.9"/><rect x="26.4" y="12" width="6.1" height="8.5" rx="0.9" fill="currentColor" fill-opacity="0.2"/></svg>`,
        },
        {
          mode: 'fixed',
          label: t('accounts.tilePresetFixed'),
          fullWidth: true,
          svg: `<svg class="grid-preset-svg" viewBox="0 0 34 22" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><rect x="1.5" y="1.5" width="31" height="19" rx="1.5" stroke-dasharray="2 2" opacity="0.45"/><rect x="3.5" y="3.5" width="10" height="7" rx="1" fill="currentColor" fill-opacity="0.22"/><rect x="15" y="3.5" width="10" height="7" rx="1"/></svg>`,
        },
      ];
      return presets
        .map(
          (pr) => `
          <button type="button" class="grid-preset-card ${selectedMode === pr.mode ? 'active' : ''}" data-tile-mode="${pr.mode}" ${pr.fullWidth ? 'style="grid-column:span 2;"' : ''}>
            ${pr.svg}
            <span class="grid-preset-label">${escapeHtml(pr.label)}</span>
          </button>`
        )
        .join('');
    };

    const monOptions = [
      `<option value="-1" ${selectedMonitor === -1 ? 'selected' : ''}>${escapeHtml(t('accounts.tileMonitorActive'))}</option>`,
      ...monitors.map((m) => {
        const dpiPct = Math.round((m.dpiScale || 1) * 100);
        const tag = m.primary ? ` · ${t('accounts.tileMonitorPrimary')}` : '';
        return `<option value="${m.index}" ${selectedMonitor === m.index ? 'selected' : ''}>#${m.index + 1} ${escapeHtml(m.workW + '×' + m.workH)} · ${dpiPct}% · ${escapeHtml(m.aspectClass || 'standard')}${escapeHtml(tag)}</option>`;
      }),
      ...(monitors.length > 1
        ? [`<option value="-2" ${selectedMonitor === -2 ? 'selected' : ''}>${escapeHtml(t('accounts.tileMonitorSpanAll'))} (${monitors.length})</option>`]
        : []),
    ].join('');

    openPopover(
      anchor,
      `
        <div style="font-weight:700;font-size:13.5px;display:flex;align-items:center;justify-content:space-between;gap:7px;">
          <span style="display:inline-flex;align-items:center;gap:7px;">${icon('grid', 15)} ${escapeHtml(t('accounts.tileTitle'))}</span>
          <span class="badge mono" id="pop-mon-badge">${escapeHtml(selectedMonitor === -2 ? `All (${monitors.length})` : getSelectedMon() ? `${getSelectedMon().workW}×${getSelectedMon().workH}` : 'Auto')}</span>
        </div>
        <div class="form-group">
          <label class="form-label" for="pop-tile-monitor">${escapeHtml(t('accounts.tileMonitorLabel'))}</label>
          <select id="pop-tile-monitor" class="select">${monOptions}</select>
        </div>
        <div class="grid-presets-grid" id="pop-grid-presets">${buildPresetsHtml()}</div>
        <div class="form-row-2 ${selectedMode === 'custom-grid' ? '' : 'hidden'}" id="pop-tile-custom-grid-row">
          <div class="form-group">
            <label class="form-label">${escapeHtml(t('accounts.tileCols'))}</label>
            <input id="pop-tile-cols" type="number" min="1" max="8" class="input mono" value="${customCols}" />
          </div>
          <div class="form-group">
            <label class="form-label">${escapeHtml(t('accounts.tileRows'))}</label>
            <input id="pop-tile-rows" type="number" min="1" max="8" class="input mono" value="${customRows}" />
          </div>
        </div>
        <div class="form-row-2 ${selectedMode === 'fixed' ? '' : 'hidden'}" id="pop-tile-fixed-row">
          <div class="form-group">
            <label class="form-label">${escapeHtml(t('accounts.tileWidth'))}</label>
            <input id="pop-tile-w" type="number" class="input mono" value="${s.tileWidth || 420}" />
          </div>
          <div class="form-group">
            <label class="form-label">${escapeHtml(t('accounts.tileHeight'))}</label>
            <input id="pop-tile-h" type="number" class="input mono" value="${s.tileHeight || 260}" />
          </div>
        </div>
        <div class="form-row-2">
          <div class="form-group">
            <label class="form-label">${escapeHtml(t('accounts.tileGap'))}</label>
            <input id="pop-tile-gap" type="number" class="input mono" value="${s.tileGap ?? 6}" />
          </div>
          <div class="form-group">
            <label class="form-label">${escapeHtml(t('accounts.tileCorner'))}</label>
            <select id="pop-tile-corner" class="select">
              <option value="0" ${s.tileCorner === 0 ? 'selected' : ''}>${escapeHtml(t('accounts.cornerTL'))}</option>
              <option value="1" ${s.tileCorner === 1 ? 'selected' : ''}>${escapeHtml(t('accounts.cornerTR'))}</option>
              <option value="2" ${s.tileCorner === 2 ? 'selected' : ''}>${escapeHtml(t('accounts.cornerBL'))}</option>
              <option value="3" ${s.tileCorner === 3 ? 'selected' : ''}>${escapeHtml(t('accounts.cornerBR'))}</option>
            </select>
          </div>
        </div>
        <div style="display:flex;gap:7px;">
          <button type="button" class="btn btn-sm btn-primary" style="flex:1;" id="pop-do-tile">${escapeHtml(t('accounts.applyTile'))}</button>
          <button type="button" class="btn btn-sm btn-ghost" id="pop-do-untile">${escapeHtml(t('accounts.untile'))}</button>
        </div>
      `,
      (panel) => {
        const customGridRow = panel.querySelector('#pop-tile-custom-grid-row');
        const fixedRow = panel.querySelector('#pop-tile-fixed-row');
        const presetsHost = panel.querySelector('#pop-grid-presets');
        const monBadge = panel.querySelector('#pop-mon-badge');
        const monSel = panel.querySelector('#pop-tile-monitor');

        const resolveEffectiveMode = () => {
          if (selectedMode === 'custom-grid') {
            const c = Math.max(1, Math.min(8, Math.round(Number(panel.querySelector('#pop-tile-cols')?.value || 4))));
            const r = Math.max(1, Math.min(8, Math.round(Number(panel.querySelector('#pop-tile-rows')?.value || 2))));
            return `grid:${c}x${r}`;
          }
          return selectedMode;
        };

        const applyTile = async () => {
          const effectiveMode = resolveEffectiveMode();
          const width = Number(panel.querySelector('#pop-tile-w')?.value || s.tileWidth || 420);
          const height = Number(panel.querySelector('#pop-tile-h')?.value || s.tileHeight || 260);
          const gap = Number(panel.querySelector('#pop-tile-gap')?.value ?? 6);
          const corner = Number(panel.querySelector('#pop-tile-corner')?.value || 0);
          state.settings = await invoke('settings_save', {
            patch: { tileMode: effectiveMode, tileMonitor: selectedMonitor, tileWidth: width, tileHeight: height, tileGap: gap, tileCorner: corner },
          });
          const ids = state.instances.map((i) => i.accountId);
          const res = await invoke('roblox_tile', { accountIds: ids, width, height, corner, gap, append: false, mode: effectiveMode, monitor: selectedMonitor });
          showToast({ kind: 'success', title: t('accounts.tileWindows'), message: `${res.placed} windows · ${effectiveMode}` });
          closePopover();
        };

        const bindPresetClicks = () => {
          presetsHost?.querySelectorAll('[data-tile-mode]').forEach((b) => {
            b.addEventListener('click', () => {
              selectedMode = b.dataset.tileMode;
              presetsHost.querySelectorAll('[data-tile-mode]').forEach((x) => x.classList.toggle('active', x.dataset.tileMode === selectedMode));
              customGridRow?.classList.toggle('hidden', selectedMode !== 'custom-grid');
              fixedRow?.classList.toggle('hidden', selectedMode !== 'fixed');
            });
            b.addEventListener('dblclick', () => {
              selectedMode = b.dataset.tileMode;
              applyTile();
            });
          });
        };

        monSel?.addEventListener('change', () => {
          selectedMonitor = Number(monSel.value);
          const mon = getSelectedMon();
          if (monBadge) monBadge.textContent = selectedMonitor === -2 ? `All (${monitors.length})` : mon ? `${mon.workW}×${mon.workH}` : 'Auto';
          if (presetsHost) {
            presetsHost.innerHTML = buildPresetsHtml();
            bindPresetClicks();
          }
        });

        bindPresetClicks();
        panel.querySelector('#pop-do-tile')?.addEventListener('click', applyTile);
        panel.querySelector('#pop-do-untile')?.addEventListener('click', async () => {
          const res = await invoke('roblox_untile');
          showToast({ kind: 'info', title: t('accounts.untile'), message: `${res.restored} restored` });
          closePopover();
        });
      }
    );
  });

  // Performance Popover
  container.querySelector('#btn-perf-popover')?.addEventListener('click', (e) => {
    const s = state.settings;
    openPopover(
      e.currentTarget,
      `
        <div style="font-weight:700;font-size:13.5px;display:flex;align-items:center;gap:7px;">${icon('zap', 15)} ${escapeHtml(t('accounts.perfTitle'))}</div>
        <div style="display:flex;flex-direction:column;gap:8px;padding:8px 10px;border-radius:10px;background:var(--glass-input);border:1px solid ${s.ramLockEnabled ? 'var(--accent-border)' : 'var(--glass-border)'};">
          <label style="display:flex;align-items:center;justify-content:space-between;gap:10px;cursor:pointer;">
            <span style="font-size:12.5px;font-weight:600;display:flex;align-items:center;gap:5px;color:var(--accent);">${icon('lock', 13)} ${escapeHtml(t('settings.ramLockTitle'))}</span>
            <span class="lb-switch">
              <input type="checkbox" id="pop-ram-lock" ${s.ramLockEnabled ? 'checked' : ''} />
              <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
            </span>
          </label>
          <div style="display:flex;align-items:center;gap:8px;">
            <input type="range" id="pop-ram-lock-mb" class="lb-slider" min="200" max="400" step="10" value="${s.ramLockMb || 200}" />
            <span class="mono" style="font-size:11.5px;min-width:48px;text-align:right;" id="pop-ram-lock-val">${s.ramLockMb || 200}MB</span>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-radius:10px;background:var(--glass-input);border:1px solid var(--glass-border);">
          <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;font-weight:600;">
            <span style="display:inline-flex;align-items:center;gap:5px;">${icon('cpu', 13)} ${escapeHtml(t('accounts.bgCpuCapShort'))}</span>
            <span class="mono" id="pop-bg-cpu-val">${(s.bgCpuCapPercent ?? 15) === 0 ? escapeHtml(t('accounts.offLabel')) : `${s.bgCpuCapPercent ?? 15}%`}</span>
          </div>
          <input type="range" id="pop-bg-cpu-cap" class="lb-slider" min="0" max="50" step="5" value="${Math.min(50, s.bgCpuCapPercent ?? 15)}" />
        </div>
        <label style="display:flex;align-items:center;justify-content:space-between;gap:10px;cursor:pointer;">
          <div>
            <div style="font-size:12.5px;font-weight:600;display:flex;align-items:center;gap:5px;color:var(--accent);">${icon('sliders', 13)} ${escapeHtml(t('settings.equalTabMode'))}</div>
            <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(t('settings.equalTabModeShort'))}</div>
          </div>
          <span class="lb-switch">
            <input type="checkbox" id="pop-equal-tabs" ${s.equalTabMode !== false ? 'checked' : ''} />
            <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
          </span>
        </label>
        <label style="display:flex;align-items:center;justify-content:space-between;gap:10px;cursor:pointer;">
          <div>
            <div style="font-size:12.5px;font-weight:600;display:flex;align-items:center;gap:5px;color:var(--success);">${icon('leaf', 13)} ${escapeHtml(t('settings.efficiencyMode'))}</div>
            <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(t('settings.efficiencyModeDesc'))}</div>
          </div>
          <span class="lb-switch">
            <input type="checkbox" id="pop-efficiency-mode" ${s.efficiencyMode ? 'checked' : ''} />
            <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
          </span>
        </label>
        <label style="display:flex;align-items:center;justify-content:space-between;gap:10px;cursor:pointer;">
          <div>
            <div style="font-size:12.5px;font-weight:600;">${escapeHtml(t('settings.antiOverloadMode'))}</div>
            <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(t('settings.antiOverloadDesc'))}</div>
          </div>
          <span class="lb-switch">
            <input type="checkbox" id="pop-anti-overload" ${s.antiOverloadMode ? 'checked' : ''} />
            <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
          </span>
        </label>
        <label style="display:flex;align-items:center;justify-content:space-between;gap:10px;cursor:pointer;">
          <div>
            <div style="font-size:12.5px;font-weight:600;">${escapeHtml(t('accounts.adaptiveCpu'))}</div>
            <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(t('accounts.adaptiveCpuDesc'))}</div>
          </div>
          <span class="lb-switch">
            <input type="checkbox" id="pop-adaptive-cpu" ${s.adaptiveCpu ? 'checked' : ''} />
            <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
          </span>
        </label>
        <label style="display:flex;align-items:center;justify-content:space-between;gap:10px;cursor:pointer;">
          <div>
            <div style="font-size:12.5px;font-weight:600;">${escapeHtml(t('accounts.autoRamTrim'))}</div>
            <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(t('accounts.autoRamTrimDesc', { min: s.ramTrimIntervalMin }))}</div>
          </div>
          <span class="lb-switch">
            <input type="checkbox" id="pop-ram-trim" ${s.autoRamTrim ? 'checked' : ''} />
            <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
          </span>
        </label>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:7px;margin-top:4px;">
          <button type="button" class="btn btn-sm btn-soft" id="pop-minimize-inactive">${icon('minimize2', 14)} ${escapeHtml(t('accounts.minimizeInactive'))}</button>
          <button type="button" class="btn btn-sm btn-soft" id="pop-clear-standby">${icon('ram', 14)} ${escapeHtml(t('accounts.clearStandbyRam'))}</button>
          <button type="button" class="btn btn-sm" id="pop-trim-now">${icon('zap', 14)} ${escapeHtml(t('accounts.trimNow'))}</button>
          <button type="button" class="btn btn-sm" id="pop-clear-cache">${icon('trash', 14)} Cache</button>
        </div>
      `,
      (panel) => {
        syncAllSliders(panel);
        const popCpuSlider = panel.querySelector('#pop-bg-cpu-cap');
        const popCpuVal = panel.querySelector('#pop-bg-cpu-val');
        popCpuSlider?.addEventListener('input', () => {
          const v = Number(popCpuSlider.value);
          if (popCpuVal) popCpuVal.textContent = v === 0 ? t('accounts.offLabel') : `${v}%`;
          popCpuSlider.style.setProperty('--fill', `${(v / 50) * 100}%`);
        });
        popCpuSlider?.addEventListener('change', async () => {
          const raw = Number(popCpuSlider.value);
          const bgCpuCapPercent = raw === 0 ? 0 : Math.max(10, raw);
          state.settings = await invoke('settings_save', { patch: { bgCpuCapPercent } });
          notify('settings');
        });
        panel.querySelector('#pop-minimize-inactive')?.addEventListener('click', async () => {
          try {
            const res = await invoke('roblox_minimize_inactive');
            showToast({ kind: 'success', title: t('accounts.minimizeInactive'), message: `${res?.minimized || 0} windows` });
          } catch (err) {
            showToast({ kind: 'error', title: t('accounts.minimizeInactive'), message: String(err?.message || err) });
          }
          closePopover();
        });
        const popRamSlider = panel.querySelector('#pop-ram-lock-mb');
        const popRamVal = panel.querySelector('#pop-ram-lock-val');
        popRamSlider?.addEventListener('input', () => {
          const v = Number(popRamSlider.value);
          if (popRamVal) popRamVal.textContent = `${v}MB`;
          popRamSlider.style.setProperty('--fill', `${((v - 200) / 200) * 100}%`);
        });
        popRamSlider?.addEventListener('change', async () => {
          const targetMb = Number(popRamSlider.value);
          state.settings = await invoke('perf_set_ram_lock', { enabled: state.settings.ramLockEnabled, targetMb });
          notify('settings');
          renderAccountsTab(container);
        });
        panel.querySelector('#pop-ram-lock')?.addEventListener('change', async (ev) => {
          const targetMb = Number(popRamSlider?.value || state.settings.ramLockMb || 200);
          state.settings = await invoke('perf_set_ram_lock', { enabled: ev.target.checked, targetMb });
          notify('settings');
          renderAccountsTab(container);
        });
        panel.querySelector('#pop-clear-standby')?.addEventListener('click', async () => {
          try {
            const res = await invoke('perf_clear_ram_cache');
            showToast({ kind: 'success', title: t('accounts.clearStandbyRam'), message: res?.message || 'OK' });
          } catch (err) {
            showToast({ kind: 'error', title: t('accounts.clearStandbyRam'), message: String(err?.message || err) });
          }
          closePopover();
        });
        panel.querySelector('#pop-equal-tabs')?.addEventListener('change', async (ev) => {
          state.settings = await invoke('settings_save', { patch: { equalTabMode: ev.target.checked } });
          notify('settings');
          renderAccountsTab(container);
        });
        panel.querySelector('#pop-efficiency-mode')?.addEventListener('change', async (ev) => {
          state.settings = await invoke('settings_save', { patch: { efficiencyMode: ev.target.checked, backgroundCpuMode: ev.target.checked ? 'efficiency' : 'below_normal' } });
          notify('settings');
        });
        panel.querySelector('#pop-anti-overload')?.addEventListener('change', async (ev) => {
          state.settings = await invoke('perf_set_anti_overload', { enabled: ev.target.checked });
          const mx = await invoke('mixer_read').catch(() => null);
          if (mx) state.mixer = { ...state.mixer, ...mx };
          notify('settings');
          notify('mixer');
          renderAccountsTab(container);
        });
        panel.querySelector('#pop-adaptive-cpu')?.addEventListener('change', async (ev) => {
          state.settings = await invoke('settings_save', { patch: { adaptiveCpu: ev.target.checked } });
          notify('settings');
        });
        panel.querySelector('#pop-ram-trim')?.addEventListener('change', async (ev) => {
          state.settings = await invoke('settings_save', { patch: { autoRamTrim: ev.target.checked } });
          notify('settings');
        });
        panel.querySelector('#pop-trim-now')?.addEventListener('click', async () => {
          const res = await invoke('roblox_trim_memory', { accountId: null });
          showToast({ kind: 'success', title: t('accounts.trimNow'), message: `${res.trimmed} processes trimmed` });
          closePopover();
        });
        panel.querySelector('#pop-clear-cache')?.addEventListener('click', async () => {
          const res = await invoke('roblox_clear_cache');
          showToast({ kind: 'success', title: t('accounts.clearCache'), message: `${Number(res.freedMb || 0).toFixed(1)} MB freed` });
          closePopover();
        });
      }
    );
  });

  // Multi-Select Toggle & Bulk Actions
  container.querySelector('#btn-multi-toggle')?.addEventListener('click', () => {
    state.multiSelectMode = !state.multiSelectMode;
    if (!state.multiSelectMode) state.selectedAccountIds.clear();
    renderAccountsTab(container);
  });

  container.querySelectorAll('[data-select-acc]').forEach((cb) => {
    cb.addEventListener('change', () => {
      if (cb.checked) state.selectedAccountIds.add(cb.dataset.selectAcc);
      else state.selectedAccountIds.delete(cb.dataset.selectAcc);
      renderAccountsTab(container);
    });
  });

  container.querySelector('#bulk-select-all')?.addEventListener('click', () => {
    getFilteredAccounts().forEach((a) => state.selectedAccountIds.add(a.id));
    renderAccountsTab(container);
  });
  container.querySelector('#bulk-clear')?.addEventListener('click', () => {
    state.selectedAccountIds.clear();
    renderAccountsTab(container);
  });
  container.querySelector('#bulk-launch')?.addEventListener('click', async () => {
    const ids = Array.from(state.selectedAccountIds);
    const res = await invoke('roblox_launch_many', { accountIds: ids, placeId: null, serverLink: null });
    showToast({ kind: 'success', title: t('accounts.launchSelected'), message: `${res.queued} queued` });
  });
  container.querySelector('#bulk-stop')?.addEventListener('click', async () => {
    const ids = Array.from(state.selectedAccountIds);
    await Promise.allSettled(ids.map((accountId) => invoke('roblox_stop_one', { accountId })));
    showToast({ kind: 'warning', title: t('accounts.stopSelected'), message: `${ids.length} stopped` });
  });
  container.querySelector('#bulk-tile')?.addEventListener('click', async () => {
    const s = state.settings;
    const res = await invoke('roblox_tile', {
      accountIds: Array.from(state.selectedAccountIds),
      width: s.tileWidth,
      height: s.tileHeight,
      corner: s.tileCorner,
      gap: s.tileGap,
      append: false,
      mode: s.tileMode || 'auto',
      monitor: s.tileMonitor ?? -1,
    });
    showToast({ kind: 'success', title: t('accounts.tileSelected'), message: `${res.placed} tiled` });
  });
  container.querySelector('#bulk-del')?.addEventListener('click', () => {
    const ids = Array.from(state.selectedAccountIds);
    openConfirm({
      title: t('accounts.deleteSelected'),
      message: `${ids.length} accounts`,
      onConfirm: async () => {
        for (const id of ids) await invoke('accounts_remove', { id });
        state.selectedAccountIds.clear();
        state.accounts = await invoke('accounts_load');
        notify('accounts');
      },
    });
  });

  // Add Account Card & Header Bulk Import Button
  container.querySelector('#btn-bulk-import-open')?.addEventListener('click', () => openAddAccountModal({ initialMode: 'bulk' }));
  container.querySelector('#btn-add-account-card')?.addEventListener('click', () => openAddAccountModal());

  // Card Buttons
  container.querySelectorAll('[data-acc-launch]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const acc = state.accounts.find((a) => a.id === btn.dataset.accLaunch);
      if (!acc) return;
      btn.disabled = true;
      try {
        await invoke('roblox_launch', { accountId: acc.id, placeId: acc.placeId || null, serverLink: acc.serverLink || null, jobId: acc.jobId || null });
        showToast({ kind: 'success', title: acc.username, message: t('accounts.statusRunning') });
      } catch (err) {
        showToast({ kind: 'error', title: acc.username, message: String(err?.message || err) });
      } finally {
        btn.disabled = false;
      }
    });
  });

  container.querySelectorAll('[data-acc-stop]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await invoke('roblox_stop_one', { accountId: btn.dataset.accStop });
    });
  });

  container.querySelectorAll('[data-acc-relaunch]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const acc = state.accounts.find((a) => a.id === btn.dataset.accRelaunch);
      btn.disabled = true;
      try {
        await invoke('roblox_relaunch', { accountId: btn.dataset.accRelaunch });
        showToast({ kind: 'info', title: acc?.username || 'Roblox', message: t('accounts.relaunchNow') });
      } catch (err) {
        showToast({ kind: 'error', title: acc?.username || 'Roblox', message: String(err?.message || err) });
      } finally {
        btn.disabled = false;
      }
    });
  });

  container.querySelectorAll('[data-acc-win]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await invoke('roblox_window_action', { accountId: btn.dataset.id, action: btn.dataset.accWin, width: null, height: null });
    });
  });

  container.querySelectorAll('[data-acc-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const acc = state.accounts.find((a) => a.id === btn.dataset.accEdit);
      if (acc) openEditAccountModal(acc);
    });
  });

  container.querySelectorAll('[data-acc-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const acc = state.accounts.find((a) => a.id === btn.dataset.accDel);
      if (!acc) return;
      openConfirm({
        title: t('accounts.delete'),
        message: t('modals.confirmDeleteAcc', { name: acc.username }),
        onConfirm: async () => {
          await invoke('accounts_remove', { id: acc.id });
          state.accounts = await invoke('accounts_load');
          notify('accounts');
        },
      });
    });
  });

  // Right-click Context Menu on Account Cards
  container.querySelectorAll('.account-card[data-acc-id]').forEach((card) => {
    card.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const acc = state.accounts.find((a) => a.id === card.dataset.accId);
      if (!acc) return;
      const inst = getInstance(acc.id);
      const items = [
        inst
          ? { icon: 'stop', label: t('accounts.stop'), danger: true, onClick: () => invoke('roblox_stop_one', { accountId: acc.id }) }
          : {
              icon: 'play',
              label: t('accounts.launch'),
              onClick: () => invoke('roblox_launch', { accountId: acc.id, placeId: acc.placeId || null, serverLink: acc.serverLink || null, jobId: null }),
            },
        ...(inst
          ? [
              { sep: true },
              {
                icon: 'refresh',
                label: t('accounts.relaunchNow'),
                onClick: () => invoke('roblox_relaunch', { accountId: acc.id }).catch((err) => showToast({ kind: 'error', title: acc.username, message: String(err?.message || err) })),
              },
              { icon: 'crosshair', label: t('accounts.focus'), onClick: () => invoke('roblox_window_action', { accountId: acc.id, action: 'focus', width: null, height: null }) },
              { icon: 'minimize2', label: t('accounts.smallWin'), onClick: () => invoke('roblox_window_action', { accountId: acc.id, action: 'small', width: state.settings.tileWidth, height: state.settings.tileHeight }) },
              { icon: 'minus', label: t('accounts.minimizeWin'), onClick: () => invoke('roblox_window_action', { accountId: acc.id, action: 'min', width: null, height: null }) },
              {
                icon: inst.hidden ? 'eye' : 'eye-off',
                label: inst.hidden ? t('accounts.unhide') : t('accounts.hide'),
                onClick: () => invoke('roblox_window_action', { accountId: acc.id, action: inst.hidden ? 'unhide' : 'hide', width: null, height: null }),
              },
              {
                icon: 'ram',
                label: t('accounts.trimNow'),
                onClick: async () => {
                  await invoke('roblox_trim_memory', { accountId: acc.id });
                  showToast({ kind: 'success', title: acc.username, message: t('accounts.trimNow') });
                },
              },
            ]
          : []),
        { sep: true },
        {
          icon: 'copy',
          label: `Copy User ID (${acc.userId})`,
          onClick: async () => {
            await navigator.clipboard?.writeText(String(acc.userId));
            showToast({ kind: 'info', title: t('common.copied'), message: String(acc.userId) });
          },
        },
        {
          icon: 'external-link',
          label: 'Roblox Profile',
          onClick: () => invoke('open_external', { url: `https://www.roblox.com/users/${acc.userId}/profile` }),
        },
        { icon: 'edit', label: t('accounts.edit'), onClick: () => openEditAccountModal(acc) },
        {
          icon: 'trash',
          label: t('accounts.delete'),
          danger: true,
          onClick: () =>
            openConfirm({
              title: t('accounts.delete'),
              message: t('modals.confirmDeleteAcc', { name: acc.username }),
              onConfirm: async () => {
                await invoke('accounts_remove', { id: acc.id });
                state.accounts = await invoke('accounts_load');
                notify('accounts');
              },
            }),
        },
      ];
      openContextMenu(e.clientX, e.clientY, items);
    });
  });

  // Drag-and-drop Account Reordering (persists via accounts_reorder)
  let dragAccId = null;
  container.querySelectorAll('.account-card[data-acc-id]').forEach((card) => {
    card.addEventListener('dragstart', (e) => {
      dragAccId = card.dataset.accId;
      card.style.opacity = '0.55';
      e.dataTransfer.effectAllowed = 'move';
    });
    card.addEventListener('dragend', () => {
      card.style.opacity = '';
      dragAccId = null;
    });
    card.addEventListener('dragover', (e) => {
      if (!dragAccId || dragAccId === card.dataset.accId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
    });
    card.addEventListener('drop', async (e) => {
      e.preventDefault();
      const targetId = card.dataset.accId;
      if (!dragAccId || dragAccId === targetId) return;
      const fromIdx = state.accounts.findIndex((a) => a.id === dragAccId);
      const toIdx = state.accounts.findIndex((a) => a.id === targetId);
      if (fromIdx < 0 || toIdx < 0) return;
      const [moved] = state.accounts.splice(fromIdx, 1);
      state.accounts.splice(toIdx, 0, moved);
      const ids = state.accounts.map((a) => a.id);
      renderAccountsTab(container);
      await invoke('accounts_reorder', { ids }).catch(() => {});
    });
  });
}
