// Privo statistics and admin dashboard. Keeps only anonymous counters, never chat text or raw IPs.
const fs = require('fs'), path = require('path');
const FILE = path.join(__dirname, 'stats.json');
let pool = null;
if (process.env.DATABASE_URL) {
  try { const { Pool } = require('pg'); pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === 'off' ? false : { rejectUnauthorized: false }, max: 2 }); pool.on('error', () => {}); }
  catch (e) { console.log('pg unavailable:', e.message); }
}
const D = { hours: {}, words: {}, uniq: {}, reports: [], bans: {}, feedback: [] };
const dirty = new Set();
const hk = () => new Date().toISOString().slice(0, 13), dk = () => new Date().toISOString().slice(0, 10);

async function load() {
  try {
    if (pool) {
      await pool.query('create table if not exists kv(k text primary key, v jsonb not null)');
      for (const { k, v } of (await pool.query('select k, v from kv')).rows) {
        const id = k.slice(k.indexOf(':') + 1);
        if (k.startsWith('hours:')) D.hours[id] = v; else if (k.startsWith('words:')) D.words[id] = v;
        else if (k.startsWith('uniq:')) D.uniq[id] = new Set(v); else if (k === 'reports') D.reports = v; else if (k === 'feedback') D.feedback = v; else if (k === 'bans') D.bans = v;
      }
      console.log('stats: loaded from Postgres');
    } else if (fs.existsSync(FILE)) {
      const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      D.hours = j.hours || {}; D.words = j.words || {}; D.reports = j.reports || []; D.bans = j.bans || {}; D.feedback = j.feedback || [];
      for (const [d, a] of Object.entries(j.uniq || {})) D.uniq[d] = new Set(a);
    }
  } catch (e) { console.log('stats load error:', e.message); }
}
const valueOf = k => k.startsWith('hours:') ? D.hours[k.slice(6)] : k.startsWith('words:') ? D.words[k.slice(6)] : k.startsWith('uniq:') ? [...(D.uniq[k.slice(5)] || [])] : k === 'reports' ? D.reports : k === 'feedback' ? D.feedback : D.bans;
async function flush() {
  if (!dirty.size) return;
  if (pool) {
    const keys = [...dirty]; dirty.clear();
    for (const k of keys) { try { await pool.query('insert into kv(k, v) values($1, $2) on conflict(k) do update set v = excluded.v', [k, JSON.stringify(valueOf(k))]); } catch { dirty.add(k); } }
  } else {
    dirty.clear();
    const uniq = {}; for (const [d, s] of Object.entries(D.uniq)) uniq[d] = [...s];
    fs.writeFileSync(FILE, JSON.stringify({ hours: D.hours, words: D.words, uniq, reports: D.reports, bans: D.bans, feedback: D.feedback }));
  }
}

function inc(key, n = 1) { const k = hk(), b = D.hours[k] || (D.hours[k] = {}); b[key] = (b[key] || 0) + n; dirty.add('hours:' + k); }
function peak(n) { const k = hk(), b = D.hours[k] || (D.hours[k] = {}); if (n > (b.peak || 0)) { b.peak = n; dirty.add('hours:' + k); } }
function uniq(h) { const d = dk(), s = D.uniq[d] || (D.uniq[d] = new Set()); if (s.size < 50000 && !s.has(h)) { s.add(h); dirty.add('uniq:' + d); } }
const STOP = new Set('the and you are for that this with have not but was what your from they will can just all out get has had how its our who why any too yes now one too then them than were when where also been into more some about would there their like আমি তুমি কি কী না হ্যাঁ আর এই সে তো যে কে'.split(' '));
function words(text) {
  const d = dk(), w = D.words[d] || (D.words[d] = {});
  for (const x of (String(text).toLowerCase().match(/[\p{L}\p{M}]{3,20}/gu) || []).slice(0, 30)) if (!STOP.has(x)) w[x] = (w[x] || 0) + 1;
  const ks = Object.keys(w);
  if (ks.length > 900) { const keep = Object.entries(w).sort((a, b) => b[1] - a[1]).slice(0, 450); D.words[d] = Object.fromEntries(keep); }
  dirty.add('words:' + d);
}
function addReport(r) { D.reports.push(r); if (D.reports.length > 200) D.reports.shift(); dirty.add('reports'); }
function addFeedback(f) { D.feedback.push(f); if (D.feedback.length > 200) D.feedback.shift(); dirty.add('feedback'); }
function isBanned(h) { const e = D.bans[h]; if (e === undefined) return false; if (e !== 0 && e < Date.now()) { delete D.bans[h]; dirty.add('bans'); return false; } return true; }
function ban(h, until) { D.bans[h] = until; dirty.add('bans'); }
function unban(h) { delete D.bans[h]; dirty.add('bans'); }

