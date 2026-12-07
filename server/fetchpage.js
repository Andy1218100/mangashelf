'use strict';
// Descarga de páginas web que añade el usuario, con protección SSRF:
// cada dirección resuelta (también tras redirecciones) se valida en el momento de conectar,
// así un nombre que apunte a la red local o a este equipo no sirve para espiar servicios internos.
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const zlib = require('zlib');
const { db } = require('./db');

const UA = 'Mozilla/5.0 (compatible; MangaShelf/2.0; +self-hosted library tracker)';
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT = 15000;
const GAP_MS = 3000; // separación mínima entre peticiones al mismo host

const httpError = (status, message) => Object.assign(new Error(message), { status });

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 198 && (b === 18 || b === 19));
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7));
  return v === '::' || v === '::1' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith('ff');
}

function safeLookup(hostname, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  dns.lookup(hostname, { all: true, family: opts.family || 0 }, (err, addrs) => {
    if (err) return cb(err);
    if (!db.settings.allowPrivateHosts) {
      const bad = addrs.find((a) => isPrivateIp(a.address));
      if (bad) return cb(httpError(400, `${hostname} apunta a una dirección privada (${bad.address}); el administrador puede permitirlo en Admin → Servidor`));
    }
    if (opts.all) return cb(null, addrs);
    cb(null, addrs[0].address, addrs[0].family);
  });
}

const lastHit = new Map();
async function throttle(host, gap = GAP_MS) {
  const wait = (lastHit.get(host) || 0) + gap - Date.now();
  lastHit.set(host, Date.now() + Math.max(wait, 0));
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

function normalizeUrl(input) {
  let u;
  try { u = new URL(String(input || '').trim()); } catch { throw httpError(400, 'URL no válida'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw httpError(400, 'Solo se admiten direcciones http o https');
  if (u.username || u.password) throw httpError(400, 'La URL no puede llevar usuario ni contraseña');
  u.hash = '';
  return u;
}

// raw = true (diagnóstico): devuelve también las respuestas de error con su código y su cuerpo.
function once(u, raw = false) {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u, {
      lookup: safeLookup,
      timeout: TIMEOUT,
      headers: {
        'User-Agent': UA, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
        'Accept-Language': 'es,en;q=0.7', 'Accept-Encoding': 'gzip, deflate, br',
      },
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        return resolve({ redirect: new URL(res.headers.location, u) });
      }
      const type = String(res.headers['content-type'] || '');
      const meta = { status: res.statusCode, type: type.split(';')[0], server: String(res.headers.server || '').slice(0, 60) };
      if (raw && type && !/html|xml|text|json/.test(type)) { res.resume(); return resolve({ html: '', url: u, ...meta }); }
      if (!raw && (res.statusCode === 403 || res.statusCode === 503 || res.statusCode === 429)) {
        res.resume();
        return reject(httpError(502, `${u.hostname} bloquea las comprobaciones automáticas (HTTP ${res.statusCode}). Usa la extensión del navegador para este sitio.`));
      }
      if (!raw && res.statusCode >= 400) { res.resume(); return reject(httpError(502, `${u.hostname} respondió HTTP ${res.statusCode}`)); }
      if (!raw && type && !/html|xml|text/.test(type)) { res.resume(); return reject(httpError(502, `No es una página web (${type.split(';')[0]})`)); }
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      const stream = enc === 'gzip' ? res.pipe(zlib.createGunzip()) : enc === 'deflate' ? res.pipe(zlib.createInflate())
        : enc === 'br' ? res.pipe(zlib.createBrotliDecompress()) : res;
      const chunks = [];
      let size = 0;
      stream.on('data', (c) => {
        size += c.length;
        if (size > MAX_BYTES) { req.destroy(); reject(httpError(502, 'La página es demasiado grande')); } else chunks.push(c);
      });
      stream.on('end', () => resolve({ html: Buffer.concat(chunks).toString('utf8'), url: u, ...meta }));
      stream.on('error', (e) => reject(httpError(502, `Error leyendo ${u.hostname}: ${e.message}`)));
    });
    req.on('timeout', () => req.destroy(httpError(504, `${u.hostname} no respondió en ${TIMEOUT / 1000} s`)));
    req.on('error', (e) => reject(e.status ? e : httpError(502, `No se pudo conectar con ${u.hostname}: ${e.code || e.message}`)));
  });
}

// Con una IP literal Node no llama a lookup, así que se valida aquí.
function checkLiteral(u) {
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !db.settings.allowPrivateHosts && isPrivateIp(host)) {
    throw httpError(400, `${host} es una dirección privada; el administrador puede permitirlo en Admin → Servidor`);
  }
}

async function fetchPage(input, { raw = false } = {}) {
  let u = normalizeUrl(input);
  const redirects = [];
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    checkLiteral(u);
    await throttle(u.hostname);
    const r = await once(u, raw);
    if (!r.redirect) return { ...r, redirects };
    u = normalizeUrl(r.redirect.href);
    redirects.push(u.href);
  }
  throw httpError(502, 'Demasiadas redirecciones');
}

// Descarga una imagen (portada) como bytes, con las mismas protecciones que las páginas (SSRF, tamaño, redirecciones).
// referer: algunas webs solo sirven sus imágenes si la petición «viene» de ellas, como haría un navegador.
const IMG_GAP_MS = 600;
function onceImage(u, maxBytes, referer) {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u, {
      lookup: safeLookup,
      timeout: TIMEOUT,
      headers: { 'User-Agent': UA, Accept: 'image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5', ...(referer ? { Referer: referer } : {}) },
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        return resolve({ redirect: new URL(res.headers.location, u) });
      }
      if (res.statusCode >= 400) {
        res.resume();
        return reject(httpError(502, `${u.hostname} respondió HTTP ${res.statusCode}${[403, 429, 503].includes(res.statusCode) ? ' (bloquea las descargas automáticas)' : ''}`));
      }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(); reject(httpError(502, 'La imagen es demasiado grande')); } else chunks.push(c);
      });
      res.on('end', () => resolve({ buffer: Buffer.concat(chunks) }));
      res.on('error', (e) => reject(httpError(502, `Error leyendo ${u.hostname}: ${e.message}`)));
    });
    req.on('timeout', () => req.destroy(httpError(504, `${u.hostname} no respondió en ${TIMEOUT / 1000} s`)));
    req.on('error', (e) => reject(e.status ? e : httpError(502, `No se pudo conectar con ${u.hostname}: ${e.code || e.message}`)));
  });
}

async function fetchImage(input, maxBytes, referer) {
  let u = normalizeUrl(input);
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    checkLiteral(u);
    await throttle(u.hostname, IMG_GAP_MS);
    const r = await onceImage(u, maxBytes, referer);
    if (!r.redirect) return r.buffer;
    u = normalizeUrl(r.redirect.href);
  }
  throw httpError(502, 'Demasiadas redirecciones');
}

module.exports = { fetchPage, fetchImage, normalizeUrl, isPrivateIp };
