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

  // Промо-акции на главной (из /api/home, запасной вариант — статичные карточки)
  function promoCard(p) {
    const accent = ['blue', 'gold', 'violet', 'green'].includes(p.accent) ? p.accent : 'blue';
    return `
      <div class="card promo-card promo-${accent}">
        ${p.badge ? `<div class="promo-badge">${escapeHtml(p.badge)}</div>` : ''}
        <h3>${escapeHtml(p.title || 'Акция')}</h3>
        <p>${escapeHtml(p.description || '')}</p>
        ${p.price ? `<div class="promo-price">${escapeHtml(p.price)}</div>` : ''}
      </div>`;
  }

  const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

  function newsCard(n) {
    const d = n.createdAt ? new Date(n.createdAt) : new Date();
    const day = String(d.getDate()).padStart(2, '0');
    const mon = MONTHS_SHORT[d.getMonth()] || '';
    return `
      <div class="card news-card">
        <div class="news-date">
          <b>${day}</b>
          <span>${mon}</span>
        </div>
        <div>
          <h3>${escapeHtml(n.title || '')}</h3>
          <p>${escapeHtml(String(n.body || '').slice(0, 160))}</p>
        </div>
      </div>`;
  }

  async function loadHome() {
    try {
      const res = await fetch('/api/home');
      if (!res.ok) return;
      const data = await res.json();
      const promoGrid = document.getElementById('promo-grid');
      if (promoGrid && Array.isArray(data.promos) && data.promos.length) {
        promoGrid.innerHTML = data.promos.slice(0, 8).map(promoCard).join('');
      }
      const newsGrid = document.getElementById('news-grid');
      if (newsGrid && Array.isArray(data.news) && data.news.length) {
        newsGrid.innerHTML = data.news.slice(0, 4).map(newsCard).join('');
      }
    } catch {
      /* оставляем статичные карточки */
    }
  }

  async function loadStats() {
    try {
      const r = await fetch('/api/stats');
      if (!r.ok) return;
      const data = await r.json();
      const set = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.textContent = value;
      };
      set('stat-online', data.online);
      set('stat-registered', data.registered);
      set('stat-peak', data.peak);
      set('stat-servers', `${data.serversOnline}/${data.serversTotal}`);
      if (data.totals) set('stat-hours', formatNumber(data.totals.hours));
    } catch {
      /* статистика останется нулевой — не страшно */
    }
  }

  loadServers();
  loadHome();
  loadStats();
  // Обновляем онлайн и статистику сама собой
  setInterval(loadStats, 60_000);
  setInterval(loadServers, 30_000);
})();
