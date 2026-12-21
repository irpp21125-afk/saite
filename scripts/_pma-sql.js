'use strict';
const https = require('node:https');

const HOST = '185.207.214.14';
const SNI = 'node4.maze-host.ru';
const USER = 'gs371866';
const PASS = 'jFtj4Fd2oYrW';

function request(method, path, headers, body) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: HOST, port: 443, path, method, servername: SNI,
      rejectUnauthorized: false, timeout: 20000,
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
  if (sc) for (const c of sc) {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    if (i > 0) jar[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
  }
}
const cookieHeader = (jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');

async function login() {
  const jar = {};
  const page = await request('GET', '/', {}, null);
  cookiesFrom(page, jar);
  const token = (page.body.match(/name="token"\s+value="([^"]+)"/) || [])[1] || '';
  const form = new URLSearchParams({
    pma_username: USER, pma_password: PASS, server: '1', token, login_form: '', set_session: '',
  }).toString();
  const res = await request('POST', '/index.php', {
    'Content-Type': 'application/x-www-form-urlencoded',
    'Content-Length': Buffer.byteLength(form),
    Cookie: cookieHeader(jar),
  }, form);
  cookiesFrom(res, jar);
  // Забираем свежий токен из главной страницы
  const home = await request('GET', '/index.php', { Cookie: cookieHeader(jar) }, null);
  const newToken = (home.body.match(/"token":"([^"]+)"/) || [])[1]
    || (home.body.match(/name="token"\s+value="([^"]+)"/) || [])[1] || token;
  return { jar, token: newToken, homeStatus: home.status };
}

async function runSql(session, sql, db) {
  const params = new URLSearchParams({
    db: db || '',
    table: '',
    sql_query: sql,
    ajax_request: 'true',
    token: session.token,
    server: '1',
  }).toString();
  const res = await request('POST', '/import.php', {
    'Content-Type': 'application/x-www-form-urlencoded',
    'Content-Length': Buffer.byteLength(params),
    Cookie: cookieHeader(session.jar),
  }, params);
  return res;
}

(async () => {
  const session = await login();
  console.log('login ok, home status', session.homeStatus, 'token?', Boolean(session.token));

  const queries = [
    ['SHOW DATABASES', ''],
    ['SELECT user, host FROM mysql.user', ''],
  ];
  for (const [sql, db] of queries) {
    const res = await runSql(session, sql, db);
    console.log('\n=== SQL:', sql, '-> status', res.status);
    console.log(res.body.slice(0, 1500));
  }
})();