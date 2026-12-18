'use strict';

/**
 * Сайт сервера RASEIU (GTA).
 * Статика из /public + API аутентификации (сессии в cookie, хэш пароля scrypt).
 * База — встроенный SQLite (node:sqlite), файл создаётся в /data.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_COOKIE = 'sa_sid';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 дней
const FORUM_URL = 'https://whg130681.samp.date/index.php?forums';
const USERNAME_RE = /^[a-zA-Z0-9_]{3,24}$/;
// Ключ для интеграции с игровым сервером SA-MP.
// Задаётся переменной окружения GAME_API_KEY на хостинге.
const GAME_API_KEY = process.env.GAME_API_KEY || 'change-me-game-key';
// Адрес игрового сервера для проверки профиля по нику и паролю.
// Если не задан, игровой профиль проверяется только по наличию игрока
// в таблице game_players (данные присылает сам игровой сервер).
const GAME_SERVER_URL = String(process.env.GAME_SERVER_URL || '').replace(/\/+$/, '');
const GAME_VERIFY_TIMEOUT_MS = 8000;
// Автодонат: платёжный шлюз (если не задан — работает тестовый режим оплаты)
const PAYMENT_PROVIDER_URL = String(process.env.PAYMENT_PROVIDER_URL || '').replace(/\/+$/, '');
const PAYMENT_WEBHOOK_SECRET = process.env.PAYMENT_WEBHOOK_SECRET || GAME_API_KEY;

// ---------------- Хранилище данных ----------------
// Пытаемся использовать SQLite, если недоступен — fallback на JSON-файл

let db = null;
let jsonStore = null;
const DATA_FILE = path.join(__dirname, 'data.json');

try {
  const { DatabaseSync } = require('node:sqlite');
  const DATA_DIR = path.join(__dirname, 'data');
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new DatabaseSync(path.join(DATA_DIR, 'site.db'));
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      balance REAL NOT NULL DEFAULT 0,
      rank_level INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    )
  `);
  // Доска объявлений
  db.exec(`
    CREATE TABLE IF NOT EXISTS announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      author TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  // Заготовка под интеграцию с игровым сервером SA-MP
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_players (
      nickname TEXT PRIMARY KEY COLLATE NOCASE,
      user_id INTEGER,
      level INTEGER NOT NULL DEFAULT 1,
      money INTEGER NOT NULL DEFAULT 0,
      hours_played REAL NOT NULL DEFAULT 0,
      kills INTEGER NOT NULL DEFAULT 0,
      deaths INTEGER NOT NULL DEFAULT 0,
      faction TEXT,
      last_seen TEXT
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_servers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      host TEXT NOT NULL,
      port INTEGER NOT NULL,
      mode TEXT,
      max_players INTEGER NOT NULL DEFAULT 500,
      online INTEGER NOT NULL DEFAULT 0,
      is_online INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT
    )
  `);
  // Торговая площадка
  db.exec(`
    CREATE TABLE IF NOT EXISTS market_listings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      seller_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      seller_name TEXT NOT NULL,
      item_name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price REAL NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      category TEXT NOT NULL DEFAULT 'Разное',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS market_deals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      listing_id INTEGER NOT NULL,
      seller_id INTEGER NOT NULL,
      buyer_id INTEGER NOT NULL,
      buyer_name TEXT NOT NULL,
      item_name TEXT NOT NULL,
      price REAL NOT NULL,
      quantity INTEGER NOT NULL,
      created_at TEXT NOT NULL
    )
  `);
  // Рынок акций: акции добавляют админы, цена растёт сама по времени
  db.exec(`
    CREATE TABLE IF NOT EXISTS stocks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticker TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      base_price REAL NOT NULL DEFAULT 1,
      price REAL NOT NULL DEFAULT 1,
      growth_per_hour REAL NOT NULL DEFAULT 0.01,
      last_tick INTEGER NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS stock_holdings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      stock_id INTEGER NOT NULL REFERENCES stocks(id) ON DELETE CASCADE,
      quantity INTEGER NOT NULL DEFAULT 0,
      avg_price REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, stock_id)
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS stock_trades (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      username TEXT NOT NULL,
      stock_id INTEGER NOT NULL,
      ticker TEXT NOT NULL,
      side TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      price REAL NOT NULL,
      total REAL NOT NULL,
      created_at TEXT NOT NULL
    )
  `);
  // Автодонат: заказы на пополнение баланса и покупку донат-товаров
  db.exec(`
    CREATE TABLE IF NOT EXISTS donate_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      username TEXT NOT NULL,
      kind TEXT NOT NULL,
      package_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      amount_rub REAL NOT NULL,
      credit_amount REAL NOT NULL,
      game_nickname TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      provider TEXT NOT NULL DEFAULT 'test',
      sync_status TEXT NOT NULL DEFAULT 'none',
      sync_error TEXT,
      created_at TEXT NOT NULL,
      paid_at TEXT,
      synced_at TEXT
    )
  `);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  // Миграция: привязка игрового профиля к аккаунту сайта
  try {
    db.prepare('ALTER TABLE users ADD COLUMN game_nickname TEXT').run();
  } catch {
    /* колонка уже есть */
  }
  // Начальные записи серверов (если таблица пуста)
  const serverCount = db.prepare('SELECT COUNT(*) AS c FROM game_servers').get().c;
  if (Number(serverCount) === 0) {
    db.prepare('INSERT INTO game_servers (name, host, port, mode, max_players) VALUES (?, ?, ?, ?, ?)')
      .run('RASEIU: Classic', '127.0.0.1', 7777, 'RP', 500);
    db.prepare('INSERT INTO game_servers (name, host, port, mode, max_players) VALUES (?, ?, ?, ?, ?)')
      .run('RASEIU: Racing', '127.0.0.1', 7778, 'Гонки', 300);
  }
  console.log('✓ Используется SQLite');
} catch (err) {
  console.log('⚠ SQLite недоступен, использую JSON-хранилище');
  // Fallback: JSON-файл. Если ФС только для чтения — работаем в памяти.
  try {
    if (fs.existsSync(DATA_FILE)) {
      jsonStore = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      // Совместимость со старыми файлами
      jsonStore.announcements ||= [];
      jsonStore.gamePlayers ||= [];
      jsonStore.marketListings ||= [];
      jsonStore.marketDeals ||= [];
      jsonStore.stocks ||= [];
      jsonStore.stockHoldings ||= [];
      jsonStore.stockTrades ||= [];
      jsonStore.donateOrders ||= [];
      jsonStore.nextAnnouncementId ||= (jsonStore.announcements.length + 1);
    } else {
      jsonStore = { users: [], sessions: [], announcements: [], gamePlayers: [], nextId: 1, nextAnnouncementId: 1 };
      jsonStore.marketListings = [];
      jsonStore.marketDeals = [];
      jsonStore.stocks = [];
      jsonStore.stockHoldings = [];
      jsonStore.stockTrades = [];
      jsonStore.donateOrders = [];
    }
  } catch (fileErr) {
    console.log('⚠ Файл недоступен, данные хранятся в памяти (сбросятся при перезапуске)');
    jsonStore = { users: [], sessions: [], announcements: [], gamePlayers: [], nextId: 1, nextAnnouncementId: 1 };
    jsonStore.marketListings = [];
    jsonStore.marketDeals = [];
    jsonStore.stocks = [];
    jsonStore.stockHoldings = [];
    jsonStore.stockTrades = [];
    jsonStore.donateOrders = [];
  }
}

function saveJsonStore() {
  if (jsonStore) {
    try {
      fs.writeFileSync(DATA_FILE, JSON.stringify(jsonStore, null, 2));
    } catch {
      /* read-only ФС — просто держим в памяти */
    }
  }
}

// ---------------- Иерархия должностей ----------------
// Список загружается из ranks.json. На сайте должности не показываются —
// только в профиле конкретного игрока. Назначение: node scripts/set-rank.js

const RANKS = JSON.parse(fs.readFileSync(path.join(__dirname, 'ranks.json'), 'utf8'));

function rankName(level) {
  const rank = RANKS.find((r) => r.level === Number(level));
  return rank ? rank.name : 'Пользователь';
}

// ---------------- Утилиты ----------------

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

// Универсальные функции для работы с пользователями
function findUserByUsername(username) {
  if (db) {
    return db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  }
  return jsonStore.users.find(u => u.username.toLowerCase() === username.toLowerCase());
}

function findUserById(id) {
  if (db) {
    return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  }
  return jsonStore.users.find(u => u.id === Number(id));
}

function createUser(username, passwordHash, salt, rankLevel) {
  if (db) {
    const info = db
      .prepare('INSERT INTO users (username, password_hash, salt, balance, rank_level, created_at) VALUES (?, ?, ?, 0, ?, ?)')
      .run(username, passwordHash, salt, rankLevel, new Date().toISOString());
    return Number(info.lastInsertRowid);
  }
  const id = jsonStore.nextId++;
  jsonStore.users.push({
    id,
    username,
    password_hash: passwordHash,
    salt,
    balance: 0,
    rank_level: rankLevel,
    created_at: new Date().toISOString()
  });
  saveJsonStore();
  return id;
}

function updateUserRank(userId, rankLevel) {
  if (db) {
    db.prepare('UPDATE users SET rank_level = ? WHERE id = ?').run(rankLevel, userId);
  } else {
    const user = jsonStore.users.find(u => u.id === Number(userId));
    if (user) {
      user.rank_level = rankLevel;
      saveJsonStore();
    }
  }
}

function getAllUsers() {
  if (db) {
    return db.prepare('SELECT id, username, rank_level FROM users ORDER BY id').all();
  }
  return jsonStore.users.map(u => ({ id: u.id, username: u.username, rank_level: u.rank_level }));
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const expires = now + SESSION_TTL_MS;
  
  if (db) {
    db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(token, userId, new Date(now).toISOString(), expires);
  } else {
    jsonStore.sessions.push({ token, user_id: userId, created_at: new Date(now).toISOString(), expires_at: expires });
    saveJsonStore();
  }
  return token;
}

function getSessionByToken(token) {
  if (!token) return null;
  
  let session;
  if (db) {
    session = db.prepare('SELECT * FROM sessions WHERE token = ?').get(token);
  } else {
    session = jsonStore.sessions.find(s => s.token === token);
  }
  
  if (!session) return null;
  if (Number(session.expires_at) < Date.now()) {
    deleteSession(token);
    return null;
  }
  return session;
}

