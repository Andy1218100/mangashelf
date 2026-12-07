'use strict';
// Servidor HTTP(S) sin dependencias: API JSON con usuarios y roles, proxy de imágenes e interfaz web.
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { db, save, flush } = require('./db');
const auth = require('./auth');
const sources = require('./sources');
const lib = require('./library');
const tracker = require('./tracker');
const downloads = require('./downloads');
const proxy = require('./proxy');

const PORT = Number(process.env.PORT) || 4580;
const HOST = process.env.HOST || '127.0.0.1';
// Pon TRUST_PROXY=1 solo si hay delante un proxy inverso (Caddy, nginx, Cloudflare Tunnel…).
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const TLS = process.env.HTTPS_CERT && process.env.HTTPS_KEY
  ? { cert: fs.readFileSync(process.env.HTTPS_CERT), key: fs.readFileSync(process.env.HTTPS_KEY) }
  : null;
const PUBLIC = path.join(__dirname, '..', 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.ico': 'image/x-icon',
};
const mimeOf = (name) => MIME[path.extname(name).toLowerCase()] || 'application/octet-stream';

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

const httpError = auth.httpError;
const clientIp = (req) => (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '';
const isSecure = (req) => !!TLS || (TRUST_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https');

// ---- Router ----
// role: 'public' (sin sesión), 'user' (cualquier usuario), 'admin'.
const routes = [];
const on = (method, pattern, role, handler) => routes.push({ method, parts: pattern.split('/').filter(Boolean), role, handler });

function match(method, pathname) {
  const segs = pathname.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  for (const r of routes) {
    if (r.method !== method || r.parts.length !== segs.length) continue;
    const params = {};
    if (r.parts.every((p, i) => (p[0] === ':' ? ((params[p.slice(1)] = segs[i]), true) : p === segs[i]))) return { ...r, params };
  }
  return null;
}

function send(res, code, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...extra });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1e6) { reject(httpError(413, 'Cuerpo demasiado grande')); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(httpError(400, 'JSON inválido')); }
    });
    req.on('error', reject);
  });
}

function sendFile(res, file, cacheSecs = 0) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, { error: 'No encontrado' });
    res.writeHead(200, {
      ...SECURITY_HEADERS, 'Content-Type': mimeOf(file), 'Content-Length': st.size,
      'Cache-Control': cacheSecs ? `private, max-age=${cacheSecs}` : 'no-cache',
    });
    fs.createReadStream(file).pipe(res);
  });
}

const need = (v, name) => {
  if (v === undefined || v === null || v === '') throw httpError(400, `Falta "${name}"`);
  return v;
};

// Protección CSRF: las peticiones que cambian algo deben llevar la cabecera propia de la app
// (un navegador no la envía desde otra web sin CORS) y, si hay Origin, debe coincidir con el host.
function checkCsrf(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return;
  if (req.headers['x-requested-with'] !== 'MangaShelf') throw httpError(403, 'Petición rechazada (CSRF)');
  const origin = req.headers.origin;
  if (origin) {
    const host = (TRUST_PROXY && req.headers['x-forwarded-host']) || req.headers.host;
    let ok = false;
    try { ok = new URL(origin).host === host; } catch { /* origen no válido */ }
    if (!ok) throw httpError(403, 'Origen no permitido');
  }
}

// ============ Autenticación ============
on('GET', '/api/auth/state', 'public', ({ session }) => ({
  setupRequired: auth.userCount() === 0,
  user: session ? auth.publicUser(session.user) : null,
}));

on('POST', '/api/auth/setup', 'public', ({ body, req, res }) => {
  auth.setup(body);
  const { token, user } = auth.login(body, { ip: clientIp(req), ua: req.headers['user-agent'] });
  res.setHeader('Set-Cookie', auth.cookieHeader(token, isSecure(req)));
  console.log(`Administrador "${user.username}" creado.`);
  return { user: auth.publicUser(user) };
});

on('POST', '/api/auth/login', 'public', ({ body, req, res }) => {
  const { token, user } = auth.login(body, { ip: clientIp(req), ua: req.headers['user-agent'] });
  res.setHeader('Set-Cookie', auth.cookieHeader(token, isSecure(req)));
  return { user: auth.publicUser(user) };
});

on('POST', '/api/auth/logout', 'public', ({ token, req, res }) => {
  auth.logout(token);
  res.setHeader('Set-Cookie', auth.cookieHeader('', isSecure(req)));
  return { ok: true };
});

