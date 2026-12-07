'use strict';
// Biblioteca multiusuario.
// - db.manga / db.chapters / db.tracker: datos compartidos de cada título seguido.
// - db.libraries[userId] / db.progress[userId]: qué sigue cada usuario y por dónde va.
const fs = require('fs');
const path = require('path');
const { db, save, DATA_DIR } = require('./db');
const sources = require('./sources');

const keyOf = (sourceId, mangaId) => `${sourceId}:${mangaId}`;
// Nombre de carpeta seguro; los identificadores largos (URLs OPDS) se acortan con un hash para evitar colisiones.
const safeName = (s) => {
  const clean = String(s).replace(/[^\w.-]+/g, '_');
  if (clean.length <= 80) return clean;
  return clean.slice(0, 60) + '_' + require('crypto').createHash('sha1').update(String(s)).digest('hex').slice(0, 16);
};
const DL_DIR = path.join(DATA_DIR, 'downloads');
const downloadDir = (key, chapterId) => path.join(DL_DIR, safeName(key), safeName(chapterId));

const num = (c) => {
  const m = String(c ?? '').match(/\d+(?:\.\d+)?/g);
  return m ? Math.max(...m.map(Number)) : NaN;
};

function sortChapters(list) {
  return list.sort((a, b) => {
    const d = (num(b.chapter) || -1) - (num(a.chapter) || -1);
    if (d) return d;
    return String(b.date || '').localeCompare(String(a.date || ''));
  });
}

function latestNumber(list) {
  let best = NaN;
  for (const c of list) {
    const n = num(c.chapter);
    if (!Number.isNaN(n) && (Number.isNaN(best) || n > best)) best = n;
  }
  return Number.isNaN(best) ? null : best;
}

const userLib = (uid) => (db.libraries[uid] ||= {});
const userProg = (uid, key) => ((db.progress[uid] ||= {})[key] ||= {});
const inLibrary = (uid, key) => !!db.libraries[uid]?.[key];
const followers = (key) => Object.keys(db.libraries).filter((uid) => db.libraries[uid][key]);

// Capítulos compartidos + estado de lectura del usuario.
function chaptersFor(uid, key, list = db.chapters[key] || []) {
  const prog = db.progress[uid]?.[key] || {};
  return list.map((c) => ({ ...c, read: !!prog[c.id]?.read, lastPage: prog[c.id]?.lastPage || 0 }));
}

// Caché en memoria para títulos que nadie sigue todavía (10 min).
const cache = new Map();
const TTL = 10 * 60 * 1000;
async function cached(k, fn) {
  const hit = cache.get(k);
  if (hit && Date.now() - hit.t < TTL) return hit.v;
  const v = await fn();
  cache.set(k, { t: Date.now(), v });
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  return v;
}

async function getMangaDetail(uid, sourceId, mangaId, { fresh = false } = {}) {
  const key = keyOf(sourceId, mangaId);
  const src = sources.get(sourceId);
  const mine = inLibrary(uid, key);
  if (db.manga[key] && !fresh) {
    return { manga: db.manga[key], chapters: chaptersFor(uid, key), inLibrary: mine, key };
  }
  if (fresh) cache.delete('m:' + key);
  const [manga, chapters] = await cached('m:' + key, async () => {
    const m = await src.getManga(mangaId);
    if (m.folder) return [m, []];
    return [m, sortChapters(await src.getChapters(mangaId))];
  });
  return { manga, chapters: chaptersFor(uid, key, db.manga[key] ? db.chapters[key] : chapters), inLibrary: mine, key };
}

// Mezcla la lista nueva de la fuente con la guardada. Devuelve los capítulos que no existían.
function mergeChapters(key, fresh) {
  const old = db.chapters[key] || [];
  const byId = new Map(old.map((c) => [c.id, c]));
  const added = [];
  const merged = fresh.map((c) => {
    const prev = byId.get(c.id);
    if (!prev) added.push(c);
    return { ...c, downloaded: prev?.downloaded || fs.existsSync(downloadDir(key, c.id)) };
  });
  for (const c of old) if (c.downloaded && !merged.some((m) => m.id === c.id)) merged.push({ ...c, removed: true });
  db.chapters[key] = sortChapters(merged);
  return added;
}

