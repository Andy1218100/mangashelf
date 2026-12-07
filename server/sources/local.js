'use strict';
// Fuente "Biblioteca local": lee carpetas del disco.
// Estructura: <ruta>/<Serie>/<Capítulo (carpeta de imágenes o .cbz/.zip)>
// Opcional: <Serie>/cover.jpg y <Serie>/details.json { "description", "author", "status" }
const fs = require('fs');
const path = require('path');
const zip = require('../zip');
const { db } = require('../db');

const IMG = /\.(jpe?g|png|webp|gif|avif)$/i;
const ARCHIVE = /\.(cbz|zip)$/i;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const root = () => path.resolve(db.settings.localPath);

// Resuelve una ruta impidiendo salir de la carpeta raíz.
function safe(...parts) {
  const base = root();
  const p = path.resolve(base, ...parts);
  if (p !== base && !p.startsWith(base + path.sep)) throw new Error('Ruta no permitida');
  return p;
}

function parseNumber(name) {
  const base = name.replace(ARCHIVE, '');
  const m = base.match(/(?:ch(?:apter)?|cap(?:[ií]tulo)?|ep(?:isode)?|c)[\s._-]*(\d+(?:\.\d+)?)/i)
    || base.match(/(\d+(?:\.\d+)?)(?!.*\d)/);
  return m ? m[1] : null;
}

function readDetails(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'details.json'), 'utf8')); } catch { return {}; }
}

function seriesDirs() {
  if (!fs.existsSync(root())) return [];
  return fs.readdirSync(root(), { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort(collator.compare);
}

const coverUrl = (id) => `/local/cover?m=${encodeURIComponent(id)}`;

function toItem(id) {
  return { id, title: id, cover: coverUrl(id) };
}

module.exports = {
  id: 'local',
  name: 'Biblioteca local',
  description: 'Carpetas y archivos CBZ en tu disco',
  features: { browse: true, search: true, types: false },

  async browse() {
    return { items: seriesDirs().map(toItem), hasMore: false };
  },

  async search(q) {
    const n = q.toLowerCase();
    return { items: seriesDirs().filter((d) => d.toLowerCase().includes(n)).map(toItem), hasMore: false };
  },

  async getManga(id) {
    const dir = safe(id);
    if (!fs.existsSync(dir)) throw new Error('La serie no existe en la carpeta local');
    const d = readDetails(dir);
    return {
      id,
      title: d.title || id,
      cover: coverUrl(id),
      description: d.description || '',
      author: d.author || '',
      status: d.status || '',
      tags: d.tags || [],
      url: null,
    };
  },

  async getChapters(id) {
    const dir = safe(id);
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => (e.isDirectory() && !e.name.startsWith('.')) || ARCHIVE.test(e.name))
      .map((e) => {
        const st = fs.statSync(path.join(dir, e.name));
        return {
          id: e.name,
          chapter: parseNumber(e.name),
          volume: null,
          title: e.name.replace(ARCHIVE, ''),
          lang: '',
          group: '',
          date: st.mtime.toISOString(),
        };
      });
  },

  async getPages(mangaId, chapterId) {
    const p = safe(mangaId, chapterId);
    const q = (f) => `/local/page?m=${encodeURIComponent(mangaId)}&c=${encodeURIComponent(chapterId)}&f=${encodeURIComponent(f)}`;
    if (ARCHIVE.test(chapterId)) {
      return zip.list(p).filter((n) => IMG.test(n)).sort(collator.compare).map(q);
    }
    return fs.readdirSync(p).filter((n) => IMG.test(n)).sort(collator.compare).map(q);
  },

  // ---- Lectura de archivos para las rutas /local/* ----
  readCover(id) {
    const dir = safe(id);
    const own = fs.readdirSync(dir).find((n) => /^cover\.(jpe?g|png|webp)$/i.test(n));
    if (own) return { file: path.join(dir, own) };
    const first = fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() || ARCHIVE.test(e.name))
      .map((e) => e.name).sort(collator.compare)[0];
    if (!first) return null;
    return this.readPage(id, first, null);
  },

  readPage(mangaId, chapterId, file) {
    const p = safe(mangaId, chapterId);
    if (ARCHIVE.test(chapterId)) {
      const name = file || zip.list(p).filter((n) => IMG.test(n)).sort(collator.compare)[0];
      if (!name) return null;
      const data = zip.read(p, name);
      return data ? { data, name } : null;
    }
    const name = file || fs.readdirSync(p).filter((n) => IMG.test(n)).sort(collator.compare)[0];
    if (!name) return null;
    const f = safe(mangaId, chapterId, name);
    return fs.existsSync(f) ? { file: f } : null;
  },
};
