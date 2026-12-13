'use strict';

/**
 * Назначение должности игроку.
 *
 * Использование:
 *   node scripts/set-rank.js <ник> <уровень>
 *   node scripts/set-rank.js <ник>          — показать текущую должность
 *   node scripts/set-rank.js --list         — список всех должностей
 *
 * Примеры:
 *   node scripts/set-rank.js CJ_Johnson 100
 *   node scripts/set-rank.js CJ_Johnson 30
 *   node scripts/set-rank.js CJ_Johnson 0
 */

const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const RANKS = require('../ranks.json');

const dbPath = path.join(__dirname, '..', 'data', 'site.db');
const db = new DatabaseSync(dbPath);

function findRank(level) {
  return RANKS.find((r) => r.level === Number(level));
}

function listRanks() {
  console.log('Должности проекта:');
  for (const rank of RANKS) {
    console.log(`  ${String(rank.level).padStart(3)} — ${rank.name}`);
  }
}

function main() {
  const [first, second] = process.argv.slice(2);

  if (!first || first === '--list' || first === '-l') {
    listRanks();
    return;
  }

  const username = first;

  if (second === undefined) {
    const user = db.prepare('SELECT username, rank_level FROM users WHERE username = ?').get(username);
    if (!user) {
      console.log(`Игрок "${username}" не найден.`);
      return;
    }
    const rank = findRank(user.rank_level);
    console.log(`${user.username}: ${rank ? rank.name : 'Пользователь'} (уровень ${user.rank_level})`);
    return;
  }

  const level = Number(second);
  const rank = findRank(level);
  if (!rank) {
    console.log(`Неверный уровень: ${second}. Допустимые: ${RANKS.map((r) => r.level).join(', ')}`);
    return;
  }

  const user = db.prepare('SELECT id, username FROM users WHERE username = ?').get(username);
  if (!user) {
    console.log(`Игрок "${username}" не найден.`);
    return;
  }

  db.prepare('UPDATE users SET rank_level = ? WHERE id = ?').run(rank.level, user.id);
  console.log(`Назначено: ${user.username} → ${rank.name} (уровень ${rank.level})`);
}

main();