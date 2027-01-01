// Tab 6: Settings (Cài đặt)
// Searchable 5 Animated Sub-tabs: Chung, Hiệu năng, Roblox, Dữ liệu & Bảo mật, Giao diện

import { invoke } from '../api.js';
import { icon } from '../icons.js';
import { t, setLang } from '../i18n.js';
import { state, notify, escapeHtml, normalizeWindowMode } from '../state.js';
import { showToast, moveSubtabPill, syncAllSliders, syncSliderFill, applyMotionSettings, manaEngine, applyStaggerCascade, isOsReducedMotion } from '../motion.js';
import { openPasswordModal, openBackupModal, openConfirm } from './modals.js';

let prevSettingsPillRect = null;

const THEME_META = [
  { id: 'aureole-twilight', swatches: ['#090D18', '#67B8FF', '#E8C374', '#F4F7FC'], suggestedWall: 'frieren-meadow.jpg' },
  { id: 'blue-moon-meadow', swatches: ['#06101B', '#38BDF8', '#A5B4FC', '#F0F9FF'], suggestedWall: 'frieren-meadow.jpg' },
  { id: 'grimoire-snow', swatches: ['#EDF2F9', '#2563EB', '#B48422', '#0F172A'], suggestedWall: 'frieren-snow.jpg' },
  { id: 'zoltraak-void', swatches: ['#06070D', '#A78BFA', '#FDE68A', '#F8F7FF'], suggestedWall: 'frieren-starlight.jpg' },
];

const WALLPAPER_FILES = [
  'frieren-meadow.jpg',
  'frieren-starlight.jpg',
  'frieren-snow.jpg',
  'frieren-lanterns.jpg',
  'frieren-grimoire.jpg',
  'frieren-eclipse.jpg',
];

const THEME_GLASS_RGB = {
  'aureole-twilight': '15, 22, 39',
  'blue-moon-meadow': '9, 24, 42',
  'grimoire-snow': '248, 251, 255',
  'zoltraak-void': '13, 12, 26',
};

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function lightenHex(hex, amount = 0.16) {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  const mix = (c) => Math.min(255, Math.round(c + (255 - c) * amount));
  return `#${[mix(rgb[0]), mix(rgb[1]), mix(rgb[2])].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export function applyVisualSettings(settings) {
  const root = document.documentElement;
  const theme = settings.themePreset || 'aureole-twilight';
  root.dataset.theme = theme;
  root.style.setProperty('--backdrop-blur', `${Number(settings.backdropBlur ?? 4)}px`);
  root.style.setProperty('--backdrop-dim', String(Number(settings.backdropDim ?? 0.48)));

  // Custom Accent Color override (also updates Liquid Pill, Spotlight & Mana Particle-1)
  const accentHex = String(settings.customAccentHex || '').trim();
  const accentRgb = hexToRgb(accentHex);
  if (accentRgb) {
    const [r, g, b] = accentRgb;
    root.style.setProperty('--accent', accentHex);
    root.style.setProperty('--accent-hover', lightenHex(accentHex, 0.18));
    root.style.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, 0.16)`);
    root.style.setProperty('--accent-border', `rgba(${r}, ${g}, ${b}, 0.45)`);
    root.style.setProperty('--accent-glow', `rgba(${r}, ${g}, ${b}, 0.36)`);
    root.style.setProperty('--pill-bg', `linear-gradient(135deg, rgba(${r}, ${g}, ${b}, 0.3), rgba(232, 195, 116, 0.2))`);
    root.style.setProperty('--pill-border', `rgba(${r}, ${g}, ${b}, 0.54)`);
    root.style.setProperty('--pill-shadow', `0 0 22px rgba(${r}, ${g}, ${b}, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.28)`);
    root.style.setProperty('--spotlight-color', `rgba(${r}, ${g}, ${b}, 0.18)`);
    root.style.setProperty('--spotlight-border', `rgba(${r}, ${g}, ${b}, 0.42)`);
    root.style.setProperty('--particle-1', accentHex);
  } else {
    [
      '--accent',
      '--accent-hover',
      '--accent-soft',
      '--accent-border',
      '--accent-glow',
      '--pill-bg',
      '--pill-border',
      '--pill-shadow',
      '--spotlight-color',
      '--spotlight-border',
      '--particle-1',
    ].forEach((k) => root.style.removeProperty(k));
  }

  // Glass Opacity override
  const glassOp = Number(settings.glassOpacity ?? 0.64);
  if (Number.isFinite(glassOp) && Math.abs(glassOp - 0.64) > 0.005) {
    const rgbStr = THEME_GLASS_RGB[theme] || THEME_GLASS_RGB['aureole-twilight'];
    root.style.setProperty('--glass-bg', `rgba(${rgbStr}, ${Math.max(0.25, Math.min(0.92, glassOp)).toFixed(2)})`);
  } else {
    root.style.removeProperty('--glass-bg');
  }

  // Card Border Radius override
  const radius = Math.max(4, Math.min(24, Math.round(Number(settings.cardRadius ?? 14))));
  if (radius !== 14) {
    root.style.setProperty('--radius-md', `${radius}px`);
    root.style.setProperty('--radius-lg', `${radius + 4}px`);
  } else {
    root.style.removeProperty('--radius-md');
    root.style.removeProperty('--radius-lg');
  }

  // UI Scale override
  const scale = Math.max(0.85, Math.min(1.15, Number(settings.uiScale ?? 1.0)));
  root.style.zoom = Math.abs(scale - 1.0) > 0.005 ? String(scale) : '';

  // Custom App Title
  const brandTitleEl = document.querySelector('.brand-title');
  if (brandTitleEl) {
    brandTitleEl.textContent = String(settings.customBrandTitle || '').trim() || t('appName');
  }

  // Dynamic or Custom Wallpaper
  const wallImg = document.getElementById('backdrop-img');
  const customWall = String(settings.customWallpaperData || '').trim();
  const wallFile = settings.wallpaper || 'frieren-meadow.jpg';
  const targetSrc = customWall || `assets/${wallFile}`;
  if (wallImg && wallImg.getAttribute('src') !== targetSrc) {
    wallImg.classList.add('swapping');
    setTimeout(() => {
      wallImg.src = targetSrc;
      wallImg.onload = () => wallImg.classList.remove('swapping');
      setTimeout(() => wallImg.classList.remove('swapping'), 260);
    }, 120);
  }

  applyMotionSettings(settings);
  setTimeout(() => manaEngine.refreshPalette(), 30);
}

async function savePatch(patch, reRender = false) {
  state.settings = await invoke('settings_save', { patch });
  applyVisualSettings(state.settings);
  notify('settings');
  if (reRender) {
    const panel = document.getElementById('panel-settings');
    if (panel) renderSettingsTab(panel);
  }
}

