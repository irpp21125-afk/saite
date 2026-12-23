/* Игровой сервер: статус серверов и список игроков */
(function () {
  'use strict';

  async function loadServers() {
    const box = document.getElementById('servers-list');
    if (!box) return;
    try {
      const res = await fetch('/api/game/servers');
      const servers = await res.json();

      if (!servers.length) {
        box.innerHTML = `
          <div class="game-status">
            <span class="dot off"></span>
            <span class="name">Сервер не подключён</span>
            <span class="meta">Добавьте запись в таблицу game_servers</span>
          </div>`;
        return;
      }

      box.innerHTML = servers.map((s) => `
        <div class="game-status">
          <span class="dot ${s.is_online ? 'on' : 'off'}"></span>
          <span class="name">${escapeHtml(s.name)}</span>
          <span class="meta">${escapeHtml(String(s.host))}:${Number(s.port) || 0} · ${Number(s.online) || 0}/${Number(s.max_players) || 0} · ${escapeHtml(s.mode || '')}</span>
        </div>
      `).join('');
    } catch {
      box.innerHTML = `<div class="empty"><div class="big">❌</div><h3>Ошибка загрузки</h3></div>`;
    }
  }

  // Живой список игроков онлайн (из /api/game/online — UDP-опрос сервера)
  async function loadOnlinePlayers() {
    const box = document.getElementById('online-players-list');
    if (!box) return;
    try {
      const res = await fetch('/api/game/online');
      const data = await res.json();
      const players = Array.isArray(data.players) ? data.players : [];
      if (!players.length) {
        box.innerHTML = `<div class="empty"><div class="big">😴</div><h3>Сейчас в игре никого нет</h3>
          <p>Сервер RASEIU работает — заходите, и вы появитесь в этом списке.</p></div>`;
        return;
      }
      box.innerHTML = `<div class="online-tags">${players.map((nick) => `
        <span class="online-tag"><span class="dot on"></span>${escapeHtml(nick)}</span>`).join('')}
      </div>`;
    } catch {
      box.innerHTML = `<div class="empty"><div class="big">❌</div><h3>Ошибка загрузки</h3></div>`;
    }
  }

  async function loadGamePlayers() {
    const body = document.getElementById('game-players');
    if (!body) return;
    try {
      const res = await fetch('/api/game/players');
      const players = await res.json();

      if (!players.length) {
        body.innerHTML = `<tr><td colspan="6" style="text-align:center; color: var(--muted);">
          Пока нет данных — они появятся после подключения игрового сервера
        </td></tr>`;
        return;
      }

      body.innerHTML = players.slice(0, 50).map((p, i) => {
        const kills = Number(p.kills) || 0;
        const deaths = Number(p.deaths) || 0;
        const kd = deaths > 0 ? (kills / deaths).toFixed(2) : kills.toFixed(2);
        return `
          <tr>
            <td style="color:var(--muted);">${i + 1}</td>
            <td><strong class="nick">${escapeHtml(p.nickname)}</strong></td>
            <td style="color:var(--yellow); font-weight:700;">${Number(p.level) || 1}</td>
            <td>${(Number(p.hours_played) || 0).toFixed(1)}</td>
            <td class="hide-sm">${kd}</td>
            <td class="hide-sm">${escapeHtml(p.faction || '—')}</td>
          </tr>`;
      }).join('');
    } catch {
      body.innerHTML = `<tr><td colspan="6" style="text-align:center; color: var(--red);">Ошибка загрузки</td></tr>`;
    }
  }

  window.addEventListener('load', () => {
    loadServers();
    loadOnlinePlayers();
    loadGamePlayers();
    // Живой список онлайн обновляем каждые 30 секунд
    setInterval(() => {
      loadServers();
      loadOnlinePlayers();
    }, 30_000);
  });
})();
