/* Админ-панель: управление привилегиями (от уровня 95) */
(function () {
  'use strict';

  const PRIVILEGE_MIN_LEVEL = 95;

  async function loadAdminPanel() {
    const container = document.getElementById('admin-content');
    if (!container) return;

    if (!currentUser) {
      window.location.replace('/login?redirect=/admin');
      return;
    }

    if (currentUser.rankLevel < PRIVILEGE_MIN_LEVEL) {
      container.innerHTML = `
        <div class="empty">
          <div class="big">🔒</div>
          <h3>Доступ запрещён</h3>
          <p>Управление привилегиями доступно от Руководителя (уровень 95) и выше.</p>
        </div>
      `;
      return;
    }

    try {
      const [usersRes, ranksRes] = await Promise.all([
        fetch('/api/users'),
        fetch('/api/ranks-list'),
      ]);

      const users = await usersRes.json();
      const ranks = await ranksRes.json();

      // Можно назначать только ранги не выше своего
      const allowedRanks = ranks.filter((r) => r.level < currentUser.rankLevel);

      container.innerHTML = `
        <!-- Блок списка игроков -->
        <div class="panel">
          <h3>📋 Список игроков</h3>
          <table class="table">
            <thead>
              <tr>
                <th style="width:60px;">ID</th>
                <th>Никнейм</th>
                <th>Текущая должность</th>
                <th style="width:90px;">Уровень</th>
              </tr>
            </thead>
            <tbody>
              ${users.map((u) => `
                <tr>
                  <td style="color: var(--muted);">${Number(u.id) || 0}</td>
                  <td><strong>${escapeHtml(u.username)}</strong></td>
                  <td>${escapeHtml(u.rank)}</td>
                  <td style="color: var(--yellow); font-weight: 700;">${Number(u.rankLevel) || 0}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>

        <!-- Блок управления привилегиями -->
        <div class="panel" style="margin-top: 18px;">
          <h3>🛡️ Управление привилегиями</h3>
          <p style="color: var(--muted); font-size: 13.5px; margin-bottom: 16px;">
            Выберите игрока и назначьте ему должность. Нельзя выдать ранг равный или выше собственного.
          </p>

          <div style="display: flex; gap: 12px; align-items: flex-end; flex-wrap: wrap;">
            <div class="field" style="flex: 1; min-width: 200px; margin-bottom: 0;">
              <label for="priv-user">Игрок</label>
              <select id="priv-user" class="rank-select" style="width: 100%;">
                ${users.map((u) => `<option value="${Number(u.id)}">${escapeHtml(u.username)} — ${escapeHtml(u.rank)}</option>`).join('')}
              </select>
            </div>

            <div class="field" style="flex: 1; min-width: 220px; margin-bottom: 0;">
              <label for="priv-rank">Должность</label>
              <select id="priv-rank" class="rank-select" style="width: 100%;">
                ${allowedRanks.map((r) => `<option value="${Number(r.level)}">${Number(r.level)} — ${escapeHtml(r.name)}</option>`).join('')}
              </select>
            </div>

            <button class="btn btn-primary" id="priv-assign">Выдать</button>
          </div>

          <div id="priv-msg" style="font-size: 13px; margin-top: 12px;"></div>
        </div>
      `;
    } catch (err) {
      container.innerHTML = `
        <div class="empty">
          <div class="big">❌</div>
          <h3>Ошибка загрузки</h3>
          <p>${escapeHtml(err.message)}</p>
        </div>
      `;
    }
  }

  async function assignPrivilege() {
    const msg = document.getElementById('priv-msg');
    const userId = Number(document.getElementById('priv-user').value);
    const level = Number(document.getElementById('priv-rank').value);

    if (!userId || !level) {
      msg.textContent = 'Выберите игрока и должность';
      msg.style.color = 'var(--red)';
      return;
    }

    msg.textContent = 'Сохранение...';
    msg.style.color = 'var(--muted)';

    try {
      const res = await fetch('/api/set-user-rank', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, level }),
      });

      const data = await res.json();

      if (res.ok) {
        msg.textContent = `Готово: назначено «${escapeHtml(data.rank)}»`;
        msg.style.color = 'var(--green)';
        setTimeout(loadAdminPanel, 800);
      } else {
        msg.textContent = data.error || 'Ошибка';
        msg.style.color = 'var(--red)';
      }
    } catch {
      msg.textContent = 'Сервер недоступен';
      msg.style.color = 'var(--red)';
    }
  }

  // Делегирование кликов вместо inline onclick (требование строгого CSP)
  document.addEventListener('click', (e) => {
    if (e.target.closest('#priv-assign')) assignPrivilege();
  });

  document.addEventListener('DOMContentLoaded', () => {
    setTimeout(loadAdminPanel, 500);
  });
})();
