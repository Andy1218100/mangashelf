'use strict';
// Fuente Komga (https://komga.org) — servidor propio de cómics/manga.
// API: https://komga.org/docs/openapi/komga-api (verificada contra la especificación 1.30.2).
// Autenticación: Basic o cabecera X-API-Key (Komga 1.20+).
const { fetchJson, fetchBuffer } = require('../net');

const ID = /^[\w-]{1,64}$/;
const IMG_PATH = /^\/api\/v1\/(books|series)\/[\w-]{1,64}\/(thumbnail|pages\/\d{1,5})$/;
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

function create(cfg) {
  const base = cfg.url.replace(/\/+$/, '');
  const auth = cfg.apiKey
    ? { 'X-API-Key': cfg.apiKey }
    : cfg.username ? { Authorization: 'Basic ' + Buffer.from(`${cfg.username}:${cfg.password || ''}`).toString('base64') } : {};
  const api = (p, opts = {}) => fetchJson(base + p, { ...opts, headers: { ...auth, Accept: 'application/json', ...(opts.headers || {}) } });
  const img = (p) => `/srcimg/${encodeURIComponent(cfg.id)}?p=${encodeURIComponent(p)}`;
  const check = (id) => { if (!ID.test(String(id))) throw bad('Identificador de Komga no válido'); };
  const mapSeries = (s) => ({ id: s.id, title: s.metadata?.title || s.name, cover: img(`/api/v1/series/${s.id}/thumbnail`) });

  return {
    id: cfg.id,
    name: cfg.name,
    description: 'Servidor Komga',
    features: { browse: true, search: true, types: false },

    async browse({ page = 0 } = {}) {
      const d = await api(`/api/v1/series/list?page=${page}&size=24&sort=lastModified,desc`, { json: {} });
      return { items: d.content.map(mapSeries), hasMore: !d.last };
    },

    async search(q, { page = 0 } = {}) {
      const d = await api(`/api/v1/series/list?page=${page}&size=24`, { json: { fullTextSearch: q } });
      return { items: d.content.map(mapSeries), hasMore: !d.last };
    },

    async getManga(id) {
      check(id);
      const s = await api(`/api/v1/series/${id}`);
      const m = s.metadata || {};
      const bm = s.booksMetadata || {};
      return {
        id,
        title: m.title || s.name,
        cover: img(`/api/v1/series/${id}/thumbnail`),
        description: m.summary || bm.summary || '',
        author: (bm.authors || []).map((a) => a.name).filter(Boolean).join(', '),
        status: String(m.status || '').toLowerCase(),
        tags: [...(m.genres || []), ...(m.tags || [])],
        url: `${base}/series/${id}`,
        originalLanguage: null,
      };
    },

    async getChapters(id) {
      check(id);
      const d = await api('/api/v1/books/list?unpaged=true&sort=metadata.numberSort,desc', {
        json: { condition: { seriesId: { operator: 'is', value: id } } },
      });
      return d.content.map((b) => ({
        id: b.id,
        chapter: b.metadata?.number ?? String(b.number),
        volume: null,
        title: b.metadata?.title || b.name,
        lang: '',
        group: '',
        date: b.metadata?.releaseDate || b.created,
        pages: b.media?.pagesCount,
      }));
    },

    async getPages(mangaId, chapterId) {
      check(chapterId);
      const pages = await api(`/api/v1/books/${chapterId}/pages`);
      return pages.map((p) => img(`/api/v1/books/${chapterId}/pages/${p.number}`));
    },

    // Las imágenes requieren credenciales, así que pasan por el servidor.
    async image(p) {
      if (!IMG_PATH.test(String(p || ''))) throw bad('Ruta de imagen no permitida', 403);
      return fetchBuffer(base + p, { headers: { ...auth, Accept: 'image/jpeg,image/png,image/webp;q=0.9,image/*;q=0.5' } });
    },
  };
}

module.exports = { create };