function renderToggleRow(key, label, desc, checked) {
  return `
    <div class="setting-row" data-search-text="${escapeHtml((label + ' ' + desc).toLowerCase())}">
      <div class="setting-info">
        <div class="setting-label">${escapeHtml(label)}</div>
        <div class="setting-desc">${escapeHtml(desc)}</div>
      </div>
      <div class="setting-control">
        <label class="lb-switch">
          <input type="checkbox" data-setting-toggle="${key}" ${checked ? 'checked' : ''} />
          <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
        </label>
      </div>
    </div>
  `;
}

function renderGeneralPane(s) {
  return `
    <div class="glass-card settings-card stagger-item">
      <div class="setting-row" data-search-text="${escapeHtml((t('settings.language') + ' ' + t('settings.languageDesc')).toLowerCase())}">
        <div class="setting-info">
          <div class="setting-label">${escapeHtml(t('settings.language'))}</div>
          <div class="setting-desc">${escapeHtml(t('settings.languageDesc'))}</div>
        </div>
        <div class="setting-control">
          <div class="segmented">
            <button type="button" class="seg-btn ${s.language === 'vi' ? 'active' : ''}" data-set-lang="vi">Tiếng Việt</button>
            <button type="button" class="seg-btn ${s.language === 'en' ? 'active' : ''}" data-set-lang="en">English</button>
          </div>
        </div>
      </div>

      ${renderToggleRow('hideToTray', t('settings.hideToTray'), t('settings.hideToTrayDesc'), s.hideToTray)}
      ${renderToggleRow('multiInstance', t('settings.multiInstance'), t('settings.multiInstanceDesc'), s.multiInstance)}
      ${renderToggleRow('signInLock', t('settings.signInLock'), t('settings.signInLockDesc'), s.signInLock)}
      <div class="setting-row" data-search-text="quit exit update cập nhật thoát ứng dụng">
        <div class="setting-info">
          <div class="setting-label">Frieren Manager</div>
          <div class="setting-desc">v${escapeHtml(state.appInfo.version || '1.0.5')}</div>
        </div>
        <div class="setting-control" style="gap:8px;">
          <button type="button" class="btn btn-xs btn-secondary" id="btn-check-update">${icon('refresh', 13)} ${escapeHtml(t('settings.checkUpdate'))}</button>
          <button type="button" class="btn btn-xs btn-danger" id="btn-quit-app">${icon('power', 13)} ${escapeHtml(t('settings.quitApp'))}</button>
        </div>
      </div>
    </div>

    <div class="glass-card settings-card stagger-item" style="--stagger-delay:40ms;">
      ${renderToggleRow('antiAfkEnabled', t('settings.antiAfkEnabled'), t('settings.antiAfkEnabledDesc'), s.antiAfkEnabled)}

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.antiAfkInterval').toLowerCase())}">
        <div class="setting-info">
          <div class="setting-label">${escapeHtml(t('settings.antiAfkInterval'))}</div>
        </div>
        <div class="setting-control" style="width:220px;">
          <input type="range" class="lb-slider" data-setting-range="antiAfkIntervalMin" min="5" max="19" step="1" value="${s.antiAfkIntervalMin}" />
          <span class="mono" style="min-width:52px;text-align:right;" data-range-out="antiAfkIntervalMin">${s.antiAfkIntervalMin}m</span>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.antiAfkKey').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.antiAfkKey'))}</div></div>
        <div class="setting-control" style="width:150px;">
          <select class="select" data-setting-select="antiAfkKey">
            ${['Shift', 'Space', 'Ctrl', 'W', 'F15'].map((k) => `<option value="${k}" ${s.antiAfkKey === k ? 'selected' : ''}>${k}</option>`).join('')}
          </select>
        </div>
      </div>

      ${renderToggleRow('autoRelaunch', t('settings.autoRelaunch'), t('settings.autoRelaunchDesc'), s.autoRelaunch)}

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.launchStagger').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.launchStagger'))}</div></div>
        <div class="setting-control" style="width:220px;">
          <input type="range" class="lb-slider" data-setting-range="launchStaggerMs" min="500" max="10000" step="250" value="${s.launchStaggerMs}" />
          <span class="mono" style="min-width:60px;text-align:right;" data-range-out="launchStaggerMs">${s.launchStaggerMs}ms</span>
        </div>
      </div>
    </div>

    <div class="glass-card settings-card stagger-item" style="--stagger-delay:80ms;">
      <div class="setting-label" style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">${icon('shield-alert', 16)} ${escapeHtml(t('settings.crashSection'))}</div>
      ${renderToggleRow('crashWatchdogEnabled', t('settings.crashWatchdogEnabled'), t('settings.crashWatchdogDesc'), s.crashWatchdogEnabled)}
      ${renderToggleRow('freezeDetectionEnabled', t('settings.freezeDetectionEnabled'), t('settings.freezeDetectionDesc'), s.freezeDetectionEnabled)}

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.freezeTimeoutSec').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.freezeTimeoutSec'))}</div></div>
        <div class="setting-control" style="width:220px;">
          <input type="range" class="lb-slider" data-setting-range="freezeTimeoutSec" min="15" max="180" step="5" value="${s.freezeTimeoutSec}" />
          <span class="mono" style="min-width:52px;text-align:right;" data-range-out="freezeTimeoutSec">${s.freezeTimeoutSec}s</span>
        </div>
      </div>

      ${renderToggleRow('disconnectDetectionEnabled', t('settings.disconnectDetectionEnabled'), t('settings.disconnectDetectionDesc'), s.disconnectDetectionEnabled)}

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.relaunchDelaySec').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.relaunchDelaySec'))}</div></div>
        <div class="setting-control" style="width:220px;">
          <input type="range" class="lb-slider" data-setting-range="relaunchDelaySec" min="2" max="30" step="1" value="${s.relaunchDelaySec}" />
          <span class="mono" style="min-width:52px;text-align:right;" data-range-out="relaunchDelaySec">${s.relaunchDelaySec}s</span>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.relaunchMaxRetries').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.relaunchMaxRetries'))}</div></div>
        <div class="setting-control" style="width:220px;">
          <input type="range" class="lb-slider" data-setting-range="relaunchMaxRetries" min="1" max="15" step="1" value="${s.relaunchMaxRetries}" />
          <span class="mono" style="min-width:52px;text-align:right;" data-range-out="relaunchMaxRetries">${s.relaunchMaxRetries}×</span>
        </div>
      </div>

      ${renderToggleRow('crashWebhookAlert', t('settings.crashWebhookAlert'), t('settings.crashWebhookAlertDesc'), s.crashWebhookAlert)}
    </div>
  `;
}

