'use strict';
// Registro de fuentes: las integradas (local, MangaDex) más las instancias que configura
// el administrador (servidores Komga u OPDS propios). Usa solo fuentes con API pública
// o contenido que tengas derecho a leer.
const crypto = require('crypto');
const { db, save } = require('../db');

const builtins = [require('./local'), require('./mangadex')];
const TYPES = {
  komga: { module: require('./komga'), label: 'Komga', help: 'URL base del servidor, p. ej. http://192.168.1.10:25600. Usuario y contraseña o clave API (Komga 1.20+).' },
  opds: { module: require('./opds'), label: 'Catálogo OPDS', help: 'URL del catálogo OPDS con streaming de páginas (Kavita, Komga, Stump, Codex…). Kavita: copia la URL OPDS de tu perfil.' },
};

let instances = new Map();
function rebuild() {
  instances = new Map();
  for (const cfg of db.settings.sources || []) {
    if (!cfg.enabled || !TYPES[cfg.type]) continue;
    try { instances.set(cfg.id, TYPES[cfg.type].module.create(cfg)); }
    catch (err) { console.warn(`Fuente ${cfg.name} no disponible: ${err.message}`); }
  }
}

const all = () => [...builtins, ...instances.values()];

function get(id) {
  const s = builtins.find((b) => b.id === id) || instances.get(id);
  if (!s) throw Object.assign(new Error(`Fuente desconocida o desactivada: ${id}`), { status: 404 });
  return s;
}

// ---- Configuración (solo admin) ----
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

function validate(input, existing) {
  const type = existing?.type || input.type;
  if (!TYPES[type]) throw bad('Tipo de fuente no válido');
  const name = String(input.name ?? existing?.name ?? '').trim();
  if (!name || name.length > 60) throw bad('Nombre obligatorio (máx. 60 caracteres)');
  let url;
  try { url = new URL(String(input.url ?? existing?.url ?? '').trim()); } catch { throw bad('URL no válida'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw bad('La URL debe empezar por http:// o https://');
  const str = (v, max = 300) => {
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'string' || v.length > max) throw bad('Valor demasiado largo');
    return v;
  };
  const cfg = {
    id: existing?.id || `${type}-${crypto.randomBytes(3).toString('hex')}`,
    type, name, url: url.href.replace(/\/+$/, ''),
    username: str(input.username) ?? existing?.username ?? '',
    // Cadena vacía o ausente al editar = conservar el secreto guardado.
    password: str(input.password) || existing?.password || '',
    apiKey: str(input.apiKey) || existing?.apiKey || '',
    enabled: input.enabled ?? existing?.enabled ?? true,
  };
  if (input.clearSecrets) { cfg.password = ''; cfg.apiKey = ''; }
  return cfg;
}

const publicConfig = (c) => ({
  id: c.id, type: c.type, typeLabel: TYPES[c.type]?.label, name: c.name, url: c.url, username: c.username,
  hasPassword: !!c.password, hasApiKey: !!c.apiKey, enabled: !!c.enabled,
});

function listConfigs() { return (db.settings.sources || []).map(publicConfig); }
function types() { return Object.entries(TYPES).map(([id, t]) => ({ id, label: t.label, help: t.help })); }

function addConfig(input) {
  const cfg = validate(input);
  db.settings.sources = [...(db.settings.sources || []), cfg];
  save(); rebuild();
  return publicConfig(cfg);
}
function updateConfig(id, input) {
  const list = db.settings.sources || [];
  const i = list.findIndex((c) => c.id === id);
  if (i < 0) throw Object.assign(new Error('Fuente no encontrada'), { status: 404 });
  list[i] = validate(input, list[i]);
  save(); rebuild();
  return publicConfig(list[i]);
}
function removeConfig(id) {
  db.settings.sources = (db.settings.sources || []).filter((c) => c.id !== id);
  save(); rebuild();
}
// Prueba una configuración sin guardarla (o una guardada, por id).
async function test(input) {
  const existing = input.id ? (db.settings.sources || []).find((c) => c.id === input.id) : null;
  const cfg = validate(input, existing);
  const src = TYPES[cfg.type].module.create({ ...cfg, id: cfg.id });
  const r = await src.browse({ page: 0 });
  return { ok: true, items: r.items.length, sample: r.items.slice(0, 5).map((i) => i.title) };
}

rebuild();

module.exports = {
  get, rebuild, types, listConfigs, addConfig, updateConfig, removeConfig, test,
  get sources() { return all(); },
};
