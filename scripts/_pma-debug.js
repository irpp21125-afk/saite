'use strict';
const https = require('node:https');
const HOST = '185.207.214.14';
const SNI = 'node4.maze-host.ru';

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

(async () => {
  const jar = {};
  const page = await request('GET', '/', {}, null);
  cookiesFrom(page, jar);
  const token = (page.body.match(/name="token"\s+value="([^"]+)"/) || [])[1] || '';
  console.log('TOKEN:', token.slice(0, 20));
  console.log('LOGIN PAGE has pma_username:', /pma_username/.test(page.body));

  const form = new URLSearchParams({ pma_username: 'gs371866', pma_password: 'jFtj4Fd2oYrW', server: '1', token, login_form: '', set_session: '' }).toString();
  const res = await request('POST', '/index.php', { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form), Cookie: cookieHeader(jar) }, form);
  cookiesFrom(res, jar);
  console.log('POST STATUS', res.status);
  console.log('POST LOCATION:', res.headers.location || '(none)');
  console.log('POST SET-COOKIE:', JSON.stringify(res.headers['set-cookie'] || []));
  console.log('POST has pma_username:', /pma_username/.test(res.body));
  const msgs = res.body.match(/alert[^>]*>[\s\S]{0,300}/g) || [];
  msgs.slice(0, 3).forEach((m) => console.log('ALERT:', m.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 200)));
  const errDiv = res.body.match(/<div[^>]*class="[^"]*error[^"]*"[^>]*>([\s\S]{0,400})/i);
  if (errDiv) console.log('ERRDIV:', errDiv[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 300));

  // Следующий запрос с обновлёнными cookies
  const home = await request('GET', '/index.php', { Cookie: cookieHeader(jar) }, null);
  console.log('HOME has pma_username:', /pma_username/.test(home.body));
  console.log('HOME has database list:', /server_databases|Database:/i.test(home.body));
})();