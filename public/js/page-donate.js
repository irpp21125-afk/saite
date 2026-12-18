/* Автодонат: пополнение баланса сайта, донат-пакеты игровых денег, история */
(function () {
  'use strict';

  let packages = null;
  let busy = false;

  function fmtRub(value) {
    return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(Number(value) || 0) + ' ₽';
  }

  function fmtNum(value) {
    return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(Number(value) || 0);
  }

  function fmtDate(value) {
    try {
      return new Date(value).toLocaleString('ru-RU', {
        day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
      });
    } catch {
      return '';
    }
  }

  function showMsg(id, text, type) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text || '';
    el.className = 'donate-msg' + (type ? ' ' + type : '');
  }

  // ---------------- Отрисовка ----------------

  function renderBalance() {
    const el = document.getElementById('donate-balance');
    if (!el) return;
    el.textContent = currentUser ? formatBalance(currentUser.balance) : 'Войдите в аккаунт';
  }

  function renderBalancePackages() {
    const grid = document.getElementById('donate-balance-grid');
    if (!grid) return;
    const list = (packages && packages.balance) || [];
    if (!list.length) {
      grid.innerHTML = '<div class="empty"><div class="big">💳</div><h3>Пакеты недоступны</h3></div>';
      return;
    }

    grid.innerHTML = list.map((p) => `
      <div class="donate-card">
        <div class="donate-card-sum">${fmtRub(p.rub)}</div>
        ${p.bonusPercent > 0 ? `<div class="donate-card-bonus">+${Number(p.bonusPercent)}% бонус</div>` : '<div class="donate-card-bonus muted">без бонуса</div>'}
        <div class="donate-card-credit">На баланс: <strong>${fmtRub(p.credit)}</strong></div>
        ${currentUser
          ? `<button class="btn btn-sm btn-primary btn-block" data-action="donate-buy" data-kind="balance" data-package="${escapeHtml(p.id)}">Пополнить</button>`
          : '<a href="/login?redirect=/donate" class="btn btn-sm btn-outline btn-block">Войти</a>'}
      </div>`).join('');
  }

  function renderGamePackages() {
    const grid = document.getElementById('donate-game-grid');
    if (!grid) return;
    const list = (packages && packages.game) || [];
    if (!list.length) {
      grid.innerHTML = '<div class="empty"><div class="big">💵</div><h3>Пакеты недоступны</h3></div>';
      return;
    }

    grid.innerHTML = list.map((p) => {
      let action;
      if (!currentUser) {
        action = '<a href="/login?redirect=/donate" class="btn btn-sm btn-outline btn-block">Войти</a>';
      } else if (!currentUser.gameNickname) {
        action = '<button class="btn btn-sm btn-outline btn-block" data-action="scroll-verify">🔒 Привяжите игровой профиль</button>';
      } else {
        action = `<button class="btn btn-sm btn-primary btn-block" data-action="donate-buy" data-kind="game_money" data-package="${escapeHtml(p.id)}">Купить</button>`;
      }
      return `
      <div class="donate-card">
        <div class="donate-card-sum game">${fmtNum(p.amount)} $</div>
        <div class="donate-card-bonus muted">игровые деньги</div>
        <div class="donate-card-credit">Цена: <strong>${fmtRub(p.rub)}</strong></div>
        ${action}
      </div>`;
    }).join('');
  }

  async function loadPackages() {
    try {
      const res = await fetch('/api/donate/packages');
      packages = await res.json();

      const note = document.getElementById('donate-test-note');
      if (note && packages.testMode) note.style.display = 'block';

      const hint = document.getElementById('donate-custom-hint');
      if (hint && packages.minRub) {
        hint.textContent = `Минимум ${fmtRub(packages.minRub)}, максимум ${fmtRub(packages.maxRub)}. Бонус: от 500 ₽ — 3%, от 1 000 ₽ — 5%, от 2 500 ₽ — 8%, от 5 000 ₽ — 10%.`;
      }

      renderBalancePackages();
      renderGamePackages();
    } catch {
      const grid = document.getElementById('donate-balance-grid');
      if (grid) grid.innerHTML = '<div class="empty"><div class="big">❌</div><h3>Ошибка загрузки</h3></div>';
    }
  }

  async function loadHistory() {
    const box = document.getElementById('donate-history');
    if (!box) return;

    if (!currentUser) {
      box.innerHTML = '<p style="color: var(--muted); font-size: 14px;">Войдите в аккаунт, чтобы видеть историю пополнений.</p>';
      return;
    }

    try {
      const res = await fetch('/api/donate/history');
      const items = await res.json();
      if (!Array.isArray(items) || !items.length) {
        box.innerHTML = '<p style="color: var(--muted); font-size: 14px;">Пока нет операций. Пополните баланс или купите игровые деньги.</p>';
        return;
      }

      box.innerHTML = `
        <div style="overflow-x:auto;">
          <table class="table">
            <thead>
              <tr>
                <th>Дата</th>
                <th>Операция</th>
                <th>Сумма</th>
                <th>Начислено</th>
                <th>Статус</th>
              </tr>
            </thead>
            <tbody>
              ${items.map((o) => {
                const isGame = o.kind === 'game_money';
                const paid = o.status === 'paid';
                let status;
                if (!paid) {
                  status = '<span class="status soon">Ожидает оплаты</span>';
                } else if (isGame) {
                  status = o.syncStatus === 'synced'
                    ? '<span class="status on">Синхронизировано с игрой</span>'
                    : '<span class="status soon">Ожидает синхронизации</span>';
                } else {
                  status = '<span class="status on">Оплачен</span>';
                }
                return `
                  <tr>
                    <td>${escapeHtml(fmtDate(o.createdAt))}</td>
                    <td>${escapeHtml(o.title || (isGame ? 'Игровые деньги' : 'Пополнение баланса'))}</td>
                    <td>${fmtRub(o.amountRub)}</td>
                    <td>${isGame ? fmtNum(o.creditAmount) + ' $' : fmtRub(o.creditAmount)}</td>
                    <td>${status}</td>
                  </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>`;
    } catch {
      box.innerHTML = '<p style="color: var(--red); font-size: 14px;">Не удалось загрузить историю операций.</p>';
    }
  }

  // ---------------- Оплата ----------------

  async function buy(kind, packageId, amountRub) {
    if (busy) return;
    if (!currentUser) {
      window.location.href = '/login?redirect=/donate';
      return;
    }
    busy = true;
    const msgId = kind === 'game_money' ? 'donate-game-msg' : 'donate-balance-msg';
    showMsg(msgId, 'Создаём заказ...', '');

    try {
      const body = { kind };
      if (packageId) body.packageId = packageId;
      if (amountRub) body.amountRub = amountRub;

      const res = await fetch('/api/donate/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();

      if (!res.ok) {
        if (data.code === 'GAME_PROFILE_REQUIRED') {
          showMsg(msgId, data.error || 'Привяжите игровой профиль.', 'err');
          const box = document.getElementById('game-verify-box');
          if (box) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else {
          showMsg(msgId, data.error || 'Ошибка оплаты', 'err');
        }
        return;
      }

      if (data.paymentUrl) {
        window.location.href = data.paymentUrl;
        return;
      }

      const o = data.order || {};
      const creditText = kind === 'game_money'
        ? `${fmtNum(o.creditAmount)} $ на игровой аккаунт ${o.gameNickname || ''}`
        : `${fmtRub(o.creditAmount)} на баланс`;
      showMsg(
        msgId,
        `${data.testMode ? 'Тестовая оплата пройдена. ' : 'Оплата прошла. '}Зачислено: ${creditText}.`,
        'ok'
      );

      await loadCurrentUser();
      renderBalance();
      renderBalancePackages();
      renderGamePackages();
      await loadHistory();
    } catch {
      showMsg(msgId, 'Сервер недоступен', 'err');
    } finally {
      busy = false;
    }
  }

  function buyCustom() {
    const input = document.getElementById('donate-custom-amount');
    if (!input) return;
    const value = Math.round(Number(input.value));
    const min = (packages && packages.minRub) || 50;
    const max = (packages && packages.maxRub) || 50000;
    if (!Number.isFinite(value) || value < min || value > max) {
      showMsg('donate-balance-msg', `Введите сумму от ${fmtRub(min)} до ${fmtRub(max)}.`, 'err');
      return;
    }
    buy('balance', null, value);
  }

  // ---------------- События ----------------

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action="donate-buy"]');
    if (el) {
      return buy(el.dataset.kind, el.dataset.package || null, null);
    }
    if (e.target.closest('#donate-custom-btn')) return buyCustom();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target && e.target.id === 'donate-custom-amount') {
      e.preventDefault();
      buyCustom();
    }
  });

  // Привязка/отвязка игрового профиля — перерисовать доступные кнопки
  window.onGameProfileLinked = () => {
    renderBalance();
    renderBalancePackages();
    renderGamePackages();
    loadHistory();
  };

  window.addEventListener('load', async () => {
    if (!currentUser) {
      try { await loadCurrentUser(); } catch { /* ignore */ }
    }
    await loadPackages();
    renderBalance();
    await loadHistory();
  });
})();
