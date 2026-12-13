'use strict';

/**
 * Сайт сервера Black Russia (GTA).
 * Статика из /public + API аутентификации (сессии в cookie, хэш пароля scrypt).
 * База — встроенный SQLite (node:sqlite), файл создаётся в /data.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_COOKIE = 'sa_sid';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 дней
const FORUM_URL = 'https://whg130681.samp.date/index.php?forums';
const USERNAME_RE = /^[a-zA-Z0-9_]{3,24}$/;

// ---------------- База данных ----------------
// Пытаемся использовать /data, если не получается — in-memory
let db;
try {
  const DATA_DIR = path.join(__dirname, 'data');
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new DatabaseSync(path.join(DATA_DIR, 'site.db'));
} catch {
  // На хостинге с ограничениями используем in-memory базу
  db = new DatabaseSync(':memory:');
}
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    balance REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )
`);
// Миграция: колонка должности для существующих баз
try {
  db.exec('ALTER TABLE users ADD COLUMN rank_level INTEGER NOT NULL DEFAULT 0');
} catch {
  /* колонка уже есть */
}
db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )
`);
db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());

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

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  db.prepare(
    'INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).run(token, userId, new Date(now).toISOString(), now + SESSION_TTL_MS);
  return token;
}

function getSessionUser(token) {
  if (!token) return null;
  const row = db.prepare(
    `SELECT u.id, u.username, u.balance, u.created_at, u.rank_level, s.expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ?`
  ).get(token);
  if (!row) return null;
  if (Number(row.expires_at) < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  return row;
}

function sessionCookie(token, maxAgeSec) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}`;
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

// Простой лимит запросов на IP (защита перебора)
const rateBuckets = new Map();
function rateLimited(req, max, windowMs) {
  const ip = req.socket.remoteAddress || 'unknown';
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
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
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
    if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) {
      return sendJson(res, 409, { error: 'Такой никнейм уже занят.' });
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const info = db
      .prepare('INSERT INTO users (username, password_hash, salt, balance, created_at) VALUES (?, ?, ?, 0, ?)')
      .run(username, hashPassword(password, salt), new Date().toISOString());
    const token = createSession(Number(info.lastInsertRowid));
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(token, SESSION_TTL_MS / 1000) });
  }

  if (pathname === '/api/login' && req.method === 'POST') {
    if (rateLimited(req, 15, 60_000)) {
      return sendJson(res, 429, { error: 'Слишком много попыток. Подождите минуту.' });
    }
    const body = await readJsonBody(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    const expected = user ? Buffer.from(user.password_hash, 'hex') : null;
    const actual = user ? Buffer.from(hashPassword(password, user.salt), 'hex') : null;
    if (!user || !expected || expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      return sendJson(res, 401, { error: 'Неверный никнейм или пароль.' });
    }
    const token = createSession(user.id);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(token, SESSION_TTL_MS / 1000) });
  }

  if (pathname === '/api/logout' && req.method === 'POST') {
    const token = cookies[SESSION_COOKIE];
    if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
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
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user || user.rank_level < 100) {
      return sendJson(res, 403, { error: 'Доступ запрещён' });
    }
    const users = db.prepare('SELECT id, username, rank_level FROM users ORDER BY id').all();
    return sendJson(res, 200, users.map(u => ({
      id: u.id,
      username: u.username,
      rankLevel: u.rank_level,
      rank: rankName(u.rank_level),
    })));
  }

  if (pathname === '/api/set-rank' && req.method === 'POST') {
    const user = getSessionUser(cookies[SESSION_COOKIE]);
    if (!user || user.rank_level < 100) {
      return sendJson(res, 403, { error: 'Доступ запрещён' });
    }
    const body = await readJsonBody(req);
    const userId = Number(body.userId);
    const level = Number(body.level);
    
    const rank = RANKS.find(r => r.level === level);
    if (!rank) {
      return sendJson(res, 400, { error: 'Неверный уровень' });
    }
    
    const target = db.prepare('SELECT id FROM users WHERE id = ?').get(userId);
    if (!target) {
      return sendJson(res, 404, { error: 'Игрок не найден' });
    }
    
    db.prepare('UPDATE users SET rank_level = ? WHERE id = ?').run(level, userId);
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/config' && req.method === 'GET') {
    return sendJson(res, 200, { forumUrl: FORUM_URL });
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
  '/stats': 'stats.html',
  '/admin': 'admin.html',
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
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    let pathname = url.pathname;
    try { pathname = decodeURIComponent(pathname); } catch { /* оставим как есть */ }

    if (pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'POST') {
        res.writeHead(405, { Allow: 'GET, POST' });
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