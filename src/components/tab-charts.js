// Tab 3: Hot Games (Game hot) + Live Public Server Browser Drawer

import { invoke } from '../api.js';
import { icon, arcaneRingSvg } from '../icons.js';
import { t, formatNum } from '../i18n.js';
import { state, notify, escapeHtml } from '../state.js';
import { showToast, moveSubtabPill } from '../motion.js';
import { closeDrawer } from './modals.js';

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
    return `<img src="${escapeHtml(game.thumbnailUrl)}" alt="${escapeHtml(game.name)}" referrerpolicy="no-referrer" onload="this.classList.add('loaded')" onerror="this.style.display='none';this.nextElementSibling?.classList.remove('hidden');" /><div class="hidden" style="width:100%;height:100%;">${fallback}</div>`;
  }
  return fallback;
}

function likePct(g) {
  const total = Number(g.upVotes || 0) + Number(g.downVotes || 0);
  if (!total) return 92;
  return Math.round((Number(g.upVotes || 0) / total) * 100);
}

let chartReqSeq = 0;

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

  // Ensure cached thumbnails fade in immediately
  container.querySelectorAll('.hero-thumb img, .game-card-thumb img').forEach((img) => {
    if (img.complete && img.naturalWidth > 0) img.classList.add('loaded');
  });

  // Position sliding subtab pill
  requestAnimationFrame(() => {
    const bar = container.querySelector('#charts-subtab-bar');
    const pill = container.querySelector('#charts-subtab-pill');
    const active = bar?.querySelector('.subtab-btn.active');
    moveSubtabPill(bar, pill, active);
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

async function openGameDrawer(game) {
  const host = document.getElementById('drawer-host');
  if (!host) return;

  const accountOptions = state.accounts
    .map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.username)} (#${a.userId})</option>`)
    .join('');

  host.innerHTML = `
    <div class="drawer-backdrop" id="game-drawer-backdrop" role="dialog" aria-modal="true" aria-label="${escapeHtml(game.name)}">
      <aside class="drawer-panel">
        <div class="drawer-head">
          <div style="display:flex;align-items:center;gap:9px;min-width:0;">
            ${icon('server', 18)}
            <strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(game.name)}</strong>
          </div>
          <button type="button" class="win-btn" id="drawer-close-btn" aria-label="${escapeHtml(t('common.close'))}">${icon('x', 16)}</button>
        </div>

        <div class="drawer-body">
          <div class="hero-thumb">${renderThumb(game)}</div>
          <div class="game-stats-row">
            <span class="badge mono">Place ${escapeHtml(game.placeId)}</span>
            <span class="game-stat" style="color:var(--success);font-weight:600;">${icon('users', 14)} ${formatNum(game.playing)}</span>
            <span class="game-stat">${icon('thumbsUp', 14)} ${likePct(game)}%</span>
            <span class="game-stat">${icon('globe', 14)} ${formatNum(game.visits)}</span>
          </div>
          ${game.description ? `<p style="margin:0;font-size:12.5px;color:var(--text-secondary);line-height:1.55;">${escapeHtml(game.description)}</p>` : ''}

          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-sm btn-soft" id="drawer-set-all">${icon('check', 14)} ${escapeHtml(t('charts.setForAll'))}</button>
            <button type="button" class="btn btn-sm" id="drawer-copy-id">${icon('copy', 14)} ${escapeHtml(t('charts.copyPlaceId'))}</button>
            <button type="button" class="btn btn-sm btn-ghost" id="drawer-open-web">${icon('external-link', 14)} Roblox.com</button>
          </div>

          <div class="form-group">
            <label class="form-label" for="drawer-join-account">${escapeHtml(t('charts.joinAccountSelect'))}</label>
            <select id="drawer-join-account" class="select">
              ${accountOptions || `<option value="">${escapeHtml(t('groups.noAccountsToAdd'))}</option>`}
            </select>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;">
            <span style="font-weight:700;font-size:13.5px;">${escapeHtml(t('charts.serversTitle'))}</span>
            <button type="button" class="btn btn-xs btn-ghost" id="drawer-reload-servers">${icon('refresh', 13)} ${escapeHtml(t('charts.refreshServers'))}</button>
          </div>

          <div class="server-list" id="drawer-server-list">
            <div style="font-size:12.5px;color:var(--text-muted);padding:14px 0;">${escapeHtml(t('charts.loadingServers'))}</div>
          </div>
        </div>
      </aside>
    </div>
  `;

  const backdrop = host.querySelector('#game-drawer-backdrop');
  backdrop.addEventListener('pointerdown', (e) => {
    if (e.target === backdrop) closeDrawer();
  });
  host.querySelector('#drawer-close-btn')?.addEventListener('click', closeDrawer);
  host.querySelector('#drawer-copy-id')?.addEventListener('click', async () => {
    await navigator.clipboard?.writeText(String(game.placeId));
    showToast({ kind: 'info', title: t('common.copied'), message: String(game.placeId) });
  });
  host.querySelector('#drawer-set-all')?.addEventListener('click', async () => {
    state.accounts = await invoke('accounts_set_all_target', { placeId: String(game.placeId), serverLink: '' });
    notify('accounts');
    showToast({ kind: 'success', title: t('charts.setForAll'), message: game.name });
  });
  host.querySelector('#drawer-open-web')?.addEventListener('click', () => {
    invoke('open_external', { url: `https://www.roblox.com/games/${game.placeId}` });
  });

  const loadServers = async () => {
    const listEl = host.querySelector('#drawer-server-list');
    if (!listEl) return;
    listEl.innerHTML = `<div style="font-size:12.5px;color:var(--text-muted);padding:12px 0;">${escapeHtml(t('charts.loadingServers'))}</div>`;
    try {
      const res = await invoke('games_servers', { placeId: String(game.placeId), cursor: null });
      const servers = res?.servers || [];
      if (!servers.length) {
        listEl.innerHTML = `<div style="font-size:12.5px;color:var(--text-muted);padding:12px 0;">${escapeHtml(t('charts.noServers'))}</div>`;
        return;
      }
      listEl.innerHTML = servers
        .map((sv) => {
          const pingColor = sv.ping <= 70 ? 'var(--success)' : sv.ping <= 130 ? 'var(--warning)' : 'var(--danger)';
          return `
            <div class="server-row">
              <div style="display:flex;flex-direction:column;gap:3px;min-width:0;">
                <div style="display:flex;align-items:center;gap:10px;font-size:12.5px;font-weight:600;">
                  <span>${icon('users', 13)} ${sv.playing}/${sv.maxPlayers}</span>
                  <span class="mono" style="color:${pingColor};">${sv.ping} ms</span>
                  <span class="mono" style="color:var(--text-muted);">${Number(sv.fps || 60).toFixed(1)} FPS</span>
                </div>
                <span class="mono" style="font-size:10.5px;color:var(--text-muted);">${escapeHtml(String(sv.id).slice(0, 18))}…</span>
              </div>
              <button type="button" class="btn btn-xs btn-primary" data-join-job="${escapeHtml(sv.id)}">
                ${icon('play', 12)} ${escapeHtml(t('charts.joinServer'))}
              </button>
            </div>
          `;
        })
        .join('');

      listEl.querySelectorAll('[data-join-job]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const accountId = host.querySelector('#drawer-join-account')?.value;
          if (!accountId) return showToast({ kind: 'warning', title: t('charts.joinServer'), message: t('groups.noAccountsToAdd') });
          try {
            await invoke('roblox_launch', { accountId, placeId: String(game.placeId), serverLink: '', jobId: btn.dataset.joinJob });
            showToast({ kind: 'success', title: t('charts.joinServer'), message: game.name });
          } catch (err) {
            showToast({ kind: 'error', title: t('charts.joinServer'), message: String(err?.message || err) });
          }
        });
      });
    } catch (err) {
      listEl.innerHTML = `<div style="font-size:12.5px;color:var(--danger);padding:12px 0;">${escapeHtml(String(err?.message || err))}</div>`;
    }
  };

  host.querySelector('#drawer-reload-servers')?.addEventListener('click', loadServers);
  loadServers();
}
