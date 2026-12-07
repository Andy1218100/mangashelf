'use strict';
// Tracker: compara el último capítulo de tu fuente con los lanzamientos registrados en
// MangaUpdates (https://api.mangaupdates.com) y busca capítulos nuevos periódicamente.
const { fetchJson } = require('./net');
const { db, save } = require('./db');
const lib = require('./library');

const MU = 'https://api.mangaupdates.com/v1';

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');

async function muSearch(q) {
  const data = await fetchJson(`${MU}/series/search`, { json: { search: q, perpage: 10 } });
  return (data.results || []).map((r) => ({
    id: String(r.record.series_id),
    title: r.record.title,
    type: r.record.type,
    year: r.record.year,
    url: r.record.url,
    image: r.record.image?.url?.thumb || null,
    latestChapter: r.record.latest_chapter || null,
    hitTitle: r.hit_title || null,
  }));
}

// Vinculación automática SOLO si un título (principal o alternativo) coincide exactamente.
// Si no, se guarda una sugerencia y el usuario confirma el vínculo a mano.
async function autoLink(key) {
  const item = db.manga[key];
  const names = new Set([item.title, ...(item.altTitles || [])].map(norm).filter(Boolean));
  const results = await muSearch(item.title);
  const wanted = { ko: 'Manhwa', ja: 'Manga', zh: 'Manhua' }[item.originalLanguage];
  const exact = results.filter((r) => names.has(norm(r.title)) || names.has(norm(r.hitTitle)));
  const pick = exact.find((r) => !wanted || r.type === wanted) || exact[0];
  if (!pick) {
    item.muSuggestion = results[0] ? { id: results[0].id, title: results[0].title } : null;
    save();
    return null;
  }
  item.muId = pick.id;
  item.muTitle = pick.title;
  item.muAuto = true;
  item.muSuggestion = null;
  save();
  return pick;
}

function link(key, muId, muTitle) {
  const item = db.manga[key];
  if (!item) throw new Error('No está en la biblioteca');
  item.muId = muId ? String(muId) : null;
  item.muTitle = muId ? muTitle || null : null;
  item.muAuto = false;
  if (!muId) delete db.tracker[key];
  save();
}

async function refreshMU(key) {
  const item = db.manga[key];
  if (!item) throw new Error('No está en la biblioteca');
  if (!item.muId && item.muId !== '') {
    const linked = await autoLink(key);
    if (!linked) { item.muId = ''; save(); return null; } // '' = buscado sin resultado
  }
  if (!item.muId) return null;
  const series = await fetchJson(`${MU}/series/${encodeURIComponent(item.muId)}`);
  const rel = await fetchJson(`${MU}/releases/search`, {
    json: { search: String(item.muId), search_type: 'series', perpage: 25 },
  });
  const releases = (rel.results || []).map((r) => ({
    chapter: r.record.chapter,
    volume: r.record.volume,
    date: r.record.release_date,
  }));
  const top = releases.sort((a, b) => String(b.date).localeCompare(String(a.date)) || lib.num(b.chapter) - lib.num(a.chapter))[0];
  // Editoriales oficiales (originales y traducciones con licencia) con sus notas de avance.
  const publishers = (series.publishers || []).map((p) => ({
    name: p.publisher_name, type: p.type, notes: p.notes || '', url: p.url,
  }));
  db.tracker[key] = {
    muId: item.muId,
    muTitle: series.title,
    url: series.url,
    image: series.image?.url?.thumb || null,
    muLatest: series.latest_chapter || null,
    muStatus: String(series.status || '').split('\n')[0].trim(),
    completed: !!series.completed,
    licensed: !!series.licensed,
    lastRelease: top || null,
    publishers,
    checkedAt: new Date().toISOString(),
  };
  save();
  return db.tracker[key];
}

// ---- Comprobación global ----
const status = { running: false, done: 0, total: 0, current: null, startedAt: null, finishedAt: null, newChapters: 0, errors: [] };

async function checkAll({ withMU = true } = {}) {
  if (status.running) return status;
  const keys = Object.keys(db.manga);
  Object.assign(status, { running: true, done: 0, total: keys.length, current: null, startedAt: new Date().toISOString(), newChapters: 0, errors: [] });
  (async () => {
    for (const key of keys) {
      if (!db.manga[key]) { status.done++; continue; }
      status.current = db.manga[key].title;
      try {
        const added = await lib.refreshChapters(key);
        status.newChapters += added.length;
        if (added.length && db.settings.autoDownload) {
          require('./downloads').enqueue(key, added.map((c) => c.id));
        }
      } catch (err) {
        status.errors.push({ title: db.manga[key]?.title, error: err.message });
      }
      if (withMU) {
        try { await refreshMU(key); } catch (err) {
          status.errors.push({ title: db.manga[key]?.title, error: 'MangaUpdates: ' + err.message });
        }
      }
      status.done++;
    }
    Object.assign(status, { running: false, current: null, finishedAt: new Date().toISOString() });
    save();
  })();
  return status;
}

let timer = null;
function schedule() {
  clearInterval(timer);
  const min = Number(db.settings.updateIntervalMin) || 0;
  if (min >= 15) timer = setInterval(() => checkAll(), min * 60 * 1000);
}

function rows(uid) {
  return lib.libraryOf(uid).map((key) => {
    const s = lib.summary(uid, key);
    const t = db.tracker[key] || null;
    let state = 'sin-vincular';
    if (t) {
      if (s.muLatest === null || s.sourceLatest === null) state = 'desconocido';
      else state = s.behind > 0 ? 'atrasado' : 'al-dia';
    } else if (s.muId === '') state = 'no-encontrado';
    return {
      key, title: s.title, cover: s.cover, sourceId: s.sourceId, mangaId: s.mangaId,
      muId: s.muId, muTitle: s.muTitle, muAuto: !!s.muAuto, muSuggestion: s.muSuggestion || null,
      sourceLatest: s.sourceLatest, muLatest: s.muLatest, behind: s.behind, unread: s.unread,
      state, tracker: t, lastCheck: s.lastCheck,
    };
  });
}

module.exports = { muSearch, autoLink, link, refreshMU, checkAll, status, schedule, rows };
