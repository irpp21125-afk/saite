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
        const t = data.totals || {};
        set('stat-hours', formatNumber(t.hours));
        set('stat-money', formatNumber(t.money));
        set('stat-rub', formatNumber(t.rub));
        set('stat-maxlevel', t.maxLevel || 0);
        renderTopPlayers(data.top || []);
      })
      .catch(() => {});
  }

  // Полная таблица игроков из базы игрового сервера (MySQL accounts)
  async function loadGamePlayersAll() {
    const body = document.getElementById('game-all-body');
    if (!body) return;
    try {
      const res = await fetch('/api/game/players-all?limit=200');
      const players = await res.json();
      if (!Array.isArray(players) || !players.length) {
        body.innerHTML = `<tr><td colspan="6" style="color: var(--muted); text-align: center;">
          Данные появятся, когда игровой сервер передаст статистику
        </td></tr>`;
        return;
      }
      body.innerHTML = players.map((p, i) => {
        const money = new Intl.NumberFormat('ru-RU').format(Number(p.money) || 0);
        const last = p.lastLogin
          ? new Date(p.lastLogin).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' })
          : '—';
        return `
          <tr>
            <td style="color: var(--muted);">${i + 1}</td>
            <td><strong class="nick">${escapeHtml(p.nickname)}</strong></td>
            <td style="color: var(--yellow); font-weight: 700;">${Number(p.level) || 1}</td>
            <td>${(Number(p.hours) || 0).toFixed(1)}</td>
            <td class="hide-sm">${money} ₽</td>
            <td class="hide-sm">${p.online ? '<span class="status on">В игре</span>' : `<span style="color: var(--muted); font-size: 12.5px;">${last}</span>`}</td>
          </tr>`;
      }).join('');
    } catch {
      body.innerHTML = `<tr><td colspan="6" style="color: var(--red); text-align: center;">Ошибка загрузки</td></tr>`;
    }
  }

  // Карточка сервера
  function serverCard(s) {
    const online = Number(s.online) || 0;
    const max = Number(s.max_players) || 0;
    const isOnline = Number(s.is_online) === 1;
    const statusClass = isOnline ? 'on' : 'off';
    const statusText = isOnline ? 'Онлайн' : 'Недоступен';
    return `
      <div class="card server-card">
        <div class="server-top">
          <h3>${escapeHtml(s.name)}</h3>
          <span class="status ${statusClass}">${statusText}</span>
        </div>
        <div class="server-ip">IP: ${escapeHtml(String(s.host))}:${Number(s.port) || 0}</div>
        <div class="server-meta">
          <span>Онлайн: ${online} / ${max}</span>
          <span>Режим: ${escapeHtml(s.mode || '—')}</span>
        </div>
      </div>`;
  }

  async function loadServers() {
    const grid = document.getElementById('servers-grid');
    if (!grid) return;
    try {
      const res = await fetch('/api/game/servers');
      const servers = await res.json();
      if (!servers.length) return;
      grid.innerHTML = servers.map(serverCard).join('');
    } catch {
      /* оставляем статичную карточку */
    }
  }

  // Топ игроков в игре (данные с игрового сервера)
  function renderTopPlayers(top) {
    const body = document.getElementById('top-players-body');
    if (!body) return;
    if (!top.length) {
      body.innerHTML = `<tr><td colspan="6" style="color: var(--muted); text-align: center;">
        Данные появятся, когда игровой сервер передаст статистику
      </td></tr>`;
      return;
    }
    body.innerHTML = top.map((p, i) => {
      const kills = Number(p.kills) || 0;
      const deaths = Number(p.deaths) || 0;
      const kd = deaths > 0 ? (kills / deaths).toFixed(2) : kills.toFixed(2);
      return `
        <tr>
          <td style="color: var(--muted);">${i + 1}</td>
          <td><strong class="nick">${escapeHtml(p.nickname)}</strong></td>
          <td style="color: var(--yellow); font-weight: 700;">${Number(p.level) || 1}</td>
          <td>${(Number(p.hours) || 0).toFixed(1)}</td>
          <td class="hide-sm">${kd}</td>
          <td class="hide-sm">${escapeHtml(p.faction || '—')}</td>
        </tr>`;
    }).join('');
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
  loadServers();
  loadGamePlayersAll();
  // Ждём, пока common.js загрузит currentUser
  setTimeout(loadPlayers, 400);
  window.addEventListener('load', () => setTimeout(loadPlayers, 800));
})();
