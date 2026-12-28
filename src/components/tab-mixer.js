// Tab 4: Mixer (Graphics Render Quality, FPS Target & Lock Guard, Master CoreAudio Volume, Allowlisted FastFlags)

import { invoke } from '../api.js';
import { icon } from '../icons.js';
import { t } from '../i18n.js';
import { state, notify, escapeHtml } from '../state.js';
import { showToast, syncAllSliders, syncSliderFill } from '../motion.js';

let fflagViewMode = 'cards'; // 'cards' | 'json'
let volumeDebounce = null;

export function renderMixerTab(container) {
  if (!container) return;
  const m = state.mixer;
  const activeFlags = state.fflagsMeta.active || {};
  const presets = state.fflagsMeta.presets || [];

  const presetCardsHtml = presets
    .map((p) => {
      const hasFlag = Object.prototype.hasOwnProperty.call(activeFlags, p.key);
      const val = hasFlag ? activeFlags[p.key] : p.defaultValue;
      const isBool = p.valueType === 'boolean' || p.valueType === 'bool';
      const isActive = isBool ? Boolean(activeFlags[p.key]) : hasFlag;

      return `
        <div class="fflag-card ${isActive ? 'active' : ''}" data-fflag-row="${escapeHtml(p.key)}">
          <div style="flex:1;min-width:0;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:3px;">
              <strong style="font-size:12.5px;">${escapeHtml(p.label)}</strong>
              <span class="badge">${escapeHtml(p.category || 'General')}</span>
            </div>
            <div class="fflag-key">${escapeHtml(p.key)}</div>
            <div style="font-size:11.5px;color:var(--text-secondary);margin-top:4px;line-height:1.4;">${escapeHtml(p.description || '')}</div>
          </div>
          <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;flex-shrink:0;">
            <label class="lb-switch">
              <input type="checkbox" data-fflag-toggle="${escapeHtml(p.key)}" data-fflag-type="${escapeHtml(p.valueType || 'bool')}" data-fflag-default="${escapeHtml(String(p.defaultValue))}" ${isActive ? 'checked' : ''} />
              <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
            </label>
            ${
              !isBool
                ? `<input type="number" class="input mono" style="width:74px;height:28px;padding:4px 8px;font-size:12px;" data-fflag-num="${escapeHtml(p.key)}" value="${escapeHtml(String(val ?? p.defaultValue ?? 0))}" ${isActive ? '' : 'disabled'} />`
                : ''
            }
          </div>
        </div>
      `;
    })
    .join('');

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-wrap">
        <h1 class="page-title">${escapeHtml(t('mixer.title'))}</h1>
        <p class="page-subtitle">${escapeHtml(t('mixer.subtitle'))}</p>
      </div>
    </div>

    <div class="mixer-grid">
      <!-- Graphics Quality Card -->
      <section class="glass-card mixer-card stagger-item" style="--stagger-delay:0ms;">
        <div class="mixer-card-head">
          <div class="mixer-card-title">${icon('sparkles', 17)} <span>${escapeHtml(t('mixer.graphicsTitle'))}</span></div>
          <span class="mixer-big-val" id="mixer-gfx-readout">${m.graphicsAuto ? 'AUTO' : m.graphicsLevel}</span>
        </div>

        <label style="display:flex;align-items:center;justify-content:space-between;cursor:pointer;">
          <span style="font-size:13px;font-weight:500;">${escapeHtml(t('mixer.graphicsAuto'))}</span>
          <span class="lb-switch">
            <input type="checkbox" id="mixer-gfx-auto" ${m.graphicsAuto ? 'checked' : ''} />
            <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
          </span>
        </label>

        <div class="slider-row">
          <div class="slider-labels">
            <span>${escapeHtml(t('mixer.graphicsLevel'))} (1 – 21)</span>
            <span class="mono" id="mixer-gfx-val">${m.graphicsLevel} / 21</span>
          </div>
          <input type="range" id="mixer-gfx-slider" class="lb-slider" min="1" max="21" step="1" value="${m.graphicsLevel}" ${m.graphicsAuto ? 'disabled' : ''} />
        </div>

        <p style="margin:0;font-size:12px;color:var(--text-secondary);">${escapeHtml(t('mixer.graphicsHint'))}</p>

        <div style="margin-top:auto;display:flex;justify-content:flex-end;">
          <button type="button" class="btn btn-sm btn-primary" id="btn-apply-graphics">
            ${icon('check', 14)} ${escapeHtml(t('mixer.applyGraphics'))}
          </button>
        </div>
      </section>

      <!-- FPS Target & Guard Card -->
      <section class="glass-card mixer-card stagger-item" style="--stagger-delay:35ms;">
        <div class="mixer-card-head">
          <div class="mixer-card-title">${icon('gauge', 17)} <span>${escapeHtml(t('mixer.fpsTitle'))}</span></div>
          <span class="mixer-big-val" id="mixer-fps-readout">${m.fpsUnlimited ? 'MAX' : `${m.fpsCap}`}</span>
        </div>

        <label style="display:flex;align-items:center;justify-content:space-between;cursor:pointer;">
          <span style="font-size:13px;font-weight:500;">${escapeHtml(t('mixer.fpsUnlimited'))}</span>
          <span class="lb-switch">
            <input type="checkbox" id="mixer-fps-unlim" ${m.fpsUnlimited ? 'checked' : ''} />
            <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
          </span>
        </label>

        <div class="slider-row">
          <div class="slider-labels">
            <span>${escapeHtml(t('mixer.fpsTarget'))} (5 – 240)</span>
            <span class="mono" id="mixer-fps-val">${m.fpsCap} FPS</span>
          </div>
          <input type="range" id="mixer-fps-slider" class="lb-slider" min="5" max="240" step="5" value="${m.fpsCap}" ${m.fpsUnlimited ? 'disabled' : ''} />
        </div>

        <label style="display:flex;align-items:center;justify-content:space-between;gap:12px;cursor:pointer;padding:8px 10px;border-radius:10px;background:var(--glass-input);border:1px solid var(--glass-border);">
          <div>
            <div style="font-size:12.5px;font-weight:600;">${escapeHtml(t('mixer.fpsLockGuard'))}</div>
            <div style="font-size:11.5px;color:var(--text-muted);">${escapeHtml(t('mixer.fpsLockGuardDesc'))}</div>
          </div>
          <span class="lb-switch">
            <input type="checkbox" id="mixer-fps-guard" ${m.fpsLockGuard ? 'checked' : ''} />
            <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
          </span>
        </label>

        <div style="margin-top:auto;display:flex;justify-content:flex-end;">
          <button type="button" class="btn btn-sm btn-primary" id="btn-apply-fps">
            ${icon('check', 14)} ${escapeHtml(t('mixer.applyFps'))}
          </button>
        </div>
      </section>
    </div>

    <!-- Master OS Roblox Volume Card -->
    <section class="glass-card mixer-card stagger-item" style="margin-bottom:16px;--stagger-delay:70ms;">
      <div class="mixer-card-head">
        <div class="mixer-card-title">${icon(m.masterVolume === 0 ? 'volume-x' : 'volume', 17)} <span>${escapeHtml(t('mixer.volumeTitle'))}</span></div>
        <div style="display:flex;align-items:center;gap:10px;">
          <span class="mixer-big-val" id="mixer-vol-readout">${m.masterVolume}%</span>
          <button type="button" class="btn btn-xs ${m.masterVolume === 0 ? 'btn-gold' : 'btn-ghost'}" id="btn-mute-toggle">
            ${icon(m.masterVolume === 0 ? 'volume' : 'volume-x', 13)}
            <span>${escapeHtml(m.masterVolume === 0 ? t('mixer.volumeUnmute') : t('mixer.volumeMute'))}</span>
          </button>
        </div>
      </div>
      <input type="range" id="mixer-vol-slider" class="lb-slider" min="0" max="100" step="1" value="${m.masterVolume}" />
      <p style="margin:0;font-size:12px;color:var(--text-secondary);">${escapeHtml(t('mixer.volumeHint'))}</p>
    </section>

    <!-- Allowlisted Custom FastFlags -->
    <section class="glass-card mixer-card stagger-item" style="--stagger-delay:105ms;">
      <div class="mixer-card-head" style="flex-wrap:wrap;">
        <div>
          <div class="mixer-card-title">${icon('code', 17)} <span>${escapeHtml(t('mixer.fflagsTitle'))}</span></div>
          <p style="margin:4px 0 0;font-size:12px;color:var(--text-secondary);">${escapeHtml(t('mixer.fflagsDesc'))}</p>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <div class="segmented">
            <button type="button" class="seg-btn ${fflagViewMode === 'cards' ? 'active' : ''}" data-ff-view="cards">${icon('sliders', 13)} ${escapeHtml(t('mixer.fflagsCardsBtn'))}</button>
            <button type="button" class="seg-btn ${fflagViewMode === 'json' ? 'active' : ''}" data-ff-view="json">${icon('code', 13)} ${escapeHtml(t('mixer.fflagsJsonBtn'))}</button>
          </div>
          <button type="button" class="btn btn-sm btn-ghost" id="btn-fflags-reset">${icon('rotate-ccw', 14)} ${escapeHtml(t('mixer.resetFflags'))}</button>
          <button type="button" class="btn btn-sm btn-primary" id="btn-fflags-apply">${icon('check', 14)} ${escapeHtml(t('mixer.applyFflags'))}</button>
        </div>
      </div>

      ${
        fflagViewMode === 'cards'
          ? `<div class="fflags-grid">${presetCardsHtml}</div>`
          : `<textarea id="fflags-json-editor" class="textarea" rows="10">${escapeHtml(JSON.stringify(activeFlags, null, 2))}</textarea>`
      }
    </section>
  `;

  syncAllSliders(container);
  bindMixerEvents(container);
}

function bindMixerEvents(container) {
  const gfxAuto = container.querySelector('#mixer-gfx-auto');
  const gfxSlider = container.querySelector('#mixer-gfx-slider');
  const gfxVal = container.querySelector('#mixer-gfx-val');
  const gfxReadout = container.querySelector('#mixer-gfx-readout');

  gfxAuto?.addEventListener('change', () => {
    state.mixer.graphicsAuto = gfxAuto.checked;
    gfxSlider.disabled = gfxAuto.checked;
    gfxReadout.textContent = gfxAuto.checked ? 'AUTO' : String(gfxSlider.value);
  });

  gfxSlider?.addEventListener('input', () => {
    syncSliderFill(gfxSlider);
    state.mixer.graphicsLevel = Number(gfxSlider.value);
    gfxVal.textContent = `${gfxSlider.value} / 21`;
    if (!gfxAuto.checked) gfxReadout.textContent = String(gfxSlider.value);
  });

  container.querySelector('#btn-apply-graphics')?.addEventListener('click', async () => {
    try {
      await invoke('mixer_apply_graphics', { auto: state.mixer.graphicsAuto, level: state.mixer.graphicsLevel });
      state.settings = await invoke('settings_save', { patch: { graphicsAuto: state.mixer.graphicsAuto, graphicsLevel: state.mixer.graphicsLevel } });
      showToast({ kind: 'success', title: t('mixer.graphicsTitle'), message: state.mixer.graphicsAuto ? 'Auto' : `Level ${state.mixer.graphicsLevel}` });
    } catch (err) {
      showToast({ kind: 'error', title: t('mixer.graphicsTitle'), message: String(err?.message || err) });
    }
  });

  // FPS
  const fpsUnlim = container.querySelector('#mixer-fps-unlim');
  const fpsSlider = container.querySelector('#mixer-fps-slider');
  const fpsVal = container.querySelector('#mixer-fps-val');
  const fpsReadout = container.querySelector('#mixer-fps-readout');
  const fpsGuard = container.querySelector('#mixer-fps-guard');

  fpsUnlim?.addEventListener('change', () => {
    state.mixer.fpsUnlimited = fpsUnlim.checked;
    fpsSlider.disabled = fpsUnlim.checked;
    fpsReadout.textContent = fpsUnlim.checked ? 'MAX' : String(fpsSlider.value);
  });

  fpsSlider?.addEventListener('input', () => {
    syncSliderFill(fpsSlider);
    state.mixer.fpsCap = Number(fpsSlider.value);
    fpsVal.textContent = `${fpsSlider.value} FPS`;
    if (!fpsUnlim.checked) fpsReadout.textContent = String(fpsSlider.value);
  });

  fpsGuard?.addEventListener('change', () => {
    state.mixer.fpsLockGuard = fpsGuard.checked;
  });

  container.querySelector('#btn-apply-fps')?.addEventListener('click', async () => {
    try {
      await invoke('mixer_apply_fps', {
        unlimited: state.mixer.fpsUnlimited,
        cap: state.mixer.fpsCap,
        lockGuard: state.mixer.fpsLockGuard,
      });
      state.settings = await invoke('settings_save', {
        patch: { fpsUnlimited: state.mixer.fpsUnlimited, fpsCap: state.mixer.fpsCap, fpsLockGuard: state.mixer.fpsLockGuard },
      });
      showToast({ kind: 'success', title: t('mixer.fpsTitle'), message: state.mixer.fpsUnlimited ? 'Unlimited' : `${state.mixer.fpsCap} FPS` });
    } catch (err) {
      showToast({ kind: 'error', title: t('mixer.fpsTitle'), message: String(err?.message || err) });
    }
  });

  // Master Volume
  const volSlider = container.querySelector('#mixer-vol-slider');
  const volReadout = container.querySelector('#mixer-vol-readout');

  const applyVolume = async (percent) => {
    state.mixer.masterVolume = percent;
    try {
      await invoke('roblox_set_volume', { percent });
      state.settings = await invoke('settings_save', { patch: { masterVolume: percent } });
    } catch (err) {
      showToast({ kind: 'error', title: t('mixer.volumeTitle'), message: String(err?.message || err) });
    }
  };

  volSlider?.addEventListener('input', () => {
    syncSliderFill(volSlider);
    const val = Number(volSlider.value);
    volReadout.textContent = `${val}%`;
    clearTimeout(volumeDebounce);
    volumeDebounce = setTimeout(() => applyVolume(val), 120);
  });

  container.querySelector('#btn-mute-toggle')?.addEventListener('click', async () => {
    const next = state.mixer.masterVolume === 0 ? 50 : 0;
    await applyVolume(next);
    renderMixerTab(container);
  });

  // FastFlags
  container.querySelectorAll('[data-ff-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      fflagViewMode = btn.dataset.ffView;
      renderMixerTab(container);
    });
  });

  container.querySelectorAll('[data-fflag-toggle]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const key = cb.dataset.fflagToggle;
      const type = cb.dataset.fflagType;
      const numEl = container.querySelector(`[data-fflag-num="${CSS.escape(key)}"]`);
      const row = cb.closest('[data-fflag-row]');
      row?.classList.toggle('active', cb.checked);
      if (numEl) numEl.disabled = !cb.checked;

      if (!cb.checked) {
        delete state.fflagsMeta.active[key];
      } else if (type === 'boolean' || type === 'bool') {
        state.fflagsMeta.active[key] = true;
        // Enforce strict mutual exclusion between D3D11 and Vulkan renderer flags
        const opposite =
          key === 'FFlagDebugGraphicsPreferD3D11'
            ? 'FFlagDebugGraphicsPreferVulkan'
            : key === 'FFlagDebugGraphicsPreferVulkan'
            ? 'FFlagDebugGraphicsPreferD3D11'
            : null;
        if (opposite) {
          delete state.fflagsMeta.active[opposite];
          const oppCb = container.querySelector(`[data-fflag-toggle="${CSS.escape(opposite)}"]`);
          if (oppCb) {
            oppCb.checked = false;
            oppCb.closest('[data-fflag-row]')?.classList.remove('active');
          }
        }
      } else {
        state.fflagsMeta.active[key] = Number(numEl?.value ?? cb.dataset.fflagDefault ?? 0);
      }
    });
  });

  container.querySelectorAll('[data-fflag-num]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const key = inp.dataset.fflagNum;
      state.fflagsMeta.active[key] = Number(inp.value || 0);
    });
  });

  container.querySelector('#btn-fflags-reset')?.addEventListener('click', async () => {
    state.fflagsMeta.active = {};
    await invoke('fflags_write', { flags: {} });
    showToast({ kind: 'info', title: t('mixer.fflagsTitle'), message: t('mixer.resetFflags') });
    renderMixerTab(container);
  });

  container.querySelector('#btn-fflags-apply')?.addEventListener('click', async () => {
    try {
      let flags = { ...state.fflagsMeta.active };
      if (fflagViewMode === 'json') {
        const raw = container.querySelector('#fflags-json-editor')?.value || '{}';
        flags = JSON.parse(raw);
        state.fflagsMeta.active = flags;
      }
      await invoke('fflags_write', { flags });
      showToast({ kind: 'success', title: t('mixer.fflagsTitle'), message: `${Object.keys(flags).length} flags applied` });
      notify('mixer');
    } catch (err) {
      showToast({ kind: 'error', title: t('mixer.fflagsTitle'), message: err instanceof SyntaxError ? t('mixer.invalidJson') : String(err?.message || err) });
    }
  });
}
