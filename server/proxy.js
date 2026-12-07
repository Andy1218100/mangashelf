'use strict';
// Proxy de imágenes con lista blanca de hosts (evita SSRF) y caché en disco para portadas.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { fetchBuffer } = require('./net');
const { DATA_DIR } = require('./db');

const CACHE_DIR = path.join(DATA_DIR, 'cache');
fs.mkdirSync(CACHE_DIR, { recursive: true });

function allowed(u) {
  if (u.protocol !== 'https:') return false;
  const h = u.hostname;
  return h === 'uploads.mangadex.org' || h.endsWith('.mangadex.network') || h === 'cdn.mangaupdates.com';
}
// Solo se cachean portadas; las páginas de capítulos se sirven sin guardar (para eso están las descargas).
const cacheable = (u) => u.hostname === 'uploads.mangadex.org' && u.pathname.startsWith('/covers/')
  || u.hostname === 'cdn.mangaupdates.com';

function unwrap(src) {
  if (src.startsWith('/img?')) return new URLSearchParams(src.slice(5)).get('u');
  return src;
}

async function get(raw) {
  let u;
  try { u = new URL(raw); } catch { throw Object.assign(new Error('URL inválida'), { status: 400 }); }
  if (!allowed(u)) throw Object.assign(new Error('Host no permitido'), { status: 403 });
  if (cacheable(u)) {
    const id = crypto.createHash('sha1').update(u.href).digest('hex');
    const file = path.join(CACHE_DIR, id);
    if (fs.existsSync(file) && fs.existsSync(file + '.type')) {
      return { buf: fs.readFileSync(file), type: fs.readFileSync(file + '.type', 'utf8'), cached: true };
    }
    const r = await fetchBuffer(u.href);
    fs.writeFileSync(file, r.buf);
    fs.writeFileSync(file + '.type', r.type);
    return r;
  }
  return fetchBuffer(u.href);
}

// Resuelve cualquier URL de página que devuelven las fuentes (/img?u=… o /srcimg/<fuente>?p=…).
// Solo se devuelven imágenes: así un usuario no puede usar las credenciales de una fuente
// configurada por el admin para leer otras rutas de ese servidor.
async function resolve(src) {
  let r;
  if (src.startsWith('/img?')) {
    r = await get(unwrap(src));
  } else if (src.startsWith('/srcimg/')) {
    const u = new URL(src, 'http://local');
    const sid = decodeURIComponent(u.pathname.split('/')[2] || '');
    const source = require('./sources').get(sid);
    if (!source.image) throw Object.assign(new Error('La fuente no sirve imágenes'), { status: 404 });
    r = await source.image(u.searchParams.get('p'));
  } else {
    throw Object.assign(new Error('URL de imagen no soportada'), { status: 400 });
  }
  if (!/^image\//i.test(r.type)) throw Object.assign(new Error('La respuesta no es una imagen'), { status: 502 });
  return r;
}

module.exports = { get, unwrap, resolve };
