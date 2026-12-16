const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PUB = __dirname;
const PUBLIC_FILES = new Set(['/index.html', '/favicon.svg']);
const TYPES = { '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/health') { res.writeHead(200); return res.end('ok'); }
  const name = url === '/' ? '/index.html' : url;
  if (!PUBLIC_FILES.has(name)) { res.writeHead(404); return res.end('Not found'); }
  const file = path.join(PUB, name);
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, maxPayload: 8 * 1024 });
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const rooms = new Map();   // code -> waiting client
let waiting = null;        // random-chat queue (one waiting person at a time)

const send = (c, o) => { if (c && c.readyState === 1) c.send(JSON.stringify(o)); };
const online = () => wss.clients.size;
const broadcastOnline = () => wss.clients.forEach(c => send(c, { t: 'online', n: online() }));

function newCode() {
  let code;
  do { code = Array.from({ length: 6 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join(''); } while (rooms.has(code));
  return code;
}

// Remove client from queue / room / partner. Notifies the partner.
function detach(c) {
  if (waiting === c) waiting = null;
  if (c.room) { if (rooms.get(c.room) === c) rooms.delete(c.room); c.room = null; }
  clearTimeout(c.timer);
  const p = c.peer;
  c.peer = null; c.log = null;
  if (p) { p.peer = null; p.log = null; send(p, { t: 'ended' }); }
}

function pair(a, b, mode) {
  a.peer = b; b.peer = a;
  a.log = b.log = []; // in-memory only; saved to disk only if someone reports
  a.tag = 'A'; b.tag = 'B';
  send(a, { t: 'matched', mode }); send(b, { t: 'matched', mode });
}

function allowed(c) {
  const now = Date.now();
  c.hits = (c.hits || []).filter(t => now - t < 5000);
  if (c.hits.length >= 8) return false;
  c.hits.push(now); return true;
}

wss.on('connection', ws => {
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  broadcastOnline();

  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;

    switch (m.t) {
      case 'random': {
        detach(ws);
        if (waiting && waiting !== ws && waiting.readyState === 1) { const other = waiting; waiting = null; pair(other, ws, 'random'); }
        else { waiting = ws; send(ws, { t: 'searching' }); }
        break;
      }
      case 'create': {
        detach(ws);
        const code = newCode();
        ws.room = code; rooms.set(code, ws);
        ws.timer = setTimeout(() => { if (ws.room === code) { rooms.delete(code); ws.room = null; send(ws, { t: 'error', m: 'Code expired. Create a new one.' }); } }, 15 * 60 * 1000);
        send(ws, { t: 'code', code });
        break;
      }
      case 'join': {
        detach(ws);
        const code = String(m.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const host = rooms.get(code);
        if (!host || host === ws || host.readyState !== 1) { send(ws, { t: 'error', m: 'Code not found or already used.' }); break; }
        rooms.delete(code); clearTimeout(host.timer); host.room = null;
        pair(host, ws, 'private');
        break;
      }
      case 'msg': {
        if (!ws.peer || typeof m.text !== 'string') break;
        if (!allowed(ws)) { send(ws, { t: 'slow' }); break; }
        const text = m.text.trim().slice(0, 1000);
        if (!text) break;
        ws.log.push({ from: ws.tag, text, at: Date.now() });
        if (ws.log.length > 60) ws.log.shift();
        send(ws.peer, { t: 'msg', text });
        break;
      }
      case 'typing': send(ws.peer, { t: 'typing' }); break;
      case 'report': {
        if (!ws.peer) break;
        const entry = { at: new Date().toISOString(), reporter: ws.tag, messages: ws.log };
        fs.appendFile(path.join(__dirname, 'reports.jsonl'), JSON.stringify(entry) + '\n', () => {});
        send(ws, { t: 'reported' });
        detach(ws);
        break;
      }
      case 'leave': detach(ws); break;
    }
  });

  ws.on('close', () => { detach(ws); broadcastOnline(); });
  ws.on('error', () => {});
});

setInterval(() => {
  wss.clients.forEach(c => { if (!c.alive) return c.terminate(); c.alive = false; c.ping(); });
}, 30000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Privo running on port ' + PORT));
