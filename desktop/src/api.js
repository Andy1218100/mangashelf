'use strict';
// Llamadas a /api/ext/* de tu servidor MangaShelf (las mismas que usan la extensión y la app de Android).
const { net } = require('electron');
const prefs = require('./prefs');

async function call(path, body, conf = { server: prefs.server(), token: prefs.get('token') }) {
  if (!conf.server || !conf.token) throw new Error('Configura el servidor y el token en Ajustes');
  let r;
  try {
    r = await net.fetch(`${conf.server}/api/ext${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${conf.token}`, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(25000),
    });
  } catch (e) {
    throw new Error(e.name === 'TimeoutError' ? 'el servidor no respondió a tiempo' : `no se pudo conectar (${e.message})`);
  }
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* no era JSON */ }
  if (!r.ok) throw new Error(data?.error || `HTTP ${r.status}`);
  if (data === null && text.trim() !== 'null') throw new Error('la respuesta no es de un servidor MangaShelf');
  return data;
}

module.exports = { call };