// ============ Mi cuenta ============
on('GET', '/api/me', 'user', ({ user }) => auth.publicUser(user));
on('PUT', '/api/me/prefs', 'user', ({ user, body }) => auth.setPrefs(user, body));
on('PUT', '/api/me/password', 'user', ({ user, body, token }) => {
  auth.changeOwnPassword(user, body.current, body.password, token);
  return { ok: true };
});
on('GET', '/api/me/sessions', 'user', ({ user, session }) => Object.entries(db.sessions)
  .filter(([, s]) => s.userId === user.id)
  .map(([id, s]) => ({ current: id === session.id, createdAt: s.createdAt, lastSeen: new Date(s.lastSeen).toISOString(), ip: s.ip, ua: s.ua })));

// ============ Fuentes y exploración ============
on('GET', '/api/sources', 'user', () => sources.sources.map(({ id, name, description, features }) => ({ id, name, description, features })));

on('GET', '/api/sources/:sid/browse', 'user', ({ params, query }) => sources.get(params.sid).browse({
  kind: query.get('kind') || 'popular', type: query.get('type') || '', page: Number(query.get('page')) || 0, feed: query.get('feed') || '',
}));

on('GET', '/api/sources/:sid/search', 'user', ({ params, query }) =>
  sources.get(params.sid).search(need(query.get('q'), 'q'), { type: query.get('type') || '', page: Number(query.get('page')) || 0 }));

on('GET', '/api/manga/:sid/:mid', 'user', async ({ user, params, query }) => {
  const d = await lib.getMangaDetail(user.id, params.sid, params.mid, { fresh: query.get('fresh') === '1' });
  return { ...d, sourceName: lib.sourceName(params.sid), tracker: db.tracker[d.key] || null, summary: d.inLibrary ? lib.summary(user.id, d.key) : null };
});

on('GET', '/api/compare/:sid/:mid', 'user', async ({ params }) => {
  const src = sources.get(params.sid);
  if (!src.compareLanguages) throw httpError(400, 'Esta fuente no permite comparar idiomas');
  return src.compareLanguages(params.mid);
});

on('GET', '/api/pages/:sid/:mid/:cid', 'user', async ({ params }) => {
  const key = lib.keyOf(params.sid, params.mid);
  const offline = downloads.localPages(key, params.cid);
  if (offline) return { pages: offline, offline: true };
  return { pages: await sources.get(params.sid).getPages(params.mid, params.cid), offline: false };
});

// ============ Biblioteca y progreso (por usuario) ============
on('GET', '/api/library', 'user', ({ user }) => lib.libraryOf(user.id).map((k) => lib.summary(user.id, k))
  .sort((a, b) => String(b.lastReadAt || b.addedAt).localeCompare(String(a.lastReadAt || a.addedAt))));

on('POST', '/api/library', 'user', async ({ user, body }) => {
  const key = await lib.add(user.id, need(body.sourceId, 'sourceId'), need(body.mangaId, 'mangaId'));
  if (!db.tracker[key] && db.manga[key].muId === null) tracker.refreshMU(key).catch((e) => console.warn('MangaUpdates:', e.message));
  return lib.summary(user.id, key);
});

on('DELETE', '/api/library/:key', 'user', ({ user, params }) => { lib.remove(user.id, params.key); return { ok: true }; });

on('POST', '/api/library/:key/refresh', 'user', async ({ user, params }) => {
  if (!lib.inLibrary(user.id, params.key)) throw httpError(404, 'No está en tu biblioteca');
  return { added: (await lib.refreshChapters(params.key)).length };
});

on('POST', '/api/progress', 'user', ({ user, body }) => {
  const key = lib.keyOf(need(body.sourceId, 'sourceId'), need(body.mangaId, 'mangaId'));
  return { saved: lib.setProgress(user.id, key, need(body.chapterId, 'chapterId'), body) };
});

on('POST', '/api/library/:key/mark', 'user', ({ user, params, body }) => {
  lib.markMany(user.id, params.key, body.chapterIds || null, !!body.read);
  return { ok: true };
});

