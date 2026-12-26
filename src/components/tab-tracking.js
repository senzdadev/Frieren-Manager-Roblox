// Tab 5: Tracking & Discord Webhook (Theo dõi)

import { invoke } from '../api.js';
import { icon, arcaneRingSvg } from '../icons.js';
import { t } from '../i18n.js';
import { state, notify, getInstance, normalizeCropRegion, escapeHtml } from '../state.js';
import { showToast, syncAllSliders, syncSliderFill } from '../motion.js';
import { openCropModal } from './modals.js';

export function renderTrackingTab(container) {
  if (!container) return;
  const s = state.settings;

  const rowsHtml = state.accounts.length
    ? state.accounts
        .map((acc) => {
          const inst = getInstance(acc.id);
          const crop = normalizeCropRegion(acc.cropRegion);
          const cropLabel = crop
            ? t('tracking.cropCustom', { w: Math.round(crop.width * 100), h: Math.round(crop.height * 100) })
            : t('tracking.cropFull');
          const initials = (acc.displayName || acc.username || '?').slice(0, 2).toUpperCase();

          return `
            <div class="track-row">
              <div style="display:flex;align-items:center;gap:10px;min-width:170px;flex:1;">
                <div class="acc-avatar-wrap" style="width:36px;height:36px;border-radius:10px;">
                  ${acc.avatarUrl ? `<img src="${escapeHtml(acc.avatarUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none';this.nextElementSibling?.classList.remove('hidden');" /><span class="hidden">${escapeHtml(initials)}</span>` : `<span>${escapeHtml(initials)}</span>`}
                </div>
                <div style="min-width:0;">
                  <div style="font-weight:600;font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(acc.username)}</div>
                  <div style="display:flex;align-items:center;gap:6px;margin-top:2px;flex-wrap:wrap;">
                    <span class="badge ${inst ? 'badge-running' : ''}">${escapeHtml(inst ? t('accounts.statusRunning') : t('accounts.statusIdle'))}</span>
                    <span class="badge badge-accent">${icon('crop', 11)} ${escapeHtml(cropLabel)}</span>
                  </div>
                </div>
              </div>

              <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                <label style="display:inline-flex;align-items:center;gap:7px;font-size:12px;color:var(--text-secondary);cursor:pointer;">
                  <span>${escapeHtml(t('tracking.autoToggle'))}</span>
                  <span class="lb-switch" style="transform:scale(0.86);">
                    <input type="checkbox" data-track-auto="${escapeHtml(acc.id)}" ${acc.trackAuto ? 'checked' : ''} />
                    <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
                  </span>
                </label>

                <button type="button" class="btn btn-xs" data-track-crop="${escapeHtml(acc.id)}">
                  ${icon('crop', 13)} <span>${escapeHtml(t('tracking.cropBtn'))}</span>
                </button>

                <button type="button" class="btn btn-xs btn-primary" data-track-send="${escapeHtml(acc.id)}">
                  ${icon('camera', 13)} <span>${escapeHtml(t('tracking.captureBtn'))}</span>
                </button>
              </div>
            </div>
          `;
        })
        .join('')
    : `<div class="empty-state" style="padding:36px 16px;">
         <div class="arcane-watermark">${arcaneRingSvg(150)}</div>
         <p>${escapeHtml(t('groups.noAccountsToAdd'))}</p>
       </div>`;

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-wrap">
        <h1 class="page-title">${escapeHtml(t('tracking.title'))}</h1>
        <p class="page-subtitle">${escapeHtml(t('tracking.subtitle'))}</p>
      </div>
    </div>

    <div class="tracking-layout">
      <!-- Left Panel: Discord Webhook Configuration -->
      <section class="glass-card mixer-card stagger-item" style="--stagger-delay:0ms;">
        <div class="mixer-card-title">${icon('send', 17)} <span>${escapeHtml(t('tracking.webhookCard'))}</span></div>

        <div class="form-group">
          <label class="form-label" for="track-webhook-url">${escapeHtml(t('tracking.webhookUrl'))}</label>
          <input id="track-webhook-url" type="url" class="input mono" value="${escapeHtml(s.webhookUrl || '')}" placeholder="${escapeHtml(t('tracking.webhookPlaceholder'))}" />
        </div>

        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm btn-soft" style="flex:1;" id="btn-test-webhook">
            ${icon('radar', 14)} <span>${escapeHtml(t('tracking.testWebhook'))}</span>
          </button>
          <button type="button" class="btn btn-sm btn-primary" id="btn-save-webhook">
            ${icon('check', 14)} <span>${escapeHtml(t('tracking.saveWebhook'))}</span>
          </button>
        </div>

        <div class="slider-row" style="margin-top:6px;">
          <div class="slider-labels">
            <span class="form-label">${escapeHtml(t('tracking.intervalLabel'))}</span>
            <span class="mono" id="track-interval-val">${escapeHtml(t('tracking.intervalUnit', { min: s.trackingIntervalMin }))}</span>
          </div>
          <input id="track-interval-slider" type="range" class="lb-slider" min="1" max="60" step="1" value="${s.trackingIntervalMin}" />
        </div>

        <p style="margin:0;font-size:12px;color:var(--text-secondary);line-height:1.5;">${escapeHtml(t('tracking.intervalHint'))}</p>
      </section>

      <!-- Right Panel: Per-Account Tracking Rows -->
      <section class="glass-card mixer-card stagger-item" style="--stagger-delay:45ms;">
        <div class="mixer-card-head">
          <div class="mixer-card-title">${icon('camera', 17)} <span>${escapeHtml(t('tracking.accountsCard'))}</span></div>
          <span class="badge badge-accent">${state.accounts.filter((a) => a.trackAuto).length} / ${state.accounts.length} Auto</span>
        </div>
        <div class="track-rows">${rowsHtml}</div>
      </section>
    </div>
  `;

  syncAllSliders(container);

  const urlInput = container.querySelector('#track-webhook-url');
  const intervalSlider = container.querySelector('#track-interval-slider');
  const intervalVal = container.querySelector('#track-interval-val');

  container.querySelector('#btn-save-webhook')?.addEventListener('click', async () => {
    const webhookUrl = urlInput.value.trim();
    state.settings = await invoke('settings_save', { patch: { webhookUrl } });
    showToast({ kind: 'success', title: t('tracking.webhookCard'), message: t('common.save') });
  });

  container.querySelector('#btn-test-webhook')?.addEventListener('click', async (e) => {
    const url = urlInput.value.trim();
    if (!url) return showToast({ kind: 'warning', title: t('tracking.testWebhook'), message: t('tracking.webhookMissing') });
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await invoke('tracking_test_webhook', { url });
      showToast({ kind: res.ok ? 'success' : 'error', title: t('tracking.testWebhook'), message: res.message || '' });
    } catch (err) {
      showToast({ kind: 'error', title: t('tracking.testWebhook'), message: String(err?.message || err) });
    } finally {
      btn.disabled = false;
    }
  });

  intervalSlider?.addEventListener('input', () => {
    syncSliderFill(intervalSlider);
    intervalVal.textContent = t('tracking.intervalUnit', { min: intervalSlider.value });
  });
  intervalSlider?.addEventListener('change', async () => {
    state.settings = await invoke('settings_save', { patch: { trackingIntervalMin: Number(intervalSlider.value) } });
  });

  container.querySelectorAll('[data-track-auto]').forEach((cb) => {
    cb.addEventListener('change', async () => {
      const id = cb.dataset.trackAuto;
      const updated = await invoke('accounts_update', { id, patch: { trackAuto: cb.checked } });
      state.accounts = state.accounts.map((a) => (a.id === updated.id ? updated : a));
      notify('accounts');
    });
  });

  container.querySelectorAll('[data-track-crop]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const acc = state.accounts.find((a) => a.id === btn.dataset.trackCrop);
      if (acc) openCropModal(acc);
    });
  });

  container.querySelectorAll('[data-track-send]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const webhookUrl = urlInput.value.trim() || state.settings.webhookUrl;
      if (!webhookUrl) return showToast({ kind: 'warning', title: t('tracking.captureBtn'), message: t('tracking.webhookMissing') });
      const acc = state.accounts.find((a) => a.id === btn.dataset.trackSend);
      if (!acc) return;
      btn.disabled = true;
      try {
        const res = await invoke('tracking_capture_and_send', {
          accountId: acc.id,
          webhookUrl,
          cropRegion: normalizeCropRegion(acc.cropRegion),
        });
        showToast({ kind: res.ok ? 'success' : 'error', title: acc.username, message: res.message || '' });
      } catch (err) {
        showToast({ kind: 'error', title: acc.username, message: String(err?.message || err) });
      } finally {
        btn.disabled = false;
      }
    });
  });
}
