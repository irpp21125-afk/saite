/* Статистика: общие показатели и управление должностями */
(function () {
  'use strict';

  let allUsers = [];

  function rankClass(level) {
    if (level >= 95) return 'rank-staff-top';
    if (level >= 50) return 'rank-staff';
    if (level > 0) return 'rank-staff-low';
    return '';
  }

  function loadStats() {
    fetch('/api/stats')
      .then((r) => r.json())
      .then((data) => {
        const set = (id, value) => {
          const el = document.getElementById(id);
          if (el) el.textContent = value;
        };
        set('stat-online', data.online);
        set('stat-registered', data.registered);
        set('stat-peak', data.peak);
        set('stat-servers', `${data.serversOnline}/${data.serversTotal}`);
      })
      .catch(() => {});
  }

  async function loadPlayers() {
    const playersBody = document.getElementById('players-body');
    const manageBody = document.getElementById('manage-body');
    if (!playersBody || !manageBody) return;

    try {
      const res = await fetch('/api/users');
      allUsers = await res.json();

      if (!allUsers.length) {
        playersBody.innerHTML = `<tr><td colspan="4" style="text-align:center; color: var(--muted);">Пока нет зарегистрированных игроков</td></tr>`;
        manageBody.innerHTML = `<tr><td colspan="4" style="text-align:center; color: var(--muted);">Некого назначать</td></tr>`;
        return;
      }

      // Публичная таблица
      playersBody.innerHTML = allUsers.map((u, i) => `
        <tr>
          <td style="color: var(--muted);">${i + 1}</td>
          <td><strong>${escapeHtml(u.username)}</strong></td>
          <td><span class="rank-badge ${rankClass(Number(u.rankLevel))}">${escapeHtml(u.rank)}</span></td>
          <td style="color: var(--yellow); font-weight: 700;">${Number(u.rankLevel) || 0}</td>
        </tr>
      `).join('');

      // Панель управления — только от уровня 95
      const canManage = currentUser && currentUser.rankLevel >= 95;
      if (!canManage) {
        manageBody.innerHTML = `<tr><td colspan="4" style="text-align:center; color: var(--muted);">
          ${currentUser ? 'Недостаточно прав (нужен уровень 95+)' : 'Войдите в аккаунт, чтобы управлять должностями'}
        </td></tr>`;
        return;
      }

      manageBody.innerHTML = allUsers.map((u, i) => {
        // Можно назначать только ранги не выше своего
        const allowed = RANKS.filter((r) => r.level <= currentUser.rankLevel);
        return `
        <tr>
          <td style="color: var(--muted);">${i + 1}</td>
          <td><strong>${escapeHtml(u.username)}</strong></td>
          <td>${escapeHtml(u.rank)}</td>
          <td>
            <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
              <select id="sel-${Number(u.id)}" class="rank-select" style="min-width:180px; padding:7px 10px;">
                ${allowed.map((r) => `<option value="${Number(r.level)}" ${r.level === u.rankLevel ? 'selected' : ''}>${Number(r.level)} — ${escapeHtml(r.name)}</option>`).join('')}
              </select>
              <button class="btn btn-sm btn-primary" data-action="apply-rank" data-user-id="${Number(u.id)}">OK</button>
            </div>
          </td>
        </tr>
      `}).join('');
    } catch {
      playersBody.innerHTML = `<tr><td colspan="4" style="text-align:center; color: var(--red);">Ошибка загрузки</td></tr>`;
    }
  }

  async function applyRank(userId) {
    const sel = document.getElementById(`sel-${Number(userId)}`);
    if (!sel) return;
    try {
      const res = await fetch('/api/set-user-rank', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: Number(userId), level: Number(sel.value) }),
      });
      const data = await res.json();
      if (res.ok) {
        await loadPlayers();
      } else {
        alert(data.error || 'Ошибка');
      }
    } catch {
      alert('Сервер недоступен');
    }
  }

  // Делегирование кликов вместо inline onclick (требование строгого CSP)
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action="apply-rank"]');
    if (!btn) return;
    applyRank(Number(btn.dataset.userId));
  });

  loadStats();
  // Ждём, пока common.js загрузит currentUser
  setTimeout(loadPlayers, 400);
  window.addEventListener('load', () => setTimeout(loadPlayers, 800));
})();