// ============ Actualizaciones ============
on('GET', '/api/updates', 'user', ({ user, query }) => {
  const limit = Math.min(Number(query.get('limit')) || 200, 1000);
  const mine = db.libraries[user.id] || {};
  const out = [];
  for (const u of db.updates) {
    const entry = mine[u.key];
    if (!entry || u.foundAt < entry.addedAt) continue;
    out.push({ ...u, read: !!db.progress[user.id]?.[u.key]?.[u.chapterId]?.read });
    if (out.length >= limit) break;
  }
  return out;
});
on('POST', '/api/updates/check', 'user', () => tracker.checkAll());
on('GET', '/api/updates/status', 'user', () => tracker.status);

// ============ Tracker ============
const ownKey = (user, key) => { if (!lib.inLibrary(user.id, key)) throw httpError(404, 'No está en tu biblioteca'); return key; };
on('GET', '/api/tracker', 'user', ({ user }) => tracker.rows(user.id));
on('POST', '/api/tracker/:key/refresh', 'user', ({ user, params }) => tracker.refreshMU(ownKey(user, params.key)));
on('GET', '/api/mu/search', 'user', ({ query }) => tracker.muSearch(need(query.get('q'), 'q')));
on('POST', '/api/tracker/:key/link', 'user', async ({ user, params, body }) => {
  tracker.link(ownKey(user, params.key), body.muId || null, body.muTitle);
  return body.muId ? tracker.refreshMU(params.key) : { ok: true };
});

// ============ Descargas (admin) ============
on('GET', '/api/downloads', 'admin', () => db.downloads);
on('POST', '/api/downloads', 'admin', ({ body }) => ({ queued: downloads.enqueue(need(body.key, 'key'), need(body.chapterIds, 'chapterIds')) }));
on('DELETE', '/api/downloads/:key/:cid', 'admin', ({ params }) => { downloads.removeDownload(params.key, params.cid); return { ok: true }; });
on('POST', '/api/downloads/clear', 'admin', () => { downloads.clearFinished(); return { ok: true }; });
on('POST', '/api/downloads/retry', 'admin', () => { downloads.retry(); return { ok: true }; });

// ============ Administración ============
on('GET', '/api/admin/users', 'admin', () => Object.values(db.users).map((u) => ({
  ...auth.publicUser(u),
  titles: Object.keys(db.libraries[u.id] || {}).length,
  sessions: Object.values(db.sessions).filter((s) => s.userId === u.id).length,
})).sort((a, b) => a.username.localeCompare(b.username)));
on('POST', '/api/admin/users', 'admin', ({ body }) => auth.publicUser(auth.createUser(body)));
on('PUT', '/api/admin/users/:id', 'admin', ({ user, params, body }) => auth.publicUser(auth.updateUser(params.id, body, user)));
on('DELETE', '/api/admin/users/:id', 'admin', ({ user, params }) => {
  const keys = Object.keys(db.libraries[params.id] || {});
  auth.deleteUser(params.id, user);
  keys.forEach(lib.prune);
  return { ok: true };
});

on('GET', '/api/admin/sources', 'admin', () => ({ types: sources.types(), sources: sources.listConfigs() }));
on('POST', '/api/admin/sources', 'admin', ({ body }) => sources.addConfig(body));
on('PUT', '/api/admin/sources/:id', 'admin', ({ params, body }) => sources.updateConfig(params.id, body));
on('DELETE', '/api/admin/sources/:id', 'admin', ({ params }) => { sources.removeConfig(params.id); return { ok: true }; });
on('POST', '/api/admin/sources/test', 'admin', ({ body }) => sources.test(body));

const SETTINGS = {
  languages: (v) => Array.isArray(v) && v.length && v.length <= 30 && v.every((x) => /^[a-z]{2}(-[a-z]{2})?$/.test(x)),
  updateIntervalMin: (v) => Number.isInteger(v) && (v === 0 || (v >= 15 && v <= 10080)),
  localPath: (v) => typeof v === 'string' && v.trim().length > 0 && v.length < 500,
  dataSaver: (v) => typeof v === 'boolean',
  autoDownload: (v) => typeof v === 'boolean',
};
const publicSettings = () => { const { sources: _s, ...rest } = db.settings; return rest; };
on('GET', '/api/settings', 'user', ({ user }) => (user.role === 'admin' ? publicSettings() : { languages: db.settings.languages, updateIntervalMin: db.settings.updateIntervalMin }));
on('PUT', '/api/settings', 'admin', ({ body }) => {
  for (const [k, v] of Object.entries(body)) {
    if (!SETTINGS[k]) continue;
    if (!SETTINGS[k](v)) throw httpError(400, `Valor no válido para ${k}`);
    db.settings[k] = k === 'localPath' ? path.resolve(v.trim()) : v;
  }
  fs.mkdirSync(db.settings.localPath, { recursive: true });
  save();
  tracker.schedule();
  return publicSettings();
});

