// Centralized Reactive Frontend State Store for Frieren Manager

export const DEFAULT_SETTINGS = {
  language: 'vi',
  hideToTray: true,
  multiInstance: true,
  signInLock: true,
  antiAfkEnabled: true,
  antiAfkIntervalMin: 17,
  antiAfkKey: 'Shift',
  autoRelaunch: false,
  launchStaggerMs: 3000,
  adaptiveCpu: true,
  autoRamTrim: false,
  ramTrimIntervalMin: 15,
  autoTileOnLaunch: false,
  defaultWindowMode: 'normal',
  tileWidth: 420,
  tileHeight: 260,
  tileCorner: 0,
  tileGap: 6,
  tileMode: 'auto',
  graphicsAuto: true,
  graphicsLevel: 3,
  fpsUnlimited: false,
  fpsCap: 60,
  fpsLockGuard: true,
  masterVolume: 0,
  webhookUrl: '',
  trackingIntervalMin: 5,
  themePreset: 'aureole-twilight',
  wallpaper: 'frieren-meadow.jpg',
  backdropBlur: 4,
  backdropDim: 0.48,
  motionStyle: 'liquid-slide',
  motionSpeed: 1.0,
  manaParticles: true,
  cursorSpotlight: true,
  reducedMotion: false,
  customInstallPath: '',
  // V2 Anti-Overload & Crash Watchdog defaults
  antiOverloadMode: false,
  efficiencyMode: true,
  backgroundCpuMode: 'efficiency',
  cpuAffinityReserveCores: true,
  farmFpsCap: 15,
  ecoRamTrimSec: 20,
  ecoTargetRamMb: 185,
  launchCpuGuardPercent: 88,
  crashWatchdogEnabled: true,
  freezeDetectionEnabled: true,
  freezeTimeoutSec: 45,
  disconnectDetectionEnabled: true,
  relaunchDelaySec: 5,
  relaunchMaxRetries: 5,
  crashWebhookAlert: false,
  // Headless & Personal GUI Customizer
  headlessMode: false,
  customAccentHex: '',
  glassOpacity: 0.64,
  cardRadius: 14,
  uiScale: 1.0,
  customBrandTitle: '',
  customWallpaperData: '',
  // V5 Hard RAM Lock (200-400 MB)
  ramLockEnabled: false,
  ramLockMb: 200,
  // V9 Multi-Monitor Grid & CPU/GPU Spike Elimination
  tileMonitor: -1,
  bgCpuCapPercent: 15,
  preferECoresBg: true,
  autoMinimizeBgSec: 0,
  equalTabMode: true,
};

export const state = {
  appInfo: { version: '1.0.6', name: 'Frieren Manager', platform: 'windows', helperReady: true, mutexHeld: true },
  encStatus: { locked: false, hasPassword: false, algorithm: 'AES-256-GCM + DPAPI' },
  settings: { ...DEFAULT_SETTINGS },
  accounts: [],
  groups: [],
  instances: [], // RunningInstance[]
  previews: {}, // { [accountId]: dataUrl | 'MIN' | 'BLANK' }
  stats: {
    cpuPercent: 0,
    ramPercent: 0,
    ramUsedGb: 0,
    ramTotalGb: 16,
    gpuPercent: 0,
    runningCount: 0,
    helperReady: true,
    mutexHeld: true,
  },
  mixer: {
    graphicsAuto: true,
    graphicsLevel: 3,
    fpsUnlimited: false,
    fpsCap: 60,
    fpsLockGuard: true,
    masterVolume: 0,
    fflags: {},
  },
  fflagsMeta: { active: {}, presets: [] },
  installs: [],
  games: [],
  gamesSort: 'popular',
  gamesQuery: '',
  gamesLoading: false,
  gamesLimit: 24,
  logs: [],

  // UI Ephemeral State
  activeTab: 'accounts',
  accountsView: (() => {
    try {
      const v = localStorage.getItem('frieren_accounts_view');
      return v === 'detailed' || v === 'card' || v === 'compact' ? v : 'detailed';
    } catch {
      return 'detailed';
    }
  })(), // detailed | card | compact
  accountsFilter: 'all', // all | running | idle
  accountsSearch: '',
  globalTargetInput: '',
  helperMessage: '',
  multiSelectMode: false,
  selectedAccountIds: new Set(),

  settingsSubtab: 'general',
  settingsSearch: '',

  logsFilter: 'all', // all | error | launch
  logsSearch: '',
  logsAutoScroll: true,

  // Asset manifest (updated automatically if filenames differ)
  assets: {
    wallpapers: [
      'frieren-meadow.jpg',
      'frieren-starlight.jpg',
      'frieren-snow.jpg',
      'frieren-lanterns.jpg',
      'frieren-grimoire.jpg',
      'frieren-eclipse.jpg',
    ],
    emblem: 'frieren-emblem.png',
  },
};

const listeners = new Map();

export function subscribe(topic, fn) {
  if (!listeners.has(topic)) listeners.set(topic, new Set());
  listeners.get(topic).add(fn);
  return () => listeners.get(topic)?.delete(fn);
}

export function notify(topic, payload) {
  listeners.get(topic)?.forEach((fn) => fn(payload));
  if (topic !== '*') listeners.get('*')?.forEach((fn) => fn({ topic, payload }));
}

export function getInstance(accountId) {
  return state.instances.find((i) => i.accountId === accountId) || null;
}

export function normalizeCropRegion(crop) {
  if (!crop) return null;
  const x = Number(crop.x ?? 0);
  const y = Number(crop.y ?? 0);
  const width = Number(crop.width ?? crop.w ?? 0);
  const height = Number(crop.height ?? crop.h ?? 0);
  if (width <= 0.01 || height <= 0.01) return null;
  return {
    x: Math.max(0, Math.min(1, x)),
    y: Math.max(0, Math.min(1, y)),
    width: Math.max(0.02, Math.min(1 - x, width)),
    height: Math.max(0.02, Math.min(1 - y, height)),
  };
}

export function normalizeWindowMode(mode) {
  const m = String(mode || '').trim().toLowerCase();
  if (m === 'minimized' || m === 'min') return 'min';
  if (m === 'hidden' || m === 'hide') return 'hide';
  if (m === 'small') return 'small';
  return 'normal';
}

export async function resolveTargetSafe(rawInput, invokeFn, onWarn) {
  const raw = String(rawInput || '').trim();
  if (!raw) return { placeId: '', serverLink: '' };
  try {
    const res = await invokeFn('games_resolve_target', { input: raw });
    const placeId = res?.placeId || (/^\d+$/.test(raw) ? raw : '');
    const serverLink = res?.serverLink || (/^https?:/i.test(raw) && !placeId ? raw : '');
    return { placeId, serverLink };
  } catch (err) {
    onWarn?.(err);
    const idMatch = raw.match(/(?:\/games\/|^)(\d{5,})/);
    const isLink = /roblox\.com\/share|privateServerLinkCode=/i.test(raw) || /^https?:/i.test(raw);
    const placeId = idMatch ? idMatch[1] : '';
    const serverLink = isLink && (!placeId || /share|privateServerLinkCode=/i.test(raw)) ? raw : '';
    return { placeId, serverLink };
  }
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
