'use strict';
// Fuente MangaDex mediante su API pública oficial (https://api.mangadex.org/docs/).
// Reglas de MangaDex: acreditar a los grupos de traducción y no hacer más de ~5 req/s.
const { fetchJson, qs } = require('../net');
const { db } = require('../db');

const API = 'https://api.mangadex.org';
const RATINGS = ['safe', 'suggestive', 'erotica'];
const ORIGINAL = { manga: ['ja'], manhwa: ['ko'], manhua: ['zh', 'zh-hk'] };
const PAGE = 24;

const img = (u) => `/img?u=${encodeURIComponent(u)}`;

function pickTitle(attr) {
  const t = attr.title || {};
  const alt = attr.altTitles || [];
  const altIn = (l) => (alt.find((a) => a[l]) || {})[l];
  return t.en || altIn('en') || t['ja-ro'] || t['ko-ro'] || t['zh-ro'] || Object.values(t)[0] || 'Sin título';
}

function pickDesc(attr) {
  const d = attr.description || {};
  for (const l of db.settings.languages) if (d[l]) return d[l];
  return d.en || Object.values(d)[0] || '';
}

function mapManga(m) {
  const a = m.attributes;
  const rel = (type) => (m.relationships || []).filter((r) => r.type === type);
  const cover = rel('cover_art')[0]?.attributes?.fileName;
  return {
    id: m.id,
    title: pickTitle(a),
    altTitles: (a.altTitles || []).map((x) => Object.values(x)[0]).slice(0, 40),
    cover: cover ? img(`https://uploads.mangadex.org/covers/${m.id}/${cover}.256.jpg`) : null,
    description: pickDesc(a),
    author: rel('author').map((r) => r.attributes?.name).filter(Boolean).join(', '),
    status: a.status || '',
    year: a.year || null,
    originalLanguage: a.originalLanguage,
    tags: (a.tags || []).map((t) => t.attributes?.name?.en).filter(Boolean),
    lastChapter: a.lastChapter || null,
    languages: a.availableTranslatedLanguages || [],
    url: `https://mangadex.org/title/${m.id}`,
  };
}

async function list(params, page) {
  const data = await fetchJson(`${API}/manga?${qs({
    limit: PAGE,
    offset: page * PAGE,
    'includes[]': ['cover_art'],
    'contentRating[]': RATINGS,
    'availableTranslatedLanguage[]': db.settings.languages,
    ...params,
  })}`);
  return {
    items: data.data.map(mapManga),
    hasMore: data.offset + data.limit < Math.min(data.total, 10000),
  };
}

function mapChapter(c) {
  const a = c.attributes;
  return {
    id: c.id,
    chapter: a.chapter,
    volume: a.volume,
    title: a.title || '',
    lang: a.translatedLanguage,
    group: (c.relationships || []).filter((r) => r.type === 'scanlation_group')
      .map((r) => r.attributes?.name).filter(Boolean).join(' & '),
    date: a.publishAt || a.readableAt || a.createdAt,
    pages: a.pages,
    external: a.externalUrl || null,
  };
}

module.exports = {
  id: 'mangadex',
  name: 'MangaDex',
  description: 'API pública oficial de MangaDex',
  features: { browse: true, search: true, types: true, compare: true },

  async browse({ kind = 'popular', type, page = 0 }) {
    const order = kind === 'latest' ? { 'order[latestUploadedChapter]': 'desc' } : { 'order[followedCount]': 'desc' };
    return list({ ...order, 'originalLanguage[]': ORIGINAL[type] }, page);
  },

  async search(q, { type, page = 0 } = {}) {
    return list({ title: q, 'order[relevance]': 'desc', 'originalLanguage[]': ORIGINAL[type] }, page);
  },

  async getManga(id) {
    const data = await fetchJson(`${API}/manga/${encodeURIComponent(id)}?${qs({ 'includes[]': ['cover_art', 'author'] })}`);
    return mapManga(data.data);
  },

  async getChapters(id, { languages } = {}) {
    const out = [];
    const limit = 500;
    for (let offset = 0; offset < 10000; offset += limit) {
      const data = await fetchJson(`${API}/manga/${encodeURIComponent(id)}/feed?${qs({
        limit,
        offset,
        'translatedLanguage[]': languages || db.settings.languages,
        'contentRating[]': [...RATINGS, 'pornographic'],
        'includes[]': ['scanlation_group'],
        'order[volume]': 'desc',
        'order[chapter]': 'desc',
        includeFuturePublishAt: 0,
      })}`);
      out.push(...data.data.map(mapChapter));
      if (offset + limit >= data.total) break;
    }
    return out;
  },

  async getPages(mangaId, chapterId) {
    const data = await fetchJson(`${API}/at-home/server/${encodeURIComponent(chapterId)}`);
    const saver = db.settings.dataSaver;
    const files = saver ? data.chapter.dataSaver : data.chapter.data;
    if (!files || !files.length) {
      throw new Error('Este capítulo no tiene páginas en MangaDex (puede ser un enlace externo a la web oficial).');
    }
    return files.map((f) => img(`${data.baseUrl}/${saver ? 'data-saver' : 'data'}/${data.chapter.hash}/${f}`));
  },

  // Último capítulo realmente disponible en cada idioma (se leen todos los capítulos:
  // el campo availableTranslatedLanguages de MangaDex a veces está desactualizado).
  async compareLanguages(id) {
    const manga = await this.getManga(id);
    const all = await this.getChapters(id, { languages: [] });
    const num = (c) => {
      const m = String(c.chapter ?? '').match(/\d+(?:\.\d+)?/g);
      return m ? Math.max(...m.map(Number)) : -1;
    };
    const byLang = new Map();
    for (const c of all) {
      const row = byLang.get(c.lang) || { lang: c.lang, chapter: null, n: -1, date: null, group: '', total: 0, external: 0 };
      row.total++;
      if (c.external) row.external++;
      const n = num(c);
      if (n > row.n || (n === row.n && String(c.date) > String(row.date))) Object.assign(row, { n, chapter: c.chapter, date: c.date, group: c.group });
      byLang.set(c.lang, row);
    }
    const rows = [...byLang.values()].sort((a, b) => b.n - a.n || b.total - a.total).map(({ n, ...r }) => r);
    const stale = manga.languages.filter((l) => !byLang.has(l));
    return { lastChapter: manga.lastChapter, rows, staleLanguages: stale };
  },
};
