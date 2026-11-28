'use strict';
// ONO LOM: the public site, and the case work behind one password.
// Visitors sign in with SITE_PASSWORD and see the cases. Johanna signs in with OWNER_PASSWORD
// and also sees who has opened which case.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const store = require('./store');

const PORT = Number(process.env.PORT || 8080);
const SECRET = process.env.SESSION_SECRET || (console.warn('[warn] SESSION_SECRET not set; sessions reset on restart'), crypto.randomBytes(32).toString('hex'));
const APP_URL = process.env.APP_URL || `http://localhost:${PORT}`;
const SECURE = APP_URL.startsWith('https://');
const CANONICAL = SECURE ? new URL(APP_URL).host : ''; // other hosts (www, the cleverapps domain) redirect here
const PUB = path.join(__dirname, 'public');
const SESSION_DAYS = 30;
const clean = v => String(v || '').trim().replace(/^["']+|["']+$/g, '').trim();
const PW = { owner: clean(process.env.OWNER_PASSWORD), visitor: clean(process.env.SITE_PASSWORD) };
if (!PW.owner || !PW.visitor) console.warn('[warn] OWNER_PASSWORD and SITE_PASSWORD must both be set for sign-in');

// ---------- helpers ----------
const hmac = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
// a short fingerprint of each password goes in the session, so changing a password signs everyone with it out
const pwv = role => PW[role] ? hmac('pw:' + role + ':' + PW[role]).slice(0, 12) : 'none';
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
const ID_RE = /^[A-Za-z0-9_\-.:@+]{1,120}$/;
const COLS = new Set(['views']);
let dbReady = false; // sign-in and the view log wait for the database; the public site does not

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', c => { n += c.length; if (n > limit) { reject(new Error('too_large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (_) { reject(new Error('bad_json')); } });
    req.on('error', reject);
  });
}
function cookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return out;
}
function sessionCookie(uid, role) {
  const payload = Buffer.from(JSON.stringify({ uid, pv: pwv(role), exp: Date.now() + SESSION_DAYS * 864e5 })).toString('base64url');
  return `onolom=${payload}.${hmac(payload)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${SECURE ? '; Secure' : ''}`;
}
async function currentUser(req) {
  const c = cookies(req).onolom; if (!c || !dbReady) return null;
  const [payload, sig] = c.split('.');
  if (!payload || !sig) return null;
  const good = hmac(payload);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  let s; try { s = JSON.parse(Buffer.from(payload, 'base64url').toString()); } catch (_) { return null; }
  if (!s.uid || s.exp < Date.now()) return null;
  const p = await store.personById(s.uid);
  if (!p || !p.active) return null;
  if (s.pv !== pwv(p.admin ? 'owner' : 'visitor')) return null; // password changed since sign-in
  return p;
}

// simple in-memory rate limit
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now(); const h = (hits.get(key) || []).filter(t => now - t < windowMs);
  h.push(now); hits.set(key, h); return h.length > max;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some(t => now - t < 36e5)) hits.delete(k); }, 6e5).unref();

// ---------- content: the cases only go to people who are signed in ----------
let CONTENT = null;
function content(signedIn) {
  if (!CONTENT) CONTENT = JSON.parse(fs.readFileSync(path.join(PUB, 'content.json'), 'utf8'));
  if (signedIn) return CONTENT;
  const c = { ...CONTENT, cases: [] };
  delete c.portfolio;
  if (c.casesIntro) { c.casesIntro = { ...c.casesIntro }; delete c.casesIntro.unlocked; }
  return c;
}

// ---------- static files ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };
function serveFile(res, rel, priv) {
  const file = path.normalize(path.join(PUB, rel));
  if (!file.startsWith(PUB + path.sep)) { res.writeHead(404); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
    const cache = /\.(html|json|js|css)$/.test(rel) ? 'no-cache' : priv ? 'private, max-age=3600' : 'public, max-age=86400';
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': cache });
    res.end(buf);
  });
}

