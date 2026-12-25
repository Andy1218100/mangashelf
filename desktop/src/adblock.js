'use strict';
// Bloqueo de anuncios con las mismas listas públicas que la app de Android (EasyList, EasyPrivacy y uBlock Origin),
// aplicadas a cada petición, a los destinos de ventanas emergentes y redirecciones, y a los elementos de la página.
const fs = require('node:fs');
const path = require('node:path');
const { FiltersEngine, Request } = require('@ghostery/adblocker');

const EL = 'https://raw.githubusercontent.com/easylist/easylist/master/';
const UBO = 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/';
const LISTS = {
  el_adservers: `${EL}easylist/easylist_adservers.txt`,
  el_adservers_popup: `${EL}easylist/easylist_adservers_popup.txt`,
  el_thirdparty: `${EL}easylist/easylist_thirdparty.txt`,
  el_general_block: `${EL}easylist/easylist_general_block.txt`,
  el_general_hide: `${EL}easylist/easylist_general_hide.txt`,
  ep_servers: `${EL}easyprivacy/easyprivacy_trackingservers.txt`,
  ubo_filters: `${UBO}filters.txt`,
  ubo_2020: `${UBO}filters-2020.txt`,
  ubo_badware: `${UBO}badware.txt`,
  ubo_privacy: `${UBO}privacy.txt`,
  ubo_unbreak: `${UBO}unbreak.txt`,
};
const MAX_AGE_MS = 3 * 24 * 3600 * 1000;
const MAX_LIST = 20 * 1024 * 1024;
// Cargadores de anuncios con nombre fijo en la propia web (por ejemplo /slot-20261112.js).
const PATHS = /\/slot-\d{6,8}\.js$/;
const TYPES = { mainFrame: 'main_frame', subFrame: 'sub_frame', stylesheet: 'stylesheet', script: 'script', image: 'image', font: 'font', object: 'object', xhr: 'xmlhttprequest', ping: 'ping', cspReport: 'csp_report', media: 'media', webSocket: 'websocket' };

let hosts = new Set(); // lista corta incluida en la app: sirve desde el primer segundo y sin red
let engine = null;
let popups = null;
let rules = 0;
let updatedAt = 0;
let busy = null;

function setBasic(text, extra) {
  hosts = new Set(text.split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter((l) => l && !l.startsWith('#')));
  for (const x of String(extra || '').toLowerCase().split(/[\s,]+/)) {
    const h = x.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (h) hosts.add(h);
  }
}

/** Reglas marcadas solo para ventanas emergentes ($popup): el motor no las entiende, así que van a uno aparte sin esa marca. */
function popupRules(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const i = line.lastIndexOf('$');
    if (i < 1 || line.startsWith('!') || line.includes('##') || line.includes('#@#')) continue;
    const opts = line.slice(i + 1).split(',');
    if (!opts.includes('popup')) continue;
    // Solo quedan las opciones que hablan del origen; las de tipo de recurso no aplican a una ventana.
    const rest = opts.filter((o) => /^(~?third-party|3p|1p|domain=.*|important)$/.test(o));
    out.push(line.slice(0, i) + (rest.length ? `$${rest.join(',')}` : ''));
  }
  return out;
}

function build(texts) {
  const all = texts.join('\n');
  const e = FiltersEngine.parse(all, { enableCompression: false });
  const p = FiltersEngine.parse(popupRules(all).join('\n'), { loadCosmeticFilters: false });
  const f = e.getFilters();
  const n = f.networkFilters.length + f.cosmeticFilters.length + p.getFilters().networkFilters.length;
  if (!n) return;
  engine = e;
  popups = p;
  rules = n;
}

/** Descarga las listas que falten o estén viejas y vuelve a construir el motor. */
function update(dir, fetchFn, force) {
  busy ||= (async () => {
    fs.mkdirSync(dir, { recursive: true });
    const files = Object.keys(LISTS).map((k) => path.join(dir, `${k}.txt`));
    const age = (f) => { try { return Date.now() - fs.statSync(f).mtimeMs; } catch { return Infinity; } };
    const read = () => files.filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8'));
    if (!engine) { const t = read(); if (t.length) build(t); } // de inmediato con lo que ya había
    let changed = false;
    await Promise.all(Object.entries(LISTS).map(async ([k, url]) => {
      const f = path.join(dir, `${k}.txt`);
      if (!force && age(f) < MAX_AGE_MS) return;
      try {
        const r = await fetchFn(url, { signal: AbortSignal.timeout(60000) });
        const text = r.ok ? await r.text() : '';
        if (!text || text.length > MAX_LIST) return;
        fs.writeFileSync(`${f}.tmp`, text);
        fs.renameSync(`${f}.tmp`, f);
        changed = true;
      } catch { /* se conserva la copia anterior, si la hay */ }
    }));
    if (changed) build(read());
    updatedAt = Math.min(...files.filter((f) => fs.existsSync(f)).map((f) => fs.statSync(f).mtimeMs), Date.now());
  })().catch((e) => console.warn('listas:', e.message)).finally(() => { busy = null; });
  return busy;
}

function status() {
  if (busy) return 'Actualizando listas…';
  if (!engine) return 'Solo la lista básica (las listas completas aún no se han descargado).';
  const days = Math.floor((Date.now() - updatedAt) / 86400000);
  return `${rules.toLocaleString('es')} reglas cargadas (${days <= 0 ? 'hoy' : `hace ${days} d`}) + lista básica.`;
}

function basic(host) {
  if (host.endsWith('.cfd')) return true; // dominios desechables que usan las redes de anuncios
  const p = host.split('.');
  for (let i = 0; i < p.length - 1; i++) if (hosts.has(p.slice(i).join('.'))) return true;
  return false;
}

const parse = (u) => { try { return new URL(u); } catch { return null; } };
const request = (url, sourceUrl, type) => Request.fromRawDetails({ url, sourceUrl, type });

/** Petición de un recurso de la página (imagen, script…). */
function blocked(url, pageUrl, resourceType) {
  const u = parse(url);
  if (!u || !/^(https?|wss?):$/.test(u.protocol)) return false;
  if (basic(u.hostname) || PATHS.test(u.pathname)) return true;
  return !!engine && engine.match(request(url, pageUrl, TYPES[resourceType] || 'other')).match;
}

/** Destino de una ventana emergente o de una redirección. También cuenta lo que las listas marcan solo como popup. */
function blockedPopup(url, openerUrl) {
  const u = parse(url);
  if (!u || !/^https?:$/.test(u.protocol)) return false;
  if (basic(u.hostname)) return true;
  if (!engine) return false;
  const r = request(url, openerUrl, 'sub_frame');
  return engine.match(r).match || popups.match(r).match;
}

/** CSS que oculta los anuncios de esta página. dom = { classes, ids, hrefs } presentes en ella. */
function cosmetics(pageUrl, dom) {
  if (!engine) return '';
  const r = request(pageUrl, pageUrl, 'main_frame');
  return engine.getCosmeticsFilters({ url: pageUrl, hostname: r.hostname, domain: r.domain, ...dom, getInjectionRules: false, getExtendedRules: false }).styles;
}

module.exports = { setBasic, popupRules, build, update, status, blocked, blockedPopup, cosmetics };