function renderPerformancePane(s) {
  const farmFpsVal = Math.max(8, Math.min(60, Number(s.farmFpsCap ?? 12)));
  const ecoRamVal = Math.max(120, Math.min(400, Number(s.ecoTargetRamMb ?? 185)));
  return `
    <div class="glass-card settings-card stagger-item">
      <div class="setting-row" data-search-text="${escapeHtml((t('settings.ramLockTitle') + ' ' + t('settings.ramLockDesc')).toLowerCase())}">
        <div class="setting-info">
          <div class="setting-label" style="display:flex;align-items:center;gap:6px;color:var(--gold);">${icon('lock', 15)} ${escapeHtml(t('settings.ramLockTitle'))}</div>
          <div class="setting-desc">${escapeHtml(t('settings.ramLockDesc'))}</div>
        </div>
        <div class="setting-control">
          <label class="lb-switch">
            <input type="checkbox" id="setting-ram-lock" ${s.ramLockEnabled ? 'checked' : ''} />
            <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
          </label>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.ramLockMb').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.ramLockMb'))}</div></div>
        <div class="setting-control" style="width:220px;">
          <input type="range" class="lb-slider" id="setting-ram-lock-mb" min="200" max="400" step="10" value="${s.ramLockMb ?? 200}" />
          <span class="mono" style="min-width:60px;text-align:right;" id="setting-ram-lock-mb-out">${s.ramLockMb ?? 200}MB</span>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml((t('settings.clearStandbyRam') + ' ' + t('settings.clearStandbyRamDesc')).toLowerCase())}">
        <div class="setting-info">
          <div class="setting-label">${escapeHtml(t('settings.clearStandbyRam'))}</div>
          <div class="setting-desc">${escapeHtml(t('settings.clearStandbyRamDesc'))}</div>
        </div>
        <div class="setting-control">
          <button type="button" class="btn btn-sm btn-soft" id="btn-clear-standby-ram">${icon('ram', 14)} ${escapeHtml(t('settings.clearStandbyRamBtn'))}</button>
        </div>
      </div>

      ${renderToggleRow('equalTabMode', t('settings.equalTabMode'), t('settings.equalTabModeDesc'), s.equalTabMode !== false)}

      <div class="setting-row" data-search-text="${escapeHtml((t('settings.headlessMode') + ' ' + t('settings.headlessModeDesc')).toLowerCase())}">
        <div class="setting-info">
          <div class="setting-label" style="display:flex;align-items:center;gap:6px;color:var(--accent);">${icon('eye-off', 15)} ${escapeHtml(t('settings.headlessMode'))}</div>
          <div class="setting-desc">${escapeHtml(t('settings.headlessModeDesc'))}</div>
        </div>
        <div class="setting-control">
          <label class="lb-switch">
            <input type="checkbox" id="setting-headless" ${s.headlessMode ? 'checked' : ''} />
            <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
          </label>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml((t('settings.antiOverloadMode') + ' ' + t('settings.antiOverloadDesc')).toLowerCase())}">
        <div class="setting-info">
          <div class="setting-label">${escapeHtml(t('settings.antiOverloadMode'))}</div>
          <div class="setting-desc">${escapeHtml(t('settings.antiOverloadDesc'))}</div>
        </div>
        <div class="setting-control">
          <label class="lb-switch">
            <input type="checkbox" id="setting-anti-overload" ${s.antiOverloadMode ? 'checked' : ''} />
            <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
          </label>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.farmFpsCap').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.farmFpsCap'))}</div></div>
        <div class="setting-control" style="width:220px;">
          <input type="range" class="lb-slider" data-setting-range="farmFpsCap" min="8" max="60" step="1" value="${farmFpsVal}" />
          <span class="mono" style="min-width:60px;text-align:right;" data-range-out="farmFpsCap">${farmFpsVal} FPS</span>
        </div>
      </div>

      ${renderToggleRow('efficiencyMode', t('settings.efficiencyMode'), t('settings.efficiencyModeDesc'), s.efficiencyMode)}

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.ecoTargetRamMb').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.ecoTargetRamMb'))}</div></div>
        <div class="setting-control" style="width:220px;">
          <input type="range" class="lb-slider" data-setting-range="ecoTargetRamMb" min="120" max="400" step="5" value="${ecoRamVal}" />
          <span class="mono" style="min-width:60px;text-align:right;" data-range-out="ecoTargetRamMb">${ecoRamVal}MB</span>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.ecoRamTrimSec').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.ecoRamTrimSec'))}</div></div>
        <div class="setting-control" style="width:220px;">
          <input type="range" class="lb-slider" data-setting-range="ecoRamTrimSec" min="3" max="120" step="1" value="${s.ecoRamTrimSec ?? 20}" />
          <span class="mono" style="min-width:52px;text-align:right;" data-range-out="ecoRamTrimSec">${s.ecoRamTrimSec ?? 20}s</span>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.backgroundCpuMode').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.backgroundCpuMode'))}</div></div>
        <div class="setting-control" style="width:240px;">
          <select class="select" data-setting-select="backgroundCpuMode">
            <option value="efficiency" ${s.backgroundCpuMode === 'efficiency' ? 'selected' : ''}>${escapeHtml(t('settings.bgCpuEfficiency'))}</option>
            <option value="normal" ${s.backgroundCpuMode === 'normal' ? 'selected' : ''}>${escapeHtml(t('settings.bgCpuNormal'))}</option>
            <option value="below_normal" ${s.backgroundCpuMode === 'below_normal' ? 'selected' : ''}>${escapeHtml(t('settings.bgCpuBelow'))}</option>
            <option value="idle" ${s.backgroundCpuMode === 'idle' ? 'selected' : ''}>${escapeHtml(t('settings.bgCpuIdle'))}</option>
          </select>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml((t('settings.bgCpuCapPercent') + ' ' + t('settings.bgCpuCapDesc')).toLowerCase())}">
        <div class="setting-info">
          <div class="setting-label">${escapeHtml(t('settings.bgCpuCapPercent'))}</div>
          <div class="setting-desc">${escapeHtml(t('settings.bgCpuCapDesc'))}</div>
        </div>
        <div class="setting-control" style="width:220px;">
          <input type="range" class="lb-slider" data-setting-range="bgCpuCapPercent" min="0" max="80" step="5" value="${s.bgCpuCapPercent ?? 15}" />
          <span class="mono" style="min-width:52px;text-align:right;" data-range-out="bgCpuCapPercent">${(s.bgCpuCapPercent ?? 15) === 0 ? escapeHtml(t('accounts.offLabel')) : `${s.bgCpuCapPercent ?? 15}%`}</span>
        </div>
      </div>

      ${renderToggleRow('preferECoresBg', t('settings.preferECoresBg'), t('settings.preferECoresBgDesc'), s.preferECoresBg !== false)}

      <div class="setting-row" data-search-text="${escapeHtml((t('settings.autoMinimizeBgSec') + ' ' + t('settings.autoMinimizeBgDesc')).toLowerCase())}">
        <div class="setting-info">
          <div class="setting-label">${escapeHtml(t('settings.autoMinimizeBgSec'))}</div>
          <div class="setting-desc">${escapeHtml(t('settings.autoMinimizeBgDesc'))}</div>
        </div>
        <div class="setting-control" style="width:220px;">
          <input type="range" class="lb-slider" data-setting-range="autoMinimizeBgSec" min="0" max="300" step="30" value="${s.autoMinimizeBgSec ?? 0}" />
          <span class="mono" style="min-width:52px;text-align:right;" data-range-out="autoMinimizeBgSec">${(s.autoMinimizeBgSec ?? 0) === 0 ? escapeHtml(t('accounts.offLabel')) : `${s.autoMinimizeBgSec}s`}</span>
        </div>
      </div>

      ${renderToggleRow('cpuAffinityReserveCores', t('settings.cpuAffinityReserveCores'), t('settings.cpuAffinityReserveDesc'), s.cpuAffinityReserveCores)}

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.launchCpuGuardPercent').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.launchCpuGuardPercent'))}</div></div>
        <div class="setting-control" style="width:220px;">
          <input type="range" class="lb-slider" data-setting-range="launchCpuGuardPercent" min="50" max="99" step="1" value="${s.launchCpuGuardPercent}" />
          <span class="mono" style="min-width:52px;text-align:right;" data-range-out="launchCpuGuardPercent">${s.launchCpuGuardPercent}%</span>
        </div>
      </div>
    </div>

    <div class="glass-card settings-card stagger-item" style="--stagger-delay:40ms;">
      ${renderToggleRow('adaptiveCpu', t('settings.adaptiveCpu'), t('settings.adaptiveCpuDesc'), s.adaptiveCpu)}
      ${renderToggleRow('autoRamTrim', t('settings.autoRamTrim'), t('settings.autoRamTrimDesc'), s.autoRamTrim)}

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.ramTrimInterval').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.ramTrimInterval'))}</div></div>
        <div class="setting-control" style="width:220px;">
          <input type="range" class="lb-slider" data-setting-range="ramTrimIntervalMin" min="5" max="60" step="5" value="${s.ramTrimIntervalMin}" />
          <span class="mono" style="min-width:52px;text-align:right;" data-range-out="ramTrimIntervalMin">${s.ramTrimIntervalMin}m</span>
        </div>
      </div>

      ${renderToggleRow('autoTileOnLaunch', t('settings.autoTileOnLaunch'), t('settings.autoTileOnLaunchDesc'), s.autoTileOnLaunch)}

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.defaultWindowMode').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.defaultWindowMode'))}</div></div>
        <div class="setting-control" style="width:180px;">
          ${(() => {
            const wm = normalizeWindowMode(s.defaultWindowMode);
            return `<select class="select" data-setting-select="defaultWindowMode">
              <option value="normal" ${wm === 'normal' ? 'selected' : ''}>${escapeHtml(t('settings.winNormal'))}</option>
              <option value="small" ${wm === 'small' ? 'selected' : ''}>${escapeHtml(t('settings.winSmall'))}</option>
              <option value="min" ${wm === 'min' ? 'selected' : ''}>${escapeHtml(t('settings.winMinimized'))}</option>
              <option value="hide" ${wm === 'hide' ? 'selected' : ''}>${escapeHtml(t('settings.winHidden'))}</option>
            </select>`;
          })()}
        </div>
      </div>
    </div>
  `;
}