const RANGES = [[1, '1 day'], [3, '3 days'], [7, '7 days'], [30, '1 month'], [90, '3 months'], [180, '6 months'], [365, '1 year']];
function agg(days) {
  const cut = new Date(Date.now() - days * 864e5).toISOString().slice(0, 13), cd = cut.slice(0, 10);
  const t = {}, hod = Array.from({ length: 24 }, () => ({ c: 0, m: 0 })), series = {}; let pk = 0, pkAt = '';
  for (const k of Object.keys(D.hours).sort()) {
    if (k < cut) continue;
    const b = D.hours[k];
    for (const [f, v] of Object.entries(b)) { if (f === 'peak') { if (v > pk) { pk = v; pkAt = k; } } else t[f] = (t[f] || 0) + v; }
    const h = (+k.slice(11) + 6) % 24; hod[h].c += b.conn || 0; hod[h].m += b.msgs || 0;
    const s = series[k.slice(0, 10)] || (series[k.slice(0, 10)] = { c: 0, m: 0 }); s.c += b.conn || 0; s.m += b.msgs || 0;
  }
  const w = {}, u = new Set();
  for (const d of Object.keys(D.words)) if (d >= cd) for (const [x, n] of Object.entries(D.words[d])) w[x] = (w[x] || 0) + n;
  for (const d of Object.keys(D.uniq)) if (d >= cd) D.uniq[d].forEach(x => u.add(x));
  return { t, hod, series, pk, pkAt, words: w, uniq: u.size };
}
const sumP = (t, p) => Object.entries(t).filter(([k]) => k.startsWith(p)).reduce((s, [, v]) => s + v, 0);
function summary(a) {
  const t = a.t;
  return { peak_concurrent: a.pk, connections: t.conn || 0, unique_visitors: a.uniq, chats_started: (t.matches || 0) + (t.private || 0), random_chats: t.matches || 0, private_rooms: t.private || 0,
    messages: t.msgs || 0, voice_messages: t.voice || 0, reactions: t.react || 0, avg_chat_length_sec: t.chats ? Math.round(t.secs / t.chats) : 0,
    reports: t.reports || 0, blocked_messages: sumP(t, 'blk.'), friends_made: t.friends || 0, blocks: t.blocks || 0, women_friendly_sessions: t.wf || 0, games_started: t.games || 0 };
}

const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = n => Number(n || 0).toLocaleString('en-US');
const top = (t, p, n = 10) => Object.entries(t).filter(([k]) => k.startsWith(p)).map(([k, v]) => [k.slice(p.length), v]).sort((a, b) => b[1] - a[1]).slice(0, n);
const bars = (rows, fmt) => { const mx = Math.max(1, ...rows.map(r => r[1])); return rows.map(([k, v]) => `<div class=r><span>${esc(k)}</span><div class=b><i style="width:${v / mx * 100}%"></i></div><b>${fmt ? fmt(v) : num(v)}</b></div>`).join('') || '<p class=m>No data yet.</p>'; };
const hl = h => (h % 12 || 12) + (h < 12 ? ' AM' : ' PM');
const dur = s => s >= 60 ? Math.floor(s / 60) + 'm ' + Math.round(s % 60) + 's' : Math.round(s) + 's';
const GL = { m: 'Male', f: 'Female', o: 'Other', any: 'Anyone' };

