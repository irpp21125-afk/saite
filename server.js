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
const dgram = require('node:dgram');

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
const GAME_VERIFY_TIMEOUT_MS = 8000;

// Реальный игровой сервер из server.cfg — сайт показывает именно его.
const GAME_SERVER_NAME = 'RASEIU';
const GAME_SERVER_HOST = '185.207.214.14';
const GAME_SERVER_PORT = 1349;
const GAME_SERVER_MODE = 'RP';
const GAME_SERVER_MAXPLAYERS = 300;

// ---------------- Контент сайта по умолчанию ----------------
// Сайт «сам себя наполняет»: если в базе ещё нет сервера, акций, новостей
// и акций-промо — при первом запуске они создаются автоматически.
// Дальше всё уже живёт в базе (game_servers, stocks, announcements) и
// правится через админку/API.
const DEFAULT_STOCKS = [
  {
    ticker: 'RSE',
    name: 'RASEIU Energy',
    description: 'Главная энергетическая компания штата: заправки и заводы по всему RASEIU.',
    price: 120,
    growthPerHour: 0.012,
  },
  {
    ticker: 'LSA',
    name: 'Los Santos Autos',
    description: 'Крупнейший автодилер штата — от бюджетных седанов до спортивных тачек.',
    price: 85,
    growthPerHour: 0.009,
  },
  {
    ticker: 'SBK',
    name: 'Sandy Bank',
    description: 'Надёжный банк с отделениями в каждом городе и стабильными дивидендами.',
    price: 210,
    growthPerHour: 0.006,
  },
  {
    ticker: 'MAL',
    name: 'Malibu Club',
    description: 'Легендарный ночной клуб и сеть развлекательных заведений.',
    price: 64,
    growthPerHour: 0.015,
  },
  {
    ticker: 'TRN',
    name: 'Transit RASEIU',
    description: 'Транспортный холдинг: такси, автобусы и грузоперевозки между городами.',
    price: 150,
    growthPerHour: 0.008,
  },
  {
    ticker: 'LVG',
    name: 'Las Venturas Casino',
    description: 'Казино и отели Лас-Вентураса — самая волатильная акция биржи.',
    price: 310,
    growthPerHour: 0.018,
  },
];

const DEFAULT_NEWS = [
  {
    title: 'Запуск сайта и личных кабинетов',
    body: 'Открыта регистрация аккаунтов. Теперь у каждого игрока есть свой профиль, баланс и статистика в одном месте.',
  },
  {
    title: 'Открыт рынок акций RASEIU',
    body: 'На бирже доступны акции компаний штата. Цены растут автоматически — покупайте выгодно и продавайте дороже.',
  },
  {
    title: 'Торговая площадка игроков',
    body: 'Продавайте транспорт, оружие, ресурсы и услуги другим игрокам. Подтвердите игровой профиль — и торговля открыта.',
  },
];

// Акции (промо-предложения), которые показываются карточками на главной.
const DEFAULT_PROMOS = [
  {
    title: 'VIP на 30 дней',
    badge: '-30%',
    description: 'Ускоренный доход, приоритетный вход на сервер и уникальный чат. Оформите через личный кабинет.',
    price: 'от 199 ₽',
    accent: 'blue',
  },
  {
    title: 'GoldVIP',
    badge: 'Хит',
    description: 'Больше слотов транспорта, увеличенный банк и бонусы к зарплате каждый час.',
    price: 'от 499 ₽',
    accent: 'gold',
  },
  {
    title: 'PremiumVIP+',
    badge: 'Максимум',
    description: 'Все возможности GoldVIP плюс эксклюзивный транспорт, скин и поддержка без очереди.',
    price: 'от 899 ₽',
    accent: 'violet',
  },
  {
    title: 'Стартовый капитал',
    badge: 'Новичкам',
    description: 'Новым игрокам — бонус на первый транспорт и стартовый набор для быстрого старта в штате.',
    price: 'бесплатно',
    accent: 'green',
  },
];

// ---------------- Проверка игрового аккаунта (ник + пароль) ----------------
// Сайт сверяет логин/пароль игрового аккаунта двумя способами (что задано):
//  1) gameServerUrl — игровой сервер сам отвечает на /api/account/verify (HTTP-мост);
//  2) mysql         — сайт напрямую подключается к базе игрового сервера (MySQL).
// Если ничего не задано, вход через игровой сервер отключён (впускает только обычный вход).
//
// Настройки можно задать двумя способами — файл game-config.json (проще)
// или переменные окружения хостинга (GAME_MYSQL_* / GAME_SERVER_URL).
//
// Пример game-config.json:
// {
//   "mysql": {
//     "host": "127.0.0.1",
//     "port": 3306,
//     "user": "root",
//     "password": "пароль_от_базы",
//     "database": "база_игрового_сервера",
//     "table": "Users",            // необязательно — определим сами
//     "nickCol": "Name",           // необязательно — определим сами
//     "passCol": "Password",       // необязательно — определим сами
//     "hash": "md5"                // md5 | sha256 | sha1 | plain | auto
//   },
//   "gameServerUrl": "https://адрес-игрового-сервера"
// }
const GAME_CONFIG_FILE = path.join(__dirname, 'game-config.json');

