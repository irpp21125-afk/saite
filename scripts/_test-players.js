'use strict';
const dgram = require('node:dgram');
const socket = dgram.createSocket('udp4');
const octets = '185.207.214.14'.split('.').map(Number);
const port = 1349;
const buf = Buffer.alloc(11);
buf.write('SAMP', 0, 'ascii');
buf[4] = octets[0]; buf[5] = octets[1]; buf[6] = octets[2]; buf[7] = octets[3];
buf.writeUInt16LE(port, 8);
buf[10] = 0x63; // пакет 'c' — список игроков
const timer = setTimeout(() => { console.log('timeout'); socket.close(); }, 5000);
socket.on('message', (msg) => {
  clearTimeout(timer);
  console.log('len', msg.length);
  console.log('hex', msg.toString('hex'));
  console.log('ascii', JSON.stringify(msg.toString('latin1')));
  socket.close();
});
socket.on('error', (e) => { clearTimeout(timer); console.log('err', e.message); socket.close(); });
socket.send(buf, 0, buf.length, port, '185.207.214.14');