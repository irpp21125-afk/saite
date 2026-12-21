'use strict';
// Мини FTP-клиент для чтения файлов игрового сервера (только чтение).
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

const FTP_HOST = '185.207.214.14';
const FTP_PORT = 21;
const FTP_USER = 'gs371866';
const FTP_PASS = 'jFtj4Fd2oYrW';
const LOCAL_ADDR = '192.168.100.6';

function connect() {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: FTP_HOST, port: FTP_PORT, localAddress: LOCAL_ADDR });
    let buf = '';
    const pending = [];
    let connected = false;
    const ctrl = {
      sock,
      write: (line) => sock.write(line + '\r\n'),
      readReply: () => new Promise((res) => {
        if (pending.length) return res(pending.shift());
        pending.push(res);
      }),
    };
    sock.on('connect', () => { connected = true; resolve(ctrl); });
    sock.on('error', (e) => { if (!connected) reject(e); });
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\r\n')) !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        // Многострочный ответ: "123-..." до строки "123 ..."
        if (/^\d{3}-/.test(line)) {
          const code = line.slice(0, 3);
          let acc = line + '\n';
          // ждём завершающую строку с тем же кодом и пробелом
          while (true) {
            const j = buf.indexOf('\r\n');
            if (j === -1) break; // продолжим, когда придут данные
            const l2 = buf.slice(0, j);
            buf = buf.slice(j + 2);
            acc += l2;
            if (l2.startsWith(code + ' ')) { deliver(acc); acc = null; break; }
          }
          if (acc === null) continue;
          // незавершённый многострочный ответ — сохраним в буфер как есть
          buf = acc + '\r\n' + buf;
          break;
        }
        deliver(line);
      }
    });
    function deliver(line) {
      if (pending.length) pending.shift()(line);
      else pending.push(line); // упрощённо
    }
  });
}

async function main() {
  const ctrl = await connect();
  const wait = () => new Promise((res) => {
    // читаем следующий ответ через временный обработчик
    res();
  });
  // Проще: реализуем через последовательные запросы с ожиданием ответа по коду.
  const sock = ctrl.sock;
  let inbox = [];
  let waiter = null;
  sock.removeAllListeners('data');
  let buf = '';
  sock.on('data', (d) => {
    buf += d.toString('utf8');
    // Разбор ответов FTP
    while (true) {
      const m = buf.match(/^(\d{3})([ -])([^\r\n]*)\r\n/);
      if (!m) break;
      const code = m[1];
      if (m[2] === '-') {
        // многострочный: ищем строку "code ..."
        const re = new RegExp('^' + code + ' [^\\r\\n]*\\r\\n', 'm');
        const rest = buf.slice(m[0].length);
        const mm = rest.match(re);
        if (!mm) break;
        const full = buf.slice(0, m[0].length + mm.index + mm[0].length);
        buf = buf.slice(full.length);
        push(full.trim());
      } else {
        const full = buf.slice(0, m[0].length);
        buf = buf.slice(full.length);
        push(full.trim());
      }
    }
  });
  function push(line) {
    if (waiter) { const w = waiter; waiter = null; w(line); }
    else inbox.push(line);
  }
  function nextReply(timeoutMs = 15000) {
    if (inbox.length) return Promise.resolve(inbox.shift());
    return new Promise((res, rej) => {
      const t = setTimeout(() => { waiter = null; rej(new Error('FTP reply timeout')); }, timeoutMs);
      waiter = (line) => { clearTimeout(t); res(line); };
    });
  }
  async function cmd(line) { sock.write(line + '\r\n'); return nextReply(); }

  console.log('<<', await nextReply());
  console.log('<<', await cmd('USER ' + FTP_USER));
  console.log('<<', await cmd('PASS ' + FTP_PASS));
  console.log('<<', await cmd('PWD'));
  console.log('<<', await cmd('SYST'));

  // Пассивный режим
  async function pasvData() {
    const r = await cmd('PASV');
    const m = r.match(/\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/);
    if (!m) throw new Error('PASV failed: ' + r);
    const port = Number(m[5]) * 256 + Number(m[6]);
    return new Promise((resolve, reject) => {
      const ds = net.connect({ host: FTP_HOST, port, localAddress: LOCAL_ADDR });
      ds.on('connect', () => resolve(ds));
      ds.on('error', reject);
    });
  }

  async function list(dir) {
    const ds = await pasvData();
    const r1 = await cmd('LIST ' + (dir || ''));
    let data = '';
    ds.on('data', (d) => { data += d.toString('utf8'); });
    await new Promise((res) => ds.on('close', res));
    const r2 = await nextReply();
    return { data, r1, r2 };
  }

  async function retr(remotePath) {
    const ds = await pasvData();
    const r1 = await cmd('RETR ' + remotePath);
    const chunks = [];
    ds.on('data', (d) => chunks.push(d));
    await new Promise((res) => ds.on('close', res));
    const r2 = await nextReply();
    return Buffer.concat(chunks);
  }

  const root = await list('/');
  console.log('--- LIST / ---');
  console.log(root.data);
  console.log('--- r1:', root.r1, '| r2:', root.r2);

  // Сохраним список для анализа
  fs.writeFileSync(path.join(__dirname, '_ftp-root.txt'), root.data, 'utf8');
  sock.end();
}

main().catch((e) => { console.error('FTP ERROR:', e.message); process.exit(1); });