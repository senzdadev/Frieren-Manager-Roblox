// Tab 4: Blox Fruits Sea 3 Hunt (Zero-524 Follow/VIP Squad Join, Full Moon, Race V4 & Leviathan)

import { invoke } from '../api.js';
import { icon } from '../icons.js';
import { t } from '../i18n.js';
import { state, escapeHtml } from '../state.js';
import { showToast, moveSubtabPill } from '../motion.js';
import {
  BLOX_FRUITS_ROOT_PLACE_ID,
  SEA3_PLACE_ID,
  RACES,
  extractJobId,
  visitedJobs,
  markJobVisited,
  getLastHoppedJobId,
  getMoonTimerSnapshot,
  startMoonTimer,
  stopMoonTimer,
  onMoonTick,
  huntStore,
  saveHuntStore,
  getAccountProfile,
  updateAccountProfile,
  evaluateV4Squad,
  evaluateLeviathanSquad,
} from '../sea3-state.js';

// Session-scoped server list state (Root 2753915549 allows direct hop; Sea 3 7449423635 is browse & copy JobId)
const serverUi = {
  browsePlaceId: BLOX_FRUITS_ROOT_PLACE_ID,
  servers: [],
  nextCursor: null,
  loading: false,
  error: '',
  loadedOnce: false,
  sortOrder: 'Desc',
  excludeFull: true,
  maxPing: 0,
  minSlots: 1, // 1 (Solo), 3 (V4), 5 (Leviathan)
  joinMode: 'single', // 'single' | 'v4' | 'levi'
  singleAccountId: '',
  reqSeq: 0,
};

let prevHuntPillRect = null;
let moonUnsub = null;

function syncMoonDisplays(snap = getMoonTimerSnapshot()) {
  const pill = document.getElementById('hunt-fm-live-pill');
  if (pill) {
    if (snap.active && snap.label) {
      pill.classList.remove('hidden');
      pill.classList.toggle('is-active-fm', snap.mode === 'in_fm');
      pill.innerHTML = `${icon('moon', 13)} <span>${escapeHtml(snap.label)}</span>`;
    } else {
      pill.classList.add('hidden');
    }
  }
  const bar = document.getElementById('hunt-fm-timer-bar');
  const readout = document.getElementById('hunt-fm-countdown-readout');
  if (bar && readout) {
    if (snap.active && snap.label) {
      bar.classList.remove('hidden');
      bar.classList.toggle('is-active-fm', snap.mode === 'in_fm');
      const suffix = snap.jobId ? ` · ${snap.jobId.slice(0, 8)}…` : '';
      readout.textContent = snap.label + suffix;
    } else {
      bar.classList.add('hidden');
    }
  }
}

if (!moonUnsub) {
  moonUnsub = onMoonTick(syncMoonDisplays);
}

function defaultAccountId(preferred = '') {
  if (preferred && state.accounts.some((a) => a.id === preferred)) return preferred;
  const runningIds = new Set((state.instances || []).map((i) => i.accountId));
  return state.accounts.find((a) => runningIds.has(a.id))?.id || state.accounts[0]?.id || '';
}

function resolveLeaderAccount(squadIds = null) {
  const validPool = squadIds && squadIds.length
    ? state.accounts.filter((a) => squadIds.includes(a.id))
    : state.accounts;
  if (!validPool.length) return null;
  if (huntStore.leaderAccountId) {
    const saved = validPool.find((a) => a.id === huntStore.leaderAccountId);
    if (saved) return saved;
  }
  const runningIds = new Set((state.instances || []).map((i) => i.accountId));
  return validPool.find((a) => runningIds.has(a.id)) || validPool[0];
}

function getFilteredServers() {
  return serverUi.servers.filter((sv) => {
    const open = Math.max(0, (sv.maxPlayers || 12) - (sv.playing || 0));
    if (serverUi.excludeFull && open <= 0) return false;
    if (open < serverUi.minSlots) return false;
    if (serverUi.maxPing > 0 && sv.ping > serverUi.maxPing) return false;
    return true;
  });
}

function activeJoinAccountIds() {
  const validIds = new Set(state.accounts.map((a) => a.id));
  if (serverUi.joinMode === 'v4') {
    return huntStore.v4SquadIds.filter((id) => validIds.has(id));
  }
  if (serverUi.joinMode === 'levi') {
    return huntStore.leviSquadIds.filter((id) => validIds.has(id));
  }
  const id = defaultAccountId(serverUi.singleAccountId);
  return id ? [id] : [];
}

async function fetchRootServers(append = false, container = null) {
  const seq = ++serverUi.reqSeq;
  serverUi.loading = true;
  serverUi.error = '';
  if (!append) {
    serverUi.servers = [];
    serverUi.nextCursor = null;
  }
  if (container) renderServerListSection(container);

  try {
    const res = await invoke('games_servers', {
      placeId: serverUi.browsePlaceId || BLOX_FRUITS_ROOT_PLACE_ID,
      cursor: append ? serverUi.nextCursor : null,
      sortOrder: serverUi.sortOrder,
      excludeFull: serverUi.excludeFull,
      limit: 100,
    });
    if (seq !== serverUi.reqSeq) return false;
    const seen = new Set(serverUi.servers.map((s) => s.id));
    for (const sv of res?.servers || []) {
      if (!seen.has(sv.id)) {
        seen.add(sv.id);
        serverUi.servers.push(sv);
      }
    }
    serverUi.nextCursor = res?.nextCursor || null;
    serverUi.loadedOnce = true;
    return true;
  } catch (err) {
    if (seq !== serverUi.reqSeq) return false;
    serverUi.error = String(err?.message || err);
    return false;
  } finally {
    if (seq === serverUi.reqSeq) {
      serverUi.loading = false;
      if (container) renderServerListSection(container);
    }
  }
}

async function hopTargetAccountsRootJob(accountIds, jobId, label, container, placeIdOverride = '') {
  if (!accountIds.length) {
    showToast({ kind: 'warning', title: label || t('hunt.title'), message: t('groups.noAccountsToAdd') });
    return false;
  }
  const cleanJob = extractJobId(jobId) || String(jobId || '').trim();
  if (!cleanJob) {
    showToast({ kind: 'warning', title: label || t('charts.fmJoinJobBtn'), message: t('charts.fmInvalidJob') });
    return false;
  }
  const targetPlace = String(placeIdOverride || BLOX_FRUITS_ROOT_PLACE_ID).trim() || BLOX_FRUITS_ROOT_PLACE_ID;
  try {
    markJobVisited(cleanJob);
    if (accountIds.length === 1) {
      await invoke('roblox_hop_server', {
        accountId: accountIds[0],
        placeId: targetPlace,
        jobId: cleanJob,
      });
      showToast({
        kind: 'success',
        title: label || t('charts.fmHopBtn'),
        message: `Place ${targetPlace} • ${cleanJob.slice(0, 8)}…`,
      });
    } else {
      const res = await invoke('roblox_hop_squad', {
        accountIds,
        placeId: targetPlace,
        jobId: cleanJob,
      });
      showToast({
        kind: 'success',
        title: label || t('hunt.hopSquadBtn'),
        message: `${t('hunt.hopSquadSuccess', { count: res?.queued || accountIds.length })} (${cleanJob.slice(0, 8)}…)`,
      });
    }
    if (container) renderServerListSection(container);
    return true;
  } catch (err) {
    showToast({ kind: 'error', title: label || t('hunt.title'), message: String(err?.message || err) });
    return false;
  }
}

