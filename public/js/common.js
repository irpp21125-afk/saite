/* ============================================================
   Общий JS: шапка, подвал, аутентификация, навигация
   ============================================================ */

// Конфигурация
const CONFIG = {
  forumUrl: 'https://whg130681.samp.date/index.php?forums',
  apiUrl: '/api'
};

// Состояние пользователя
let currentUser = null;

// ---------------- Инициализация ----------------

document.addEventListener('DOMContentLoaded', () => {
  // Каждый шаг изолирован: сбой одного не ломает остальные
  try { initSidebar(); } catch (e) { console.error('initSidebar:', e); }
  try { initHeader(); } catch (e) { console.error('initHeader:', e); }
  try { initFooter(); } catch (e) { console.error('initFooter:', e); }
  try { highlightNav(); } catch (e) { console.error('highlightNav:', e); }
  try { initSnow(); } catch (e) { console.error('initSnow:', e); }
  try { initActionDelegation(); } catch (e) { console.error('initActionDelegation:', e); }
  loadCurrentUser();
});

// ---------------- Делегирование действий (вместо inline onclick) ----------------

function initActionDelegation() {
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    switch (el.dataset.action) {
      case 'logout':
        logout();
        break;
      case 'set-my-rank':
        setMyRank();
        break;
      case 'game-link':
        linkGameProfile();
        break;
      case 'game-unlink':
        unlinkGameProfile();
        break;
      case 'scroll-verify': {
        const box = document.getElementById('game-verify-box');
        if (box) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
        break;
      }
    }
  });

  // Enter в полях привязки игрового профиля — отправить проверку
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target) return;
    if (e.target.id === 'game-nick-input' || e.target.id === 'game-password-input') {
      e.preventDefault();
      linkGameProfile();
    }
  });
}

// ---------------- Проверка игрового профиля ----------------
// Торговля на рынке доступна только после привязки ника с игрового сервера.
// Если задан адрес игрового сервера (GAME_SERVER_URL), сайт проверяет профиль
// через вход в игру: ник + игровой пароль. Иначе — по наличию игрока в игре.

let gameVerifyConfig = null;

