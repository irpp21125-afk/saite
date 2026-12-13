'use strict';

/**
 * Удаляет тестовые аккаунты и сбрасывает ранги.
 * Оставляет только реальных игроков с рангом 0,
 * чтобы Основателя можно было выдать через консоль браузера.
 *
 * Запуск: node scripts/cleanup-test-users.js
 */

const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync(path.join(__dirname, '..', 'data', 'site.db'));

const TEST_USERS = ['CJ_Johnson', 'Test_User1', 'Founder1', 'JsonUser', 'ClaimTest'];

const before = db.prepare('SELECT id, username, rank_level FROM users').all();
console.log('До:', before.map((u) => `${u.username}(${u.rank_level})`).join(', ') || '(пусто)');

const placeholders = TEST_USERS.map(() => '?').join(',');
db.prepare(`DELETE FROM users WHERE username IN (${placeholders})`).run(...TEST_USERS);
db.prepare('UPDATE users SET rank_level = 0').run();
db.prepare('DELETE FROM sessions').run();

const after = db.prepare('SELECT id, username, rank_level FROM users').all();
console.log('После:', after.map((u) => `${u.username}(${u.rank_level})`).join(', ') || '(пусто)');
console.log('\nГотово. Теперь Основателя можно выдать через консоль браузера.');