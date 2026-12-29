// Frieren Manager — Main Frontend Bootstrapper & Orchestrator

import { invoke, listen, isTauri } from './api.js';
import { icon, arcaneRingSvg, frierenEmblemSvg } from './icons.js';
import { t, setLang } from './i18n.js';
import { state, subscribe, notify, DEFAULT_SETTINGS } from './state.js';
import {
  moveLiquidPill,
  transitionTabs,
  initCursorSpotlight,
  initClickRipple,
  initCustomSelects,
  manaEngine,
  showToast,
  applyStaggerCascade,
} from './motion.js';
import { closeAllOverlays, openHelpModal } from './components/modals.js';
import { renderAccountsTab, updateTelemetryDom, patchAccountMetricsInPlace } from './components/tab-accounts.js';
import { renderGroupsTab } from './components/tab-groups.js';
import { renderChartsTab, loadCharts } from './components/tab-charts.js';
import { renderHuntTab } from './components/tab-hunt.js';
import { renderMixerTab } from './components/tab-mixer.js';
import { renderTrackingTab } from './components/tab-tracking.js';
import { renderSettingsTab, applyVisualSettings } from './components/tab-settings.js';
import { renderLogsTab, appendLogEntryDom } from './components/tab-logs.js';

const TAB_ORDER = [
  { id: 'accounts', icon: 'users' },
  { id: 'groups', icon: 'layers' },
  { id: 'charts', icon: 'flame' },
  { id: 'hunt', icon: 'moon' },
  { id: 'mixer', icon: 'sliders' },
  { id: 'tracking', icon: 'radar' },
  { id: 'settings', icon: 'settings' },
  { id: 'logs', icon: 'terminal' },
];

let previewTimer = null;

function renderTitlebarChrome() {
  const navBar = document.getElementById('nav-pill-bar');
  const pill = document.getElementById('nav-liquid-pill');

  TAB_ORDER.forEach((tab) => {
    const btn = navBar?.querySelector(`[data-tab="${tab.id}"]`);
    if (!btn) return;
    const label = t(`tabs.${tab.id}`);
    const runningBadge = tab.id === 'accounts' && state.instances.length > 0
      ? `<span class="nav-badge">${state.instances.length}</span>`
      : '';
    btn.dataset.tooltip = label;
    btn.setAttribute('aria-label', label);
    btn.innerHTML = `${icon(tab.icon, 16)}<span class="nav-label">${label}</span>${runningBadge}`;
  });

  // Emblem fallback if PNG missing
  const emblemImg = document.getElementById('brand-emblem-img');
  if (emblemImg) {
    emblemImg.onerror = () => {
      const wrap = document.getElementById('brand-emblem');
      if (wrap) wrap.innerHTML = frierenEmblemSvg(28);
    };
  }

  const brandTitleEl = document.querySelector('.brand-title');
  if (brandTitleEl) {
    brandTitleEl.textContent = String(state.settings.customBrandTitle || '').trim() || t('appName');
  }

  // Demo badge outside Tauri
  const demoChip = document.getElementById('demo-mode-chip');
  if (demoChip) {
    demoChip.classList.toggle('hidden', isTauri());
    demoChip.innerHTML = `${icon('sparkles', 12)} <span>${t('demoBadge')}</span>`;
  }

  // Help & Window controls icons
  const helpBtn = document.getElementById('btn-help');
  if (helpBtn) {
    helpBtn.innerHTML = icon('help', 16);
    helpBtn.title = t('helpTooltip');
    helpBtn.setAttribute('aria-label', t('helpTooltip'));
  }
  const minBtn = document.getElementById('btn-win-min');
  if (minBtn) {
    minBtn.innerHTML = icon('minus', 15);
    minBtn.setAttribute('aria-label', t('minimize'));
  }
  const maxBtn = document.getElementById('btn-win-max');
  if (maxBtn) {
    maxBtn.innerHTML = icon('maximize', 13);
    maxBtn.setAttribute('aria-label', t('maximize'));
  }
  const closeBtn = document.getElementById('btn-win-close');
  if (closeBtn) {
    closeBtn.innerHTML = icon('x', 15);
    closeBtn.setAttribute('aria-label', t('close'));
  }

  updateHelperBadge();

  requestAnimationFrame(() => {
    const activeBtn = navBar?.querySelector(`[data-tab="${state.activeTab}"]`);
    moveLiquidPill(navBar, pill, activeBtn, false);
  });
}

