'use strict';
// Usuarios, contraseñas (scrypt), sesiones por cookie y límite de intentos de acceso.
const crypto = require('crypto');
const { db, save } = require('./db');

const COOKIE = 'ms_session';
const SESSION_DAYS = 30;
const USERNAME = /^[a-zA-Z0-9_.-]{3,32}$/;
const MIN_PASSWORD = 8;
const ROLES = ['admin', 'user'];
const DEFAULT_PREFS = { readerMode: 'webtoon', readerDirection: 'ltr', readerWidth: 800 };

const httpError = (status, message) => Object.assign(new Error(message), { status });

// ---- Contraseñas ----
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
  return { hash, salt };
}
function verifyPassword(password, user) {
  const { hash } = hashPassword(password, user.salt);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(user.hash, 'hex'));
}
const DUMMY = hashPassword('contraseña-ficticia-para-igualar-tiempos');

function checkPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
    throw httpError(400, `La contraseña debe tener al menos ${MIN_PASSWORD} caracteres`);
  }
  if (password.length > 200) throw httpError(400, 'Contraseña demasiado larga');
}

// ---- Usuarios ----
const findByName = (username) => Object.values(db.users).find((u) => u.username.toLowerCase() === String(username).toLowerCase());
const publicUser = (u) => u && ({
  id: u.id, username: u.username, role: u.role, disabled: !!u.disabled, createdAt: u.createdAt,
  lastLoginAt: u.lastLoginAt || null, prefs: { ...DEFAULT_PREFS, ...(u.prefs || {}) },
});
const userCount = () => Object.keys(db.users).length;
const adminCount = () => Object.values(db.users).filter((u) => u.role === 'admin' && !u.disabled).length;

function createUser({ username, password, role = 'user' }) {
  if (!USERNAME.test(username || '')) throw httpError(400, 'Usuario no válido: 3-32 caracteres (letras, números, punto, guion o guion bajo)');
  if (findByName(username)) throw httpError(409, 'Ese nombre de usuario ya existe');
  if (!ROLES.includes(role)) throw httpError(400, 'Rol no válido');
  checkPassword(password);
  const id = crypto.randomUUID();
  db.users[id] = { id, username, role, ...hashPassword(password), prefs: { ...DEFAULT_PREFS }, createdAt: new Date().toISOString() };
  db.libraries[id] = {};
  db.progress[id] = {};
  save();
  return db.users[id];
}

function updateUser(id, patch, actor) {
  const u = db.users[id];
  if (!u) throw httpError(404, 'Usuario no encontrado');
  const losesAdmin = (patch.role && patch.role !== 'admin') || patch.disabled === true;
  if (u.role === 'admin' && !u.disabled && losesAdmin && adminCount() <= 1) {
    throw httpError(400, 'Debe quedar al menos un administrador activo');
  }
  if (patch.role !== undefined) {
    if (!ROLES.includes(patch.role)) throw httpError(400, 'Rol no válido');
    u.role = patch.role;
  }
  if (patch.disabled !== undefined) {
    if (id === actor.id && patch.disabled) throw httpError(400, 'No puedes desactivar tu propia cuenta');
    u.disabled = !!patch.disabled;
    if (u.disabled) revokeSessions(id);
  }
  if (patch.password !== undefined) {
    checkPassword(patch.password);
    Object.assign(u, hashPassword(patch.password));
    revokeSessions(id);
  }
  save();
  return u;
}

function deleteUser(id, actor) {
  const u = db.users[id];
  if (!u) throw httpError(404, 'Usuario no encontrado');
  if (id === actor.id) throw httpError(400, 'No puedes borrar tu propia cuenta');
  if (u.role === 'admin' && !u.disabled && adminCount() <= 1) throw httpError(400, 'Debe quedar al menos un administrador activo');
  revokeSessions(id);
  delete db.users[id];
  delete db.libraries[id];
  delete db.progress[id];
  save();
}

function changeOwnPassword(user, current, next, keepToken) {
  if (!verifyPassword(String(current || ''), user)) throw httpError(400, 'La contraseña actual no es correcta');
  checkPassword(next);
  Object.assign(user, hashPassword(next));
  revokeSessions(user.id, keepToken);
  save();
}

function setPrefs(user, prefs) {
  const p = { ...DEFAULT_PREFS, ...(user.prefs || {}) };
  if (prefs.readerMode !== undefined) {
    if (!['webtoon', 'paged'].includes(prefs.readerMode)) throw httpError(400, 'Modo no válido');
    p.readerMode = prefs.readerMode;
  }
  if (prefs.readerDirection !== undefined) {
    if (!['ltr', 'rtl'].includes(prefs.readerDirection)) throw httpError(400, 'Dirección no válida');
    p.readerDirection = prefs.readerDirection;
  }
  if (prefs.readerWidth !== undefined) {
    if (!Number.isInteger(prefs.readerWidth) || prefs.readerWidth < 300 || prefs.readerWidth > 2000) throw httpError(400, 'Ancho no válido');
    p.readerWidth = prefs.readerWidth;
  }
  user.prefs = p;
  save();
  return p;
}

