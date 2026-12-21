/* Главная: живая статистика и статус серверов */
(function () {
  'use strict';

  // Карточка сервера для главной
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

  loadServers();
})();