function getSessionUser(token) {
  const session = getSessionByToken(token);
  if (!session) return null;
  
  const user = findUserById(session.user_id);
  if (!user) return null;
  
  return {
    id: user.id,
    username: user.username,
    balance: user.balance,
    created_at: user.created_at,
    rank_level: user.rank_level,
    game_nickname: user.game_nickname || null,
    expires_at: session.expires_at
  };
}

function deleteSession(token) {
  if (db) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  } else {
    jsonStore.sessions = jsonStore.sessions.filter(s => s.token !== token);
    saveJsonStore();
  }
}

function sessionCookie(token, maxAgeSec, secure = false) {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

// Запрос пришёл по HTTPS (в т.ч. за Cloudflare/reverse-proxy)?
function isSecureRequest(req) {
  const proto = req.headers['x-forwarded-proto'];
  if (proto) return String(proto).toLowerCase().includes('https');
  const cfVisitor = req.headers['cf-visitor'];
  if (cfVisitor) return String(cfVisitor).includes('"https"');
  return false;
}

// ---------------- Заголовки безопасности ----------------
// CSP строже не получится без inline-скриптов/обработчиков — поэтому все скрипты
// вынесены в /js/*.js, а inline onclick заменены на addEventListener.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // в HTML остаются inline-стили
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const SECURITY_HEADERS = {
  'Content-Security-Policy': CSP,
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function applySecurityHeaders(res) {
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    if (!res.hasHeader(key)) res.setHeader(key, value);
  }
}

// ---------------- Доска объявлений ----------------

// Минимальный уровень для управления объявлениями
const ANNOUNCEMENT_EDIT_LEVEL = 15; // Младший модератор и выше

function listAnnouncements() {
  if (db) {
    return db.prepare('SELECT * FROM announcements ORDER BY pinned DESC, created_at DESC').all();
  }
  return [...jsonStore.announcements].sort((a, b) => {
    if (a.pinned !== b.pinned) return b.pinned - a.pinned;
    return b.created_at.localeCompare(a.created_at);
  });
}

function createAnnouncement({ title, body, author, pinned }) {
  const now = new Date().toISOString();
  if (db) {
    const info = db
      .prepare('INSERT INTO announcements (title, body, author, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(title, body, author, pinned ? 1 : 0, now, now);
    return Number(info.lastInsertRowid);
  }
  const id = jsonStore.nextAnnouncementId++;
  jsonStore.announcements.push({
    id, title, body, author,
    pinned: pinned ? 1 : 0,
    created_at: now, updated_at: now,
  });
  saveJsonStore();
  return id;
}

function updateAnnouncement(id, { title, body, pinned }) {
  const now = new Date().toISOString();
  if (db) {
    const result = db
      .prepare('UPDATE announcements SET title = ?, body = ?, pinned = ?, updated_at = ? WHERE id = ?')
      .run(title, body, pinned ? 1 : 0, now, id);
    return result.changes > 0;
  }
  const item = jsonStore.announcements.find((a) => a.id === Number(id));
  if (!item) return false;
  item.title = title;
  item.body = body;
  item.pinned = pinned ? 1 : 0;
  item.updated_at = now;
  saveJsonStore();
  return true;
}

function deleteAnnouncement(id) {
  if (db) {
    return db.prepare('DELETE FROM announcements WHERE id = ?').run(id).changes > 0;
  }
  const before = jsonStore.announcements.length;
  jsonStore.announcements = jsonStore.announcements.filter((a) => a.id !== Number(id));
  if (jsonStore.announcements.length === before) return false;
  saveJsonStore();
  return true;
}

// ---------------- Данные игрового сервера (SA-MP) ----------------

function listGamePlayers() {
  if (db) {
    return db.prepare('SELECT * FROM game_players ORDER BY hours_played DESC, kills DESC').all();
  }
  return [...jsonStore.gamePlayers].sort((a, b) => (b.hours_played || 0) - (a.hours_played || 0));
}

function upsertGamePlayer(data) {
  const now = new Date().toISOString();
  const row = {
    nickname: data.nickname,
    user_id: data.userId ?? null,
    level: Number(data.level) || 1,
    money: Number(data.money) || 0,
    hours_played: Number(data.hoursPlayed) || 0,
    kills: Number(data.kills) || 0,
    deaths: Number(data.deaths) || 0,
    faction: data.faction || null,
    last_seen: now,
  };

  if (db) {
    db.prepare(`
      INSERT INTO game_players (nickname, user_id, level, money, hours_played, kills, deaths, faction, last_seen)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(nickname) DO UPDATE SET
        user_id = excluded.user_id,
        level = excluded.level,
        money = excluded.money,
        hours_played = excluded.hours_played,
        kills = excluded.kills,
        deaths = excluded.deaths,
        faction = excluded.faction,
        last_seen = excluded.last_seen
    `).run(row.nickname, row.user_id, row.level, row.money, row.hours_played, row.kills, row.deaths, row.faction, row.last_seen);
    return row;
  }

  const existing = jsonStore.gamePlayers.find(
    (p) => p.nickname.toLowerCase() === String(row.nickname).toLowerCase()
  );
  if (existing) Object.assign(existing, row);
  else jsonStore.gamePlayers.push(row);
  saveJsonStore();
  return row;
}

// ---------------- Привязка игрового профиля ----------------
// Игрок вводит свой ник с игрового сервера (и пароль, если задан адрес
// игрового сервера GAME_SERVER_URL). Профиль считается подтверждённым:
//  - если задан адрес сервера — после успешного входа в игру (вход =
//    «зашёл на сервер с таким ником и паролем»);
//  - иначе — если такой игрок реально заходил на сервер (есть запись в game_players).

// Вход игры по нику и паролю через игровой сервер.
// Возвращает { ok: true, player? } или { ok: false, error, status? }.
async function verifyGameLogin(nickname, password) {
  let res;
  try {
    res = await fetch(`${GAME_SERVER_URL}/api/account/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Game-Key': GAME_API_KEY,
      },
      body: JSON.stringify({ nickname, password }),
      signal: AbortSignal.timeout(GAME_VERIFY_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, status: 502, error: 'Игровой сервер недоступен. Попробуйте позже.' };
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (res.status === 401) {
    return { ok: false, error: 'Неверный игровой пароль.' };
  }
  if (!res.ok || !data || data.ok !== true) {
    const message = data && typeof data.error === 'string' && data.error
      ? data.error
      : 'Не удалось проверить игровой профиль.';
    // Ошибки валидации/поиска игрока отдаём как есть (4xx),
    // сбои самого игрового сервера — как 502.
    return { ok: false, status: res.status >= 400 && res.status < 500 ? res.status : 502, error: message };
  }
  return { ok: true, player: (data.player && typeof data.player === 'object') ? data.player : {} };
}

function findGamePlayerByNickname(nickname) {
  const nick = String(nickname || '').trim();
  if (!nick) return null;
  if (db) {
    return db.prepare('SELECT * FROM game_players WHERE nickname = ?').get(nick);
  }
  return (jsonStore.gamePlayers || []).find(
    (p) => String(p.nickname).toLowerCase() === nick.toLowerCase()
  );
}

function findUserByGameNickname(nickname) {
  const nick = String(nickname || '').trim();
  if (!nick) return null;
  if (db) {
    return db.prepare('SELECT id, username FROM users WHERE game_nickname = ? COLLATE NOCASE').get(nick);
  }
  return (jsonStore.users || []).find(
    (u) => String(u.game_nickname || '').toLowerCase() === nick.toLowerCase()
  );
}

function linkGameProfile(userId, nickname, verifiedPlayer = null) {
  const nick = String(nickname || '').trim();
  if (!/^[a-zA-Z0-9_]{3,24}$/.test(nick)) {
    return { error: 'Ник: 3–24 символа, латиница, цифры и «_» (например John_Doe).' };
  }

  let player = findGamePlayerByNickname(nick);
  if (!player && verifiedPlayer) {
    // Профиль только что подтверждён входом игры, но в game_players записи ещё нет —
    // заводим её из ответа игрового сервера.
    player = upsertGamePlayer({
      nickname: verifiedPlayer.nickname || nick,
      level: verifiedPlayer.level,
      money: verifiedPlayer.money,
      hoursPlayed: verifiedPlayer.hoursPlayed,
      kills: verifiedPlayer.kills,
      deaths: verifiedPlayer.deaths,
      faction: verifiedPlayer.faction,
    });
  }
  if (!player) {
    return { error: 'Игрок не найден. Зайдите на игровой сервер под этим ником и повторите.' };
  }

  const owner = findUserByGameNickname(player.nickname);
  if (owner && Number(owner.id) !== Number(userId)) {
    return { error: 'Этот игровой профиль уже привязан к другому аккаунту.' };
  }

  const now = new Date().toISOString();
  if (db) {
    db.prepare('UPDATE users SET game_nickname = ? WHERE id = ?').run(player.nickname, userId);
    db.prepare('UPDATE game_players SET user_id = ? WHERE nickname = ?').run(userId, player.nickname);
  } else {
    const user = findUserById(userId);
    if (user) user.game_nickname = player.nickname;
    if (player) player.user_id = userId;
    saveJsonStore();
  }

  return {
    ok: true,
    nickname: player.nickname,
    level: Number(player.level) || 1,
    faction: player.faction || null,
    linkedAt: now,
  };
}

function unlinkGameProfile(userId) {
  if (db) {
    const row = db.prepare('SELECT game_nickname FROM users WHERE id = ?').get(userId);
    db.prepare('UPDATE users SET game_nickname = NULL WHERE id = ?').run(userId);
    if (row && row.game_nickname) {
      db.prepare('UPDATE game_players SET user_id = NULL WHERE nickname = ?').run(row.game_nickname);
    }
    return true;
  }
  const user = findUserById(userId);
  if (user && user.game_nickname) {
    const nick = user.game_nickname;
    user.game_nickname = null;
    const p = findGamePlayerByNickname(nick);
    if (p) p.user_id = null;
  }
  saveJsonStore();
  return true;
}

function listGameServers() {
  if (db) {
    return db.prepare('SELECT * FROM game_servers ORDER BY id').all();
  }
  return jsonStore.gameServers || [];
}

function updateGameServer(id, { online, isOnline }) {
  const now = new Date().toISOString();
  if (db) {
    db.prepare('UPDATE game_servers SET online = ?, is_online = ?, updated_at = ? WHERE id = ?')
      .run(Number(online) || 0, isOnline ? 1 : 0, now, id);
    return;
  }
  const srv = (jsonStore.gameServers || []).find((s) => s.id === Number(id));
  if (srv) {
    srv.online = Number(online) || 0;
    srv.is_online = isOnline ? 1 : 0;
    srv.updated_at = now;
    saveJsonStore();
  }
}

// ---------------- Торговая площадка ----------------

const MARKET_CATEGORIES = ['Транспорт', 'Оружие', 'Ресурсы', 'Недвижимость', 'Услуги', 'Разное'];

function listMarketListings() {
  if (db) {
    return db.prepare(`
      SELECT * FROM market_listings
      WHERE status = 'active'
      ORDER BY created_at DESC
    `).all();
  }
  return (jsonStore.marketListings || [])
    .filter((l) => l.status === 'active')
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

function getMarketListing(id) {
  const lid = Number(id);
  if (!Number.isInteger(lid) || lid <= 0) return null;
  if (db) {
    return db.prepare('SELECT * FROM market_listings WHERE id = ?').get(lid);
  }
  return (jsonStore.marketListings || []).find((l) => l.id === lid);
}

function createMarketListing({ sellerId, sellerName, itemName, description, price, quantity, category }) {
  const now = new Date().toISOString();
  const safeCategory = MARKET_CATEGORIES.includes(category) ? category : 'Разное';
  const qty = Math.max(1, Math.min(999, Math.floor(Number(quantity) || 1)));
  const pr = Math.max(0, Math.min(1_000_000_000, Number(price) || 0));

  if (db) {
    const info = db.prepare(`
      INSERT INTO market_listings (seller_id, seller_name, item_name, description, price, quantity, category, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
    `).run(sellerId, sellerName, itemName, description, pr, qty, safeCategory, now, now);
    return Number(info.lastInsertRowid);
  }

  const id = (jsonStore.nextMarketListingId = (jsonStore.nextMarketListingId || 1) + 1);
  jsonStore.marketListings = jsonStore.marketListings || [];
  jsonStore.marketListings.push({
    id,
    seller_id: sellerId,
    seller_name: sellerName,
    item_name: itemName,
    description,
    price: pr,
    quantity: qty,
    category: safeCategory,
    status: 'active',
    created_at: now,
    updated_at: now,
  });
  saveJsonStore();
  return id;
}

function deleteMarketListing(id, userId) {
  const lid = Number(id);
  if (!Number.isInteger(lid) || lid <= 0) return false;

  if (db) {
    const row = db.prepare('SELECT seller_id FROM market_listings WHERE id = ?').get(lid);
    if (!row) return false;
    if (Number(row.seller_id) !== Number(userId)) return false;
    return db.prepare('UPDATE market_listings SET status = ? WHERE id = ?').run('removed', lid).changes > 0;
  }

  const item = (jsonStore.marketListings || []).find((l) => l.id === lid);
  if (!item) return false;
  if (Number(item.seller_id) !== Number(userId)) return false;
  item.status = 'removed';
  item.updated_at = new Date().toISOString();
  saveJsonStore();
  return true;
}

function buyMarketListing(listingId, buyer) {
  const lid = Number(listingId);
  if (!Number.isInteger(lid) || lid <= 0) return { error: 'Некорректный идентификатор товара.' };

  if (db) {
    const listing = db.prepare(`SELECT * FROM market_listings WHERE id = ? AND status = 'active'`).get(lid);
    if (!listing) return { error: 'Товар не найден или уже продан.' };
    if (Number(listing.seller_id) === Number(buyer.id)) {
      return { error: 'Нельзя купить собственный товар.' };
    }
    const seller = findUserById(listing.seller_id);
    if (!seller) return { error: 'Продавец не найден.' };
    if (Number(buyer.balance) < Number(listing.price)) {
      return { error: 'Недостаточно средств на балансе.' };
    }

    const now = new Date().toISOString();
    db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(Number(listing.price), buyer.id);
    db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(Number(listing.price), listing.seller_id);
    db.prepare(`
      INSERT INTO market_deals (listing_id, seller_id, buyer_id, buyer_name, item_name, price, quantity, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(lid, listing.seller_id, buyer.id, buyer.username, listing.item_name, Number(listing.price), Number(listing.quantity), now);
    db.prepare(`UPDATE market_listings SET status = 'sold', updated_at = ? WHERE id = ?`).run(now, lid);

    return {
      ok: true,
      item: listing.item_name,
      price: Number(listing.price),
      seller: listing.seller_name,
      newBalance: Number(buyer.balance) - Number(listing.price),
    };
  }

  const listings = jsonStore.marketListings || [];
  const listing = listings.find((l) => l.id === lid && l.status === 'active');
  if (!listing) return { error: 'Товар не найден или уже продан.' };
  if (Number(listing.seller_id) === Number(buyer.id)) {
    return { error: 'Нельзя купить собственный товар.' };
  }
  const seller = findUserById(listing.seller_id);
  if (!seller) return { error: 'Продавец не найден.' };
  if (Number(buyer.balance) < Number(listing.price)) {
    return { error: 'Недостаточно средств на балансе.' };
  }

  const now = new Date().toISOString();
  buyer.balance = Number(buyer.balance) - Number(listing.price);
  seller.balance = Number(seller.balance) + Number(listing.price);
  listing.status = 'sold';
  listing.updated_at = now;

  jsonStore.marketDeals = jsonStore.marketDeals || [];
  jsonStore.marketDeals.push({
    id: (jsonStore.nextMarketDealId = (jsonStore.nextMarketDealId || 1) + 1),
    listing_id: lid,
    seller_id: listing.seller_id,
    buyer_id: buyer.id,
    buyer_name: buyer.username,
    item_name: listing.item_name,
    price: Number(listing.price),
    quantity: Number(listing.quantity),
    created_at: now,
  });
  saveJsonStore();

  return {
    ok: true,
    item: listing.item_name,
    price: Number(listing.price),
    seller: listing.seller_name,
    newBalance: buyer.balance,
  };
}

function listMyMarketDeals(userId) {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) return [];

  if (db) {
    return db.prepare(`
      SELECT * FROM market_deals
      WHERE buyer_id = ? OR seller_id = ?
      ORDER BY created_at DESC
    `).all(uid, uid);
  }
  return (jsonStore.marketDeals || [])
    .filter((d) => Number(d.buyer_id) === uid || Number(d.seller_id) === uid)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

// ---------------- Рынок акций ----------------

// Минимальный уровень для управления акциями (Руководитель и выше, включая Основателя)
const STOCK_ADMIN_LEVEL = 95;
const STOCK_MAX_PRICE = 1_000_000_000;

function roundMoney(v) {
  return Math.round(Number(v) * 100) / 100;
}

// «Тик» акции: догоняем рост за прошедшее время (работает и после сна сервера)
function tickStock(stock) {
  const now = Date.now();
  const last = Number(stock.last_tick) || now;
  const hours = (now - last) / 3_600_000;
  if (hours <= 0.00001) return stock;

  const rate = Math.max(-0.05, Math.min(0.2, Number(stock.growth_per_hour) || 0));
  let price = Number(stock.price) || 1;
  price = price * Math.pow(1 + rate, hours);
  price = Math.min(STOCK_MAX_PRICE, Math.max(0.01, price));
  price = roundMoney(price);

  stock.price = price;
  stock.last_tick = now;

  if (db) {
    db.prepare('UPDATE stocks SET price = ?, last_tick = ?, updated_at = ? WHERE id = ?')
      .run(price, now, new Date(now).toISOString(), stock.id);
  } else {
    saveJsonStore();
  }
  return stock;
}

function listStocks() {
  if (db) {
    const rows = db.prepare('SELECT * FROM stocks WHERE is_active = 1 ORDER BY id').all();
    return rows.map(tickStock);
  }
  return (jsonStore.stocks || [])
    .filter((s) => Number(s.is_active) !== 0)
    .map(tickStock);
}

function getStock(id) {
  const sid = Number(id);
  if (!Number.isInteger(sid) || sid <= 0) return null;
  const row = db
    ? db.prepare('SELECT * FROM stocks WHERE id = ? AND is_active = 1').get(sid)
    : (jsonStore.stocks || []).find((s) => Number(s.id) === sid && Number(s.is_active) !== 0);
  return row ? tickStock(row) : null;
}

function findStockByTicker(ticker) {
  const t = String(ticker || '').trim();
  if (!t) return null;
  return db
    ? db.prepare('SELECT * FROM stocks WHERE ticker = ?').get(t)
    : (jsonStore.stocks || []).find((s) => String(s.ticker).toLowerCase() === t.toLowerCase());
}

function createStock({ ticker, name, description, price, growthPerHour, createdBy }) {
  const now = Date.now();
  const iso = new Date(now).toISOString();
  const pr = roundMoney(Math.max(0.01, Math.min(STOCK_MAX_PRICE, Number(price) || 1)));
  const growth = Math.max(-0.05, Math.min(0.2, Number(growthPerHour) || 0));

  if (db) {
    const info = db.prepare(`
      INSERT INTO stocks (ticker, name, description, base_price, price, growth_per_hour, last_tick, is_active, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    `).run(ticker, name, description, pr, pr, growth, now, createdBy, iso, iso);
    return Number(info.lastInsertRowid);
  }

  const id = (jsonStore.nextStockId = (jsonStore.nextStockId || 1) + 1);
  jsonStore.stocks = jsonStore.stocks || [];
  jsonStore.stocks.push({
    id, ticker, name, description,
    base_price: pr, price: pr, growth_per_hour: growth,
    last_tick: now, is_active: 1, created_by: createdBy,
    created_at: iso, updated_at: iso,
  });
  saveJsonStore();
  return id;
}

function updateStock(id, { name, description, price, growthPerHour }) {
  const stock = getStock(id);
  if (!stock) return false;
  const iso = new Date().toISOString();
  const pr = price == null ? stock.price : roundMoney(Math.max(0.01, Math.min(STOCK_MAX_PRICE, Number(price) || stock.price)));
  const growth = growthPerHour == null
    ? Number(stock.growth_per_hour)
    : Math.max(-0.05, Math.min(0.2, Number(growthPerHour) || 0));

  if (db) {
    db.prepare('UPDATE stocks SET name = ?, description = ?, price = ?, growth_per_hour = ?, updated_at = ? WHERE id = ?')
      .run(name ?? stock.name, description ?? stock.description, pr, growth, iso, stock.id);
    return true;
  }

  const row = (jsonStore.stocks || []).find((s) => Number(s.id) === Number(stock.id));
  if (!row) return false;
  row.name = name ?? row.name;
  row.description = description ?? row.description;
  row.price = pr;
  row.growth_per_hour = growth;
  row.updated_at = iso;
  saveJsonStore();
  return true;
}

function removeStock(id) {
  const stock = getStock(id);
  if (!stock) return false;
  if (db) {
    return db.prepare('UPDATE stocks SET is_active = 0, updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), stock.id).changes > 0;
  }
  const row = (jsonStore.stocks || []).find((s) => Number(s.id) === Number(stock.id));
  if (!row) return false;
  row.is_active = 0;
  row.updated_at = new Date().toISOString();
  saveJsonStore();
  return true;
}

function getHolding(userId, stockId) {
  if (db) {
    return db.prepare('SELECT * FROM stock_holdings WHERE user_id = ? AND stock_id = ?')
      .get(Number(userId), Number(stockId));
  }
  return (jsonStore.stockHoldings || []).find(
    (h) => Number(h.user_id) === Number(userId) && Number(h.stock_id) === Number(stockId)
  );
}

function setHolding(userId, stockId, quantity, avgPrice) {
  const now = new Date().toISOString();
  if (db) {
    db.prepare(`
      INSERT INTO stock_holdings (user_id, stock_id, quantity, avg_price, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, stock_id) DO UPDATE SET
        quantity = excluded.quantity,
        avg_price = excluded.avg_price,
        updated_at = excluded.updated_at
    `).run(Number(userId), Number(stockId), Number(quantity), Number(avgPrice), now);
    return;
  }
  jsonStore.stockHoldings = jsonStore.stockHoldings || [];
  const existing = getHolding(userId, stockId);
  if (existing) {
    existing.quantity = Number(quantity);
    existing.avg_price = Number(avgPrice);
    existing.updated_at = now;
  } else {
    jsonStore.stockHoldings.push({
      user_id: Number(userId), stock_id: Number(stockId),
      quantity: Number(quantity), avg_price: Number(avgPrice), updated_at: now,
    });
  }
  saveJsonStore();
}

function recordStockTrade({ user, stock, side, quantity, price, total }) {
  const now = new Date().toISOString();
  if (db) {
    db.prepare(`
      INSERT INTO stock_trades (user_id, username, stock_id, ticker, side, quantity, price, total, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(user.id, user.username, stock.id, stock.ticker, side, quantity, price, total, now);
    return;
  }
  jsonStore.stockTrades = jsonStore.stockTrades || [];
  jsonStore.stockTrades.push({
    id: (jsonStore.nextStockTradeId = (jsonStore.nextStockTradeId || 1) + 1),
    user_id: user.id, username: user.username, stock_id: stock.id, ticker: stock.ticker,
    side, quantity, price, total, created_at: now,
  });
  saveJsonStore();
}

function buyStock(stockId, quantity, user) {
  const stock = getStock(stockId);
  if (!stock) return { error: 'Акция не найдена.' };
  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty < 1 || qty > 100000) {
    return { error: 'Количество: целое число от 1 до 100000.' };
  }
  const price = Number(stock.price);
  const total = roundMoney(price * qty);
  if (Number(user.balance) < total) {
    return { error: `Недостаточно средств. Нужно ${total} ₽.` };
  }

  const holding = getHolding(user.id, stock.id);
  const oldQty = holding ? Number(holding.quantity) : 0;
  const oldAvg = holding ? Number(holding.avg_price) : 0;
  const newQty = oldQty + qty;
  const newAvg = (oldAvg * oldQty + total) / newQty;

  if (db) {
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(total, user.id);
      setHolding(user.id, stock.id, newQty, newAvg);
      recordStockTrade({ user, stock, side: 'buy', quantity: qty, price, total });
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
  } else {
    const seller = findUserById(user.id);
    if (seller) seller.balance = Number(seller.balance) - total;
    setHolding(user.id, stock.id, newQty, newAvg);
    recordStockTrade({ user, stock, side: 'buy', quantity: qty, price, total });
  }

  return {
    ok: true,
    ticker: stock.ticker,
    quantity: qty,
    price,
    total,
    newBalance: roundMoney(Number(user.balance) - total),
  };
}

function sellStock(stockId, quantity, user) {
  const stock = getStock(stockId);
  if (!stock) return { error: 'Акция не найдена.' };
  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty < 1) {
    return { error: 'Количество должно быть целым числом больше нуля.' };
  }
  const holding = getHolding(user.id, stock.id);
  const have = holding ? Number(holding.quantity) : 0;
  if (have < qty) {
    return { error: `У вас только ${have} акц.` };
  }

  const price = Number(stock.price);
  const total = roundMoney(price * qty);
  const left = have - qty;

  if (db) {
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(total, user.id);
      if (left === 0) {
        db.prepare('DELETE FROM stock_holdings WHERE user_id = ? AND stock_id = ?').run(user.id, stock.id);
      } else {
        setHolding(user.id, stock.id, left, Number(holding.avg_price));
      }
      recordStockTrade({ user, stock, side: 'sell', quantity: qty, price, total });
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
  } else {
    const me = findUserById(user.id);
    if (me) me.balance = Number(me.balance) + total;
    if (left === 0) {
      jsonStore.stockHoldings = (jsonStore.stockHoldings || []).filter(
        (h) => !(Number(h.user_id) === Number(user.id) && Number(h.stock_id) === Number(stock.id))
      );
      saveJsonStore();
    } else {
      setHolding(user.id, stock.id, left, Number(holding.avg_price));
    }
    recordStockTrade({ user, stock, side: 'sell', quantity: qty, price, total });
  }

  return {
    ok: true,
    ticker: stock.ticker,
    quantity: qty,
    price,
    total,
    newBalance: roundMoney(Number(user.balance) + total),
  };
}

function listMyPortfolio(userId) {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) return { holdings: [], trades: [] };

  const all = listStocks();
  const byId = new Map(all.map((s) => [Number(s.id), s]));

  const rows = db
    ? db.prepare('SELECT * FROM stock_holdings WHERE user_id = ? AND quantity > 0').all(uid)
    : (jsonStore.stockHoldings || []).filter((h) => Number(h.user_id) === uid && Number(h.quantity) > 0);

  const holdings = rows.map((h) => {
    const stock = byId.get(Number(h.stock_id));
    const qty = Number(h.quantity);
    const avg = Number(h.avg_price);
    const price = stock ? Number(stock.price) : 0;
    return {
      stockId: Number(h.stock_id),
      ticker: stock ? stock.ticker : '—',
      name: stock ? stock.name : 'Акция снята с торгов',
      quantity: qty,
      avgPrice: roundMoney(avg),
      price: roundMoney(price),
      value: roundMoney(price * qty),
      profit: roundMoney((price - avg) * qty),
    };
  });

  const trades = db
    ? db.prepare('SELECT * FROM stock_trades WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(uid)
    : (jsonStore.stockTrades || []).filter((t) => Number(t.user_id) === uid).slice(-50).reverse();

  return { holdings, trades };
}

// ---------------- Автодонат ----------------
// Пополнение баланса сайта (₽ для рынка/акций) и донат-пакеты игровых денег.
// Если PAYMENT_PROVIDER_URL не задан — заказы подтверждаются в тестовом режиме.
// Донат игровых денег синхронизируется с игрой: локально в game_players.money
// и через API игрового сервера (GAME_SERVER_URL) либо через очередь
// /api/game/donations, которую забирает игровой сервер.

const DONATE_MIN_RUB = 50;
const DONATE_MAX_RUB = 50000;

const DONATE_BALANCE_PACKAGES = [
  { id: 'bal-100', rub: 100 },
  { id: 'bal-250', rub: 250 },
  { id: 'bal-500', rub: 500 },
  { id: 'bal-1000', rub: 1000 },
  { id: 'bal-2500', rub: 2500 },
  { id: 'bal-5000', rub: 5000 },
];

const DONATE_GAME_PACKAGES = [
  { id: 'gm-50', rub: 50, amount: 1_000_000, title: '1 000 000 игровых $' },
  { id: 'gm-100', rub: 100, amount: 2_200_000, title: '2 200 000 игровых $' },
  { id: 'gm-250', rub: 250, amount: 6_000_000, title: '6 000 000 игровых $' },
  { id: 'gm-500', rub: 500, amount: 13_000_000, title: '13 000 000 игровых $' },
  { id: 'gm-1000', rub: 1000, amount: 28_000_000, title: '28 000 000 игровых $' },
  { id: 'gm-2500', rub: 2500, amount: 75_000_000, title: '75 000 000 игровых $' },
];

// Бонус к пополнению баланса сайта в зависимости от суммы
function balanceBonusPercent(rub) {
  const v = Number(rub) || 0;
  if (v >= 25000) return 15;
  if (v >= 10000) return 12;
  if (v >= 5000) return 10;
  if (v >= 2500) return 8;
  if (v >= 1000) return 5;
  if (v >= 500) return 3;
  return 0;
}

function getDonatePackages() {
  return {
    minRub: DONATE_MIN_RUB,
    maxRub: DONATE_MAX_RUB,
    testMode: !PAYMENT_PROVIDER_URL,
    balance: DONATE_BALANCE_PACKAGES.map((p) => {
      const bonusPercent = balanceBonusPercent(p.rub);
      return {
        id: p.id,
        rub: p.rub,
        bonusPercent,
        credit: roundMoney(p.rub * (1 + bonusPercent / 100)),
      };
    }),
    game: DONATE_GAME_PACKAGES.map((p) => ({ ...p })),
  };
}

function getDonateOrder(id) {
  const oid = Number(id);
  if (!Number.isInteger(oid) || oid <= 0) return null;
  if (db) return db.prepare('SELECT * FROM donate_orders WHERE id = ?').get(oid) || null;
  return (jsonStore.donateOrders || []).find((o) => Number(o.id) === oid) || null;
}

function listDonateOrders(userId, limit = 50) {
  const uid = Number(userId);
  if (db) {
    return db.prepare('SELECT * FROM donate_orders WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(uid, limit);
  }
  return (jsonStore.donateOrders || [])
    .filter((o) => Number(o.user_id) === uid)
    .slice()
    .reverse()
    .slice(0, limit);
}

function publicOrder(o) {
  if (!o) return null;
  return {
    id: Number(o.id),
    kind: o.kind,
    packageId: o.package_id,
    title: o.title,
    amountRub: Number(o.amount_rub),
    creditAmount: Number(o.credit_amount),
    gameNickname: o.game_nickname || null,
    status: o.status,
    provider: o.provider,
    syncStatus: o.sync_status || 'none',
    syncError: o.sync_error || null,
    createdAt: o.created_at,
    paidAt: o.paid_at || null,
    syncedAt: o.synced_at || null,
  };
}

function refreshUserSummary(userId) {
  const u = findUserById(userId);
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    balance: u.balance,
    gameNickname: u.game_nickname || null,
  };
}

function setDonateSync(orderId, status, error) {
  const now = new Date().toISOString();
  const syncedAt = status === 'synced' ? now : null;
  if (db) {
    db.prepare('UPDATE donate_orders SET sync_status = ?, sync_error = ?, synced_at = COALESCE(?, synced_at) WHERE id = ?')
      .run(status, error || null, syncedAt, Number(orderId));
  } else {
    const o = getDonateOrder(orderId);
    if (o) {
      o.sync_status = status;
      o.sync_error = error || null;
      if (syncedAt) o.synced_at = syncedAt;
      saveJsonStore();
    }
  }
}

// Отправка начисления игровых денег на игровой сервер (если задан GAME_SERVER_URL)
async function pushDonationToGame(order) {
  if (!GAME_SERVER_URL) return { synced: false, error: null };
  let res;
  try {
    res = await fetch(`${GAME_SERVER_URL}/api/account/credit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Game-Key': GAME_API_KEY,
      },
      body: JSON.stringify({
        nickname: order.game_nickname,
        amount: Number(order.credit_amount),
        orderId: Number(order.id),
        reason: 'donate',
      }),
      signal: AbortSignal.timeout(GAME_VERIFY_TIMEOUT_MS),
    });
  } catch {
    setDonateSync(order.id, 'pending', 'Игровой сервер недоступен');
    return { synced: false, error: 'Игровой сервер недоступен' };
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (res.ok && data && data.ok === true) {
    setDonateSync(order.id, 'synced', null);
    return { synced: true };
  }
  const message = (data && typeof data.error === 'string' && data.error) || `HTTP ${res.status}`;
  setDonateSync(order.id, 'pending', message);
  return { synced: false, error: message };
}

async function createDonateOrder(user, body) {
  const kind = body.kind === 'game_money' ? 'game_money' : (body.kind === 'balance' ? 'balance' : null);
  if (!kind) return { status: 400, error: 'Неизвестный тип заказа.' };

  let packageId;
  let title;
  let amountRub;
  let creditAmount;
  let gameNickname = null;

  if (kind === 'balance') {
    const pkgId = String(body.packageId || '').trim();
    if (pkgId) {
      const pkg = DONATE_BALANCE_PACKAGES.find((p) => p.id === pkgId);
      if (!pkg) return { status: 400, error: 'Пакет пополнения не найден.' };
      packageId = pkg.id;
      amountRub = pkg.rub;
      const bonusPercent = balanceBonusPercent(pkg.rub);
      creditAmount = roundMoney(pkg.rub * (1 + bonusPercent / 100));
      title = `Пополнение баланса на ${pkg.rub} ₽${bonusPercent ? ` (+${bonusPercent}% бонус)` : ''}`;
    } else {
      amountRub = Math.round(Number(body.amountRub));
      if (!Number.isFinite(amountRub) || amountRub < DONATE_MIN_RUB || amountRub > DONATE_MAX_RUB) {
        return { status: 400, error: `Сумма пополнения: от ${DONATE_MIN_RUB} до ${DONATE_MAX_RUB} ₽.` };
      }
      const bonusPercent = balanceBonusPercent(amountRub);
      creditAmount = roundMoney(amountRub * (1 + bonusPercent / 100));
      packageId = 'custom';
      title = `Пополнение баланса на ${amountRub} ₽${bonusPercent ? ` (+${bonusPercent}% бонус)` : ''}`;
    }
  } else {
    const pkgId = String(body.packageId || '').trim();
    const pkg = DONATE_GAME_PACKAGES.find((p) => p.id === pkgId);
    if (!pkg) return { status: 400, error: 'Донат-пакет не найден.' };
    if (!user.game_nickname) {
      return {
        status: 403,
        code: 'GAME_PROFILE_REQUIRED',
        error: 'Сначала подтвердите игровой профиль — донат зачисляется на игровой аккаунт.',
      };
    }
    packageId = pkg.id;
    amountRub = pkg.rub;
    creditAmount = pkg.amount;
    gameNickname = user.game_nickname;
    title = pkg.title;
  }

  const now = new Date().toISOString();
  const provider = PAYMENT_PROVIDER_URL ? 'gateway' : 'test';
  let orderId;

  if (db) {
    const info = db.prepare(`
      INSERT INTO donate_orders
        (user_id, username, kind, package_id, title, amount_rub, credit_amount, game_nickname, status, provider, sync_status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, 'none', ?)
    `).run(user.id, user.username, kind, packageId, title, amountRub, creditAmount, gameNickname, provider, now);
    orderId = Number(info.lastInsertRowid);
  } else {
    const orders = (jsonStore.donateOrders ||= []);
    orderId = orders.reduce((m, o) => Math.max(m, Number(o.id) || 0), 0) + 1;
    orders.push({
      id: orderId,
      user_id: user.id,
      username: user.username,
      kind,
      package_id: packageId,
      title,
      amount_rub: amountRub,
      credit_amount: creditAmount,
      game_nickname: gameNickname,
      status: 'pending',
      provider,
      sync_status: 'none',
      sync_error: null,
      created_at: now,
      paid_at: null,
      synced_at: null,
    });
    saveJsonStore();
  }

  let order = getDonateOrder(orderId);

  // Платёжный шлюз не подключён — подтверждаем оплату в тестовом режиме
  if (!PAYMENT_PROVIDER_URL) {
    order = await completeDonateOrder(orderId);
    return { ok: true, testMode: true, order: publicOrder(order), user: refreshUserSummary(user.id) };
  }

  const paymentUrl = `${PAYMENT_PROVIDER_URL}/pay?orderId=${orderId}&amount=${amountRub}&currency=RUB`;
  return { ok: true, testMode: false, order: publicOrder(order), paymentUrl };
}

// Подтверждение оплаты заказа (вызывается тестовым режимом или вебхуком шлюза)
async function completeDonateOrder(orderId) {
  const id = Number(orderId);
  let order = getDonateOrder(id);
  if (!order) return null;
  if (order.status === 'paid') return order;

  const now = new Date().toISOString();
  if (db) {
    const info = db.prepare("UPDATE donate_orders SET status = 'paid', paid_at = ? WHERE id = ? AND status = 'pending'").run(now, id);
    if (Number(info.changes) === 0) return getDonateOrder(id);
  } else {
    order.status = 'paid';
    order.paid_at = now;
  }

  if (order.kind === 'balance') {
    // Пополнение баланса сайта (₽) — тратится на рынке и бирже
    if (db) {
      db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?')
        .run(Number(order.credit_amount), Number(order.user_id));
    } else {
      const u = findUserById(order.user_id);
      if (u) u.balance = roundMoney(Number(u.balance) + Number(order.credit_amount));
    }
  } else if (order.kind === 'game_money') {
    // Зачисление игровых денег на привязанный игровой профиль
    if (db) {
      db.prepare('UPDATE game_players SET money = money + ? WHERE nickname = ?')
        .run(Math.round(Number(order.credit_amount)), order.game_nickname);
      db.prepare("UPDATE donate_orders SET sync_status = 'pending' WHERE id = ?").run(id);
    } else {
      const p = findGamePlayerByNickname(order.game_nickname);
      if (p) p.money = Math.round(Number(p.money) + Number(order.credit_amount));
      order.sync_status = 'pending';
    }
  }

  if (!db) saveJsonStore();
  order = getDonateOrder(id);

  // Если задан игровой сервер — сразу пушим начисление в игру
  if (order && order.kind === 'game_money' && GAME_SERVER_URL) {
    const pushed = await pushDonationToGame(order);
    if (pushed.synced) order = getDonateOrder(id);
  }
  return order;
}

// Очередь начислений, которые игровой сервер ещё не забрал
function listPendingDonations() {
  if (db) {
    return db.prepare("SELECT * FROM donate_orders WHERE kind = 'game_money' AND status = 'paid' AND sync_status = 'pending' ORDER BY id").all();
  }
  return (jsonStore.donateOrders || []).filter(
    (o) => o.kind === 'game_money' && o.status === 'paid' && o.sync_status === 'pending'
  );
}

function ackDonation(id) {
  const order = getDonateOrder(id);
  if (!order || order.kind !== 'game_money' || order.status !== 'paid') return false;
  setDonateSync(order.id, 'synced', null);
  return true;
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function readJsonBody(req, limit = 32 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('Слишком большой запрос'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(Object.assign(new Error('Некорректный JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

// Проверка ключа игрового сервера (заголовок X-Game-Key или ?key=)
function checkGameKey(req) {
  const url = new URL(req.url, 'http://localhost');
  const provided = req.headers['x-game-key'] || url.searchParams.get('key') || '';
  const a = Buffer.from(String(provided));
  const b = Buffer.from(GAME_API_KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Реальный IP посетителя.
// Сайт на FadeHost работает за прокси Cloudflare, поэтому req.socket.remoteAddress —
// это адрес прокси, один и тот же для всех. Без этого все посетители (в том числе
// с VPN) попадали в один лимит и получали «Слишком много попыток».
function clientIp(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return String(cf).trim();
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    const first = String(forwarded).split(',')[0].trim();
    if (first) return first;
  }
  return req.socket.remoteAddress || 'unknown';
}

// Простой лимит запросов на IP (защита перебора)
const rateBuckets = new Map();
function rateLimited(req, max, windowMs) {
  const ip = clientIp(req);
  const now = Date.now();
  let bucket = rateBuckets.get(ip);
  if (!bucket || now > bucket.resetAt) {
    bucket = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(ip, bucket);
  }
  bucket.count += 1;
  return bucket.count > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, b] of rateBuckets) if (now > b.resetAt) rateBuckets.delete(ip);
  if (db) {
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
  } else if (jsonStore) {
    jsonStore.sessions = jsonStore.sessions.filter(s => s.expires_at >= now);
    saveJsonStore();
  }
  // Рынок акций тикает сам: цены растут со временем, даже пока никто не на сайте
  try {
    listStocks();
  } catch {
    /* не роняем сервер из-за биржи */
  }
}, 60 * 1000).unref();

// ---------------- API ----------------

async function handleApi(req, res, pathname) {
  const cookies = parseCookies(req);

  if (pathname === '/api/register' && req.method === 'POST') {
    if (rateLimited(req, 10, 60_000)) {
      return sendJson(res, 429, { error: 'Слишком много попыток. Подождите минуту.' });
    }
    const body = await readJsonBody(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!USERNAME_RE.test(username)) {
      return sendJson(res, 400, { error: 'Никнейм: 3–24 символа, только латиница, цифры и «_».' });
    }
    if (password.length < 6) {
      return sendJson(res, 400, { error: 'Пароль должен быть не короче 6 символов.' });
    }
    if (findUserByUsername(username)) {
      return sendJson(res, 409, { error: 'Такой никнейм уже занят.' });
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const userId = createUser(username, hashPassword(password, salt), salt, 0);
    const token = createSession(userId);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(token, SESSION_TTL_MS / 1000, isSecureRequest(req)) });
  }

  if (pathname === '/api/login' && req.method === 'POST') {
    if (rateLimited(req, 15, 60_000)) {
      return sendJson(res, 429, { error: 'Слишком много попыток. Подождите минуту.' });
    }
    const body = await readJsonBody(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const user = findUserByUsername(username);
    const expected = user ? Buffer.from(user.password_hash, 'hex') : null;
    const actual = user ? Buffer.from(hashPassword(password, user.salt), 'hex') : null;
    if (!user || !expected || expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      return sendJson(res, 401, { error: 'Неверный никнейм или пароль.' });
    }
    const token = createSession(user.id);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(token, SESSION_TTL_MS / 1000, isSecureRequest(req)) });
  }

  if (pathname === '/api/logout' && req.method === 'POST') {
    const token = cookies[SESSION_COOKIE];
    if (token) deleteSession(token);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0, isSecureRequest(req)) });
  }

  if (pathname === '/api/me' && req.method === 'GET') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) return sendJson(res, 200, { user: null });
    return sendJson(res, 200, {
      user: {
        id: user.id,
        username: user.username,
        balance: user.balance,
        createdAt: user.created_at,
        rankLevel: user.rank_level,
        rank: rankName(user.rank_level),
        gameNickname: user.game_nickname || null,
      },
    });
  }

  if (pathname === '/api/stats' && req.method === 'GET') {
    // Чистая статистика: никаких пользовательских данных и привилегий.
    return sendJson(res, 200, {
      online: 0,
      registered: 0,
      peak: 0,
      serversOnline: 0,
      serversTotal: 2,
      top: [],
    });
  }

  if (pathname === '/api/ranks-list' && req.method === 'GET') {
    return sendJson(res, 200, RANKS);
  }

  if (pathname === '/api/users' && req.method === 'GET') {
    // Публичная статистика: все игроки с их рангами (без чувствительных данных)
    const users = getAllUsers();
    return sendJson(res, 200, users.map(u => ({
      id: u.id,
      username: u.username,
      rankLevel: u.rank_level,
      rank: rankName(u.rank_level),
    })));
  }

  if (pathname === '/api/set-user-rank' && req.method === 'POST') {
    // Выдача ранга другим: доступно с уровня 95 (Руководитель) и выше
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user || user.rank_level < 95) {
      return sendJson(res, 403, { error: 'Доступ только от Руководителя (уровень 95+).' });
    }
    const body = await readJsonBody(req);
    const targetId = Number(body.userId);
    const level = Number(body.level);

    // Строгая валидация: только целые числа (защита от мусора и инъекций)
    if (!Number.isInteger(targetId) || targetId <= 0) {
      return sendJson(res, 400, { error: 'Некорректный идентификатор игрока.' });
    }
    if (!Number.isInteger(level)) {
      return sendJson(res, 400, { error: 'Некорректный уровень должности.' });
    }

    const rank = RANKS.find(r => r.level === level);
    if (!rank) {
      return sendJson(res, 400, { error: 'Неверный уровень должности.' });
    }
    
    const target = findUserById(targetId);
    if (!target) {
      return sendJson(res, 404, { error: 'Игрок не найден.' });
    }

    // Нельзя выдать ранг равный или выше своего (защита от «второго Основателя»)
    if (level >= user.rank_level && targetId !== user.id) {
      return sendJson(res, 403, { error: 'Нельзя назначить ранг равный или выше собственного.' });
    }
    
    updateUserRank(targetId, level);
    return sendJson(res, 200, { ok: true, rank: rank.name });
  }

  if (pathname === '/api/set-rank' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user || user.rank_level < 100) {
      return sendJson(res, 403, { error: 'Доступ запрещён' });
    }
    const body = await readJsonBody(req);
    const userId = Number(body.userId);
    const level = Number(body.level);

    if (!Number.isInteger(userId) || userId <= 0 || !Number.isInteger(level)) {
      return sendJson(res, 400, { error: 'Некорректные параметры' });
    }
    
    const rank = RANKS.find(r => r.level === level);
    if (!rank) {
      return sendJson(res, 400, { error: 'Неверный уровень' });
    }
    
    const target = findUserById(userId);
    if (!target) {
      return sendJson(res, 404, { error: 'Игрок не найден' });
    }
    
    updateUserRank(userId, level);
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/claim-founder' && req.method === 'POST') {
    // Стать Основателем можно ТОЛЬКО пока в системе нет никого с рангом 100.
    // После первой выдачи этот endpoint больше не сработает.
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) {
      return sendJson(res, 401, { error: 'Сначала войдите в аккаунт.' });
    }
    if (user.rank_level >= 100) {
      return sendJson(res, 200, { ok: true, rank: 'Основатель', note: 'Уже Основатель' });
    }
    const users = getAllUsers();
    if (users.some(u => u.rank_level >= 100)) {
      return sendJson(res, 409, { error: 'Основатель уже назначен. Команда больше не сработает.' });
    }
    updateUserRank(user.id, 100);
    return sendJson(res, 200, { ok: true, rank: 'Основатель' });
  }

  if (pathname === '/api/set-my-rank' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) {
      return sendJson(res, 401, { error: 'Сначала войдите в аккаунт.' });
    }
    if (user.rank_level < 100) {
      return sendJson(res, 403, { error: 'Доступ только у Основателя.' });
    }
    const body = await readJsonBody(req);
    const level = Number(body.level);
    const rank = RANKS.find(r => r.level === level);
    if (!rank) {
      return sendJson(res, 400, { error: 'Неверный уровень должности.' });
    }
    updateUserRank(user.id, level);
    return sendJson(res, 200, { ok: true, rank: rank.name });
  }

  if (pathname === '/api/config' && req.method === 'GET') {
    return sendJson(res, 200, { forumUrl: FORUM_URL });
  }

  // ---------------- Доска объявлений ----------------

  if (pathname === '/api/announcements' && req.method === 'GET') {
    return sendJson(res, 200, listAnnouncements());
  }

  if (pathname === '/api/announcements' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user || user.rank_level < ANNOUNCEMENT_EDIT_LEVEL) {
      return sendJson(res, 403, { error: 'Нужен уровень Младшего модератора (15) и выше.' });
    }
    const body = await readJsonBody(req);
    const title = String(body.title || '').trim();
    const text = String(body.body || '').trim();
    if (title.length < 3 || title.length > 120) {
      return sendJson(res, 400, { error: 'Заголовок: от 3 до 120 символов.' });
    }
    if (text.length < 3 || text.length > 5000) {
      return sendJson(res, 400, { error: 'Текст: от 3 до 5000 символов.' });
    }
    const id = createAnnouncement({
      title, body: text, author: user.username, pinned: Boolean(body.pinned),
    });
    return sendJson(res, 200, { ok: true, id });
  }

  const annMatch = pathname.match(/^\/api\/announcements\/(\d+)$/);
  if (annMatch) {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user || user.rank_level < ANNOUNCEMENT_EDIT_LEVEL) {
      return sendJson(res, 403, { error: 'Нужен уровень Младшего модератора (15) и выше.' });
    }
    const id = Number(annMatch[1]);

    if (req.method === 'PUT') {
      const body = await readJsonBody(req);
      const title = String(body.title || '').trim();
      const text = String(body.body || '').trim();
      if (title.length < 3 || title.length > 120) {
        return sendJson(res, 400, { error: 'Заголовок: от 3 до 120 символов.' });
      }
      if (text.length < 3 || text.length > 5000) {
        return sendJson(res, 400, { error: 'Текст: от 3 до 5000 символов.' });
      }
      const ok = updateAnnouncement(id, { title, body: text, pinned: Boolean(body.pinned) });
      if (!ok) return sendJson(res, 404, { error: 'Объявление не найдено.' });
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'DELETE') {
      const ok = deleteAnnouncement(id);
      if (!ok) return sendJson(res, 404, { error: 'Объявление не найдено.' });
      return sendJson(res, 200, { ok: true });
    }
  }

  // ---------------- Торговая площадка ----------------

  if (pathname === '/api/market/categories' && req.method === 'GET') {
    return sendJson(res, 200, MARKET_CATEGORIES);
  }

  if (pathname === '/api/market/listings' && req.method === 'GET') {
    return sendJson(res, 200, listMarketListings());
  }

  if (pathname === '/api/market/listings' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) {
      return sendJson(res, 401, { error: 'Сначала войдите в аккаунт.' });
    }
    if (!user.game_nickname) {
      return sendJson(res, 403, { error: 'Сначала подтвердите игровой профиль — введите свой ник с игрового сервера.', code: 'GAME_PROFILE_REQUIRED' });
    }
    if (rateLimited(req, 20, 60_000)) {
      return sendJson(res, 429, { error: 'Слишком много запросов. Подождите минуту.' });
    }

    const body = await readJsonBody(req);
    const itemName = String(body.itemName || '').trim();
    const description = String(body.description || '').trim();
    const category = String(body.category || 'Разное').trim();
    const price = Number(body.price);
    const quantity = Number(body.quantity ?? 1);

    if (itemName.length < 3 || itemName.length > 80) {
      return sendJson(res, 400, { error: 'Название товара: от 3 до 80 символов.' });
    }
    if (description.length > 1000) {
      return sendJson(res, 400, { error: 'Описание: не более 1000 символов.' });
    }
    if (!Number.isFinite(price) || price <= 0 || price > 1_000_000_000) {
      return sendJson(res, 400, { error: 'Цена должна быть положительным числом.' });
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
      return sendJson(res, 400, { error: 'Количество: от 1 до 999.' });
    }
    if (!MARKET_CATEGORIES.includes(category)) {
      return sendJson(res, 400, { error: 'Неизвестная категория.' });
    }

    // Лимит активных объявлений на пользователя
    const mine = listMarketListings().filter((l) => Number(l.seller_id) === Number(user.id));
    if (mine.length >= 20) {
      return sendJson(res, 400, { error: 'Максимум 20 активных объявлений на игрока.' });
    }

    const id = createMarketListing({
      sellerId: user.id,
      sellerName: user.username,
      itemName,
      description,
      price,
      quantity,
      category,
    });
    return sendJson(res, 200, { ok: true, id });
  }

  const marketMatch = pathname.match(/^\/api\/market\/listings\/(\d+)$/);
  if (marketMatch) {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) {
      return sendJson(res, 401, { error: 'Сначала войдите в аккаунт.' });
    }
    const id = Number(marketMatch[1]);

    // IDOR: удалить объявление может только его владелец (проверка внутри deleteMarketListing)
    if (req.method === 'DELETE') {
      const listing = getMarketListing(id);
      if (!listing) return sendJson(res, 404, { error: 'Объявление не найдено.' });
      if (Number(listing.seller_id) !== Number(user.id)) {
        return sendJson(res, 403, { error: 'Это не ваше объявление.' });
      }
      const ok = deleteMarketListing(id, user.id);
      if (!ok) return sendJson(res, 404, { error: 'Объявление не найдено.' });
      return sendJson(res, 200, { ok: true });
    }
  }

  if (pathname === '/api/market/buy' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) {
      return sendJson(res, 401, { error: 'Сначала войдите в аккаунт.' });
    }
    if (!user.game_nickname) {
      return sendJson(res, 403, { error: 'Сначала подтвердите игровой профиль — введите свой ник с игрового сервера.', code: 'GAME_PROFILE_REQUIRED' });
    }
    if (rateLimited(req, 20, 60_000)) {
      return sendJson(res, 429, { error: 'Слишком много запросов. Подождите минуту.' });
    }
    const body = await readJsonBody(req);
    const listingId = Number(body.listingId);
    if (!Number.isInteger(listingId) || listingId <= 0) {
      return sendJson(res, 400, { error: 'Некорректный идентификатор товара.' });
    }

    // Перечитываем пользователя, чтобы баланс был актуальным
    const fresh = getSessionUser(cookies[SESSION_COOKIE]);
    const result = buyMarketListing(listingId, fresh);
    if (result.error) {
      return sendJson(res, 400, { error: result.error });
    }
    return sendJson(res, 200, result);
  }

  if (pathname === '/api/market/my' && req.method === 'GET') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) {
      return sendJson(res, 401, { error: 'Сначала войдите в аккаунт.' });
    }
    const mine = listMarketListings().filter((l) => Number(l.seller_id) === Number(user.id));
    return sendJson(res, 200, { listings: mine, deals: listMyMarketDeals(user.id) });
  }

  // ---------------- Рынок акций ----------------

  if (pathname === '/api/stocks' && req.method === 'GET') {
    // Цены «догоняются» при каждом чтении, поэтому рынок растёт сам
    const rows = listStocks().map((s) => {
      const base = Number(s.base_price) || Number(s.price) || 1;
      const price = Number(s.price) || 1;
      const rate = Number(s.growth_per_hour) || 0;
      return {
        id: Number(s.id),
        ticker: s.ticker,
        name: s.name,
        description: s.description,
        price: roundMoney(price),
        basePrice: roundMoney(base),
        growthPerHour: rate,
        growthFromStart: roundMoney(((price / base) - 1) * 100),
        growth24h: roundMoney((Math.pow(1 + rate, 24) - 1) * 100),
        createdAt: s.created_at,
      };
    });
    return sendJson(res, 200, rows);
  }

  if (pathname === '/api/stocks' && req.method === 'POST') {
    // Добавлять акции могут только админы (Руководитель 95+ и Основатель)
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user || user.rank_level < STOCK_ADMIN_LEVEL) {
      return sendJson(res, 403, { error: 'Добавлять акции может только администрация (уровень 95+).' });
    }

    const body = await readJsonBody(req);
    const ticker = String(body.ticker || '').trim().toUpperCase();
    const name = String(body.name || '').trim();
    const description = String(body.description || '').trim();
    const price = Number(body.price);
    const growthPerHour = Number(body.growthPerHour ?? 0.01);

    if (!/^[A-Z0-9]{2,8}$/.test(ticker)) {
      return sendJson(res, 400, { error: 'Тикер: 2–8 символов, латиница и цифры (например RSE).' });
    }
    if (name.length < 2 || name.length > 60) {
      return sendJson(res, 400, { error: 'Название: от 2 до 60 символов.' });
    }
    if (description.length > 500) {
      return sendJson(res, 400, { error: 'Описание: не более 500 символов.' });
    }
    if (!Number.isFinite(price) || price <= 0 || price > STOCK_MAX_PRICE) {
      return sendJson(res, 400, { error: 'Начальная цена должна быть положительным числом.' });
    }
    if (!Number.isFinite(growthPerHour) || growthPerHour < -0.05 || growthPerHour > 0.2) {
      return sendJson(res, 400, { error: 'Рост в час: от -0.05 до 0.2 (то есть от -5% до +20%).' });
    }
    if (findStockByTicker(ticker)) {
      return sendJson(res, 409, { error: 'Акция с таким тикером уже существует.' });
    }

    const id = createStock({
      ticker, name, description, price, growthPerHour, createdBy: user.username,
    });
    return sendJson(res, 200, { ok: true, id });
  }

  const stockMatch = pathname.match(/^\/api\/stocks\/(\d+)$/);
  if (stockMatch) {
    const stockId = Number(stockMatch[1]);

    if (req.method === 'PUT') {
      const user = getSessionUser(cookies[SESSION_COOKIE]);
      if (!user || user.rank_level < STOCK_ADMIN_LEVEL) {
        return sendJson(res, 403, { error: 'Изменять акции может только администрация (уровень 95+).' });
      }
      const body = await readJsonBody(req);
      const name = body.name == null ? null : String(body.name).trim();
      const description = body.description == null ? null : String(body.description).trim();
      const price = body.price == null ? null : Number(body.price);
      const growthPerHour = body.growthPerHour == null ? null : Number(body.growthPerHour);

      if (name !== null && (name.length < 2 || name.length > 60)) {
        return sendJson(res, 400, { error: 'Название: от 2 до 60 символов.' });
      }
      if (description !== null && description.length > 500) {
        return sendJson(res, 400, { error: 'Описание: не более 500 символов.' });
      }
      if (price !== null && (!Number.isFinite(price) || price <= 0 || price > STOCK_MAX_PRICE)) {
        return sendJson(res, 400, { error: 'Цена должна быть положительным числом.' });
      }
      if (growthPerHour !== null && (!Number.isFinite(growthPerHour) || growthPerHour < -0.05 || growthPerHour > 0.2)) {
        return sendJson(res, 400, { error: 'Рост в час: от -0.05 до 0.2.' });
      }

      const ok = updateStock(stockId, { name, description, price, growthPerHour });
      if (!ok) return sendJson(res, 404, { error: 'Акция не найдена.' });
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'DELETE') {
      const user = getSessionUser(cookies[SESSION_COOKIE]);
      if (!user || user.rank_level < STOCK_ADMIN_LEVEL) {
        return sendJson(res, 403, { error: 'Снимать акции с торгов может только администрация (уровень 95+).' });
      }
      const ok = removeStock(stockId);
      if (!ok) return sendJson(res, 404, { error: 'Акция не найдена.' });
      return sendJson(res, 200, { ok: true });
    }
  }

  if (pathname === '/api/stocks/buy' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) return sendJson(res, 401, { error: 'Сначала войдите в аккаунт.' });
    if (!user.game_nickname) {
      return sendJson(res, 403, { error: 'Сначала подтвердите игровой профиль — введите свой ник с игрового сервера.', code: 'GAME_PROFILE_REQUIRED' });
    }
    if (rateLimited(req, 30, 60_000)) {
      return sendJson(res, 429, { error: 'Слишком много запросов. Подождите минуту.' });
    }
    const body = await readJsonBody(req);
    const result = buyStock(Number(body.stockId), Number(body.quantity), user);
    if (result.error) return sendJson(res, 400, { error: result.error });
    return sendJson(res, 200, result);
  }

  if (pathname === '/api/stocks/sell' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) return sendJson(res, 401, { error: 'Сначала войдите в аккаунт.' });
    if (!user.game_nickname) {
      return sendJson(res, 403, { error: 'Сначала подтвердите игровой профиль — введите свой ник с игрового сервера.', code: 'GAME_PROFILE_REQUIRED' });
    }
    if (rateLimited(req, 30, 60_000)) {
      return sendJson(res, 429, { error: 'Слишком много запросов. Подождите минуту.' });
    }
    const body = await readJsonBody(req);
    const result = sellStock(Number(body.stockId), Number(body.quantity), user);
    if (result.error) return sendJson(res, 400, { error: result.error });
    return sendJson(res, 200, result);
  }

  if (pathname === '/api/stocks/my' && req.method === 'GET') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) return sendJson(res, 401, { error: 'Сначала войдите в аккаунт.' });
    return sendJson(res, 200, listMyPortfolio(user.id));
  }

  // ---------------- Автодонат ----------------

  if (pathname === '/api/donate/packages' && req.method === 'GET') {
    return sendJson(res, 200, getDonatePackages());
  }

  if (pathname === '/api/donate/order' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) return sendJson(res, 401, { error: 'Сначала войдите в аккаунт.' });
    if (rateLimited(req, 15, 60_000)) {
      return sendJson(res, 429, { error: 'Слишком много запросов. Подождите минуту.' });
    }
    const body = await readJsonBody(req);
    const result = await createDonateOrder(user, body);
    if (result.error) {
      return sendJson(res, result.status || 400, { error: result.error, code: result.code });
    }
    return sendJson(res, 200, result);
  }

  if (pathname === '/api/donate/history' && req.method === 'GET') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) return sendJson(res, 401, { error: 'Сначала войдите в аккаунт.' });
    return sendJson(res, 200, listDonateOrders(user.id).map(publicOrder));
  }

  const donateOrderMatch = pathname.match(/^\/api\/donate\/order\/(\d+)$/);
  if (donateOrderMatch && req.method === 'GET') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) return sendJson(res, 401, { error: 'Сначала войдите в аккаунт.' });
    const order = getDonateOrder(Number(donateOrderMatch[1]));
    if (!order) return sendJson(res, 404, { error: 'Заказ не найден.' });
    if (Number(order.user_id) !== Number(user.id) && user.rank_level < 95) {
      return sendJson(res, 403, { error: 'Доступ запрещён.' });
    }
    return sendJson(res, 200, publicOrder(order));
  }

  if (pathname === '/api/donate/webhook' && req.method === 'POST') {
    // Уведомление платёжного шлюза об оплате заказа.
    // Секрет: заголовок X-Payment-Secret или ?secret= (PAYMENT_WEBHOOK_SECRET).
    const url = new URL(req.url, 'http://localhost');
    const provided = String(req.headers['x-payment-secret'] || url.searchParams.get('secret') || '');
    const a = Buffer.from(provided);
    const b = Buffer.from(PAYMENT_WEBHOOK_SECRET);
    if (!a.length || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return sendJson(res, 401, { error: 'Неверный секрет вебхука.' });
    }
    const body = await readJsonBody(req);
    const orderId = Number(body.orderId ?? body.order_id ?? body.id);
    const status = String(body.status || 'paid').toLowerCase();
    const order = getDonateOrder(orderId);
    if (!order) return sendJson(res, 404, { error: 'Заказ не найден.' });
    if (status !== 'paid' && status !== 'success' && status !== 'succeeded') {
      return sendJson(res, 200, { ok: true, status: 'ignored' });
    }
    if (Number.isFinite(Number(body.amount)) && Number(body.amount) > 0
      && Math.abs(Number(body.amount) - Number(order.amount_rub)) > 0.01) {
      return sendJson(res, 400, { error: 'Сумма не совпадает с заказом.' });
    }
    const done = await completeDonateOrder(orderId);
    return sendJson(res, 200, { ok: true, order: publicOrder(done) });
  }

  // ---------------- Интеграция с игровым сервером SA-MP ----------------

  if (pathname === '/api/game/login' && req.method === 'POST') {
    // Вход по нику с игрового сервера: пароль не нужен,
    // но ник обязан существовать в game_players (значит, игрок реально заходил в игру).
    if (rateLimited(req, 15, 60_000)) {
      return sendJson(res, 429, { error: 'Слишком много попыток. Подождите минуту.' });
    }
    const body = await readJsonBody(req);
    const nickname = String(body.nickname || '').trim();

    if (!/^[a-zA-Z0-9_]{3,24}$/.test(nickname)) {
      return sendJson(res, 400, { error: 'Ник: 3–24 символа, латиница, цифры и «_».' });
    }

    const player = findGamePlayerByNickname(nickname);
    if (!player) {
      return sendJson(res, 401, { error: 'Игрок с таким ником не найден на сервере. Зайдите в игру и повторите.' });
    }

    // 1. Аккаунт уже привязан к этому игровому нику
    let user = findUserByGameNickname(player.nickname);

    // 2. Аккаунт сайта с таким же ником (без привязки) — привязываем
    if (!user) {
      user = findUserByUsername(player.nickname);
      if (user) {
        if (user.game_nickname && String(user.game_nickname).toLowerCase() !== String(player.nickname).toLowerCase()) {
          return sendJson(res, 409, { error: 'Этот ник уже занят другим аккаунтом сайта.' });
        }
        const linked = linkGameProfile(user.id, player.nickname);
        if (linked.error) return sendJson(res, 400, { error: linked.error });
      }
    }

    // 3. Новый игрок — создаём аккаунт сайта и привязываем профиль
    if (!user) {
      const salt = crypto.randomBytes(16).toString('hex');
      const randomPassword = crypto.randomBytes(32).toString('hex');
      const userId = createUser(player.nickname, hashPassword(randomPassword, salt), salt, 0);
      const linked = linkGameProfile(userId, player.nickname);
      if (linked.error) return sendJson(res, 400, { error: linked.error });
      user = findUserById(userId);
    }

    if (!user) return sendJson(res, 500, { error: 'Не удалось создать аккаунт.' });

    const token = createSession(user.id);
    return sendJson(
      res,
      200,
      { ok: true, user: { id: user.id, username: user.username, gameNickname: player.nickname } },
      { 'Set-Cookie': sessionCookie(token, SESSION_TTL_MS / 1000, isSecureRequest(req)) }
    );
  }

  if (pathname === '/api/game/link' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) return sendJson(res, 401, { error: 'Сначала войдите в аккаунт.' });
    if (rateLimited(req, 10, 60_000)) {
      return sendJson(res, 429, { error: 'Слишком много попыток. Подождите минуту.' });
    }
    const body = await readJsonBody(req);
    const nickname = String(body.nickname || '').trim();
    const password = String(body.password || '');

    if (!/^[a-zA-Z0-9_]{3,24}$/.test(nickname)) {
      return sendJson(res, 400, { error: 'Ник: 3–24 символа, латиница, цифры и «_» (например John_Doe).' });
    }

    let verifiedPlayer = null;
    if (GAME_SERVER_URL) {
      if (!password) {
        return sendJson(res, 400, { error: 'Введите пароль от игрового аккаунта.' });
      }
      const check = await verifyGameLogin(nickname, password);
      if (!check.ok) {
        return sendJson(res, check.status || 400, { error: check.error });
      }
      verifiedPlayer = check.player;
    }

    const result = linkGameProfile(user.id, nickname, verifiedPlayer);
    if (result.error) return sendJson(res, 400, { error: result.error });
    return sendJson(res, 200, result);
  }

  if (pathname === '/api/game/unlink' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) return sendJson(res, 401, { error: 'Сначала войдите в аккаунт.' });
    unlinkGameProfile(user.id);
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/game/players' && req.method === 'GET') {
    return sendJson(res, 200, listGamePlayers());
  }

  if (pathname === '/api/game/donations' && req.method === 'GET') {
    // Очередь несинхронизированных донатов: игровой сервер забирает её
    // и начисляет деньги игрокам (запрос с X-Game-Key).
    if (!checkGameKey(req)) {
      return sendJson(res, 401, { error: 'Неверный ключ игрового сервера.' });
    }
    const pending = listPendingDonations().map((o) => ({
      id: Number(o.id),
      nickname: o.game_nickname,
      amount: Number(o.credit_amount),
      orderId: Number(o.id),
      createdAt: o.paid_at || o.created_at,
    }));
    return sendJson(res, 200, pending);
  }

  const donationAckMatch = pathname.match(/^\/api\/game\/donations\/(\d+)\/ack$/);
  if (donationAckMatch && req.method === 'POST') {
    // Подтверждение: игровой сервер зачислил деньги игроку.
    if (!checkGameKey(req)) {
      return sendJson(res, 401, { error: 'Неверный ключ игрового сервера.' });
    }
    const ok = ackDonation(Number(donationAckMatch[1]));
    if (!ok) return sendJson(res, 404, { error: 'Начисление не найдено.' });
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/game/servers' && req.method === 'GET') {
    return sendJson(res, 200, listGameServers());
  }

  if (pathname === '/api/game/player' && req.method === 'POST') {
    // Вызывается игровым сервером (Pawn-плагин / HTTP-запрос)
    if (!checkGameKey(req)) {
      return sendJson(res, 401, { error: 'Неверный ключ игрового сервера.' });
    }
    const body = await readJsonBody(req, 64 * 1024);
    if (!body.nickname || String(body.nickname).length < 2) {
      return sendJson(res, 400, { error: 'Не указан nickname.' });
    }
    return sendJson(res, 200, { ok: true, player: upsertGamePlayer(body) });
  }

  if (pathname === '/api/game/server-status' && req.method === 'POST') {
    if (!checkGameKey(req)) {
      return sendJson(res, 401, { error: 'Неверный ключ игрового сервера.' });
    }
    const body = await readJsonBody(req);
    const id = Number(body.serverId);
    if (!id) return sendJson(res, 400, { error: 'Не указан serverId.' });
    updateGameServer(id, { online: body.online, isOnline: body.isOnline !== false });
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 404, { error: 'Не найдено' });
}