async function followSquadToLeader(accountIds, leaderAcc, label) {
  if (!leaderAcc) {
    showToast({ kind: 'warning', title: label, message: t('groups.noAccountsToAdd') });
    return;
  }
  const pool = accountIds.length ? accountIds : state.accounts.map((a) => a.id);
  try {
    const res = await invoke('roblox_follow_user', {
      accountIds: pool,
      targetUserId: Number(leaderAcc.userId),
    });
    showToast({
      kind: 'success',
      title: label,
      message: t('hunt.followLeaderSuccess', { count: res?.queued || 1, name: leaderAcc.username }),
    });
  } catch (err) {
    showToast({ kind: 'error', title: label, message: String(err?.message || err) });
  }
}

async function launchSquadVip(accountIds, label) {
  const link = String(huntStore.vipServerLink || '').trim();
  if (!link) {
    showToast({ kind: 'warning', title: label, message: t('hunt.vipMissing') });
    return;
  }
  const pool = accountIds.length ? accountIds : state.accounts.map((a) => a.id);
  if (!pool.length) {
    showToast({ kind: 'warning', title: label, message: t('groups.noAccountsToAdd') });
    return;
  }
  try {
    const res = await invoke('roblox_hop_target', {
      accountIds: pool,
      placeId: BLOX_FRUITS_ROOT_PLACE_ID,
      serverLink: link,
    });
    showToast({
      kind: 'success',
      title: label,
      message: t('hunt.vipSuccess', { count: res?.queued || pool.length }),
    });
  } catch (err) {
    showToast({ kind: 'error', title: label, message: String(err?.message || err) });
  }
}

async function hopBestRootServer({ accountIds, minSlots, preferredSort, label, container }) {
  if (!accountIds.length) {
    showToast({ kind: 'warning', title: label, message: t('groups.noAccountsToAdd') });
    return;
  }
  if (!serverUi.loadedOnce || (preferredSort && serverUi.sortOrder !== preferredSort)) {
    if (preferredSort) serverUi.sortOrder = preferredSort;
    await fetchRootServers(false, container);
  }
  const pickCandidate = () => {
    const cands = serverUi.servers.filter((sv) => {
      const open = Math.max(0, (sv.maxPlayers || 12) - (sv.playing || 0));
      if (open < minSlots) return false;
      if (serverUi.maxPing > 0 && sv.ping > serverUi.maxPing) return false;
      return !visitedJobs.has(String(sv.id).toLowerCase());
    });
    if (!cands.length) return null;
    if (preferredSort === 'Asc') {
      return [...cands].sort((a, b) => a.playing - b.playing || (a.ping || 999) - (b.ping || 999))[0];
    }
    return [...cands].sort((a, b) => (a.ping || 999) - (b.ping || 999))[0];
  };

  let pick = pickCandidate();
  if (!pick && serverUi.nextCursor) {
    await fetchRootServers(true, container);
    pick = pickCandidate();
  }
  if (!pick) {
    showToast({ kind: 'warning', title: label, message: t('charts.fmNoUnvisited') });
    return;
  }
  await hopTargetAccountsRootJob(accountIds, pick.id, label, container);
}

function renderServerListSection(container) {
  const listEl = container.querySelector('#hunt-server-list');
  const countEl = container.querySelector('#hunt-server-count');
  const visitedEl = container.querySelector('#hunt-visited-count');
  const moreWrap = container.querySelector('#hunt-load-more-wrap');
  if (!listEl) return;

  if (visitedEl) visitedEl.textContent = t('charts.fmVisitedCount', { count: visitedJobs.size });

  if (serverUi.loading && serverUi.servers.length === 0) {
    listEl.innerHTML = `<div class="hunt-empty-note">${escapeHtml(t('charts.loadingServers'))}</div>`;
    moreWrap?.classList.add('hidden');
    return;
  }
  if (serverUi.error && serverUi.servers.length === 0) {
    listEl.innerHTML = `<div class="hunt-empty-note" style="color:var(--danger);">${escapeHtml(serverUi.error)}</div>`;
    moreWrap?.classList.add('hidden');
    return;
  }

  const filtered = getFilteredServers();
  if (countEl) {
    countEl.textContent = t('charts.fmFilterCount', { shown: filtered.length, total: serverUi.servers.length });
  }
  if (moreWrap) {
    moreWrap.classList.toggle('hidden', !serverUi.nextCursor);
  }

  if (!filtered.length) {
    listEl.innerHTML = `<div class="hunt-empty-note">${escapeHtml(t('charts.noServers'))}</div>`;
    return;
  }

  const joinIds = activeJoinAccountIds();
  const joinBtnText = joinIds.length > 1 ? `${t('charts.fmHopBtn')} (${joinIds.length})` : t('charts.fmHopBtn');
  const isSea3Browse = serverUi.browsePlaceId === SEA3_PLACE_ID;

  listEl.innerHTML = filtered
    .map((sv) => {
      const open = Math.max(0, (sv.maxPlayers || 12) - (sv.playing || 0));
      const pingColor = sv.ping <= 70 ? 'var(--success)' : sv.ping <= 130 ? 'var(--warning)' : 'var(--danger)';
      const isVisited = visitedJobs.has(String(sv.id).toLowerCase());
      return `
        <div class="server-row ${isVisited ? 'is-visited' : ''}">
          <div style="display:flex;flex-direction:column;gap:3px;min-width:0;">
            <div style="display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:600;flex-wrap:wrap;">
              <span>${icon('users', 13)} ${sv.playing}/${sv.maxPlayers}</span>
              <span class="badge" style="font-size:10.5px;padding:1px 7px;background:var(--accent-soft);border-color:var(--accent-border);color:var(--accent);">${escapeHtml(t('hunt.openSlots', { n: open }))}</span>
              <span class="mono" style="color:${pingColor};">${sv.ping} ms</span>
              <span class="mono" style="color:var(--text-muted);">${Number(sv.fps || 60).toFixed(1)} FPS</span>
              ${isVisited ? `<span class="badge" style="font-size:10px;padding:1px 6px;">${escapeHtml(t('charts.fmVisitedBadge'))}</span>` : ''}
            </div>
            <span class="mono selectable" style="font-size:10.5px;color:var(--text-muted);word-break:break-all;">${escapeHtml(String(sv.id))}</span>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
            <button type="button" class="btn btn-xs ${isSea3Browse ? 'btn-soft' : 'btn-ghost'}" data-hunt-copy="${escapeHtml(sv.id)}" title="${escapeHtml(t('charts.fmCopyJob'))}">
              ${icon('copy', 12)}${isSea3Browse ? ` <span>${escapeHtml(t('charts.fmCopyJob'))}</span>` : ''}
            </button>
            ${
              isSea3Browse
                ? ''
                : `<button type="button" class="btn btn-xs btn-primary" data-hunt-join="${escapeHtml(sv.id)}">
                     ${icon('play', 12)} ${escapeHtml(joinBtnText)}
                   </button>`
            }
          </div>
        </div>
      `;
    })
    .join('');

  listEl.querySelectorAll('[data-hunt-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await navigator.clipboard?.writeText(btn.dataset.huntCopy);
      showToast({ kind: 'info', title: t('common.copied'), message: btn.dataset.huntCopy });
    });
  });

  listEl.querySelectorAll('[data-hunt-join]').forEach((btn) => {
    btn.addEventListener('click', () =>
      hopTargetAccountsRootJob(activeJoinAccountIds(), btn.dataset.huntJoin, t('hunt.title'), container)
    );
  });
}

