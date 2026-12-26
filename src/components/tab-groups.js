// Tab 2: Account Groups (Nhóm)

import { invoke } from '../api.js';
import { icon, arcaneRingSvg } from '../icons.js';
import { t } from '../i18n.js';
import { state, notify, getInstance, escapeHtml } from '../state.js';
import { showToast } from '../motion.js';
import { openGroupModal, openConfirm } from './modals.js';

export function renderGroupsTab(container) {
  if (!container) return;

  const accMap = new Map(state.accounts.map((a) => [a.id, a]));

  const cardsHtml = state.groups
    .map((g, idx) => {
      const members = (g.accountIds || []).map((id) => accMap.get(id)).filter(Boolean);
      const running = members.filter((m) => getInstance(m.id)).length;
      const target = g.serverLink ? 'VIP / Share Link' : g.placeId ? `Place ${g.placeId}` : t('accounts.noTarget');

      return `
        <article class="glass-card group-card stagger-item" style="--grp-color:${escapeHtml(g.color || '#67B8FF')};--stagger-delay:${Math.min(idx * 28, 280)}ms;">
          <div class="group-accent-top"></div>
          <div class="group-head">
            <div>
              <h3 class="group-title">
                <span class="group-dot"></span>
                <span>${escapeHtml(g.name)}</span>
              </h3>
              <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap;">
                <span class="badge">${escapeHtml(t('groups.accountsCount', { count: members.length }))}</span>
                ${running ? `<span class="badge badge-running">${escapeHtml(t('groups.runningInGroup', { count: running }))}</span>` : ''}
                <span class="badge mono">${escapeHtml(t('groups.staggerLabel', { ms: g.staggerMs || 3000 }))}</span>
              </div>
            </div>
            <div style="display:flex;gap:4px;">
              <button type="button" class="btn btn-icon-sm btn-ghost" data-grp-edit="${escapeHtml(g.id)}" title="${escapeHtml(t('groups.editGroup'))}" aria-label="${escapeHtml(t('groups.editGroup'))}">
                ${icon('edit', 14)}
              </button>
              <button type="button" class="btn btn-icon-sm btn-ghost" data-grp-del="${escapeHtml(g.id)}" title="${escapeHtml(t('groups.deleteGroup'))}" aria-label="${escapeHtml(t('groups.deleteGroup'))}">
                ${icon('trash', 14)}
              </button>
            </div>
          </div>

          <div class="acc-target-pill">
            ${icon(g.serverLink ? 'link' : 'globe', 12)}
            <span>${escapeHtml(target)}</span>
          </div>

          <div class="group-members">
            ${members
              .map((m) => {
                const isLive = Boolean(getInstance(m.id));
                return `<span class="member-chip ${isLive ? 'live' : ''}">
                  ${m.avatarUrl ? `<img src="${escapeHtml(m.avatarUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none';this.nextElementSibling?.classList.remove('hidden');" /><span class="status-dot hidden" style="margin-left:4px;"></span>` : `<span class="status-dot" style="margin-left:4px;"></span>`}
                  <span>${escapeHtml(m.username)}</span>
                </span>`;
              })
              .join('')}
          </div>

          <div class="group-actions">
            <button type="button" class="btn btn-sm btn-primary" style="flex:1;" data-grp-launch="${escapeHtml(g.id)}" ${members.length ? '' : 'disabled'}>
              ${icon('play', 13)} <span>${escapeHtml(t('groups.launchGroup'))}</span>
            </button>
            <button type="button" class="btn btn-sm btn-danger" data-grp-stop="${escapeHtml(g.id)}" ${running ? '' : 'disabled'}>
              ${icon('stop', 13)} <span>${escapeHtml(t('groups.stopGroup'))}</span>
            </button>
          </div>
        </article>
      `;
    })
    .join('');

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-wrap">
        <h1 class="page-title">${escapeHtml(t('groups.title'))}</h1>
        <p class="page-subtitle">${escapeHtml(t('groups.subtitle'))}</p>
      </div>
      <button type="button" class="btn btn-primary btn-sm" id="btn-create-group">
        ${icon('plus', 15)} <span>${escapeHtml(t('groups.createBtn'))}</span>
      </button>
    </div>

    ${
      state.groups.length
        ? `<div class="groups-grid">${cardsHtml}</div>`
        : `<div class="glass-card empty-state">
             <div class="arcane-watermark">${arcaneRingSvg(210)}</div>
             <div style="color:var(--gold);">${icon('layers', 30)}</div>
             <h3>${escapeHtml(t('groups.emptyTitle'))}</h3>
             <p>${escapeHtml(t('groups.emptyDesc'))}</p>
             <button type="button" class="btn btn-primary btn-sm" id="btn-create-group-empty">
               ${icon('plus', 15)} <span>${escapeHtml(t('groups.createBtn'))}</span>
             </button>
           </div>`
    }
  `;

  container.querySelector('#btn-create-group')?.addEventListener('click', () => openGroupModal(null));
  container.querySelector('#btn-create-group-empty')?.addEventListener('click', () => openGroupModal(null));

  container.querySelectorAll('[data-grp-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const g = state.groups.find((x) => x.id === btn.dataset.grpEdit);
      if (g) openGroupModal(g);
    });
  });

  container.querySelectorAll('[data-grp-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const g = state.groups.find((x) => x.id === btn.dataset.grpDel);
      if (!g) return;
      openConfirm({
        title: t('groups.deleteGroup'),
        message: `${g.name}`,
        onConfirm: async () => {
          state.groups = await invoke('groups_remove', { id: g.id });
          notify('groups');
        },
      });
    });
  });

  container.querySelectorAll('[data-grp-launch]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const res = await invoke('groups_launch', { id: btn.dataset.grpLaunch });
        showToast({ kind: 'success', title: t('groups.launchGroup'), message: `${res.launched} launched` });
      } catch (err) {
        showToast({ kind: 'error', title: t('groups.launchGroup'), message: String(err?.message || err) });
      } finally {
        btn.disabled = false;
      }
    });
  });

  container.querySelectorAll('[data-grp-stop]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const res = await invoke('groups_stop', { id: btn.dataset.grpStop });
      showToast({ kind: 'warning', title: t('groups.stopGroup'), message: `${res.stopped} stopped` });
    });
  });
}
