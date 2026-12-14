/* Главная: загрузка чистой статистики (без пользовательских данных) */
(function () {
  'use strict';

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
})();
