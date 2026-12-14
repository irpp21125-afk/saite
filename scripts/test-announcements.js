'use strict';

// Проверка API объявлений с корректным UTF-8
const BASE = 'http://localhost:3000';

async function main() {
  // Регистрация/вход
  const loginRes = await fetch(`${BASE}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'ModerTest', password: 'secret123' }),
  });
  const cookie = (loginRes.headers.getSetCookie?.() || [])[0]?.split(';')[0];
  console.log('вход:', loginRes.status, cookie ? 'cookie OK' : 'нет cookie');

  // Создание объявления
  const createRes = await fetch(`${BASE}/api/announcements`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Cookie: cookie },
    body: JSON.stringify({
      title: 'Открытие сервера RASEIU',
      body: 'Сервер откроется в ближайшее время. Ждём всех игроков!',
      pinned: true,
    }),
  });
  const created = await createRes.json();
  console.log('создание:', createRes.status, JSON.stringify(created));

  // Чтение списка
  const listRes = await fetch(`${BASE}/api/announcements`);
  const list = await listRes.json();
  console.log('\n--- Список объявлений ---');
  for (const a of list) {
    console.log(`#${a.id} [${a.pinned ? 'закреплено' : 'обычное'}] «${a.title}»`);
    console.log(`   ${a.body}`);
    console.log(`   автор: ${a.author}`);
  }

  // Редактирование
  if (created.id) {
    const updRes = await fetch(`${BASE}/api/announcements/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json; charset=utf-8', Cookie: cookie },
      body: JSON.stringify({
        title: 'Открытие сервера (обновлено)',
        body: 'Теперь сервер работает! Заходите.',
        pinned: false,
      }),
    });
    console.log('\nредактирование:', updRes.status);
  }

  // Данные игрового сервера с ключом
  const gameRes = await fetch(`${BASE}/api/game/player`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Game-Key': 'change-me-game-key',
    },
    body: JSON.stringify({
      nickname: 'Test_Player',
      level: 7,
      money: 25000,
      hoursPlayed: 15.5,
      kills: 42,
      deaths: 11,
      faction: 'LSPD',
    }),
  });
  console.log('\nигра (с ключом):', gameRes.status);

  const badRes = await fetch(`${BASE}/api/game/player`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Game-Key': 'wrong' },
    body: JSON.stringify({ nickname: 'Hacker' }),
  });
  console.log('игра (неверный ключ):', badRes.status);

  const playersRes = await fetch(`${BASE}/api/game/players`);
  const players = await playersRes.json();
  console.log('игроков в базе:', players.length);
  for (const p of players) {
    console.log(`  ${p.nickname}: ур.${p.level}, ${p.money}$, ${p.hours_played}ч, K/D ${p.kills}/${p.deaths}, ${p.faction}`);
  }
}

main().catch((e) => { console.error('Ошибка:', e.message); process.exit(1); });