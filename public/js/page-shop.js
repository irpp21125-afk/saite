/* Магазин привилегий: покупка за баланс + промокоды */
(function () {
  'use strict';

  let services = [];
  let currentUser = null;

  // Ожидание загрузки пользователя common.js
  function waitForUser(cb, tries = 0) {
    if (typeof currentUser !== 'undefined' && currentUser) { cb(); return; }
    if (tries > 40) return;
    setTimeout(() => waitForUser(cb, tries + 1), 150);
  }

  function fmtMoney(v) {
    return new Intl.NumberFormat('ru-RU').format(Number(v) || 0);
  }

  function serviceCard(s) {
    const accent = s.id === 'premiumvip' ? 'violet' : s.id === 'goldvip' ? 'gold' : 'blue';
    const days = s.defaultDays;
    return `
      <div class="card promo-card promo-${accent}" data-service="${s.id}">
        <div class="promo-badge">${s.id === 'premiumvip' ? 'Максимум' : s.id === 'goldvip' ? 'Хит' : 'Старт'}</div>
        <h3>${escapeHtml(s.name)}</h3>
        <p>${escapeHtml(s.description)}</p>
        <div class="promo-price">${fmtMoney(s.priceForDefault)} ₽ / ${days} дн.</div>
        <div style="color: var(--muted); font-size: 12.5px; margin-top: 4px;">
          ${fmtMoney(s.pricePerDay)} ₽ за день · от ${s.minDays} до ${s.maxDays} дней
        </div>
        <div style="display: flex; gap: 8px; align-items: center; margin-top: 12px; flex-wrap: wrap;">
          <input type="number" class="days-input" min="${s.minDays}" max="${s.maxDays}" value="${days}" style="width: 80px; padding: 7px 10px;">
          <button class="btn btn-sm btn-primary" data-action="buy-service" data-service="${s.id}">Купить</button>
        </div>
        <div class="buy-msg rank-msg" data-msg-for="${s.id}" style="margin-top: 8px;"></div>
      </div>`;
  }

  async function loadServices() {
    const grid = document.getElementById('shop-grid');
    if (!grid) return;
    try {
      const res = await apiFetch('/api/shop/services');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      services = await res.json();
      grid.innerHTML = services.map(serviceCard).join('');
    } catch {
      grid.innerHTML = `<div class="card"><div class="empty"><div class="big">❌</div><h3>Ошибка загрузки</h3></div></div>`;
    }
  }

  async function loadCurrentService() {
    const box = document.getElementById('current-service-box');
    const content = document.getElementById('current-service-content');
    if (!box || !content) return;
    try {
      const res = await apiFetch('/api/me');
      if (!res.ok) return;
      const data = await res.json();
      currentUser = data.user;
      const svc = currentUser && currentUser.service;
      if (!svc) { box.style.display = 'none'; return; }
      box.style.display = '';
      const exp = svc.expiresAt
        ? `до ${new Date(svc.expiresAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })}`
        : 'бессрочно';
      content.innerHTML = `
        <div class="svc-account-row">
          <span class="svc-badge ${svc.id === 'premiumvip' ? 'svc-premium' : svc.id === 'goldvip' ? 'svc-gold' : 'svc-vip'}">${escapeHtml(svc.name)}</span>
          <span class="svc-account-meta">${escapeHtml(exp)}${svc.daysLeft !== null && svc.daysLeft !== undefined ? ` · осталось ${Number(svc.daysLeft)} дн.` : ''}</span>
        </div>`;
    } catch { /* ignore */ }
  }

  async function loadPurchases() {
    const body = document.getElementById('purchases-body');
    if (!body) return;
    try {
      const res = await apiFetch('/api/shop/purchases');
      if (!res.ok) { body.innerHTML = `<tr><td colspan="5" style="text-align:center; color: var(--muted);">Войдите, чтобы видеть историю</td></tr>`; return; }
      const rows = await res.json();
      if (!Array.isArray(rows) || !rows.length) {
        body.innerHTML = `<tr><td colspan="5" style="text-align:center; color: var(--muted);">Пока нет покупок</td></tr>`;
        return;
      }
      body.innerHTML = rows.map((p) => {
        const d = new Date(p.createdAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
        const price = p.source === 'promo' ? 'промокод' : `${fmtMoney(p.price)} ₽`;
        return `<tr>
          <td>${d}</td>
          <td><strong>${escapeHtml(p.serviceName)}</strong></td>
          <td>${Number(p.days)} дн.</td>
          <td>${price}</td>
          <td>${p.source === 'promo' ? '🎁 Промокод' : '💳 Покупка'}</td>
        </tr>`;
      }).join('');
    } catch {
      body.innerHTML = `<tr><td colspan="5" style="text-align:center; color: var(--red);">Ошибка загрузки</td></tr>`;
    }
  }

  async function buyService(serviceId) {
    const card = document.querySelector(`.promo-card[data-service="${serviceId}"]`);
    const msg = card ? card.querySelector(`[data-msg-for="${serviceId}"]`) : null;
    const input = card ? card.querySelector('.days-input') : null;
    const days = input ? Number(input.value) : 30;
    if (msg) { msg.textContent = 'Покупка...'; msg.className = 'rank-msg'; }
    try {
      const res = await apiFetch('/api/shop/buy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ service: serviceId, days }),
      });
      const data = await res.json();
      if (res.ok) {
        if (msg) { msg.textContent = `Готово! ${data.grant.serviceName} активирована.`; msg.className = 'rank-msg ok'; }
        await loadCurrentService();
        await loadPurchases();
      } else {
        if (msg) { msg.textContent = data.error || 'Ошибка'; msg.className = 'rank-msg err'; }
      }
    } catch {
      if (msg) { msg.textContent = 'Сервер недоступен'; msg.className = 'rank-msg err'; }
    }
  }

  async function redeemPromo() {
    const input = document.getElementById('promo-code-input');
    const msg = document.getElementById('promo-msg');
    if (!input || !msg) return;
    const code = input.value.trim();
    if (!code) { msg.textContent = 'Введите промокод.'; msg.className = 'rank-msg err'; return; }
    msg.textContent = 'Активация...'; msg.className = 'rank-msg';
    try {
      const res = await apiFetch('/api/promo/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const data = await res.json();
      if (res.ok) {
        msg.textContent = `Готово! ${data.service} на ${data.days} дн. активирована.`;
        msg.className = 'rank-msg ok';
        input.value = '';
        await loadCurrentService();
        await loadPurchases();
      } else {
        msg.textContent = data.error || 'Ошибка';
        msg.className = 'rank-msg err';
      }
    } catch {
      msg.textContent = 'Сервер недоступен';
      msg.className = 'rank-msg err';
    }
  }

  // Делегирование кликов
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    if (el.dataset.action === 'buy-service') {
      buyService(el.dataset.service);
    } else if (el.dataset.action === 'redeem-promo') {
      redeemPromo();
    }
  });

  // Enter в поле промокода
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target && e.target.id === 'promo-code-input') {
      e.preventDefault();
      redeemPromo();
    }
  });

  function init() {
    loadServices();
    loadCurrentService();
    loadPurchases();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();