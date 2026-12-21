'use strict';
const { withClient, makeHelpers } = require('./_ftp-lib');

(async () => {
  await withClient(async (c) => {
    const { retr } = makeHelpers(c);
    for (const f of ['scriptfiles/bykranin_mysql_settings.ini', 'scriptfiles/bykranin_server_settings.ini']) {
      try {
        const buf = await retr(f);
        console.log('===== ' + f + ' (' + buf.length + ' bytes) =====');
        console.log(buf.toString('utf8'));
      } catch (e) {
        console.log('===== ' + f + ' ERROR: ' + e.message);
      }
    }
  });
})().catch((e) => { console.error('ERR:', e.message); process.exit(1); });