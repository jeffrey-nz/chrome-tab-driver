// A WebSocket client small enough to read, for talking to Chrome's DevTools port.
//
// Node 22 has a global WebSocket; Node 20 does not, and this package carries no `ws`
// dependency. CDP on 127.0.0.1 needs very little of the
// protocol — no TLS, no extensions, text frames only — so this speaks exactly that much and uses
// the global one whenever it exists.
//
//   const sock = await openSocket('ws://127.0.0.1:9222/devtools/page/<id>');
//   sock.onMessage = (text) => …;
//   sock.send(JSON.stringify({ id: 1, method: 'Page.enable' }));
//   sock.close();

import net from 'node:net';
import crypto from 'node:crypto';

export function openSocket(url, { timeout = 15000 } = {}) {
  return typeof globalThis.WebSocket === 'function' ? native(url, timeout) : mini(url, timeout);
}

function native(url, timeout) {
  return new Promise((resolve, reject) => {
    const ws = new globalThis.WebSocket(url);
    const api = { onMessage: () => {}, onClose: () => {}, send: (text) => ws.send(text), close: () => ws.close() };
    const timer = setTimeout(() => { try { ws.close(); } catch { /* never opened */ } reject(new Error('websocket handshake timed out')); }, timeout);
    ws.onopen = () => { clearTimeout(timer); resolve(api); };
    ws.onerror = () => { clearTimeout(timer); reject(new Error(`could not open ${url}`)); };
    ws.onmessage = (m) => api.onMessage(typeof m.data === 'string' ? m.data : Buffer.from(m.data).toString('utf8'));
    ws.onclose = () => api.onClose();
  });
}

/** One client-to-server frame. Clients must mask; the payload is XORed with a random key. */
export function encodeFrame(opcode, payload) {
  const len = payload.length;
  const head = len < 126 ? Buffer.alloc(2) : len < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
  head[0] = 0x80 | opcode;
  if (len < 126) head[1] = 0x80 | len;
  else if (len < 65536) { head[1] = 0x80 | 126; head.writeUInt16BE(len, 2); }
  else { head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(len), 2); }
  const mask = crypto.randomBytes(4);
  const body = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) body[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([head, mask, body]);
}

/**
 * Take whole frames off the front of `buf`. Returns the frames and what is left over, so a
 * caller can keep feeding it chunks. A screenshot arrives as one multi-megabyte message split
 * across many TCP chunks, and sometimes across continuation frames too.
 */
export function decodeFrames(buf) {
  const frames = [];
  for (;;) {
    if (buf.length < 2) break;
    let len = buf[1] & 0x7f;
    let off = 2;
    if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (buf.length < 10) break; len = Number(buf.readBigUInt64BE(2)); off = 10; }
    if (buf.length < off + len) break;
    frames.push({ fin: Boolean(buf[0] & 0x80), opcode: buf[0] & 0x0f, payload: buf.subarray(off, off + len) });
    buf = buf.subarray(off + len);
  }
  return { frames, rest: buf };
}

function mini(url, timeout) {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: u.hostname, port: Number(u.port) || 80 });
    const api = {
      onMessage: () => {},
      onClose: () => {},
      send: (text) => sock.write(encodeFrame(1, Buffer.from(text, 'utf8'))),
      close: () => { try { sock.write(encodeFrame(8, Buffer.alloc(0))); } catch { /* already gone */ } sock.end(); },
    };
    let open = false;
    let buf = Buffer.alloc(0);
    let parts = [];
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('websocket handshake timed out')); }, timeout);

    sock.on('connect', () => {
      sock.write(
        `GET ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
        + `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
    });
    sock.on('error', (e) => { clearTimeout(timer); if (open) api.onClose(e); else reject(e); });
    sock.on('close', () => { if (open) api.onClose(); });
    sock.on('data', (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      if (!open) {
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        const head = buf.subarray(0, end).toString('latin1');
        buf = buf.subarray(end + 4);
        clearTimeout(timer);
        if (!/^HTTP\/1\.1 101/.test(head)) { sock.destroy(); reject(new Error(`websocket refused: ${head.split('\r\n')[0]}`)); return; }
        open = true;
        resolve(api);
      }
      const { frames, rest } = decodeFrames(buf);
      buf = rest;
      for (const f of frames) {
        if (f.opcode === 9) sock.write(encodeFrame(10, f.payload));       // ping → pong
        else if (f.opcode === 8) sock.end();
        else if (f.opcode <= 2) {
          parts.push(f.payload);
          if (f.fin) { const text = Buffer.concat(parts).toString('utf8'); parts = []; api.onMessage(text); }
        }
      }
    });
  });
}
