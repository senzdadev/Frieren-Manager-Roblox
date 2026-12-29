// Shared Blox Fruits Sea 3 State: Full Moon Timer, Visited Servers, V4 & Leviathan Progress

import { t } from './i18n.js';
import { showToast } from './motion.js';

export const BLOX_FRUITS_SEAS = [
  { id: '2753915549', label: 'Sea 1' },
  { id: '4442272183', label: 'Sea 2' },
  { id: '7449423635', label: 'Sea 3' },
];
export const BLOX_FRUITS_ROOT_PLACE_ID = '2753915549';
export const SEA3_PLACE_ID = '7449423635';
export const RACES = [
  { id: 'human', label: 'Human' },
  { id: 'shark', label: 'Shark' },
  { id: 'angel', label: 'Angel' },
  { id: 'rabbit', label: 'Rabbit (Mink)' },
  { id: 'cyborg', label: 'Cyborg' },
  { id: 'ghoul', label: 'Ghoul' },
  { id: 'draco', label: 'Draco' },
];

const JOB_UUID_RE = /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;
const STORAGE_KEY = 'frieren_sea3_hunt_v1';

export function isBloxFruitsPlace(placeId) {
  return BLOX_FRUITS_SEAS.some((s) => s.id === String(placeId));
}

export function extractJobId(text) {
  const m = String(text || '').match(JOB_UUID_RE);
  return m ? m[1].toLowerCase() : '';
}

// ── Visited Server History (session-scoped) ─────────────────────────────────
export const visitedJobs = new Set();
let lastHoppedJobId = '';

export function markJobVisited(jobId) {
  const clean = extractJobId(jobId) || String(jobId || '').trim().toLowerCase();
  if (!clean) return '';
  visitedJobs.add(clean);
  lastHoppedJobId = clean;
  return clean;
}

export function getLastHoppedJobId() {
  return lastHoppedJobId;
}

// ── Shared Full Moon Cycle Timer ────────────────────────────────────────────
let moonTimer = {
  targetTs: 0,
  mode: 'until_fm', // 'until_fm' | 'in_fm'
  jobId: '',
  warnedSoon: false,
  notifiedNow: false,
};
let moonTickHandle = null;
const moonListeners = new Set();

export function formatMmSs(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function getMoonTimerSnapshot() {
  const active = moonTimer.targetTs > 0;
  const remainingMs = active ? Math.max(0, moonTimer.targetTs - Date.now()) : 0;
  const label = active
    ? t(moonTimer.mode === 'in_fm' ? 'charts.fmTimerActive' : 'charts.fmTimerUntil', {
        time: formatMmSs(remainingMs),
      })
    : '';
  return {
    active,
    mode: moonTimer.mode,
    remainingMs,
    jobId: moonTimer.jobId,
    label,
  };
}

export function onMoonTick(fn) {
  moonListeners.add(fn);
  return () => moonListeners.delete(fn);
}

function broadcastMoonTick() {
  const snap = getMoonTimerSnapshot();
  moonListeners.forEach((fn) => {
    try {
      fn(snap);
    } catch {
      // Ignore subscriber errors
    }
  });
}

function tickMoon() {
  const now = Date.now();
  if (moonTimer.targetTs <= 0) {
    stopMoonTimer();
    return;
  }
  const rem = moonTimer.targetTs - now;
  if (moonTimer.mode === 'until_fm') {
    if (rem <= 120_000 && rem > 0 && !moonTimer.warnedSoon) {
      moonTimer.warnedSoon = true;
      showToast({ kind: 'warning', title: t('charts.fmButton'), message: t('charts.fmTimerSoonToast') });
    }
    if (rem <= 0 && !moonTimer.notifiedNow) {
      moonTimer.notifiedNow = true;
      moonTimer.mode = 'in_fm';
      moonTimer.targetTs = now + 5 * 60_000;
      showToast({ kind: 'success', title: t('charts.fmButton'), message: t('charts.fmTimerNowToast') });
    }
  } else if (moonTimer.mode === 'in_fm' && rem <= 0) {
    stopMoonTimer();
    return;
  }
  broadcastMoonTick();
}

export function startMoonTimer(minutes, mode = 'until_fm', jobId = '') {
  moonTimer = {
    targetTs: Date.now() + minutes * 60_000,
    mode,
    jobId: jobId || lastHoppedJobId || '',
    warnedSoon: minutes <= 2,
    notifiedNow: mode === 'in_fm',
  };
  if (!moonTickHandle) {
    moonTickHandle = setInterval(tickMoon, 1000);
  }
  broadcastMoonTick();
}

export function stopMoonTimer() {
  moonTimer.targetTs = 0;
  if (moonTickHandle) {
    clearInterval(moonTickHandle);
    moonTickHandle = null;
  }
  broadcastMoonTick();
}

// ── Persistent V4 & Leviathan Squad Tracker (localStorage) ──────────────────
function defaultProfile() {
  return {
    race: 'human',
    v3: false,
    mirrorFractal: false,
    blueGear: false,
    v4Gears: 0,
    dracoTalon: false,
    dracoWeapons500: false,
    hydraFrozen: false,
    dracoFlames: false,
    seaEvents: 20,
    hasBoat: false,
  };
}

function loadHuntStore() {
  const fallback = {
    subtab: 'fullmoon',
    profiles: {},
    v4SquadIds: [],
    leviSquadIds: [],
    spyBribes: 0,
    heartTarget: 'tiki',
    leaderAccountId: '',
    vipServerLink: '',
  };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return {
      ...fallback,
      ...(parsed && typeof parsed === 'object' ? parsed : {}),
      profiles: parsed?.profiles && typeof parsed.profiles === 'object' ? parsed.profiles : {},
      v4SquadIds: Array.isArray(parsed?.v4SquadIds) ? parsed.v4SquadIds : [],
      leviSquadIds: Array.isArray(parsed?.leviSquadIds) ? parsed.leviSquadIds : [],
    };
  } catch {
    return fallback;
  }
}

