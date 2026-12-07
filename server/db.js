'use strict';
// Almacenamiento en un único JSON con escritura atómica (tmp + rename).
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const FILE = path.join(DATA_DIR, 'db.json');
const VERSION = 3;

function defaults() {
  return {
    version: VERSION,
    settings: {
      checkIntervalMin: 360,     // comprobación automática de los enlaces (0 = nunca)
      allowPrivateHosts: false,  // permitir comprobar direcciones de la red local
      downloadCovers: false,     // guardar en el servidor las portadas de las series (en vez de enlazarlas)
    },
    users: {},    // id -> { id, username, role, hash, salt, disabled, createdAt }
    sessions: {}, // sha256(token) -> { userId, expiresAt, ... }
    tokens: {},   // sha256(token) -> { id, userId, name, createdAt, lastUsed } (extensión del navegador)
    sites: {},    // id -> { id, uid, host, name, check: 'auto'|'regex'|'off', pattern }
    series: {},   // id -> { id, uid, title, cover, status, read, readUrl, readAt, notes, links: [...] }
    events: [],   // capítulos nuevos detectados: { id, uid, seriesId, linkId, from, to, url, at }
  };
}

// v1/v2 eran un lector (MangaDex, Komga, OPDS). La v3 es un rastreador de bibliotecas:
// se conservan usuarios y sesiones, y el resto se guarda en una copia por si acaso.
function migrate(saved) {
  if (saved.version >= VERSION) return saved;
  const backup = path.join(DATA_DIR, `db.v${saved.version || 1}.backup.json`);
  if (!fs.existsSync(backup)) fs.writeFileSync(backup, JSON.stringify(saved), { mode: 0o600 });
  console.log(`Base de datos antigua (v${saved.version || 1}) convertida a v${VERSION}. Copia en ${backup}`);
  const users = {};
  for (const [id, u] of Object.entries(saved.users || {})) {
    const { prefs: _p, ...rest } = u;
    users[id] = rest;
  }
  return { ...defaults(), users, sessions: saved.sessions || {} };
}

let state;
function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const base = defaults();
  if (fs.existsSync(FILE)) {
    try {
      const saved = migrate(JSON.parse(fs.readFileSync(FILE, 'utf8')));
      state = { ...base, ...saved, settings: { ...base.settings, ...(saved.settings || {}) } };
      for (const k of Object.keys(state)) if (!(k in base)) delete state[k];
    } catch (err) {
      const bad = FILE + '.corrupt-' + Date.now();
      fs.copyFileSync(FILE, bad);
      console.error(`db.json ilegible (${err.message}); copia guardada en ${bad}`);
      state = base;
    }
  } else {
    state = base;
  }
}

let timer = null;
function save() {
  clearTimeout(timer);
  timer = setTimeout(flush, 300);
}
function flush() {
  clearTimeout(timer);
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

load();
process.on('exit', flush);

module.exports = {
  get db() { return state; },
  save,
  flush,
  DATA_DIR,
};