async function add(uid, sourceId, mangaId) {
  const key = keyOf(sourceId, mangaId);
  if (!db.manga[key]) {
    const src = sources.get(sourceId);
    const manga = await src.getManga(mangaId);
    if (manga.folder) throw Object.assign(new Error('Esto es una carpeta del catálogo, no una serie'), { status: 400 });
    const chapters = sortChapters(await src.getChapters(mangaId));
    db.manga[key] = {
      key, sourceId, mangaId,
      title: manga.title, altTitles: manga.altTitles || [], cover: manga.cover, author: manga.author, status: manga.status,
      description: manga.description, tags: manga.tags, url: manga.url,
      originalLanguage: manga.originalLanguage || null,
      lastCheck: new Date().toISOString(), muId: null, muTitle: null,
    };
    mergeChapters(key, chapters);
  }
  userLib(uid)[key] ||= { addedAt: new Date().toISOString() };
  save();
  return key;
}

// Quita el título de la biblioteca del usuario. Si ya nadie lo sigue, se borran sus datos compartidos.
function remove(uid, key) {
  delete userLib(uid)[key];
  if (db.progress[uid]) delete db.progress[uid][key];
  prune(key);
}

function prune(key) {
  if (!followers(key).length) {
    delete db.manga[key];
    delete db.chapters[key];
    delete db.tracker[key];
    db.updates = db.updates.filter((u) => u.key !== key);
    db.downloads = db.downloads.filter((d) => d.key !== key);
    fs.rmSync(path.join(DL_DIR, safeName(key)), { recursive: true, force: true });
  }
  save();
}

async function refreshChapters(key) {
  const item = db.manga[key];
  if (!item) throw Object.assign(new Error('Nadie sigue este título'), { status: 404 });
  const src = sources.get(item.sourceId);
  const fresh = await src.getChapters(item.mangaId);
  const added = mergeChapters(key, fresh);
  const now = new Date().toISOString();
  for (const c of added) {
    db.updates.unshift({
      key, chapterId: c.id, chapter: c.chapter, title: c.title, lang: c.lang, group: c.group,
      date: c.date, foundAt: now, mangaTitle: item.title, cover: item.cover, sourceId: item.sourceId, mangaId: item.mangaId,
    });
  }
  db.updates = db.updates.slice(0, 2000);
  item.lastCheck = now;
  save();
  return added;
}

function setProgress(uid, key, chapterId, { page, read }) {
  if (!inLibrary(uid, key)) return false;
  if (!(db.chapters[key] || []).some((c) => c.id === chapterId)) return false;
  const p = (userProg(uid, key)[chapterId] ||= { read: false, lastPage: 0 });
  if (Number.isInteger(page) && page >= 0) p.lastPage = page;
  if (typeof read === 'boolean') p.read = read;
  userLib(uid)[key].lastReadAt = new Date().toISOString();
  save();
  return true;
}

function markMany(uid, key, chapterIds, read) {
  if (!inLibrary(uid, key)) throw Object.assign(new Error('No está en tu biblioteca'), { status: 404 });
  const set = Array.isArray(chapterIds) ? new Set(chapterIds) : null;
  const prog = userProg(uid, key);
  for (const c of db.chapters[key] || []) {
    if (set && !set.has(c.id)) continue;
    (prog[c.id] ||= { read: false, lastPage: 0 }).read = read;
  }
  save();
}

function summary(uid, key) {
  const item = db.manga[key];
  const chs = chaptersFor(uid, key);
  const t = db.tracker[key];
  const sourceLatest = latestNumber(chs);
  const muLatest = t ? num(t.muLatest) : NaN;
  const entry = db.libraries[uid]?.[key] || {};
  return {
    ...item,
    description: undefined,
    sourceName: sourceName(item.sourceId),
    addedAt: entry.addedAt, lastReadAt: entry.lastReadAt,
    unread: chs.filter((c) => !c.read && !c.removed && !c.external).length,
    total: chs.length,
    sourceLatest,
    muLatest: Number.isNaN(muLatest) ? null : muLatest,
    behind: sourceLatest !== null && !Number.isNaN(muLatest) ? Math.max(0, +(muLatest - sourceLatest).toFixed(1)) : null,
  };
}

function sourceName(id) {
  try { return sources.get(id).name; } catch { return `${id} (desactivada)`; }
}

const libraryOf = (uid) => Object.keys(userLib(uid)).filter((k) => db.manga[k]);

module.exports = {
  keyOf, num, latestNumber, sourceName, sortChapters, downloadDir, DL_DIR, safeName, inLibrary, followers, libraryOf,
  getMangaDetail, add, remove, prune, refreshChapters, setProgress, markMany, summary, chaptersFor,
};
