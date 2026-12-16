const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { WebSocketServer } = require('ws');

const FILES = new Set(['/index.html', '/favicon.svg', '/terms.html', '/privacy.html']);
const REPORTS = path.join(__dirname, 'reports.jsonl'), BANF = path.join(__dirname, 'bans.json');
const SALT = process.env.SALT || 'privo-salt';
let bans = {}; try { bans = JSON.parse(fs.readFileSync(BANF, 'utf8')); } catch {}
const saveBans = () => fs.writeFile(BANF, JSON.stringify(bans), () => {});
const isBanned = h => { const e = bans[h]; if (e === undefined) return false; if (e !== 0 && e < Date.now()) { delete bans[h]; saveBans(); return false; } return true; };
const ipOf = req => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim().replace('::ffff:', '');
const ihash = req => crypto.createHash('sha256').update(SALT + ipOf(req)).digest('hex').slice(0, 12);
const repCount = new Map();

const TYPES = { '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/health') { res.writeHead(200); return res.end('ok'); }
  if (url.startsWith('/admin')) return admin(req, res, url);
  const name = url === '/' ? '/index.html' : url === '/terms' ? '/terms.html' : url === '/privacy' ? '/privacy.html' : url;
  if (!FILES.has(name)) { res.writeHead(404); return res.end('Not found'); }
  fs.readFile(path.join(__dirname, name), (e, d) => {
    if (e) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(name)] });
    res.end(d);
  });
});