// ---------------- Статика ----------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const PAGES = {
  '/': 'index.html',
  '/login': 'login.html',
  '/register': 'register.html',
  '/account': 'account.html',
  '/market': 'market.html',
  '/stocks': 'stocks.html',
  '/donate': 'donate.html',
  '/stats': 'stats.html',
  '/admin': 'admin.html',
  '/announcements': 'announcements.html',
  '/game': 'game.html',
};

function serveStatic(req, res, pathname) {
  let filePath;
  if (Object.prototype.hasOwnProperty.call(PAGES, pathname)) {
    filePath = path.join(PUBLIC_DIR, PAGES[pathname]);
  } else {
    const resolved = path.normalize(path.join(PUBLIC_DIR, pathname));
    if (resolved !== PUBLIC_DIR && !resolved.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Доступ запрещён');
      return;
    }
    filePath = resolved;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      fs.readFile(path.join(PUBLIC_DIR, '404.html'), (err2, notFound) => {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(err2 ? '404 — страница не найдена' : notFound);
      });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const noCache = ['.html', '.js', '.css'].includes(ext);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': data.length,
      'X-Content-Type-Options': 'nosniff',
      // HTML/JS/CSS не кэшируем, чтобы правки сразу доходили до браузера
      'Cache-Control': noCache ? 'no-store, must-revalidate' : 'public, max-age=3600',
    });
    if (req.method === 'HEAD') res.end();
    else res.end(data);
  });
}

// ---------------- Сервер ----------------

const server = http.createServer(async (req, res) => {
  try {
    applySecurityHeaders(res);
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    let pathname = url.pathname;
    try { pathname = decodeURIComponent(pathname); } catch { /* оставим как есть */ }

    if (pathname.startsWith('/api/')) {
      const allowed = ['GET', 'POST', 'PUT', 'DELETE'];
      if (!allowed.includes(req.method)) {
        res.writeHead(405, { Allow: allowed.join(', ') });
        res.end('Метод не поддерживается');
        return;
      }
      await handleApi(req, res, pathname);
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      res.end('Метод не поддерживается');
      return;
    }
    serveStatic(req, res, pathname);
  } catch (err) {
    const status = err.status || 500;
    const message = status === 500 ? 'Внутренняя ошибка сервера' : err.message;
    if (!res.headersSent) sendJson(res, status, { error: message });
    else res.end();
  }
});

server.on('error', (err) => {
  console.error('Ошибка сервера:', err.message);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const shown = HOST === '0.0.0.0' ? 'localhost' : HOST;
  console.log(`Сервер запущен: http://${shown}:${PORT}`);
  console.log(`Форум: ${FORUM_URL}`);
});