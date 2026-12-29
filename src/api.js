// Dual-Mode Tauri 2 IPC Bridge + Realistic Browser Demo Mock
// Wired 100% to IPC_CONTRACT.md (camelCase args & serde camelCase payloads)

export const isTauri = () => Boolean(window.__TAURI__?.core?.invoke);

// ---------- Demo Mock State (only used outside Tauri) ----------
const mockListeners = new Map();
let mockLogSeq = 5;

function emitMock(event, payload) {
  const fns = mockListeners.get(event);
  if (fns) fns.forEach((fn) => fn({ payload }));
}

function nowTs() {
  const d = new Date();
  return d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0');
}

function pushMockLog(category, level, message, meta = '') {
  const entry = {
    id: ++mockLogSeq,
    timestamp: nowTs(),
    category,
    level,
    message,
    meta,
  };
  mockDB.logs.push(entry);
  if (mockDB.logs.length > 500) mockDB.logs.shift();
  emitMock('log-entry', entry);
  return entry;
}

function makeDemoPreviewDataUrl(label, accent = '#67B8FF') {
  try {
    const c = document.createElement('canvas');
    c.width = 480;
    c.height = 270;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 480, 270);
    g.addColorStop(0, '#0c162b');
    g.addColorStop(0.55, '#132548');
    g.addColorStop(1, '#1d193a');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 480, 270);
    ctx.strokeStyle = accent;
    ctx.globalAlpha = 0.25;
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      ctx.arc(360, 120, 26 + i * 24, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgba(8,14,26,0.72)';
    ctx.fillRect(14, 14, 230, 52);
    ctx.strokeStyle = accent;
    ctx.strokeRect(14, 14, 230, 52);
    ctx.fillStyle = '#F4F7FC';
    ctx.font = 'bold 14px sans-serif';
    ctx.fillText(label, 26, 37);
    ctx.fillStyle = '#E8C374';
    ctx.font = '11px monospace';
    ctx.fillText('LIVE ROBLOX PREVIEW  60 FPS', 26, 55);
    return c.toDataURL('image/png');
  } catch {
    return 'BLANK';
  }
}