function admin(req, res, url) {
  const key = process.env.ADMIN_KEY, q = new URL(req.url, 'http://x').searchParams;
  if (!key || q.get('key') !== key) { res.writeHead(404); return res.end('Not found'); }
  const k = encodeURIComponent(key), back = () => { res.writeHead(302, { Location: '/admin?key=' + k }); res.end(); };
  const h = q.get('h') || '';
  if (url === '/admin/ban' && /^[a-f0-9]{12}$/.test(h)) { const d = Number(q.get('days')); bans[h] = d ? Date.now() + d * 864e5 : 0; saveBans(); return back(); }
  if (url === '/admin/unban' && /^[a-f0-9]{12}$/.test(h)) { delete bans[h]; saveBans(); return back(); }
  let rows = []; try { rows = fs.readFileSync(REPORTS, 'utf8').trim().split('\n').filter(Boolean).slice(-30).reverse().map(l => JSON.parse(l)); } catch {}
  const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const chats = [...wss.clients].filter(c => c.peer).length / 2;
  const links = x => [1, 7, 0].map(d => `<a href="/admin/ban?key=${k}&h=${x}&days=${d}">${d ? 'Ban ' + d + 'd' : 'Ban forever'}</a>`).join(' · ');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>Privo admin</title><style>body{font:15px system-ui;max-width:760px;margin:20px auto;padding:0 14px;background:#0b0d1c;color:#eee}a{color:#ffc766}.c{background:#161a33;border-radius:14px;padding:12px;margin:12px 0}.m{font-size:13px;opacity:.85;margin:2px 0}</style>
<h2>Privo admin</h2><div class=c>Online: ${wss.clients.size} · Active chats: ${chats} · Waiting: ${pool.size} · Bans: ${Object.keys(bans).length}</div>
<h3>Recent reports</h3>${rows.map(r => `<div class=c><b>${esc(r.at)}</b><br>Reported user: <code>${esc(r.reported || '?')}</code> · ${r.reported ? links(esc(r.reported)) : ''}${(r.messages || []).map(m => `<div class=m><b>${esc(m.from)}</b>: ${esc(m.text)}</div>`).join('')}</div>`).join('') || '<div class=c>No reports yet.</div>'}
<h3>Bans</h3>${Object.entries(bans).map(([x, e]) => `<div class=c><code>${esc(x)}</code> · ${e ? 'until ' + new Date(e).toISOString() : 'permanent'} · <a href="/admin/unban?key=${k}&h=${esc(x)}">Unban</a></div>`).join('') || '<div class=c>None.</div>'}`);
}

const wss = new WebSocketServer({ server, maxPayload: 262144 });
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const rooms = new Map(), pool = new Set(), geo = new Map();
const NB = { BD: ['IN', 'NP', 'BT', 'MM', 'LK', 'PK', 'MV'], IN: ['BD', 'NP', 'BT', 'PK', 'LK', 'MM', 'MV'], NP: ['IN', 'BD', 'BT'], BT: ['IN', 'BD', 'NP'], LK: ['IN', 'MV', 'BD'], PK: ['IN', 'AF', 'IR'], MM: ['BD', 'IN', 'TH'], MV: ['LK', 'IN'] };
const EMOJI = new Set(['❤️', '😂', '😮', '😢', '👍']);

const pairCodes = new Map();
const genCode = () => { let c; do { c = Array.from({ length: 6 }, () => ALPHA[crypto.randomInt(ALPHA.length)]).join(''); } while (rooms.has(c) || pairCodes.has(c)); return c; };
const shared = (a, b) => (a.tags || []).filter(t => (b.tags || []).includes(t)).length;
const ABUSE_A = /(khanki|bokachod|madarchod|madarch|haramjad|gandu|fuck|bitch|asshole|bastard|whore|slut|মাগি|খানকি|চুদ|চোদ|গান্ডু|কুত্তা|বেশ্যা|হারামজাদা)/;
const ABUSE_B = /\b(magi|chod|chudi|chudbo|boka|kutta|harami|bal)\b/;
function bad(t) {
  const n = t.replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d)).toLowerCase();
  if (n.replace(/[^0-9]/g, '').length >= 8) return 'number';
  if (/(https?:|www\.|\b[a-z0-9-]+\.(com|net|org|io|me|bd|co|xyz|link|ly|gg|app|tv|info)\b|t\.me|wa\.me|@[a-z0-9_.]{3,})/.test(n)) return 'link';
  if (/\b(whatsapp|telegram|instagram|snapchat|messenger|facebook|imo)\b|হোয়াটস|ওয়াটস|টেলিগ্রাম|ইনস্টাগ্রাম|ফেসবুক|মেসেঞ্জার/.test(n)) return 'social';
  const sq = n.replace(/[^a-z\u0980-\u09ff]/g, '').replace(/(.)\1+/g, '$1');
  if (ABUSE_A.test(sq) || ABUSE_B.test(n)) return 'abuse';
  return null;
}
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
      const s = tierOf(a, b) * 10 + (wantMet(a, b) ? 0 : 1) + (wantMet(b, a) ? 0 : 1) - shared(a, b) * 0.4;
      if (s < bs) { bs = s; best = b; }
    }
    if (best) { pool.delete(a); pool.delete(best); pair(a, best, 'random'); }
  }
}

function pair(a, b, mode) {
  a.peer = b; b.peer = a; a.log = b.log = []; a.tag = 'A'; b.tag = 'B'; a.fr = b.fr = false; a.pc = b.pc = genCode(); pairCodes.set(a.pc, Date.now() + 864e5);
  const tier = mode === 'random' ? tierOf(a, b) : 0;
  send(a, { t: 'matched', mode, tier, met: wantMet(a, b) });
  send(b, { t: 'matched', mode, tier, met: wantMet(b, a) });
}

function detach(c) {
  pool.delete(c);
  if (c.room) { if (rooms.get(c.room) === c) rooms.delete(c.room); c.room = null; }
  clearTimeout(c.timer);
  const p = c.peer; c.peer = null; c.log = null; c.fr = false;
  if (p) { p.peer = null; p.log = null; p.fr = false; send(p, { t: 'ended' }); }
}

const allow = c => { const n = Date.now(); c.hits = (c.hits || []).filter(t => n - t < 5000); if (c.hits.length >= 10) return false; c.hits.push(n); return true; };
const clean = (s, n) => String(s || '').slice(0, n);

wss.on('connection', (ws, req) => {
  ws.alive = true; ws.cc = 'XX'; ws.ih = ihash(req);
  if (isBanned(ws.ih)) { send(ws, { t: 'error', m: 'Access suspended for breaking the rules.' }); return ws.close(); }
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
        ws.tags = Array.isArray(m.tags) ? m.tags.slice(0, 3).map(t => String(t).slice(0, 12)) : [];
        pool.add(ws); send(ws, { t: 'searching' }); match(); break;
      case 'create': {
        detach(ws);
        const code = genCode();
        ws.room = code; rooms.set(code, ws);
        ws.timer = setTimeout(() => { if (ws.room === code) { rooms.delete(code); ws.room = null; send(ws, { t: 'error', m: 'That code expired. Create a new one.' }); } }, 15 * 60 * 1000);
        send(ws, { t: 'code', code }); break;
      }
      case 'join': {
        detach(ws);
        const code = String(m.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const host = rooms.get(code);
        if (!host && (pairCodes.get(code) || 0) > Date.now()) {
          ws.room = code; rooms.set(code, ws);
          ws.timer = setTimeout(() => { if (ws.room === code) { rooms.delete(code); ws.room = null; send(ws, { t: 'error', m: 'Nobody joined in time. Try again.' }); } }, 15 * 60 * 1000);
          send(ws, { t: 'code', code, wait: true }); break;
        }
        if (!host || host === ws || host.readyState !== 1) { send(ws, { t: 'error', m: 'Code not found or already used.' }); break; }
        rooms.delete(code); clearTimeout(host.timer); host.room = null; pair(host, ws, 'private'); break;
      }
      case 'msg': {
        if (!ws.peer) break;
        if (!allow(ws)) { send(ws, { t: 'slow' }); break; }
        const text = clean(m.text, 1000).trim(); if (!text) break;
        const why = bad(text); if (why) { send(ws, { t: 'blocked', id: clean(m.id, 24), why }); break; }
        const id = clean(m.id, 24), reply = m.reply && m.reply.id ? { id: clean(m.reply.id, 24), text: clean(m.reply.text, 80) } : null;
        ws.log.push({ from: ws.tag, text, at: Date.now() }); if (ws.log.length > 60) ws.log.shift();
        send(ws.peer, { t: 'msg', id, text, reply }); break;
      }
      case 'react': if (ws.peer && EMOJI.has(m.emoji)) send(ws.peer, { t: 'react', id: clean(m.id, 24), emoji: m.emoji }); break;
      case 'voice': {
        if (!ws.peer || typeof m.data !== 'string' || m.data.length > 200000) break;
        if (!allow(ws)) { send(ws, { t: 'slow' }); break; }
        const fx = ['none', 'chipmunk', 'deep', 'robot', 'echo'].includes(m.fx) ? m.fx : 'none';
        send(ws.peer, { t: 'voice', id: clean(m.id, 24), data: m.data, mime: clean(m.mime, 40), fx, dur: Math.min(45, Number(m.dur) || 0) }); break;
      }
      case 'seen': send(ws.peer, { t: 'seen', id: clean(m.id, 24) }); break;
      case 'del': send(ws.peer, { t: 'del', id: clean(m.id, 24) }); break;
      case 'timer': if ([0, 15, 60].includes(m.sec)) send(ws.peer, { t: 'timer', sec: m.sec }); break;
      case 'friend': {
        if (!ws.peer) break;
        ws.fr = true;
        if (ws.peer.fr) { send(ws, { t: 'friend', code: ws.pc }); send(ws.peer, { t: 'friend', code: ws.pc }); }
        else { send(ws, { t: 'friendwait' }); send(ws.peer, { t: 'friendask' }); }
        break;
      }
      case 'g': { const d = m.d || {}; if (ws.peer && ['invite', 'accept', 'decline', 'move', 'quit'].includes(d.a)) send(ws.peer, { t: 'g', d: { a: d.a, i: Number.isInteger(d.i) && d.i >= 0 && d.i < 9 ? d.i : 0 } }); break; }
      case 'typing': send(ws.peer, { t: 'typing' }); break;
      case 'report': {
        if (!ws.peer) break;
        const bh = ws.peer.ih;
        fs.appendFile(REPORTS, JSON.stringify({ at: new Date().toISOString(), reporter: ws.tag, reported: bh, messages: ws.log }) + '\n', () => {});
        const n = (repCount.get(bh) || 0) + 1; repCount.set(bh, n);
        if (n >= 3 && bans[bh] === undefined) { bans[bh] = Date.now() + 864e5; saveBans(); const bp = ws.peer; setTimeout(() => { try { bp.close(); } catch {} }, 50); }
        send(ws, { t: 'reported' }); detach(ws); break;
      }
      case 'leave': detach(ws); break;
    }
  });
  ws.on('close', () => { detach(ws); broadcastOnline(); });
  ws.on('error', () => {});
});

setInterval(match, 1500);
setInterval(() => { const n = Date.now(); pairCodes.forEach((v, k) => { if (v < n) pairCodes.delete(k); }); }, 600000);
setInterval(() => wss.clients.forEach(c => { if (!c.alive) return c.terminate(); c.alive = false; c.ping(); }), 30000);
server.listen(process.env.PORT || 3000, () => console.log('Privo running'));
