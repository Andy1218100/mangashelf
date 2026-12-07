'use strict';
// Almacenamiento en un único JSON con escritura atómica (tmp + rename).
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const FILE = path.join(DATA_DIR, 'db.json');

function defaults() {
  return {
    version: 2,
    settings: {
      // Códigos de idioma de MangaDex: es = España, es-la = Latinoamérica.
      languages: ['es', 'es-la', 'en'],
      updateIntervalMin: 120,
      localPath: path.join(DATA_DIR, 'library'),
      dataSaver: false,
      autoDownload: false,
      sources: [], // instancias configuradas por el admin (komga, opds)
    },
    users: {},     // id -> { id, username, role, hash, salt, prefs, disabled, createdAt }
    sessions: {},  // sha256(token) -> { userId, expiresAt, ... }
    manga: {},     // key -> metadatos de los títulos seguidos por algún usuario
    chapters: {},  // key -> capítulos (compartidos, sin estado de lectura)
    libraries: {}, // userId -> { key: { addedAt, lastReadAt } }
    progress: {},  // userId -> { key: { chapterId: { read, lastPage } } }
    updates: [],   // capítulos nuevos detectados (globales; se filtran por usuario)
    tracker: {},   // key -> datos de MangaUpdates
    downloads: [], // cola de descargas
  };
}

// Convierte la base de datos de la v1 (un solo usuario) a la v2 (multiusuario).
// La biblioteca antigua queda en "__legacy" y se asigna al primer administrador.
function migrate(saved) {
  if (saved.version >= 2) return saved;
  const out = { ...saved, version: 2, manga: {}, libraries: {}, progress: {} };
  const lib = saved.library || {};
  if (Object.keys(lib).length) {
    out.libraries.__legacy = {};
    out.progress.__legacy = {};
    for (const [key, item] of Object.entries(lib)) {
      const { addedAt, lastReadAt, ...meta } = item;
      out.manga[key] = meta;
      out.libraries.__legacy[key] = { addedAt, lastReadAt };
      out.progress.__legacy[key] = {};
      for (const c of saved.chapters?.[key] || []) {
        if (c.read || c.lastPage) out.progress.__legacy[key][c.id] = { read: !!c.read, lastPage: c.lastPage || 0 };
        delete c.read;
        delete c.lastPage;
      }
    }
  }
  delete out.library;
  for (const k of ['readerMode', 'readerDirection', 'readerWidth']) delete out.settings?.[k];
  return out;
}

let state;
function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const base = defaults();
  if (fs.existsSync(FILE)) {
    try {
      const saved = migrate(JSON.parse(fs.readFileSync(FILE, 'utf8')));
      state = { ...base, ...saved, settings: { ...base.settings, ...(saved.settings || {}) } };
    } catch (err) {
      const bad = FILE + '.corrupt-' + Date.now();
      fs.copyFileSync(FILE, bad);
      console.error(`db.json ilegible (${err.message}); copia guardada en ${bad}`);
      state = base;
    }
  } else {
    state = base;
  }
  fs.mkdirSync(state.settings.localPath, { recursive: true });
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
