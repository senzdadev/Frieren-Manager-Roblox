// Tab 3: Hot Games (Game hot) + Live Public Server Browser & Sea 3 Full Moon Hopper Drawer

import { invoke } from '../api.js';
import { icon, arcaneRingSvg } from '../icons.js';
import { t, formatNum } from '../i18n.js';
import { state, notify, escapeHtml } from '../state.js';
import { showToast, moveSubtabPill } from '../motion.js';
import { closeDrawer } from './modals.js';
import {
  BLOX_FRUITS_SEAS,
  isBloxFruitsPlace,
  extractJobId,
  visitedJobs,
  markJobVisited,
  getLastHoppedJobId,
  getMoonTimerSnapshot,
  startMoonTimer,
  stopMoonTimer,
  onMoonTick,
} from '../sea3-state.js';

function updateMoonTimerDisplays(snap = getMoonTimerSnapshot()) {
  const headerPill = document.getElementById('fm-header-pill');
  if (headerPill) {
    if (snap.active && snap.label) {
      headerPill.classList.remove('hidden');
      headerPill.classList.toggle('is-active-fm', snap.mode === 'in_fm');
      headerPill.innerHTML = `${icon('moon', 13)} <span>${escapeHtml(snap.label)}</span>`;
    } else {
      headerPill.classList.add('hidden');
    }
  }

  const drawerBar = document.getElementById('fm-timer-bar');
  const drawerText = document.getElementById('fm-countdown-readout');
  if (drawerBar && drawerText) {
    if (snap.active && snap.label) {
      drawerBar.classList.remove('hidden');
      drawerBar.classList.toggle('is-active-fm', snap.mode === 'in_fm');
      const jobSuffix = snap.jobId ? ` · ${snap.jobId.slice(0, 8)}…` : '';
      drawerText.textContent = snap.label + jobSuffix;
    } else {
      drawerBar.classList.add('hidden');
    }
  }
}

onMoonTick(updateMoonTimerDisplays);

function gameFallbackCover(game) {
  const hue = Math.abs(String(game.name).split('').reduce((h, c) => h + c.charCodeAt(0) * 19, 0)) % 360;
  return `background:linear-gradient(135deg, hsla(${hue}, 55%, 24%, 0.9), rgba(14, 22, 42, 0.95));display:flex;align-items:center;justify-content:center;flex-direction:column;gap:6px;padding:12px;text-align:center;`;
}

function renderThumb(game) {
  const fallback = `
    <div class="game-fallback-cover" style="width:100%;height:100%;${gameFallbackCover(game)}">
      <span style="color:var(--gold);opacity:0.85;">${icon('sparkles', 22)}</span>
      <span style="font-weight:700;font-size:13px;color:var(--text-primary);">${escapeHtml(game.name)}</span>
      <span class="mono" style="font-size:10.5px;color:var(--text-muted);">#${escapeHtml(game.placeId)}</span>
    </div>
  `;
  if (game.thumbnailUrl) {
    return `<img src="${escapeHtml(game.thumbnailUrl)}" alt="${escapeHtml(game.name)}" referrerpolicy="no-referrer" data-mark-loaded="1" data-fallback-next="1" /><div class="hidden" style="width:100%;height:100%;">${fallback}</div>`;
  }
  return fallback;
}

function likePct(g) {
  const total = Number(g.upVotes || 0) + Number(g.downVotes || 0);
  if (!total) return 92;
  return Math.round((Number(g.upVotes || 0) / total) * 100);
}

let chartReqSeq = 0;
let prevChartsPillRect = null;

export async function loadCharts(force = false) {
  if (!force && state.games.length > 0 && !state.gamesQuery) return;
  const reqId = ++chartReqSeq;
  state.gamesLoading = true;
  notify('charts');
  try {
    const res = (await invoke('games_charts', { sort: state.gamesSort, query: state.gamesQuery || '' })) || [];
    if (reqId !== chartReqSeq) return;
    state.games = res;
  } catch (err) {
    if (reqId !== chartReqSeq) return;
    showToast({ kind: 'error', title: t('charts.title'), message: String(err?.message || err) });
  } finally {
    if (reqId === chartReqSeq) {
      state.gamesLoading = false;
      notify('charts');
    }
  }
}

