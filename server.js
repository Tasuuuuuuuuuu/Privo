const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { WebSocketServer } = require('ws');

const FILES = new Set(['/index.html', '/favicon.svg']);
const TYPES = { '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/health') { res.writeHead(200); return res.end('ok'); }
  const name = url === '/' ? '/index.html' : url;
  if (!FILES.has(name)) { res.writeHead(404); return res.end('Not found'); }
  fs.readFile(path.join(__dirname, name), (e, d) => {
    if (e) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(name)] });
    res.end(d);
  });
});

const wss = new WebSocketServer({ server, maxPayload: 8192 });
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const rooms = new Map(), pool = new Set(), geo = new Map();
const NB = { BD: ['IN', 'NP', 'BT', 'MM', 'LK', 'PK', 'MV'], IN: ['BD', 'NP', 'BT', 'PK', 'LK', 'MM', 'MV'], NP: ['IN', 'BD', 'BT'], BT: ['IN', 'BD', 'NP'], LK: ['IN', 'MV', 'BD'], PK: ['IN', 'AF', 'IR'], MM: ['BD', 'IN', 'TH'], MV: ['LK', 'IN'] };
const EMOJI = new Set(['❤️', '😂', '😮', '😢', '👍']);

const send = (c, o) => { if (c && c.readyState === 1) c.send(JSON.stringify(o)); };
const broadcastOnline = () => wss.clients.forEach(c => send(c, { t: 'online', n: wss.clients.size }));

