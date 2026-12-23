/* Вход через игровой сервер — отдельный скрипт для страницы /login.
   Работает независимо от common.js: сам проверяет доступность проверки аккаунтов
   и сам отправляет форму. Устойчив к сбоям сети и к расширениям браузера. */
(function () {
  'use strict';

  const form = document.getElementById('game-login-form');
  if (!form) return;

  const errorEl = document.getElementById('game-login-error');

  function showError(text) {
    if (!errorEl) return;
    errorEl.textContent = text;
    errorEl.classList.add('show');
  }

  function clearError() {
    if (errorEl) errorEl.classList.remove('show');
  }

  // Проверяем, настроена ли проверка игровых аккаунтов.
  // Если запрос не прошёл (сеть/сервер) — форму НЕ прячем: пусть пользователь попробует.
  fetch('/api/game/verify-config', { cache: 'no-store' })
    .then((res) => (res.ok ? res.json() : null))
    .then((cfg) => {
      if (cfg && cfg.verifyEnabled === false) {
        form.style.display = 'none';
        showError('Вход через игровой сервер пока не настроен. Используйте обычный вход.');
      }
    })
    .catch(() => { /* сеть недоступна — оставляем форму видимой */ });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearError();

    const formData = new FormData(form);
    const nickname = String(formData.get('nickname') || '').trim();
    const password = String(formData.get('password') || '');

    if (!nickname) {
      showError('Введите ник с игрового сервера.');
      return;
    }
    if (!password) {
      showError('Введите пароль от игрового аккаунта.');
      return;
    }

    const submitBtn = form.querySelector('button[type="submit"]');
    const originalText = submitBtn ? submitBtn.textContent : '';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Проверка...';
    }

    try {
      const res = await fetch('/api/game/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname, password }),
      });
      const data = await res.json();

      if (res.ok) {
        // Успех — в личный кабинет
        const params = new URLSearchParams(window.location.search);
        const redirect = params.get('redirect');
        window.location.replace(redirect && redirect.startsWith('/') ? redirect : '/account');
        return;
      }

      showError(data && data.error ? data.error : 'Ошибка входа');
    } catch {
      showError('Сервер недоступен. Проверьте подключение и попробуйте ещё раз.');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = originalText || '🎮 Войти через сервер';
      }
    }
  });
})();