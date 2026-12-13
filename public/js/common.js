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
  try { initHeader(); } catch (e) { console.error('initHeader:', e); }
  try { initFooter(); } catch (e) { console.error('initFooter:', e); }
  try { highlightNav(); } catch (e) { console.error('highlightNav:', e); }
  loadCurrentUser();
});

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
  const authContainer = document.getElementById('header-auth');
  if (!authContainer) return;

  if (currentUser) {
    const balance = formatBalance(currentUser.balance);
    const initial = currentUser.username.charAt(0).toUpperCase();
    authContainer.innerHTML = `
      <div class="user-chip">
        <div class="avatar">${escapeHtml(initial)}</div>
        <span class="uname">${escapeHtml(currentUser.username)}</span>
      </div>
      <div class="balance">${balance}</div>
      <button class="btn btn-sm btn-ghost" onclick="logout()">Выйти</button>
    `;
  } else {
    authContainer.innerHTML = `
      <a href="/login" class="btn btn-sm btn-ghost">Войти</a>
      <a href="/register" class="btn btn-sm btn-primary">Регистрация</a>
    `;
  }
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
  const createdDate = new Date(currentUser.createdAt).toLocaleDateString('ru-RU', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  const rank = currentUser.rank || 'Пользователь';
  const rankLevel = currentUser.rankLevel || 0;

  accountContent.innerHTML = `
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
          <div class="label">Баланс</div>
          <div class="value">${balance}</div>
          <div class="note">Пополнение в разработке</div>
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
          <h3>🎮 Мои серверы</h3>
          <div class="empty">
            <div class="big">🚧</div>
            <h3>Игровая активность</h3>
            <p>Статистика появится после запуска серверов</p>
          </div>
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
        <button class="btn btn-sm btn-primary" onclick="setMyRank()">Применить</button>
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

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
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