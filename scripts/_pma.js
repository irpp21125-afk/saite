'use strict';
const https = require('node:https');
const req = https.request({
  host: '185.207.214.14', port: 443, path: '/', servername: 'node4.maze-host.ru',
  rejectUnauthorized: false, timeout: 10000,
  headers: { Host: 'node4.maze-host.ru' },
}, (res) => {
  console.log('STATUS', res.statusCode);
  let b = '';
  res.on('data', (d) => { b += d; });
  res.on('end', () => {
    const title = (b.match(/<title>([^<]*)<\/title>/) || [])[1];
    console.log('TITLE:', title);
    console.log('LEN:', b.length);
    console.log('HAS LOGIN:', /login|password|auth/i.test(b));
    const fields = b.match(/name="[^"]+"/g);
    if (fields) console.log('FIELDS:', Array.from(new Set(fields)).slice(0, 20).join(' '));
    console.log('SNIPPET:', b.replace(/\s+/g, ' ').slice(0, 500));
  });
});
req.on('error', (e) => console.log('err', e.message));
req.on('timeout', () => { console.log('timeout'); req.destroy(); });
req.end();