function updateHelperBadge() {
  const chip = document.getElementById('helper-status-chip');
  const label = document.getElementById('helper-status-label');
  if (!chip || !label) return;
  const ready = Boolean(state.stats.helperReady && state.stats.mutexHeld);
  chip.classList.toggle('ready', ready);
  chip.classList.toggle('offline', !ready);
  chip.querySelector('.status-dot')?.classList.toggle('live', ready);
  const helperUp = Boolean(state.stats.helperReady);
  label.textContent = ready ? t('helperReady') : (helperUp ? t('helperMutexFree') : t('helperOffline'));
  chip.title = state.helperMessage || label.textContent;
}

function renderPanel(tabId) {
  const el = document.getElementById(`panel-${tabId}`);
  if (!el) return;
  switch (tabId) {
    case 'accounts': renderAccountsTab(el); break;
    case 'groups': renderGroupsTab(el); break;
    case 'charts': renderChartsTab(el); break;
    case 'hunt': renderHuntTab(el); break;
    case 'mixer': renderMixerTab(el); break;
    case 'tracking': renderTrackingTab(el); break;
    case 'settings': renderSettingsTab(el); break;
    case 'logs': renderLogsTab(el); break;
  }
}

function renderAllTabs() {
  TAB_ORDER.forEach((tab) => renderPanel(tab.id));
}

export function switchTab(nextTabId, animate = true) {
  if (!TAB_ORDER.some((x) => x.id === nextTabId)) return;
  const prevTabId = state.activeTab;
  if (prevTabId === nextTabId && animate) return;

  const fromIdx = TAB_ORDER.findIndex((x) => x.id === prevTabId);
  const toIdx = TAB_ORDER.findIndex((x) => x.id === nextTabId);
  const dir = toIdx >= fromIdx ? 1 : -1;

  state.activeTab = nextTabId;
  closeAllOverlays();

  const navBar = document.getElementById('nav-pill-bar');
  const pill = document.getElementById('nav-liquid-pill');
  navBar?.querySelectorAll('.nav-tab-btn').forEach((btn) => {
    const active = btn.dataset.tab === nextTabId;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
    if (active) moveLiquidPill(navBar, pill, btn, animate);
  });

  renderPanel(nextTabId);

  const fromPanel = document.getElementById(`panel-${prevTabId}`);
  const toPanel = document.getElementById(`panel-${nextTabId}`);
  transitionTabs(fromPanel, toPanel, dir);

  if (nextTabId === 'charts' && state.games.length === 0) {
    loadCharts(false);
  }
}

function wireChromeEvents() {
  const navBar = document.getElementById('nav-pill-bar');
  const pill = document.getElementById('nav-liquid-pill');

  navBar?.querySelectorAll('.nav-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab, true));
  });

  // Reposition Liquid Pill cleanly on window resize
  if (navBar && window.ResizeObserver) {
    const ro = new ResizeObserver(() => {
      const activeBtn = navBar.querySelector(`[data-tab="${state.activeTab}"]`);
      moveLiquidPill(navBar, pill, activeBtn, false);
    });
    ro.observe(navBar);
  }

  document.getElementById('btn-help')?.addEventListener('click', () => openHelpModal());
  document.getElementById('btn-win-min')?.addEventListener('click', () => invoke('window_minimize'));
  document.getElementById('btn-win-max')?.addEventListener('click', () => invoke('window_toggle_maximize'));
  document.getElementById('btn-win-close')?.addEventListener('click', () => invoke('window_close'));

  // Global Keyboard Shortcuts: 1-7 tabs, Ctrl+F on Logs, Escape closes overlays
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeAllOverlays();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && state.activeTab === 'logs') {
      e.preventDefault();
      const inp = document.getElementById('logs-search-input');
      inp?.focus();
      inp?.select();
      return;
    }

    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.getElementById('modal-host')?.children.length) return;
    if (!document.getElementById('vault-lock-overlay')?.classList.contains('hidden')) return;

    const num = Number(e.key);
    if (num >= 1 && num <= TAB_ORDER.length) {
      switchTab(TAB_ORDER[num - 1].id, true);
    }
  });
}

