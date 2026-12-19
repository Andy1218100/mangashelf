'use strict';
// Conectores: webs que cargan sus capítulos con JavaScript pero ofrecen datos JSON propios.
// Un conector lee SOLO metadatos (título, portada, último capítulo); nunca descarga páginas de capítulos.
// Cada conector devuelve { title, cover, latest, latestUrl } igual que detect() para encajar en shelf.js.
const { fetchPage } = require('./fetchpage');

const httpError = (status, message) => Object.assign(new Error(message), { status });

// GET de un JSON reutilizando fetchPage: así conserva la protección SSRF, el límite de tamaño y la pausa entre peticiones.
async function getJson(url) {
  const page = await fetchPage(url, { raw: true });
  if (page.status >= 400) throw httpError(502, `${page.url.hostname} respondió HTTP ${page.status}`);
  try { return JSON.parse(page.html); } catch { throw httpError(502, `${page.url.hostname} no devolvió JSON`); }
}

const num = (v) => {
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) && n >= 0 && n <= 20000 ? n : null;
};

// ---------- ManhwaWeb (manhwaweb.com) ----------
// La web es una SPA: el HTML llega vacío y el navegador pide los datos a api.manhwaweb.com.
//   /manhwa/<id>           página de la serie
//   /leer/<id>-<cap>_<v>   página de un capítulo (también /leer_18/)
const MW_HOSTS = new Set(['manhwaweb.com', 'www.manhwaweb.com']);
const MW_API = 'https://api.manhwaweb.com';

function manhwawebId(u) {
  if (!MW_HOSTS.has(u.hostname.toLowerCase())) return null;
  const [kind, slug] = u.pathname.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  if (!slug) return null;
  if (kind === 'manhwa') return slug;
  if (kind === 'leer' || kind === 'leer_18') return slug.replace(/-\d+(?:\.\d+)?_\d+$/, '');
  return null;
}

async function manhwaweb(url) {
  const id = manhwawebId(new URL(url));
  const data = await getJson(`${MW_API}/manhwa/see/${encodeURIComponent(id)}`);
  // Enlace de cada capítulo: «link», o el de su versión (los capítulos recientes solo lo traen en «versions»),
  // o el que arma la propia web (/leer/<serie>-<n>).
  const linkOf = (c, n) => {
    if (typeof c?.link === 'string' && c.link) return c.link;
    const v = (Array.isArray(c?.versions) ? c.versions : []).map((x) => x?.link).filter((x) => typeof x === 'string' && x);
    return v[0] || `https://manhwaweb.com/leer/${encodeURIComponent(id)}-${n}`;
  };
  const chapters = (Array.isArray(data.chapters) ? data.chapters : [])
    .map((c) => { const n = num(c?.chapter); return { n, url: n === null ? null : linkOf(c, n) }; })
    .filter((c) => c.n !== null);
  if (!data._id && !chapters.length) throw httpError(502, 'ManhwaWeb no devolvió datos de esa serie');
  const last = chapters.reduce((b, c) => (!b || c.n > b.n ? c : b), null);
  return {
    title: String(data.the_real_name || data.name_esp || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    cover: typeof data._imagen === 'string' && /^https?:\/\//.test(data._imagen) ? data._imagen : null,
    latest: last ? last.n : null,
    latestUrl: last?.url || `https://manhwaweb.com/manhwa/${encodeURIComponent(id)}`,
    chapters: chapters.filter((c) => c.url).map((c) => [c.n, c.url]),
  };
}

// ---------- Lector Manga (lector-mangas.lat) ----------
// El HTML ya trae los datos: el JSON-LD de la serie da título y portada, y los enlaces
// /comics/<serie>/capitulo-<n> dan todos los capítulos. (El JSON-LD solo lista los 50 más recientes y por eso
// el último capítulo se saca de los enlaces.)
//   /comics/<serie>                 página de la serie
//   /comics/<serie>/capitulo-<n>    página de un capítulo (n puede llevar decimales: 90.5)
const LM_HOSTS = new Set(['lector-mangas.lat', 'www.lector-mangas.lat']);

function lectorSlug(u) {
  if (!LM_HOSTS.has(u.hostname.toLowerCase())) return null;
  const [kind, slug] = u.pathname.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  return kind === 'comics' && slug ? slug : null;
}

const decodeEntities = (t) => t.replace(/&(amp|lt|gt|quot|#39|#x27);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'" }[e]));

// Lee título, portada y último capítulo del HTML de la página de una serie.
function parseLectorSeries(html, slug) {
  let title = '';
  let cover = null;
  let isSeries = false;
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/g)) {
    let data;
    try { data = JSON.parse(m[1]); } catch { continue; }
    for (const x of (Array.isArray(data) ? data : data['@graph'] || [data])) {
      if ([].concat(x?.['@type'] || []).includes('ComicSeries')) {
        isSeries = true;
        title = title || String(x.name || '');
        cover = cover || (typeof x.image === 'string' ? x.image : null);
      }
    }
  }
  if (!title) {
    const og = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']/);
    title = og ? decodeEntities(og[1]).replace(/\s*[-|]\s*Leer online.*$/i, '') : '';
  }
  if (!cover) {
    const og = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']*)["']/);
    cover = og ? decodeEntities(og[1]) : null;
  }
  const re = new RegExp(`/comics/${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/capitulo-(\\d+(?:\\.\\d+)?)(?=["'#?/\\s])`, 'g');
  let latest = null;
  const found = new Map();
  for (const m of html.matchAll(re)) { const n = Number(m[1]); found.set(n, m[1]); if (latest === null || n > latest) latest = n; }
  const base = `https://lector-mangas.lat/comics/${encodeURIComponent(slug)}`;
  return {
    chapters: [...found].map(([n, raw]) => [n, `${base}/capitulo-${raw}`]),
    isSeries,
    title: title.replace(/\s+/g, ' ').trim().slice(0, 200),
    cover: cover && /^https?:\/\//.test(cover) ? cover : null,
    latest,
    latestUrl: latest === null ? `https://lector-mangas.lat/comics/${encodeURIComponent(slug)}` : `https://lector-mangas.lat/comics/${encodeURIComponent(slug)}/capitulo-${latest}`,
  };
}

