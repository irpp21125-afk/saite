/* Доска объявлений: просмотр и редактирование (для модераторов) */
(function () {
  'use strict';

  const EDIT_LEVEL = 15; // Младший модератор и выше
  let editingId = null;

  function canEdit() {
    return currentUser && currentUser.rankLevel >= EDIT_LEVEL;
  }

  async function loadAnnouncements() {
    const list = document.getElementById('ann-list');
    if (!list) return;
    try {
      const res = await fetch('/api/announcements');
      const items = await res.json();

      const createBox = document.getElementById('create-btn-box');
      if (createBox) createBox.style.display = canEdit() ? 'block' : 'none';

      if (!items.length) {
        list.innerHTML = `
          <div class="empty">
            <div class="big">📢</div>
            <h3>Объявлений пока нет</h3>
            <p>${canEdit() ? 'Создайте первое объявление кнопкой выше.' : 'Следите за обновлениями.'}</p>
          </div>`;
        return;
      }

      list.innerHTML = items.map((a) => {
        const created = new Date(a.created_at);
        const date = created.toLocaleString('ru-RU', {
          day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
        });
        const edited = a.updated_at !== a.created_at ? ' · изменено' : '';
        const id = Number(a.id);
        return `
          <div class="ann-item${a.pinned ? ' pinned' : ''}">
            <div class="ann-head">
              <span class="ann-title">${escapeHtml(a.title)}</span>
              ${a.pinned ? '<span class="ann-pin">ЗАКРЕПЛЕНО</span>' : ''}
              <span class="ann-meta">${escapeHtml(a.author)} · ${escapeHtml(date)}${edited}</span>
            </div>
            <div class="ann-body">${escapeHtml(a.body)}</div>
            ${canEdit() ? `
              <div class="ann-actions">
                <button class="btn btn-sm btn-ghost" data-action="edit" data-id="${id}">✏️ Изменить</button>
                <button class="btn btn-sm btn-danger-ghost" data-action="remove" data-id="${id}">🗑️ Удалить</button>
              </div>` : ''}
          </div>`;
      }).join('');
    } catch {
      list.innerHTML = `<div class="empty"><div class="big">❌</div><h3>Ошибка загрузки</h3></div>`;
    }
  }

  async function startEdit(id) {
    const res = await fetch('/api/announcements');
    const items = await res.json();
    const item = items.find((a) => Number(a.id) === Number(id));
    if (!item) return;

    editingId = Number(id);
    document.getElementById('editor-box').style.display = 'block';
    document.getElementById('editor-title').textContent = '✏️ Редактирование объявления';
    document.getElementById('ann-title').value = item.title;
    document.getElementById('ann-body').value = item.body;
    document.getElementById('ann-pinned').checked = Boolean(item.pinned);
    document.getElementById('save-btn').textContent = 'Сохранить';
    document.getElementById('cancel-btn').style.display = 'inline-flex';
    document.getElementById('create-btn-box').style.display = 'none';
    document.getElementById('editor-box').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function startCreate() {
    editingId = null;
    document.getElementById('editor-box').style.display = 'block';
    document.getElementById('editor-title').textContent = '📝 Новое объявление';
    document.getElementById('ann-title').value = '';
    document.getElementById('ann-body').value = '';
    document.getElementById('ann-pinned').checked = false;
    document.getElementById('save-btn').textContent = 'Опубликовать';
    document.getElementById('cancel-btn').style.display = 'inline-flex';
    document.getElementById('create-btn-box').style.display = 'none';
    document.getElementById('editor-box').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function cancelEdit() {
    editingId = null;
    document.getElementById('editor-box').style.display = 'none';
    document.getElementById('create-btn-box').style.display = canEdit() ? 'block' : 'none';
    document.getElementById('editor-msg').textContent = '';
  }

  async function saveAnnouncement() {
    const msg = document.getElementById('editor-msg');
    const title = document.getElementById('ann-title').value.trim();
    const body = document.getElementById('ann-body').value.trim();
    const pinned = document.getElementById('ann-pinned').checked;

    msg.textContent = 'Сохранение...';
    msg.style.color = 'var(--muted)';

    try {
      const url = editingId ? `/api/announcements/${Number(editingId)}` : '/api/announcements';
      const method = editingId ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, body, pinned }),
      });
      const data = await res.json();

      if (res.ok) {
        msg.textContent = 'Готово';
        msg.style.color = 'var(--green)';
        cancelEdit();
        await loadAnnouncements();
      } else {
        msg.textContent = data.error || 'Ошибка';
        msg.style.color = 'var(--red)';
      }
    } catch {
      msg.textContent = 'Сервер недоступен';
      msg.style.color = 'var(--red)';
    }
  }

  async function removeAnnouncement(id) {
    if (!confirm('Удалить объявление?')) return;
    try {
      const res = await fetch(`/api/announcements/${Number(id)}`, { method: 'DELETE' });
      if (res.ok) await loadAnnouncements();
      else alert('Ошибка удаления');
    } catch {
      alert('Сервер недоступен');
    }
  }

  // Делегирование кликов вместо inline onclick (требование строгого CSP)
  document.addEventListener('click', (e) => {
    const target = e.target.closest('[data-action]');
    if (target) {
      const action = target.dataset.action;
      const id = Number(target.dataset.id);
      if (action === 'edit') return startEdit(id);
      if (action === 'remove') return removeAnnouncement(id);
    }
    if (e.target.closest('#save-btn')) return saveAnnouncement();
    if (e.target.closest('#cancel-btn')) return cancelEdit();
    if (e.target.closest('#create-btn')) return startCreate();
  });

  // Ждём, пока common.js определит текущего пользователя
  window.addEventListener('load', () => setTimeout(loadAnnouncements, 300));
})();