async function handleVaultLockIfNeeded() {
  const enc = (await invoke('enc_status')) || state.encStatus;
  state.encStatus = enc;
  if (enc.loadError) {
    showToast({
      kind: 'error',
      title: t('modals.vaultCorruptTitle'),
      message: t('modals.vaultCorruptMsg', { err: enc.loadError }),
      duration: 9000,
    });
  }
  if (!enc.locked) return;

  const overlay = document.getElementById('vault-lock-overlay');
  const ring = document.getElementById('lock-arcane-ring');
  const titleEl = document.getElementById('lock-title');
  const subEl = document.getElementById('lock-subtitle');
  const inputEl = document.getElementById('vault-password-input');
  const errEl = document.getElementById('vault-lock-error');
  const btnEl = document.getElementById('vault-unlock-btn');
  const form = document.getElementById('vault-unlock-form');

  if (ring) ring.innerHTML = arcaneRingSvg(220);
  if (titleEl) titleEl.textContent = t('lock.title');
  if (subEl) subEl.textContent = t('lock.subtitle');
  if (inputEl) inputEl.placeholder = t('lock.placeholder');
  if (btnEl) btnEl.innerHTML = `${icon('unlock', 15)} <span>${t('lock.unlock')}</span>`;
  overlay?.classList.remove('hidden');
  inputEl?.focus();

  return new Promise((resolve) => {
    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const password = inputEl.value;
      errEl.textContent = '';
      try {
        const res = await invoke('enc_unlock', { password });
        if (res?.ok) {
          state.encStatus.locked = false;
          overlay.classList.add('hidden');
          showToast({ kind: 'success', title: t('appName'), message: t('lock.unlocked') });
          resolve();
        } else {
          errEl.textContent = t('lock.wrongPassword');
          inputEl.select();
        }
      } catch (err) {
        errEl.textContent = String(err?.message || err);
      }
    });
  });
}

async function hydrateData() {
  const [appInfo, accounts, groups, instances, stats, mixer, fflags, installs, logs] = await Promise.all([
    invoke('app_info').catch(() => state.appInfo),
    invoke('accounts_load').catch(() => []),
    invoke('groups_load').catch(() => []),
    invoke('instances_status').catch(() => []),
    invoke('system_stats').catch(() => state.stats),
    invoke('mixer_read').catch(() => state.mixer),
    invoke('fflags_read').catch(() => state.fflagsMeta),
    invoke('roblox_list_installs').catch(() => []),
    invoke('logs_list').catch(() => []),
  ]);

  if (appInfo) state.appInfo = appInfo;
  state.accounts = accounts || [];
  state.groups = groups || [];
  state.instances = instances || [];
  if (stats) state.stats = stats;
  if (mixer) state.mixer = { ...state.mixer, ...mixer };
  if (fflags) state.fflagsMeta = fflags;
  state.installs = installs || [];
  state.logs = logs || [];

  // Pull initial previews if any instance is running
  if (state.instances.length > 0) {
    state.previews = (await invoke('roblox_previews').catch(() => ({}))) || {};
  }
}

async function wireTauriEvents() {
  await listen('sys-stats', (payload) => {
    if (!payload) return;
    state.stats = { ...state.stats, ...payload };
    updateTelemetryDom(state.stats);
    updateHelperBadge();
  });

  await listen('instances-updated', (payload) => {
    state.instances = Array.isArray(payload) ? payload : [];
    syncUiEcoMode();
    renderTitlebarChrome();
    if (state.activeTab === 'accounts') renderPanel('accounts');
    if (state.activeTab === 'groups') renderPanel('groups');
    if (state.activeTab === 'hunt') renderPanel('hunt');
    if (state.activeTab === 'tracking') renderPanel('tracking');
  });

  await listen('instances-metrics', (deltas) => {
    if (!Array.isArray(deltas) || deltas.length === 0) return;
    for (const d of deltas) {
      const inst = state.instances.find((i) => i.accountId === d.accountId);
      if (!inst) continue;
      if (d.ramMb !== undefined) inst.ramMb = d.ramMb;
      if (d.isForeground !== undefined) inst.isForeground = d.isForeground;
      if (d.cpuPriority !== undefined) inst.cpuPriority = d.cpuPriority;
    }
    if (state.activeTab === 'accounts') patchAccountMetricsInPlace(deltas);
  });

  await listen('crash-detected', (payload) => {
    if (!payload) return;
    const suffix = payload.relaunching ? ` · ${t('accounts.healthRelaunching')} (#${payload.attempt || 1})` : '';
    showToast({
      kind: 'warning',
      title: t('accounts.crashAlertTitle', { name: payload.username || 'Roblox' }),
      message: `${payload.reason || payload.kind || 'Crash'}${suffix}`,
      duration: 5500,
    });
  });

  await listen('log-entry', (entry) => {
    if (!entry) return;
    state.logs.push(entry);
    if (state.logs.length > 1000) state.logs.shift();
    if (state.activeTab === 'logs') appendLogEntryDom(entry);
  });

  await listen('afk-tapped', (info) => {
    if (!info) return;
    // Subtle non-intrusive log only; no spam toast
    state.lastAfk = info;
  });

  await listen('helper-status', (info) => {
    if (!info) return;
    state.stats.helperReady = Boolean(info.ready);
    state.stats.mutexHeld = Boolean(info.mutexHeld);
    state.helperMessage = info.message || '';
    updateHelperBadge();
  });
}