function readGameConfigFile() {
  try {
    if (!fs.existsSync(GAME_CONFIG_FILE)) return {};
    // Убираем BOM (его добавляют некоторые редакторы/блокнот Windows)
    const raw = fs.readFileSync(GAME_CONFIG_FILE, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.log('⚠ game-config.json не прочитан:', err.message);
    return {};
  }
}

const GAME_CONFIG = readGameConfigFile();
const GAME_CFG_MYSQL = GAME_CONFIG.mysql || {};

// Адрес игрового сервера для проверки профиля по нику и паролю (HTTP-мост).
// Если не задан, игровой профиль проверяется только по наличию игрока
// в таблице game_players (данные присылает сам игровой сервер).
const GAME_SERVER_URL = String(
  process.env.GAME_SERVER_URL || GAME_CONFIG.gameServerUrl || ''
).replace(/\/+$/, '');

const GAME_MYSQL = {
  host: String(process.env.GAME_MYSQL_HOST || GAME_CFG_MYSQL.host || '').trim(),
  port: Number(process.env.GAME_MYSQL_PORT || GAME_CFG_MYSQL.port) || 3306,
  user: String(process.env.GAME_MYSQL_USER || GAME_CFG_MYSQL.user || '').trim(),
  password: String(process.env.GAME_MYSQL_PASSWORD ?? GAME_CFG_MYSQL.password ?? ''),
  database: String(process.env.GAME_MYSQL_DB || GAME_CFG_MYSQL.database || '').trim(),
  table: String(process.env.GAME_MYSQL_TABLE || GAME_CFG_MYSQL.table || '').trim(),
  nickCol: String(process.env.GAME_MYSQL_NICK_COL || GAME_CFG_MYSQL.nickCol || '').trim(),
  passCol: String(process.env.GAME_MYSQL_PASS_COL || GAME_CFG_MYSQL.passCol || '').trim(),
  saltCol: String(process.env.GAME_MYSQL_SALT_COL || GAME_CFG_MYSQL.saltCol || '').trim(),
  // Схема пароля мода: SHA256_PassHash(password, salt) = sha256(password + salt) hex UPPER
  hash: String(process.env.GAME_MYSQL_HASH || GAME_CFG_MYSQL.hash || 'samp').trim().toLowerCase(),
};
const GAME_MYSQL_ENABLED = Boolean(GAME_MYSQL.host && GAME_MYSQL.user && GAME_MYSQL.database);
// Есть ли вообще способ проверить пароль игрового аккаунта
const GAME_ACCOUNT_VERIFY_ENABLED = Boolean(GAME_SERVER_URL || GAME_MYSQL_ENABLED);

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
      bc_balance INTEGER NOT NULL DEFAULT 0,
      rub_balance REAL NOT NULL DEFAULT 0,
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
  // Простые пары ключ-значение для статистики сайта (рекорд онлайна и т.п.)
  db.exec(`
    CREATE TABLE IF NOT EXISTS site_stats (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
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
  // Услуги (VIP / GoldVIP / PremiumVIP+): выдача из админ-панели и синхронизация с игровым сервером
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_services (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      username TEXT NOT NULL,
      service TEXT NOT NULL,
      granted_by INTEGER,
      granted_by_name TEXT NOT NULL DEFAULT '',
      expires_at TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      synced INTEGER NOT NULL DEFAULT 0,
      synced_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  // Настройки сайта (флаги «начальные данные уже засеяны» и т.п.)
  db.exec(`
    CREATE TABLE IF NOT EXISTS site_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS service_sync_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      event_id INTEGER NOT NULL,
      user_id INTEGER,
      username TEXT NOT NULL,
      service TEXT NOT NULL,
      expires_at TEXT,
      payload TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TEXT NOT NULL,
      synced_at TEXT
    )
  `);
  // Промокоды: код выдаёт привилегию на N дней (или баланс)
  db.exec(`
    CREATE TABLE IF NOT EXISTS promo_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      service TEXT NOT NULL,
      days INTEGER NOT NULL DEFAULT 30,
      max_uses INTEGER,
      uses INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  // Покупки привилегий в магазине (для истории и статистики)
  db.exec(`
    CREATE TABLE IF NOT EXISTS shop_purchases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      username TEXT NOT NULL,
      service TEXT NOT NULL,
      days INTEGER NOT NULL,
      price REAL NOT NULL,
      grant_id INTEGER,
      source TEXT NOT NULL DEFAULT 'buy',
      created_at TEXT NOT NULL
    )
  `);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  // Миграция: привязка игрового профиля к аккаунту сайта
  try {
    db.prepare('ALTER TABLE users ADD COLUMN game_nickname TEXT').run();
  } catch {
    /* колонка уже есть */
  }
  // Миграция: игровые балансы BC и Руб (синхронизируются с игровым сервером)
  try {
    db.prepare('ALTER TABLE game_players ADD COLUMN bc_balance INTEGER NOT NULL DEFAULT 0').run();
  } catch {
    /* колонка уже есть */
  }
  try {
    db.prepare('ALTER TABLE game_players ADD COLUMN rub_balance REAL NOT NULL DEFAULT 0').run();
  } catch {
    /* колонка уже есть */
  }
  // Записи игрового сервера: реальный адрес из server.cfg.
  const serverCount = db.prepare('SELECT COUNT(*) AS c FROM game_servers').get().c;
  if (Number(serverCount) === 0) {
    db.prepare('INSERT INTO game_servers (name, host, port, mode, max_players) VALUES (?, ?, ?, ?, ?)')
      .run(GAME_SERVER_NAME, GAME_SERVER_HOST, GAME_SERVER_PORT, GAME_SERVER_MODE, GAME_SERVER_MAXPLAYERS);
  } else {
    // Миграция: заменяем старые заглушки 127.0.0.1 на реальный сервер из server.cfg
    const placeholders = db.prepare("SELECT id FROM game_servers WHERE host = '127.0.0.1'").all();
    if (placeholders.length) {
      const now = new Date().toISOString();
      db.prepare('UPDATE game_servers SET name = ?, host = ?, port = ?, mode = ?, max_players = ?, updated_at = ? WHERE id = ?')
        .run(GAME_SERVER_NAME, GAME_SERVER_HOST, GAME_SERVER_PORT, GAME_SERVER_MODE, GAME_SERVER_MAXPLAYERS, now, placeholders[0].id);
      for (const p of placeholders.slice(1)) {
        db.prepare('DELETE FROM game_servers WHERE id = ?').run(p.id);
      }
    }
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
      jsonStore.userServices ||= [];
      jsonStore.serviceSyncQueue ||= [];
      jsonStore.promoCodes ||= [];
      jsonStore.shopPurchases ||= [];
      jsonStore.nextPromoId ||= (jsonStore.promoCodes.length + 1);
      jsonStore.nextShopPurchaseId ||= (jsonStore.shopPurchases.length + 1);
      jsonStore.nextServiceId ||= (jsonStore.userServices.length + 1);
      jsonStore.nextServiceSyncId ||= (jsonStore.serviceSyncQueue.length + 1);
      jsonStore.nextAnnouncementId ||= (jsonStore.announcements.length + 1);
    } else {
      jsonStore = { users: [], sessions: [], announcements: [], gamePlayers: [], nextId: 1, nextAnnouncementId: 1 };
      jsonStore.marketListings = [];
      jsonStore.marketDeals = [];
      jsonStore.stocks = [];
      jsonStore.stockHoldings = [];
      jsonStore.stockTrades = [];
      jsonStore.userServices = [];
      jsonStore.serviceSyncQueue = [];
    }
  } catch (fileErr) {
    console.log('⚠ Файл недоступен, данные хранятся в памяти (сбросятся при перезапуске)');
    jsonStore = { users: [], sessions: [], announcements: [], gamePlayers: [], nextId: 1, nextAnnouncementId: 1 };
    jsonStore.marketListings = [];
    jsonStore.marketDeals = [];
    jsonStore.stocks = [];
    jsonStore.stockHoldings = [];
    jsonStore.stockTrades = [];
    jsonStore.userServices = [];
    jsonStore.serviceSyncQueue = [];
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

// ---------------- Настройки сайта (ключ-значение) ----------------

function getSetting(key, fallback = null) {
  if (db) {
    const row = db.prepare('SELECT value FROM site_settings WHERE key = ?').get(key);
    return row ? row.value : fallback;
  }
  jsonStore.siteSettings ||= {};
  return jsonStore.siteSettings[key] ?? fallback;
}

function setSetting(key, value) {
  const str = String(value);
  if (db) {
    db.prepare(`
      INSERT INTO site_settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, str);
    return;
  }
  jsonStore.siteSettings ||= {};
  jsonStore.siteSettings[key] = str;
  saveJsonStore();
}

// Автонаполнение сайта при первом запуске: сервер, акции, новости.
// Вызывается один раз после инициализации хранилища.
function seedDefaultContent() {
  if (getSetting('seeded_v1') === '1') return;

  // 1. Сервер из server.cfg (если таблица game_servers пустая)
  try {
    const hasServer = db
      ? Number(db.prepare('SELECT COUNT(*) AS c FROM game_servers').get().c) > 0
      : (jsonStore.gameServers || []).length > 0;
    if (!hasServer) {
      if (db) {
        db.prepare('INSERT INTO game_servers (name, host, port, mode, max_players) VALUES (?, ?, ?, ?, ?)')
          .run(GAME_SERVER_NAME, GAME_SERVER_HOST, GAME_SERVER_PORT, GAME_SERVER_MODE, GAME_SERVER_MAXPLAYERS);
      } else {
        jsonStore.gameServers = jsonStore.gameServers || [];
        jsonStore.gameServers.push({
          id: 1, name: GAME_SERVER_NAME, host: GAME_SERVER_HOST, port: GAME_SERVER_PORT,
          mode: GAME_SERVER_MODE, max_players: GAME_SERVER_MAXPLAYERS, online: 0, is_online: 0,
        });
      }
      console.log('✓ Добавлен игровой сервер из server.cfg');
    }
  } catch (err) {
    console.log('⚠ seed game_servers:', err.message);
  }

  // 2. Акции биржи (если ещё нет ни одной)
  try {
    const hasStocks = db
      ? Number(db.prepare('SELECT COUNT(*) AS c FROM stocks WHERE is_active = 1').get().c) > 0
      : (jsonStore.stocks || []).some((s) => Number(s.is_active) !== 0);
    if (!hasStocks) {
      for (const st of DEFAULT_STOCKS) {
        if (findStockByTicker(st.ticker)) continue;
        createStock({ ...st, createdBy: 'system' });
      }
      console.log(`✓ Добавлены стартовые акции биржи (${DEFAULT_STOCKS.length})`);
    }
  } catch (err) {
    console.log('⚠ seed stocks:', err.message);
  }

  // 3. Игровые порты (PUSH-статус) — если их ещё нет
  try {
    const actual = db ? listGameServers() : (jsonStore.gameServers || []);
    if (actual.length) updateGameServer(actual[0].id, { online: 0, isOnline: false });
  } catch { /* ignore */ }

  setSetting('seeded_v1', '1');
}

// Новости на главной: если в объявлениях есть записи — показываем их,
// иначе встроенные стартовые новости. Промо-акции хранятся в настройках
// (promos_json), если их нет — берутся встроенные.
function listSiteNews() {
  const posts = listAnnouncements().slice(0, 4).map((a) => ({
    id: Number(a.id),
    title: a.title,
    body: a.body,
    author: a.author || '',
    createdAt: a.created_at,
    pinned: Boolean(Number(a.pinned)),
  }));
  if (posts.length) return posts;
  return DEFAULT_NEWS.map((n, i) => ({
    id: -(i + 1),
    title: n.title,
    body: n.body,
    author: 'RASEIU',
    createdAt: new Date().toISOString(),
    pinned: false,
  }));
}

function listSitePromos() {
  const raw = getSetting('promos_json', '');
  if (raw) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length) return arr;
    } catch { /* ignore */ }
  }
  return DEFAULT_PROMOS;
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
// CSP: разрешаем inline-скрипты (их внедряют расширения браузера — Kaspersky,
// Cloudflare и т.п.) и их домены, иначе расширение ломает страницу и JS сайта.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://me.kis.v2.scr.kaspersky-labs.com wss://me.kis.v2.scr.kaspersky-labs.com https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline'", // в HTML остаются inline-стили
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self' https://static.cloudflareinsights.com",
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

// ---------------- Услуги (VIP / GoldVIP / PremiumVIP+) ----------------
// Администрация выдаёт услугу игроку в админ-панели. Выдача сразу сохраняется
// в БД и ставится в очередь синхронизации: как только сайт может связаться
// с игровым сервером (GAME_SERVER_URL), услуга отправляется туда; если сервер
// недоступен — повторяется автоматически, пока не дойдёт. Дополнительно игровой
// сервер может сам забирать очередь через POST /api/game/services/pending.

const SERVICE_TYPES = [
  { id: 'vip', name: 'VIP', game_group: 'vip', description: 'Базовая VIP-услуга' },
  { id: 'goldvip', name: 'GoldVIP', game_group: 'goldvip', description: 'Расширенная VIP-услуга' },
  { id: 'premiumvip', name: 'PremiumVIP+', game_group: 'premiumvip', description: 'Максимальная VIP-услуга' },
];
const SERVICE_MIN_LEVEL = 95; // Руководитель и выше
const SERVICE_MAX_DAYS = 3650;
const SERVICE_SYNC_TIMEOUT_MS = 8000;
const SERVICE_SYNC_INTERVAL_MS = 20_000;

// ---------------- Магазин привилегий (донат) ----------------
// Обычные пользователи покупают привилегии за баланс своего аккаунта сайта.
// Цена за 1 день фиксирована для каждого типа услуги. Покупка автоматически
// выдаёт услугу (grantUserService) — она попадёт в очередь синхронизации с игровым сервером.
const SHOP_SERVICE_PRICES_RUB_PER_DAY = {
  vip: 15,        // VIP — 15 ₽/день
  goldvip: 30,    // GoldVIP — 30 ₽/день
  premiumvip: 50, // PremiumVIP+ — 50 ₽/день
};
const SHOP_MIN_DAYS = 1;
const SHOP_MAX_DAYS = 365;
const SHOP_DEFAULT_DAYS = 30;

// Промокоды: код → тип услуги + количество дней. Хранятся в таблице promo_codes.
// maxUses = null — unlimited. adminOnly не используется (код вводит любой пользователь).

function getServiceType(id) {
  const key = String(id || '').trim().toLowerCase();
  return SERVICE_TYPES.find((s) => s.id === key) || null;
}

function serviceExpiryIso(days) {
  const d = Number(days);
  if (!Number.isFinite(d) || d <= 0) return null; // бессрочно
  const clamped = Math.min(SERVICE_MAX_DAYS, Math.max(0.01, d));
  return new Date(Date.now() + clamped * 24 * 60 * 60 * 1000).toISOString();
}

function listUserServices(userId = null) {
  const uid = userId === null ? null : Number(userId);
  let rows;
  if (db) {
    rows = uid
      ? db.prepare('SELECT * FROM user_services WHERE user_id = ? ORDER BY id DESC').all(uid)
      : db.prepare('SELECT * FROM user_services ORDER BY id DESC').all();
  } else {
    rows = [...(jsonStore.userServices || [])]
      .filter((r) => !uid || Number(r.user_id) === uid)
      .sort((a, b) => Number(b.id) - Number(a.id));
  }
  return rows;
}

function findServiceGrant(id) {
  const gid = Number(id);
  if (!Number.isInteger(gid) || gid <= 0) return null;
  if (db) return db.prepare('SELECT * FROM user_services WHERE id = ?').get(gid) || null;
  return (jsonStore.userServices || []).find((r) => Number(r.id) === gid) || null;
}

// Активные (не отозванные и не истёкшие) выдачи. Если у игрока несколько
// выдач одной услуги — берётся самая «поздняя» (ещё активная как можно дольше).
function activeServiceGrants(rows = null) {
  const now = Date.now();
  const list = rows || listUserServices();
  return list.filter((r) => {
    if (r.status !== 'active') return false;
    if (!r.expires_at) return true;
    const t = Date.parse(r.expires_at);
    return Number.isFinite(t) && t > now;
  });
}

// Итоговый набор услуг для игрока: одна запись на каждый тип услуги.
// Более старшая VIP-услуга имеет приоритет: относясь к одному игроку,
// PremiumVIP+ перекрывает GoldVIP, GoldVIP перекрывает VIP.
function resolveUserServices(userId) {
  const active = activeServiceGrants(listUserServices(userId));
  const byType = new Map();
  for (const g of active) {
    const prev = byType.get(g.service);
    if (!prev) { byType.set(g.service, g); continue; }
    // если истёк — берём активную; иначе ту, что действует дольше
    const prevExp = prev.expires_at ? Date.parse(prev.expires_at) : Infinity;
    const curExp = g.expires_at ? Date.parse(g.expires_at) : Infinity;
    if (curExp > prevExp) byType.set(g.service, g);
  }
  return byType;
}

// Самая старшая активная услуга: PremiumVIP+ > GoldVIP > VIP
// (в SERVICE_TYPES услуги идут от младшей к старшей, поэтому идём с конца)
function primaryUserService(userId) {
  const byType = resolveUserServices(userId);
  for (let i = SERVICE_TYPES.length - 1; i >= 0; i -= 1) {
    const t = SERVICE_TYPES[i];
    const g = byType.get(t.id);
    if (g) {
      const exp = g.expires_at ? Date.parse(g.expires_at) : null;
      const daysLeft = exp ? Math.max(0, Math.ceil((exp - Date.now()) / (24 * 60 * 60 * 1000))) : null;
      return { type: t, grant: g, expiresAt: g.expires_at || null, daysLeft };
    }
  }
  return null;
}

function expireOverdueServices() {
  const nowIso = new Date().toISOString();
  const now = Date.now();
  if (db) {
    const rows = db.prepare("SELECT * FROM user_services WHERE status = 'active' AND expires_at IS NOT NULL").all();
    for (const r of rows) {
      const t = Date.parse(r.expires_at);
      if (Number.isFinite(t) && t <= now) {
        db.prepare("UPDATE user_services SET status = 'expired', updated_at = ? WHERE id = ?").run(nowIso, r.id);
      }
    }
    return;
  }
  let changed = false;
  for (const r of jsonStore.userServices || []) {
    if (r.status === 'active' && r.expires_at) {
      const t = Date.parse(r.expires_at);
      if (Number.isFinite(t) && t <= now) { r.status = 'expired'; r.updated_at = nowIso; changed = true; }
    }
  }
  if (changed) saveJsonStore();
}

function grantUserService({ userId, service, days, actor }) {
  expireOverdueServices();
  const type = getServiceType(service);
  if (!type) return { error: 'Неизвестная услуга.' };
  const target = findUserById(userId);
  if (!target) return { error: 'Игрок не найден.' };

  const expiresAt = serviceExpiryIso(days);
  const now = new Date().toISOString();
  let grantId;
  if (db) {
    const info = db.prepare(`
      INSERT INTO user_services (user_id, username, service, granted_by, granted_by_name, expires_at, status, synced, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'active', 0, ?, ?)
    `).run(target.id, target.username, type.id, actor ? actor.id : null, actor ? actor.username : '', expiresAt, now, now);
    grantId = Number(info.lastInsertRowid);
  } else {
    grantId = jsonStore.nextServiceId = (jsonStore.nextServiceId || 1) + 1;
    jsonStore.userServices.push({
      id: grantId,
      user_id: Number(target.id),
      username: target.username,
      service: type.id,
      granted_by: actor ? actor.id : null,
      granted_by_name: actor ? actor.username : '',
      expires_at: expiresAt,
      status: 'active',
      synced: 0,
      synced_at: null,
      created_at: now,
      updated_at: now,
    });
    saveJsonStore();
  }

  // Ставим в очередь синхронизации; отправка — по событию (см. scheduleServiceSync)
  const eventId = enqueueServiceSync('grant', grantId, target, type.id, expiresAt);
  scheduleServiceSync(0);

  return {
    ok: true,
    grant: {
      id: grantId,
      userId: Number(target.id),
      username: target.username,
      service: type.id,
      serviceName: type.name,
      expiresAt,
      days: expiresAt ? Number(days) : 0,
      eventId,
    },
  };
}

function revokeUserService(id, actor) {
  const grant = findServiceGrant(id);
  if (!grant) return { error: 'Выдача услуги не найдена.' };
  if (grant.status !== 'active') return { error: 'Услуга уже не активна.' };
  const now = new Date().toISOString();
  if (db) {
    db.prepare("UPDATE user_services SET status = 'revoked', updated_at = ? WHERE id = ?").run(now, grant.id);
  } else {
    grant.status = 'revoked';
    grant.updated_at = now;
    saveJsonStore();
  }
  const eventId = enqueueServiceSync('revoke', grant.id, { id: grant.user_id, username: grant.username, game_nickname: null }, grant.service, null);
  scheduleServiceSync(0);
  return { ok: true, eventId };
}

// ---------------- Магазин привилегий (покупка за баланс) + промокоды ----------------

// Каталог для витрины: типы услуг с ценой за день и примерной ценой за 30 дней.
function listShopServices() {
  return SERVICE_TYPES.map((t) => {
    const perDay = SHOP_SERVICE_PRICES_RUB_PER_DAY[t.id] || 0;
    return {
      id: t.id,
      name: t.name,
      description: t.description,
      pricePerDay: perDay,
      defaultDays: SHOP_DEFAULT_DAYS,
      minDays: SHOP_MIN_DAYS,
      maxDays: SHOP_MAX_DAYS,
      priceForDefault: roundMoney(perDay * SHOP_DEFAULT_DAYS),
    };
  });
}

// Записать покупку в историю (и в SQLite, и в JSON-фолбэк).
function recordShopPurchase({ userId, username, service, days, price, grantId, source }) {
  const now = new Date().toISOString();
  if (db) {
    db.prepare(`
      INSERT INTO shop_purchases (user_id, username, service, days, price, grant_id, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(userId, username, service, days, price, grantId || null, source || 'buy', now);
    return;
  }
  jsonStore.shopPurchases ||= [];
  const id = jsonStore.nextShopPurchaseId = (jsonStore.nextShopPurchaseId || 1) + 1;
  jsonStore.shopPurchases.push({ id, user_id: userId, username, service, days, price, grant_id: grantId || null, source: source || 'buy', created_at: now });
  saveJsonStore();
}

// Покупка привилегии за баланс аккаунта сайта.
function buyShopService(user, serviceId, days) {
  const type = getServiceType(serviceId);
  if (!type) return { error: 'Выберите привилегию: VIP, GoldVIP или PremiumVIP+.' };
  const d = Number(days);
  if (!Number.isInteger(d) || d < SHOP_MIN_DAYS || d > SHOP_MAX_DAYS) {
    return { error: `Срок: от ${SHOP_MIN_DAYS} до ${SHOP_MAX_DAYS} дней.` };
  }
  const perDay = SHOP_SERVICE_PRICES_RUB_PER_DAY[type.id] || 0;
  if (perDay <= 0) return { error: 'Эта привилегия сейчас недоступна для покупки.' };
  const total = roundMoney(perDay * d);
  if (Number(user.balance) < total) {
    return { error: `Недостаточно средств. Нужно ${total} ₽, у вас ${roundMoney(Number(user.balance))} ₽.` };
  }

  // Списываем баланс и выдаём услугу одной операцией
  if (db) {
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(total, user.id);
      const result = grantUserService({ userId: user.id, service: type.id, days: d, actor: null });
      if (result.error) throw new Error(result.error);
      recordShopPurchase({ userId: user.id, username: user.username, service: type.id, days: d, price: total, grantId: result.grant.id, source: 'buy' });
      db.exec('COMMIT');
      return { ok: true, total, newBalance: roundMoney(Number(user.balance) - total), grant: result.grant };
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      return { error: err.message || 'Не удалось оформить покупку.' };
    }
  }
  const me = findUserById(user.id);
  if (me) me.balance = Number(me.balance) - total;
  const result = grantUserService({ userId: user.id, service: type.id, days: d, actor: null });
  if (result.error) return { error: result.error };
  recordShopPurchase({ userId: user.id, username: user.username, service: type.id, days: d, price: total, grantId: result.grant.id, source: 'buy' });
  return { ok: true, total, newBalance: roundMoney(Number(me ? me.balance : 0)), grant: result.grant };
}

// ---------------- Промокоды ----------------

function normalizePromoCode(code) {
  return String(code || '').trim().toUpperCase();
}

function findPromoByCode(code) {
  const norm = normalizePromoCode(code);
  if (!norm) return null;
  if (db) return db.prepare('SELECT * FROM promo_codes WHERE code = ?').get(norm) || null;
  return (jsonStore.promoCodes || []).find((p) => normalizePromoCode(p.code) === norm) || null;
}

function listPromoCodes() {
  if (db) return db.prepare('SELECT * FROM promo_codes ORDER BY id DESC').all();
  return [...(jsonStore.promoCodes || [])].sort((a, b) => Number(b.id) - Number(a.id));
}

function createPromoCode({ code, service, days, maxUses, active, createdBy }) {
  const norm = normalizePromoCode(code);
  if (!/^[A-Z0-9_-]{3,32}$/.test(norm)) {
    return { error: 'Код: 3–32 символа, латиница, цифры, «_» и «-».' };
  }
  const type = getServiceType(service);
  if (!type) return { error: 'Укажите услугу: VIP, GoldVIP или PremiumVIP+.' };
  const d = Number(days);
  if (!Number.isInteger(d) || d < 1 || d > SERVICE_MAX_DAYS) {
    return { error: `Дней: от 1 до ${SERVICE_MAX_DAYS}.` };
  }
  let max = null;
  if (maxUses !== undefined && maxUses !== null && String(maxUses).trim() !== '') {
    const n = Number(maxUses);
    if (!Number.isInteger(n) || n < 1 || n > 1000000) {
      return { error: 'Лимит использований: целое число от 1 (или пусто — без лимита).' };
    }
    max = n;
  }
  if (findPromoByCode(norm)) return { error: 'Такой код уже есть.' };
  const now = new Date().toISOString();
  const row = {
    code: norm,
    service: type.id,
    days: d,
    max_uses: max,
    uses: 0,
    active: active === false ? 0 : 1,
    created_by: createdBy || '',
    created_at: now,
    updated_at: now,
  };
  if (db) {
    const info = db.prepare(`
      INSERT INTO promo_codes (code, service, days, max_uses, uses, active, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(row.code, row.service, row.days, row.max_uses, row.uses, row.active, row.created_by, row.created_at, row.updated_at);
    return { ok: true, id: Number(info.lastInsertRowid) };
  }
  const id = jsonStore.nextPromoId = (jsonStore.nextPromoId || 1) + 1;
  jsonStore.promoCodes ||= [];
  jsonStore.promoCodes.push({ ...row, id });
  saveJsonStore();
  return { ok: true, id };
}

function updatePromoCode(id, patch) {
  const pid = Number(id);
  if (!Number.isInteger(pid) || pid <= 0) return { error: 'Неверный код промо.' };
  const existing = db ? db.prepare('SELECT * FROM promo_codes WHERE id = ?').get(pid) : (jsonStore.promoCodes || []).find((p) => Number(p.id) === pid);
  if (!existing) return { error: 'Промокод не найден.' };
  const now = new Date().toISOString();
  const next = { ...existing };
  if (patch.active !== undefined) next.active = patch.active ? 1 : 0;
  if (patch.days !== undefined) {
    const d = Number(patch.days);
    if (!Number.isInteger(d) || d < 1 || d > SERVICE_MAX_DAYS) return { error: `Дней: от 1 до ${SERVICE_MAX_DAYS}.` };
    next.days = d;
  }
  if (patch.max_uses !== undefined) {
    next.max_uses = patch.max_uses === null || patch.max_uses === '' ? null : Number(patch.max_uses);
  }
  if (db) {
    db.prepare('UPDATE promo_codes SET active = ?, days = ?, max_uses = ?, updated_at = ? WHERE id = ?')
      .run(next.active, next.days, next.max_uses, now, pid);
    return { ok: true };
  }
  Object.assign(existing, next, { updated_at: now });
  saveJsonStore();
  return { ok: true };
}

function deletePromoCode(id) {
  const pid = Number(id);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (db) return db.prepare('DELETE FROM promo_codes WHERE id = ?').run(pid).changes > 0;
  const before = (jsonStore.promoCodes || []).length;
  jsonStore.promoCodes = (jsonStore.promoCodes || []).filter((p) => Number(p.id) !== pid);
  if (jsonStore.promoCodes.length === before) return false;
  saveJsonStore();
  return true;
}

// Активация промокода пользователем. Возвращает результат выдачи услуги.
function redeemPromoCode(user, code) {
  const promo = findPromoByCode(code);
  if (!promo) return { error: 'Промокод не найден.' };
  if (!Number(promo.active)) return { error: 'Промокод больше не активен.' };
  if (promo.max_uses !== null && promo.max_uses !== undefined && Number(promo.uses) >= Number(promo.max_uses)) {
    return { error: 'Лимит использований промокода исчерпан.' };
  }
  const result = grantUserService({ userId: user.id, service: promo.service, days: Number(promo.days), actor: null });
  if (result.error) return { error: result.error };
  // Увеличиваем счётчик использований
  if (db) {
    db.prepare('UPDATE promo_codes SET uses = uses + 1, updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), Number(promo.id));
  } else {
    const p = (jsonStore.promoCodes || []).find((x) => Number(x.id) === Number(promo.id));
    if (p) p.uses = Number(p.uses) + 1;
    saveJsonStore();
  }
  recordShopPurchase({ userId: user.id, username: user.username, service: promo.service, days: Number(promo.days), price: 0, grantId: result.grant.id, source: 'promo' });
  const type = getServiceType(promo.service);
  return { ok: true, service: type ? type.name : promo.service, days: Number(promo.days), grant: result.grant };
}

// ---------------- Очередь синхронизации с игровым сервером ----------------

function enqueueServiceSync(action, eventId, target, service, expiresAt) {
  const now = new Date().toISOString();
  const targetUser = target ? findUserById(target.id) : null;
  const row = {
    action,
    event_id: Number(eventId),
    user_id: target ? Number(target.id) : null,
    username: (target && target.username) || '',
    nickname: (targetUser && targetUser.game_nickname) || null,
    service,
    expires_at: expiresAt || null,
    created_at: now,
  };
  if (db) {
    const info = db.prepare(`
      INSERT INTO service_sync_queue (action, event_id, user_id, username, service, expires_at, payload, attempts, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
    `).run(row.action, row.event_id, row.user_id, row.username, row.service, row.expires_at, JSON.stringify(row), now);
    return Number(info.lastInsertRowid);
  }
  const id = jsonStore.nextServiceSyncId = (jsonStore.nextServiceSyncId || 1) + 1;
  jsonStore.serviceSyncQueue.push({
    id,
    action: row.action,
    event_id: row.event_id,
    user_id: row.user_id,
    username: row.username,
    service: row.service,
    expires_at: row.expires_at,
    payload: row,
    attempts: 0,
    last_error: null,
    created_at: now,
    synced_at: null,
  });
  saveJsonStore();
  return id;
}

function pendingServiceSync(limit = 100) {
  const lim = Math.max(1, Math.min(500, Number(limit) || 100));
  if (db) {
    return db.prepare('SELECT * FROM service_sync_queue WHERE synced_at IS NULL ORDER BY id LIMIT ?').all(lim)
      .map(serviceSyncRowToEvent);
  }
  return (jsonStore.serviceSyncQueue || [])
    .filter((r) => !r.synced_at)
    .sort((a, b) => Number(a.id) - Number(b.id))
    .slice(0, lim)
    .map(serviceSyncRowToEvent);
}

function serviceSyncRowToEvent(row) {
  let payload = null;
  try { payload = row.payload ? JSON.parse(row.payload) : null; } catch { payload = null; }
  const ev = payload && typeof payload === 'object' ? payload : {};
  return {
    id: Number(row.id),
    action: row.action,
    eventId: Number(row.event_id),
    userId: row.user_id === null || row.user_id === undefined ? null : Number(row.user_id),
    username: ev.username || row.username || '',
    nickname: ev.nickname || null,
    service: row.service,
    expiresAt: row.expires_at || null,
    createdAt: row.created_at,
    attempts: Number(row.attempts) || 0,
    lastError: row.last_error || null,
  };
}

function markServiceSyncDone(ids, error = '') {
  const now = new Date().toISOString();
  const list = (Array.isArray(ids) ? ids : [ids]).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (!list.length) return 0;
  let changed = 0;
  if (db) {
    const done = db.prepare('UPDATE service_sync_queue SET synced_at = ?, attempts = attempts + 1, last_error = NULL WHERE id = ?');
    const fail = db.prepare('UPDATE service_sync_queue SET attempts = attempts + 1, last_error = ? WHERE id = ?');
    const markGrantSynced = db.prepare('UPDATE user_services SET synced = 1, synced_at = ?, updated_at = ? WHERE id = ?');
    for (const id of list) {
      const row = db.prepare('SELECT * FROM service_sync_queue WHERE id = ?').get(id);
      if (!row) continue;
      if (error) { fail.run(String(error).slice(0, 500), id); } else {
        done.run(now, id);
        if (row.action === 'grant') markGrantSynced.run(now, now, Number(row.event_id));
      }
      changed += 1;
    }
    return changed;
  }
  const queue = jsonStore.serviceSyncQueue || [];
  for (const id of list) {
    const row = queue.find((r) => Number(r.id) === id);
    if (!row) continue;
    row.attempts = Number(row.attempts) + 1;
    if (error) row.last_error = String(error).slice(0, 500);
    else {
      row.synced_at = now;
      row.last_error = null;
      if (row.action === 'grant') {
        const g = (jsonStore.userServices || []).find((x) => Number(x.id) === Number(row.event_id));
        if (g) { g.synced = 1; g.synced_at = now; g.updated_at = now; }
      }
    }
    changed += 1;
  }
  saveJsonStore();
  return changed;
}

function serviceSyncStats() {
  const pending = pendingServiceSync(1000).length;
  let lastSyncedAt = null;
  if (db) {
    const r = db.prepare('SELECT MAX(synced_at) AS t FROM service_sync_queue').get();
    lastSyncedAt = r ? r.t : null;
  } else {
    const synced = (jsonStore.serviceSyncQueue || []).map((r) => r.synced_at).filter(Boolean).sort();
    lastSyncedAt = synced.length ? synced[synced.length - 1] : null;
  }
  return {
    gameServerConfigured: Boolean(GAME_SERVER_URL),
    pending,
    lastSyncedAt,
  };
}

// Немедленный сброс очереди на игровой сервер (если адрес задан).
// Возвращает { ok, configured, sent, failed, error? }.
let serviceSyncInFlight = null;
function flushServiceSync() {
  if (serviceSyncInFlight) return serviceSyncInFlight;
  serviceSyncInFlight = (async () => {
    if (!GAME_SERVER_URL) return { ok: false, configured: false, sent: 0, failed: 0 };
    const events = pendingServiceSync(200);
    if (!events.length) return { ok: true, configured: true, sent: 0, failed: 0 };
    try {
      const res = await fetch(`${GAME_SERVER_URL}/api/services/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'X-Game-Key': GAME_API_KEY,
        },
        body: JSON.stringify({ events }),
        signal: AbortSignal.timeout(SERVICE_SYNC_TIMEOUT_MS),
      });
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (!res.ok || !data || data.ok === false) {
        const message = (data && typeof data.error === 'string' && data.error) || `Игровой сервер вернул ${res.status}`;
        markServiceSyncDone(events.map((e) => e.id), message);
        return { ok: false, configured: true, sent: 0, failed: events.length, error: message };
      }
      // Игровой сервер может подтвердить только часть событий (accepted: [id])
      const accepted = Array.isArray(data.accepted)
        ? new Set(data.accepted.map(Number))
        : (Array.isArray(data.failed) ? new Set(events.map((e) => e.id).filter((id) => !data.failed.map(Number).includes(id))) : null);
      const okIds = accepted ? events.filter((e) => accepted.has(e.id)).map((e) => e.id) : events.map((e) => e.id);
      const badIds = events.filter((e) => !okIds.includes(e.id)).map((e) => e.id);
      if (okIds.length) markServiceSyncDone(okIds);
      if (badIds.length) markServiceSyncDone(badIds, (data && data.error) || 'Событие отклонено игровым сервером');
      return { ok: badIds.length === 0, configured: true, sent: okIds.length, failed: badIds.length };
    } catch {
      const message = 'Игровой сервер недоступен';
      markServiceSyncDone(events.map((e) => e.id), message);
      return { ok: false, configured: true, sent: 0, failed: events.length, error: message };
    }
  })();
  return serviceSyncInFlight.finally(() => { serviceSyncInFlight = null; });
}

