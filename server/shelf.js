'use strict';
// Biblioteca de cada usuario: series que sigue, enlaces a las webs donde se publican,
// el capítulo por el que va y el último capítulo detectado en cada web.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { db, save, DATA_DIR } = require('./db');
const { fetchPage, normalizeUrl } = require('./fetchpage');
const { detect, compileUserRegex, diagnose } = require('./detect');
const connectors = require('./connectors');

const httpError = (status, message) => Object.assign(new Error(message), { status });
const now = () => new Date().toISOString();
const STATUSES = ['reading', 'plan', 'paused', 'completed', 'dropped'];
const MAX_SERIES = 3000;
const MAX_EVENTS = 3000;

const hostOf = (url) => normalizeUrl(url).hostname.toLowerCase().replace(/^www\./, '');
const cleanTitle = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 200);

function chapterValue(v, name = 'capítulo') {
  if (v === null || v === '' || v === undefined) return null;
  const n = Number(String(v).replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > 20000) throw httpError(400, `Número de ${name} no válido`);
  return Math.round(n * 100) / 100;
}
const optUrl = (u) => { if (!u) return null; try { return normalizeUrl(u).href; } catch { return null; } };

// ---------- Portada manual ----------
// La portada que subes tú se guarda como archivo en DATA_DIR/covers y tiene prioridad sobre la de la web.
const COVER_DIR = path.join(DATA_DIR, 'covers');
const MAX_COVER = 2 * 1024 * 1024;
const COVER_TYPES = ['jpg', 'png', 'webp', 'gif'];
const coverPath = (id, ext) => path.join(COVER_DIR, `${id}.${ext}`);

// El tipo se decide por los primeros bytes, nunca por lo que diga el navegador (y SVG queda fuera a propósito).
function sniffImage(b) {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (b.toString('latin1', 0, 3) === 'GIF') return 'gif';
  return null;
}
function removeCoverFile(s) {
  if (s.coverFile) { try { fs.unlinkSync(coverPath(s.id, s.coverFile)); } catch { /* ya no estaba */ } }
  delete s.coverFile;
  delete s.coverAt;
}
const coverOf = (s) => (s.coverFile ? `/api/series/${s.id}/cover?v=${s.coverAt}` : s.cover);