function renderRobloxPane(s) {
  const installsHtml = state.installs.length
    ? state.installs
        .map(
          (ins) => `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border-radius:10px;background:var(--glass-input);border:1px solid ${ins.active ? 'var(--accent-border)' : 'var(--glass-border)'};">
          <div style="min-width:0;">
            <div style="font-weight:600;font-size:13px;display:flex;align-items:center;gap:8px;">
              <span>${escapeHtml(ins.name)}</span>
              ${ins.active ? `<span class="badge badge-running">${escapeHtml(t('settings.activeBadge'))}</span>` : ''}
            </div>
            <div class="mono" style="font-size:11px;color:var(--text-muted);margin-top:3px;word-break:break-all;">${escapeHtml(ins.path)}</div>
          </div>
          <span class="badge mono">${escapeHtml(ins.version || '')}</span>
        </div>`
        )
        .join('')
    : `<div style="font-size:12.5px;color:var(--text-muted);">No installations detected.</div>`;

  return `
    <div class="glass-card settings-card stagger-item">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
        <div class="setting-label">${escapeHtml(t('settings.installsTitle'))}</div>
        <button type="button" class="btn btn-xs" id="btn-rescan-installs">${icon('refresh', 13)} ${escapeHtml(t('settings.refreshInstalls'))}</button>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;">${installsHtml}</div>

      <div class="setting-row" style="margin-top:10px;" data-search-text="${escapeHtml(t('settings.customInstallPath').toLowerCase())}">
        <div class="setting-info">
          <div class="setting-label">${escapeHtml(t('settings.customInstallPath'))}</div>
          <div style="display:flex;gap:8px;margin-top:8px;">
            <input id="custom-install-path" class="input mono" value="${escapeHtml(s.customInstallPath || '')}" placeholder="${escapeHtml(t('settings.customInstallPlaceholder'))}" />
            <button type="button" class="btn btn-sm btn-soft" id="btn-save-install-path">${escapeHtml(t('common.save'))}</button>
          </div>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml((t('settings.cacheTitle') + ' ' + t('settings.cacheDesc')).toLowerCase())}">
        <div class="setting-info">
          <div class="setting-label">${escapeHtml(t('settings.cacheTitle'))}</div>
          <div class="setting-desc">${escapeHtml(t('settings.cacheDesc'))}</div>
        </div>
        <div class="setting-control">
          <button type="button" class="btn btn-sm" id="btn-clear-roblox-cache">${icon('trash', 14)} ${escapeHtml(t('settings.clearCacheBtn'))}</button>
        </div>
      </div>
    </div>
  `;
}