// ============ Imágenes y archivos (requieren sesión) ============
async function serveRaw(req, res, url) {
  const p = url.pathname;
  const img = (r, cache = 86400) => {
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': r.type, 'Cache-Control': `private, max-age=${cache}` });
    res.end(r.buf);
  };
  if (p === '/img') return img(await proxy.resolve('/img' + url.search));
  if (p.startsWith('/srcimg/')) return img(await proxy.resolve(p + url.search), 3600);
  if (p === '/local/cover' || p === '/local/page') {
    const local = sources.get('local');
    const m = need(url.searchParams.get('m'), 'm');
    const out = p === '/local/cover' ? local.readCover(m) : local.readPage(m, need(url.searchParams.get('c'), 'c'), need(url.searchParams.get('f'), 'f'));
    if (!out) return send(res, 404, { error: 'Imagen no encontrada' });
    if (out.file) return sendFile(res, out.file, 3600);
    return img({ type: mimeOf(out.name), buf: out.data }, 3600);
  }
  if (p.startsWith('/dl/')) {
    const rel = p.slice(4).split('/').map(decodeURIComponent);
    const file = path.resolve(lib.DL_DIR, ...rel);
    if (!file.startsWith(lib.DL_DIR + path.sep)) return send(res, 403, { error: 'Ruta no permitida' });
    return sendFile(res, file, 86400);
  }
  return false;
}

function serveStatic(res, pathname) {
  let rel;
  try { rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, ''); } catch { return send(res, 400, { error: 'Ruta no válida' }); }
  const file = path.resolve(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, { error: 'Ruta no permitida' });
  if (fs.existsSync(file) && fs.statSync(file).isFile()) return sendFile(res, file);
  return sendFile(res, path.join(PUBLIC, 'index.html'));
}

async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  try {
    const token = auth.parseCookies(req.headers.cookie)[auth.COOKIE] || null;
    const session = auth.sessionFromToken(token);
    if (url.pathname.startsWith('/api/')) {
      const m = match(req.method, url.pathname);
      if (!m) return send(res, 404, { error: 'Ruta no encontrada' });
      checkCsrf(req);
      if (m.role !== 'public' && !session) return send(res, 401, { error: 'Inicia sesión' });
      if (m.role === 'admin' && session.user.role !== 'admin') return send(res, 403, { error: 'Solo para administradores' });
      const body = ['POST', 'PUT', 'DELETE'].includes(req.method) ? await readBody(req) : {};
      const out = await m.handler({ params: m.params, query: url.searchParams, body, req, res, session, token, user: session?.user });
      return send(res, 200, out ?? { ok: true });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Método no permitido' });
    if (/^\/(img|srcimg|local|dl)(\/|$)/.test(url.pathname)) {
      if (!session) return send(res, 401, { error: 'Inicia sesión' });
      if ((await serveRaw(req, res, url)) !== false) return;
    }
    return serveStatic(res, url.pathname);
  } catch (err) {
    const code = err.status || 500;
    if (code >= 500) console.error(req.method, url.pathname, '-', err.message);
    if (!res.headersSent) send(res, code, { error: err.message });
    else res.end();
  }
}

const server = TLS ? https.createServer(TLS, handler) : http.createServer(handler);
server.listen(PORT, HOST, () => {
  const proto = TLS ? 'https' : 'http';
  console.log(`MangaShelf escuchando en ${proto}://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`Carpeta local de manga: ${db.settings.localPath}`);
  if (HOST !== '127.0.0.1' && HOST !== 'localhost' && !TLS && !TRUST_PROXY) {
    console.warn('AVISO: escuchas en la red sin HTTPS. Las contraseñas viajarían sin cifrar fuera de tu casa. Usa HTTPS_CERT/HTTPS_KEY, un proxy con TLS (TRUST_PROXY=1) o Tailscale.');
  }
  const code = auth.getSetupToken();
  if (code) {
    console.log('\n=== Primera configuración ===');
    console.log(`Abre la web y crea el administrador con este código: ${code}`);
    console.log('=============================\n');
  }
  tracker.schedule();
  downloads.resume();
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { flush(); process.exit(0); });
