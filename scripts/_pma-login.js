'use strict';
const https = require('node:https');
const crypto = require('node:crypto');

const HOST = '185.207.214.14';
const SNI = 'node4.maze-host.ru';

function request(method, path, headers, body) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: HOST, port: 443, path, method, servername: SNI,
      rejectUnauthorized: false, timeout: 15000,
      headers: Object.assign({ Host: SNI }, headers || {}),
    }, (res) => {
      let data = '';
      res.on('data', (d) => { data += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    if (body) req.write(body);
    req.end();
  });
}

function cookiesFrom(res, jar) {
  const sc = res.headers['set-cookie'];
  if (sc) {
    for (const c of sc) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
    }
  }
}

function cookieHeader(jar) {
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
}

(async () => {
  const jar = {};
  // 1. Получаем страницу входа
  const page = await request('GET', '/', {}, null);
  cookiesFrom(page, jar);
  const tokenMatch = page.body.match(/name="token"\s+value="([^"]+)"/);
  const token = tokenMatch ? tokenMatch[1] : '';
  console.log('GET status', page.status, 'token?', Boolean(token), 'cookies:', Object.keys(jar).join(','));

  // 2. Пробуем войти
  const form = new URLSearchParams({
    pma_username: 'gs371866',
    pma_password: 'jFtj4Fd2oYrW',
    server: '1',
    token,
    login_form: '',
    set_session: '',
  }).toString();

  const res = await request('POST', '/index.php', {
    'Content-Type': 'application/x-www-form-urlencoded',
    'Content-Length': Buffer.byteLength(form),
    Cookie: cookieHeader(jar),
  }, form);
  cookiesFrom(res, jar);
  console.log('POST status', res.status, 'location:', res.headers.location || '(none)');
  console.log('cookies after:', Object.keys(jar).join(','));
  const err = res.body.match(/class="alert alert-danger"[^>]*>([\s\S]{0,200})/);
  if (err) console.log('ERROR TEXT:', err[1].replace(/<[^>]+>/g, '').trim());
  console.log('HAS MAIN PANEL:', /main_panel|server_databases|pma_navigation/i.test(res.body));
})();