const mockDB = {
  enc: { locked: false, hasPassword: false, password: null, algorithm: 'AES-256-GCM + DPAPI' },
  settings: {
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
    backdropBlur: 18,
    backdropDim: 0.62,
    motionStyle: 'liquid-slide',
    motionSpeed: 1.0,
    manaParticles: true,
    cursorSpotlight: true,
    reducedMotion: false,
    customInstallPath: '',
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
    headlessMode: false,
    customAccentHex: '',
    glassOpacity: 0.64,
    cardRadius: 14,
    uiScale: 1.0,
    customBrandTitle: '',
    customWallpaperData: '',
    ramLockEnabled: false,
    ramLockMb: 200,
    tileMonitor: -1,
    equalTabMode: true,
    bgCpuCapPercent: 15,
    preferECoresBg: true,
    autoMinimizeBgSec: 0,
  },
  accounts: [
    {
      id: 'demo-acc-1',
      userId: 8499388634,
      username: 'Frieren_Aureole',
      displayName: 'Frieren',
      avatarUrl: '',
      placeId: '2753915549',
      serverLink: '',
      jobId: '',
      note: 'Main Blox Fruits Sea 3',
      fpsCap: 60,
      graphicsLevel: 3,
      windowMode: 'normal',
      cpuPriority: 'normal',
      ramLimitMb: 1200,
      autoRelaunch: true,
      trackAuto: true,
      cropRegion: null,
      createdAt: 1735100000,
      hasCookie: true,
    },
    {
      id: 'demo-acc-2',
      userId: 8499388901,
      username: 'Fern_Zoltraak',
      displayName: 'Fern',
      avatarUrl: '',
      placeId: '2753915549',
      serverLink: 'https://www.roblox.com/share?code=aureole-vip-99&type=Server',
      jobId: '',
      note: 'AFK Farm Night Squad',
      fpsCap: 30,
      graphicsLevel: 1,
      windowMode: 'small',
      cpuPriority: 'below_normal',
      ramLimitMb: 900,
      autoRelaunch: true,
      trackAuto: false,
      cropRegion: { x: 0.08, y: 0.1, width: 0.45, height: 0.35 },
      createdAt: 1735100120,
      hasCookie: true,
    },
    {
      id: 'demo-acc-3',
      userId: 8499389210,
      username: 'Stark_Eisen',
      displayName: 'Stark',
      avatarUrl: '',
      placeId: '8737899170',
      serverLink: '',
      jobId: '',
      note: 'Pet Simulator 99',
      fpsCap: null,
      graphicsLevel: null,
      windowMode: 'normal',
      cpuPriority: 'normal',
      ramLimitMb: null,
      autoRelaunch: false,
      trackAuto: false,
      cropRegion: null,
      createdAt: 1735100400,
      hasCookie: true,
    },
  ],
  groups: [
    {
      id: 'demo-grp-1',
      name: 'Blox Fruits Aureole Farm',
      color: '#67B8FF',
      accountIds: ['demo-acc-1', 'demo-acc-2'],
      placeId: '2753915549',
      serverLink: '',
      staggerMs: 3500,
    },
  ],
  instances: [
    {
      accountId: 'demo-acc-1',
      pid: 14820,
      startedAt: Math.floor(Date.now() / 1000) - 420,
      hidden: false,
      minimized: false,
      ramMb: 438,
      status: 'running',
      health: 'healthy',
      crashCount: 0,
      relaunchCount: 0,
      lastCrashReason: '',
      isForeground: true,
      cpuPriority: 'normal',
    },
  ],
  fflags: {
    active: {
      DFIntTaskSchedulerTargetFps: 60,
      FFlagDisablePostFx: true,
      FIntRenderShadowIntensity: 0,
    },
    presets: [
      {
        key: 'FFlagDisablePostFx',
        label: 'Tắt hiệu ứng hậu kỳ (Disable PostFX)',
        description: 'Tắt bloom, blur và depth-of-field giúp giảm tải GPU rõ rệt.',
        category: 'Performance',
        valueType: 'bool',
        defaultValue: true,
      },
      {
        key: 'FIntRenderShadowIntensity',
        label: 'Tắt đổ bóng (Disable Shadows)',
        description: 'Đặt cường độ đổ bóng về 0 để tiết kiệm GPU khi chạy nhiều cửa sổ.',
        category: 'Performance',
        valueType: 'int',
        defaultValue: 0,
      },
      {
        key: 'DFIntTextureQualityOverride',
        label: 'Giảm độ phân giải vân bề mặt (Low Textures)',
        description: 'Giảm VRAM bằng cách hạ chất lượng texture xuống mức tối giản.',
        category: 'Memory',
        valueType: 'int',
        defaultValue: 0,
      },
      {
        key: 'FFlagDebugForceFutureIsBrightPhase3',
        label: 'Ánh sáng Future Lighting (Phase 3)',
        description: 'Cải thiện chất lượng chiếu sáng khi chơi ở cửa sổ chính.',
        category: 'Visuals',
        valueType: 'bool',
        defaultValue: false,
      },
      {
        key: 'FFlagHandleAltEnterFullscreenManually',
        label: 'Khóa Alt+Enter toàn màn hình',
        description: 'Ngăn cửa sổ tự chuyển fullscreen làm hỏng bố cục xếp lưới.',
        category: 'Windowing',
        valueType: 'bool',
        defaultValue: true,
      },
      {
        key: 'DFIntS2PhysicsSenderRate',
        label: 'Tối ưu tần số gửi vật lý',
        description: 'Giữ tốc độ cập nhật vật lý ổn định khi chạy song song nhiều phiên.',
        category: 'Network',
        valueType: 'int',
        defaultValue: 15,
      },
    ],
  },
  games: Array.from({ length: 36 }, (_, idx) => {
    const seeds = [
      ['Blox Fruits', '2753915549', 'Gamer Robot Inc', 482910, 42800000000, 92],
      ['Pet Simulator 99!', '8737899170', 'BIG Games Pets', 164200, 3900000000, 93],
      ['RIVALS', '17625359962', 'Nosniy Games', 138500, 1850000000, 94],
      ['Adopt Me!', '920587237', 'Uplift Games', 121400, 37400000000, 86],
      ['Fisch', '16732694052', 'WoozyNate', 98750, 1420000000, 95],
      ['Blade Ball', '13772394625', 'Wiggity.', 87320, 5200000000, 91],
      ['Brookhaven RP', '4924922222', 'Wolfpaq', 410000, 54000000000, 88],
      ['Dress To Impress', '15101393044', 'Dress To Impress Group', 205000, 4200000000, 91],
      ['Anime Defenders', '17017769292', 'Small World Games', 94500, 1650000000, 94],
      ['Doors', '6516141723', 'LSPLASH', 68200, 6100000000, 95],
      ['Murder Mystery 2', '142823291', 'Nikilis', 112000, 18100000000, 91],
      ['The Strongest Battlegrounds', '10449761463', 'Yielding Arts', 149000, 8900000000, 93],
    ];
    const base = seeds[idx % seeds.length];
    const suffix = idx >= seeds.length ? ` #${Math.floor(idx / seeds.length) + 1}` : '';
    const name = base[0] + suffix;
    const hue = (idx * 37 + 195) % 360;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="hsl(${hue},55%,24%)"/><stop offset="100%" stop-color="#0d152a"/></linearGradient></defs><rect width="480" height="270" fill="url(#g)"/><circle cx="380" cy="80" r="95" fill="hsla(${(hue + 45) % 360},70%,55%,0.18)"/><text x="24" y="210" fill="#F4F7FC" font-family="Segoe UI,sans-serif" font-size="24" font-weight="700">${name.replace(/&/g, '&amp;')}</text><text x="24" y="240" fill="#E8C374" font-family="Consolas,monospace" font-size="14">${base[2]}</text></svg>`;
    const up = Math.round(100000 * (base[5] / 100));
    return {
      universeId: 900000000 + idx * 1337,
      placeId: idx < seeds.length ? base[1] : String(Number(base[1]) + idx),
      name,
      creator: base[2],
      playing: Math.max(1200, Math.round(base[3] * (idx < seeds.length ? 1 : 0.45 / (idx / 12)))),
      visits: base[4],
      upVotes: up,
      downVotes: 100000 - up,
      thumbnailUrl: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg),
      description: `Explore ${name} by ${base[2]} — join live public servers or set this place across your Frieren Manager squad.`,
    };
  }),
  logs: [
    { id: 1, timestamp: '23:01:35.353', category: 'SYSTEM', level: 'info', message: 'Frieren Manager initialized (Browser Demo Mode)', meta: 'version=1.0.0 accounts=3' },
    { id: 2, timestamp: '23:01:35.412', category: 'ENC', level: 'info', message: 'AES-256-GCM + DPAPI vault ready', meta: 'locked=false' },
    { id: 3, timestamp: '23:01:35.610', category: 'NATIVE', level: 'info', message: 'Singleton mutex ROBLOX_singletonMutex held', meta: 'helperReady=true' },
    { id: 4, timestamp: '23:02:10.128', category: 'LAUNCH', level: 'info', message: 'Launched Frieren_Aureole -> Place 2753915549', meta: 'pid=14820' },
    { id: 5, timestamp: '23:04:01.004', category: 'AFK', level: 'info', message: 'Quiet Anti-AFK tap sent to pid=14820', meta: 'key=Shift' },
  ],
};

let demoTickerStarted = false;
function ensureDemoTicker() {
  if (demoTickerStarted || isTauri()) return;
  demoTickerStarted = true;
  setInterval(() => {
    if (document.hidden) return;
    const running = mockDB.instances.length;
    const cpu = Math.min(95, Math.max(5, 11 + running * 9.5 + (Math.random() * 6 - 3)));
    const ramUsed = Number((6.4 + running * 0.45 + Math.random() * 0.25).toFixed(1));
    const ramTotal = 16.0;
    const gpu = Math.min(96, Math.max(4, 14 + running * 11 + (Math.random() * 7 - 3.5)));
    emitMock('sys-stats', {
      cpuPercent: Number(cpu.toFixed(1)),
      ramPercent: Number(((ramUsed / ramTotal) * 100).toFixed(1)),
      ramUsedGb: ramUsed,
      ramTotalGb: ramTotal,
      gpuPercent: Number(gpu.toFixed(1)),
      runningCount: running,
      helperReady: true,
      mutexHeld: mockDB.settings.multiInstance,
    });
  }, 2000);
}

async function mockInvoke(cmd, args = {}) {
  await new Promise((r) => setTimeout(r, 40));

  switch (cmd) {
    case 'app_info':
      return {
        version: '1.0.2',
        name: 'Frieren Manager',
        platform: 'windows-demo',
        helperReady: true,
        mutexHeld: mockDB.settings.multiInstance,
      };
    case 'app_check_update':
      return {
        available: false,
        currentVersion: '1.0.2',
        latestVersion: null,
        notes: null,
      };
    case 'app_install_update':
      return null;
    case 'window_minimize':
    case 'window_toggle_maximize':
    case 'window_close':
    case 'quit_app':
      return null;
    case 'logs_list':
      return [...mockDB.logs];
    case 'logs_clear':
      mockDB.logs = [];
      return null;
    case 'open_external':
      if (args.url) window.open(args.url, '_blank', 'noopener');
      return null;

    case 'enc_status':
      return { locked: mockDB.enc.locked, hasPassword: mockDB.enc.hasPassword, algorithm: mockDB.enc.algorithm, loadError: null };
    case 'enc_unlock': {
      const ok = !mockDB.enc.hasPassword || args.password === mockDB.enc.password;
      if (ok) {
        mockDB.enc.locked = false;
        pushMockLog('ENC', 'info', 'Vault unlocked');
      }
      return { ok };
    }
    case 'enc_set_password':
      mockDB.enc.password = args.password || null;
      mockDB.enc.hasPassword = Boolean(args.password);
      pushMockLog('ENC', 'info', mockDB.enc.hasPassword ? 'App password enabled' : 'App password removed');
      return { ok: true };
    case 'backup_export': {
      const pw = args.password ? String(args.password) : null;
      return JSON.stringify(
        {
          version: 2,
          mode: pw ? 'password' : 'dpapi',
          pwHint: pw ? btoa(pw) : null,
          exportedAt: Date.now(),
          accounts: mockDB.accounts.length,
          payload: btoa(unescape(encodeURIComponent(JSON.stringify({ accounts: mockDB.accounts, groups: mockDB.groups, settings: mockDB.settings })))),
        },
        null,
        2
      );
    }
    case 'backup_import': {
      const parsed = JSON.parse(args.payload);
      if (parsed.mode === 'password') {
        if (!args.password) throw new Error('BACKUP_PASSWORD_REQUIRED');
        if (parsed.pwHint && btoa(String(args.password)) !== parsed.pwHint) throw new Error('Sai mật khẩu sao lưu');
      }
      if (parsed.payload) {
        const inner = JSON.parse(decodeURIComponent(escape(atob(parsed.payload))));
        if (Array.isArray(inner.accounts)) mockDB.accounts = inner.accounts;
        if (Array.isArray(inner.groups)) mockDB.groups = inner.groups;
        if (inner.settings && typeof inner.settings === 'object') mockDB.settings = { ...mockDB.settings, ...inner.settings };
      }
      const count = parsed.accounts || mockDB.accounts.length;
      pushMockLog('ENC', 'info', `Imported encrypted backup (${count} items)`);
      return { imported: count };
    }
    case 'clear_app_data':
      mockDB.accounts = [];
      mockDB.groups = [];
      mockDB.instances = [];
      emitMock('instances-updated', []);
      pushMockLog('SYSTEM', 'warn', 'All local application data cleared');
      return null;

    case 'settings_load':
      return { ...mockDB.settings };
    case 'settings_save':
      mockDB.settings = { ...mockDB.settings, ...(args.patch || {}) };
      return { ...mockDB.settings };

    case 'accounts_load':
      return mockDB.accounts.map((a) => ({ ...a }));
    case 'accounts_validate_cookie': {
      const raw = (args.cookie || '').trim();
      if (raw.length < 12) throw new Error('Cookie quá ngắn hoặc không hợp lệ');
      const suffix = Math.abs(raw.split('').reduce((h, c) => ((h << 5) - h + c.charCodeAt(0)) | 0, 0)) % 9000 + 1000;
      return {
        userId: 8500000000 + suffix,
        username: `Mage_${suffix}`,
        displayName: `Frieren Mage ${suffix}`,
        avatarUrl: '',
      };
    }
    case 'accounts_add': {
      const v = await mockInvoke('accounts_validate_cookie', { cookie: args.cookie });
      const acc = {
        id: 'acc-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        ...v,
        placeId: args.placeId || '',
        serverLink: args.serverLink || '',
        jobId: '',
        note: args.note || '',
        fpsCap: null,
        graphicsLevel: null,
        windowMode: mockDB.settings.defaultWindowMode || 'normal',
        cpuPriority: 'normal',
        ramLimitMb: null,
        autoRelaunch: false,
        trackAuto: false,
        cropRegion: null,
        createdAt: Math.floor(Date.now() / 1000),
        hasCookie: true,
      };
      mockDB.accounts.push(acc);
      pushMockLog('ENC', 'info', `Added account @${acc.username} (encrypted)`);
      return { ...acc };
    }
    case 'accounts_bulk_import': {
      const lines = (args.cookiesText || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const added = [];
      const failed = [];
      for (const line of lines) {
        try {
          added.push(await mockInvoke('accounts_add', { cookie: line, placeId: args.placeId || '', serverLink: '', note: '' }));
        } catch (e) {
          failed.push(line.slice(0, 18) + '... (' + e.message + ')');
        }
      }
      return { added, failed };
    }
    case 'accounts_update': {
      const idx = mockDB.accounts.findIndex((a) => a.id === args.id);
      if (idx === -1) throw new Error('Account not found');
      mockDB.accounts[idx] = { ...mockDB.accounts[idx], ...(args.patch || {}) };
      return { ...mockDB.accounts[idx] };
    }
    case 'accounts_remove':
      mockDB.accounts = mockDB.accounts.filter((a) => a.id !== args.id);
      mockDB.instances = mockDB.instances.filter((i) => i.accountId !== args.id);
      emitMock('instances-updated', [...mockDB.instances]);
      return null;
    case 'accounts_reorder': {
      const map = new Map(mockDB.accounts.map((a) => [a.id, a]));
      mockDB.accounts = (args.ids || []).map((id) => map.get(id)).filter(Boolean);
      return null;
    }
    case 'accounts_set_all_target':
      mockDB.accounts = mockDB.accounts.map((a) => ({
        ...a,
        placeId: args.placeId ?? '',
        serverLink: args.serverLink ?? '',
      }));
      return mockDB.accounts.map((a) => ({ ...a }));

    case 'groups_load':
      return mockDB.groups.map((g) => ({ ...g }));
    case 'groups_save': {
      const g = args.group;
      const idx = mockDB.groups.findIndex((x) => x.id === g.id);
      if (idx >= 0) mockDB.groups[idx] = { ...g };
      else mockDB.groups.push({ ...g, id: g.id || 'grp-' + Date.now() });
      return mockDB.groups.map((x) => ({ ...x }));
    }
    case 'groups_remove':
      mockDB.groups = mockDB.groups.filter((g) => g.id !== args.id);
      return mockDB.groups.map((x) => ({ ...x }));
    case 'groups_launch': {
      const g = mockDB.groups.find((x) => x.id === args.id);
      if (!g) return { launched: 0 };
      for (const accountId of g.accountIds) {
        await mockInvoke('roblox_launch', { accountId, placeId: g.placeId, serverLink: g.serverLink, jobId: '' });
      }
      return { launched: g.accountIds.length };
    }
    case 'groups_stop': {
      const g = mockDB.groups.find((x) => x.id === args.id);
      if (!g) return { stopped: 0 };
      const set = new Set(g.accountIds);
      const before = mockDB.instances.length;
      mockDB.instances = mockDB.instances.filter((i) => !set.has(i.accountId));
      emitMock('instances-updated', [...mockDB.instances]);
      return { stopped: before - mockDB.instances.length };
    }

    case 'instances_status':
      return mockDB.instances.map((i) => ({ ...i }));
    case 'roblox_launch': {
      const existing = mockDB.instances.find((i) => i.accountId === args.accountId);
      if (existing) return { ...existing };
      const acc = mockDB.accounts.find((a) => a.id === args.accountId);
      const winMode = acc?.windowMode === 'hidden' ? 'hide' : acc?.windowMode === 'minimized' ? 'min' : acc?.windowMode || 'normal';
      const inst = {
        accountId: args.accountId,
        pid: 15000 + Math.floor(Math.random() * 9000),
        startedAt: Math.floor(Date.now() / 1000),
        hidden: winMode === 'hide',
        minimized: winMode === 'hide' || winMode === 'min',
        ramMb: 380 + Math.floor(Math.random() * 140),
        status: 'running',
        health: 'healthy',
        crashCount: 0,
        relaunchCount: 0,
        lastCrashReason: '',
        isForeground: mockDB.instances.length === 0,
        cpuPriority: mockDB.instances.length === 0 ? 'normal' : mockDB.settings.backgroundCpuMode || 'below_normal',
      };
      mockDB.instances.push(inst);
      emitMock('instances-updated', [...mockDB.instances]);
      pushMockLog('LAUNCH', 'info', `Launched ${acc?.username || args.accountId} -> ${args.placeId || acc?.placeId || 'Home'}`, `pid=${inst.pid}`);
      return { ...inst };
    }
    case 'roblox_launch_many': {
      const ids = args.accountIds || [];
      for (const accountId of ids) {
        await mockInvoke('roblox_launch', { accountId, placeId: args.placeId, serverLink: args.serverLink });
      }
      return { queued: ids.length };
    }
    case 'roblox_stop_one':
      mockDB.instances = mockDB.instances.filter((i) => i.accountId !== args.accountId);
      emitMock('instances-updated', [...mockDB.instances]);
      pushMockLog('LAUNCH', 'info', `Stopped instance for ${args.accountId}`);
      return null;
    case 'roblox_kill_all': {
      const n = mockDB.instances.length;
      mockDB.instances = [];
      emitMock('instances-updated', []);
      pushMockLog('LAUNCH', 'warn', `Terminated ${n} Roblox instances`);
      return { killed: n };
    }
    case 'roblox_window_action': {
      const inst = mockDB.instances.find((i) => i.accountId === args.accountId);
      if (!inst) return false;
      const act = args.action === 'hidden' ? 'hide' : args.action === 'minimized' ? 'min' : args.action;
      if (act === 'hide') {
        inst.hidden = true;
        inst.minimized = true;
      } else if (act === 'unhide') {
        inst.hidden = false;
        inst.minimized = true;
      } else if (act === 'show' || act === 'focus') {
        inst.hidden = false;
        inst.minimized = false;
      } else if (act === 'min') {
        inst.minimized = true;
      }
      emitMock('instances-updated', [...mockDB.instances]);
      pushMockLog('NATIVE', 'info', `Window action "${act}" -> pid=${inst.pid}`);
      return true;
    }
    case 'roblox_list_monitors':
      return [
        {
          index: 0,
          name: 'DISPLAY1',
          primary: true,
          workX: 0,
          workY: 0,
          workW: 1920,
          workH: 1040,
          dpiScale: 1.0,
          aspectClass: 'standard',
        },
        {
          index: 1,
          name: 'DISPLAY2',
          primary: false,
          workX: 1920,
          workY: 0,
          workW: 2560,
          workH: 1040,
          dpiScale: 1.25,
          aspectClass: 'ultrawide',
        },
      ];
    case 'roblox_minimize_inactive': {
      let minimized = 0;
      mockDB.instances.forEach((i) => {
        if (!i.isForeground && !i.hidden && !i.minimized) {
          i.minimized = true;
          minimized += 1;
        }
      });
      if (minimized > 0) emitMock('instances-updated', [...mockDB.instances]);
      pushMockLog('NATIVE', 'info', `Minimized ${minimized} inactive Roblox instance(s)`);
      return { minimized };
    }
    case 'roblox_tile': {
      const mode = args.mode || mockDB.settings.tileMode || 'auto';
      const monitor = args.monitor ?? mockDB.settings.tileMonitor ?? -1;
      const ids = args.accountIds?.length ? new Set(args.accountIds) : null;
      let placed = 0;
      mockDB.instances.forEach((i) => {
        if (!ids || ids.has(i.accountId)) {
          i.hidden = false;
          i.minimized = false;
          placed += 1;
        }
      });
      if (placed > 0) emitMock('instances-updated', [...mockDB.instances]);
      pushMockLog('NATIVE', 'info', `Tiled ${placed} windows (mode=${mode}, monitor=${monitor}, ${args.width}x${args.height}, gap=${args.gap})`);
      return { placed };
    }
    case 'roblox_untile':
      pushMockLog('NATIVE', 'info', `Restored ${mockDB.instances.length} tiled windows`);
      return { restored: mockDB.instances.length };
    case 'roblox_previews': {
      const out = {};
      for (const inst of mockDB.instances) {
        if (inst.minimized) out[inst.accountId] = 'MIN';
        else if (inst.hidden) out[inst.accountId] = 'BLANK';
        else {
          const acc = mockDB.accounts.find((a) => a.id === inst.accountId);
          out[inst.accountId] = makeDemoPreviewDataUrl(acc?.username || inst.accountId);
        }
      }
      return out;
    }
    case 'roblox_set_volume':
      mockDB.settings.masterVolume = args.percent;
      pushMockLog('NATIVE', 'info', `Set Roblox CoreAudio master volume to ${args.percent}%`);
      return { changed: mockDB.instances.length };
    case 'roblox_trim_memory': {
      const cnt = args.accountId ? 1 : mockDB.instances.length;
      mockDB.instances.forEach((i) => {
        if (!args.accountId || i.accountId === args.accountId) i.ramMb = Math.max(180, Math.round(i.ramMb * 0.68));
      });
      emitMock('instances-updated', [...mockDB.instances]);
      pushMockLog('NATIVE', 'info', `Trimmed working set on ${cnt} Roblox process(es)`);
      return { trimmed: cnt };
    }
    case 'roblox_set_priority':
      pushMockLog('NATIVE', 'info', `Set CPU priority -> ${args.priority}`);
      return true;
    case 'roblox_list_installs':
      return [
        { name: 'Roblox Player (Official)', path: 'C:\\Users\\Admin\\AppData\\Local\\Roblox\\Versions\\version-a8f41c92', version: 'version-a8f41c92', active: true },
        { name: 'Bloxstrap', path: 'C:\\Users\\Admin\\AppData\\Local\\Bloxstrap\\Versions\\version-a8f41c92', version: '2.8.1', active: false },
      ];
    case 'roblox_clear_cache':
      pushMockLog('SYSTEM', 'info', 'Cleared Roblox HTTP/Logs cache (freed 48.2 MB)');
      return { freedMb: 48.2 };

    case 'mixer_read':
      return {
        graphicsAuto: mockDB.settings.graphicsAuto,
        graphicsLevel: mockDB.settings.graphicsLevel,
        fpsUnlimited: mockDB.settings.fpsUnlimited,
        fpsCap: mockDB.settings.fpsCap,
        fpsLockGuard: mockDB.settings.fpsLockGuard,
        masterVolume: mockDB.settings.masterVolume,
        fflags: { ...mockDB.fflags.active },
      };
    case 'mixer_apply_graphics':
      mockDB.settings.graphicsAuto = args.auto;
      mockDB.settings.graphicsLevel = args.level;
      pushMockLog('SYSTEM', 'info', `Applied Graphics Quality: ${args.auto ? 'Auto' : `Level ${args.level}`}`);
      return null;
    case 'mixer_apply_fps':
      mockDB.settings.fpsUnlimited = args.unlimited;
      mockDB.settings.fpsCap = args.cap;
      mockDB.settings.fpsLockGuard = args.lockGuard;
      pushMockLog('SYSTEM', 'info', `Applied FPS Target: ${args.unlimited ? 'Unlimited' : `${args.cap} FPS`} (guard=${args.lockGuard})`);
      return null;
    case 'fflags_read':
      return { active: { ...mockDB.fflags.active }, presets: [...mockDB.fflags.presets] };
    case 'fflags_write':
      mockDB.fflags.active = { ...(args.flags || {}) };
      pushMockLog('SYSTEM', 'info', `Saved ${Object.keys(mockDB.fflags.active).length} custom FastFlags`);
      return null;

    case 'games_charts': {
      let list = [...mockDB.games];
      if (args.sort === 'top_rated') list.sort((a, b) => (b.upVotes / (b.upVotes + b.downVotes)) - (a.upVotes / (a.upVotes + a.downVotes)));
      if (args.sort === 'top_grossing') list.sort((a, b) => b.visits - a.visits);
      if (args.sort === 'trending') list.sort((a, b) => b.playing - a.playing).reverse();
      if (args.sort === 'up_and_coming') list = list.slice(6).concat(list.slice(0, 6));
      const q = (args.query || '').trim().toLowerCase();
      if (q) list = list.filter((g) => g.name.toLowerCase().includes(q) || g.placeId.includes(q) || g.creator.toLowerCase().includes(q));
      return list;
    }

    // V2 Commands: Quick Login, Browser Login, Anti-Overload, Relaunch
    case 'auth_quick_login_create': {
      const code = 'FRN' + String(Math.floor(100 + Math.random() * 900));
      mockDB._quickPolls = 0;
      const qrSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180" viewBox="0 0 180 180"><rect width="180" height="180" rx="12" fill="#FFFFFF"/><rect x="16" y="16" width="44" height="44" fill="#0F172A"/><rect x="24" y="24" width="28" height="28" fill="#FFF"/><rect x="30" y="30" width="16" height="16" fill="#0F172A"/><rect x="120" y="16" width="44" height="44" fill="#0F172A"/><rect x="128" y="24" width="28" height="28" fill="#FFF"/><rect x="134" y="30" width="16" height="16" fill="#0F172A"/><rect x="16" y="120" width="44" height="44" fill="#0F172A"/><rect x="24" y="128" width="28" height="28" fill="#FFF"/><rect x="30" y="134" width="16" height="16" fill="#0F172A"/><rect x="76" y="76" width="28" height="28" rx="4" fill="#2563EB"/><rect x="116" y="116" width="18" height="18" fill="#0F172A"/><rect x="142" y="138" width="22" height="22" fill="#0F172A"/></svg>`;
      return {
        code,
        privateKey: 'demo-pk-' + Date.now(),
        qrDataUrl: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(qrSvg),
        expirationTime: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        confirmUrl: 'https://www.roblox.com/crossdevicelogin/ConfirmCode',
      };
    }
    case 'auth_quick_login_poll': {
      mockDB._quickPolls = (mockDB._quickPolls || 0) + 1;
      if (mockDB._quickPolls < 2) return { status: 'Created', accountName: null, accountPictureUrl: null, account: null, message: null };
      if (mockDB._quickPolls === 2) return { status: 'UserLinked', accountName: 'Himmel_Hero', accountPictureUrl: '', account: null, message: null };
      const acc = await mockInvoke('accounts_add', { cookie: 'demo-quick-login-' + Date.now(), placeId: '', serverLink: '', note: 'Quick Login' });
      return { status: 'Completed', accountName: acc.username, accountPictureUrl: '', account: acc, message: null };
    }
    case 'auth_quick_login_cancel':
      return null;

    case 'auth_browser_login_start': {
      emitMock('browser-login-status', { status: 'open' });
      mockDB._browserTimer = setTimeout(async () => {
        const acc = await mockInvoke('accounts_add', { cookie: 'demo-browser-login-' + Date.now(), placeId: '', serverLink: '', note: 'Browser Login' });
        emitMock('browser-login-status', { status: 'success', account: acc });
      }, 2400);
      return { started: true };
    }
    case 'auth_browser_login_cancel': {
      clearTimeout(mockDB._browserTimer);
      emitMock('browser-login-status', { status: 'cancelled' });
      return null;
    }

    case 'perf_set_anti_overload': {
      const enabled = Boolean(args.enabled);
      mockDB.settings.antiOverloadMode = enabled;
      if (enabled) {
        mockDB.settings.efficiencyMode = true;
        mockDB.settings.backgroundCpuMode = 'efficiency';
        mockDB.settings.fpsUnlimited = false;
        mockDB.settings.fpsCap = mockDB.settings.farmFpsCap || 15;
        mockDB.settings.graphicsAuto = false;
        mockDB.settings.graphicsLevel = 1;
        mockDB.settings.masterVolume = 0;
        mockDB.settings.adaptiveCpu = true;
        mockDB.settings.autoRamTrim = true;
      } else {
        mockDB.settings.efficiencyMode = false;
        mockDB.settings.backgroundCpuMode = 'below_normal';
      }
      pushMockLog('SYSTEM', 'info', `Anti-Overload Mode ${enabled ? 'ENABLED' : 'DISABLED'}`);
      return { ...mockDB.settings };
    }

    case 'roblox_relaunch': {
      await mockInvoke('roblox_stop_one', { accountId: args.accountId });
      const inst = await mockInvoke('roblox_launch', { accountId: args.accountId, placeId: null, serverLink: null, jobId: null });
      inst.relaunchCount = (inst.relaunchCount || 0) + 1;
      emitMock('instances-updated', [...mockDB.instances]);
      return { ...inst };
    }
    case 'roblox_hop_server': {
      const placeId = String(args.placeId || '').trim();
      if (placeId === '7449423635' || placeId === '4442272183') {
        throw new Error('Roblox chặn vào trực tiếp subplace Sea 2/Sea 3 (Error Code 524). Hãy dùng Follow Acc chính hoặc Root Place 2753915549.');
      }
      const rawJob = String(args.jobId || '').trim();
      const match = rawJob.match(/\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i);
      const jobId = match ? match[1].toLowerCase() : rawJob;
      if (!/^\d+$/.test(placeId)) throw new Error('Place ID must be numeric');
      if (!jobId || /\s/.test(jobId)) throw new Error('JobId không hợp lệ');
      await mockInvoke('roblox_stop_one', { accountId: args.accountId });
      const inst = await mockInvoke('roblox_launch', { accountId: args.accountId, placeId, serverLink: '', jobId });
      pushMockLog('LAUNCH', 'info', `Hopped server to Place ${placeId}`, `jobId=${jobId.slice(0, 13)}…`);
      return { ...inst };
    }
    case 'roblox_hop_squad': {
      const ids = Array.isArray(args.accountIds) ? args.accountIds : [];
      if (!ids.length) throw new Error('Hãy chọn ít nhất 1 tài khoản trong đội hình.');
      for (const accountId of ids) {
        await mockInvoke('roblox_hop_server', { accountId, placeId: args.placeId, jobId: args.jobId });
      }
      pushMockLog('LAUNCH', 'info', `Squad hopped ${ids.length} account(s) to Place ${args.placeId}`, `jobId=${String(args.jobId || '').slice(0, 13)}…`);
      return { queued: ids.length };
    }
    case 'roblox_resolve_user': {
      const raw = String(args.input || '').trim().replace(/^@/, '');
      if (!raw) throw new Error('Hãy nhập Username hoặc UserId Roblox.');
      if (/^\d+$/.test(raw)) {
        return { userId: Number(raw), username: `Player_${raw}`, displayName: `Player_${raw}` };
      }
      return { userId: 999888777, username: raw, displayName: raw };
    }
    case 'roblox_follow_user': {
      const ids = Array.isArray(args.accountIds) ? args.accountIds : [];
      const targetUid = Number(args.targetUserId || 0);
      if (!targetUid) throw new Error('Target UserId không hợp lệ.');
      const followers = ids.filter((id) => {
        const acc = mockDB.accounts.find((a) => a.id === id);
        return !acc || Number(acc.userId) !== targetUid;
      });
      if (!followers.length) throw new Error('Không có tài khoản phụ nào khác Acc chính để Follow.');
      for (const accountId of followers) {
        await mockInvoke('roblox_stop_one', { accountId });
        await mockInvoke('roblox_launch', { accountId, placeId: '2753915549', serverLink: '', jobId: '' });
      }
      pushMockLog('LAUNCH', 'info', `Follow User queued: ${followers.length} account(s) -> User #${targetUid}`);
      return { queued: followers.length };
    }
    case 'roblox_hop_target': {
      const ids = Array.isArray(args.accountIds) ? args.accountIds : [];
      if (!ids.length) throw new Error('Hãy chọn ít nhất 1 tài khoản.');
      for (const accountId of ids) {
        await mockInvoke('roblox_stop_one', { accountId });
        await mockInvoke('roblox_launch', {
          accountId,
          placeId: args.placeId || '2753915549',
          serverLink: args.serverLink || '',
          jobId: '',
        });
      }
      pushMockLog('LAUNCH', 'info', `Hopped ${ids.length} account(s) via Root Place / VIP`);
      return { queued: ids.length };
    }
    case 'perf_set_headless': {
      const enabled = Boolean(args.enabled);
      mockDB.settings.headlessMode = enabled;
      if (enabled) {
        mockDB.settings.antiOverloadMode = true;
        mockDB.settings.efficiencyMode = true;
        mockDB.settings.backgroundCpuMode = 'efficiency';
        mockDB.settings.cpuAffinityReserveCores = true;
        mockDB.settings.autoRamTrim = true;
        mockDB.settings.defaultWindowMode = 'hide';
        mockDB.settings.ecoTargetRamMb = 80;
        mockDB.settings.ecoRamTrimSec = 4;
        mockDB.settings.farmFpsCap = 5;
        mockDB.settings.fpsUnlimited = false;
        mockDB.settings.fpsCap = 5;
        mockDB.settings.graphicsAuto = false;
        mockDB.settings.graphicsLevel = 1;
        mockDB.settings.masterVolume = 0;
        mockDB.instances.forEach((i) => {
          i.hidden = true;
          i.minimized = true;
          i.ramMb = Math.min(i.ramMb || 80, 78);
          i.cpuPriority = 'efficiency';
        });
      } else {
        mockDB.settings.defaultWindowMode = 'normal';
        mockDB.settings.ecoTargetRamMb = 185;
        mockDB.settings.ecoRamTrimSec = 20;
        mockDB.instances.forEach((i) => {
          i.hidden = false;
          i.minimized = false;
        });
      }
      emitMock('instances-updated', [...mockDB.instances]);
      pushMockLog('SYSTEM', 'info', `Headless Mode (<100MB) ${enabled ? 'ENABLED' : 'DISABLED'}`);
      return { ...mockDB.settings };
    }
    case 'perf_set_ram_lock': {
      const enabled = Boolean(args.enabled);
      const targetMb = Math.max(200, Math.min(400, Number(args.targetMb ?? mockDB.settings.ramLockMb ?? 200)));
      mockDB.settings.ramLockEnabled = enabled;
      mockDB.settings.ramLockMb = targetMb;
      if (enabled) {
        mockDB.instances.forEach((i) => {
          if ((i.ramMb || 0) > targetMb) i.ramMb = targetMb - 12;
        });
        emitMock('instances-updated', [...mockDB.instances]);
      }
      pushMockLog('SYSTEM', 'info', `Hard RAM Lock ${enabled ? `ENABLED (<=${targetMb}MB)` : 'DISABLED'}`);
      return { ...mockDB.settings };
    }
    case 'perf_clear_ram_cache': {
      const n = mockDB.instances.length;
      mockDB.instances.forEach((i) => {
        i.ramMb = Math.max(120, Math.round((i.ramMb || 240) * 0.72));
      });
      emitMock('instances-updated', [...mockDB.instances]);
      pushMockLog('SYSTEM', 'info', `Cleared Standby RAM cache & trimmed ${n} instance(s)`);
      return {
        clearedStandby: true,
        trimmedInstances: n,
        message: `Đã dọn Standby RAM & nén ${n} tiến trình Roblox`,
      };
    }
    case 'games_servers': {
      const page1 = [
        { id: '7b92c4e1-81a0-4f2d-9b34-10fa882e1101', playing: 11, maxPlayers: 12, ping: 54, fps: 59.9 },
        { id: '2c14f8a9-3d71-41e6-b022-91cd441b7712', playing: 9, maxPlayers: 12, ping: 68, fps: 59.4 },
        { id: '9e04a2b7-5f18-48c3-8a11-34ef720d9920', playing: 6, maxPlayers: 12, ping: 84, fps: 60.0 },
        { id: '4d68b1c2-90e4-4a51-9c77-55ab210c4438', playing: 3, maxPlayers: 12, ping: 112, fps: 58.6 },
        { id: 'f193d0a8-42b7-4e95-a1c2-88de012b4410', playing: 12, maxPlayers: 12, ping: 49, fps: 57.2 },
      ];
      const page2 = [
        { id: 'a441e8c3-1b02-49d8-8f30-77ca510f2205', playing: 8, maxPlayers: 12, ping: 76, fps: 59.8 },
        { id: 'c882b1d0-6f4a-43e1-9a11-29ef840a6619', playing: 2, maxPlayers: 12, ping: 145, fps: 60.0 },
      ];
      let pool = args.cursor === 'page-2' ? [...page2] : [...page1];
      if (args.excludeFull !== false) pool = pool.filter((s) => s.playing < s.maxPlayers);
      if (String(args.sortOrder || 'Asc').toLowerCase() === 'desc') {
        pool.sort((a, b) => b.playing - a.playing);
      } else {
        pool.sort((a, b) => a.playing - b.playing);
      }
      return {
        servers: pool,
        nextCursor: args.cursor === 'page-2' ? null : 'page-2',
      };
    }
    case 'games_resolve_target': {
      const input = (args.input || '').trim();
      const idMatch = input.match(/(?:games\/|^)(\d{5,})/);
      const isShare = /roblox\.com\/share|privateServerLinkCode/i.test(input);
      return {
        placeId: idMatch ? idMatch[1] : '',
        serverLink: isShare ? input : '',
        name: idMatch ? `Experience #${idMatch[1]}` : 'Private Server Link',
        thumbnailUrl: '',
      };
    }

    case 'tracking_test_webhook': {
      const ok = /^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\//i.test(args.url || '');
      if (ok) pushMockLog('WEBHOOK', 'info', 'Discord webhook connection verified');
      return ok
        ? { ok: true, message: 'Webhook hợp lệ! Đã gửi tin nhắn thử nghiệm.' }
        : { ok: false, message: 'URL phải bắt đầu bằng https://discord.com/api/webhooks/...' };
    }
    case 'tracking_capture_preview': {
      const acc = mockDB.accounts.find((a) => a.id === args.accountId);
      return makeDemoPreviewDataUrl(acc?.username || 'Roblox Capture', '#E8C374');
    }
    case 'tracking_capture_and_send':
      pushMockLog('WEBHOOK', 'info', `Sent screenshot capture for ${args.accountId}`);
      return { ok: true, message: 'Đã chụp và gửi ảnh lên Discord thành công!' };

    case 'system_stats':
      return {
        cpuPercent: 18.4,
        ramPercent: 48.2,
        ramUsedGb: 7.7,
        ramTotalGb: 16.0,
        gpuPercent: 22.5,
        runningCount: mockDB.instances.length,
        helperReady: true,
        mutexHeld: mockDB.settings.multiInstance,
      };

    default:
      console.warn('[Demo API] Unhandled command:', cmd, args);
      return null;
  }
}

// ---------- Public IPC Wrapper ----------
export async function invoke(cmd, args = {}) {
  if (isTauri()) {
    return window.__TAURI__.core.invoke(cmd, args);
  }
  ensureDemoTicker();
  return mockInvoke(cmd, args);
}

export async function listen(event, handler) {
  if (isTauri() && window.__TAURI__?.event?.listen) {
    return window.__TAURI__.event.listen(event, (e) => handler(e.payload));
  }
  ensureDemoTicker();
  if (!mockListeners.has(event)) mockListeners.set(event, new Set());
  const wrapped = (e) => handler(e.payload);
  mockListeners.get(event).add(wrapped);
  return () => mockListeners.get(event)?.delete(wrapped);
}
