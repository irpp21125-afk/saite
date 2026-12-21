/* Рынок акций: котировки, покупка/продажа, выпуск акций администрацией */
(function () {
  'use strict';

  const ADMIN_LEVEL = 95;
  let stocks = [];
  let refreshTimer = null;

  function fmt(value) {
    return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(Number(value) || 0);
  }

  function fmtMoney(value) {
    return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(Number(value) || 0) + ' ₽';
  }

  function fmtGrowth(value) {
    const v = Number(value) || 0;
    const sign = v > 0 ? '+' : '';
    return sign + v.toFixed(2) + '%';
  }

  function growthClass(value) {
    const v = Number(value) || 0;
    if (v > 0) return 'stock-up';
    if (v < 0) return 'stock-down';
    return 'stock-flat';
  }

  function isAdmin() {
    return currentUser && currentUser.rankLevel >= ADMIN_LEVEL;
  }

  // ---------------- Котировки ----------------

  async function loadStocks() {
    const body = document.getElementById('stocks-body');
    if (!body) return;

    try {
      const res = await fetch('/api/stocks');
      stocks = await res.json();

      const updated = document.getElementById('stocks-updated');
      if (updated) {
        updated.textContent = '· обновлено ' + new Date().toLocaleTimeString('ru-RU', {
          hour: '2-digit', minute: '2-digit', second: '2-digit',
        });
      }

      if (!stocks.length) {
        body.innerHTML = `<tr><td colspan="6" style="text-align:center; color: var(--muted);">
          ${isAdmin() ? 'Акций пока нет — выпустите первую в панели выше.' : 'Акции ещё не выпущены. Загляните позже.'}
        </td></tr>`;
        return;
      }

      body.innerHTML = stocks.map((s) => {
        const growth = Number(s.growthPerHour) * 100;
        const canTrade = Boolean(currentUser && currentUser.gameNickname);
        return `
        <tr>
          <td><strong class="stock-ticker">${escapeHtml(s.ticker)}</strong></td>
          <td>
            <div class="stock-name">${escapeHtml(s.name)}</div>
            <div class="stock-desc">${escapeHtml(s.description || '')}</div>
          </td>
          <td class="stock-price">${fmtMoney(s.price)}</td>
          <td class="${growthClass(growth)}">${fmtGrowth(growth)}%/ч</td>
          <td class="${growthClass(s.growth24h)}">${fmtGrowth(s.growth24h)}</td>
          <td>
            ${canTrade ? `
              <div class="stock-actions">
                <input type="number" class="stock-qty" id="qty-${Number(s.id)}" min="1" value="1" aria-label="Количество">
                <button class="btn btn-sm btn-primary" data-action="stock-buy" data-id="${Number(s.id)}">Купить</button>
                <button class="btn btn-sm btn-ghost" data-action="stock-sell" data-id="${Number(s.id)}">Продать</button>
                ${isAdmin() ? `<button class="btn btn-sm btn-danger-ghost" data-action="stock-remove" data-id="${Number(s.id)}">🗑️</button>` : ''}
              </div>` : (currentUser
                ? `<button class="btn btn-sm btn-outline" data-action="scroll-verify">🔒 Привяжите игровой профиль</button>`
                : '<a href="/login?redirect=/stocks" class="btn btn-sm btn-outline">Войти</a>')}
          </td>
        </tr>`;
      }).join('');
    } catch {
      body.innerHTML = `<tr><td colspan="6" style="text-align:center; color: var(--red);">Ошибка загрузки котировок</td></tr>`;
    }
  }

  // ---------------- Портфель ----------------

  async function loadPortfolio() {
    const box = document.getElementById('portfolio-content');
    if (!box) return;

    if (!currentUser) {
      box.innerHTML = `<p style="color: var(--muted); font-size: 14px;">Войдите в аккаунт, чтобы видеть свои акции и прибыль.</p>`;
      return;
    }

    try {
      const res = await fetch('/api/stocks/my');
      const data = await res.json();
      const holdings = data.holdings || [];

      if (!holdings.length) {
        box.innerHTML = `<p style="color: var(--muted); font-size: 14px;">У вас пока нет акций. Купите первую в таблице котировок.</p>`;
        return;
      }

      const totalValue = holdings.reduce((sum, h) => sum + Number(h.value || 0), 0);
      const totalProfit = holdings.reduce((sum, h) => sum + Number(h.profit || 0), 0);

      box.innerHTML = `
        <div class="stock-summary">
          <div>
            <div class="stock-summary-label">Стоимость портфеля</div>
            <div class="stock-summary-value">${fmtMoney(totalValue)}</div>
          </div>
          <div>
            <div class="stock-summary-label">Прибыль / убыток</div>
            <div class="stock-summary-value ${growthClass(totalProfit)}">${fmtMoney(totalProfit)}</div>
          </div>
        </div>
        <div style="overflow-x:auto;">
          <table class="table">
            <thead>
              <tr>
                <th>Акция</th>
                <th>Количество</th>
                <th>Средняя цена</th>
                <th>Текущая цена</th>
                <th>Прибыль</th>
              </tr>
            </thead>
            <tbody>
              ${holdings.map((h) => `
                <tr>
                  <td><strong>${escapeHtml(h.ticker)}</strong> <span style="color:var(--muted);">${escapeHtml(h.name)}</span></td>
                  <td>${fmt(h.quantity)}</td>
                  <td>${fmtMoney(h.avgPrice)}</td>
                  <td>${fmtMoney(h.price)}</td>
                  <td class="${growthClass(h.profit)}">${fmtMoney(h.profit)}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>`;
    } catch {
      box.innerHTML = `<p style="color: var(--red); font-size: 14px;">Не удалось загрузить портфель.</p>`;
    }
  }

  // ---------------- Сделки ----------------

  function getQty(stockId) {
    const input = document.getElementById(`qty-${Number(stockId)}`);
    const qty = Number(input ? input.value : 1);
    if (!Number.isInteger(qty) || qty < 1) {
      alert('Количество должно быть целым числом от 1.');
      return null;
    }
    return qty;
  }

  async function trade(kind, stockId) {
    if (!currentUser || !currentUser.gameNickname) {
      alert('Сначала подтвердите игровой профиль.');
      const box = document.getElementById('game-verify-box');
      if (box) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const qty = getQty(stockId);
    if (qty === null) return;
    const stock = stocks.find((s) => Number(s.id) === Number(stockId));
    const label = stock ? `${stock.ticker} × ${qty}` : 'акции';

    if (kind === 'buy' && !confirm(`Купить ${label} за счёт баланса?`)) return;
    if (kind === 'sell' && !confirm(`Продать ${label}?`)) return;

    try {
      const res = await fetch(`/api/stocks/${kind}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stockId: Number(stockId), quantity: qty }),
      });
      const data = await res.json();

      if (res.ok) {
        alert(`${kind === 'buy' ? 'Куплено' : 'Продано'}: ${data.ticker} × ${data.quantity} за ${fmtMoney(data.total)}`);
        await Promise.all([loadStocks(), loadPortfolio()]);
      } else {
        alert(data.error || 'Ошибка операции');
      }
    } catch {
      alert('Сервер недоступен');
    }
  }

  async function removeStock(id) {
    if (!confirm('Снять акцию с торгов? Игроки больше не смогут её купить.')) return;
    try {
      const res = await fetch(`/api/stocks/${Number(id)}`, { method: 'DELETE' });
      if (res.ok) await loadStocks();
      else {
        const data = await res.json();
        alert(data.error || 'Ошибка');
      }
    } catch {
      alert('Сервер недоступен');
    }
  }

  // ---------------- Выпуск акций ----------------

  async function createStock() {
    const msg = document.getElementById('st-msg');
    const ticker = document.getElementById('st-ticker').value.trim().toUpperCase();
    const name = document.getElementById('st-name').value.trim();
    const description = document.getElementById('st-desc').value.trim();
    const price = Number(document.getElementById('st-price').value);
    const growthPercent = Number(document.getElementById('st-growth').value);

    msg.textContent = 'Выпуск...';
    msg.style.color = 'var(--muted)';

    try {
      const res = await fetch('/api/stocks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticker, name, description, price, growthPerHour: growthPercent / 100 }),
      });
      const data = await res.json();

      if (res.ok) {
        msg.textContent = `Акция ${ticker} выпущена`;
        msg.style.color = 'var(--green)';
        document.getElementById('st-ticker').value = '';
        document.getElementById('st-name').value = '';
        document.getElementById('st-desc').value = '';
        document.getElementById('st-price').value = '';
        document.getElementById('st-growth').value = '';
        await loadStocks();
      } else {
        msg.textContent = data.error || 'Ошибка';
        msg.style.color = 'var(--red)';
      }
    } catch {
      msg.textContent = 'Сервер недоступен';
      msg.style.color = 'var(--red)';
    }
  }

  // ---------------- Инициализация ----------------

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (el) {
      const id = Number(el.dataset.id);
      if (el.dataset.action === 'stock-buy') return trade('buy', id);
      if (el.dataset.action === 'stock-sell') return trade('sell', id);
      if (el.dataset.action === 'stock-remove') return removeStock(id);
    }
    if (e.target.closest('#st-create')) return createStock();
  });

  window.onGameProfileLinked = () => {
    loadStocks();
    loadPortfolio();
  };

  window.addEventListener('load', () => {
    // Панель выпуска акций — только для администрации
    const adminBox = document.getElementById('stock-admin-box');
    if (adminBox && isAdmin()) adminBox.style.display = 'block';

    loadStocks();
    loadPortfolio();

    // common.js грузит пользователя асинхронно — когда готов, перерисовываем
    // таблицу, чтобы появились кнопки «Купить/Продать» и админ-панель.
    let redrawn = false;
    if (typeof loadCurrentUser === 'function') {
      loadCurrentUser().then(() => {
        redrawn = true;
        const box = document.getElementById('stock-admin-box');
        if (box && isAdmin()) box.style.display = 'block';
        loadStocks();
        loadPortfolio();
      }).catch(() => {});
    }
    setTimeout(() => {
      if (!redrawn && window.currentUser) {
        loadStocks();
        loadPortfolio();
      }
    }, 1500);

    // Цены растут сами — обновляем таблицу автоматически
    refreshTimer = setInterval(() => {
      loadStocks();
      loadPortfolio();
    }, 30_000);
  });
})();
