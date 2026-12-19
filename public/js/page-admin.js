/* Админ-панель: управление привилегиями (от уровня 95) и выдача услуг */
(function () {
  "use strict";

  const PRIVILEGE_MIN_LEVEL = 95;
  // Если сервер не вернул список типов — берём встроенный
  const DEFAULT_SERVICE_TYPES = [
    { id: "vip", name: "VIP", description: "Базовая VIP-услуга" },
    { id: "goldvip", name: "GoldVIP", description: "Расширенная VIP-услуга" },
    {
      id: "premiumvip",
      name: "PremiumVIP+",
      description: "Максимальная VIP-услуга",
    },
  ];

  let servicesData = {
    grants: [],
    sync: { gameServerConfigured: false, pending: 0, lastSyncedAt: null },
  };
  let serviceTypes = DEFAULT_SERVICE_TYPES;

  async function loadAdminPanel() {
    const container = document.getElementById("admin-content");
    if (!container) return;

    if (!currentUser) {
      window.location.replace("/login?redirect=/admin");
      return;
    }

    if (currentUser.rankLevel < PRIVILEGE_MIN_LEVEL) {
      container.innerHTML = `
        <div class="empty">
          <div class="big">🔒</div>
          <h3>Доступ запрещён</h3>
          <p>Управление привилегиями и выдача услуг доступны от Руководителя (уровень 95) и выше.</p>
        </div>
      `;
      return;
    }

    try {
      const [usersRes, ranksRes, typesRes, servicesRes] = await Promise.all([
        fetch("/api/users"),
        fetch("/api/ranks-list"),
        fetch("/api/services/types"),
        fetch("/api/admin/services"),
      ]);

      const users = await usersRes.json();
      const ranks = await ranksRes.json();
      if (typesRes.ok) {
        const t = await typesRes.json();
        if (Array.isArray(t) && t.length) serviceTypes = t;
      }
      if (servicesRes.ok) servicesData = await servicesRes.json();

      // Можно назначать только ранги не выше своего
      const allowedRanks = ranks.filter((r) => r.level < currentUser.rankLevel);
      const userOptions = users
        .map(
          (u) =>
            `<option value="${Number(u.id)}">${escapeHtml(u.username)} — ${escapeHtml(u.rank)}</option>`,
        )
        .join("");
      const serviceOptions = serviceTypes
        .map(
          (s) =>
            `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`,
        )
        .join("");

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
              ${users
                .map(
                  (u) => `
                <tr>
                  <td style="color: var(--muted);">${Number(u.id) || 0}</td>
                  <td><strong>${escapeHtml(u.username)}</strong></td>
                  <td>${escapeHtml(u.rank)}</td>
                  <td style="color: var(--yellow); font-weight: 700;">${Number(u.rankLevel) || 0}</td>
                </tr>
              `,
                )
                .join("")}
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
                ${userOptions}
              </select>
            </div>

            <div class="field" style="flex: 1; min-width: 220px; margin-bottom: 0;">
              <label for="priv-rank">Должность</label>
              <select id="priv-rank" class="rank-select" style="width: 100%;">
                ${allowedRanks.map((r) => `<option value="${Number(r.level)}">${Number(r.level)} — ${escapeHtml(r.name)}</option>`).join("")}
              </select>
            </div>

            <button class="btn btn-primary" id="priv-assign">Выдать</button>
          </div>

          <div id="priv-msg" style="font-size: 13px; margin-top: 12px;"></div>
        </div>

        <!-- Блок выдачи услуг (VIP / GoldVIP / PremiumVIP+) -->
        <div class="panel" style="margin-top: 18px;">
          <h3>🎖️ Выдача услуг</h3>
          <p style="color: var(--muted); font-size: 13.5px; margin-bottom: 16px;">
            Выберите игрока и услугу. Выдача сохраняется сразу, а на игровой сервер уходит
            автоматически — как только сервер подключён (если он недоступен, выдача встанет
            в очередь и синхронизируется после подключения).
          </p>

          <div style="display: flex; gap: 12px; align-items: flex-end; flex-wrap: wrap;">
            <div class="field" style="flex: 1; min-width: 200px; margin-bottom: 0;">
              <label for="svc-user">Игрок</label>
              <select id="svc-user" class="rank-select" style="width: 100%;">
                ${userOptions}
              </select>
            </div>

            <div class="field" style="flex: 1; min-width: 170px; margin-bottom: 0;">
              <label for="svc-type">Услуга</label>
              <select id="svc-type" class="rank-select" style="width: 100%;">
                ${serviceOptions}
              </select>
            </div>

            <div class="field" style="width: 180px; margin-bottom: 0;">
              <label for="svc-days">Срок, дней</label>
              <input type="number" id="svc-days" min="1" max="3650" step="1" placeholder="бессрочно"
                style="width: 100%; padding: 10px 12px; background: var(--bg-2); border: 1px solid var(--border); border-radius: 10px; color: var(--text); font-size: 14px;">
            </div>

            <button class="btn btn-primary" id="svc-grant">Выдать услугу</button>
          </div>

          <div id="svc-msg" style="font-size: 13px; margin-top: 12px;"></div>

          <!-- Статус синхронизации с игровым сервером -->
          <div class="svc-sync-box" id="svc-sync-box"></div>

          <!-- Список выдач -->
          <h3 style="margin-top: 22px;">📜 Выданные услуги</h3>
          <div style="overflow-x: auto;">
            <table class="table" id="svc-table">
              <thead>
                <tr>
                  <th style="width:60px;">ID</th>
                  <th>Игрок</th>
                  <th>Услуга</th>
                  <th>Срок</th>
                  <th>Выдал</th>
                  <th>Статус</th>
                  <th>Синхронизация</th>
                  <th style="width:110px;"></th>
                </tr>
              </thead>
              <tbody id="svc-list"></tbody>
            </table>
          </div>
        </div>
      `;

      renderServices();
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

  // ---------------- Отрисовка блока услуг ----------------

  function formatDate(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleString("ru-RU", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function formatExpires(iso) {
    if (!iso) return "Бессрочно";
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return "—";
    const left = Math.ceil((t - Date.now()) / (24 * 60 * 60 * 1000));
    const dateStr = formatDate(iso);
    if (left <= 0) return `${dateStr} (истекла)`;
    return `${dateStr} <span style="color: var(--muted);">(осталось ${left} дн.)</span>`;
  }

  function statusBadge(status) {
    if (status === "active") return '<span class="status on">Активна</span>';
    if (status === "expired") return '<span class="status soon">Истекла</span>';
    return '<span class="status off">Отозвана</span>';
  }

  function serviceClass(id) {
    if (id === "premiumvip") return "svc-badge svc-premium";
    if (id === "goldvip") return "svc-badge svc-gold";
    return "svc-badge svc-vip";
  }

  function renderServices() {
    const list = document.getElementById("svc-list");
    const syncBox = document.getElementById("svc-sync-box");
    if (!list || !syncBox) return;

    const sync = servicesData.sync || {
      gameServerConfigured: false,
      pending: 0,
      lastSyncedAt: null,
    };

    syncBox.innerHTML = `
      <div class="svc-sync-row">
        <div>
          <span class="svc-sync-title">Синхронизация с игровым сервером:</span>
          ${
            sync.gameServerConfigured
              ? '<span class="status on">Подключён</span>'
              : '<span class="status soon">Не подключён</span>'
          }
          <span class="svc-sync-meta">
            в очереди: <b>${Number(sync.pending) || 0}</b>
            · последняя отправка: ${sync.lastSyncedAt ? escapeHtml(formatDate(sync.lastSyncedAt)) : "—"}
          </span>
        </div>
        <button class="btn btn-sm btn-outline" id="svc-sync-btn">🔄 Синхронизировать</button>
      </div>
      ${
        sync.gameServerConfigured || Number(sync.pending) === 0
          ? ""
          : `
        <div class="svc-sync-note">
          Игровой сервер ещё не подключён (адрес не задан). Выданные услуги сохранены в очереди
          и будут отправлены автоматически сразу после подключения сервера.
        </div>`
      }
      <div id="svc-sync-msg" class="rank-msg"></div>
    `;

    const grants = servicesData.grants || [];
    if (!grants.length) {
      list.innerHTML = `<tr><td colspan="8" style="text-align:center; color: var(--muted);">
        Услуги ещё никому не выдавались
      </td></tr>`;
      return;
    }

    list.innerHTML = grants
      .map(
        (g) => `
      <tr>
        <td style="color: var(--muted);">${Number(g.id) || 0}</td>
        <td><strong>${escapeHtml(g.username)}</strong><span style="color: var(--muted); font-size: 12px;"> #${Number(g.userId) || 0}</span></td>
        <td><span class="${serviceClass(g.service)}">${escapeHtml(g.serviceName || g.service)}</span></td>
        <td style="font-size: 13px;">${formatExpires(g.expiresAt)}</td>
        <td style="font-size: 13px; color: var(--muted);">${escapeHtml(g.grantedBy || "—")}</td>
        <td>${statusBadge(g.status)}</td>
        <td>${
          g.synced
            ? '<span class="status on" title="Отправлено на игровой сервер">Отправлено</span>'
            : '<span class="status soon" title="Ждёт отправки на игровой сервер">В очереди</span>'
        }</td>
        <td>${
          g.status === "active"
            ? `<button class="btn btn-sm btn-danger-ghost" data-action="svc-revoke" data-id="${Number(g.id)}">Отозвать</button>`
            : ""
        }</td>
      </tr>
    `,
      )
      .join("");
  }

  async function refreshServices() {
    try {
      const res = await fetch("/api/admin/services");
      if (res.ok) {
        servicesData = await res.json();
        renderServices();
      }
    } catch {
      /* ignore */
    }
  }

  // ---------------- Действия ----------------

  async function assignPrivilege() {
    const msg = document.getElementById("priv-msg");
    const userId = Number(document.getElementById("priv-user").value);
    const level = Number(document.getElementById("priv-rank").value);

    if (!userId || !level) {
      msg.textContent = "Выберите игрока и должность";
      msg.style.color = "var(--red)";
      return;
    }

    msg.textContent = "Сохранение...";
    msg.style.color = "var(--muted)";

    try {
      const res = await fetch("/api/set-user-rank", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, level }),
      });

      const data = await res.json();

      if (res.ok) {
        msg.textContent = `Готово: назначено «${escapeHtml(data.rank)}»`;
        msg.style.color = "var(--green)";
        setTimeout(loadAdminPanel, 800);
      } else {
        msg.textContent = data.error || "Ошибка";
        msg.style.color = "var(--red)";
      }
    } catch {
      msg.textContent = "Сервер недоступен";
      msg.style.color = "var(--red)";
    }
  }

  async function grantService() {
    const msg = document.getElementById("svc-msg");
    const userId = Number(document.getElementById("svc-user").value);
    const service = document.getElementById("svc-type").value;
    const daysRaw = document.getElementById("svc-days").value.trim();

    if (!userId || !service) {
      msg.textContent = "Выберите игрока и услугу";
      msg.style.color = "var(--red)";
      return;
    }
    if (
      daysRaw !== "" &&
      (!Number.isFinite(Number(daysRaw)) || Number(daysRaw) < 1)
    ) {
      msg.textContent =
        "Срок: целое число дней от 1 или оставьте пустым — бессрочно";
      msg.style.color = "var(--red)";
      return;
    }

    msg.textContent = "Сохранение...";
    msg.style.color = "var(--muted)";

    try {
      const res = await fetch("/api/admin/services/grant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId,
          service,
          days: daysRaw === "" ? 0 : Number(daysRaw),
        }),
      });
      const data = await res.json();

      if (res.ok) {
        msg.textContent = `Готово: услуга «${data.grant.serviceName}» выдана игроку ${data.grant.username}`;
        msg.style.color = "var(--green)";
        document.getElementById("svc-days").value = "";
        await refreshServices();
        // Даём серверу секунду отправить событие на игровой сервер и обновляем статус
        setTimeout(refreshServices, 1500);
      } else {
        msg.textContent = data.error || "Ошибка";
        msg.style.color = "var(--red)";
      }
    } catch {
      msg.textContent = "Сервер недоступен";
      msg.style.color = "var(--red)";
    }
  }

  async function revokeService(id) {
    if (!confirm("Отозвать услугу у игрока?")) return;
    const msg = document.getElementById("svc-msg");
    try {
      const res = await fetch("/api/admin/services/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: Number(id) }),
      });
      const data = await res.json();
      if (res.ok) {
        msg.textContent = "Услуга отозвана";
        msg.style.color = "var(--green)";
        await refreshServices();
        setTimeout(refreshServices, 1500);
      } else {
        msg.textContent = data.error || "Ошибка";
        msg.style.color = "var(--red)";
      }
    } catch {
      msg.textContent = "Сервер недоступен";
      msg.style.color = "var(--red)";
    }
  }

  async function manualSync() {
    const msg = document.getElementById("svc-sync-msg");
    if (!msg) return;
    msg.textContent = "Синхронизация...";
    msg.className = "rank-msg";
    try {
      const res = await fetch("/api/admin/services/sync", { method: "POST" });
      const data = await res.json();
      if (!data.configured) {
        msg.textContent = data.message || "Игровой сервер не подключён";
        msg.className = "rank-msg err";
      } else if (data.ok) {
        msg.textContent = data.sent
          ? `Отправлено событий: ${data.sent}`
          : "Очередь пуста — всё уже синхронизировано";
        msg.className = "rank-msg ok";
      } else {
        msg.textContent = `${data.error || "Игровой сервер недоступен"}. Осталось в очереди: ${Number(data.pending) || 0}`;
        msg.className = "rank-msg err";
      }
      await refreshServices();
    } catch {
      msg.textContent = "Сервер недоступен";
      msg.className = "rank-msg err";
    }
  }

  // Делегирование кликов вместо inline onclick (требование строгого CSP)
  document.addEventListener("click", (e) => {
    if (e.target.closest("#priv-assign")) return assignPrivilege();
    if (e.target.closest("#svc-grant")) return grantService();
    if (e.target.closest("#svc-sync-btn")) return manualSync();
    const revoke = e.target.closest('[data-action="svc-revoke"]');
    if (revoke) return revokeService(Number(revoke.dataset.id));
  });

  // common.js загружает пользователя асинхронно (/api/me после DOMContentLoaded),
  // поэтому дожидаемся его, а не гадаем по таймеру.
  async function waitForUser(timeoutMs = 5000) {
    const started = Date.now();
    while (!currentUser && Date.now() - started < timeoutMs) {
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  document.addEventListener("DOMContentLoaded", async () => {
    await waitForUser();
    loadAdminPanel();
  });
})();