function admin(req, res, url, live) {
  const key = process.env.ADMIN_KEY, q = new URL(req.url, 'http://x').searchParams;
  if (!key || q.get('key') !== key) { res.writeHead(404); return res.end('Not found'); }
  const k = encodeURIComponent(key), h = q.get('h') || '', okh = /^[a-f0-9]{12}$/.test(h);
  const back = r => { res.writeHead(302, { Location: '/admin?key=' + k + (r ? '&range=' + r : '') }); res.end(); };
  if (url === '/admin/ban' && okh) { const d = Number(q.get('days')); ban(h, d ? Date.now() + d * 864e5 : 0); return back(); }
  if (url === '/admin/unban' && okh) { unban(h); return back(); }
  const all = RANGES.map(([d, l]) => ({ d, l, a: agg(d) }));
  if (url === '/admin/export.json') {
    const out = { generated_at: new Date().toISOString(), note: 'Hours are UTC. Counters: conn, msgs, voice, matches, private, g.<gender>, w.<wanted>, cc.<country>, tag.<tag>, blk.<reason>, fx.<effect>, tier0-2, met, asked, reports, friends, games, peak.', summary: Object.fromEntries(all.map(x => [x.l, summary(x.a)])), hourly: D.hours, daily_top_words: D.words, daily_unique_visitors: Object.fromEntries(Object.entries(D.uniq).map(([d, s]) => [d, s.size])), reports: D.reports, feedback: D.feedback, bans: D.bans };
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="privo-data.json"' }); return res.end(JSON.stringify(out, null, 1));
  }
  if (url === '/admin/export.csv') {
    const cols = ['conn', 'peak', 'matches', 'private', 'msgs', 'voice', 'react', 'reports', 'friends', 'games', 'g.m', 'g.f', 'g.o', 'w.m', 'w.f', 'w.any', 'tier0', 'tier1', 'tier2', 'asked', 'met'];
    const rows = Object.keys(D.hours).sort().map(x => [x + ':00Z', ...cols.map(c => D.hours[x][c] || 0)].join(','));
    res.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="privo-hourly.csv"' }); return res.end(['hour_utc,' + cols.join(','), ...rows].join('\n'));
  }
  const rg = Number(q.get('range')) || 7, sel = all.find(x => x.d === rg) || all[2], a = sel.a, t = a.t, S = summary(a);
  const pill = all.map(x => `<a class="p${x.d === sel.d ? ' on' : ''}" href="/admin?key=${k}&range=${x.d}">${x.l}</a>`).join('');
  const metrics = [['Peak users at once', 'peak_concurrent'], ['Connections', 'connections'], ['Unique visitors', 'unique_visitors'], ['Chats started', 'chats_started'], ['Messages', 'messages'], ['Voice messages', 'voice_messages'], ['Reactions', 'reactions'], ['Avg chat length', 'avg_chat_length_sec', dur], ['Reports', 'reports'], ['Blocked messages', 'blocked_messages'], ['Friends made', 'friends_made'], ['Blocks', 'blocks'], ['Women-friendly sessions', 'women_friendly_sessions'], ['Games started', 'games_started']];
  const table = `<div class=sc><table><tr><th></th>${all.map(x => `<th>${x.l}</th>`).join('')}</tr>${metrics.map(([n, f, fm]) => `<tr><td>${n}</td>${all.map(x => `<td>${(fm || num)(summary(x.a)[f])}</td>`).join('')}</tr>`).join('')}</table></div>`;
  const busy = a.hod.map((x, i) => [hl(i), x.c]).sort((x, y) => y[1] - x[1]).slice(0, 3).filter(x => x[1]);
  const hourBars = a.hod.map((x, i) => [hl(i), x.c]);
  let days = Object.keys(a.series).sort(), rows = days.map(d => [d, a.series[d].m]);
  if (rg > 90) { const g = []; for (let i = 0; i < rows.length; i += 7) { const c = rows.slice(i, i + 7); g.push(['Week of ' + c[0][0], c.reduce((s, r) => s + r[1], 0)]); } rows = g; }
  const gender = top(t, 'g.', 4).map(([x, n]) => [GL[x] || x, n]), wants = top(t, 'w.', 4).map(([x, n]) => [GL[x] || x, n]);
  const gTot = gender.reduce((s, r) => s + r[1], 0) || 1;
  const wordsTop = Object.entries(a.words).sort((x, y) => y[1] - x[1]).slice(0, 40);
  const reps = [...D.reports].reverse().slice(0, 30);
  const lk = x => [1, 7, 0].map(d => `<a href="/admin/ban?key=${k}&h=${x}&days=${d}&range=${sel.d}">${d ? 'Ban ' + d + 'd' : 'Ban forever'}</a>`).join(' · ');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>Privo admin</title><style>
body{font:15px system-ui;max-width:860px;margin:18px auto;padding:0 14px;background:#0b0d1c;color:#eee}a{color:#ffc766}h2{margin:6px 0}h3{margin:26px 0 8px}
.c{background:#161a33;border-radius:14px;padding:12px;margin:10px 0}.m{font-size:13px;opacity:.8}.p{display:inline-block;margin:3px 4px 3px 0;padding:6px 12px;border-radius:99px;background:#161a33;text-decoration:none;color:#eee}.p.on{background:#4f6bff}
.sc{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:13px}td,th{padding:6px 8px;border-bottom:1px solid #26305c;text-align:right;white-space:nowrap}td:first-child,th:first-child{text-align:left}
.r{display:flex;align-items:center;gap:8px;margin:3px 0;font-size:13px}.r span{width:130px;flex:none;overflow:hidden;text-overflow:ellipsis}.r .b{flex:1;background:#232a55;border-radius:6px;height:12px}.r .b i{display:block;height:12px;border-radius:6px;background:linear-gradient(90deg,#4f6bff,#ff5c93)}.r b{width:60px;text-align:right;flex:none}
.w{display:inline-block;margin:3px;padding:3px 10px;border-radius:99px;background:#232a55;font-size:13px}.g2{display:grid;grid-template-columns:1fr 1fr;gap:12px}@media(max-width:640px){.g2{grid-template-columns:1fr}}code{background:#232a55;padding:1px 5px;border-radius:5px}</style>
<h2>Privo admin</h2>
<div class=c>Online now: <b>${live.online}</b> · Active chats: <b>${live.chats}</b> · Waiting: <b>${live.waiting}</b> · Bans: <b>${Object.keys(D.bans).length}</b> · Storage: <b>${pool ? 'Postgres (permanent)' : 'local file (resets on redeploy)'}</b></div>
<p><a href="/admin/export.json?key=${k}">⬇ Download all data (JSON)</a> · <a href="/admin/export.csv?key=${k}">⬇ Hourly data (CSV for Excel)</a></p>
<h3>All time ranges</h3>${table}
<h3>Details: ${sel.l}</h3><div>${pill}</div>
<div class=c>Busiest times (Bangladesh time): ${busy.map(x => `<b>${x[0]}</b> (${num(x[1])} connections)`).join(' · ') || 'no data yet'}${a.pkAt ? `<br>Highest concurrent users: <b>${a.pk}</b> around ${esc(a.pkAt.replace('T', ' '))}:00 UTC` : ''}</div>
<div class=g2><div class=c><b>Users by gender</b>${bars(gender, v => num(v) + ' (' + Math.round(100 * v / gTot) + '%)')}</div><div class=c><b>Region choice</b>${bars(top(t, 'sc.', 4).map(([x, n]) => [x === 'bd' ? 'Bangladesh only' : 'Worldwide', n]))}</div></div>
<div class=g2><div class=c><b>Match type</b>${bars([['Same country', t.tier0 || 0], ['Nearby country', t.tier1 || 0], ['Other country', t.tier2 || 0], ['Private / friend rooms', t.private || 0]])}</div><div class=c><b>Top countries</b>${bars(top(t, 'cc.'))}</div></div>
<div class=c><b>Activity by hour (Bangladesh time)</b>${bars(hourBars)}</div>
<div class=c><b>Messages ${rg > 90 ? 'per week' : 'per day'}</b>${bars(rows.slice(-60))}</div>
<div class=g2><div class=c><b>Popular interests</b>${bars(top(t, 'tag.'))}</div><div class=c><b>Voice effects used</b>${bars(top(t, 'fx.'))}</div></div>
<div class=g2><div class=c><b>Blocked by filter</b>${bars(top(t, 'blk.'))}</div><div class=c><b>Games started</b>${bars(top(t, 'game.'))}</div></div>
<div class=c><b>Most used words</b> <span class=m>(anonymous counts, no sentences or users)</span><br>${wordsTop.map(([x, n]) => `<span class=w>${esc(x)} <b>${num(n)}</b></span>`).join('') || '<span class=m>No data yet.</span>'}</div>
<h3>Recent reports</h3>${reps.map(r => `<div class=c><b>${esc(r.at)}</b><br>Reported user: <code>${esc(r.reported || '?')}</code> ${r.reported ? '· ' + lk(esc(r.reported)) : ''}${(r.messages || []).map(m => `<div class=m><b>${esc(m.from)}</b>: ${esc(m.text)}</div>`).join('')}</div>`).join('') || '<div class=c>No reports yet.</div>'}
<h3>Feedback</h3>${[...D.feedback].reverse().slice(0, 40).map(f => `<div class=c><b>${esc(f.kind)}</b> · <span class=m>${esc(f.at)}</span><br>${esc(f.text)}</div>`).join('') || '<div class=c>No feedback yet.</div>'}
<h3>Bans</h3>${Object.entries(D.bans).map(([x, e]) => `<div class=c><code>${esc(x)}</code> · ${e ? 'until ' + new Date(e).toISOString() : 'permanent'} · <a href="/admin/unban?key=${k}&h=${esc(x)}&range=${sel.d}">Unban</a></div>`).join('') || '<div class=c>None.</div>'}`);
}
module.exports = { load, flush, inc, peak, uniq, words, addReport, addFeedback, isBanned, ban, unban, admin };