// ---- Configuración inicial ----
// Mientras no exista ningún usuario, crear el primer admin exige un código que solo
// aparece en la consola del servidor. Así nadie puede adueñarse de una instalación expuesta.
let setupToken = null;
function getSetupToken() {
  if (userCount() > 0) return null;
  if (!setupToken) setupToken = crypto.randomBytes(5).toString('hex').toUpperCase();
  return setupToken;
}
function setup({ token, username, password }) {
  if (userCount() > 0) throw httpError(409, 'La instalación ya tiene usuarios');
  const expected = getSetupToken();
  const given = String(token || '').trim().toUpperCase();
  if (given.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
    throw httpError(403, 'Código de instalación incorrecto (míralo en la consola del servidor)');
  }
  const admin = createUser({ username, password, role: 'admin' });
  // Asigna al admin la biblioteca de una instalación anterior de un solo usuario.
  if (db.libraries.__legacy) {
    db.libraries[admin.id] = db.libraries.__legacy;
    db.progress[admin.id] = db.progress.__legacy || {};
    delete db.libraries.__legacy;
    delete db.progress.__legacy;
  }
  setupToken = null;
  save();
  return admin;
}

// ---- Límite de intentos ----
const attempts = new Map(); // clave -> { count, until }
const WINDOW = 15 * 60 * 1000;
const LIMITS = { ip: 20, user: 8 };
function blocked(key, limit) {
  const a = attempts.get(key);
  if (!a || Date.now() > a.until) return false;
  return a.count >= limit;
}
function fail(key) {
  const a = attempts.get(key);
  if (!a || Date.now() > a.until) attempts.set(key, { count: 1, until: Date.now() + WINDOW });
  else a.count++;
}
setInterval(() => { for (const [k, a] of attempts) if (Date.now() > a.until) attempts.delete(k); }, WINDOW).unref();

// ---- Sesiones ----
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');

function login({ username, password }, meta) {
  const ipKey = 'ip:' + meta.ip;
  const userKey = 'u:' + String(username || '').toLowerCase();
  if (blocked(ipKey, LIMITS.ip) || blocked(userKey, LIMITS.user)) {
    throw httpError(429, 'Demasiados intentos fallidos. Espera 15 minutos.');
  }
  const user = findByName(username || '');
  const ok = user ? verifyPassword(String(password || ''), user) : (verifyPassword(String(password || ''), DUMMY), false);
  if (!ok || user.disabled) {
    fail(ipKey);
    fail(userKey);
    throw httpError(401, user?.disabled && ok ? 'Cuenta desactivada' : 'Usuario o contraseña incorrectos');
  }
  attempts.delete(userKey);
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.sessions[sha(token)] = {
    userId: user.id, createdAt: new Date(now).toISOString(), lastSeen: now,
    expiresAt: now + SESSION_DAYS * 86400000, ip: meta.ip, ua: String(meta.ua || '').slice(0, 200),
  };
  user.lastLoginAt = new Date(now).toISOString();
  save();
  return { token, user };
}

function sessionFromToken(token) {
  if (!token) return null;
  const id = sha(token);
  const s = db.sessions[id];
  if (!s) return null;
  const now = Date.now();
  if (now > s.expiresAt) { delete db.sessions[id]; save(); return null; }
  const user = db.users[s.userId];
  if (!user || user.disabled) { delete db.sessions[id]; save(); return null; }
  // Renovación deslizante, como mucho una escritura por hora.
  if (now - s.lastSeen > 3600000) {
    s.lastSeen = now;
    s.expiresAt = now + SESSION_DAYS * 86400000;
    save();
  }
  return { id, user };
}

function logout(token) {
  if (!token) return;
  delete db.sessions[sha(token)];
  save();
}

function revokeSessions(userId, keepToken) {
  const keep = keepToken ? sha(keepToken) : null;
  for (const [id, s] of Object.entries(db.sessions)) if (s.userId === userId && id !== keep) delete db.sessions[id];
  save();
}

function pruneSessions() {
  const now = Date.now();
  let n = 0;
  for (const [id, s] of Object.entries(db.sessions)) if (now > s.expiresAt) { delete db.sessions[id]; n++; }
  if (n) save();
}
setInterval(pruneSessions, 6 * 3600000).unref();

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookieHeader(token, secure) {
  const attrs = [`${COOKIE}=${token ? encodeURIComponent(token) : ''}`, 'Path=/', 'HttpOnly', 'SameSite=Lax',
    `Max-Age=${token ? SESSION_DAYS * 86400 : 0}`];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

module.exports = {
  COOKIE, httpError, publicUser, userCount, createUser, updateUser, deleteUser, changeOwnPassword, setPrefs,
  getSetupToken, setup, login, logout, sessionFromToken, parseCookies, cookieHeader,
};