function renderSecurityPane() {
  const enc = state.encStatus;
  return `
    <div class="glass-card settings-card stagger-item">
      <div class="setting-row" data-search-text="${escapeHtml(t('settings.vaultTitle').toLowerCase())}">
        <div class="setting-info">
          <div class="setting-label" style="display:flex;align-items:center;gap:8px;">
            ${icon('shield-check', 16)} <span>${escapeHtml(t('settings.vaultTitle'))}</span>
            <span class="badge badge-accent mono">${escapeHtml(enc.algorithm || 'AES-256-GCM')}</span>
          </div>
          <div class="setting-desc">${escapeHtml(enc.hasPassword ? t('settings.vaultProtected') : t('settings.vaultDpapiOnly'))}</div>
        </div>
        <div class="setting-control">
          <button type="button" class="btn btn-sm btn-soft" id="btn-set-vault-pw">
            ${icon('key', 14)} ${escapeHtml(enc.hasPassword ? t('settings.changePasswordBtn') : t('settings.setPasswordBtn'))}
          </button>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml((t('settings.backupTitle') + ' ' + t('settings.backupDesc')).toLowerCase())}">
        <div class="setting-info">
          <div class="setting-label">${escapeHtml(t('settings.backupTitle'))}</div>
          <div class="setting-desc">${escapeHtml(t('settings.backupDesc'))}</div>
        </div>
        <div class="setting-control">
          <button type="button" class="btn btn-sm" id="btn-export-backup">${icon('download', 14)} ${escapeHtml(t('settings.exportBackup'))}</button>
          <button type="button" class="btn btn-sm" id="btn-import-backup">${icon('upload', 14)} ${escapeHtml(t('settings.importBackup'))}</button>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml((t('settings.dangerZone') + ' ' + t('settings.clearDataDesc')).toLowerCase())}">
        <div class="setting-info">
          <div class="setting-label" style="color:var(--danger);">${escapeHtml(t('settings.dangerZone'))}</div>
          <div class="setting-desc">${escapeHtml(t('settings.clearDataDesc'))}</div>
        </div>
        <div class="setting-control">
          <button type="button" class="btn btn-sm btn-danger" id="btn-clear-all-data">${icon('trash', 14)} ${escapeHtml(t('settings.clearDataBtn'))}</button>
        </div>
      </div>
    </div>
  `;
}

function renderAppearancePane(s) {
  return `
    <!-- 4 Frieren Themes -->
    <div class="glass-card settings-card stagger-item">
      <div class="setting-label" style="display:flex;align-items:center;gap:8px;">${icon('palette', 16)} ${escapeHtml(t('settings.themeTitle'))}</div>
      <div class="setting-desc">${escapeHtml(t('settings.themeDesc'))}</div>
      <div class="theme-grid">
        ${THEME_META.map(
          (th) => `
          <button type="button" class="theme-card ${s.themePreset === th.id ? 'active' : ''}" data-pick-theme="${th.id}" data-suggested-wall="${th.suggestedWall}">
            <div style="display:flex;align-items:center;justify-content:space-between;">
              <strong style="font-size:13.5px;">${escapeHtml(t(`themes.${th.id}.name`))}</strong>
              ${s.themePreset === th.id ? `<span style="color:var(--accent);">${icon('check-circle', 16)}</span>` : ''}
            </div>
            <div class="theme-swatches">
              ${th.swatches.map((hex) => `<span class="swatch-dot" style="background:${hex};"></span>`).join('')}
            </div>
            <div style="font-size:11.5px;color:var(--text-secondary);line-height:1.4;">${escapeHtml(t(`themes.${th.id}.desc`))}</div>
          </button>`
        ).join('')}
      </div>
    </div>

    <!-- 3 Dynamic Frieren Wallpapers + Blur & Dim Sliders -->
    <div class="glass-card settings-card stagger-item" style="--stagger-delay:40ms;">
      <div class="setting-label" style="display:flex;align-items:center;gap:8px;">${icon('image', 16)} ${escapeHtml(t('settings.wallpaperTitle'))}</div>
      <div class="wallpaper-grid">
        ${WALLPAPER_FILES.map((file) => {
          const key = file.replace(/\.[^.]+$/, '');
          return `
          <button type="button" class="wallpaper-card ${s.wallpaper === file ? 'active' : ''}" data-pick-wall="${file}">
            <img class="wallpaper-thumb" src="assets/${file}" alt="${escapeHtml(t(`wallpapers.${key}.name`))}" loading="lazy" />
            <div class="wallpaper-caption">
              <div style="font-weight:600;font-size:12.5px;display:flex;align-items:center;justify-content:space-between;">
                <span>${escapeHtml(t(`wallpapers.${key}.name`))}</span>
                ${s.wallpaper === file ? `<span style="color:var(--gold);">${icon('check', 14)}</span>` : ''}
              </div>
              <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">${escapeHtml(t(`wallpapers.${key}.desc`))}</div>
            </div>
          </button>`;
        }).join('')}
      </div>

      <div class="setting-row" style="margin-top:10px;" data-search-text="${escapeHtml(t('settings.backdropBlur').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.backdropBlur'))}</div></div>
        <div class="setting-control" style="width:230px;">
          <input type="range" class="lb-slider" data-setting-range="backdropBlur" min="0" max="36" step="1" value="${s.backdropBlur}" />
          <span class="mono" style="min-width:44px;text-align:right;" data-range-out="backdropBlur">${s.backdropBlur}px</span>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.backdropDim').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.backdropDim'))}</div></div>
        <div class="setting-control" style="width:230px;">
          <input type="range" class="lb-slider" data-setting-range="backdropDim" min="0.18" max="0.88" step="0.02" value="${s.backdropDim}" />
          <span class="mono" style="min-width:44px;text-align:right;" data-range-out="backdropDim">${Math.round(s.backdropDim * 100)}%</span>
        </div>
      </div>
    </div>

    <!-- LiquidBounce Nextgen Motion Engine Controls -->
    <div class="glass-card settings-card stagger-item" style="--stagger-delay:80ms;">
      <div class="setting-label" style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">${icon('wand', 16)} ${escapeHtml(t('settings.motionTitle'))}</div>

      ${
        s.reducedMotion || s.motionStyle === 'off'
          ? `<div class="effects-restore-banner">
               <div style="display:flex;flex-direction:column;gap:2px;flex:1;min-width:200px;">
                 <strong style="font-size:12.5px;color:var(--warning);">${escapeHtml(t('settings.effectsDisabledBanner'))}</strong>
                 ${isOsReducedMotion() ? `<span style="font-size:11.5px;color:var(--text-secondary);">${escapeHtml(t('settings.effectsDisabledOsHint'))}</span>` : ''}
               </div>
               <button type="button" class="btn btn-sm btn-primary" id="btn-restore-full-effects">
                 ${icon('sparkles', 14)} ${escapeHtml(t('settings.restoreFullEffectsBtn'))}
               </button>
             </div>`
          : ''
      }

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.motionStyle').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.motionStyle'))}</div></div>
        <div class="setting-control" style="width:240px;">
          <select class="select" data-setting-select="motionStyle">
            <option value="liquid-slide" ${s.motionStyle === 'liquid-slide' ? 'selected' : ''}>${escapeHtml(t('settings.motionLiquid'))}</option>
            <option value="zoltraak-zoom" ${s.motionStyle === 'zoltraak-zoom' ? 'selected' : ''}>${escapeHtml(t('settings.motionZoltraak'))}</option>
            <option value="grimoire-morph" ${s.motionStyle === 'grimoire-morph' ? 'selected' : ''}>${escapeHtml(t('settings.motionGrimoire'))}</option>
            <option value="off" ${s.motionStyle === 'off' ? 'selected' : ''}>${escapeHtml(t('settings.motionOff'))}</option>
          </select>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.motionSpeed').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.motionSpeed'))}</div></div>
        <div class="setting-control" style="width:230px;">
          <input type="range" class="lb-slider" data-setting-range="motionSpeed" min="0.5" max="2.0" step="0.1" value="${s.motionSpeed}" />
          <span class="mono" style="min-width:44px;text-align:right;" data-range-out="motionSpeed">${Number(s.motionSpeed).toFixed(1)}×</span>
        </div>
      </div>

      ${renderToggleRow('manaParticles', t('settings.manaParticles'), t('settings.manaParticlesDesc'), s.manaParticles)}
      ${renderToggleRow('cursorSpotlight', t('settings.cursorSpotlight'), t('settings.cursorSpotlightDesc'), s.cursorSpotlight)}
      ${renderToggleRow('reducedMotion', t('settings.reducedMotion'), t('settings.reducedMotionDesc'), s.reducedMotion)}
    </div>

    <!-- Personal GUI Customizer -->
    <div class="glass-card settings-card stagger-item" style="--stagger-delay:120ms;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:4px;">
        <div>
          <div class="setting-label" style="display:flex;align-items:center;gap:8px;">${icon('sliders', 16)} ${escapeHtml(t('settings.customGuiTitle'))}</div>
          <div class="setting-desc">${escapeHtml(t('settings.customGuiDesc'))}</div>
        </div>
        <button type="button" class="btn btn-xs btn-ghost" id="btn-reset-gui-all">${icon('rotate-ccw', 13)} ${escapeHtml(t('settings.resetGuiAll'))}</button>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.customWallpaper').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.customWallpaper'))}</div></div>
        <div class="setting-control">
          <input type="file" id="custom-wall-file" accept="image/*" class="hidden" />
          <button type="button" class="btn btn-xs btn-soft" id="btn-upload-wall">${icon('upload', 13)} ${escapeHtml(t('settings.uploadWallpaper'))}</button>
          <button type="button" class="btn btn-xs btn-ghost" id="btn-clear-wall" ${s.customWallpaperData ? '' : 'disabled'}>${icon('x', 13)} ${escapeHtml(t('settings.clearWallpaper'))}</button>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.customAccent').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.customAccent'))}</div></div>
        <div class="setting-control">
          <input type="color" id="custom-accent-picker" value="${escapeHtml(s.customAccentHex || '#67B8FF')}" style="width:36px;height:30px;border:1px solid var(--glass-border-strong);border-radius:8px;background:transparent;cursor:pointer;padding:2px;" />
          <span class="mono" style="font-size:12px;min-width:64px;" id="custom-accent-hex-label">${escapeHtml(s.customAccentHex || 'Theme')}</span>
          <button type="button" class="btn btn-xs btn-ghost" id="btn-reset-accent">${escapeHtml(t('settings.resetDefault'))}</button>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.glassOpacity').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.glassOpacity'))}</div></div>
        <div class="setting-control" style="width:230px;">
          <input type="range" class="lb-slider" data-setting-range="glassOpacity" min="0.25" max="0.92" step="0.02" value="${s.glassOpacity ?? 0.64}" />
          <span class="mono" style="min-width:44px;text-align:right;" data-range-out="glassOpacity">${Math.round((s.glassOpacity ?? 0.64) * 100)}%</span>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.cardRadius').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.cardRadius'))}</div></div>
        <div class="setting-control" style="width:230px;">
          <input type="range" class="lb-slider" data-setting-range="cardRadius" min="4" max="24" step="1" value="${s.cardRadius ?? 14}" />
          <span class="mono" style="min-width:44px;text-align:right;" data-range-out="cardRadius">${s.cardRadius ?? 14}px</span>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.uiScale').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.uiScale'))}</div></div>
        <div class="setting-control" style="width:230px;">
          <input type="range" class="lb-slider" data-setting-range="uiScale" min="0.85" max="1.15" step="0.05" value="${s.uiScale ?? 1.0}" />
          <span class="mono" style="min-width:44px;text-align:right;" data-range-out="uiScale">${Math.round((s.uiScale ?? 1.0) * 100)}%</span>
        </div>
      </div>

      <div class="setting-row" data-search-text="${escapeHtml(t('settings.customBrandTitle').toLowerCase())}">
        <div class="setting-info"><div class="setting-label">${escapeHtml(t('settings.customBrandTitle'))}</div></div>
        <div class="setting-control" style="width:240px;">
          <input id="custom-brand-title-input" class="input" style="height:32px;" value="${escapeHtml(s.customBrandTitle || '')}" placeholder="${escapeHtml(t('settings.customBrandPlaceholder'))}" />
        </div>
      </div>
    </div>
  `;
}