async function loadGameVerifyConfig() {
  if (gameVerifyConfig) return gameVerifyConfig;
  try {
    const res = await apiFetch(`${CONFIG.apiUrl}/game/verify-config`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    // Кешируем только успешный ответ — при ошибке попробуем в следующий раз
    if (data && typeof data === 'object') {
      gameVerifyConfig = data;
      return gameVerifyConfig;
    }
  } catch {
    /* сеть/сервер недоступен — не кешируем, форма останется доступной */
  }
  return null;
}

async function renderGameVerify() {
  const box = document.getElementById('game-verify-content');
  if (!box) return;

  if (!currentUser) {
    box.innerHTML = `
      <p style="color: var(--muted); font-size: 14px;">
        Войдите в аккаунт, чтобы привязать игровой профиль — без него торговля на рынке закрыта.
      </p>
      <a href="/login?redirect=/market" class="btn btn-sm btn-outline" style="margin-top: 12px;">Войти</a>`;
    return;
  }

  if (currentUser.gameNickname) {
    box.innerHTML = `
      <div class="game-verify-row">
        <span class="status on">Подтверждён</span>
        <strong>${escapeHtml(currentUser.gameNickname)}</strong>
        <span style="color: var(--muted); font-size: 13px;">— торговля доступна</span>
        <button class="btn btn-sm btn-ghost" data-action="game-unlink">Отвязать</button>
      </div>`;
    return;
  }

  const config = await loadGameVerifyConfig();
  const requiresPassword = Boolean(config && config.requiresPassword);

  box.innerHTML = `
    <p style="color: var(--muted); font-size: 13.5px; margin-bottom: 12px;">
      ${requiresPassword
        ? 'Чтобы торговать, подтвердите игровой профиль: введите ник и пароль, с которыми вы входите на игровой сервер RASEIU. Сайт проверит вход в игру и привяжет профиль.'
        : 'Чтобы торговать, подтвердите игровой профиль: введите ник, с которым вы заходите на игровой сервер RASEIU. Профиль должен существовать в игре.'}
    </p>
    <div class="game-verify-row">
      <input type="text" id="game-nick-input" maxlength="24" placeholder="Например: John_Doe" autocomplete="off" class="game-nick-input">
      ${requiresPassword
        ? '<input type="password" id="game-password-input" maxlength="64" placeholder="Пароль от игры" autocomplete="off" class="game-nick-input">'
        : ''}
      <button class="btn btn-sm btn-primary" data-action="game-link">Проверить профиль</button>
    </div>
    <div id="game-verify-msg" class="rank-msg"></div>`;
}

async function linkGameProfile() {
  const input = document.getElementById('game-nick-input');
  const passwordInput = document.getElementById('game-password-input');
  const msg = document.getElementById('game-verify-msg');
  if (!input) return;
  const nickname = input.value.trim();
  const password = passwordInput ? passwordInput.value : '';

  if (!nickname) {
    if (msg) {
      msg.textContent = 'Введите ник с игрового сервера.';
      msg.className = 'rank-msg err';
    }
    return;
  }

  if (msg) {
    msg.textContent = 'Проверка...';
    msg.className = 'rank-msg';
  }

  try {
    const res = await apiFetch(`${CONFIG.apiUrl}/game/link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname, password }),
    });
    const data = await res.json();

    if (res.ok) {
      if (msg) {
        msg.textContent = `Профиль ${data.nickname} подтверждён`;
        msg.className = 'rank-msg ok';
      }
      await loadCurrentUser();
    } else if (msg) {
      msg.textContent = data.error || 'Ошибка проверки';
      msg.className = 'rank-msg err';
    }
  } catch {
    if (msg) {
      msg.textContent = 'Сервер недоступен';
      msg.className = 'rank-msg err';
    }
  }
}

async function unlinkGameProfile() {
  if (!confirm('Отвязать игровой профиль? Торговля станет недоступна.')) return;
  try {
    const res = await apiFetch(`${CONFIG.apiUrl}/game/unlink`, { method: 'POST' });
    if (res.ok) {
      await loadCurrentUser();
    }
  } catch {
    /* ignore */
  }
}

// ---------------- Зимний снегопад ----------------

const SNOW_FLAKES = ['❄', '❅', '❆', '•'];

function initSnow() {
  if (document.getElementById('snow-layer')) return;
  // Уважаем системную настройку «меньше движения»
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const layer = document.createElement('div');
  layer.className = 'snow-layer';
  layer.id = 'snow-layer';
  layer.setAttribute('aria-hidden', 'true');

  const count = window.innerWidth < 700 ? 22 : 45;
  const frag = document.createDocumentFragment();

  for (let i = 0; i < count; i++) {
    const flake = document.createElement('span');
    flake.className = 'flake';
    flake.textContent = SNOW_FLAKES[Math.floor(Math.random() * SNOW_FLAKES.length)];
    const size = 6 + Math.random() * 14;
    const duration = 9 + Math.random() * 14;
    flake.style.left = `${Math.random() * 100}%`;
    flake.style.fontSize = `${size}px`;
    flake.style.opacity = String(0.35 + Math.random() * 0.5);
    flake.style.animationDuration = `${duration}s`;
    flake.style.animationDelay = `-${Math.random() * duration}s`;
    flake.style.setProperty('--drift', `${(Math.random() * 120 - 60).toFixed(0)}px`);
    frag.appendChild(flake);
  }

  layer.appendChild(frag);
  document.body.appendChild(layer);
}

// ---------------- Боковое меню ----------------

function initSidebar() {
  // Не дублируем
  if (document.getElementById('sidebar')) return;

  const aside = document.createElement('aside');
  aside.className = 'sidebar';
  aside.id = 'sidebar';

  const backdrop = document.createElement('div');
  backdrop.className = 'sidebar-backdrop';
  backdrop.id = 'sidebar-backdrop';

  aside.innerHTML = `
    <a href="/" class="sidebar-brand">
      <svg viewBox="0 0 64 64" aria-hidden="true">
        <defs>
          <linearGradient id="sb-g" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#ffc93c"/>
            <stop offset="1" stop-color="#ff5e3a"/>
          </linearGradient>
        </defs>
        <rect width="64" height="64" rx="16" fill="url(#sb-g)"/>
        <circle cx="32" cy="24" r="10" fill="#fff3d6" opacity=".9"/>
        <path d="M29 58 C29 46 27 38 31 28 L35 28 C33 38 33 46 35 58 Z" fill="#201409"/>
        <g fill="#201409" transform="translate(33,27)">
          <path d="M0 0 C-8 -6 -18 -5 -23 1 C-14 -2 -7 -1 -1 4 Z"/>
          <path d="M0 0 C8 -6 18 -5 23 1 C14 -2 7 -1 1 4 Z"/>
          <path d="M0 0 C-6 -9 -3 -18 2 -22 C0 -14 1 -7 3 -2 Z"/>
        </g>
      </svg>
      <div><span class="logo-text">RASEIU</span></div>
    </a>
    <nav class="sidebar-nav" id="sidebar-nav"></nav>
    <div class="sidebar-footer" id="sidebar-footer"></div>
  `;

  document.body.insertBefore(backdrop, document.body.firstChild);
  document.body.insertBefore(aside, document.body.firstChild);
  document.body.classList.add('has-sidebar');

  backdrop.addEventListener('click', closeSidebar);

  // Горячая зона у левого края: при наведении меню открывается
  const hotzone = document.createElement('div');
  hotzone.className = 'sidebar-hotzone';
  hotzone.id = 'sidebar-hotzone';
  document.body.insertBefore(hotzone, document.body.firstChild);

  let hoverTimer = null;
  hotzone.addEventListener('mouseenter', () => {
    if (window.innerWidth < 1024) return; // на мобильных — по клику
    aside.classList.add('open');
    clearTimeout(hoverTimer);
  });
  aside.addEventListener('mouseleave', () => {
    if (window.innerWidth < 1024) return;
    hoverTimer = setTimeout(() => aside.classList.remove('open'), 180);
  });
  aside.addEventListener('mouseenter', () => clearTimeout(hoverTimer));

  // Бургер в шапку
  const headerInner = document.querySelector('.header-inner');
  if (headerInner && !headerInner.querySelector('.burger')) {
    const burger = document.createElement('button');
    burger.className = 'burger';
    burger.type = 'button';
    burger.setAttribute('aria-label', 'Меню');
    burger.innerHTML = '☰';
    burger.addEventListener('click', toggleSidebar);
    headerInner.insertBefore(burger, headerInner.firstChild);
  }

  renderSidebarNav();
}

function renderSidebarNav() {
  const nav = document.getElementById('sidebar-nav');
  if (!nav) return;

  const path = window.location.pathname;
  const isStaff = currentUser && currentUser.rankLevel >= 15;

  const items = [
    { group: 'Сообщество' },
    { href: '/game', icon: '🎮', label: 'Игровой сервер' },
    { href: '/stocks', icon: '📈', label: 'Рынок акций' },
    { href: '/market', icon: '🛒', label: 'Торговая площадка' },
    { group: 'Аккаунт' },
    { href: '/account', icon: '👤', label: 'Личный кабинет' },
  ];

  if (isStaff) {
    items.push({ group: 'Управление' });
    items.push({ href: '/admin', icon: '🛡️', label: 'Админ-панель' });
  }

  items.push({ group: 'Ссылки' });
  items.push({ href: CONFIG.forumUrl, icon: '💬', label: 'Форум', external: true });

  nav.innerHTML = items.map((item) => {
    if (item.group) return `<div class="sidebar-label">${item.group}</div>`;
    const active = item.href === path ? ' active' : '';
    const ext = item.external ? '<span class="ext">↗</span>' : '';
    const target = item.external ? ' target="_blank" rel="noopener"' : '';
    return `<a class="sidebar-link${active}" href="${item.href}"${target}>
      <span class="ico">${item.icon}</span><span>${item.label}</span>${ext}
    </a>`;
  }).join('');

  renderSidebarFooter();
}

function renderSidebarFooter() {
  const footer = document.getElementById('sidebar-footer');
  if (!footer) return;

  if (currentUser) {
    const gb = currentUser.gameBalance || { bc: 0, rub: 0 };
    footer.innerHTML = `
      <div class="sidebar-user">
        <div class="avatar">${escapeHtml(currentUser.username.charAt(0).toUpperCase())}</div>
        <div style="min-width:0;">
          <div class="uname">${escapeHtml(currentUser.username)}</div>
          <div class="sidebar-balance">BC: ${formatNumber(gb.bc)}</div>
          <div class="sidebar-balance">₽: ${formatNumber(gb.rub)}</div>
        </div>
      </div>
      <button class="sidebar-logout" data-action="logout">🚪 Выйти</button>
    `;
  } else {
    footer.innerHTML = `
      <a href="/login" class="sidebar-link"><span class="ico">🔑</span><span>Войти</span></a>
      <a href="/register" class="sidebar-link"><span class="ico">✨</span><span>Регистрация</span></a>
    `;
  }
}

function toggleSidebar() {
  document.getElementById('sidebar')?.classList.toggle('open');
  document.getElementById('sidebar-backdrop')?.classList.toggle('show');
}

function closeSidebar() {
  document.getElementById('sidebar')?.classList.remove('open');
  document.getElementById('sidebar-backdrop')?.classList.remove('show');
}

// ---------------- Шапка ----------------

function initHeader() {
  // Все ссылки на форум берутся из CONFIG (единая точка настройки)
  document.querySelectorAll('a[href*="samp.date"]').forEach((link) => {
    link.href = CONFIG.forumUrl;
  });
}

// ---------------- Загрузка пользователя ----------------

// fetch с таймаутом: не даём странице «зависнуть» в загрузке
async function apiFetch(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function loadCurrentUser() {
  try {
    const res = await apiFetch(`${CONFIG.apiUrl}/me`);
    const data = await res.json();
    currentUser = data.user;
  } catch (err) {
    console.error('Ошибка загрузки пользователя:', err);
    currentUser = null;
    showNetworkError();
  }

  updateHeaderAuth();
  updateAccountPage();
  try { renderSidebarNav(); } catch (e) { console.error('renderSidebarNav:', e); }
  renderGameVerify().catch((e) => console.error('renderGameVerify:', e));
  if (typeof window.onGameProfileLinked === 'function') {
    try { window.onGameProfileLinked(); } catch (e) { console.error('onGameProfileLinked:', e); }
  }

  // Уже авторизован — нечего делать на формах входа/регистрации
  const path = window.location.pathname;
  if (currentUser && (path === '/login' || path === '/register')) {
    window.location.replace('/account');
  }
}

// Сообщение, если сервер недоступен
function showNetworkError() {
  const box = document.getElementById('account-content');
  if (!box) return;
  box.innerHTML = `
    <div class="empty">
      <div class="big">🔌</div>
      <h3>Нет связи с сервером</h3>
      <p>Проверьте, что сервер запущен, и обновите страницу.</p>
    </div>
  `;
}

// ---------------- Обновление шапки ----------------

function updateHeaderAuth() {
  // Блок авторизации больше не выводится в шапке —
  // всё управление в боковом меню (renderSidebarFooter)
  const authContainer = document.getElementById('header-auth');
  if (authContainer) authContainer.remove();
}

// ---------------- Обновление страницы аккаунта ----------------

function updateAccountPage() {
  const accountContent = document.getElementById('account-content');
  if (!accountContent) return;

  if (!currentUser) {
    window.location.replace('/login?redirect=/account');
    return;
  }

  const balance = formatBalance(currentUser.balance);
  const gameBalance = currentUser.gameBalance || { bc: 0, rub: 0 };
  const createdDate = new Date(currentUser.createdAt).toLocaleDateString('ru-RU', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  const rank = currentUser.rank || 'Пользователь';
  const rankLevel = currentUser.rankLevel || 0;
  const svc = currentUser.service || null;
  const svcClass = svc
    ? (svc.id === 'premiumvip' ? 'svc-premium' : svc.id === 'goldvip' ? 'svc-gold' : 'svc-vip')
    : '';
  const svcExpire = svc
    ? (svc.expiresAt
      ? `до ${new Date(svc.expiresAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })}`
      : 'бессрочно')
    : '';

  accountContent.innerHTML = `
    ${svc ? `
    <div class="panel" style="margin-bottom: 18px;">
      <h3>🎖️ Активная услуга</h3>
      <div class="svc-account-row">
        <span class="svc-badge ${svcClass}">${escapeHtml(svc.name)}</span>
        <span class="svc-account-meta">
          ${escapeHtml(svcExpire)}${svc.daysLeft !== null && svc.daysLeft !== undefined ? ` · осталось ${Number(svc.daysLeft)} дн.` : ''}
        </span>
      </div>
    </div>` : ''}
    <div class="account-grid">
      <div>
        <div class="card profile-card">
          <div class="avatar avatar-xl">${escapeHtml(currentUser.username.charAt(0).toUpperCase())}</div>
          <h2>${escapeHtml(currentUser.username)}</h2>
          <div class="rank-badge ${rankLevel > 0 ? 'rank-staff' : ''}" style="margin: 10px auto 8px;">
            ${escapeHtml(rank)}
          </div>
          <p class="since">На сервере с ${createdDate}</p>
        </div>

        <div class="card balance-card" style="margin-top: 18px;">
          <div class="label">Игровой баланс</div>
          <div class="balance-split">
            <div class="balance-split-item">
              <div class="balance-split-label">BC</div>
              <div class="balance-split-value">${formatNumber(gameBalance.bc)}</div>
            </div>
            <div class="balance-split-item">
              <div class="balance-split-label">Руб</div>
              <div class="balance-split-value">${formatNumber(gameBalance.rub)} ₽</div>
            </div>
          </div>
          <div class="note" style="margin-top: 10px;">
            ${currentUser.gameNickname
              ? `Синхронизировано с игрой · ${escapeHtml(currentUser.gameNickname)}`
              : 'Привяжите игровой профиль, чтобы видеть баланс из игры'}
          </div>
        </div>
      </div>

      <div>
        <div class="panel">
          <h3>🛡️ Должность</h3>
          <div class="rank-row">
            <div>
              <div class="rank-name">${escapeHtml(rank)}</div>
              <div class="rank-desc">Уровень доступа: ${rankLevel}</div>
            </div>
            <div class="rank-level">${rankLevel}</div>
          </div>
          ${rankLevel >= 100 ? renderRankEditor(rankLevel) : `
          <p class="rank-hint">
            Должности выдаются администрацией проекта.
          </p>`}
        </div>

        <div class="panel">
          <h3>🎮 Игровая статистика</h3>
          ${renderGameStats(currentUser)}
        </div>

        <div class="panel">
          <h3>⚙️ Настройки аккаунта</h3>
          <p style="color: var(--muted); font-size: 14px; margin-bottom: 16px;">
            Управление паролем и настройками профиля будет доступно позже
          </p>
          <button class="btn btn-sm btn-ghost" disabled>Сменить пароль</button>
        </div>
      </div>
    </div>
  `;
}

// Статистика игрока с игрового сервера (в личном кабинете привязанного акка)
function renderGameStats(user) {
  const gs = user && user.gameStats;
  if (!user || !user.gameNickname) {
    return `
      <div class="empty">
        <div class="big">🔗</div>
        <h3>Профиль не привязан</h3>
        <p>Войдите через игровой сервер или привяжите ник — и здесь появится ваша статистика из игры.</p>
      </div>`;
  }
  if (!gs) {
    return `
      <div class="empty">
        <div class="big">📡</div>
        <h3>Данных пока нет</h3>
        <p>Игрок ${escapeHtml(user.gameNickname)} ещё не передал статистику на сайт. Зайдите в игру и обновите страницу.</p>
      </div>`;
  }
  const kd = Number(gs.deaths) > 0
    ? (Number(gs.kills) / Number(gs.deaths)).toFixed(2)
    : Number(gs.kills || 0).toFixed(2);
  const lastSeen = gs.lastSeen
    ? new Date(gs.lastSeen).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : '—';
  const rows = [
    ['Ник в игре', escapeHtml(gs.nickname)],
    ['Уровень', Number(gs.level) || 1],
    ['Часов в игре', (Number(gs.hoursPlayed) || 0).toFixed(1)],
    ['Убийств', Number(gs.kills) || 0],
    ['Смертей', Number(gs.deaths) || 0],
    ['K / D', kd],
    ['Фракция', escapeHtml(gs.faction || '—')],
    ['Последний вход', escapeHtml(lastSeen)],
  ];
  return `
    <div class="stats-strip" style="margin-bottom: 14px;">
      <div class="stat-box">
        <div class="stat-num">${Number(gs.level) || 1}</div>
        <div class="stat-label">Уровень</div>
      </div>
      <div class="stat-box">
        <div class="stat-num">${(Number(gs.hoursPlayed) || 0).toFixed(1)}</div>
        <div class="stat-label">Часов в игре</div>
      </div>
      <div class="stat-box">
        <div class="stat-num">${Number(gs.kills) || 0}</div>
        <div class="stat-label">Убийств</div>
      </div>
      <div class="stat-box">
        <div class="stat-num">${kd}</div>
        <div class="stat-label">K / D</div>
      </div>
    </div>
    <table class="table">
      <tbody>
        ${rows.map(([label, value]) => `
          <tr>
            <td style="color: var(--muted); width: 50%;">${label}</td>
            <td><strong>${value}</strong></td>
          </tr>`).join('')}
      </tbody>
    </table>`;
}

// ---------------- Панель Основателя (выдача должностей) ----------------

const RANKS = [
  { level: 100, name: 'Основатель' },
  { level: 99, name: 'Заместитель Основателя' },
  { level: 95, name: 'Руководитель' },
  { level: 90, name: 'Заместитель Руководителя' },
  { level: 85, name: 'Специальный Администратор' },
  { level: 80, name: 'Заместитель Спецального Администратора' },
  { level: 75, name: 'Главный Администратор' },
  { level: 70, name: 'Основной Заместитель Главного Администратора' },
  { level: 65, name: 'Заместитель Главного Администратора' },
  { level: 60, name: 'Куратор Администрации' },
  { level: 55, name: 'Главный следящий за госс' },
  { level: 50, name: 'Главный следящий за опг' },
  { level: 45, name: 'Заместитель Главного Следящего за госс' },
  { level: 40, name: 'Заместитель Главного Следящего за опг' },
  { level: 35, name: 'Старший Администратор' },
  { level: 30, name: 'Администратор' },
  { level: 25, name: 'Старший модератор' },
  { level: 20, name: 'Модератор' },
  { level: 15, name: 'Младший модератор' },
  { level: 0, name: 'Пользователь' },
];

function renderRankEditor(currentLevel) {
  return `
    <div class="rank-editor">
      <div class="rank-editor-title">⚡ Панель Основателя</div>
      <div class="rank-editor-row">
        <select id="my-rank-select" class="rank-select">
          ${RANKS.map(r => `<option value="${r.level}" ${r.level === currentLevel ? 'selected' : ''}>${r.level} — ${r.name}</option>`).join('')}
        </select>
        <button class="btn btn-sm btn-primary" data-action="set-my-rank">Применить</button>
      </div>
      <div id="rank-msg" class="rank-msg"></div>
    </div>
  `;
}

async function setMyRank() {
  const select = document.getElementById('my-rank-select');
  const msg = document.getElementById('rank-msg');
  if (!select) return;

  msg.textContent = 'Сохранение...';
  msg.className = 'rank-msg';

  try {
    const res = await apiFetch('/api/set-my-rank', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: Number(select.value) })
    });
    const data = await res.json();

    if (res.ok) {
      msg.textContent = `Готово: ${data.rank}`;
      msg.classList.add('ok');
      setTimeout(() => window.location.reload(), 800);
    } else {
      msg.textContent = data.error || 'Ошибка';
      msg.classList.add('err');
    }
  } catch {
    msg.textContent = 'Сервер недоступен';
    msg.classList.add('err');
  }
}

// ---------------- Подсветка навигации ----------------

function highlightNav() {
  const path = window.location.pathname;
  document.querySelectorAll('.nav a').forEach(link => {
    const href = link.getAttribute('href');
    if (href === path || (path === '/' && href === '/') || 
        (path.startsWith(href) && href !== '/')) {
      link.classList.add('active');
    }
  });
}

// ---------------- Подвал ----------------

function initFooter() {
  const year = new Date().getFullYear();
  const footer = document.getElementById('footer-year');
  if (footer) footer.textContent = year;
}

// ---------------- Действия ----------------

async function logout() {
  try {
    await apiFetch(`${CONFIG.apiUrl}/logout`, { method: 'POST' });
  } catch (err) {
    console.error('Ошибка выхода:', err);
  }
  currentUser = null;
  window.location.replace('/');
}

// ---------------- Утилиты ----------------

function formatBalance(balance) {
  return new Intl.NumberFormat('ru-RU', {
    style: 'currency',
    currency: 'RUB',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0
  }).format(balance);
}

function formatNumber(value) {
  return new Intl.NumberFormat('ru-RU', {
    maximumFractionDigits: 2
  }).format(Number(value) || 0);
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str == null ? '' : String(str);
  return div.innerHTML;
}

// ---------------- Форма входа ----------------

const loginForm = document.getElementById('login-form');
if (loginForm) {
  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const formData = new FormData(loginForm);
    const errorEl = document.getElementById('form-error');
    const submitBtn = loginForm.querySelector('button[type="submit"]');

    errorEl.classList.remove('show');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Вход...';

    try {
      const res = await apiFetch(`${CONFIG.apiUrl}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: formData.get('username'),
          password: formData.get('password')
        })
      });

      const data = await res.json();

      if (res.ok) {
        // Редирект на аккаунт или на страницу откуда пришли
        const params = new URLSearchParams(window.location.search);
        const redirect = params.get('redirect') || '/account';
        window.location.replace(redirect);
      } else {
        errorEl.textContent = data.error || 'Ошибка входа';
        errorEl.classList.add('show');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Войти';
      }
    } catch (err) {
      errorEl.textContent = 'Сервер недоступен. Проверьте, что он запущен.';
      errorEl.classList.add('show');
      submitBtn.disabled = false;
      submitBtn.textContent = 'Войти';
    }
  });
}