function renderFullMoonSubtab() {
  const runningIds = new Set((state.instances || []).map((i) => i.accountId));
  const defAcc = defaultAccountId(serverUi.singleAccountId);
  serverUi.singleAccountId = defAcc;
  const leaderAcc = resolveLeaderAccount();
  if (leaderAcc && !huntStore.leaderAccountId) {
    huntStore.leaderAccountId = leaderAcc.id;
  }

  const v4Count = huntStore.v4SquadIds.filter((id) => state.accounts.some((a) => a.id === id)).length;
  const leviCount = huntStore.leviSquadIds.filter((id) => state.accounts.some((a) => a.id === id)).length;

  const leaderOptions = state.accounts
    .map((a) => {
      const tag = runningIds.has(a.id) ? ' • Running' : '';
      return `<option value="${escapeHtml(a.id)}"${a.id === leaderAcc?.id ? ' selected' : ''}>${escapeHtml(a.username)} (#${a.userId})${tag}</option>`;
    })
    .join('');

  const singleOptions = state.accounts
    .map((a) => {
      const tag = runningIds.has(a.id) ? ' • Running' : '';
      return `<option value="${escapeHtml(a.id)}"${a.id === defAcc ? ' selected' : ''}>${escapeHtml(a.username)} (#${a.userId})${tag}</option>`;
    })
    .join('');

  return `
    <div class="hunt-bento">
      <!-- Left Column: Zero-524 Follow Leader + VIP Squad + Full Moon Timer + Mirage Guide -->
      <div class="hunt-col">
        <!-- Card 1: Follow Leader / Host into Sea 3 (0 Error 524) -->
        <section class="glass-card hunt-card" style="border-color:var(--gold-border);">
          <div class="hunt-card-head">
            <span class="hunt-card-title">${icon('users', 16)} <span>${escapeHtml(t('hunt.followCardTitle'))}</span></span>
            <span class="badge mono" style="color:var(--success);border-color:var(--success-border);background:var(--success-soft);">RequestFollowUser</span>
          </div>

          <div class="form-group" style="margin:0;">
            <label class="form-label" for="hunt-leader-select">${escapeHtml(t('hunt.leaderLabel'))}</label>
            <select id="hunt-leader-select" class="select select-sm">
              ${leaderOptions || `<option value="">${escapeHtml(t('groups.noAccountsToAdd'))}</option>`}
            </select>
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <button type="button" class="btn btn-sm btn-soft" id="hunt-launch-leader">
              ${icon('play', 13)} <span>${escapeHtml(t('hunt.launchLeaderBtn'))}</span>
            </button>
            <button type="button" class="btn btn-sm fm-cta-btn" id="hunt-follow-leader">
              ${icon('zap', 13)} <span>${escapeHtml(t('hunt.followLeaderBtn'))}</span>
            </button>
          </div>

          <div class="form-group" style="margin:0;">
            <label class="form-label" for="hunt-follow-host">${escapeHtml(t('hunt.followHostLabel'))}</label>
            <div style="display:flex;gap:7px;">
              <input id="hunt-follow-host" class="input" style="font-size:12px;" placeholder="${escapeHtml(t('hunt.followHostPlaceholder'))}" />
              <button type="button" class="btn btn-sm btn-primary" id="hunt-follow-host-btn" style="flex-shrink:0;">
                ${icon('play', 13)} <span>${escapeHtml(t('hunt.followHostBtn'))}</span>
              </button>
            </div>
          </div>

          <p style="margin:0;font-size:11.5px;color:var(--text-muted);line-height:1.45;">
            ${escapeHtml(t('hunt.followPrivacyHint'))}
          </p>
        </section>

        <!-- Card 2: Quick Join by JobId (Root 2753915549 or Any Game) -->
        <section class="glass-card hunt-card">
          <div class="hunt-card-head">
            <span class="hunt-card-title">${icon('code', 15)} <span>${escapeHtml(t('hunt.jobIdCardTitle'))}</span></span>
          </div>
          <div style="display:flex;gap:7px;flex-wrap:wrap;">
            <input id="hunt-paste-job" class="input mono" style="font-size:12px;flex:2;min-width:180px;" placeholder="${escapeHtml(t('charts.fmPastePlaceholder'))}" />
            <input id="hunt-job-place" class="input mono" style="font-size:12px;width:130px;flex:0 0 130px;" value="${BLOX_FRUITS_ROOT_PLACE_ID}" placeholder="${escapeHtml(t('hunt.jobIdPlacePlaceholder'))}" />
            <button type="button" class="btn btn-sm btn-primary" id="hunt-join-pasted" style="flex-shrink:0;">
              ${icon('play', 13)} <span>${escapeHtml(serverUi.joinMode === 'single' ? t('charts.fmJoinJobBtn') : t('hunt.joinPastedSquad'))}</span>
            </button>
          </div>
          <p style="margin:0;font-size:11.5px;color:var(--text-muted);line-height:1.45;">
            ${escapeHtml(t('hunt.jobIdSea3Warn'))}
          </p>
        </section>

        <!-- Card 3: VIP Server Blox Fruits (Auto Sea 3, Zero Trolls, Zero 524) -->
        <section class="glass-card hunt-card">
          <div class="hunt-card-head">
            <span class="hunt-card-title">${icon('lock', 15)} <span>${escapeHtml(t('hunt.vipCardTitle'))}</span></span>
          </div>
          <div style="display:flex;gap:7px;flex-wrap:wrap;">
            <input id="hunt-vip-link" class="input mono" style="font-size:11.5px;flex:1;min-width:200px;" value="${escapeHtml(huntStore.vipServerLink || '')}" placeholder="${escapeHtml(t('hunt.vipPlaceholder'))}" />
            <button type="button" class="btn btn-sm btn-primary" id="hunt-vip-launch" style="flex-shrink:0;">
              ${icon('play', 13)} <span>${escapeHtml(t('hunt.vipLaunchBtn'))}</span>
            </button>
          </div>
        </section>

        <!-- Card 3: Full Moon Cycle Timer -->
        <section class="glass-card hunt-card">
          <div class="hunt-card-head">
            <span class="hunt-card-title">${icon('moon', 16)} <span>${escapeHtml(t('charts.fmTimerTitle'))}</span></span>
          </div>

          <div class="fm-phase-row">
            <button type="button" class="btn btn-xs" data-hunt-fm-mins="30" data-hunt-fm-mode="until_fm">${escapeHtml(t('charts.fmPhase1'))}</button>
            <button type="button" class="btn btn-xs" data-hunt-fm-mins="20" data-hunt-fm-mode="until_fm">${escapeHtml(t('charts.fmPhase2'))}</button>
            <button type="button" class="btn btn-xs btn-soft" data-hunt-fm-mins="10" data-hunt-fm-mode="until_fm">${escapeHtml(t('charts.fmPhase3'))}</button>
            <button type="button" class="btn btn-xs fm-cta-btn" data-hunt-fm-mins="5" data-hunt-fm-mode="in_fm">${escapeHtml(t('charts.fmPhaseFull'))}</button>
          </div>

          <div class="fm-timer-bar hidden" id="hunt-fm-timer-bar" role="status" aria-atomic="true">
            <div style="display:flex;align-items:center;gap:7px;min-width:0;">
              ${icon('moon', 14)}
              <span class="mono" id="hunt-fm-countdown-readout" style="font-weight:700;font-size:12.5px;"></span>
            </div>
            <button type="button" class="btn btn-xs btn-ghost" id="hunt-fm-timer-stop">${escapeHtml(t('charts.fmTimerStop'))}</button>
          </div>
        </section>

        <!-- Card 4: Mirage Island & Blue Gear Checklist -->
        <section class="glass-card hunt-card">
          <div class="hunt-card-head">
            <span class="hunt-card-title">${icon('compass', 16)} <span>${escapeHtml(t('hunt.mirageCardTitle'))}</span></span>
          </div>
          <ol class="hunt-steps-list">
            <li>${escapeHtml(t('hunt.mirageStep1'))}</li>
            <li>${escapeHtml(t('hunt.mirageStep2'))}</li>
            <li>${escapeHtml(t('hunt.mirageStep3'))}</li>
          </ol>
        </section>
      </div>

      <!-- Right Column: Public Root Place Servers (2753915549 — Zero Error 524) -->
      <section class="glass-card hunt-card hunt-servers-card">
        <div class="hunt-card-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="hunt-card-title">${icon('server', 16)} <span>${escapeHtml(t('hunt.rootServersTitle'))}</span></span>
            <span class="badge mono" id="hunt-server-count" style="font-size:10.5px;"></span>
          </div>
          <button type="button" class="btn btn-xs btn-ghost" id="hunt-reload-servers">${icon('refresh', 13)} ${escapeHtml(t('charts.refreshServers'))}</button>
        </div>

        <div class="segmented" style="align-self:flex-start;flex-wrap:wrap;">
          <button type="button" class="seg-btn ${serverUi.browsePlaceId !== SEA3_PLACE_ID ? 'active' : ''}" data-browse-place="${BLOX_FRUITS_ROOT_PLACE_ID}">${escapeHtml(t('hunt.serverTabRoot'))}</button>
          <button type="button" class="seg-btn ${serverUi.browsePlaceId === SEA3_PLACE_ID ? 'active' : ''}" data-browse-place="${SEA3_PLACE_ID}">${escapeHtml(t('hunt.serverTabSea3'))}</button>
        </div>

        ${
          serverUi.browsePlaceId === SEA3_PLACE_ID
            ? `<div class="fm-note" style="padding:7px 10px;">${icon('info', 13)} <span>${escapeHtml(t('hunt.sea3CopyOnlyHint'))}</span></div>`
            : ''
        }

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <div class="form-group" style="margin:0;">
            <label class="form-label" for="hunt-join-mode">${escapeHtml(t('hunt.squadJoinTarget'))}</label>
            <select id="hunt-join-mode" class="select select-sm">
              <option value="single"${serverUi.joinMode === 'single' ? ' selected' : ''}>${escapeHtml(t('hunt.targetSingle'))}</option>
              <option value="v4"${serverUi.joinMode === 'v4' ? ' selected' : ''}>${escapeHtml(t('hunt.targetV4Squad', { count: v4Count }))}</option>
              <option value="levi"${serverUi.joinMode === 'levi' ? ' selected' : ''}>${escapeHtml(t('hunt.targetLeviSquad', { count: leviCount }))}</option>
            </select>
          </div>
          <div class="form-group" style="margin:0;">
            <label class="form-label" for="hunt-single-account">${escapeHtml(t('charts.joinAccountSelect'))}</label>
            <select id="hunt-single-account" class="select select-sm">
              ${singleOptions || `<option value="">${escapeHtml(t('groups.noAccountsToAdd'))}</option>`}
            </select>
          </div>
        </div>

        <div class="fm-hop-row">
          <button type="button" class="btn btn-sm fm-cta-btn" id="hunt-hop-next">
            ${icon('zap', 14)} <span>${escapeHtml(serverUi.joinMode === 'single' ? t('charts.fmHopNext').replace(/Sea\s*3/i, 'Blox Fruits') : t('hunt.hopSquadBtn'))}</span>
          </button>
          <span class="badge mono" id="hunt-visited-count">${escapeHtml(t('charts.fmVisitedCount', { count: visitedJobs.size }))}</span>
          <button type="button" class="btn btn-xs btn-ghost" id="hunt-reset-visited">${escapeHtml(t('charts.fmResetVisited'))}</button>
        </div>

        <div class="segmented" style="align-self:flex-start;">
          <button type="button" class="seg-btn ${serverUi.minSlots === 1 ? 'active' : ''}" data-slot-preset="1">${escapeHtml(t('hunt.slotPresetSolo'))}</button>
          <button type="button" class="seg-btn ${serverUi.minSlots === 3 ? 'active' : ''}" data-slot-preset="3">${escapeHtml(t('hunt.slotPresetV4'))}</button>
          <button type="button" class="seg-btn ${serverUi.minSlots === 5 ? 'active' : ''}" data-slot-preset="5">${escapeHtml(t('hunt.slotPresetLevi'))}</button>
        </div>

        <div class="server-filters">
          <select id="hunt-sort-order" class="select select-sm">
            <option value="Desc"${serverUi.sortOrder === 'Desc' ? ' selected' : ''}>${escapeHtml(t('charts.fmSortDesc'))}</option>
            <option value="Asc"${serverUi.sortOrder === 'Asc' ? ' selected' : ''}>${escapeHtml(t('charts.fmSortAsc'))}</option>
          </select>
          <select id="hunt-max-ping" class="select select-sm">
            <option value="0"${serverUi.maxPing === 0 ? ' selected' : ''}>${escapeHtml(t('charts.fmPingAll'))}</option>
            <option value="120"${serverUi.maxPing === 120 ? ' selected' : ''}>${escapeHtml(t('charts.fmPing120'))}</option>
            <option value="200"${serverUi.maxPing === 200 ? ' selected' : ''}>${escapeHtml(t('charts.fmPing200'))}</option>
          </select>
          <label class="fm-check-label">
            <input type="checkbox" id="hunt-exclude-full" ${serverUi.excludeFull ? 'checked' : ''} />
            <span>${escapeHtml(t('charts.fmExcludeFull'))}</span>
          </label>
        </div>

        <div class="server-list hunt-server-scroll" id="hunt-server-list"></div>

        <div id="hunt-load-more-wrap" class="hidden">
          <button type="button" class="btn btn-sm btn-soft" id="hunt-load-more" style="width:100%;">
            ${icon('chevron-down', 14)} <span>${escapeHtml(t('charts.fmLoadMoreServers'))}</span>
          </button>
        </div>
      </section>
    </div>
  `;
}