export const huntStore = loadHuntStore();

export function saveHuntStore() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(huntStore));
  } catch {
    // Ignore storage quota errors
  }
}

export function getAccountProfile(accountId) {
  if (!huntStore.profiles[accountId]) {
    huntStore.profiles[accountId] = defaultProfile();
  }
  return { ...defaultProfile(), ...huntStore.profiles[accountId] };
}

export function updateAccountProfile(accountId, patch) {
  const cur = getAccountProfile(accountId);
  huntStore.profiles[accountId] = { ...cur, ...patch };
  saveHuntStore();
  return huntStore.profiles[accountId];
}

// Pure validation helpers for Race V4 Trials & Leviathan 5-Player Expedition
export function evaluateV4Squad(accounts, squadIds, profiles) {
  const idSet = new Set(squadIds);
  const selected = accounts.filter((a) => idSet.has(a.id));
  const raceCounts = new Map();
  let hasDraco = false;

  for (const acc of selected) {
    const race = (profiles[acc.id]?.race || 'human').toLowerCase();
    if (race === 'draco') {
      hasDraco = true;
      continue;
    }
    raceCounts.set(race, (raceCounts.get(race) || 0) + 1);
  }

  const distinctStandardRaces = Array.from(raceCounts.keys());
  const duplicateRaces = Array.from(raceCounts.entries())
    .filter(([, count]) => count > 1)
    .map(([race]) => race);

  const ready = distinctStandardRaces.length >= 3 && duplicateRaces.length === 0;
  return {
    selected,
    distinctStandardRaces,
    duplicateRaces,
    hasDraco,
    ready,
  };
}

export function evaluateLeviathanSquad(accounts, squadIds, profiles, spyBribes) {
  const idSet = new Set(squadIds);
  const selected = accounts.filter((a) => idSet.has(a.id));
  let readyCount = 0;
  let cooldownCount = 0;
  let boatOwnerName = '';

  for (const acc of selected) {
    const p = { ...defaultProfile(), ...(profiles[acc.id] || {}) };
    if ((Number(p.seaEvents) || 0) >= 20) readyCount += 1;
    else cooldownCount += 1;
    if (p.hasBoat && !boatOwnerName) boatOwnerName = acc.username;
  }

  const hasBoat = Boolean(boatOwnerName);
  const spyReady = Number(spyBribes || 0) >= 4;
  const ready = selected.length >= 5 && readyCount >= 5;
  return {
    selected,
    readyCount,
    cooldownCount,
    hasBoat,
    boatOwnerName,
    spyReady,
    ready,
  };
}