export function renderChartsTab(container) {
  if (!container) return;

  const [hero, ...allRest] = state.games;
  const visibleRest = allRest.slice(0, state.gamesLimit || 24);
  const remaining = Math.max(0, allRest.length - visibleRest.length);

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-wrap">
        <h1 class="page-title">
          <span>${escapeHtml(t('charts.title'))}</span>
          ${state.games.length ? `<span class="count-pill">${escapeHtml(t('charts.gamesCount', { count: state.games.length }))}</span>` : ''}
        </h1>
        <p class="page-subtitle">${escapeHtml(t('charts.subtitle'))}</p>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <span id="fm-header-pill" class="fm-live-pill hidden"></span>
        <button type="button" class="btn btn-sm fm-cta-btn" id="btn-open-fm-sea3">
          ${icon('moon', 15)} <span>${escapeHtml(t('charts.fmButton'))}</span>
        </button>
      </div>
    </div>

    <div class="charts-toolbar">
      <div class="subtab-bar" id="charts-subtab-bar" style="flex-wrap:wrap;">
        <div class="subtab-pill" id="charts-subtab-pill"></div>
        <button type="button" class="subtab-btn ${state.gamesSort === 'popular' ? 'active' : ''}" data-sort="popular">
          ${icon('flame', 14)} ${escapeHtml(t('charts.sortPopular'))}
        </button>
        <button type="button" class="subtab-btn ${state.gamesSort === 'trending' ? 'active' : ''}" data-sort="trending">
          ${icon('trending', 14)} ${escapeHtml(t('charts.sortTrending'))}
        </button>
        <button type="button" class="subtab-btn ${state.gamesSort === 'up_and_coming' ? 'active' : ''}" data-sort="up_and_coming">
          ${icon('zap', 14)} ${escapeHtml(t('charts.sortUpAndComing'))}
        </button>
        <button type="button" class="subtab-btn ${state.gamesSort === 'top_rated' ? 'active' : ''}" data-sort="top_rated">
          ${icon('thumbsUp', 14)} ${escapeHtml(t('charts.sortTopRated'))}
        </button>
        <button type="button" class="subtab-btn ${state.gamesSort === 'top_grossing' ? 'active' : ''}" data-sort="top_grossing">
          ${icon('sparkles', 14)} ${escapeHtml(t('charts.sortTopGrossing'))}
        </button>
      </div>

      <div style="display:flex;align-items:center;gap:8px;flex:1;justify-content:flex-end;min-width:240px;">
        <div class="input-with-icon" style="max-width:300px;">
          ${icon('search', 15)}
          <input id="charts-search" class="input" value="${escapeHtml(state.gamesQuery)}" placeholder="${escapeHtml(t('charts.searchPlaceholder'))}" />
        </div>
        <button type="button" class="btn btn-sm" id="btn-charts-refresh">
          ${icon('refresh', 14)} <span>${escapeHtml(t('charts.refresh'))}</span>
        </button>
      </div>
    </div>

    ${
      state.gamesLoading
        ? `<div class="glass-card empty-state"><p>${escapeHtml(t('charts.loadingGames'))}</p></div>`
        : !hero
        ? `<div class="glass-card empty-state">
             <div class="arcane-watermark">${arcaneRingSvg(180)}</div>
             <p>${escapeHtml(t('charts.noGames'))}</p>
           </div>`
        : `
          <!-- Featured Hero Game Banner -->
          <section class="glass-card hero-game stagger-item" data-open-game="${escapeHtml(hero.placeId)}" style="--stagger-delay:0ms;">
            <div class="hero-thumb">${renderThumb(hero)}</div>
            <div class="hero-info">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="badge" style="background:var(--gold-soft);border-color:var(--gold-border);color:var(--gold);">${icon('sparkles', 11)} ${escapeHtml(t('charts.featuredBadge'))}</span>
                <span class="badge mono">Place ${escapeHtml(hero.placeId)}</span>
              </div>
              <h2>${escapeHtml(hero.name)}</h2>
              <p class="hero-desc">${escapeHtml(hero.description || hero.creator || '')}</p>
              <div class="game-stats-row">
                <span class="game-stat" style="color:var(--success);font-weight:600;">${icon('users', 14)} ${escapeHtml(t('charts.playingNow', { count: formatNum(hero.playing) }))}</span>
                <span class="game-stat">${icon('thumbsUp', 14)} ${escapeHtml(t('charts.rating', { pct: likePct(hero) }))}</span>
                <span class="game-stat">${icon('globe', 14)} ${escapeHtml(t('charts.visits', { count: formatNum(hero.visits) }))}</span>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:4px;">
                <button type="button" class="btn btn-sm btn-primary" data-open-game="${escapeHtml(hero.placeId)}">
                  ${icon('server', 14)} ${escapeHtml(t('charts.inspectServers'))}
                </button>
                <button type="button" class="btn btn-sm btn-soft" data-set-all-place="${escapeHtml(hero.placeId)}">
                  ${icon('check', 14)} ${escapeHtml(t('charts.setForAll'))}
                </button>
                <button type="button" class="btn btn-sm btn-ghost" data-copy-place="${escapeHtml(hero.placeId)}">
                  ${icon('copy', 14)} ${escapeHtml(t('charts.copyPlaceId'))}
                </button>
              </div>
            </div>
          </section>

          <!-- Remaining Games Grid -->
          <div class="games-grid">
            ${visibleRest
              .map(
                (g, i) => `
              <article class="glass-card game-card stagger-item" data-open-game="${escapeHtml(g.placeId)}" style="--stagger-delay:${Math.min((i + 1) * 20, 260)}ms;">
                <div class="game-card-thumb">
                  ${renderThumb(g)}
                  <div class="game-card-hover-actions">
                    <button type="button" class="btn btn-xs btn-soft" data-set-all-place="${escapeHtml(g.placeId)}">${icon('check', 12)} ${escapeHtml(t('charts.setForAll'))}</button>
                    <button type="button" class="btn btn-xs btn-primary" data-open-game="${escapeHtml(g.placeId)}">${icon('server', 12)} Server</button>
                  </div>
                </div>
                <div class="game-card-body">
                  <div class="game-card-title" title="${escapeHtml(g.name)}">${escapeHtml(g.name)}</div>
                  <div class="game-card-creator">${escapeHtml(g.creator || '')}</div>
                  <div class="game-stats-row" style="margin-top:auto;padding-top:6px;">
                    <span class="game-stat" style="color:var(--success);font-weight:600;">${icon('users', 13)} ${formatNum(g.playing)}</span>
                    <span class="game-stat">${icon('thumbsUp', 13)} ${likePct(g)}%</span>
                  </div>
                </div>
              </article>
            `
              )
              .join('')}
          </div>
          ${
            remaining > 0
              ? `<div style="display:flex;justify-content:center;margin-top:18px;">
                   <button type="button" class="btn btn-soft" id="btn-charts-more">
                     ${icon('chevron-down', 15)} <span>${escapeHtml(t('charts.loadMore', { remaining }))}</span>
                   </button>
                 </div>`
              : ''
          }
        `
    }
  `;

  updateMoonTimerDisplays();

  // Ensure cached thumbnails fade in immediately
  container.querySelectorAll('.hero-thumb img, .game-card-thumb img').forEach((img) => {
    if (img.complete && img.naturalWidth > 0) img.classList.add('loaded');
  });

  // Position sliding subtab pill
  requestAnimationFrame(() => {
    const bar = container.querySelector('#charts-subtab-bar');
    const pill = container.querySelector('#charts-subtab-pill');
    const active = bar?.querySelector('.subtab-btn.active');
    prevChartsPillRect = moveSubtabPill(bar, pill, active, prevChartsPillRect);
  });

  // Jump directly to dedicated Sea 3 Hunt tab (Full Moon, Race V4 & Leviathan)
  container.querySelector('#btn-open-fm-sea3')?.addEventListener('click', () => {
    document.querySelector('#nav-pill-bar [data-tab="hunt"]')?.click();
  });

  // Sort buttons
  container.querySelectorAll('[data-sort]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.gamesSort = btn.dataset.sort;
      state.gamesLimit = 24;
      loadCharts(true);
    });
  });

  container.querySelector('#btn-charts-more')?.addEventListener('click', () => {
    state.gamesLimit = state.games.length;
    renderChartsTab(container);
  });

  // Search
  const searchEl = container.querySelector('#charts-search');
  let searchTimer = null;
  searchEl?.addEventListener('input', () => {
    state.gamesQuery = searchEl.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadCharts(true), 260);
  });

  container.querySelector('#btn-charts-refresh')?.addEventListener('click', () => loadCharts(true));

  // Quick Copy / Set All
  container.querySelectorAll('[data-copy-place]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await navigator.clipboard?.writeText(btn.dataset.copyPlace);
      showToast({ kind: 'info', title: t('common.copied'), message: `Place ${btn.dataset.copyPlace}` });
    });
  });

  container.querySelectorAll('[data-set-all-place]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      state.accounts = await invoke('accounts_set_all_target', { placeId: btn.dataset.setAllPlace, serverLink: '' });
      notify('accounts');
      showToast({ kind: 'success', title: t('charts.setForAll'), message: `Place ${btn.dataset.setAllPlace}` });
    });
  });

  // Open Server Browser Drawer
  container.querySelectorAll('[data-open-game]').forEach((el) => {
    el.addEventListener('click', () => {
      const game = state.games.find((g) => String(g.placeId) === String(el.dataset.openGame));
      if (game) openGameDrawer(game);
    });
  });
}

async function openGameDrawer(game, opts = {}) {
  const host = document.getElementById('drawer-host');
  if (!host) return;

  let activePlaceId = String(opts.initialPlaceId || game.placeId);
  const isBF = isBloxFruitsPlace(activePlaceId) || isBloxFruitsPlace(game.placeId);
  let sortOrder = opts.fullMoonMode ? 'Desc' : 'Asc';
  let excludeFull = true;
  let maxPing = 0;
  let allServers = [];
  let nextCursor = null;
  let reqSeq = 0;

  const runningIds = new Set((state.instances || []).map((i) => i.accountId));
  const defaultAccountId =
    state.accounts.find((a) => runningIds.has(a.id))?.id || state.accounts[0]?.id || '';

  const accountOptions = state.accounts
    .map((a) => {
      const tag = runningIds.has(a.id) ? ' • Running' : '';
      const sel = a.id === defaultAccountId ? ' selected' : '';
      return `<option value="${escapeHtml(a.id)}"${sel}>${escapeHtml(a.username)} (#${a.userId})${tag}</option>`;
    })
    .join('');

  host.innerHTML = `
    <div class="drawer-backdrop" id="game-drawer-backdrop" role="dialog" aria-modal="true" aria-label="${escapeHtml(game.name)}">
      <aside class="drawer-panel ${isBF ? 'drawer-wide' : ''}">
        <div class="drawer-head">
          <div style="display:flex;align-items:center;gap:9px;min-width:0;">
            ${icon(isBF ? 'moon' : 'server', 18)}
            <strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(isBF ? t('charts.fmTitle') : game.name)}</strong>
          </div>
          <button type="button" class="win-btn" id="drawer-close-btn" aria-label="${escapeHtml(t('common.close'))}">${icon('x', 16)}</button>
        </div>

        <div class="drawer-body">
          ${!opts.fullMoonMode ? `<div class="hero-thumb">${renderThumb(game)}</div>` : ''}
          <div class="game-stats-row">
            <span class="badge mono" id="drawer-place-badge">Place ${escapeHtml(activePlaceId)}</span>
            ${game.playing ? `<span class="game-stat" style="color:var(--success);font-weight:600;">${icon('users', 14)} ${formatNum(game.playing)}</span>` : ''}
            ${game.visits ? `<span class="game-stat">${icon('globe', 14)} ${formatNum(game.visits)}</span>` : ''}
          </div>

          ${
            isBF
              ? `
            <div class="sea-pills" id="drawer-sea-pills">
              ${BLOX_FRUITS_SEAS.map(
                (sea) => `
                <button type="button" class="sea-pill ${sea.id === activePlaceId ? 'active' : ''}" data-sea-place="${sea.id}">
                  <span>${sea.label}</span>
                  <span class="mono" style="opacity:0.7;font-size:10.5px;">${sea.id}</span>
                </button>`
              ).join('')}
            </div>

            <div class="fm-panel">
              <div class="fm-note">
                ${icon('info', 14)}
                <span>${escapeHtml(t('charts.fmDisclaimer'))}</span>
              </div>

              <div class="fm-hop-row">
                <button type="button" class="btn btn-sm fm-cta-btn" id="drawer-hop-next">
                  ${icon('zap', 14)} <span id="drawer-hop-label">${escapeHtml(t('charts.fmHopNext'))}</span>
                </button>
                <span class="badge mono" id="drawer-visited-count">${escapeHtml(t('charts.fmVisitedCount', { count: visitedJobs.size }))}</span>
                <button type="button" class="btn btn-xs btn-ghost" id="drawer-reset-visited">${escapeHtml(t('charts.fmResetVisited'))}</button>
              </div>

              <div class="form-group" style="margin:0;">
                <label class="form-label" for="drawer-paste-job">${escapeHtml(t('charts.fmPasteLabel'))}</label>
                <div style="display:flex;gap:7px;">
                  <input id="drawer-paste-job" class="input mono" style="font-size:12px;" placeholder="${escapeHtml(t('charts.fmPastePlaceholder'))}" />
                  <button type="button" class="btn btn-sm btn-primary" id="drawer-join-pasted" style="flex-shrink:0;">
                    ${icon('play', 13)} <span>${escapeHtml(t('charts.fmJoinJobBtn'))}</span>
                  </button>
                </div>
              </div>

              <div class="fm-timer-section">
                <div style="font-size:11.5px;font-weight:600;color:var(--text-secondary);display:flex;align-items:center;gap:6px;">
                  ${icon('clock', 13)} <span>${escapeHtml(t('charts.fmTimerTitle'))}</span>
                </div>
                <div class="fm-phase-row">
                  <button type="button" class="btn btn-xs" data-fm-mins="30" data-fm-mode="until_fm">${escapeHtml(t('charts.fmPhase1'))}</button>
                  <button type="button" class="btn btn-xs" data-fm-mins="20" data-fm-mode="until_fm">${escapeHtml(t('charts.fmPhase2'))}</button>
                  <button type="button" class="btn btn-xs btn-soft" data-fm-mins="10" data-fm-mode="until_fm">${escapeHtml(t('charts.fmPhase3'))}</button>
                  <button type="button" class="btn btn-xs fm-cta-btn" data-fm-mins="5" data-fm-mode="in_fm">${escapeHtml(t('charts.fmPhaseFull'))}</button>
                </div>
                <div class="fm-timer-bar hidden" id="fm-timer-bar">
                  <div style="display:flex;align-items:center;gap:7px;min-width:0;">
                    ${icon('moon', 14)}
                    <span class="mono" id="fm-countdown-readout" style="font-weight:700;font-size:12.5px;"></span>
                  </div>
                  <button type="button" class="btn btn-xs btn-ghost" id="fm-timer-stop">${escapeHtml(t('charts.fmTimerStop'))}</button>
                </div>
              </div>
            </div>
          `
              : ''
          }

          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-sm btn-soft" id="drawer-set-all">${icon('check', 14)} ${escapeHtml(t('charts.setForAll'))}</button>
            <button type="button" class="btn btn-sm" id="drawer-copy-id">${icon('copy', 14)} ${escapeHtml(t('charts.copyPlaceId'))}</button>
            <button type="button" class="btn btn-sm btn-ghost" id="drawer-open-web">${icon('external-link', 14)} Roblox.com</button>
          </div>

          <div class="form-group" style="margin:0;">
            <label class="form-label" for="drawer-join-account">${escapeHtml(t('charts.joinAccountSelect'))}</label>
            <select id="drawer-join-account" class="select">
              ${accountOptions || `<option value="">${escapeHtml(t('groups.noAccountsToAdd'))}</option>`}
            </select>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:8px;">
              <span style="font-weight:700;font-size:13.5px;">${escapeHtml(t('charts.serversTitle'))}</span>
              <span class="badge mono" id="drawer-server-count" style="font-size:10.5px;"></span>
            </div>
            <button type="button" class="btn btn-xs btn-ghost" id="drawer-reload-servers">${icon('refresh', 13)} ${escapeHtml(t('charts.refreshServers'))}</button>
          </div>

          <div class="server-filters">
            <select id="drawer-sort-order" class="select select-sm">
              <option value="Desc"${sortOrder === 'Desc' ? ' selected' : ''}>${escapeHtml(t('charts.fmSortDesc'))}</option>
              <option value="Asc"${sortOrder === 'Asc' ? ' selected' : ''}>${escapeHtml(t('charts.fmSortAsc'))}</option>
            </select>
            <select id="drawer-max-ping" class="select select-sm">
              <option value="0">${escapeHtml(t('charts.fmPingAll'))}</option>
              <option value="120">${escapeHtml(t('charts.fmPing120'))}</option>
              <option value="200">${escapeHtml(t('charts.fmPing200'))}</option>
            </select>
            <label class="fm-check-label">
              <input type="checkbox" id="drawer-exclude-full" checked />
              <span>${escapeHtml(t('charts.fmExcludeFull'))}</span>
            </label>
          </div>

          <div class="server-list" id="drawer-server-list">
            <div style="font-size:12.5px;color:var(--text-muted);padding:14px 0;">${escapeHtml(t('charts.loadingServers'))}</div>
          </div>

          <div id="drawer-load-more-wrap" class="hidden">
            <button type="button" class="btn btn-sm btn-soft" id="drawer-load-more" style="width:100%;">
              ${icon('chevron-down', 14)} <span>${escapeHtml(t('charts.fmLoadMoreServers'))}</span>
            </button>
          </div>
        </div>
      </aside>
    </div>
  `;

  updateMoonTimerDisplays();

  const updateVisitedBadge = () => {
    const el = host.querySelector('#drawer-visited-count');
    if (el) el.textContent = t('charts.fmVisitedCount', { count: visitedJobs.size });
  };

  const getFilteredServers = () =>
    allServers.filter((sv) => {
      if (excludeFull && sv.maxPlayers > 0 && sv.playing >= sv.maxPlayers) return false;
      if (maxPing > 0 && sv.ping > maxPing) return false;
      return true;
    });

  const hopToJob = async (jobId, label = '') => {
    const accountId = host.querySelector('#drawer-join-account')?.value;
    if (!accountId) {
      showToast({ kind: 'warning', title: t('charts.joinServer'), message: t('groups.noAccountsToAdd') });
      return false;
    }
    const cleanJob = extractJobId(jobId) || String(jobId || '').trim();
    if (!cleanJob) {
      showToast({ kind: 'warning', title: t('charts.fmJoinJobBtn'), message: t('charts.fmInvalidJob') });
      return false;
    }
    try {
      markJobVisited(cleanJob);
      updateVisitedBadge();
      renderServerRows();
      await invoke('roblox_hop_server', { accountId, placeId: activePlaceId, jobId: cleanJob });
      showToast({
        kind: 'success',
        title: label || t('charts.fmHopBtn'),
        message: `Place ${activePlaceId} • ${cleanJob.slice(0, 8)}…`,
      });
      return true;
    } catch (err) {
      showToast({ kind: 'error', title: t('charts.joinServer'), message: String(err?.message || err) });
      return false;
    }
  };

  const renderServerRows = () => {
    const listEl = host.querySelector('#drawer-server-list');
    const countEl = host.querySelector('#drawer-server-count');
    const moreWrap = host.querySelector('#drawer-load-more-wrap');
    if (!listEl) return;

    const filtered = getFilteredServers();
    if (countEl) {
      countEl.textContent = t('charts.fmFilterCount', { shown: filtered.length, total: allServers.length });
    }
    if (moreWrap) {
      moreWrap.classList.toggle('hidden', !nextCursor);
    }

    if (!filtered.length) {
      listEl.innerHTML = `<div style="font-size:12.5px;color:var(--text-muted);padding:12px 0;">${escapeHtml(t('charts.noServers'))}</div>`;
      return;
    }

    listEl.innerHTML = filtered
      .map((sv) => {
        const pingColor = sv.ping <= 70 ? 'var(--success)' : sv.ping <= 130 ? 'var(--warning)' : 'var(--danger)';
        const isVisited = visitedJobs.has(String(sv.id).toLowerCase());
        return `
          <div class="server-row ${isVisited ? 'is-visited' : ''}">
            <div style="display:flex;flex-direction:column;gap:3px;min-width:0;">
              <div style="display:flex;align-items:center;gap:9px;font-size:12.5px;font-weight:600;flex-wrap:wrap;">
                <span>${icon('users', 13)} ${sv.playing}/${sv.maxPlayers}</span>
                <span class="mono" style="color:${pingColor};">${sv.ping} ms</span>
                <span class="mono" style="color:var(--text-muted);">${Number(sv.fps || 60).toFixed(1)} FPS</span>
                ${isVisited ? `<span class="badge" style="font-size:10px;padding:1px 6px;">${escapeHtml(t('charts.fmVisitedBadge'))}</span>` : ''}
              </div>
              <span class="mono" style="font-size:10.5px;color:var(--text-muted);">${escapeHtml(String(sv.id).slice(0, 23))}…</span>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <button type="button" class="btn btn-xs btn-ghost" data-copy-job="${escapeHtml(sv.id)}" title="${escapeHtml(t('charts.fmCopyJob'))}">
                ${icon('copy', 12)}
              </button>
              <button type="button" class="btn btn-xs btn-primary" data-join-job="${escapeHtml(sv.id)}">
                ${icon('play', 12)} ${escapeHtml(t('charts.fmHopBtn'))}
              </button>
            </div>
          </div>
        `;
      })
      .join('');

    listEl.querySelectorAll('[data-copy-job]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await navigator.clipboard?.writeText(btn.dataset.copyJob);
        showToast({ kind: 'info', title: t('common.copied'), message: btn.dataset.copyJob });
      });
    });

    listEl.querySelectorAll('[data-join-job]').forEach((btn) => {
      btn.addEventListener('click', () => hopToJob(btn.dataset.joinJob, game.name));
    });
  };

  const fetchServers = async (append = false) => {
    const seq = ++reqSeq;
    const listEl = host.querySelector('#drawer-server-list');
    const moreBtn = host.querySelector('#drawer-load-more');
    if (!append && listEl) {
      allServers = [];
      nextCursor = null;
      listEl.innerHTML = `<div style="font-size:12.5px;color:var(--text-muted);padding:12px 0;">${escapeHtml(t('charts.loadingServers'))}</div>`;
    } else if (moreBtn) {
      moreBtn.disabled = true;
    }

    try {
      const res = await invoke('games_servers', {
        placeId: activePlaceId,
        cursor: append ? nextCursor : null,
        sortOrder,
        excludeFull,
        limit: 100,
      });
      if (seq !== reqSeq) return;
      const incoming = res?.servers || [];
      const seen = new Set(allServers.map((s) => s.id));
      for (const sv of incoming) {
        if (!seen.has(sv.id)) {
          seen.add(sv.id);
          allServers.push(sv);
        }
      }
      nextCursor = res?.nextCursor || null;
      renderServerRows();
    } catch (err) {
      if (seq !== reqSeq) return;
      if (!append && listEl) {
        listEl.innerHTML = `<div style="font-size:12.5px;color:var(--danger);padding:12px 0;">${escapeHtml(String(err?.message || err))}</div>`;
      } else {
        showToast({ kind: 'error', title: t('charts.serversTitle'), message: String(err?.message || err) });
      }
    } finally {
      if (moreBtn) moreBtn.disabled = false;
    }
  };

  const backdrop = host.querySelector('#game-drawer-backdrop');
  backdrop.addEventListener('pointerdown', (e) => {
    if (e.target === backdrop) closeDrawer();
  });
  host.querySelector('#drawer-close-btn')?.addEventListener('click', closeDrawer);
  host.querySelector('#drawer-copy-id')?.addEventListener('click', async () => {
    await navigator.clipboard?.writeText(activePlaceId);
    showToast({ kind: 'info', title: t('common.copied'), message: activePlaceId });
  });
  host.querySelector('#drawer-set-all')?.addEventListener('click', async () => {
    state.accounts = await invoke('accounts_set_all_target', { placeId: activePlaceId, serverLink: '' });
    notify('accounts');
    showToast({ kind: 'success', title: t('charts.setForAll'), message: `Place ${activePlaceId}` });
  });
  host.querySelector('#drawer-open-web')?.addEventListener('click', () => {
    invoke('open_external', { url: `https://www.roblox.com/games/${activePlaceId}` });
  });

  // Sea 1 / Sea 2 / Sea 3 switching
  const syncSeaHopLabel = () => {
    const sea = BLOX_FRUITS_SEAS.find((s) => s.id === activePlaceId);
    const lbl = host.querySelector('#drawer-hop-label');
    if (lbl && sea) {
      lbl.textContent = t('charts.fmHopNext').replace(/Sea\s*3/i, sea.label);
    }
  };
  syncSeaHopLabel();

  host.querySelectorAll('[data-sea-place]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextPlace = btn.dataset.seaPlace;
      if (nextPlace === activePlaceId) return;
      activePlaceId = nextPlace;
      host.querySelectorAll('[data-sea-place]').forEach((b) => b.classList.toggle('active', b === btn));
      const badge = host.querySelector('#drawer-place-badge');
      if (badge) badge.textContent = `Place ${activePlaceId}`;
      syncSeaHopLabel();
      fetchServers(false);
    });
  });

  // 1-Click Hop Next Unvisited Server
  host.querySelector('#drawer-hop-next')?.addEventListener('click', async () => {
    const hopBtn = host.querySelector('#drawer-hop-next');
    const hopLbl = host.querySelector('#drawer-hop-label');
    if (hopBtn) hopBtn.disabled = true;
    if (hopLbl) hopLbl.textContent = t('charts.fmHopping');
    try {
      const pickNext = () => {
        const candidates = getFilteredServers().filter((sv) => !visitedJobs.has(String(sv.id).toLowerCase()));
        if (!candidates.length) return null;
        // Prefer lowest ping among open unvisited servers so join is fast & stable
        return [...candidates].sort((a, b) => (a.ping || 999) - (b.ping || 999))[0];
      };
      let nextSv = pickNext();
      if (!nextSv && nextCursor) {
        await fetchServers(true);
        nextSv = pickNext();
      }
      if (!nextSv) {
        showToast({ kind: 'warning', title: t('charts.fmButton'), message: t('charts.fmNoUnvisited') });
        return;
      }
      await hopToJob(nextSv.id, t('charts.fmHopNext'));
    } finally {
      if (hopBtn) hopBtn.disabled = false;
      if (hopLbl) hopLbl.textContent = t('charts.fmHopNext');
    }
  });

  host.querySelector('#drawer-reset-visited')?.addEventListener('click', () => {
    visitedJobs.clear();
    updateVisitedBadge();
    renderServerRows();
  });

  // Quick Paste Community JobId
  const pasteInput = host.querySelector('#drawer-paste-job');
  const triggerPasteJoin = async () => {
    const raw = pasteInput?.value || '';
    const extracted = extractJobId(raw);
    if (!extracted) {
      showToast({ kind: 'warning', title: t('charts.fmJoinJobBtn'), message: t('charts.fmInvalidJob') });
      return;
    }
    const ok = await hopToJob(extracted, t('charts.fmJoinJobBtn'));
    if (ok && pasteInput) pasteInput.value = '';
  };
  host.querySelector('#drawer-join-pasted')?.addEventListener('click', triggerPasteJoin);
  pasteInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') triggerPasteJoin();
  });

  // Moon Phase Countdown Buttons
  host.querySelectorAll('[data-fm-mins]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mins = Number(btn.dataset.fmMins) || 10;
      const mode = btn.dataset.fmMode || 'until_fm';
      startMoonTimer(mins, mode, getLastHoppedJobId());
    });
  });
  host.querySelector('#fm-timer-stop')?.addEventListener('click', stopMoonTimer);

  // Filter controls
  host.querySelector('#drawer-sort-order')?.addEventListener('change', (e) => {
    sortOrder = e.target.value === 'Desc' ? 'Desc' : 'Asc';
    fetchServers(false);
  });
  host.querySelector('#drawer-max-ping')?.addEventListener('change', (e) => {
    maxPing = Number(e.target.value) || 0;
    renderServerRows();
  });
  host.querySelector('#drawer-exclude-full')?.addEventListener('change', (e) => {
    excludeFull = Boolean(e.target.checked);
    fetchServers(false);
  });

  host.querySelector('#drawer-reload-servers')?.addEventListener('click', () => fetchServers(false));
  host.querySelector('#drawer-load-more')?.addEventListener('click', () => fetchServers(true));

  fetchServers(false);
}
