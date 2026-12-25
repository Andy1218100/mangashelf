'use strict';
// Funciones puras sobre direcciones (sin Electron, para poder probarlas con node --test).
const { getDomain } = require('tldts-experimental');

const parse = (u) => { try { return new URL(u); } catch { return null; } };
const isHttp = (u) => /^https?:\/\//i.test(u || '');
const hostOf = (u) => (parse(u)?.hostname || '').toLowerCase();
const originOf = (u) => (isHttp(u) ? parse(u)?.origin || '' : '');

const isOlympus = (h) => /^(www\.)?olympusxyz\.com$/.test(h || '') || /^zonaolympus\./.test(h || '');
const isManhwaweb = (h) => /^(www\.)?manhwaweb\.com$/.test(h || '');
const isSignIn = (h) => h === 'accounts.google.com' || h === 'accounts.youtube.com';

/** Dominio de registro, para decidir si dos direcciones son del mismo sitio. */
function siteOf(host) {
  if (isOlympus(host)) return 'olympusxyz.com'; // Olympus usa muchos dominios: cuentan como uno
  return getDomain(host) || host;
}
const sameSite = (a, b) => { const x = siteOf(hostOf(a)); return !!x && x === siteOf(hostOf(b)); };

/** Lo que se escribe en la barra: dirección, dominio suelto o búsqueda. */
function normalize(input) {
  const s = String(input || '').trim();
  if (!s) return '';
  if (isHttp(s)) return s;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[\da-f:]+\])(:\d+)?(\/|$)/i.test(s)) return `http://${s}`;
  if (!/\s/.test(s) && s.includes('.')) return `https://${s}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(s)}`;
}

/**
 * Dirección del servidor tal como se escribe en Ajustes. Solo se conserva el origen: si se pega la dirección de una
 * página de la web (https://servidor/#/serie/…), las llamadas a /api acabarían en «/».
 */
function cleanServer(input) {
  const s = String(input || '').trim();
  if (!s) return '';
  return originOf(isHttp(s) ? s : `https://${s}`) || s;
}

/** Funciones de common.js que listan y leen las series de un catálogo. */
function listFunctions(host) {
  if (/^(www\.)?lector-mangas\.lat$/.test(host || '')) return { scan: 'scanLectorMangaSeries', read: 'readLectorMangaSeries' };
  if (isOlympus(host)) return { scan: 'scanOlympusSeries', read: 'readOlympusSeries' };
  return null;
}

module.exports = { isHttp, hostOf, originOf, isOlympus, isManhwaweb, isSignIn, siteOf, sameSite, normalize, cleanServer, listFunctions };