// ---------------- Форма входа через игровой сервер ----------------

const gameLoginForm = document.getElementById('game-login-form');
if (gameLoginForm) {
  gameLoginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const formData = new FormData(gameLoginForm);
    const errorEl = document.getElementById('game-login-error');
    const submitBtn = gameLoginForm.querySelector('button[type="submit"]');

    errorEl.classList.remove('show');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Проверка...';

    try {
      const res = await apiFetch(`${CONFIG.apiUrl}/game/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nickname: formData.get('nickname'),
          password: formData.get('password'),
        }),
      });

      const data = await res.json();

      if (res.ok) {
        const params = new URLSearchParams(window.location.search);
        const redirect = params.get('redirect');
        window.location.replace(redirect && redirect.startsWith('/') ? redirect : '/account');
      } else {
        errorEl.textContent = data.error || 'Ошибка входа';
        errorEl.classList.add('show');
        submitBtn.disabled = false;
        submitBtn.textContent = '🎮 Войти через сервер';
      }
    } catch {
      errorEl.textContent = 'Сервер недоступен. Проверьте, что он запущен.';
      errorEl.classList.add('show');
      submitBtn.disabled = false;
      submitBtn.textContent = '🎮 Войти через сервер';
    }
  });

  // Если проверка игровых аккаунтов явно отключена — прячем форму и поясняем.
  // При временной недоступности (cfg === null) форму не трогаем.
  loadGameVerifyConfig().then((cfg) => {
    if (cfg && cfg.verifyEnabled === false) {
      const form = document.getElementById('game-login-form');
      const err = document.getElementById('game-login-error');
      if (form) form.style.display = 'none';
      if (err) {
        err.textContent = 'Вход через игровой сервер пока не настроен. Используйте обычный вход.';
        err.classList.add('show');
      }
    }
  });
}

// ---------------- Форма регистрации ----------------

const registerForm = document.getElementById('register-form');
if (registerForm) {
  registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const formData = new FormData(registerForm);
    const errorEl = document.getElementById('form-error');
    const successEl = document.getElementById('form-success');
    const submitBtn = registerForm.querySelector('button[type="submit"]');

    errorEl.classList.remove('show');
    successEl.classList.remove('show');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Регистрация...';

    try {
      const res = await apiFetch(`${CONFIG.apiUrl}/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: formData.get('username'),
          password: formData.get('password')
        })
      });

      const data = await res.json();

      if (res.ok) {
        successEl.textContent = 'Аккаунт создан! Переходим в личный кабинет...';
        successEl.classList.add('show');
        setTimeout(() => {
          window.location.replace('/account');
        }, 800);
      } else {
        errorEl.textContent = data.error || 'Ошибка регистрации';
        errorEl.classList.add('show');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Зарегистрироваться';
      }
    } catch (err) {
      errorEl.textContent = 'Сервер недоступен. Проверьте, что он запущен.';
      errorEl.classList.add('show');
      submitBtn.disabled = false;
      submitBtn.textContent = 'Зарегистрироваться';
    }
  });
}