function renderV4Subtab() {
  const runningIds = new Set((state.instances || []).map((i) => i.accountId));
  const squadSet = new Set(huntStore.v4SquadIds);
  const evalRes = evaluateV4Squad(state.accounts, huntStore.v4SquadIds, huntStore.profiles);
  const hasVip = Boolean(String(huntStore.vipServerLink || '').trim());

  let statusKind = 'warn';
  let statusText = t('hunt.v4NeedMore', { count: evalRes.distinctStandardRaces.length });
  if (evalRes.duplicateRaces.length > 0) {
    statusKind = 'danger';
    const dupLabels = evalRes.duplicateRaces.map((r) => RACES.find((x) => x.id === r)?.label || r).join(', ');
    statusText = t('hunt.v4DupWarn', { races: dupLabels });
  } else if (evalRes.ready) {
    statusKind = 'ok';
    statusText = t('hunt.v4ReadyOk', { count: evalRes.distinctStandardRaces.length });
  }

  return `
    <section class="glass-card hunt-status-banner is-${statusKind}" role="status" aria-atomic="true">
      <div class="hunt-banner-left">
        <div class="hunt-card-title">
          ${icon(statusKind === 'ok' ? 'check-circle' : statusKind === 'danger' ? 'alert' : 'sparkles', 17)}
          <span>${escapeHtml(t('hunt.v4BannerTitle'))}</span>
        </div>
        <p class="hunt-banner-msg">${escapeHtml(statusText)}</p>
        ${evalRes.hasDraco ? `<p class="hunt-banner-sub">${escapeHtml(t('hunt.v4DracoNote'))}</p>` : ''}
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <button type="button" class="btn btn-sm btn-soft" id="v4-pick-3">${icon('users', 14)} <span>${escapeHtml(t('hunt.v4SelectAll3'))}</span></button>
        ${
          hasVip
            ? `<button type="button" class="btn btn-sm btn-primary" id="v4-join-vip" ${evalRes.selected.length === 0 ? 'disabled' : ''}>
                 ${icon('lock', 14)} <span>${escapeHtml(t('hunt.v4VipBtn'))}</span>
               </button>`
            : ''
        }
        <button type="button" class="btn btn-sm fm-cta-btn" id="v4-follow-squad" ${evalRes.selected.length < 2 ? 'disabled' : ''}>
          ${icon('zap', 14)} <span>${escapeHtml(t('hunt.v4FollowBtn', { count: evalRes.selected.length }))}</span>
        </button>
      </div>
    </section>

    ${
      state.accounts.length === 0
        ? `<div class="glass-card empty-state"><p>${escapeHtml(t('hunt.v4NoAccounts'))}</p></div>`
        : `<div class="hunt-accounts-grid">
            ${state.accounts
              .map((acc) => {
                const prof = getAccountProfile(acc.id);
                const inSquad = squadSet.has(acc.id);
                const isRunning = runningIds.has(acc.id);
                const isDraco = prof.race === 'draco';
                const doneSteps = isDraco
                  ? [prof.dracoTalon, prof.dracoWeapons500, prof.hydraFrozen, prof.dracoFlames].filter(Boolean).length
                  : [prof.v3, prof.mirrorFractal, prof.blueGear, (prof.v4Gears || 0) >= 4].filter(Boolean).length;
                const pct = Math.round((doneSteps / 4) * 100);

                return `
                  <article class="glass-card hunt-acc-card ${inSquad ? 'is-selected' : ''}" data-v4-card="${escapeHtml(acc.id)}">
                    <div class="hunt-acc-head">
                      <label class="fm-check-label" style="font-weight:700;color:var(--text-primary);gap:8px;">
                        <input type="checkbox" class="acc-check" data-v4-squad="${escapeHtml(acc.id)}" ${inSquad ? 'checked' : ''} />
                        <span>${escapeHtml(acc.username)}</span>
                      </label>
                      <span class="badge mono" style="font-size:10.5px;${isRunning ? 'color:var(--success);border-color:var(--success-border);background:var(--success-soft);' : ''}">
                        ${isRunning ? 'Running' : `#${acc.userId}`}
                      </span>
                    </div>

                    <div class="form-group" style="margin:0;">
                      <label class="form-label" style="font-size:11px;">${escapeHtml(t('hunt.v4RaceLabel'))}</label>
                      <select class="select select-sm" data-v4-race="${escapeHtml(acc.id)}">
                        ${RACES.map((r) => `<option value="${r.id}"${prof.race === r.id ? ' selected' : ''}>${r.label}</option>`).join('')}
                      </select>
                    </div>

                    <div class="hunt-progress-track"><div class="hunt-progress-fill" style="width:${pct}%;"></div></div>

                    ${
                      isDraco
                        ? `
                      <div class="hunt-checklist">
                        <label class="fm-check-label"><input type="checkbox" data-v4-field="dracoTalon" data-acc="${escapeHtml(acc.id)}" ${prof.dracoTalon ? 'checked' : ''} /><span>${escapeHtml(t('hunt.v4DracoTalon'))}</span></label>
                        <label class="fm-check-label"><input type="checkbox" data-v4-field="dracoWeapons500" data-acc="${escapeHtml(acc.id)}" ${prof.dracoWeapons500 ? 'checked' : ''} /><span>${escapeHtml(t('hunt.v4DracoWeapons'))}</span></label>
                        <label class="fm-check-label"><input type="checkbox" data-v4-field="hydraFrozen" data-acc="${escapeHtml(acc.id)}" ${prof.hydraFrozen ? 'checked' : ''} /><span>${escapeHtml(t('hunt.v4HydraFrozen'))}</span></label>
                        <label class="fm-check-label"><input type="checkbox" data-v4-field="dracoFlames" data-acc="${escapeHtml(acc.id)}" ${prof.dracoFlames ? 'checked' : ''} /><span>${escapeHtml(t('hunt.v4DracoFlames'))}</span></label>
                      </div>`
                        : `
                      <div class="hunt-checklist">
                        <label class="fm-check-label"><input type="checkbox" data-v4-field="v3" data-acc="${escapeHtml(acc.id)}" ${prof.v3 ? 'checked' : ''} /><span>${escapeHtml(t('hunt.v4CheckV3'))}</span></label>
                        <label class="fm-check-label"><input type="checkbox" data-v4-field="mirrorFractal" data-acc="${escapeHtml(acc.id)}" ${prof.mirrorFractal ? 'checked' : ''} /><span>${escapeHtml(t('hunt.v4CheckMirror'))}</span></label>
                        <label class="fm-check-label"><input type="checkbox" data-v4-field="blueGear" data-acc="${escapeHtml(acc.id)}" ${prof.blueGear ? 'checked' : ''} /><span>${escapeHtml(t('hunt.v4CheckBlueGear'))}</span></label>
                      </div>
                      <div class="hunt-stepper-row">
                        <span style="font-size:12px;color:var(--text-secondary);">${escapeHtml(t('hunt.v4GearsLabel'))}</span>
                        <div style="display:flex;align-items:center;gap:6px;">
                          <button type="button" class="btn btn-xs" data-v4-gear-delta="-1" data-acc="${escapeHtml(acc.id)}">-</button>
                          <span class="badge mono" style="min-width:44px;text-align:center;">${Number(prof.v4Gears || 0)}/5</span>
                          <button type="button" class="btn btn-xs" data-v4-gear-delta="1" data-acc="${escapeHtml(acc.id)}">+</button>
                        </div>
                      </div>`
                    }
                  </article>
                `;
              })
              .join('')}
          </div>`
    }
  `;
}

function renderLeviathanSubtab() {
  const runningIds = new Set((state.instances || []).map((i) => i.accountId));
  const squadSet = new Set(huntStore.leviSquadIds);
  const evalRes = evaluateLeviathanSquad(state.accounts, huntStore.leviSquadIds, huntStore.profiles, huntStore.spyBribes);
  const bribes = Math.max(0, Math.min(4, Number(huntStore.spyBribes || 0)));
  const spyHint = t(`hunt.leviSpyHint${bribes}`);
  const hasVip = Boolean(String(huntStore.vipServerLink || '').trim());

  return `
    <section class="glass-card hunt-status-banner is-${evalRes.ready ? 'ok' : 'warn'}" role="status" aria-atomic="true">
      <div class="hunt-banner-left">
        <div class="hunt-card-title">
          ${icon('snowflake', 17)}
          <span>${escapeHtml(t('hunt.leviBannerTitle'))}</span>
        </div>
        <p class="hunt-banner-msg">
          ${escapeHtml(evalRes.ready ? t('hunt.leviReadyOk', { ready: evalRes.readyCount, total: evalRes.selected.length }) : t('hunt.leviNeed5', { ready: evalRes.readyCount }))}
        </p>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <button type="button" class="btn btn-sm btn-soft" id="levi-pick-5">${icon('users', 14)} <span>${escapeHtml(t('hunt.leviSelectAll5'))}</span></button>
        ${
          hasVip
            ? `<button type="button" class="btn btn-sm btn-primary" id="levi-join-vip" ${evalRes.selected.length === 0 ? 'disabled' : ''}>
                 ${icon('lock', 14)} <span>${escapeHtml(t('hunt.leviVipBtn'))}</span>
               </button>`
            : ''
        }
        <button type="button" class="btn btn-sm fm-cta-btn" id="levi-follow-squad" ${evalRes.selected.length < 2 ? 'disabled' : ''}>
          ${icon('anchor', 14)} <span>${escapeHtml(t('hunt.leviFollowBtn', { count: evalRes.selected.length }))}</span>
        </button>
      </div>
    </section>

    <div class="hunt-bento" style="margin-bottom:14px;">
      <section class="glass-card hunt-card">
        <div class="hunt-card-head">
          <span class="hunt-card-title">${icon('sparkles', 15)} <span>${escapeHtml(t('hunt.leviSpyTitle'))}</span></span>
          <button type="button" class="btn btn-xs btn-ghost" id="levi-bribe-reset">${escapeHtml(t('charts.fmResetVisited'))}</button>
        </div>
        <div class="spy-bribe-pills">
          ${[1, 2, 3, 4]
            .map(
              (n) => `
            <button type="button" class="sea-pill ${bribes >= n ? 'active' : ''}" data-levi-bribe="${n}">
              <span>#${n}</span>
              <span class="mono" style="font-size:10px;opacity:0.75;">${n * 1500}F</span>
            </button>`
            )
            .join('')}
        </div>
        <p style="margin:0;font-size:12px;color:${bribes >= 4 ? 'var(--success)' : 'var(--text-secondary)'};font-weight:${bribes >= 4 ? '600' : '400'};">${escapeHtml(spyHint)}</p>
      </section>

      <section class="glass-card hunt-card">
        <div class="hunt-card-head">
          <span class="hunt-card-title">${icon('anchor', 15)} <span>${escapeHtml(t('hunt.leviBoatTitle'))}</span></span>
          <button type="button" class="btn btn-xs btn-ghost" id="levi-reset-all-cd">${escapeHtml(t('hunt.leviResetAllCd'))}</button>
        </div>
        <p style="margin:0;font-size:12px;color:${evalRes.hasBoat ? 'var(--success)' : 'var(--warning)'};font-weight:600;">
          ${escapeHtml(evalRes.hasBoat ? t('hunt.leviBoatOwner', { name: evalRes.boatOwnerName }) : t('hunt.leviBoatMissing'))}
        </p>
        <div class="segmented" style="flex-wrap:wrap;">
          <button type="button" class="seg-btn ${huntStore.heartTarget !== 'hydra' ? 'active' : ''}" data-heart-target="tiki">${escapeHtml(t('hunt.leviDestTiki'))}</button>
          <button type="button" class="seg-btn ${huntStore.heartTarget === 'hydra' ? 'active' : ''}" data-heart-target="hydra">${escapeHtml(t('hunt.leviDestHydra'))}</button>
        </div>
      </section>
    </div>

    <div class="levi-flow-strip">
      <div class="levi-flow-step ${evalRes.ready ? 'done' : ''}">${escapeHtml(t('hunt.leviStep1'))}</div>
      <div class="levi-flow-step ${bribes >= 4 ? 'done' : ''}">${escapeHtml(t('hunt.leviStep2'))}</div>
      <div class="levi-flow-step ${evalRes.hasBoat ? 'done' : ''}">${escapeHtml(t('hunt.leviStep3'))}</div>
      <div class="levi-flow-step">${escapeHtml(t('hunt.leviStep4'))}</div>
    </div>

    ${
      state.accounts.length === 0
        ? `<div class="glass-card empty-state"><p>${escapeHtml(t('hunt.leviNoAccounts'))}</p></div>`
        : `<div class="hunt-accounts-grid">
            ${state.accounts
              .map((acc) => {
                const prof = getAccountProfile(acc.id);
                const inSquad = squadSet.has(acc.id);
                const isRunning = runningIds.has(acc.id);
                const se = Math.max(0, Math.min(20, Number(prof.seaEvents ?? 20)));
                const isReady = se >= 20;
                const pct = Math.round((se / 20) * 100);

                return `
                  <article class="glass-card hunt-acc-card ${inSquad ? 'is-selected' : ''}">
                    <div class="hunt-acc-head">
                      <label class="fm-check-label" style="font-weight:700;color:var(--text-primary);gap:8px;">
                        <input type="checkbox" class="acc-check" data-levi-squad="${escapeHtml(acc.id)}" ${inSquad ? 'checked' : ''} />
                        <span>${escapeHtml(acc.username)}</span>
                      </label>
                      <span class="badge mono" style="font-size:10.5px;${isRunning ? 'color:var(--success);border-color:var(--success-border);background:var(--success-soft);' : ''}">
                        ${isRunning ? 'Running' : `#${acc.userId}`}
                      </span>
                    </div>

                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                      <span style="font-size:12px;font-weight:600;color:${isReady ? 'var(--success)' : 'var(--warning)'};">
                        ${escapeHtml(isReady ? t('hunt.leviCdReady') : t('hunt.leviCdNeed', { left: 20 - se }))}
                      </span>
                      <span class="badge mono">${se}/20 SE</span>
                    </div>

                    <div class="hunt-progress-track"><div class="hunt-progress-fill ${isReady ? 'is-ok' : ''}" style="width:${pct}%;"></div></div>

                    <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                      <button type="button" class="btn btn-xs" data-levi-se-delta="-1" data-acc="${escapeHtml(acc.id)}">-1</button>
                      <button type="button" class="btn btn-xs" data-levi-se-delta="1" data-acc="${escapeHtml(acc.id)}">+1</button>
                      <button type="button" class="btn btn-xs btn-soft" data-levi-se-delta="5" data-acc="${escapeHtml(acc.id)}">+5</button>
                      <button type="button" class="btn btn-xs btn-primary" data-levi-se-set="20" data-acc="${escapeHtml(acc.id)}">${escapeHtml(t('hunt.leviMarkReady'))}</button>
                      <button type="button" class="btn btn-xs btn-ghost" data-levi-se-set="0" data-acc="${escapeHtml(acc.id)}">${escapeHtml(t('hunt.leviResetCd'))}</button>
                    </div>

                    <label class="fm-check-label" style="margin-top:2px;">
                      <input type="checkbox" data-levi-boat="${escapeHtml(acc.id)}" ${prof.hasBoat ? 'checked' : ''} />
                      <span>${icon('anchor', 12)} ${escapeHtml(t('hunt.leviHasBoat'))}</span>
                    </label>
                  </article>
                `;
              })
              .join('')}
          </div>`
    }
  `;
}

export function renderHuntTab(container) {
  if (!container) return;

  const activeSub = huntStore.subtab || 'fullmoon';

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-wrap">
        <h1 class="page-title">
          <span>${escapeHtml(t('hunt.title'))}</span>
          <span class="count-pill mono">Root ${BLOX_FRUITS_ROOT_PLACE_ID}</span>
        </h1>
        <p class="page-subtitle">${escapeHtml(t('hunt.subtitle'))}</p>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <span id="hunt-fm-live-pill" class="fm-live-pill hidden" role="status" aria-atomic="true"></span>
      </div>
    </div>

    <div class="fm-note" style="margin-bottom:14px;">
      ${icon('info', 14)}
      <span>${escapeHtml(t('hunt.apiBanner'))}</span>
    </div>

    <div class="charts-toolbar" style="margin-bottom:16px;">
      <div class="subtab-bar" id="hunt-subtab-bar" style="flex-wrap:wrap;">
        <div class="subtab-pill" id="hunt-subtab-pill"></div>
        <button type="button" class="subtab-btn ${activeSub === 'fullmoon' ? 'active' : ''}" data-hunt-subtab="fullmoon">
          ${icon('moon', 14)} ${escapeHtml(t('hunt.subtabFullMoon'))}
        </button>
        <button type="button" class="subtab-btn ${activeSub === 'v4' ? 'active' : ''}" data-hunt-subtab="v4">
          ${icon('sparkles', 14)} ${escapeHtml(t('hunt.subtabV4'))}
        </button>
        <button type="button" class="subtab-btn ${activeSub === 'leviathan' ? 'active' : ''}" data-hunt-subtab="leviathan">
          ${icon('snowflake', 14)} ${escapeHtml(t('hunt.subtabLevi'))}
        </button>
      </div>
    </div>

    <div id="hunt-subtab-body">
      ${
        activeSub === 'v4'
          ? renderV4Subtab()
          : activeSub === 'leviathan'
          ? renderLeviathanSubtab()
          : renderFullMoonSubtab()
      }
    </div>
  `;

  syncMoonDisplays();

  requestAnimationFrame(() => {
    const bar = container.querySelector('#hunt-subtab-bar');
    const pill = container.querySelector('#hunt-subtab-pill');
    const active = bar?.querySelector('.subtab-btn.active');
    prevHuntPillRect = moveSubtabPill(bar, pill, active, prevHuntPillRect);
  });

  container.querySelectorAll('[data-hunt-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      huntStore.subtab = btn.dataset.huntSubtab;
      saveHuntStore();
      renderHuntTab(container);
    });
  });

  // ── Full Moon, Follow Leader, VIP & Root Server Finder events ──
  if (activeSub === 'fullmoon') {
    container.querySelector('#hunt-leader-select')?.addEventListener('change', (e) => {
      huntStore.leaderAccountId = e.target.value;
      saveHuntStore();
    });

    container.querySelector('#hunt-launch-leader')?.addEventListener('click', async () => {
      const leader = resolveLeaderAccount();
      if (!leader) return showToast({ kind: 'warning', title: t('hunt.title'), message: t('groups.noAccountsToAdd') });
      try {
        await invoke('roblox_hop_target', {
          accountIds: [leader.id],
          placeId: BLOX_FRUITS_ROOT_PLACE_ID,
          serverLink: '',
        });
        showToast({
          kind: 'success',
          title: t('hunt.launchLeaderBtn'),
          message: t('hunt.launchLeaderSuccess', { name: leader.username }),
        });
      } catch (err) {
        showToast({ kind: 'error', title: t('hunt.launchLeaderBtn'), message: String(err?.message || err) });
      }
    });

    container.querySelector('#hunt-follow-leader')?.addEventListener('click', () => {
      const leader = resolveLeaderAccount();
      const targetIds = serverUi.joinMode === 'single' ? state.accounts.map((a) => a.id) : activeJoinAccountIds();
      followSquadToLeader(targetIds, leader, t('hunt.followLeaderBtn'));
    });

    const hostInp = container.querySelector('#hunt-follow-host');
    const triggerFollowHost = async () => {
      const raw = String(hostInp?.value || '').trim();
      if (!raw) return;
      try {
        const resolved = await invoke('roblox_resolve_user', { input: raw });
        const ids = activeJoinAccountIds();
        const res = await invoke('roblox_follow_user', {
          accountIds: ids,
          targetUserId: Number(resolved.userId),
        });
        showToast({
          kind: 'success',
          title: t('hunt.followHostBtn'),
          message: t('hunt.followLeaderSuccess', { count: res?.queued || ids.length, name: resolved.username }),
        });
      } catch (err) {
        showToast({ kind: 'error', title: t('hunt.followHostBtn'), message: String(err?.message || err) });
      }
    };
    container.querySelector('#hunt-follow-host-btn')?.addEventListener('click', triggerFollowHost);
    hostInp?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') triggerFollowHost();
    });

    const pasteJobInp = container.querySelector('#hunt-paste-job');
    const pastePlaceInp = container.querySelector('#hunt-job-place');
    const triggerPasteJob = async () => {
      const extracted = extractJobId(pasteJobInp?.value || '');
      if (!extracted) {
        showToast({ kind: 'warning', title: t('charts.fmJoinJobBtn'), message: t('charts.fmInvalidJob') });
        return;
      }
      const placeId = String(pastePlaceInp?.value || BLOX_FRUITS_ROOT_PLACE_ID).trim() || BLOX_FRUITS_ROOT_PLACE_ID;
      const ok = await hopTargetAccountsRootJob(activeJoinAccountIds(), extracted, t('charts.fmJoinJobBtn'), container, placeId);
      if (ok && pasteJobInp) pasteJobInp.value = '';
    };
    container.querySelector('#hunt-join-pasted')?.addEventListener('click', triggerPasteJob);
    pasteJobInp?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') triggerPasteJob();
    });

    container.querySelectorAll('[data-browse-place]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextPlace = btn.dataset.browsePlace;
        if (nextPlace === serverUi.browsePlaceId) return;
        serverUi.browsePlaceId = nextPlace;
        serverUi.loadedOnce = false;
        renderHuntTab(container);
      });
    });

    const vipInp = container.querySelector('#hunt-vip-link');
    vipInp?.addEventListener('input', () => {
      huntStore.vipServerLink = vipInp.value.trim();
      saveHuntStore();
    });
    container.querySelector('#hunt-vip-launch')?.addEventListener('click', () => {
      const ids = activeJoinAccountIds();
      launchSquadVip(ids, t('hunt.vipLaunchBtn'));
    });

    container.querySelectorAll('[data-hunt-fm-mins]').forEach((btn) => {
      btn.addEventListener('click', () => {
        startMoonTimer(Number(btn.dataset.huntFmMins) || 10, btn.dataset.huntFmMode || 'until_fm', getLastHoppedJobId());
      });
    });
    container.querySelector('#hunt-fm-timer-stop')?.addEventListener('click', stopMoonTimer);

    container.querySelector('#hunt-join-mode')?.addEventListener('change', (e) => {
      serverUi.joinMode = e.target.value;
      renderHuntTab(container);
    });
    container.querySelector('#hunt-single-account')?.addEventListener('change', (e) => {
      serverUi.singleAccountId = e.target.value;
    });

    container.querySelectorAll('[data-slot-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        serverUi.minSlots = Number(btn.dataset.slotPreset) || 1;
        container.querySelectorAll('[data-slot-preset]').forEach((b) => b.classList.toggle('active', b === btn));
        renderServerListSection(container);
      });
    });

    container.querySelector('#hunt-sort-order')?.addEventListener('change', (e) => {
      serverUi.sortOrder = e.target.value === 'Asc' ? 'Asc' : 'Desc';
      fetchRootServers(false, container);
    });
    container.querySelector('#hunt-max-ping')?.addEventListener('change', (e) => {
      serverUi.maxPing = Number(e.target.value) || 0;
      renderServerListSection(container);
    });
    container.querySelector('#hunt-exclude-full')?.addEventListener('change', (e) => {
      serverUi.excludeFull = Boolean(e.target.checked);
      fetchRootServers(false, container);
    });
    container.querySelector('#hunt-reload-servers')?.addEventListener('click', () => fetchRootServers(false, container));
    container.querySelector('#hunt-load-more')?.addEventListener('click', () => fetchRootServers(true, container));
    container.querySelector('#hunt-reset-visited')?.addEventListener('click', () => {
      visitedJobs.clear();
      renderServerListSection(container);
    });
    container.querySelector('#hunt-hop-next')?.addEventListener('click', () => {
      if (serverUi.browsePlaceId === SEA3_PLACE_ID) {
        serverUi.browsePlaceId = BLOX_FRUITS_ROOT_PLACE_ID;
        serverUi.loadedOnce = false;
      }
      const ids = activeJoinAccountIds();
      const needed = Math.max(serverUi.minSlots, ids.length);
      hopBestRootServer({
        accountIds: ids,
        minSlots: needed,
        preferredSort: serverUi.sortOrder,
        label: ids.length > 1 ? t('hunt.hopSquadBtn') : t('charts.fmHopBtn'),
        container,
      });
    });

    if (!serverUi.loadedOnce && !serverUi.loading) {
      fetchRootServers(false, container);
    } else {
      renderServerListSection(container);
    }
  }

  // ── Race V4 Squad events ──
  if (activeSub === 'v4') {
    container.querySelector('#v4-pick-3')?.addEventListener('click', () => {
      huntStore.v4SquadIds = state.accounts.slice(0, 3).map((a) => a.id);
      saveHuntStore();
      renderHuntTab(container);
    });
    container.querySelector('#v4-join-vip')?.addEventListener('click', () => {
      const ids = huntStore.v4SquadIds.filter((id) => state.accounts.some((a) => a.id === id));
      launchSquadVip(ids, t('hunt.subtabV4'));
    });
    container.querySelector('#v4-follow-squad')?.addEventListener('click', () => {
      const ids = huntStore.v4SquadIds.filter((id) => state.accounts.some((a) => a.id === id));
      const leader = resolveLeaderAccount(ids);
      followSquadToLeader(ids, leader, t('hunt.subtabV4'));
    });
    container.querySelectorAll('[data-v4-squad]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const id = cb.dataset.v4Squad;
        const set = new Set(huntStore.v4SquadIds);
        if (cb.checked) set.add(id);
        else set.delete(id);
        huntStore.v4SquadIds = Array.from(set);
        saveHuntStore();
        renderHuntTab(container);
      });
    });
    container.querySelectorAll('[data-v4-race]').forEach((sel) => {
      sel.addEventListener('change', () => {
        updateAccountProfile(sel.dataset.v4Race, { race: sel.value });
        renderHuntTab(container);
      });
    });
    container.querySelectorAll('[data-v4-field]').forEach((cb) => {
      cb.addEventListener('change', () => {
        updateAccountProfile(cb.dataset.acc, { [cb.dataset.v4Field]: Boolean(cb.checked) });
        renderHuntTab(container);
      });
    });
    container.querySelectorAll('[data-v4-gear-delta]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cur = getAccountProfile(btn.dataset.acc).v4Gears || 0;
        const next = Math.max(0, Math.min(5, cur + Number(btn.dataset.v4GearDelta)));
        updateAccountProfile(btn.dataset.acc, { v4Gears: next });
        renderHuntTab(container);
      });
    });
  }

  // ── Leviathan Expedition events ──
  if (activeSub === 'leviathan') {
    container.querySelector('#levi-pick-5')?.addEventListener('click', () => {
      huntStore.leviSquadIds = state.accounts.slice(0, 5).map((a) => a.id);
      saveHuntStore();
      renderHuntTab(container);
    });
    container.querySelector('#levi-join-vip')?.addEventListener('click', () => {
      const ids = huntStore.leviSquadIds.filter((id) => state.accounts.some((a) => a.id === id));
      launchSquadVip(ids, t('hunt.subtabLevi'));
    });
    container.querySelector('#levi-follow-squad')?.addEventListener('click', () => {
      const ids = huntStore.leviSquadIds.filter((id) => state.accounts.some((a) => a.id === id));
      const leader = resolveLeaderAccount(ids);
      followSquadToLeader(ids, leader, t('hunt.subtabLevi'));
    });
    container.querySelectorAll('[data-levi-bribe]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const n = Number(btn.dataset.leviBribe);
        huntStore.spyBribes = huntStore.spyBribes === n ? n - 1 : n;
        saveHuntStore();
        renderHuntTab(container);
      });
    });
    container.querySelector('#levi-bribe-reset')?.addEventListener('click', () => {
      huntStore.spyBribes = 0;
      saveHuntStore();
      renderHuntTab(container);
    });
    container.querySelectorAll('[data-heart-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        huntStore.heartTarget = btn.dataset.heartTarget;
        saveHuntStore();
        renderHuntTab(container);
      });
    });
    container.querySelector('#levi-reset-all-cd')?.addEventListener('click', () => {
      const targets = huntStore.leviSquadIds.length ? huntStore.leviSquadIds : state.accounts.map((a) => a.id);
      targets.forEach((id) => updateAccountProfile(id, { seaEvents: 0 }));
      huntStore.spyBribes = 0;
      saveHuntStore();
      renderHuntTab(container);
    });
    container.querySelectorAll('[data-levi-squad]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const id = cb.dataset.leviSquad;
        const set = new Set(huntStore.leviSquadIds);
        if (cb.checked) set.add(id);
        else set.delete(id);
        huntStore.leviSquadIds = Array.from(set);
        saveHuntStore();
        renderHuntTab(container);
      });
    });
    container.querySelectorAll('[data-levi-se-delta]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cur = Number(getAccountProfile(btn.dataset.acc).seaEvents ?? 20);
        const next = Math.max(0, Math.min(20, cur + Number(btn.dataset.leviSeDelta)));
        updateAccountProfile(btn.dataset.acc, { seaEvents: next });
        renderHuntTab(container);
      });
    });
    container.querySelectorAll('[data-levi-se-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        updateAccountProfile(btn.dataset.acc, { seaEvents: Number(btn.dataset.leviSeSet) });
        renderHuntTab(container);
      });
    });
    container.querySelectorAll('[data-levi-boat]').forEach((cb) => {
      cb.addEventListener('change', () => {
        updateAccountProfile(cb.dataset.leviBoat, { hasBoat: Boolean(cb.checked) });
        renderHuntTab(container);
      });
    });
  }
}
