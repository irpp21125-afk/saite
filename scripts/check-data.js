'use strict';

// Проверка корректности хранения кириллицы
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync(path.join(__dirname, '..', 'data', 'site.db'));

console.log('--- Объявления ---');
for (const a of db.prepare('SELECT id, title, author, pinned FROM announcements').all()) {
  console.log(`#${a.id} [${a.pinned ? 'закреплено' : 'обычное'}] «${a.title}» от ${a.author}`);
}

console.log('\n--- Пользователи ---');
for (const u of db.prepare('SELECT username, rank_level FROM users ORDER BY id').all()) {
  console.log(`${u.username} — уровень ${u.rank_level}`);
}