// Временный тест: проверяет fallback на JSON-хранилище,
// имитируя хостинг без поддержки node:sqlite
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');

const DATA_FILE = path.join(__dirname, 'data.json');
if (fs.existsSync(DATA_FILE)) fs.unlinkSync(DATA_FILE);

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'node:sqlite') throw new Error('симуляция: модуль недоступен');
  return originalLoad.apply(this, arguments);
};

process.env.PORT = '3100';
require('./server.js');

// Даём серверу подняться, затем гоняем сценарий
setTimeout(async () => {
  const base = 'http://localhost:3100';
  const cookie = { value: '' };

  async function req(method, urlPath, body) {
    const res = await fetch(base + urlPath, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(cookie.value ? { Cookie: cookie.value } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const setCookie = res.headers.getSetCookie?.() || [];
    for (const c of setCookie) cookie.value = c.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  }

  console.log('\n=== Тест JSON-хранилища ===');
  const reg = await req('POST', '/api/register', { username: 'JsonTester', password: 'secret123' });
  console.log(`регистрация: ${reg.status}`);

  const me = await req('GET', '/api/me');
  console.log(`профиль: ${me.data.user?.username}, ранг=${me.data.user?.rankLevel}`);

  // Назначаем ранг напрямую через хранилище
  const store = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  const user = store.users.find(u => u.username === 'JsonTester');
  user.rank_level = 100;
  fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));

  console.log(`data.json создан: ${fs.existsSync(DATA_FILE)}`);
  console.log(`пользователей в файле: ${store.users.length}`);

  process.exit(0);
}, 1500);