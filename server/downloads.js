'use strict';
// Cola de descargas: guarda las páginas de un capítulo en data/downloads para leer sin conexión.
const fs = require('fs');
const path = require('path');
const { db, save } = require('./db');
const lib = require('./library');
const sources = require('./sources');
const proxy = require('./proxy');

const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/avif': '.avif' };
let working = false;

function enqueue(key, chapterIds) {
  const item = db.manga[key];
  if (!item) throw new Error('Añade el manga a una biblioteca antes de descargar');
  if (!Array.isArray(chapterIds)) throw new Error('chapterIds debe ser una lista');
  if (item.sourceId === 'local') throw new Error('Los capítulos locales ya están en tu disco');
  const chs = db.chapters[key] || [];
  let n = 0;
  for (const id of chapterIds) {
    const ch = chs.find((c) => c.id === id);
    if (!ch || ch.downloaded || ch.external) continue;
    if (db.downloads.some((d) => d.key === key && d.chapterId === id && d.status !== 'error')) continue;
    db.downloads = db.downloads.filter((d) => !(d.key === key && d.chapterId === id));
    db.downloads.push({
      key, chapterId: id, chapter: ch.chapter, mangaTitle: item.title, lang: ch.lang,
      status: 'pendiente', progress: 0, total: 0, error: null, addedAt: new Date().toISOString(),
    });
    n++;
  }
  save();
  work();
  return n;
}

async function processOne(job) {
  const item = db.manga[job.key];
  if (!item) throw new Error('El manga ya no está en la biblioteca');
  const src = sources.get(item.sourceId);
  const pages = await src.getPages(item.mangaId, job.chapterId);
  job.total = pages.length;
  const dir = lib.downloadDir(job.key, job.chapterId);
  const tmp = dir + '.part';
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  for (let i = 0; i < pages.length; i++) {
    const { buf, type } = await proxy.resolve(pages[i]);
    const ext = EXT[type.split(';')[0]] || '.jpg';
    fs.writeFileSync(path.join(tmp, String(i + 1).padStart(3, '0') + ext), buf);
    job.progress = i + 1;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(tmp, dir);
  const ch = (db.chapters[job.key] || []).find((c) => c.id === job.chapterId);
  if (ch) ch.downloaded = true;
}

async function work() {
  if (working) return;
  working = true;
  try {
    let job;
    while ((job = db.downloads.find((d) => d.status === 'pendiente'))) {
      job.status = 'descargando';
      try {
        await processOne(job);
        job.status = 'completado';
      } catch (err) {
        job.status = 'error';
        job.error = err.message;
      }
      save();
    }
    // Mantén solo los últimos 50 completados en la lista.
    const done = db.downloads.filter((d) => d.status === 'completado');
    if (done.length > 50) {
      const drop = new Set(done.slice(0, done.length - 50));
      db.downloads = db.downloads.filter((d) => !drop.has(d));
      save();
    }
  } finally {
    working = false;
  }
}

function localPages(key, chapterId) {
  const dir = lib.downloadDir(key, chapterId);
  if (!fs.existsSync(dir)) return null;
  const rel = path.relative(lib.DL_DIR, dir).split(path.sep).map(encodeURIComponent).join('/');
  return fs.readdirSync(dir).sort().map((f) => `/dl/${rel}/${encodeURIComponent(f)}`);
}

function removeDownload(key, chapterId) {
  fs.rmSync(lib.downloadDir(key, chapterId), { recursive: true, force: true });
  const ch = (db.chapters[key] || []).find((c) => c.id === chapterId);
  if (ch) ch.downloaded = false;
  db.downloads = db.downloads.filter((d) => !(d.key === key && d.chapterId === chapterId));
  save();
}

function clearFinished() {
  db.downloads = db.downloads.filter((d) => d.status === 'pendiente' || d.status === 'descargando');
  save();
}

function retry() {
  for (const d of db.downloads) if (d.status === 'error') { d.status = 'pendiente'; d.error = null; }
  save();
  work();
}

// Reanuda trabajos que quedaron a medias si el servidor se cerró.
function resume() {
  for (const d of db.downloads) if (d.status === 'descargando') d.status = 'pendiente';
  work();
}

module.exports = { enqueue, localPages, removeDownload, clearFinished, retry, resume };