export function renderSettingsTab(container) {
  if (!container) return;
  const s = state.settings;
  const q = state.settingsSearch.trim().toLowerCase();

  let contentHtml = '';
  if (q) {
    // When searching, render all 5 sections and filter matching rows
    contentHtml = renderGeneralPane(s) + renderPerformancePane(s) + renderRobloxPane(s) + renderSecurityPane() + renderAppearancePane(s);
  } else {
    switch (state.settingsSubtab) {
      case 'performance': contentHtml = renderPerformancePane(s); break;
      case 'roblox': contentHtml = renderRobloxPane(s); break;
      case 'security': contentHtml = renderSecurityPane(); break;
      case 'appearance': contentHtml = renderAppearancePane(s); break;
      default: contentHtml = renderGeneralPane(s); break;
    }
  }

  const subtabs = [
    { id: 'general', icon: 'settings' },
    { id: 'performance', icon: 'zap' },
    { id: 'roblox', icon: 'window' },
    { id: 'security', icon: 'shield' },
    { id: 'appearance', icon: 'palette' },
  ];

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-wrap">
        <h1 class="page-title">${escapeHtml(t('settings.title'))}</h1>
      </div>
      <div class="input-with-icon" style="width:280px;max-width:100%;">
        ${icon('search', 15)}
        <input id="settings-search" class="input" value="${escapeHtml(state.settingsSearch)}" placeholder="${escapeHtml(t('settings.searchPlaceholder'))}" />
      </div>
    </div>

    <div class="settings-top">
      <div class="subtab-bar" id="settings-subtab-bar">
        <div class="subtab-pill" id="settings-subtab-pill"></div>
        ${subtabs
          .map(
            (st) => `
          <button type="button" class="subtab-btn ${state.settingsSubtab === st.id ? 'active' : ''}" data-set-subtab="${st.id}">
            ${icon(st.icon, 14)} <span>${escapeHtml(t(`settings.subtabs.${st.id}`))}</span>
          </button>`
          )
          .join('')}
      </div>
    </div>

    <div id="settings-pane-host">${contentHtml}</div>
  `;

  if (q) {
    container.querySelectorAll('.setting-row[data-search-text]').forEach((row) => {
      row.classList.toggle('hidden', !row.dataset.searchText.includes(q));
    });
  }

  syncAllSliders(container);
  requestAnimationFrame(() => {
    const bar = container.querySelector('#settings-subtab-bar');
    const pill = container.querySelector('#settings-subtab-pill');
    const active = bar?.querySelector('.subtab-btn.active');
    prevSettingsPillRect = moveSubtabPill(bar, pill, active, prevSettingsPillRect);
  });

  bindSettingsEvents(container);
}

function bindSettingsEvents(container) {
  const searchEl = container.querySelector('#settings-search');
  searchEl?.addEventListener('input', () => {
    const pos = searchEl.selectionStart;
    state.settingsSearch = searchEl.value;
    renderSettingsTab(container);
    const next = container.querySelector('#settings-search');
    if (next) {
      next.focus();
      next.setSelectionRange(pos, pos);
    }
  });

  container.querySelectorAll('[data-set-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.settingsSubtab = btn.dataset.setSubtab;
      state.settingsSearch = '';
      renderSettingsTab(container);
      applyStaggerCascade(container.querySelector('#settings-pane-host'));
    });
  });

  // Language switcher
  container.querySelectorAll('[data-set-lang]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const language = btn.dataset.setLang;
      setLang(language);
      await savePatch({ language }, false);
      notify('language');
    });
  });

  // Toggles (enabling Mana Particles / Cursor Spotlight auto-clears reducedMotion trap!)
  container.querySelectorAll('[data-setting-toggle]').forEach((cb) => {
    cb.addEventListener('change', async () => {
      const key = cb.dataset.settingToggle;
      const patch = { [key]: cb.checked };
      let reRender = key === 'reducedMotion';
      if ((key === 'manaParticles' || key === 'cursorSpotlight') && cb.checked && state.settings.reducedMotion) {
        patch.reducedMotion = false;
        reRender = true;
        showToast({ kind: 'gold', title: t('settings.motionTitle'), message: t('settings.effectsRestoredToast') });
      }
      await savePatch(patch, reRender);
    });
  });

  container.querySelector('#btn-restore-full-effects')?.addEventListener('click', async () => {
    await savePatch(
      { reducedMotion: false, motionStyle: 'liquid-slide', manaParticles: true, cursorSpotlight: true },
      true
    );
    showToast({ kind: 'gold', title: t('settings.motionTitle'), message: t('settings.effectsRestoredToast') });
  });

  const ramLockSlider = container.querySelector('#setting-ram-lock-mb');
  const ramLockOut = container.querySelector('#setting-ram-lock-mb-out');
  ramLockSlider?.addEventListener('input', () => {
    syncSliderFill(ramLockSlider);
    if (ramLockOut) ramLockOut.textContent = `${ramLockSlider.value}MB`;
  });
  ramLockSlider?.addEventListener('change', async () => {
    const targetMb = Number(ramLockSlider.value);
    state.settings = await invoke('perf_set_ram_lock', { enabled: state.settings.ramLockEnabled, targetMb });
    notify('settings');
  });

  container.querySelector('#setting-ram-lock')?.addEventListener('change', async (e) => {
    const targetMb = Number(ramLockSlider?.value || state.settings.ramLockMb || 200);
    state.settings = await invoke('perf_set_ram_lock', { enabled: e.target.checked, targetMb });
    notify('settings');
    renderSettingsTab(container);
  });

  container.querySelector('#btn-clear-standby-ram')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await invoke('perf_clear_ram_cache');
      showToast({ kind: 'success', title: t('settings.clearStandbyRam'), message: res?.message || 'OK' });
    } catch (err) {
      showToast({ kind: 'error', title: t('settings.clearStandbyRam'), message: String(err?.message || err) });
    } finally {
      btn.disabled = false;
    }
  });

  container.querySelector('#setting-headless')?.addEventListener('change', async (e) => {
    state.settings = await invoke('perf_set_headless', { enabled: e.target.checked });
    const mx = await invoke('mixer_read').catch(() => null);
    if (mx) state.mixer = { ...state.mixer, ...mx };
    applyVisualSettings(state.settings);
    notify('settings');
    notify('mixer');
    renderSettingsTab(container);
  });

  container.querySelector('#setting-anti-overload')?.addEventListener('change', async (e) => {
    state.settings = await invoke('perf_set_anti_overload', { enabled: e.target.checked });
    const mx = await invoke('mixer_read').catch(() => null);
    if (mx) state.mixer = { ...state.mixer, ...mx };
    applyVisualSettings(state.settings);
    notify('settings');
    notify('mixer');
    renderSettingsTab(container);
  });

  // Selects (picking a non-'off' motionStyle auto-clears reducedMotion trap!)
  container.querySelectorAll('[data-setting-select]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const key = sel.dataset.settingSelect;
      const patch = { [key]: sel.value };
      let reRender = key === 'motionStyle' && sel.value === 'off';
      if (key === 'motionStyle' && sel.value !== 'off' && state.settings.reducedMotion) {
        patch.reducedMotion = false;
        reRender = true;
        showToast({ kind: 'gold', title: t('settings.motionTitle'), message: t('settings.effectsRestoredToast') });
      }
      await savePatch(patch, reRender);
    });
  });

  // Sliders (live preview on input, persist on change)
  container.querySelectorAll('[data-setting-range]').forEach((inp) => {
    const key = inp.dataset.settingRange;
    const out = container.querySelector(`[data-range-out="${key}"]`);
    inp.addEventListener('input', () => {
      syncSliderFill(inp);
      const val = Number(inp.value);
      if (out) {
        if (key === 'backdropBlur' || key === 'cardRadius') out.textContent = `${val}px`;
        else if (key === 'backdropDim' || key === 'glassOpacity' || key === 'uiScale') out.textContent = `${Math.round(val * 100)}%`;
        else if (key === 'motionSpeed') out.textContent = `${val.toFixed(1)}×`;
        else if (key === 'launchStaggerMs') out.textContent = `${val}ms`;
        else if (key === 'freezeTimeoutSec' || key === 'relaunchDelaySec' || key === 'ecoRamTrimSec') out.textContent = `${val}s`;
        else if (key === 'autoMinimizeBgSec') out.textContent = val === 0 ? t('accounts.offLabel') : `${val}s`;
        else if (key === 'bgCpuCapPercent') out.textContent = val === 0 ? t('accounts.offLabel') : `${val}%`;
        else if (key === 'farmFpsCap') out.textContent = `${val} FPS`;
        else if (key === 'ecoTargetRamMb') out.textContent = `${val}MB`;
        else if (key === 'launchCpuGuardPercent') out.textContent = `${val}%`;
        else if (key === 'relaunchMaxRetries') out.textContent = `${val}×`;
        else out.textContent = `${val}m`;
      }
      state.settings[key] = val;
      applyVisualSettings(state.settings);
    });
    inp.addEventListener('change', () => {
      let val = Number(inp.value);
      if (key === 'bgCpuCapPercent' && val > 0 && val < 10) val = 10;
      savePatch({ [key]: val });
    });
  });

  // Themes (also pairs matching wallpaper seamlessly when switching light/dark archetype)
  container.querySelectorAll('[data-pick-theme]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const themePreset = btn.dataset.pickTheme;
      const suggested = btn.dataset.suggestedWall;
      await savePatch({ themePreset, wallpaper: suggested }, true);
      showToast({ kind: 'gold', title: t(`themes.${themePreset}.name`), message: t('settings.themeTitle') });
    });
  });

  // Wallpapers
  container.querySelectorAll('[data-pick-wall]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const wallpaper = btn.dataset.pickWall;
      await savePatch({ wallpaper, customWallpaperData: '' }, true);
    });
  });

  // Personal GUI Customizer handlers
  const wallFileInput = container.querySelector('#custom-wall-file');
  container.querySelector('#btn-upload-wall')?.addEventListener('click', () => wallFileInput?.click());
  wallFileInput?.addEventListener('change', () => {
    const file = wallFileInput.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = async () => {
        const maxSide = 1600;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        await savePatch({ customWallpaperData: dataUrl }, true);
        showToast({ kind: 'success', title: t('settings.customWallpaper'), message: `${w}×${h}` });
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });

  container.querySelector('#btn-clear-wall')?.addEventListener('click', () => savePatch({ customWallpaperData: '' }, true));

  const accentPicker = container.querySelector('#custom-accent-picker');
  accentPicker?.addEventListener('input', () => {
    const hex = accentPicker.value;
    state.settings.customAccentHex = hex;
    const lbl = container.querySelector('#custom-accent-hex-label');
    if (lbl) lbl.textContent = hex.toUpperCase();
    applyVisualSettings(state.settings);
  });
  accentPicker?.addEventListener('change', () => savePatch({ customAccentHex: accentPicker.value }));
  container.querySelector('#btn-reset-accent')?.addEventListener('click', () => savePatch({ customAccentHex: '' }, true));

  const brandInput = container.querySelector('#custom-brand-title-input');
  brandInput?.addEventListener('input', () => {
    state.settings.customBrandTitle = brandInput.value;
    applyVisualSettings(state.settings);
  });
  brandInput?.addEventListener('change', () => savePatch({ customBrandTitle: brandInput.value.trim() }));

  container.querySelector('#btn-reset-gui-all')?.addEventListener('click', () =>
    savePatch(
      {
        customAccentHex: '',
        glassOpacity: 0.64,
        cardRadius: 14,
        uiScale: 1.0,
        customBrandTitle: '',
        customWallpaperData: '',
      },
      true
    )
  );

  // App update & quit actions
  container.querySelector('#btn-check-update')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (btn.dataset.readyVer) {
      btn.disabled = true;
      btn.innerHTML = `${icon('refresh', 13)} ${escapeHtml(t('settings.installingUpdate'))}`;
      try {
        await invoke('app_install_update');
      } catch (err) {
        showToast({ kind: 'error', title: t('settings.checkUpdate'), message: String(err?.message || err) });
        btn.disabled = false;
        btn.innerHTML = `${icon('download', 13)} ${escapeHtml(t('settings.installUpdateNow', { ver: btn.dataset.readyVer }))}`;
      }
      return;
    }
    btn.disabled = true;
    btn.innerHTML = `${icon('refresh', 13)} ${escapeHtml(t('settings.checkingUpdate'))}`;
    try {
      const res = await invoke('app_check_update');
      if (res?.available && res.latestVersion) {
        btn.dataset.readyVer = res.latestVersion;
        btn.classList.remove('btn-secondary');
        btn.classList.add('btn-primary');
        btn.innerHTML = `${icon('download', 13)} ${escapeHtml(t('settings.installUpdateNow', { ver: res.latestVersion }))}`;
        showToast({ kind: 'gold', title: t('settings.updateAvailableTitle', { ver: res.latestVersion }), message: res.notes || t('settings.updateAvailableDesc'), duration: 6000 });
      } else {
        btn.innerHTML = `${icon('refresh', 13)} ${escapeHtml(t('settings.checkUpdate'))}`;
        showToast({ kind: 'success', title: 'Frieren Manager', message: `${t('settings.updateUpToDate')} (v${res?.currentVersion || state.appInfo.version || '1.0.5'})` });
      }
    } catch (err) {
      btn.innerHTML = `${icon('refresh', 13)} ${escapeHtml(t('settings.checkUpdate'))}`;
      showToast({ kind: 'warning', title: t('settings.checkUpdate'), message: String(err?.message || err) });
    } finally {
      btn.disabled = false;
    }
  });
  container.querySelector('#btn-quit-app')?.addEventListener('click', () => invoke('quit_app'));
  container.querySelector('#btn-rescan-installs')?.addEventListener('click', async () => {
    state.installs = (await invoke('roblox_list_installs')) || [];
    renderSettingsTab(container);
    showToast({ kind: 'info', title: t('settings.installsTitle'), message: `${state.installs.length} found` });
  });
  container.querySelector('#btn-save-install-path')?.addEventListener('click', async () => {
    const customInstallPath = container.querySelector('#custom-install-path').value.trim();
    await savePatch({ customInstallPath });
    showToast({ kind: 'success', title: t('settings.customInstallPath'), message: t('common.save') });
  });
  container.querySelector('#btn-clear-roblox-cache')?.addEventListener('click', async () => {
    const res = await invoke('roblox_clear_cache');
    showToast({ kind: 'success', title: t('settings.cacheTitle'), message: `${Number(res?.freedMb || 0).toFixed(1)} MB freed` });
  });

  // Security pane actions
  container.querySelector('#btn-set-vault-pw')?.addEventListener('click', () => openPasswordModal());
  container.querySelector('#btn-export-backup')?.addEventListener('click', () => openBackupModal('export'));
  container.querySelector('#btn-import-backup')?.addEventListener('click', () => openBackupModal('import'));
  container.querySelector('#btn-clear-all-data')?.addEventListener('click', () => {
    openConfirm({
      title: t('settings.clearDataBtn'),
      message: t('modals.confirmClearAll'),
      onConfirm: async () => {
        await invoke('clear_app_data');
        state.accounts = [];
        state.groups = [];
        state.instances = [];
        notify('accounts');
        notify('groups');
        showToast({ kind: 'warning', title: t('settings.clearDataBtn'), message: 'Cleared' });
      },
    });
  });
}