// Отложенный запуск: не блокирует HTTP-ответ админ-панели.
function scheduleServiceSync(delayMs = 200) {
  if (!GAME_SERVER_URL) return;
  setTimeout(() => { flushServiceSync().catch(() => {}); }, Math.max(0, Number(delayMs) || 0)).unref();
}

// ---------------- Данные игрового сервера (SA-MP) ----------------

function listGamePlayers() {
  const cols = db
    ? db.prepare('SELECT * FROM game_players ORDER BY hours_played DESC, kills DESC').all()
    : [...jsonStore.gamePlayers].sort((a, b) => (b.hours_played || 0) - (a.hours_played || 0));
  // В базах мода вместо названия фракции хранится числовой ID (0 = нет фракции)
  return cols.map((p) => ({
    ...p,
    faction: p.faction && !isNaN(Number(p.faction)) ? (Number(p.faction) > 0 ? `Фракция #${Number(p.faction)}` : null) : (p.faction || null),
  }));
}

function upsertGamePlayer(data) {
  const now = new Date().toISOString();
  const hasBc = data.bcBalance !== undefined || data.bc_balance !== undefined || data.bc !== undefined;
  const hasRub = data.rubBalance !== undefined || data.rub_balance !== undefined || data.rub !== undefined;
  const row = {
    nickname: data.nickname,
    user_id: data.userId ?? null,
    level: Number(data.level) || 1,
    money: Number(data.money) || 0,
    bc_balance: Number(data.bcBalance ?? data.bc_balance ?? data.bc ?? 0) || 0,
    rub_balance: Number(data.rubBalance ?? data.rub_balance ?? data.rub ?? 0) || 0,
    hours_played: Number(data.hoursPlayed) || 0,
    kills: Number(data.kills) || 0,
    deaths: Number(data.deaths) || 0,
    faction: data.faction || null,
    last_seen: now,
  };

  if (db) {
    const existing = db.prepare('SELECT * FROM game_players WHERE nickname = ?').get(row.nickname);
    // Если балансы не переданы — сохраняем прежние значения (не затираем нулём)
    if (existing) {
      if (!hasBc) row.bc_balance = Number(existing.bc_balance) || 0;
      if (!hasRub) row.rub_balance = Number(existing.rub_balance) || 0;
    }
    db.prepare(`
      INSERT INTO game_players (nickname, user_id, level, money, bc_balance, rub_balance, hours_played, kills, deaths, faction, last_seen)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(nickname) DO UPDATE SET
        user_id = excluded.user_id,
        level = excluded.level,
        money = excluded.money,
        bc_balance = excluded.bc_balance,
        rub_balance = excluded.rub_balance,
        hours_played = excluded.hours_played,
        kills = excluded.kills,
        deaths = excluded.deaths,
        faction = excluded.faction,
        last_seen = excluded.last_seen
    `).run(
      row.nickname, row.user_id, row.level, row.money, row.bc_balance, row.rub_balance,
      row.hours_played, row.kills, row.deaths, row.faction, row.last_seen
    );
    return row;
  }

  const existing = jsonStore.gamePlayers.find(
    (p) => p.nickname.toLowerCase() === String(row.nickname).toLowerCase()
  );
  if (existing) {
    if (!hasBc) row.bc_balance = Number(existing.bc_balance) || 0;
    if (!hasRub) row.rub_balance = Number(existing.rub_balance) || 0;
    Object.assign(existing, row);
  } else {
    jsonStore.gamePlayers.push(row);
  }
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

// ---------------- Проверка аккаунта напрямую в MySQL игрового сервера ----------------
// Сайт подключается к базе игрового сервера и сверяет ник + пароль.
// Схема таблицы определяется автоматически (или задаётся через GAME_MYSQL_*).

let mysqlPool = null;
let mysqlSchema = null; // { table, nickCol, passCol } после определения

// Типичные имена таблиц аккаунтов SA-MP — в порядке приоритета
const ACCOUNT_TABLE_CANDIDATES = [
  'Users', 'users', 'accounts', 'Accounts', 'account', 'user',
  'players', 'Players', 'registrations', 'accounts_data',
];
const NICK_COLUMNS = ['Name', 'name', 'Nick', 'nick', 'Nickname', 'nickname', 'Username', 'username'];
const PASS_COLUMNS = ['Password', 'password', 'Pass', 'pass', 'passwd', 'PasswordHash', 'password_hash', 'Hash', 'hash'];

function getMysqlPool() {
  if (!GAME_MYSQL_ENABLED) return null;
  if (mysqlPool) return mysqlPool;
  let mysql;
  try {
    mysql = require('mysql2/promise');
  } catch {
    console.log('⚠ mysql2 не установлен — проверка аккаунтов через MySQL недоступна (npm install mysql2)');
    return null;
  }
  mysqlPool = mysql.createPool({
    host: GAME_MYSQL.host,
    port: GAME_MYSQL.port,
    user: GAME_MYSQL.user,
    password: GAME_MYSQL.password,
    database: GAME_MYSQL.database,
    waitForConnections: true,
    connectionLimit: 5,
    queueLimit: 0,
    connectTimeout: 8000,
    charset: 'utf8mb4',
  });
  return mysqlPool;
}

function pickColumn(colNames, preferred, fallbackRegex) {
  for (const p of preferred) {
    const found = colNames.find((c) => c.toLowerCase() === p.toLowerCase());
    if (found) return found;
  }
  return colNames.find((c) => fallbackRegex.test(c)) || null;
}

// Определяем таблицу и колонки аккаунтов (кэшируем результат)
async function resolveMysqlSchema() {
  if (mysqlSchema) return mysqlSchema;
  const pool = getMysqlPool();
  if (!pool) return null;

  // Всё задано явно — используем как есть
  if (GAME_MYSQL.table && GAME_MYSQL.nickCol && GAME_MYSQL.passCol) {
    mysqlSchema = { table: GAME_MYSQL.table, nickCol: GAME_MYSQL.nickCol, passCol: GAME_MYSQL.passCol };
    return mysqlSchema;
  }

  const conn = await pool.getConnection();
  try {
    const [tables] = await conn.query('SHOW TABLES');
    const tableNames = tables.map((row) => Object.values(row)[0]).map(String);

    const scoreTable = (t) => {
      const idx = ACCOUNT_TABLE_CANDIDATES.findIndex((c) => c.toLowerCase() === t.toLowerCase());
      return idx === -1 ? 999 : idx;
    };
    const candidates = GAME_MYSQL.table ? [GAME_MYSQL.table] : [...tableNames].sort((a, b) => scoreTable(a) - scoreTable(b));

    for (const tableName of candidates) {
      const [cols] = await conn.query(
        'SELECT COLUMN_NAME AS name FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
        [GAME_MYSQL.database, tableName]
      );
      const colNames = cols.map((c) => c.name);
      const nickCol = pickColumn(colNames, NICK_COLUMNS, /name|nick|user/i);
      const passCol = pickColumn(colNames, PASS_COLUMNS, /pass|hash|pwd/i);
      if (nickCol && passCol) {
        mysqlSchema = {
          table: GAME_MYSQL.table || tableName,
          nickCol: GAME_MYSQL.nickCol || nickCol,
          passCol: GAME_MYSQL.passCol || passCol,
        };
        console.log(`✓ Таблица аккаунтов MySQL: ${mysqlSchema.table} (${mysqlSchema.nickCol} / ${mysqlSchema.passCol})`);
        return mysqlSchema;
      }
    }
    return null;
  } finally {
    conn.release();
  }
}

// Сравниваем введённый пароль с хэшем из базы.
// Поддерживает схемы: md5, sha256, sha1, plain и «авто».
// Соль (колонка salt, если есть) учитывается в типичных схемах SA-MP/CRMP модов.
function gamePasswordCandidates(password, salt) {
  const H = (algo, value) => crypto.createHash(algo).update(value).digest('hex');
  const raw = String(password);
  const s = (salt === null || salt === undefined) ? '' : String(salt);
  const out = new Set();

  // без соли
  out.add(H('md5', raw));
  out.add(H('sha256', raw));
  out.add(H('sha1', raw));
  out.add(H('sha512', raw).slice(0, 64)); // первые 64 символа SHA-512
  out.add(raw);

  if (s) {
    // типичные варианты «пароль + соль»
    out.add(H('sha256', raw + s));
    out.add(H('sha256', s + raw));
    out.add(H('sha512', raw + s).slice(0, 64));
    out.add(H('sha512', s + raw).slice(0, 64));
    out.add(H('md5', raw + s));
    out.add(H('md5', s + raw));
    out.add(H('sha1', raw + s));
    out.add(H('sha1', s + raw));
    // двойное хэширование (хэш пароля уже сохранён как hex)
    const sha256p = H('sha256', raw);
    out.add(H('sha256', sha256p + s));
    out.add(H('sha256', s + sha256p));
    out.add(H('sha256', H('sha256', raw + s)));
    // md5 пароля + соль в sha256
    const md5p = H('md5', raw);
    out.add(H('sha256', md5p + s));
    out.add(H('sha256', s + md5p));
  }
  return out;
}

function gamePasswordMatches(stored, password, salt) {
  if (stored === null || stored === undefined) return false;
  const target = String(stored).trim().toLowerCase();
  const mode = GAME_MYSQL.hash || 'auto';
  const H = (algo, value) => crypto.createHash(algo).update(value).digest('hex');
  const raw = String(password);
  const s = (salt === null || salt === undefined) ? '' : String(salt);

  // Схема мода RASEIU (open.mp SHA256_PassHash): sha256(password + salt), hex UPPER.
  // Это точная формула из auth_brpro.inc: SHA256_PassHash(password, salt, hash, 65).
  if (mode === 'samp' || mode === 'openmp' || mode === 'sha256_passhash') {
    if (!s) return false;
    return H('sha256', raw + s).toLowerCase() === target;
  }

  let allowed = gamePasswordCandidates(password, salt);
  if (mode !== 'auto') {
    // для явного режима оставляем только кандидатов этого типа (и plain)
    const keep = new Set();
    if (mode === 'md5') { keep.add(H('md5', raw)); if (s) { keep.add(H('md5', raw + s)); keep.add(H('md5', s + raw)); } }
    if (mode === 'sha256') {
      keep.add(H('sha256', raw));
      if (s) { keep.add(H('sha256', raw + s)); keep.add(H('sha256', s + raw)); keep.add(H('sha256', H('sha256', raw) + s)); keep.add(H('sha256', s + H('sha256', raw))); }
    }
    if (mode === 'sha1') { keep.add(H('sha1', raw)); if (s) { keep.add(H('sha1', raw + s)); keep.add(H('sha1', s + raw)); } }
    if (mode === 'plain') keep.add(raw);
    allowed = keep;
  }
  for (const c of allowed) {
    if (String(c).toLowerCase() === target) return true;
  }
  return false;
}

// Проверка ник + пароль через MySQL. Возвращает { ok, player? } или { ok:false, error, status }.
async function verifyGameAccountMysql(nickname, password) {
  const pool = getMysqlPool();
  if (!pool) {
    return { ok: false, status: 500, error: 'Проверка аккаунтов через MySQL недоступна на сайте.' };
  }
  let schema;
  try {
    schema = await resolveMysqlSchema();
  } catch (err) {
    return { ok: false, status: 502, error: 'Не удалось подключиться к базе игрового сервера: ' + err.message };
  }
  if (!schema) {
    return {
      ok: false,
      status: 500,
      error: 'Не найдена таблица аккаунтов в базе игрового сервера. Задайте GAME_MYSQL_TABLE, GAME_MYSQL_NICK_COL и GAME_MYSQL_PASS_COL.',
    };
  }

  let conn;
  try {
    conn = await pool.getConnection();
    const q = (id) => '`' + String(id).replace(/`/g, '``') + '`';
    // Колонку соли ищем по имени (в CRMP-модах обычно `salt`)
    const [cols] = await conn.query(
      'SELECT COLUMN_NAME AS name FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
      [GAME_MYSQL.database, schema.table]
    );
    const colNames = cols.map((c) => c.name);
    const saltCol = GAME_MYSQL.saltCol || colNames.find((c) => c.toLowerCase() === 'salt') || null;

    const selectSalt = saltCol ? `, ${q(saltCol)} AS salt` : '';
    const sql = `SELECT ${q(schema.nickCol)} AS nick, ${q(schema.passCol)} AS pass${selectSalt} FROM ${q(schema.table)} WHERE ${q(schema.nickCol)} = ? LIMIT 1`;
    const [rows] = await conn.execute(sql, [nickname]);
    if (!rows || !rows.length) {
      return { ok: false, status: 401, error: 'Игрок с таким ником не найден на сервере.' };
    }
    const salt = saltCol ? rows[0].salt : null;
    if (!gamePasswordMatches(rows[0].pass, password, salt)) {
      return { ok: false, status: 401, error: 'Неверный пароль от игрового аккаунта.' };
    }
    return { ok: true, player: { nickname: rows[0].nick || nickname } };
  } catch (err) {
    return { ok: false, status: 502, error: 'Ошибка проверки аккаунта: ' + err.message };
  } finally {
    if (conn) conn.release();
  }
}

// Читает игровую статистику из таблицы `accounts` (MySQL) по нику.
// Возвращает объект или null, если база недоступна/не найдена.
async function fetchAccountsGameStats(nickname) {
  const nick = String(nickname || '').trim();
  if (!nick || !GAME_MYSQL_ENABLED) return null;
  const pool = getMysqlPool();
  if (!pool) return null;
  let conn;
  try {
    conn = await pool.getConnection();
    // Таблица accounts в CRMP-модах; колонки уровня/часов/денег/убийств
    const sql = `
      SELECT name, level, totalhour, game_for_hour, money, bank, rub,
             premium, admin, dmz_kills, capt_kills, online, last_login
      FROM accounts WHERE name = ? LIMIT 1`;
    const [rows] = await conn.execute(sql, [nick]);
    if (!rows || !rows.length) return null;
    const r = rows[0];
    return {
      nickname: r.name,
      level: Number(r.level) || 1,
      hoursPlayed: Number(r.totalhour) || Number(r.game_for_hour) || 0,
      money: Number(r.money) || 0,
      bank: Number(r.bank) || 0,
      rub: Number(r.rub) || 0,
      premium: Number(r.premium) || 0,
      admin: Number(r.admin) || 0,
      kills: (Number(r.dmz_kills) || 0) + (Number(r.capt_kills) || 0),
      deaths: 0,
      online: Number(r.online) === 1,
      faction: null,
      lastSeen: r.last_login ? new Date(Number(r.last_login) * 1000).toISOString() : null,
    };
  } catch {
    return null;
  } finally {
    if (conn) conn.release();
  }
}

// Топ игроков из таблицы `accounts` (MySQL). Используется как фолбэк для
// страницы статистики, пока игровой сервер не передал свои данные в game_players.
async function fetchAccountsTop(limit = 10) {
  if (!GAME_MYSQL_ENABLED) return [];
  const pool = getMysqlPool();
  if (!pool) return [];
  const lim = Math.max(1, Math.min(50, Number(limit) || 10));
  let conn;
  try {
    conn = await pool.getConnection();
    const sql = `
      SELECT name, level, totalhour, game_for_hour, dmz_kills, capt_kills
      FROM accounts
      ORDER BY (COALESCE(totalhour, 0) + COALESCE(game_for_hour, 0)) DESC, level DESC
      LIMIT ${lim}`;
    const [rows] = await conn.query(sql);
    return rows.map((r) => ({
      nickname: r.name,
      level: Number(r.level) || 1,
      hours: Number(r.totalhour) || Number(r.game_for_hour) || 0,
      kills: (Number(r.dmz_kills) || 0) + (Number(r.capt_kills) || 0),
      deaths: 0,
      faction: null,
    }));
  } catch {
    return [];
  } finally {
    if (conn) conn.release();
  }
}

// Суммарная статистика по всем игровым аккаунтам (таблица accounts в MySQL).
// Возвращает { accounts, online, totalHours, totalMoney, totalRub, maxLevel } или null.
async function fetchGameAggregateStats() {
  if (!GAME_MYSQL_ENABLED) return null;
  const pool = getMysqlPool();
  if (!pool) return null;
  let conn;
  try {
    conn = await pool.getConnection();
    const [rows] = await conn.query(`
      SELECT
        COUNT(*) AS accounts,
        COALESCE(SUM(CASE WHEN online = 1 THEN 1 ELSE 0 END), 0) AS online,
        COALESCE(SUM(COALESCE(totalhour, 0) + COALESCE(game_for_hour, 0)), 0) AS total_hours,
        COALESCE(SUM(COALESCE(money, 0)), 0) AS total_money,
        COALESCE(SUM(COALESCE(rub, 0)), 0) AS total_rub,
        COALESCE(MAX(level), 0) AS max_level
      FROM accounts`);
    const r = rows && rows[0];
    if (!r) return null;
    return {
      accounts: Number(r.accounts) || 0,
      online: Number(r.online) || 0,
      totalHours: Number(r.total_hours) || 0,
      totalMoney: Number(r.total_money) || 0,
      totalRub: Number(r.total_rub) || 0,
      maxLevel: Number(r.max_level) || 0,
    };
  } catch {
    return null;
  } finally {
    if (conn) conn.release();
  }
}

// Полный список игроков из таблицы accounts (MySQL) для страницы статистики.
async function fetchAccountsAll(limit = 200) {
  if (!GAME_MYSQL_ENABLED) return [];
  const pool = getMysqlPool();
  if (!pool) return [];
  const lim = Math.max(1, Math.min(1000, Number(limit) || 200));
  let conn;
  try {
    conn = await pool.getConnection();
    const sql = `
      SELECT name, level, totalhour, game_for_hour, money, bank, rub,
             premium, admin, online, dmz_kills, capt_kills, last_login
      FROM accounts
      ORDER BY (COALESCE(totalhour, 0) + COALESCE(game_for_hour, 0)) DESC, level DESC
      LIMIT ${lim}`;
    const [rows] = await conn.query(sql);
    return rows.map((r) => ({
      nickname: r.name,
      level: Number(r.level) || 1,
      hours: Number(r.totalhour) || Number(r.game_for_hour) || 0,
      money: Number(r.money) || 0,
      bank: Number(r.bank) || 0,
      rub: Number(r.rub) || 0,
      premium: Number(r.premium) || 0,
      admin: Number(r.admin) || 0,
      online: Number(r.online) === 1,
      kills: (Number(r.dmz_kills) || 0) + (Number(r.capt_kills) || 0),
      deaths: 0,
      faction: null,
      lastLogin: r.last_login ? new Date(Number(r.last_login) * 1000).toISOString() : null,
    }));
  } catch {
    return [];
  } finally {
    if (conn) conn.release();
  }
}

// Организованный список серверов: списки игроков (SA-MP) + полный набор
// статистики, чтобы все страницы показывали одинаковые цифры.
async function buildServersPayload() {
  const servers = listGameServers();
  const agg = await fetchGameAggregateStats();
  const queryTotal = servers.reduce((sum, s) => sum + (Number(s.online) || 0), 0);
  // Живой опрос SA-MP — основной источник онлайна; если игроки есть в базе
  // игрового мода (online=1), берём большее значение.
  const totalOnline = Math.max(queryTotal, agg ? agg.online : 0);
  // Если у нас один сервер и живой опрос показывает 0, но в базе игроки
  // онлайн есть — подставляем это число в карточку, чтобы не показывать
  // на одной странице «онлайн 1», а на другой «0 / 300».
  const list = servers.map((s) => ({
    ...s,
    online: servers.length === 1 ? totalOnline : (Number(s.online) || 0),
    is_online: servers.length === 1
      ? (Number(s.is_online) === 1 || totalOnline > 0 ? 1 : 0)
      : Number(s.is_online) === 1 ? 1 : 0,
  }));
  return { servers: list, totalOnline, agg };
}

// ---------------- Единый аккаунт сайт + игра (MySQL accounts) ----------------
// Сайт работает напрямую с таблицей accounts игрового мода:
//  - ищет аккаунт по нику (регистр не важен);
//  - создаёт новый игровой аккаунт по той же схеме, что и auth_brpro.inc
//    (SHA256_PassHash(password, salt), соль 10 символов, INSERT как в моде);
//  - проверка пароля — gamePasswordMatches (схема 'samp').

async function findAccountsNickname(nickname) {
  const nick = String(nickname || '').trim();
  if (!nick || !GAME_MYSQL_ENABLED) return null;
  const pool = getMysqlPool();
  if (!pool) return null;
  let conn;
  try {
    conn = await pool.getConnection();
    // Сравнение без учёта регистра:
    const [rows] = await conn.execute(
      'SELECT name FROM accounts WHERE LOWER(name) = LOWER(?) LIMIT 1',
      [nick]
    );
    return rows && rows.length ? rows[0].name : null;
  } catch {
    return null;
  } finally {
    if (conn) conn.release();
  }
}

// Создание игрового аккаунта в MySQL тем же способом, что мод при регистрации
// (auth_brpro.inc: BRAuth_InsertAccount). Возвращает { ok, nickname } или { ok:false, error }.
async function createGameAccountMysql(nickname, password, ip) {
  const nick = String(nickname || '').trim();
  const pass = String(password || '');
  if (!/^[a-zA-Z0-9_]{3,24}$/.test(nick)) {
    return { ok: false, error: 'Ник: 3–24 символа, латиница, цифры и «_».' };
  }
  if (pass.length < 6 || pass.length > 64) {
    return { ok: false, error: 'Пароль должен быть от 6 до 64 символов.' };
  }
  if (!GAME_MYSQL_ENABLED) return { ok: false, error: 'База игрового сервера не настроена.' };
  const pool = getMysqlPool();
  if (!pool) return { ok: false, error: 'MySQL недоступен на сайте.' };
  let conn;
  try {
    conn = await pool.getConnection();
    const [exists] = await conn.execute(
      'SELECT id FROM accounts WHERE LOWER(name) = LOWER(?) LIMIT 1', [nick]
    );
    if (exists && exists.length) {
      return { ok: false, conflict: true, error: 'Игрок с таким ником уже зарегистрирован на сервере. Войдите через «Вход через сервер».' };
    }
    // Соль — 10 печатных символов, как в моде (random(79)+47)
    const alphabet = '0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~';
    let salt = '';
    for (let i = 0; i < 10; i++) salt += alphabet[crypto.randomInt(0, alphabet.length)];
    const hash = crypto.createHash('sha256').update(pass + salt).digest('hex').toUpperCase();
    const now = Math.floor(Date.now() / 1000);
    const ipStr = String(ip || '127.0.0.1').slice(0, 16);
    // Набор колонок — точно как в auth_brpro.inc (new-registration insert).
    const [res] = await conn.execute(
      `INSERT INTO accounts
        (name, password, salt, email, refer, sex, skin, reg_time, reg_ip, last_ip, last_login,
         money, rub, level, premium, premium_date, car_slots, driving_lic, weapon_lic, case_rewards, case_bonus_rewards)
       VALUES (?, ?, ?, 'None', 0, 0, 0, ?, ?, ?, ?, 0, 0, 1, 0, 0, 20, 1, 1, '', '')`,
      [nick, hash, salt, now, ipStr, ipStr, now]
    );
    const insertId = res && res.insertId ? Number(res.insertId) : 0;
    // Настройка «пола/скина» (как хлыст мода) и онлайна
    try {
      await conn.execute('UPDATE accounts SET online = 0 WHERE id = ?', [insertId]);
    } catch { /* ignore */ }
    return { ok: true, nickname: nick, id: insertId };
  } catch (err) {
    if (err && err.code === 'ER_DUP_ENTRY') {
      return { ok: false, conflict: true, error: 'Игрок с таким ником уже зарегистрирован на сервере.' };
    }
    return { ok: false, error: 'Не удалось создать игровой аккаунт: ' + (err && err.message ? err.message : 'ошибка базы') };
  } finally {
    if (conn) conn.release();
  }
}

// Единая точка проверки игрового аккаунта: сначала HTTP-мост, затем MySQL.
async function verifyGameAccount(nickname, password) {
  if (GAME_SERVER_URL) {
    return verifyGameLogin(nickname, password);
  }
  if (GAME_MYSQL_ENABLED) {
    return verifyGameAccountMysql(nickname, password);
  }
  return {
    ok: false,
    status: 501,
    error: 'Проверка игрового аккаунта не настроена. Войдите через обычный вход или обратитесь к администрации сайта.',
  };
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

// Имена игроков, реально существующих в MySQL (accounts) — короткий кеш,
// чтобы не ходить в базу лишний раз при привязке/входе.
const accountsNameCache = new Map();
const ACCOUNTS_NAME_CACHE_MS = 60_000;
async function accountsNameExists(nickname) {
  const nick = String(nickname || '').trim();
  if (!nick || !GAME_MYSQL_ENABLED) return false;
  const key = nick.toLowerCase();
  const hit = accountsNameCache.get(key);
  if (hit && Date.now() - hit.at < ACCOUNTS_NAME_CACHE_MS) return hit.ok;
  const real = await findAccountsNickname(nick);
  accountsNameCache.set(key, { ok: Boolean(real), at: Date.now() });
  return Boolean(real);
}

// Привязать игровой профиль к аккаунту сайта: если профиль уже есть в
// game_players — связываем, иначе создаём локальную запись из ответа игры
// или из MySQL accounts (минимальные данные).
async function linkGameProfileFromGame(userId, nickname, verifiedPlayer = null) {
  const nick = String(nickname || '').trim();
  let player = findGamePlayerByNickname(nick);
  if (!player && !verifiedPlayer && await accountsNameExists(nick)) {
    const stats = await fetchAccountsGameStats(nick);
    upsertGamePlayer({
      nickname: nick,
      level: stats ? stats.level : 1,
      money: stats ? stats.money : 0,
      rubBalance: stats ? stats.rub : 0,
      hoursPlayed: stats ? stats.hoursPlayed : 0,
      kills: stats ? stats.kills : 0,
      deaths: stats ? stats.deaths : 0,
    });
    player = findGamePlayerByNickname(nick);
  }
  return linkGameProfile(userId, nick, verifiedPlayer);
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
      bcBalance: verifiedPlayer.bcBalance ?? verifiedPlayer.bc_balance ?? verifiedPlayer.bc,
      rubBalance: verifiedPlayer.rubBalance ?? verifiedPlayer.rub_balance ?? verifiedPlayer.rub,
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

  // Игровой профиль привязан — сразу отправляем на игровой сервер активные услуги (VIP и т.п.)
  scheduleServiceSync(0);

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

function updateGameServer(id, { online, isOnline, maxPlayers }) {
  const now = new Date().toISOString();
  const max = Number(maxPlayers) > 0 ? Number(maxPlayers) : null;
  if (db) {
    if (max !== null) {
      db.prepare('UPDATE game_servers SET online = ?, is_online = ?, max_players = ?, updated_at = ? WHERE id = ?')
        .run(Number(online) || 0, isOnline ? 1 : 0, max, now, id);
    } else {
      db.prepare('UPDATE game_servers SET online = ?, is_online = ?, updated_at = ? WHERE id = ?')
        .run(Number(online) || 0, isOnline ? 1 : 0, now, id);
    }
    return;
  }
  const srv = (jsonStore.gameServers || []).find((s) => s.id === Number(id));
  if (srv) {
    srv.online = Number(online) || 0;
    srv.is_online = isOnline ? 1 : 0;
    if (max !== null) srv.max_players = max;
    srv.updated_at = now;
    saveJsonStore();
  }
}

// ---------------- Автоматический опрос игрового сервера (SA-MP query) ----------------
// Сайт сам раз в 15 секунд спрашивает у игрового сервера его онлайн через
// UDP-протокол SA-MP (пакет 'SAMP' + IP + порт + 'i') и обновляет game_servers.
const SERVER_QUERY_INTERVAL_MS = 15_000;
const SERVER_QUERY_TIMEOUT_MS = 3000;

// Живой список игроков онлайн: обновляется тем же опросом (пакет 'c').
let liveOnlinePlayers = [];

// Запрос списка игроков онлайн. Возвращает массив никнеймов или null.
function querySampPlayers(host, port, timeoutMs = SERVER_QUERY_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let done = false;
    const socket = dgram.createSocket('udp4');
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.close(); } catch { /* ignore */ }
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);

    socket.on('error', () => finish(null));
    socket.on('message', (msg) => {
      try {
        if (msg.length < 11 || msg.toString('ascii', 0, 4) !== 'SAMP') return finish(null);
        if (msg[10] !== 0x63) return finish(null); // только пакет 'c' (players)
        let off = 11; // 4 'SAMP' + 4 IP + 2 порт + 1 opcode
        // Формат open.mp: после opcode 'c' идёт uint16 LE — количество игроков,
        // затем для каждого: 1 байт длины имени, имя, 4 байта ID игрока (uint32 LE).
        // Пример при 0 игроках: ...63 0000
        // Пример при 1 игроке: ...63 0100 0b "HALLO_HALLO" 19000000
        const players = [];
        if (off + 2 <= msg.length) {
          const count = msg.readUInt16LE(off);
          off += 2;
          for (let i = 0; i < count && off < msg.length; i++) {
            const len = msg[off];
            off += 1;
            if (len <= 0 || off + len > msg.length) break;
            const name = msg.toString('utf8', off, off + len);
            off += len;
            if (off + 4 <= msg.length) off += 4; // ID игрока (uint32)
            if (name) players.push(name);
          }
        }
        finish(players);
      } catch {
        finish(null);
      }
    });

    const octets = String(host || '').split('.').map((n) => Number(n));
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return finish(null);
    }
    const buf = Buffer.alloc(11);
    buf.write('SAMP', 0, 'ascii');
    buf[4] = octets[0]; buf[5] = octets[1]; buf[6] = octets[2]; buf[7] = octets[3];
    buf.writeUInt16LE(Number(port) || 0, 8);
    buf[10] = 0x63;
    try {
      socket.send(buf, 0, buf.length, Number(port) || 0, String(host), (err) => {
        if (err) finish(null);
      });
    } catch {
      finish(null);
    }
  });
}

