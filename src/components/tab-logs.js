// Tab 7: Activity Logs (Nhật ký)
// Filter pills (All / Errors / Launches), Ctrl+F inline search, Copy, Clear, Auto-scroll

import { invoke } from '../api.js';
import { icon } from '../icons.js';
import { t } from '../i18n.js';
import { state, escapeHtml } from '../state.js';
import { showToast } from '../motion.js';

function matchesLog(entry) {
  if (state.logsFilter === 'error') {
    if (entry.category !== 'ERR' && entry.level !== 'error') return false;
  } else if (state.logsFilter === 'launch') {
    if (entry.category !== 'LAUNCH' && entry.category !== 'NATIVE') return false;
  }
  const q = state.logsSearch.trim().toLowerCase();
  if (!q) return true;
  return (
    (entry.message || '').toLowerCase().includes(q) ||
    (entry.category || '').toLowerCase().includes(q) ||
    (entry.meta || '').toLowerCase().includes(q) ||
    (entry.timestamp || '').includes(q)
  );
}

function renderLogLine(entry) {
  const cat = escapeHtml(entry.category || 'SYSTEM');
  return `
    <div class="log-line selectable">
      <span class="log-ts">${escapeHtml(entry.timestamp || '')}</span>
      <span class="log-cat cat-${cat}">${cat}</span>
      <span class="log-msg">${escapeHtml(entry.message || '')}${entry.meta ? `<span class="log-meta">${escapeHtml(entry.meta)}</span>` : ''}</span>
    </div>
  `;
}

export function renderLogsTab(container) {
  if (!container) return;
  const filtered = state.logs.filter(matchesLog);

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-wrap">
        <h1 class="page-title">
          <span>${escapeHtml(t('logs.title'))}</span>
          <span class="count-pill" id="logs-count-pill">${escapeHtml(t('logs.entriesCount', { count: filtered.length }))}</span>
        </h1>
        <p class="page-subtitle">${escapeHtml(t('logs.subtitle'))}</p>
      </div>
    </div>

    <div class="glass-card logs-shell">
      <div class="logs-toolbar">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <div class="segmented">
            <button type="button" class="seg-btn ${state.logsFilter === 'all' ? 'active' : ''}" data-log-filter="all">${escapeHtml(t('logs.filterAll'))}</button>
            <button type="button" class="seg-btn ${state.logsFilter === 'error' ? 'active' : ''}" data-log-filter="error">${escapeHtml(t('logs.filterErrors'))}</button>
            <button type="button" class="seg-btn ${state.logsFilter === 'launch' ? 'active' : ''}" data-log-filter="launch">${escapeHtml(t('logs.filterLaunch'))}</button>
          </div>
          <div class="input-with-icon" style="width:240px;">
            ${icon('search', 14)}
            <input id="logs-search-input" class="input" style="height:32px;" value="${escapeHtml(state.logsSearch)}" placeholder="${escapeHtml(t('logs.searchPlaceholder'))}" />
          </div>
        </div>

        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--text-secondary);cursor:pointer;">
            <span>${escapeHtml(t('logs.autoScroll'))}</span>
            <span class="lb-switch" style="transform:scale(0.84);">
              <input type="checkbox" id="logs-autoscroll" ${state.logsAutoScroll ? 'checked' : ''} />
              <span class="lb-switch-track"><span class="lb-switch-thumb"></span></span>
            </span>
          </label>
          <button type="button" class="btn btn-xs" id="btn-logs-copy">${icon('copy', 13)} ${escapeHtml(t('logs.copyBtn'))}</button>
          <button type="button" class="btn btn-xs btn-danger" id="btn-logs-clear">${icon('trash', 13)} ${escapeHtml(t('logs.clearBtn'))}</button>
        </div>
      </div>

      <div class="logs-stream" id="logs-stream">
        ${
          filtered.length
            ? filtered.map(renderLogLine).join('')
            : `<div style="padding:28px;text-align:center;color:var(--text-muted);">${escapeHtml(t('logs.empty'))}</div>`
        }
      </div>
    </div>
  `;

  const stream = container.querySelector('#logs-stream');
  if (stream && state.logsAutoScroll) {
    stream.scrollTop = stream.scrollHeight;
  }

  container.querySelectorAll('[data-log-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.logsFilter = btn.dataset.logFilter;
      renderLogsTab(container);
    });
  });

  const searchEl = container.querySelector('#logs-search-input');
  searchEl?.addEventListener('input', () => {
    const pos = searchEl.selectionStart;
    state.logsSearch = searchEl.value;
    renderLogsTab(container);
    const next = container.querySelector('#logs-search-input');
    if (next) {
      next.focus();
      next.setSelectionRange(pos, pos);
    }
  });

  container.querySelector('#logs-autoscroll')?.addEventListener('change', (e) => {
    state.logsAutoScroll = e.target.checked;
  });

  container.querySelector('#btn-logs-copy')?.addEventListener('click', async () => {
    const lines = state.logs
      .filter(matchesLog)
      .map((l) => `[${l.timestamp}] [${l.category}] ${l.message}${l.meta ? ' | ' + l.meta : ''}`)
      .join('\n');
    await navigator.clipboard?.writeText(lines);
    showToast({ kind: 'info', title: t('common.copied'), message: t('logs.entriesCount', { count: state.logs.filter(matchesLog).length }) });
  });

  container.querySelector('#btn-logs-clear')?.addEventListener('click', async () => {
    await invoke('logs_clear');
    state.logs = [];
    renderLogsTab(container);
  });
}

export function appendLogEntryDom(entry) {
  if (!matchesLog(entry)) return;
  const stream = document.getElementById('logs-stream');
  if (!stream) return;
  // Remove empty message placeholder if present
  if (!stream.querySelector('.log-line')) stream.innerHTML = '';
  stream.insertAdjacentHTML('beforeend', renderLogLine(entry));
  while (stream.children.length > 500) stream.firstElementChild?.remove();
  if (state.logsAutoScroll) stream.scrollTop = stream.scrollHeight;

  const pill = document.getElementById('logs-count-pill');
  if (pill) pill.textContent = t('logs.entriesCount', { count: state.logs.filter(matchesLog).length });
}
