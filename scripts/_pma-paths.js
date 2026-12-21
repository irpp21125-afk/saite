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
  const form = new URLSearchParams({ pma_username: 'gs371866', pma_password: 'jFtj4Fd2oYrW', server: '1', token, login_form: '', set_session: '' }).toString();
  const res = await request('POST', '/index.php', { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form), Cookie: cookieHeader(jar) }, form);
  cookiesFrom(res, jar);
  const home = await request('GET', '/index.php', { Cookie: cookieHeader(jar) }, null);
  console.log('HOME STATUS', home.status, 'len', home.body.length);
  const links = Array.from(new Set((home.body.match(/(?:href|src|action)="([^"]+)"/g) || []).map((s) => s.replace(/^(?:href|src|action)="|"$/g, ''))));
  console.log('LINKS (first 40):');
  links.slice(0, 40).forEach((l) => console.log('  ', l));
  // Проверим наличие ключевых слов
  console.log('has server_databases:', /server_databases/i.test(home.body));
  console.log('has import.php:', /import\.php/i.test(home.body));
  console.log('has sql.php:', /sql\.php/i.test(home.body));
  console.log('has main_panel:', /main_panel/i.test(home.body));
  console.log('SNIPPET:', home.body.replace(/\s+/g, ' ').slice(0, 600));
})();