// ---------- Sitios ----------
function siteFor(uid, url) {
  const host = hostOf(url);
  let site = Object.values(db.sites).find((s) => s.uid === uid && s.host === host);
  if (!site) {
    const id = crypto.randomUUID();
    site = db.sites[id] = { id, uid, host, name: host, check: 'auto', pattern: '' };
  }
  return site;
}
function ownSite(uid, id) {
  const s = db.sites[id];
  if (!s || s.uid !== uid) throw httpError(404, 'Sitio no encontrado');
  return s;
}
function listSites(uid) {
  const counts = {};
  for (const s of Object.values(db.series)) if (s.uid === uid) for (const l of s.links) counts[l.siteId] = (counts[l.siteId] || 0) + 1;
  return Object.values(db.sites).filter((s) => s.uid === uid)
    .map((s) => ({ ...s, links: counts[s.id] || 0 }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
function updateSite(uid, id, body) {
  const s = ownSite(uid, id);
  // Se valida todo antes de tocar nada, para no dejar el sitio a medias si algo falla.
  const check = body.check !== undefined ? body.check : s.check;
  if (!['auto', 'regex', 'off'].includes(check)) throw httpError(400, 'Modo de comprobación no válido');
  const pattern = body.pattern !== undefined ? (body.pattern ? compileUserRegex(body.pattern) : '') : s.pattern;
  if (check === 'regex' && !pattern) throw httpError(400, 'El modo «expresión» necesita una expresión');
  if (body.name !== undefined) s.name = cleanTitle(body.name) || s.host;
  s.check = check;
  s.pattern = pattern;
  save();
  return s;
}
function deleteSite(uid, id) {
  ownSite(uid, id);
  for (const s of Object.values(db.series)) if (s.uid === uid) s.links = s.links.filter((l) => l.siteId !== id);
  delete db.sites[id];
  save();
}
// Lee título, portada y último capítulo de una URL. Si la web tiene conector (datos JSON propios) se usa ese,
// salvo que el usuario haya puesto su propia expresión en el sitio; si no, se analiza el HTML.
async function inspect(url, site) {
  const c = site?.check === 'regex' ? null : connectors.find(url);
  if (c) return { ...(await c.fetch(url)), url, connector: c.name };
  const page = await fetchPage(url);
  return detect(page.html, page.url.href, site);
}

async function testSite(uid, id, url, override) {
  const s = { ...ownSite(uid, id), ...(override || {}) };
  if (s.check === 'regex') compileUserRegex(s.pattern);
  return inspect(url, s);
}

// Regla de detección del sitio de una URL (la extensión la aplica en tu navegador).
function ruleFor(uid, url) {
  let host;
  try { host = hostOf(url); } catch { return { check: 'auto', pattern: '' }; }
  const s = Object.values(db.sites).find((x) => x.uid === uid && x.host === host);
  return { check: s?.check || 'auto', pattern: s?.check === 'regex' ? s.pattern : '' };
}

// Diagnóstico de una URL: qué recibe el servidor y por qué detecta (o no) el último capítulo.
// check/pattern permiten probar una regla antes de guardarla.
async function diagnoseUrl(uid, url, override = {}) {
  const u = normalizeUrl(url).href;
  const host = hostOf(u);
  const saved = Object.values(db.sites).find((s) => s.uid === uid && s.host === host);
  const site = { check: 'auto', pattern: '', ...(saved || {}) };
  if (override.check) site.check = override.check;
  if (override.pattern !== undefined) site.pattern = override.pattern;
  if (site.check === 'regex') compileUserRegex(site.pattern);
  const t0 = Date.now();
  const conn = site.check === 'regex' ? null : connectors.find(u);
  if (conn) {
    try {
      const d = await conn.fetch(u);
      const ok = d.latest !== null;
      return {
        url: u, verdict: ok ? 'ok' : 'empty', ms: Date.now() - t0, siteName: saved?.name || host, siteId: saved?.id || null,
        hints: [ok ? `Conector de ${conn.name}: lee los datos de la serie directamente, sin analizar el HTML. Último capítulo ${d.latest}.`
          : `El conector de ${conn.name} no encontró capítulos en esta serie.`],
        suggestions: [], candidates: [], title: d.title, result: { latest: d.latest, latestUrl: d.latestUrl, mode: 'connector' },
      };
    } catch (e) {
      return { url: u, verdict: 'unreachable', hints: [`Conector de ${conn.name}: ${e.message}`], suggestions: [], candidates: [], ms: Date.now() - t0 };
    }
  }
  let page;
  try { page = await fetchPage(u, { raw: true }); } catch (e) {
    return { url: u, verdict: 'unreachable', hints: [e.message, 'El servidor no llega a esa web. Comprueba desde el servidor: curl -sI ' + u], suggestions: [], candidates: [], ms: Date.now() - t0 };
  }
  return { ...diagnose(page, page.url.href, site, Date.now() - t0), siteName: saved?.name || host, siteId: saved?.id || null };
}

// ---------- Series ----------
function ownSeries(uid, id) {
  const s = db.series[id];
  if (!s || s.uid !== uid) throw httpError(404, 'Serie no encontrada');
  return s;
}

function view(s) {
  const links = s.links.map((l) => {
    const site = db.sites[l.siteId];
    return { ...l, siteName: site?.name || '?', host: site?.host || '', check: site?.check || 'auto' };
  });
  const best = links.reduce((b, l) => (l.latest !== null && (!b || l.latest > b.latest) ? l : b), null);
  const behind = best && s.read !== null ? Math.max(0, Math.round((best.latest - s.read) * 100) / 100) : null;
  return { ...s, cover: coverOf(s), links, best: best ? { linkId: best.id, siteName: best.siteName, latest: best.latest, url: best.latestUrl || best.url } : null, behind };
}

const seriesOf = (uid) => Object.values(db.series).filter((s) => s.uid === uid).map(view);

function createSeries(uid, body) {
  if (Object.values(db.series).filter((s) => s.uid === uid).length >= MAX_SERIES) throw httpError(400, `Máximo ${MAX_SERIES} series`);
  const title = cleanTitle(body.title);
  if (!title) throw httpError(400, 'Falta el título');
  const status = body.status || 'reading';
  if (!STATUSES.includes(status)) throw httpError(400, 'Estado no válido');
  const id = crypto.randomUUID();
  const s = db.series[id] = {
    id, uid, title, cover: optUrl(body.cover), status, read: chapterValue(body.read), readUrl: optUrl(body.readUrl),
    readAt: body.read !== undefined && body.read !== null && body.read !== '' ? now() : null, notes: '', links: [], createdAt: now(), updatedAt: now(),
  };
  if (body.url) {
    try { addLink(uid, id, body); } catch (e) { delete db.series[id]; throw e; }
  }
  save();
  return view(s);
}

function updateSeries(uid, id, body) {
  const s = ownSeries(uid, id);
  if (body.title !== undefined) { const t = cleanTitle(body.title); if (!t) throw httpError(400, 'Falta el título'); s.title = t; }
  if (body.status !== undefined) { if (!STATUSES.includes(body.status)) throw httpError(400, 'Estado no válido'); s.status = body.status; }
  if (body.read !== undefined) { s.read = chapterValue(body.read); s.readAt = now(); if (body.readUrl !== undefined) s.readUrl = optUrl(body.readUrl); }
  if (body.cover !== undefined) { s.cover = optUrl(body.cover); removeCoverFile(s); } // una dirección (o vacío) sustituye a la portada subida
  if (body.notes !== undefined) s.notes = String(body.notes || '').slice(0, 2000);
  s.updatedAt = now();
  save();
  return view(s);
}

// Guarda la imagen subida (bytes en bruto) como portada de la serie.
function setCoverFile(uid, id, buf) {
  const s = ownSeries(uid, id);
  if (!Buffer.isBuffer(buf) || !buf.length) throw httpError(400, 'No llegó ninguna imagen');
  if (buf.length > MAX_COVER) throw httpError(413, `La imagen pesa demasiado (máximo ${MAX_COVER / 1048576} MB)`);
  const ext = sniffImage(buf);
  if (!ext) throw httpError(400, 'Formato no admitido: usa JPG, PNG, WebP o GIF');
  fs.mkdirSync(COVER_DIR, { recursive: true });
  const tmp = coverPath(id, ext) + '.tmp';
  fs.writeFileSync(tmp, buf, { mode: 0o600 });
  removeCoverFile(s);
  fs.renameSync(tmp, coverPath(id, ext));
  s.coverFile = ext;
  s.coverAt = Date.now();
  s.updatedAt = now();
  save();
  return view(s);
}

// Ruta del archivo de la portada subida (o null) para servirlo.
function coverFileOf(uid, id) {
  const s = ownSeries(uid, id);
  return s.coverFile && COVER_TYPES.includes(s.coverFile) ? coverPath(id, s.coverFile) : null;
}

function deleteSeries(uid, id) {
  removeCoverFile(ownSeries(uid, id));
  delete db.series[id];
  db.events = db.events.filter((e) => e.seriesId !== id);
  save();
}

function addLink(uid, seriesId, body) {
  const s = ownSeries(uid, seriesId);
  const url = normalizeUrl(body.url).href;
  for (const other of Object.values(db.series)) {
    if (other.uid === uid && other.links.some((l) => l.url === url)) throw httpError(409, `Ese enlace ya está en «${other.title}»`);
  }
  if (s.links.length >= 30) throw httpError(400, 'Máximo 30 enlaces por serie');
  const site = siteFor(uid, url);
  const link = {
    id: crypto.randomUUID(), siteId: site.id, url, latest: chapterValue(body.latest, 'último capítulo'), latestUrl: optUrl(body.latestUrl),
    checkedAt: body.latest !== undefined && body.latest !== null ? now() : null, changedAt: null, error: null, via: body.via || 'manual', match: [],
  };
  s.links.push(link);
  if (!s.cover && body.cover) s.cover = optUrl(body.cover);
  s.updatedAt = now();
  save();
  return view(s);
}

function ownLink(uid, seriesId, linkId) {
  const s = ownSeries(uid, seriesId);
  const l = s.links.find((x) => x.id === linkId);
  if (!l) throw httpError(404, 'Enlace no encontrado');
  return { s, l };
}

function updateLink(uid, seriesId, linkId, body) {
  const { s, l } = ownLink(uid, seriesId, linkId);
  if (body.latest !== undefined) setLatest(s, l, chapterValue(body.latest, 'último capítulo'), optUrl(body.latestUrl), 'manual');
  save();
  return view(s);
}

function removeLink(uid, seriesId, linkId) {
  const { s } = ownLink(uid, seriesId, linkId);
  s.links = s.links.filter((x) => x.id !== linkId);
  save();
  return view(s);
}

// Guarda el último capítulo de un enlace y registra la novedad si ha subido.
function setLatest(s, l, latest, latestUrl, via) {
  const prev = l.latest;
  if (latest !== null && prev !== null && latest > prev) {
    db.events.unshift({ id: crypto.randomUUID(), uid: s.uid, seriesId: s.id, linkId: l.id, from: prev, to: latest, url: latestUrl || l.url, at: now() });
    if (db.events.length > MAX_EVENTS) db.events.length = MAX_EVENTS;
    l.changedAt = now();
  }
  if (latest !== null) { l.latest = latest; if (latestUrl) l.latestUrl = latestUrl; }
  l.checkedAt = now();
  l.via = via;
  l.error = latest === null ? 'No se encontró ningún número de capítulo en la página' : null;
}

async function checkLink(s, l) {
  const site = db.sites[l.siteId];
  try {
    const d = await inspect(l.url, site);
    setLatest(s, l, d.latest, d.latestUrl, 'server');
    if (!s.cover && d.cover) s.cover = d.cover;
  } catch (e) {
    l.checkedAt = now();
    l.error = e.message;
  }
  save();
}

async function checkSeries(uid, id) {
  const s = ownSeries(uid, id);
  for (const l of s.links) if (db.sites[l.siteId]?.check !== 'off') await checkLink(s, l);
  return view(s);
}

async function preview(uid, url) {
  const u = normalizeUrl(url).href;
  const host = hostOf(u);
  const site = Object.values(db.sites).find((s) => s.uid === uid && s.host === host);
  const existing = matchUrl(uid, u);
  const out = { url: u, host, siteName: site?.name || host, existing: existing ? { id: existing.s.id, title: existing.s.title } : null };
  try {
    return { ...out, ...(await inspect(u, site)), error: null };
  } catch (e) {
    return { ...out, title: '', cover: null, latest: null, latestUrl: null, error: e.message };
  }
}

// ---------- Comprobación periódica ----------
const status = { running: false, done: 0, total: 0, lastRun: null };
let timer = null;

async function checkAll(uid = null) {
  if (status.running) return status;
  const jobs = [];
  for (const s of Object.values(db.series)) {
    if (uid && s.uid !== uid) continue;
    if (s.status === 'completed' || s.status === 'dropped') continue;
    for (const l of s.links) if (db.sites[l.siteId] && db.sites[l.siteId].check !== 'off') jobs.push([s, l]);
  }
  Object.assign(status, { running: true, done: 0, total: jobs.length });
  (async () => {
    // Por hosts en paralelo, cada host en serie (fetchPage ya espacia las peticiones a un mismo host).
    const byHost = {};
    for (const j of jobs) (byHost[db.sites[j[1].siteId].host] ||= []).push(j);
    await Promise.all(Object.values(byHost).map(async (list) => {
      for (const [s, l] of list) {
        if (db.series[s.id] && s.links.includes(l)) await checkLink(s, l);
        status.done++;
      }
    }));
    status.running = false;
    status.lastRun = now();
  })().catch((e) => { status.running = false; console.error('Comprobación:', e.message); });
  return status;
}

function schedule() {
  clearInterval(timer);
  const min = db.settings.checkIntervalMin;
  if (min > 0) timer = setInterval(() => checkAll(), min * 60000);
  if (timer) timer.unref?.();
}

// ---------- Novedades ----------
function eventsOf(uid, limit = 200) {
  const out = [];
  for (const e of db.events) {
    if (e.uid !== uid) continue;
    const s = db.series[e.seriesId];
    if (!s) continue;
    const l = s.links.find((x) => x.id === e.linkId);
    out.push({ ...e, title: s.title, cover: coverOf(s), read: s.read, siteName: l ? db.sites[l.siteId]?.name : '?' });
    if (out.length >= limit) break;
  }
  return out;
}

// ---------- Extensión: reconocer la página que estás leyendo ----------
const GENERIC = new Set(['manga', 'mangas', 'manhwa', 'manhua', 'series', 'serie', 'comic', 'comics', 'obra', 'obras', 'webtoon',
  'webtoons', 'title', 'titles', 'ver', 'leer', 'read', 'reader', 'book', 'books', 'novel', 'es', 'en', 'chapter', 'capitulo', 'episode']);
const pathOf = (url) => { try { return decodeURIComponent(new URL(url).pathname).toLowerCase().replace(/\/+$/, ''); } catch { return ''; } };
function slugOf(path) {
  return path.split('/').filter((p) => p.length >= 4 && !GENERIC.has(p) && !/^\d+$/.test(p))
    .sort((a, b) => b.length - a.length)[0] || null;
}

function matchUrl(uid, url) {
  let host;
  try { host = hostOf(url); } catch { return null; }
  const page = pathOf(url);
  let best = null;
  for (const s of Object.values(db.series)) {
    if (s.uid !== uid) continue;
    for (const l of s.links) {
      if (db.sites[l.siteId]?.host !== host) continue;
      const lp = pathOf(l.url);
      const slug = slugOf(lp);
      let score = 0;
      if (page === lp) score = 4;
      else if (lp && page.startsWith(lp + '/')) score = 3;
      else if ((l.match || []).some((m) => page.startsWith(m))) score = 3;
      else if (slug && page.includes(slug)) score = 1 + slug.length / 1000;
      if (score && (!best || score > best.score)) best = { s, l, score };
    }
  }
  return best;
}

// Lo que envía la extensión al visitar una página de un sitio que sigues.
function report(uid, body) {
  const url = normalizeUrl(body.url).href;
  const m = matchUrl(uid, url);
  if (!m) return { matched: null };
  return applyReport(m, url, body);
}

function applyReport({ s, l, score }, url, body) {
  const chapter = chapterValue(body.chapter);
  const latest = chapterValue(body.latest, 'último capítulo');
  const out = { matched: { id: s.id, title: s.title }, changed: [] };
  if (body.kind === 'chapter' && chapter !== null) {
    if (s.read === null || chapter > s.read || body.force) {
      s.read = chapter; s.readUrl = url; s.readAt = now(); out.changed.push('read');
    }
    if (l.latest === null || chapter > l.latest) { setLatest(s, l, chapter, url, 'ext'); out.changed.push('latest'); }
  }
  if (body.kind === 'series' && latest !== null && score >= 3) {
    if (l.latest !== latest) out.changed.push('latest');
    setLatest(s, l, latest, optUrl(body.latestUrl), 'ext');
  }
  if (!s.cover && body.cover) s.cover = optUrl(body.cover);
  if (out.changed.length) s.updatedAt = now();
  save();
  return { ...out, series: view(s) };
}

// Desde la extensión: guardar progreso en una serie concreta y recordar la ruta para la próxima vez.
function assign(uid, body) {
  const s = ownSeries(uid, body.seriesId);
  const url = normalizeUrl(body.url).href;
  const host = hostOf(url);
  const l = s.links.find((x) => db.sites[x.siteId]?.host === host);
  if (!l) throw httpError(400, `«${s.title}» no tiene ningún enlace de ${host}. Añádelo desde la página de la serie en ese sitio.`);
  const dir = pathOf(url).split('/').slice(0, -1).join('/');
  if (dir && dir.split('/').length > 2 && !l.match.includes(dir)) l.match = [...l.match, dir].slice(-5);
  return applyReport({ s, l, score: 0 }, url, { ...body, force: true });
}

function deleteUserData(uid) {
  for (const [id, s] of Object.entries(db.series)) if (s.uid === uid) { removeCoverFile(s); delete db.series[id]; }
  for (const [id, s] of Object.entries(db.sites)) if (s.uid === uid) delete db.sites[id];
  db.events = db.events.filter((e) => e.uid !== uid);
  save();
}

const countOf = (uid) => Object.values(db.series).filter((s) => s.uid === uid).length;

module.exports = {
  STATUSES, seriesOf, createSeries, updateSeries, deleteSeries, setCoverFile, coverFileOf, MAX_COVER, addLink, updateLink, removeLink, checkSeries, preview,
  listSites, updateSite, deleteSite, testSite, diagnoseUrl, ruleFor, checkAll, schedule, status, eventsOf, matchUrl, report, assign,
  deleteUserData, countOf, ownSeries, view,
};
