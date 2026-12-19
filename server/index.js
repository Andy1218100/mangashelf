'use strict';
// Servidor HTTP(S) sin dependencias: API JSON con usuarios y roles, API para la extensión e interfaz web.
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { db, save, flush } = require('./db');
const auth = require('./auth');
const shelf = require('./shelf');
const { zipDir } = require('./zipwrite');

const PORT = Number(process.env.PORT) || 4580;
const HOST = process.env.HOST || '127.0.0.1';
// Pon TRUST_PROXY=1 solo si hay delante un proxy inverso (Caddy, nginx, Cloudflare Tunnel…).
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const TLS = process.env.HTTPS_CERT && process.env.HTTPS_KEY
  ? { cert: fs.readFileSync(process.env.HTTPS_CERT), key: fs.readFileSync(process.env.HTTPS_KEY) }
  : null;
const PUBLIC = path.join(__dirname, '..', 'public');
const EXTENSION = path.join(__dirname, '..', 'extension');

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
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https: http:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

const httpError = auth.httpError;
const clientIp = (req) => (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '';
const isSecure = (req) => !!TLS || (TRUST_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https');

// ---- Router ----
// role: 'public' (sin sesión), 'user' (cualquier usuario), 'admin', 'ext' (solo con token de la extensión).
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

function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { reject(httpError(413, `La imagen pesa demasiado (máximo ${max / 1048576} MB)`)); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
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
on('PUT', '/api/me/password', 'user', ({ user, body, token }) => {
  auth.changeOwnPassword(user, body.current, body.password, token);
  return { ok: true, user: auth.publicUser(user) };
});
on('PUT', '/api/me/username', 'user', ({ user, body }) => auth.publicUser(auth.changeOwnUsername(user, body.current, body.username)));
on('GET', '/api/me/sessions', 'user', ({ user, session }) => Object.entries(db.sessions)
  .filter(([, s]) => s.userId === user.id)
  .map(([id, s]) => ({ current: id === session.id, createdAt: s.createdAt, lastSeen: new Date(s.lastSeen).toISOString(), ip: s.ip, ua: s.ua })));
on('GET', '/api/me/tokens', 'user', ({ user }) => auth.listTokens(user));
on('POST', '/api/me/tokens', 'user', ({ user, body }) => auth.createToken(user, body.name));
on('DELETE', '/api/me/tokens/:id', 'user', ({ user, params }) => { auth.revokeToken(user, params.id); return { ok: true }; });

// ============ Biblioteca ============
on('GET', '/api/series', 'user', ({ user }) => shelf.seriesOf(user.id));
on('POST', '/api/series', 'user', ({ user, body }) => shelf.createSeries(user.id, body));
on('GET', '/api/series/:id', 'user', ({ user, params }) => shelf.view(shelf.ownSeries(user.id, params.id)));
on('PUT', '/api/series/:id', 'user', ({ user, params, body }) => shelf.updateSeries(user.id, params.id, body));
on('DELETE', '/api/series/:id', 'user', ({ user, params }) => { shelf.deleteSeries(user.id, params.id); return { ok: true }; });
on('POST', '/api/series/:id/check', 'user', ({ user, params }) => shelf.checkSeries(user.id, params.id));
on('POST', '/api/series/:id/links', 'user', ({ user, params, body }) => shelf.addLink(user.id, params.id, { ...body, via: 'manual' }));
on('POST', '/api/series/:id/links/:lid/check', 'user', ({ user, params }) => shelf.checkOneLink(user.id, params.id, params.lid));
on('PUT', '/api/series/:id/links/:lid', 'user', ({ user, params, body }) => shelf.updateLink(user.id, params.id, params.lid, body));
on('DELETE', '/api/series/:id/links/:lid', 'user', ({ user, params }) => shelf.removeLink(user.id, params.id, params.lid));
on('POST', '/api/preview', 'user', ({ user, body }) => shelf.preview(user.id, need(body.url, 'url')));

on('POST', '/api/covers/download', 'user', ({ user }) => shelf.downloadCovers(user.id));
on('GET', '/api/covers/status', 'user', () => shelf.coverStatus);
on('GET', '/api/events', 'user', ({ user, query }) => shelf.eventsOf(user.id, Math.min(Number(query.get('limit')) || 200, 1000)));
on('POST', '/api/check', 'user', ({ user }) => shelf.checkAll(user.role === 'admin' ? null : user.id));
on('GET', '/api/check/status', 'user', () => shelf.status);

// ============ Sitios (reglas de detección por web) ============
on('GET', '/api/sites', 'user', ({ user }) => shelf.listSites(user.id));
on('PUT', '/api/sites/:id', 'user', ({ user, params, body }) => shelf.updateSite(user.id, params.id, body));
on('DELETE', '/api/sites/:id', 'user', ({ user, params }) => { shelf.deleteSite(user.id, params.id); return { ok: true }; });
on('POST', '/api/diagnose', 'user', ({ user, body }) =>
  shelf.diagnoseUrl(user.id, need(body.url, 'url'), { check: body.check, pattern: body.pattern }));
on('POST', '/api/sites/:id/test', 'user', ({ user, params, body }) =>
  shelf.testSite(user.id, params.id, need(body.url, 'url'), { check: body.check, pattern: body.pattern }));

// ============ Extensión del navegador (token Bearer) ============
on('GET', '/api/ext/ping', 'ext', ({ user }) => ({ ok: true, username: user.username }));
on('POST', '/api/ext/report', 'ext', ({ user, body }) => shelf.report(user.id, { ...body, url: need(body.url, 'url') }));
on('GET', '/api/ext/match', 'ext', ({ user, query }) => {
  const m = shelf.matchUrl(user.id, need(query.get('url'), 'url'));
  return { matched: m ? shelf.view(m.s) : null };
});
on('GET', '/api/ext/rule', 'ext', ({ user, query }) => shelf.ruleFor(user.id, need(query.get('url'), 'url')));
on('GET', '/api/ext/series', 'ext', ({ user }) => shelf.seriesOf(user.id)
  .map((s) => ({ id: s.id, title: s.title, hosts: s.links.map((l) => l.host) }))
  .sort((a, b) => a.title.localeCompare(b.title)));
on('POST', '/api/ext/assign', 'ext', ({ user, body }) => shelf.assign(user.id, body));
on('POST', '/api/ext/bulk', 'ext', ({ user, body }) => shelf.importSeries(user.id, body.items));
on('POST', '/api/ext/import', 'ext', ({ user, body }) => shelf.importManhwaweb(user.id, body.items));
on('POST', '/api/ext/add', 'ext', ({ user, body }) => {
  const data = { url: need(body.url, 'url'), latest: body.latest, latestUrl: body.latestUrl, cover: body.cover, via: 'ext' };
  if (!body.seriesId) return shelf.createSeries(user.id, { ...data, title: body.title, read: body.read });
  const out = shelf.addLink(user.id, body.seriesId, data);
  return body.read !== undefined && body.read !== '' ? shelf.updateSeries(user.id, body.seriesId, { read: body.read }) : out;
});

// ============ Administración ============
on('GET', '/api/admin/users', 'admin', () => Object.values(db.users).map((u) => ({
  ...auth.publicUser(u),
  titles: shelf.countOf(u.id),
  sessions: Object.values(db.sessions).filter((s) => s.userId === u.id).length,
})).sort((a, b) => a.username.localeCompare(b.username)));
// Siempre con contraseña temporal: se muestra una vez al administrador y el usuario la cambia al entrar.
on('POST', '/api/admin/users', 'admin', ({ body }) => {
  const { user, tempPassword } = auth.createUser({ username: body.username, role: body.role });
  return { user: auth.publicUser(user), tempPassword };
});
on('PUT', '/api/admin/users/:id', 'admin', ({ user, params, body }) => {
  const { password, ...patch } = body; // la contraseña ya no la pone el administrador: solo se restablece
  const r = auth.updateUser(params.id, patch, user);
  return { user: auth.publicUser(r.user), tempPassword: r.tempPassword };
});
on('DELETE', '/api/admin/users/:id', 'admin', ({ user, params }) => {
  auth.deleteUser(params.id, user);
  shelf.deleteUserData(params.id);
  return { ok: true };
});

const SETTINGS = {
  checkIntervalMin: (v) => Number.isInteger(v) && (v === 0 || (v >= 30 && v <= 10080)),
  allowPrivateHosts: (v) => typeof v === 'boolean',
  downloadCovers: (v) => typeof v === 'boolean',
};
on('GET', '/api/settings', 'user', () => db.settings);
on('PUT', '/api/settings', 'admin', ({ body }) => {
  for (const [k, v] of Object.entries(body)) {
    if (!SETTINGS[k]) continue;
    if (!SETTINGS[k](v)) throw httpError(400, `Valor no válido para ${k}`);
    db.settings[k] = v;
  }
  save();
  shelf.schedule();
  return db.settings;
});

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
      // Portada subida a mano: el cuerpo es la imagen en bruto, no JSON.
      const cm = url.pathname.match(/^\/api\/series\/([^/]+)\/cover$/);
      if (cm && ['GET', 'PUT'].includes(req.method)) {
        checkCsrf(req);
        if (!session) return send(res, 401, { error: 'Inicia sesión' });
        let id;
        try { id = decodeURIComponent(cm[1]); } catch { return send(res, 400, { error: 'Ruta no válida' }); }
        if (req.method === 'PUT') return send(res, 200, shelf.setCoverFile(session.user.id, id, await readRaw(req, shelf.MAX_COVER)));
        const file = shelf.coverFileOf(session.user.id, id);
        return file ? sendFile(res, file, 86400) : send(res, 404, { error: 'Esta serie no tiene portada subida' });
      }
      const m = match(req.method, url.pathname);
      if (!m) return send(res, 404, { error: 'Ruta no encontrada' });
      if (m.role === 'ext') {
        // La extensión se autentica con un token Bearer (sin cookies, así que no aplica CSRF).
        const bearer = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)$/i)?.[1];
        const user = auth.userFromApiToken(bearer);
        if (!user) return send(res, 401, { error: 'Token no válido o revocado' });
        const body = req.method === 'POST' ? await readBody(req) : {};
        return send(res, 200, (await m.handler({ params: m.params, query: url.searchParams, body, req, res, user })) ?? { ok: true });
      }
      checkCsrf(req);
      if (m.role !== 'public' && !session) return send(res, 401, { error: 'Inicia sesión' });
      if (m.role === 'admin' && session.user.role !== 'admin') return send(res, 403, { error: 'Solo para administradores' });
      // Con contraseña temporal solo se puede cambiarla (y ver el estado o salir).
      if (session?.user.mustChange && m.role !== 'public' && !(req.method === 'PUT' && url.pathname === '/api/me/password') && !(req.method === 'GET' && url.pathname === '/api/me')) {
        return send(res, 403, { error: 'Tienes que cambiar tu contraseña temporal antes de continuar', mustChange: true });
      }
      const body = ['POST', 'PUT', 'DELETE'].includes(req.method) ? await readBody(req) : {};
      const out = await m.handler({ params: m.params, query: url.searchParams, body, req, res, session, token, user: session?.user });
      return send(res, 200, out ?? { ok: true });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Método no permitido' });
    if (url.pathname === '/extension.zip') {
      if (!session) return send(res, 401, { error: 'Inicia sesión' });
      const buf = zipDir(EXTENSION, 'mangashelf-extension/');
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/zip', 'Content-Length': buf.length,
        'Content-Disposition': 'attachment; filename="mangashelf-extension.zip"', 'Cache-Control': 'no-store' });
      return res.end(buf);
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
  if (HOST !== '127.0.0.1' && HOST !== 'localhost' && !TLS && !TRUST_PROXY) {
    console.warn('AVISO: escuchas en la red sin HTTPS. Las contraseñas viajarían sin cifrar fuera de tu casa. Usa HTTPS_CERT/HTTPS_KEY, un proxy con TLS (TRUST_PROXY=1) o Tailscale.');
  }
  const code = auth.getSetupToken();
  if (code) {
    console.log('\n=== Primera configuración ===');
    console.log(`Abre la web y crea el administrador con este código: ${code}`);
    console.log('=============================\n');
  }
  shelf.schedule();
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { flush(); process.exit(0); });
