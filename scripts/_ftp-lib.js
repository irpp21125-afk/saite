'use strict';
// Мини FTP-клиент (только чтение) с привязкой к Ethernet-интерфейсу.
const net = require('node:net');

const FTP_HOST = '185.207.214.14';
const FTP_PORT = 21;
const FTP_USER = 'gs371866';
const FTP_PASS = 'jFtj4Fd2oYrW';
const LOCAL_ADDR = '192.168.100.6';

function createClient() {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: FTP_HOST, port: FTP_PORT, localAddress: LOCAL_ADDR });
    let buf = '';
    let inbox = [];
    let waiter = null;
    let ready = false;

    sock.on('data', (d) => {
      buf += d.toString('utf8');
      while (true) {
        const m = buf.match(/^(\d{3})([ -])([^\r\n]*)\r\n/);
        if (!m) break;
        const code = m[1];
        if (m[2] === '-') {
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
    function nextReply(timeoutMs = 20000) {
      if (inbox.length) return Promise.resolve(inbox.shift());
      return new Promise((res, rej) => {
        const t = setTimeout(() => { waiter = null; rej(new Error('FTP reply timeout')); }, timeoutMs);
        waiter = (line) => { clearTimeout(t); res(line); };
      });
    }
    async function cmd(line) { sock.write(line + '\r\n'); return nextReply(); }

    sock.on('error', (e) => { if (!ready) reject(e); });
    sock.on('connect', async () => {
      ready = true;
      try {
        await nextReply(); // 220
        await cmd('USER ' + FTP_USER);
        await cmd('PASS ' + FTP_PASS);
        resolve({ sock, cmd, nextReply });
      } catch (e) { reject(e); }
    });
  });
}

async function withClient(fn) {
  const c = await createClient();
  try { return await fn(c); } finally { try { c.sock.end(); } catch {} }
}

async function pasvData() {
  // отдельная функция не нужна — передаём cmd
}

function makeHelpers(c) {
  const { cmd, nextReply } = c;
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
    if (!/^150/.test(r1)) { ds.destroy(); throw new Error('RETR failed: ' + r1 + ' for ' + remotePath); }
    const chunks = [];
    ds.on('data', (d) => chunks.push(d));
    await new Promise((res) => ds.on('close', res));
    const r2 = await nextReply();
    return Buffer.concat(chunks);
  }
  return { list, retr };
}

module.exports = { createClient, withClient, makeHelpers };