async function lectorManga(url) {
  const slug = lectorSlug(new URL(url));
  const page = await fetchPage(`https://lector-mangas.lat/comics/${encodeURIComponent(slug)}`);
  const d = parseLectorSeries(page.html, slug);
  // Un identificador que no existe devuelve la portada genérica del sitio (HTTP 200): sin serie ni capítulos, es un error.
  if (!d.isSeries && d.latest === null) throw httpError(502, 'Lector Manga no devolvió datos de esa serie');
  return d;
}

// ---------- Olympus Scanlation (olympusxyz.com) ----------
// Web Nuxt: el HTML solo trae el primer capítulo y el resto llega por /api/series/<serie>[/chapters].
// En la URL la serie lleva el prefijo «comic-» y la API usa el identificador sin él.
//   /series/comic-<serie>                    página de la serie
//   /series/comic-<serie>/capitulo/<n>       página de un capítulo (n puede ser 30.2)
// Olympus cambia de dominio a menudo: olympusxyz.com redirige a «zonaolympus.<dominio cualquiera>»
// (gettocaboca.com, milkchoco.online, unlimitedcalculators.com…). Todos sirven lo mismo, así que MangaShelf guarda
// siempre la dirección con olympusxyz.com (que sigue funcionando y redirige al dominio del momento).
const OLY_SITE = 'https://olympusxyz.com';
const isOlympusHost = (h) => /^(www\.)?olympusxyz\.com$/i.test(h || '') || /^zonaolympus\.[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(h || '');

/** La misma dirección con el dominio principal de Olympus (las demás se devuelven tal cual). */
function canonicalUrl(u) {
  if (!isOlympusHost(u.hostname)) return u;
  const out = new URL(u.href);
  out.protocol = 'https:';
  out.host = 'olympusxyz.com';
  return out;
}

function olympusSlug(u) {
  if (!isOlympusHost(u.hostname)) return null;
  const [kind, id] = u.pathname.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  return kind === 'series' && id && /^comic-[\w.-]+$/.test(id) ? id.slice(6) : null;
}

// Une la ficha de la serie y la primera página de capítulos (los más nuevos primero) en { title, cover, latest, latestUrl }.
function parseOlympus(slug, series, chapters) {
  const d = series?.data;
  const list = (Array.isArray(chapters?.data) ? chapters.data : [])
    .map((c) => ({ n: num(c?.name), name: String(c?.name ?? '') }))
    .filter((c) => c.n !== null);
  const last = list.reduce((b, c) => (!b || c.n > b.n ? c : b), null);
  const base = `${OLY_SITE}/series/comic-${encodeURIComponent(slug)}`;
  return {
    title: String(d?.name || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    cover: typeof d?.cover === 'string' && /^https?:\/\//.test(d.cover) ? d.cover : null,
    latest: last ? last.n : null,
    latestUrl: last ? `${base}/capitulo/${encodeURIComponent(last.name)}` : base,
    chapters: list.map((c) => [c.n, `${base}/capitulo/${encodeURIComponent(c.name)}`]),
  };
}

// Olympus cambia el identificador de muchas series cada pocos días: «rey-usurero-de-murim-20261208-080535311» pasa a
// «rey-usurero-de-murim-20261214-080317027» y el anterior da 404. La parte sin fecha no cambia, así que si el
// identificador ya no existe se busca el actual en /api/series/list (todas las series con su identificador vigente).
const OLY_DATED = /-\d{8}-\d{6,}$/;
const olympusBase = (slug) => String(slug).replace(OLY_DATED, '');
let olyList = { at: 0, data: null };

async function olympusCurrentSlug(slug) {
  if (!olyList.data || Date.now() - olyList.at > 30 * 60 * 1000) {
    const j = await getJson(`${OLY_SITE}/api/series/list`);
    if (!Array.isArray(j?.data)) throw httpError(502, 'Olympus no devolvió su lista de series');
    olyList = { at: Date.now(), data: j.data };
  }
  const base = olympusBase(slug);
  const hit = olyList.data.find((x) => typeof x?.slug === 'string' && olympusBase(x.slug) === base);
  return hit ? hit.slug : null;
}

async function olympus(url) {
  const u = new URL(url);
  let slug = olympusSlug(u);
  let page = await fetchPage(`${OLY_SITE}/api/series/${encodeURIComponent(slug)}`, { raw: true });
  if (page.status === 404) {
    olyList.at = 0; // la lista en caché también podría estar vieja
    const current = await olympusCurrentSlug(slug);
    if (!current || current === slug) throw httpError(404, 'Olympus ya no tiene esa serie (ni con otro enlace)');
    slug = current;
    page = await fetchPage(`${OLY_SITE}/api/series/${encodeURIComponent(slug)}`, { raw: true });
  }
  if (page.status >= 400) throw httpError(502, `Olympus respondió HTTP ${page.status}`);
  let series;
  try { series = JSON.parse(page.html); } catch { throw httpError(502, 'Olympus no devolvió JSON'); }
  if (!series?.data?.name) throw httpError(502, 'Olympus no devolvió datos de esa serie');
  const chapters = await getJson(`${OLY_SITE}/api/series/${encodeURIComponent(slug)}/chapters?page=1&direction=desc&type=comic`);
  const d = parseOlympus(slug, series, chapters);
  // Enlace vigente de la serie (siempre con olympusxyz.com), para que MangaShelf lo actualice.
  d.url = `${OLY_SITE}/series/comic-${encodeURIComponent(slug)}`;
  return d;
}

const CONNECTORS = [
  { name: 'ManhwaWeb', matches: (u) => manhwawebId(u) !== null, fetch: manhwaweb },
  { name: 'Lector Manga', matches: (u) => lectorSlug(u) !== null, fetch: lectorManga },
  { name: 'Olympus', matches: (u) => olympusSlug(u) !== null, fetch: olympus },
];

// Conector que atiende esta URL, o null. Se ofrece una API pequeña para que sea fácil añadir más webs.
function find(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  return CONNECTORS.find((c) => c.matches(u)) || null;
}

module.exports = { find, manhwawebId, lectorSlug, parseLectorSeries, olympusSlug, parseOlympus, olympusBase, isOlympusHost, canonicalUrl };