async function country(req) {
  const h = req.headers;
  let cc = String(h['cf-ipcountry'] || h['x-vercel-ip-country'] || '').toUpperCase();
  if (cc && cc !== 'XX') return cc;
  const ip = String(h['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim().replace('::ffff:', '');
  if (geo.has(ip)) return geo.get(ip);
  try {
    const r = await fetch('https://ipwho.is/' + encodeURIComponent(ip), { signal: AbortSignal.timeout(2500) });
    const j = await r.json(); cc = j.success ? j.country_code : 'XX';
  } catch { cc = 'XX'; }
  if (geo.size > 5000) geo.clear();
  geo.set(ip, cc); return cc;
}

const tierOf = (a, b) => (a.cc === b.cc && a.cc !== 'XX') ? 0 : ((NB[a.cc] || []).includes(b.cc) || (NB[b.cc] || []).includes(a.cc)) ? 1 : 2;
const wantMet = (a, b) => a.want !== 'any' && b.me === a.want;

// Matching: same country first, then nearby countries after 8s, anyone after 16s.
// Each person honours their gender wish with 50% probability, relaxed after 14s so nobody waits forever.
function allowed(a, b, now) {
  const w = Math.max(now - a.since, now - b.since), t = tierOf(a, b);
  if (t === 1 && w < 8000) return false;
  if (t === 2 && w < 16000) return false;
  if (w < 14000) {
    if (a.strict && a.want !== 'any' && b.me !== a.want) return false;
    if (b.strict && b.want !== 'any' && a.me !== b.want) return false;
  }
  return true;
}

function match() {
  const now = Date.now(), list = [...pool].sort((x, y) => x.since - y.since);
  for (const a of list) {
    if (!pool.has(a)) continue;
    let best = null, bs = 99;
    for (const b of list) {
      if (b === a || !pool.has(b) || !allowed(a, b, now)) continue;
      const s = tierOf(a, b) * 10 + (wantMet(a, b) ? 0 : 1) + (wantMet(b, a) ? 0 : 1);
      if (s < bs) { bs = s; best = b; }
    }
    if (best) { pool.delete(a); pool.delete(best); pair(a, best, 'random'); }
  }
}

function pair(a, b, mode) {
  a.peer = b; b.peer = a; a.log = b.log = []; a.tag = 'A'; b.tag = 'B';
  const tier = mode === 'random' ? tierOf(a, b) : 0;
  send(a, { t: 'matched', mode, tier, met: wantMet(a, b) });
  send(b, { t: 'matched', mode, tier, met: wantMet(b, a) });
}

function detach(c) {
  pool.delete(c);
  if (c.room) { if (rooms.get(c.room) === c) rooms.delete(c.room); c.room = null; }
  clearTimeout(c.timer);
  const p = c.peer; c.peer = null; c.log = null;
  if (p) { p.peer = null; p.log = null; send(p, { t: 'ended' }); }
}

const allow = c => { const n = Date.now(); c.hits = (c.hits || []).filter(t => n - t < 5000); if (c.hits.length >= 10) return false; c.hits.push(n); return true; };
const clean = (s, n) => String(s || '').slice(0, n);

wss.on('connection', (ws, req) => {
  ws.alive = true; ws.cc = 'XX';
  ws.on('pong', () => { ws.alive = true; });
  country(req).then(c => { ws.cc = c; }).catch(() => {});
  broadcastOnline();

  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    switch (m.t) {
      case 'random':
        detach(ws);
        ws.me = ['m', 'f', 'o'].includes(m.me) ? m.me : 'o';
        ws.want = ['m', 'f', 'any'].includes(m.want) ? m.want : 'any';
        ws.strict = Math.random() < 0.5; ws.since = Date.now();
        pool.add(ws); send(ws, { t: 'searching' }); match(); break;
      case 'create': {
        detach(ws);
        let code; do { code = Array.from({ length: 6 }, () => ALPHA[crypto.randomInt(ALPHA.length)]).join(''); } while (rooms.has(code));
        ws.room = code; rooms.set(code, ws);
        ws.timer = setTimeout(() => { if (ws.room === code) { rooms.delete(code); ws.room = null; send(ws, { t: 'error', m: 'কোডের মেয়াদ শেষ। নতুন কোড বানাও।' }); } }, 15 * 60 * 1000);
        send(ws, { t: 'code', code }); break;
      }
      case 'join': {
        detach(ws);
        const code = String(m.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const host = rooms.get(code);
        if (!host || host === ws || host.readyState !== 1) { send(ws, { t: 'error', m: 'কোড পাওয়া যায়নি বা আগেই ব্যবহার হয়ে গেছে।' }); break; }
        rooms.delete(code); clearTimeout(host.timer); host.room = null; pair(host, ws, 'private'); break;
      }
      case 'msg': {
        if (!ws.peer) break;
        if (!allow(ws)) { send(ws, { t: 'slow' }); break; }
        const text = clean(m.text, 1000).trim(); if (!text) break;
        const id = clean(m.id, 24), reply = m.reply && m.reply.id ? { id: clean(m.reply.id, 24), text: clean(m.reply.text, 80) } : null;
        ws.log.push({ from: ws.tag, text, at: Date.now() }); if (ws.log.length > 60) ws.log.shift();
        send(ws.peer, { t: 'msg', id, text, reply }); break;
      }
      case 'react': if (ws.peer && EMOJI.has(m.emoji)) send(ws.peer, { t: 'react', id: clean(m.id, 24), emoji: m.emoji }); break;
      case 'typing': send(ws.peer, { t: 'typing' }); break;
      case 'report': {
        if (!ws.peer) break;
        fs.appendFile(path.join(__dirname, 'reports.jsonl'), JSON.stringify({ at: new Date().toISOString(), reporter: ws.tag, messages: ws.log }) + '\n', () => {});
        send(ws, { t: 'reported' }); detach(ws); break;
      }
      case 'leave': detach(ws); break;
    }
  });
  ws.on('close', () => { detach(ws); broadcastOnline(); });
  ws.on('error', () => {});
});

setInterval(match, 1500);
setInterval(() => wss.clients.forEach(c => { if (!c.alive) return c.terminate(); c.alive = false; c.ping(); }), 30000);
server.listen(process.env.PORT || 3000, () => console.log('Privo running'));