// Запрос статуса сервера. Возвращает { online, maxPlayers, hostname, gamemode, language }
// или null, если сервер не ответил.
function querySampServer(host, port, timeoutMs = SERVER_QUERY_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let done = false;
    const socket = dgram.createSocket('udp4');
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.close(); } catch { /* ignore */ }
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);

    socket.on('error', () => finish(null));
    socket.on('message', (msg) => {
      try {
        if (msg.length < 11 || msg.toString('ascii', 0, 4) !== 'SAMP') return finish(null);
        if (msg[10] !== 0x69) return finish(null); // только пакет 'i' (info)
        let off = 12; // 4 'SAMP' + 4 IP + 2 порт + 1 opcode + 1 password
        if (msg.length < off + 4) return finish(null);
        const online = msg.readUInt16LE(off); off += 2;
        const maxPlayers = msg.readUInt16LE(off); off += 2;
        // Строки: в классическом SA-MP длина — 1 байт, в open.mp — 4 байта (uint32 LE).
        // Пробуем 4-байтную длину: она правдоподобна только для open.mp (в SA-MP
        // следующие байты — это ASCII-символы, дающие огромное число).
        const readString = () => {
          if (off >= msg.length) return '';
          if (off + 4 <= msg.length) {
            const len4 = msg.readUInt32LE(off);
            if (len4 <= msg.length - off - 4) {
              off += 4;
              const end = off + len4;
              const s = msg.toString('utf8', off, end);
              off = end;
              return s;
            }
          }
          const len = msg[off]; off += 1;
          const end = Math.min(msg.length, off + len);
          const s = msg.toString('utf8', off, end);
          off = end;
          return s;
        };
        const hostname = readString();
        const gamemode = readString();
        const language = readString();
        finish({ online, maxPlayers, hostname, gamemode, language });
      } catch {
        finish(null);
      }
    });

    const octets = String(host || '').split('.').map((n) => Number(n));
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return finish(null);
    }
    const buf = Buffer.alloc(11);
    buf.write('SAMP', 0, 'ascii');
    buf[4] = octets[0]; buf[5] = octets[1]; buf[6] = octets[2]; buf[7] = octets[3];
    buf.writeUInt16LE(Number(port) || 0, 8);
    buf[10] = 0x69;
    try {
      socket.send(buf, 0, buf.length, Number(port) || 0, String(host), (err) => {
        if (err) finish(null);
      });
    } catch {
      finish(null);
    }
  });
}

