'use strict';
const { withClient, makeHelpers } = require('./_ftp-lib');

(async () => {
  await withClient(async (c) => {
    const { list } = makeHelpers(c);
    for (const dir of ['include', 'gamemodes', 'scriptfiles', 'include/system', 'include/modules']) {
      try {
        const r = await list(dir);
        console.log('===== ' + dir + ' =====');
        console.log(r.data);
      } catch (e) {
        console.log('===== ' + dir + ' ERROR: ' + e.message);
      }
    }
  });
})().catch((e) => { console.error('ERR:', e.message); process.exit(1); });