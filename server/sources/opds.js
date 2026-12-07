'use strict';
// Fuente OPDS 1.x con OPDS Page Streaming Extension (OPDS-PSE).
// Especificación PSE: https://anansi-project.github.io/docs/opds-pse/specs/v1.0
// Funciona con servidores propios como Kavita, Komga, Stump o Codex.
//
// Los identificadores se guardan RELATIVOS al catálogo: Kavita mete la clave API en la
// ruta (/api/opds/<clave>/...), y así no llega nunca al navegador de los usuarios.
const { fetchText, fetchBuffer } = require('../net');

const PSE_REL = 'http://vaemendis.net/opds-pse/stream';
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

// ---- Parser Atom mínimo (sin dependencias) ----
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e] ?? m;
  });
const strip = (s) => decode(s).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const tag = (xml, name) => { const m = xml.match(new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`)); return m ? m[1] : ''; };

function attrs(s) {
  const out = {};
  for (const m of s.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = decode(m[2] ?? m[3]);
  return out;
}
function links(xml) {
  return [...xml.matchAll(/<link\b([^>]*?)\/?>/g)].map((m) => {
    const a = attrs(m[1]);
    const countKey = Object.keys(a).find((k) => /(^|:)count$/.test(k));
    return { rel: a.rel || '', href: a.href || '', type: a.type || '', title: a.title || '', count: countKey ? Number(a[countKey]) : null };
  });
}
function parseFeed(xml) {
  const head = xml.split(/<entry[\s>]/)[0];
  const entries = [...xml.matchAll(/<entry[\s>][\s\S]*?<\/entry>/g)].map((m) => {
    const e = m[0];
    return {
      id: strip(tag(e, 'id')),
      title: strip(tag(e, 'title')),
      updated: strip(tag(e, 'updated')),
      summary: strip(tag(e, 'summary') || tag(e, 'content')),
      author: strip(tag(tag(e, 'author'), 'name')),
      links: links(e),
    };
  });
  return { title: strip(tag(head, 'title')), icon: strip(tag(head, 'icon')), links: links(head), entries };
}

const isPse = (l) => l.rel === PSE_REL && l.href;
const isThumb = (l) => /opds-spec\.org\/image(\/thumbnail)?$/.test(l.rel) || /\/thumbnail$/.test(l.rel);
const isNav = (l) => l.href && /atom\+xml/.test(l.type) && !/acquisition\b(?!.*navigation)/.test(l.rel)
  && (l.rel === 'subsection' || l.rel === 'alternate' || l.rel === '' || /profile=opds-catalog/.test(l.type));

function parseNumber(title) {
  const m = String(title).match(/(?:ch(?:apter)?|cap(?:[ií]tulo)?|ep(?:isode)?|#)\.?\s*(\d+(?:\.\d+)?)/i) || String(title).match(/(\d+(?:\.\d+)?)(?!.*\d)/);
  return m ? m[1] : null;
}

function create(cfg) {
  const root = new URL(cfg.url);
  const origin = root.origin;
  const prefix = root.href.replace(/\/+$/, '') + '/';
  const headers = cfg.username
    ? { Authorization: 'Basic ' + Buffer.from(`${cfg.username}:${cfg.password || ''}`).toString('base64') }
    : {};

  // URL absoluta <-> identificador sin secretos. Nunca se sale del servidor configurado.
  function toId(abs) {
    const u = new URL(abs);
    if (u.origin !== origin) throw bad('El catálogo apunta a otro servidor', 403);
    if (u.href === root.href.replace(/\/+$/, '')) return '~';
    if (u.href.startsWith(prefix)) return '~/' + u.href.slice(prefix.length);
    return u.pathname + u.search;
  }
  function fromId(id) {
    const s = String(id || '');
    if (s === '~' || s === '') return root.href;
    const u = s.startsWith('~/') ? new URL(prefix + s.slice(2)) : s.startsWith('/') ? new URL(origin + s) : null;
    if (!u || u.origin !== origin) throw bad('Identificador OPDS no válido', 403);
    return u.href;
  }
  const img = (abs) => `/srcimg/${encodeURIComponent(cfg.id)}?p=${encodeURIComponent(toId(abs))}`;

  const cache = new Map();
  async function feed(url) {
    const hit = cache.get(url);
    if (hit && Date.now() - hit.t < 5 * 60 * 1000) return hit.v;
    const xml = await fetchText(url, { headers: { ...headers, Accept: 'application/atom+xml, application/xml;q=0.9, */*;q=0.5' } });
    if (!/<feed[\s>]/.test(xml)) throw bad('La URL no devuelve un catálogo OPDS (Atom)', 502);
    const v = { ...parseFeed(xml), url };
    cache.set(url, v);
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    return v;
  }
  // Sigue los enlaces rel="next" (paginación del catálogo).
  async function feedPage(url, page) {
    let f = await feed(url);
    for (let i = 0; i < page; i++) {
      const next = f.links.find((l) => l.rel === 'next');
      if (!next) return { ...f, entries: [] };
      f = await feed(new URL(next.href, f.url).href);
    }
    return f;
  }
  async function allEntries(url) {
    const out = [];
    let f = await feed(url);
    for (let i = 0; i < 50; i++) {
      out.push(...f.entries);
      const next = f.links.find((l) => l.rel === 'next');
      if (!next) break;
      f = await feed(new URL(next.href, f.url).href);
    }
    return { feed: await feed(url), entries: out };
  }

  function toItems(f) {
    return f.entries.map((e) => {
      const nav = e.links.find(isNav);
      if (!nav) return null;
      const thumb = e.links.find(isThumb);
      try {
        return { id: toId(new URL(nav.href, f.url).href), title: e.title, cover: thumb ? img(new URL(thumb.href, f.url).href) : null };
      } catch { return null; }
    }).filter(Boolean);
  }

  return {
    id: cfg.id,
    name: cfg.name,
    description: 'Catálogo OPDS',
    features: { browse: true, search: true, types: false, folders: true },

    async browse({ page = 0, feed: feedId } = {}) {
      const f = await feedPage(fromId(feedId || '~'), page);
      const isSeries = f.entries.some((e) => e.links.some(isPse));
      return { items: isSeries ? [] : toItems(f), hasMore: f.links.some((l) => l.rel === 'next'), isSeries, title: f.title };
    },

    async search(q, { page = 0 } = {}) {
      const r = await feed(root.href);
      const link = r.links.find((l) => l.rel === 'search');
      if (!link) throw bad('Este catálogo OPDS no permite búsquedas');
      let template;
      const href = new URL(link.href, r.url).href;
      if (/opensearchdescription/.test(link.type)) {
        const desc = await fetchText(href, { headers });
        const urls = [...desc.matchAll(/<Url\b([^>]*?)\/?>/g)].map((m) => attrs(m[1]));
        const u = urls.find((x) => /atom\+xml/.test(x.type || '')) || urls[0];
        if (!u?.template) throw bad('Descripción de búsqueda OPDS no válida', 502);
        template = new URL(u.template, href).href;
      } else {
        template = href;
      }
      if (!template.includes('{searchTerms}')) throw bad('Plantilla de búsqueda OPDS no válida', 502);
      const url = template.replace('{searchTerms}', encodeURIComponent(q)).replace(/\{[^}]+\?\}/g, '');
      toId(url); // valida que la búsqueda se queda en el mismo servidor
      const f = await feedPage(url, page);
      return { items: toItems(f), hasMore: f.links.some((l) => l.rel === 'next') };
    },

    async getManga(id) {
      const url = fromId(id);
      const { feed: f, entries } = await allEntries(url);
      const books = entries.filter((e) => e.links.some(isPse));
      if (!books.length) return { id, folder: true, title: f.title };
      const thumb = books.map((e) => e.links.find(isThumb)).find(Boolean);
      return {
        id,
        title: f.title || books[0].title,
        cover: thumb ? img(new URL(thumb.href, url).href) : null,
        description: books.length === 1 ? books[0].summary : '',
        author: books[0].author || '',
        status: '',
        tags: [],
        url: null,
      };
    },

    async getChapters(id) {
      const url = fromId(id);
      const { entries } = await allEntries(url);
      return entries.filter((e) => e.links.some(isPse)).map((e) => {
        const pse = e.links.find(isPse);
        return {
          id: e.id || e.title,
          chapter: parseNumber(e.title),
          volume: null,
          title: e.title,
          lang: '',
          group: '',
          date: e.updated || null,
          pages: pse.count,
        };
      });
    },

    async getPages(mangaId, chapterId) {
      const url = fromId(mangaId);
      const { entries } = await allEntries(url);
      const e = entries.find((x) => (x.id || x.title) === chapterId);
      const pse = e?.links.find(isPse);
      if (!pse) throw bad('Capítulo no encontrado en el catálogo', 404);
      if (!pse.count) throw bad('El catálogo no indica el número de páginas (pse:count)', 502);
      const tpl = new URL(pse.href.replace(/\{/g, '%7B').replace(/\}/g, '%7D'), url).href
        .replace(/%7BmaxWidth%7D/gi, '1600');
      // OPDS-PSE numera las páginas desde 0.
      return Array.from({ length: pse.count }, (_, i) => img(tpl.replace(/%7BpageNumber%7D/gi, String(i))));
    },

    async image(p) {
      const url = fromId(p);
      return fetchBuffer(url, { headers: { ...headers, Accept: 'image/jpeg,image/png,image/webp;q=0.9,image/*;q=0.5' } });
    },
  };
}

module.exports = { create, parseFeed };