// ---------------- Статистика сайта (ключ-значение) ----------------

function getSiteStat(key, fallback = null) {
  if (db) {
    const row = db.prepare('SELECT value FROM site_stats WHERE key = ?').get(key);
    return row ? row.value : fallback;
  }
  jsonStore.siteStats ||= {};
  return jsonStore.siteStats[key] ?? fallback;
}

function setSiteStat(key, value) {
  const str = String(value);
  if (db) {
    db.prepare(`
      INSERT INTO site_stats (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, str);
    return;
  }
  jsonStore.siteStats ||= {};
  jsonStore.siteStats[key] = str;
  saveJsonStore();
}

// Рекорд онлайна: обновляем, когда суммарный онлайн превышает текущий рекорд
function trackOnlinePeak(totalOnline) {
  const peak = Number(getSiteStat('peak_online', 0)) || 0;
  if (totalOnline > peak) setSiteStat('peak_online', totalOnline);
}

let serverQueryInFlight = false;
async function refreshGameServersOnline() {
  if (serverQueryInFlight) return;
  serverQueryInFlight = true;
  try {
    const servers = listGameServers();
    let totalOnline = 0;
    for (const s of servers) {
      const info = await querySampServer(s.host, s.port);
      if (info) {
        totalOnline += Number(info.online) || 0;
        updateGameServer(s.id, {
          online: info.online,
          isOnline: true,
          maxPlayers: info.maxPlayers,
        });
      } else {
        updateGameServer(s.id, { online: 0, isOnline: false });
      }
    }
    trackOnlinePeak(totalOnline);
    // Живой список игроков онлайн — с главного сервера (первого в списке)
    if (servers.length) {
      const players = await querySampPlayers(servers[0].host, servers[0].port);
      if (players) liveOnlinePlayers = players;
      else liveOnlinePlayers = [];
    }
  } catch {
    /* не роняем сайт из-за опроса игрового сервера */
  } finally {
    serverQueryInFlight = false;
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

// Услуги: истёкшие выдачи помечаем и повторяем синхронизацию с игровым сервером,
// пока очередь не опустеет (например, сервер подключился позже выдачи).
setInterval(() => {
  try {
    expireOverdueServices();
    if (GAME_SERVER_URL && serviceSyncStats().pending > 0) {
      flushServiceSync().catch(() => {});
    }
  } catch {
    /* не роняем сервер из-за синхронизации услуг */
  }
}, SERVICE_SYNC_INTERVAL_MS).unref();

// ---------------- API ----------------

// Единый вход через игровой аккаунт: ник + пароль из MySQL/HTTP-моста.
// Используется и для «Входа через сервер», и как запасной вариант обычного входа.
async function gameLoginFlow(req, res, nickname, password, opts = {}) {
  if (!/^[a-zA-Z0-9_]{3,24}$/.test(nickname)) {
    return sendJson(res, 400, { error: 'Ник: 3–24 символа, латиница, цифры и «_».' });
  }
  if (!password) {
    return sendJson(res, 400, { error: 'Введите пароль.' });
  }
  if (!GAME_ACCOUNT_VERIFY_ENABLED) {
    return sendJson(res, 501, {
      error: 'Проверка игрового аккаунта не настроена. Обратитесь к администрации сайта.',
    });
  }

  // Проверяем ник + пароль на игровом сервере
  const check = await verifyGameAccount(nickname, password);
  if (!check.ok) {
    return sendJson(res, check.status || 401, { error: check.error });
  }
  const verifiedPlayer = (check.player && typeof check.player === 'object') ? check.player : {};
  const realNick = (typeof check.player === 'string' && check.player) || verifiedPlayer.nickname || nickname;

  // 1. Аккаунт уже привязан к этому игровому нику
  let user = findUserByGameNickname(realNick);

  // 2. Аккаунт сайта с таким же ником (без привязки) — привязываем
  if (!user) {
    user = findUserByUsername(realNick);
    if (user) {
      if (user.game_nickname && String(user.game_nickname).toLowerCase() !== realNick.toLowerCase()) {
        return sendJson(res, 409, { error: 'Этот ник уже занят другим аккаунтом сайта.' });
      }
      await linkGameProfileFromGame(user.id, realNick, verifiedPlayer);
    }
  }

  // 3. Новый игрок — создаём аккаунт сайта и привязываем профиль.
  //    Пароль сайта совпадает с игровым — потом можно входить и обычным входом.
  if (!user) {
    const salt = crypto.randomBytes(16).toString('hex');
    const userId = createUser(realNick || nickname, hashPassword(password, salt), salt, 0);
    const linked = await linkGameProfileFromGame(userId, realNick, verifiedPlayer);
    if (linked.error) {
      if (db) db.prepare('DELETE FROM users WHERE id = ?').run(userId);
      return sendJson(res, 400, { error: linked.error });
    }
    user = findUserById(userId);
  }

  if (!user) return sendJson(res, 500, { error: 'Не удалось создать аккаунт.' });

  const token = createSession(user.id);
  scheduleServiceSync(0);
  return sendJson(
    res,
    200,
    { ok: true, user: { id: user.id, username: user.username, gameNickname: user.game_nickname || realNick || nickname } },
    { 'Set-Cookie': sessionCookie(token, SESSION_TTL_MS / 1000, isSecureRequest(req)) }
  );
}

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
    if (password.length > 64) {
      return sendJson(res, 400, { error: 'Пароль должен быть не длиннее 64 символов.' });
    }

    // 1. Проверяем, нет ли такого аккаунта на сайте или на игровом сервере
    if (findUserByUsername(username)) {
      return sendJson(res, 409, { error: 'Такой никнейм уже занят.' });
    }
    if (findUserByGameNickname(username)) {
      return sendJson(res, 409, { error: 'Этот игровой ник уже привязан к аккаунту сайта. Войдите через «Вход через сервер».' });
    }
    if (GAME_MYSQL_ENABLED) {
      const existingNick = await findAccountsNickname(username);
      if (existingNick) {
        return sendJson(res, 409, { error: 'Игрок с таким ником уже зарегистрирован на сервере. Войдите через «Вход через сервер».' });
      }
    }

    // 2. Создаём аккаунт на сайте
    const salt = crypto.randomBytes(16).toString('hex');
    const userId = createUser(username, hashPassword(password, salt), salt, 0);

    // 3. Внутриигровой аккаунт в MySQL (с тем же ником и паролем):
    // теперь один аккаунт работает и на сайте, и в игре.
    let gameAccountCreated = false;
    if (GAME_MYSQL_ENABLED) {
      const created = await createGameAccountMysql(username, password, clientIp(req));
      if (created.ok) {
        gameAccountCreated = true;
        await linkGameProfileFromGame(userId, created.nickname || username);
      } else if (created.conflict) {
        // Ник успели занять только что — откатываем аккаунт сайта
        if (db) db.prepare('DELETE FROM users WHERE id = ?').run(userId);
        return sendJson(res, 409, { error: created.error });
      }
      // Неудача с базой игры не ломает регистрацию сайта — вернём предупреждение
    }

    const token = createSession(userId);
    return sendJson(
      res,
      200,
      { ok: true, gameAccountCreated },
      { 'Set-Cookie': sessionCookie(token, SESSION_TTL_MS / 1000, isSecureRequest(req)) }
    );
  }

  if (pathname === '/api/login' && req.method === 'POST') {
    if (rateLimited(req, 15, 60_000)) {
      return sendJson(res, 429, { error: 'Слишком много попыток. Подождите минуту.' });
    }
    const body = await readJsonBody(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    let user = findUserByUsername(username);
    let ok = false;
    if (user) {
      const expected = Buffer.from(user.password_hash, 'hex');
      const actual = Buffer.from(hashPassword(password, user.salt), 'hex');
      ok = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
    }

    // Если на сайте аккаунта ещё нет — пробуем войти игровым аккаунтом
    // (тот же ник + пароль), как через «Вход через сервер».
    if (!ok && !user) {
      return gameLoginFlow(req, res, username, password, { silentNoGame: false });
    }
    if (!ok) {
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

    // Игровые балансы BC и Руб + статистика из game_players (их присылает игровой сервер)
    let gameBalance = { bc: 0, rub: 0 };
    let gameStats = null;
    if (user.game_nickname) {
      const player = findGamePlayerByNickname(user.game_nickname);
      if (player) {
        gameBalance = {
          bc: Number(player.bc_balance) || 0,
          rub: Number(player.rub_balance) || 0,
        };
        gameStats = {
          nickname: player.nickname,
          level: Number(player.level) || 1,
          money: Number(player.money) || 0,
          hoursPlayed: Number(player.hours_played) || 0,
          kills: Number(player.kills) || 0,
          deaths: Number(player.deaths) || 0,
          faction: player.faction || null,
          lastSeen: player.last_seen || null,
        };
      }
      // Если локальной записи нет — пробуем взять статистику напрямую из MySQL (accounts)
      if (!gameStats) {
        const acc = await fetchAccountsGameStats(user.game_nickname);
        if (acc) {
          gameStats = acc;
          gameBalance = { bc: 0, rub: acc.rub || 0 };
        }
      }
    }

    return sendJson(res, 200, {
      user: {
        id: user.id,
        username: user.username,
        balance: user.balance,
        createdAt: user.created_at,
        rankLevel: user.rank_level,
        rank: rankName(user.rank_level),
        gameNickname: user.game_nickname || null,
        gameBalance,
        gameStats,
        service: (() => {
          expireOverdueServices();
          const s = primaryUserService(user.id);
          if (!s) return null;
          return { id: s.type.id, name: s.type.name, expiresAt: s.expiresAt, daysLeft: s.daysLeft };
        })(),
      },
    });
  }

  // Публичная информация об активной услуге игрока (по id аккаунта)
  if (pathname === '/api/services/user' && req.method === 'GET') {
    const url = new URL(req.url, 'http://localhost');
    const uid = Number(url.searchParams.get('userId'));
    if (!Number.isInteger(uid) || uid <= 0) {
      return sendJson(res, 400, { error: 'Не указан userId.' });
    }
    expireOverdueServices();
    const s = primaryUserService(uid);
    return sendJson(res, 200, {
      service: s ? { id: s.type.id, name: s.type.name, expiresAt: s.expiresAt, daysLeft: s.daysLeft } : null,
    });
  }

  // ---------------- Магазин привилегий (донат) + промокоды ----------------

  // Каталог привилегий для витрины
  if (pathname === '/api/shop/services' && req.method === 'GET') {
    return sendJson(res, 200, listShopServices());
  }

  // Покупка привилегии за баланс аккаунта сайта
  if (pathname === '/api/shop/buy' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) return sendJson(res, 401, { error: 'Сначала войдите в аккаунт.' });
    if (rateLimited(req, 20, 60_000)) {
      return sendJson(res, 429, { error: 'Слишком много запросов. Подождите минуту.' });
    }
    const body = await readJsonBody(req);
    const result = buyShopService(user, body.service, body.days);
    if (result.error) return sendJson(res, 400, { error: result.error });
    return sendJson(res, 200, result);
  }

  // Активация промокода (доступна любому вошедшему пользователю)
  if (pathname === '/api/promo/redeem' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) return sendJson(res, 401, { error: 'Сначала войдите в аккаунт.' });
    if (rateLimited(req, 15, 60_000)) {
      return sendJson(res, 429, { error: 'Слишком много попыток. Подождите минуту.' });
    }
    const body = await readJsonBody(req);
    const result = redeemPromoCode(user, body.code);
    if (result.error) return sendJson(res, 400, { error: result.error });
    return sendJson(res, 200, result);
  }

  // История покупок/активаций текущего пользователя
  if (pathname === '/api/shop/purchases' && req.method === 'GET') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user) return sendJson(res, 401, { error: 'Сначала войдите в аккаунт.' });
    let rows;
    if (db) {
      rows = db.prepare('SELECT * FROM shop_purchases WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(user.id);
    } else {
      rows = (jsonStore.shopPurchases || [])
        .filter((p) => Number(p.user_id) === Number(user.id))
        .sort((a, b) => Number(b.id) - Number(a.id))
        .slice(0, 50);
    }
    return sendJson(res, 200, rows.map((p) => ({
      id: Number(p.id),
      service: p.service,
      serviceName: (getServiceType(p.service) || {}).name || p.service,
      days: Number(p.days),
      price: Number(p.price),
      source: p.source || 'buy',
      createdAt: p.created_at,
    })));
  }

  if (pathname === '/api/stats' && req.method === 'GET') {
    // Чистая статистика: никаких пользовательских данных и привилегий.
    const payload = await buildServersPayload();
    const servers = payload.servers;
    const serversOnline = servers.filter((s) => Number(s.is_online) === 1).length;

    // Статистика игрового мира из базы мода (accounts): аккаунты, онлайн, часы, деньги
    const agg = payload.agg;
    const online = payload.totalOnline;

    let siteRegistered = 0;
    if (db) {
      siteRegistered = Number(db.prepare('SELECT COUNT(*) AS c FROM users').get().c) || 0;
    } else {
      siteRegistered = (jsonStore.users || []).length;
    }
    const registered = agg ? agg.accounts : siteRegistered;

    // Топ игроков по часам: сначала game_players, если пусто — напрямую из accounts
    let top = listGamePlayers().slice(0, 10).map((p) => ({
      nickname: p.nickname,
      level: Number(p.level) || 1,
      hours: Number(p.hours_played) || 0,
      kills: Number(p.kills) || 0,
      deaths: Number(p.deaths) || 0,
      faction: p.faction || null,
    }));
    if (!top.length) {
      top = await fetchAccountsTop(10);
    }

    return sendJson(res, 200, {
      online,
      registered,
      siteRegistered,
      peak: Number(getSiteStat('peak_online', 0)) || 0,
      serversOnline,
      serversTotal: servers.length,
      top,
      totals: {
        accounts: registered,
        hours: agg ? agg.totalHours : 0,
        money: agg ? agg.totalMoney : 0,
        rub: agg ? agg.totalRub : 0,
        maxLevel: agg ? agg.maxLevel : 0,
      },
    });
  }

  // Полная таблица игроков игрового мира (MySQL accounts) для страницы статистики
  if (pathname === '/api/game/players-all' && req.method === 'GET') {
    const url = new URL(req.url, 'http://localhost');
    const limit = Number(url.searchParams.get('limit')) || 200;
    const rows = await fetchAccountsAll(limit);
    return sendJson(res, 200, rows);
  }

  // Главная страница: новости, промо-акции и топ биржи в одном запросе
  if (pathname === '/api/home' && req.method === 'GET') {
    const news = listSiteNews();
    const promos = listSitePromos();
    let stocks = [];
    try {
      stocks = listStocks().map((s) => ({
        id: Number(s.id),
        ticker: s.ticker,
        name: s.name,
        price: roundMoney(Number(s.price) || 0),
        growth24h: roundMoney((Math.pow(1 + (Number(s.growth_per_hour) || 0), 24) - 1) * 100),
      }));
    } catch { /* ignore */ }
    return sendJson(res, 200, { news, promos, stocks });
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

  // ---------------- Интеграция с игровым сервером SA-MP ----------------

  if (pathname === '/api/game/login' && req.method === 'POST') {
    // Вход через игровой сервер: ник + пароль от игрового аккаунта.
    // Сайт сверяет пару с базой игрового сервера (MySQL или HTTP-мост) и,
    // если всё верно, впускает — создавая/привязывая аккаунт сайта.
    if (rateLimited(req, 15, 60_000)) {
      return sendJson(res, 429, { error: 'Слишком много попыток. Подождите минуту.' });
    }
    const body = await readJsonBody(req);
    const nickname = String(body.nickname || '').trim();
    const password = String(body.password || '');
    return gameLoginFlow(req, res, nickname, password);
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
    if (GAME_ACCOUNT_VERIFY_ENABLED) {
      if (!password) {
        return sendJson(res, 400, { error: 'Введите пароль от игрового аккаунта.' });
      }
      const check = await verifyGameAccount(nickname, password);
      if (!check.ok) {
        return sendJson(res, check.status || 400, { error: check.error });
      }
      verifiedPlayer = check.player;
    }

    const result = await linkGameProfileFromGame(user.id, nickname, verifiedPlayer);
    if (result.error) return sendJson(res, 400, { error: result.error });
    return sendJson(res, 200, result);
  }

  // Конфигурация проверки игрового профиля для фронтенда:
  // нужно ли запрашивать пароль и настроена ли проверка вообще.
  if (pathname === '/api/game/verify-config' && req.method === 'GET') {
    return sendJson(res, 200, {
      requiresPassword: GAME_ACCOUNT_VERIFY_ENABLED,
      verifyEnabled: GAME_ACCOUNT_VERIFY_ENABLED,
      via: GAME_SERVER_URL ? 'bridge' : (GAME_MYSQL_ENABLED ? 'mysql' : 'none'),
    });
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

  if (pathname === '/api/game/servers' && req.method === 'GET') {
    const payload = await buildServersPayload();
    return sendJson(res, 200, payload.servers);
  }

  // Живой список игроков онлайн (данные с игрового сервера, пакет 'c')
  if (pathname === '/api/game/online' && req.method === 'GET') {
    return sendJson(res, 200, { online: liveOnlinePlayers.length, players: liveOnlinePlayers });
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

  // ---------------- Услуги: выдача из админ-панели и синхронизация ----------------

  // Публичный список типов услуг (нужен админ-панели для формы)
  if (pathname === '/api/services/types' && req.method === 'GET') {
    return sendJson(res, 200, SERVICE_TYPES);
  }

  // Список выдач (активные + история) и статус синхронизации — только администрация
  if (pathname === '/api/admin/services' && req.method === 'GET') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user || user.rank_level < SERVICE_MIN_LEVEL) {
      return sendJson(res, 403, { error: 'Доступ только от Руководителя (уровень 95+).' });
    }
    expireOverdueServices();
    const grants = listUserServices().slice(0, 500).map((g) => {
      const type = getServiceType(g.service);
      return {
        id: Number(g.id),
        userId: Number(g.user_id),
        username: g.username,
        service: g.service,
        serviceName: type ? type.name : g.service,
        grantedBy: g.granted_by_name || '',
        expiresAt: g.expires_at || null,
        status: g.status,
        synced: Boolean(Number(g.synced)),
        syncedAt: g.synced_at || null,
        createdAt: g.created_at,
      };
    });
    return sendJson(res, 200, { grants, sync: serviceSyncStats() });
  }

  // Выдать услугу игроку: доступно с уровня Руководителя (95+)
  if (pathname === '/api/admin/services/grant' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user || user.rank_level < SERVICE_MIN_LEVEL) {
      return sendJson(res, 403, { error: 'Доступ только от Руководителя (уровень 95+).' });
    }
    const body = await readJsonBody(req);
    const targetId = Number(body.userId);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      return sendJson(res, 400, { error: 'Выберите игрока.' });
    }
    const type = getServiceType(body.service);
    if (!type) {
      return sendJson(res, 400, { error: 'Выберите услугу: VIP, GoldVIP или PremiumVIP+.' });
    }
    const rawDays = body.days;
    let days = 0; // 0 — бессрочно
    if (rawDays !== undefined && rawDays !== null && String(rawDays).trim() !== '') {
      const n = Number(rawDays);
      if (!Number.isFinite(n) || n < 0 || n > SERVICE_MAX_DAYS) {
        return sendJson(res, 400, { error: `Срок действия: от 1 до ${SERVICE_MAX_DAYS} дней (или пусто — бессрочно).` });
      }
      days = Math.floor(n);
    }

    const result = grantUserService({ userId: targetId, service: type.id, days, actor: user });
    if (result.error) return sendJson(res, 400, { error: result.error });
    return sendJson(res, 200, { ok: true, grant: result.grant });
  }

  // Отозвать услугу (запись выдачи): доступно с уровня Руководителя (95+)
  if (pathname === '/api/admin/services/revoke' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user || user.rank_level < SERVICE_MIN_LEVEL) {
      return sendJson(res, 403, { error: 'Доступ только от Руководителя (уровень 95+).' });
    }
    const body = await readJsonBody(req);
    const result = revokeUserService(Number(body.id), user);
    if (result.error) return sendJson(res, 400, { error: result.error });
    return sendJson(res, 200, { ok: true });
  }

  // Принудительная отправка очереди на игровой сервер (кнопка в админ-панели)
  if (pathname === '/api/admin/services/sync' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user || user.rank_level < SERVICE_MIN_LEVEL) {
      return sendJson(res, 403, { error: 'Доступ только от Руководителя (уровень 95+).' });
    }
    const result = await flushServiceSync();
    if (!result.configured) {
      return sendJson(res, 200, {
        ok: false,
        configured: false,
        pending: serviceSyncStats().pending,
        message: 'Игровой сервер ещё не подключён (не задан GAME_SERVER_URL). Выдачи ждут в очереди и уйдут автоматически после подключения.',
      });
    }
    return sendJson(res, 200, {
      ok: result.ok,
      configured: true,
      sent: result.sent,
      failed: result.failed,
      pending: serviceSyncStats().pending,
      error: result.error || null,
    });
  }

  // Игровой сервер забирает очередь (альтернатива push-синхронизации)
  if (pathname === '/api/game/services/pending' && req.method === 'GET') {
    if (!checkGameKey(req)) {
      return sendJson(res, 401, { error: 'Неверный ключ игрового сервера.' });
    }
    return sendJson(res, 200, { ok: true, events: pendingServiceSync(200) });
  }

  // Игровой сервер подтверждает доставку событий
  if (pathname === '/api/game/services/ack' && req.method === 'POST') {
    if (!checkGameKey(req)) {
      return sendJson(res, 401, { error: 'Неверный ключ игрового сервера.' });
    }
    const body = await readJsonBody(req, 64 * 1024);
    const ids = Array.isArray(body.ids) ? body.ids : (body.id ? [body.id] : []);
    const done = markServiceSyncDone(ids);
    return sendJson(res, 200, { ok: true, acked: done });
  }

  // ---------------- Админ: управление промокодами ----------------

  // Список промокодов
  if (pathname === '/api/admin/promos' && req.method === 'GET') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user || user.rank_level < SERVICE_MIN_LEVEL) {
      return sendJson(res, 403, { error: 'Доступ только от Руководителя (уровень 95+).' });
    }
    const promos = listPromoCodes().map((p) => ({
      id: Number(p.id),
      code: p.code,
      service: p.service,
      serviceName: (getServiceType(p.service) || {}).name || p.service,
      days: Number(p.days),
      maxUses: p.max_uses === null || p.max_uses === undefined ? null : Number(p.max_uses),
      uses: Number(p.uses),
      active: Boolean(Number(p.active)),
      createdBy: p.created_by || '',
      createdAt: p.created_at,
    }));
    return sendJson(res, 200, promos);
  }

  // Создать промокод
  if (pathname === '/api/admin/promos' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user || user.rank_level < SERVICE_MIN_LEVEL) {
      return sendJson(res, 403, { error: 'Доступ только от Руководителя (уровень 95+).' });
    }
    const body = await readJsonBody(req);
    const result = createPromoCode({
      code: body.code,
      service: body.service,
      days: body.days,
      maxUses: body.maxUses,
      active: body.active !== false,
      createdBy: user.username,
    });
    if (result.error) return sendJson(res, 400, { error: result.error });
    return sendJson(res, 200, { ok: true, id: result.id });
  }

  // Изменить промокод (активность, дни, лимит)
  if (pathname === '/api/admin/promos/update' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user || user.rank_level < SERVICE_MIN_LEVEL) {
      return sendJson(res, 403, { error: 'Доступ только от Руководителя (уровень 95+).' });
    }
    const body = await readJsonBody(req);
    const result = updatePromoCode(body.id, body);
    if (result.error) return sendJson(res, 400, { error: result.error });
    return sendJson(res, 200, { ok: true });
  }

  // Удалить промокод
  if (pathname === '/api/admin/promos/delete' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user || user.rank_level < SERVICE_MIN_LEVEL) {
      return sendJson(res, 403, { error: 'Доступ только от Руководителя (уровень 95+).' });
    }
    const body = await readJsonBody(req);
    const ok = deletePromoCode(body.id);
    if (!ok) return sendJson(res, 404, { error: 'Промокод не найден.' });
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
  '/stats': 'stats.html',
  '/admin': 'admin.html',
  '/announcements': 'announcements.html',
  '/game': 'game.html',
  '/shop': 'shop.html',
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
  // Автонаполнение сайта при первом запуске (сервер, акции, новости)
  try { seedDefaultContent(); } catch (err) { console.log('⚠ seed:', err.message); }
  // Сразу спрашиваем реальный онлайн игрового сервера, дальше — раз в 15 секунд
  refreshGameServersOnline().catch(() => {});
  setInterval(() => { refreshGameServersOnline().catch(() => {}); }, SERVER_QUERY_INTERVAL_MS).unref();
});