// ---------- API, the small data layer the page uses (see public/claude-shim.js) ----------
// views/<person id>: each visitor writes only their own log; only the owner reads them all.
async function api(req, res, url, p) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  if (req.method === 'GET' && parts[1] === 'me') return json(res, 200, { id: p.id, name: p.name, admin: p.admin });
  if (req.method === 'GET' && parts[1] === 'profiles') {
    const all = await store.listPeople(); const out = {};
    all.filter(x => p.admin || x.id === p.id).forEach(x => { out[x.id] = { id: x.id, name: x.name, guest: !x.admin }; });
    return json(res, 200, out);
  }
  if (req.method === 'GET' && parts[1] === 'state') {
    const cols = String(url.searchParams.get('cols') || '').split(',').filter(c => COLS.has(c));
    const out = {}; for (const c of cols) { const all = await store.list(c); out[c] = p.admin ? all : all.filter(d => d.id === p.id); }
    return json(res, 200, out);
  }
  if (parts[1] === 'd' && parts.length === 4) { // /api/d/:col/:id
    const [col, id] = [parts[2], decodeURIComponent(parts[3])];
    if (!COLS.has(col) || !ID_RE.test(id)) return json(res, 400, { error: 'invalid_argument' });
    const mine = id === p.id;
    if (req.method === 'GET') { if (!mine && !p.admin) return json(res, 403, { error: 'invalid_argument' }); const d = await store.get(col, id); return json(res, 200, d || { id, data: null }); }
    if (req.method === 'PUT' || req.method === 'PATCH') {
      if (!mine) return json(res, 403, { error: 'invalid_argument' });
      const body = await readBody(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { error: 'invalid_argument' });
      let data = body;
      if (req.method === 'PATCH') { const cur = await store.get(col, id); data = { ...(cur ? cur.data : {}), ...body }; }
      await store.set(col, id, data, p.id);
      return json(res, 200, { ok: true });
    }
  }
  return json(res, 404, { error: 'not_found' });
}

// ---------- sign-in ----------
async function auth(req, res, url) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (url.pathname === '/auth/password' && req.method === 'POST') {
    if (!dbReady) return json(res, 503, { error: 'Sign-in is starting up. Try again in a minute.' });
    const b = await readBody(req);
    if (limited('pw:' + ip, 10, 15 * 6e4)) return json(res, 429, { error: 'Too many attempts. Wait a few minutes and try again.' });
    const name = String(b.name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    const pw = String(b.password || '');
    if (name.length < 2) return json(res, 400, { error: 'Type your name.' });
    const eq = (a, c) => !!c && a.length === c.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(c));
    const role = eq(pw, PW.owner) ? 'owner' : eq(pw, PW.visitor) ? 'visitor' : null;
    if (!role) return json(res, 400, { error: 'That password is not right.' });
    const key = role + ':' + name.toLowerCase();
    const ex = await store.personByEmail(key);
    if (ex && !ex.active) return json(res, 403, { error: 'Access has been turned off.' });
    const p = ex || await store.upsertPerson({ id: crypto.randomUUID(), email: key, name, role: role === 'owner' ? 'team' : 'client', admin: role === 'owner' });
    res.setHeader('set-cookie', sessionCookie(p.id, role));
    return json(res, 200, { ok: true });
  }
  if (url.pathname === '/auth/logout') {
    res.writeHead(302, { 'set-cookie': `onolom=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${SECURE ? '; Secure' : ''}`, location: '/' });
    return res.end();
  }
  return json(res, 404, { error: 'not_found' });
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'same-origin');
  res.setHeader('x-frame-options', 'DENY');
  if (SECURE) res.setHeader('strict-transport-security', 'max-age=31536000');
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/health') return json(res, 200, { ok: true, db: dbReady });
    // one address for everyone: www.onolom.com and the cleverapps domain go to APP_URL
    if (CANONICAL && req.headers.host && req.headers.host !== CANONICAL && req.method === 'GET') {
      res.writeHead(301, { location: APP_URL.replace(/\/$/, '') + url.pathname + url.search }); return res.end();
    }
    if (url.pathname.startsWith('/auth/')) return await auth(req, res, url);
    const p = await currentUser(req);
    if (url.pathname.startsWith('/api/')) return p ? await api(req, res, url, p) : json(res, 401, { error: 'signed_out' });
    if (url.pathname === '/content.json') { res.setHeader('vary', 'cookie'); return json(res, 200, content(!!p)); }
    if (url.pathname.startsWith('/img/cases/') && !p) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
    if (url.pathname === '/') return serveFile(res, '/index.html');
    if (url.pathname === '/login.html' && p) { res.writeHead(302, { location: '/#portfolio' }); return res.end(); }
    return serveFile(res, url.pathname, url.pathname.startsWith('/img/cases/'));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, e.message === 'too_large' ? 413 : e.message === 'bad_json' ? 400 : 500, { error: 'server_error' });
  }
});

// listen straight away, so the public site works even while the database is still starting
server.listen(PORT, () => console.log(`ONO LOM on ${APP_URL} (port ${PORT})`));
(async function connectStore(attempt = 1) {
  try { await store.init(); dbReady = true; console.log('[store] database ready'); }
  catch (e) {
    console.error(`[store] database not reachable (attempt ${attempt}): ${e.code || e.message}. Retrying in 15 s.`);
    setTimeout(() => connectStore(attempt + 1), 15000);
  }
})();
