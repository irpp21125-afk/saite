/* Торговая площадка: каталог, создание и покупка товаров */
(function () {
  'use strict';

  let categories = [];
  let editingId = null;

  function isLoggedIn() {
    return Boolean(currentUser);
  }

  // Торговля открыта только после подтверждения игрового профиля
  function isTradeAllowed() {
    return Boolean(currentUser && currentUser.gameNickname);
  }

  function updateCreateBox() {
    const createBox = document.getElementById('market-create-btn-box');
    if (createBox) createBox.style.display = isTradeAllowed() ? 'block' : 'none';
    if (!isTradeAllowed()) {
      const form = document.getElementById('market-create-box');
      if (form) form.style.display = 'none';
    }
  }

  function fmtPrice(value) {
    return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(Number(value) || 0) + ' ₽';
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

  async function loadCategories() {
    try {
      const res = await fetch('/api/market/categories');
      categories = await res.json();
      const sel = document.getElementById('mk-category');
      if (!sel) return;
      sel.innerHTML = categories
        .map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`)
        .join('');
    } catch {
      categories = ['Разное'];
    }
  }

  async function loadListings() {
    const list = document.getElementById('market-list');
    if (!list) return;
    try {
      const res = await fetch('/api/market/listings');
      const items = await res.json();

      updateCreateBox();

      if (!items.length) {
        list.innerHTML = `
          <div class="empty">
            <div class="big">🛒</div>
            <h3>Товаров пока нет</h3>
            <p>${isLoggedIn() ? 'Станьте первым — нажмите «Продать товар».' : 'Загляните позже или зарегистрируйтесь.'}</p>
          </div>`;
        return;
      }

      list.innerHTML = `
        <div class="grid grid-3">
          ${items.map((l) => {
            const mine = isLoggedIn() && Number(l.seller_id) === Number(currentUser.id);
            return `
              <div class="card market-card">
                <div class="market-card-head">
                  <span class="market-cat">${escapeHtml(l.category)}</span>
                  <span class="market-qty">×${Number(l.quantity) || 1}</span>
                </div>
                <h3 class="market-name">${escapeHtml(l.item_name)}</h3>
                <p class="market-desc">${escapeHtml(l.description || '')}</p>
                <div class="market-price">${fmtPrice(l.price)}</div>
                <div class="market-seller">Продавец: ${escapeHtml(l.seller_name)}</div>
                <div class="market-date">${fmtDate(l.created_at)}</div>
                ${mine
                  ? `<button class="btn btn-sm btn-danger-ghost btn-block" data-action="market-remove" data-id="${Number(l.id)}">🗑️ Снять с продажи</button>`
                  : (isTradeAllowed()
                      ? `<button class="btn btn-sm btn-primary btn-block" data-action="market-buy" data-id="${Number(l.id)}" data-price="${Number(l.price)}">🛒 Купить</button>`
                      : (isLoggedIn()
                          ? `<button class="btn btn-sm btn-outline btn-block" data-action="scroll-verify">🔒 Привяжите игровой профиль</button>`
                          : `<a href="/login?redirect=/market" class="btn btn-sm btn-outline btn-block">Войдите, чтобы купить</a>`))}
              </div>`;
          }).join('')}
        </div>`;
    } catch {
      list.innerHTML = `<div class="empty"><div class="big">❌</div><h3>Ошибка загрузки</h3></div>`;
    }
  }

  function openForm() {
    if (!isTradeAllowed()) {
      const box = document.getElementById('game-verify-box');
      if (box) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    editingId = null;
    document.getElementById('market-create-box').style.display = 'block';
    document.getElementById('market-form-title').textContent = '➕ Новое объявление';
    document.getElementById('mk-name').value = '';
    document.getElementById('mk-desc').value = '';
    document.getElementById('mk-price').value = '';
    document.getElementById('mk-qty').value = '1';
    document.getElementById('mk-save').textContent = 'Опубликовать';
    document.getElementById('mk-cancel').style.display = 'none';
    document.getElementById('market-create-btn-box').style.display = 'none';
    document.getElementById('market-create-box').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function closeForm() {
    editingId = null;
    document.getElementById('market-create-box').style.display = 'none';
    updateCreateBox();
    document.getElementById('mk-msg').textContent = '';
  }

  async function saveListing() {
    const msg = document.getElementById('mk-msg');
    const itemName = document.getElementById('mk-name').value.trim();
    const description = document.getElementById('mk-desc').value.trim();
    const category = document.getElementById('mk-category').value;
    const price = Number(document.getElementById('mk-price').value);
    const quantity = Number(document.getElementById('mk-qty').value);

    msg.textContent = 'Сохранение...';
    msg.style.color = 'var(--muted)';

    try {
      const res = await fetch('/api/market/listings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemName, description, category, price, quantity }),
      });
      const data = await res.json();

      if (res.ok) {
        msg.textContent = 'Готово';
        msg.style.color = 'var(--green)';
        closeForm();
        await loadListings();
      } else {
        msg.textContent = data.error || 'Ошибка';
        msg.style.color = 'var(--red)';
      }
    } catch {
      msg.textContent = 'Сервер недоступен';
      msg.style.color = 'var(--red)';
    }
  }

  async function buyListing(id) {
    if (!confirm('Купить товар? Деньги спишутся с баланса.')) return;
    try {
      const res = await fetch('/api/market/buy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ listingId: Number(id) }),
      });
      const data = await res.json();

      if (res.ok) {
        alert(`Покупка совершена: ${data.item} за ${fmtPrice(data.price)}`);
        await loadListings();
      } else {
        alert(data.error || 'Ошибка покупки');
      }
    } catch {
      alert('Сервер недоступен');
    }
  }

  async function removeListing(id) {
    if (!confirm('Снять товар с продажи?')) return;
    try {
      const res = await fetch(`/api/market/listings/${Number(id)}`, { method: 'DELETE' });
      if (res.ok) await loadListings();
      else {
        const data = await res.json();
        alert(data.error || 'Ошибка удаления');
      }
    } catch {
      alert('Сервер недоступен');
    }
  }

  // Делегирование кликов (требование строгого CSP — без inline onclick)
  document.addEventListener('click', (e) => {
    const action = e.target.closest('[data-action]');
    if (action) {
      const id = Number(action.dataset.id);
      if (action.dataset.action === 'market-buy') return buyListing(id);
      if (action.dataset.action === 'market-remove') return removeListing(id);
    }
    if (e.target.closest('#mk-create')) return openForm();
    if (e.target.closest('#mk-cancel')) return closeForm();
    if (e.target.closest('#mk-save')) return saveListing();
  });

  // Привязка/отвязка игрового профиля — перерисовать доступ к торговле
  window.onGameProfileLinked = () => {
    updateCreateBox();
    loadListings();
  };

  window.addEventListener('load', () => {
    loadCategories();
    loadListings();
  });
})();