function syncUiEcoMode() {
  const headlessPause = Boolean(state.settings.headlessMode && state.instances.length >= 1);
  const overloadThrottle = Boolean(!headlessPause && state.settings.antiOverloadMode && state.instances.length >= 2);
  manaEngine.setEcoPaused(headlessPause);
  manaEngine.setEcoThrottled(overloadThrottle);
}

function startPreviewPolling() {
  if (previewTimer) clearInterval(previewTimer);
  previewTimer = setInterval(async () => {
    if (document.hidden || state.activeTab !== 'accounts' || state.instances.length === 0) return;
    if (state.settings.headlessMode && state.instances.length >= 1) return;
    if (state.settings.antiOverloadMode && state.instances.length >= 2) return;
    try {
      const next = await invoke('roblox_previews');
      if (next && typeof next === 'object') {
        state.previews = next;
        // Patch live preview images smoothly without re-rendering focused inputs
        for (const [accId, src] of Object.entries(next)) {
          const card = document.querySelector(`.account-card[data-acc-id="${CSS.escape(accId)}"]`);
          const img = card?.querySelector('.acc-preview-img');
          const placeholder = card?.querySelector('.acc-preview-placeholder');
          if (img && typeof src === 'string' && src.startsWith('data:image')) {
            img.src = src;
            img.classList.remove('hidden');
            placeholder?.classList.add('hidden');
          }
        }
      }
    } catch {
      // Ignore transient preview errors
    }
  }, 2600);
}

function wireStoreSubscriptions() {
  subscribe('accounts', () => {
    renderPanel('accounts');
    if (state.activeTab === 'groups') renderPanel('groups');
    if (state.activeTab === 'hunt') renderPanel('hunt');
    if (state.activeTab === 'tracking') renderPanel('tracking');
  });
  subscribe('groups', () => renderPanel('groups'));
  subscribe('charts', () => renderPanel('charts'));
  subscribe('mixer', () => renderPanel('mixer'));
  subscribe('security', () => {
    if (state.activeTab === 'settings') renderPanel('settings');
  });
  subscribe('settings', () => syncUiEcoMode());
  subscribe('settings-imported', () => {
    setLang(state.settings.language || 'vi');
    applyVisualSettings(state.settings);
    syncUiEcoMode();
    renderTitlebarChrome();
    renderAllTabs();
  });
  subscribe('language', () => {
    renderTitlebarChrome();
    renderAllTabs();
  });
}

async function bootstrap() {
  // 1. Load settings first so theme, wallpaper, motion & language apply immediately
  const loadedSettings = await invoke('settings_load').catch(() => DEFAULT_SETTINGS);
  state.settings = { ...DEFAULT_SETTINGS, ...(loadedSettings || {}) };
  setLang(state.settings.language || 'vi');
  applyVisualSettings(state.settings);

  // 2. Boot LiquidBounce motion subsystems & CSP-safe global image handlers
  document.addEventListener(
    'load',
    (e) => {
      const el = e.target;
      if (el?.tagName === 'IMG' && el.dataset?.markLoaded === '1') {
        el.classList.add('loaded');
      }
    },
    true
  );
  document.addEventListener(
    'error',
    (e) => {
      const el = e.target;
      if (el?.tagName === 'IMG' && el.dataset?.fallbackNext === '1') {
        el.style.display = 'none';
        el.nextElementSibling?.classList.remove('hidden');
      }
    },
    true
  );

  initCursorSpotlight();
  initClickRipple();
  initCustomSelects();
  manaEngine.init(document.getElementById('mana-canvas'));
  renderTitlebarChrome();
  wireChromeEvents();
  wireStoreSubscriptions();

  // 3. Vault Password Lock check
  await handleVaultLockIfNeeded();

  // 4. Hydrate app data & subscribe to real-time backend events
  await hydrateData();
  await wireTauriEvents();

  renderTitlebarChrome();
  renderAllTabs();
  applyStaggerCascade(document.getElementById(`panel-${state.activeTab}`));
  updateTelemetryDom(state.stats);
  syncUiEcoMode();
  startPreviewPolling();

  // Silent background check for newer signed GitHub Release (non-blocking)
  setTimeout(() => {
    invoke('app_check_update')
      .then((res) => {
        if (res?.available && res.latestVersion) {
          showToast({
            kind: 'gold',
            title: t('settings.updateAvailableTitle', { ver: res.latestVersion }),
            message: t('settings.updateAvailableDesc'),
            duration: 7000,
          });
        }
      })
      .catch(() => {});
  }, 4000);
}

bootstrap().catch((err) => {
  console.error('[Frieren Manager] Bootstrap error:', err);
  showToast({ kind: 'error', title: 'Startup Error', message: String(err?.message || err) });
});
