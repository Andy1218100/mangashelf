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
  const chapters = (Array.isArray(data.chapters) ? data.chapters : [])
    .map((c) => ({ n: num(c?.chapter), url: typeof c?.link === 'string' ? c.link : null }))
    .filter((c) => c.n !== null);
  if (!data._id && !chapters.length) throw httpError(502, 'ManhwaWeb no devolvió datos de esa serie');
  const last = chapters.reduce((b, c) => (!b || c.n > b.n ? c : b), null);
  return {
    title: String(data.the_real_name || data.name_esp || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    cover: typeof data._imagen === 'string' && /^https?:\/\//.test(data._imagen) ? data._imagen : null,
    latest: last ? last.n : null,
    // Algunos capítulos recientes no traen enlace: en ese caso el botón «Leer» abre la página de la serie.
    latestUrl: last?.url || `https://manhwaweb.com/manhwa/${encodeURIComponent(id)}`,
  };
}

const CONNECTORS = [
  { name: 'ManhwaWeb', matches: (u) => manhwawebId(u) !== null, fetch: manhwaweb },
];

// Conector que atiende esta URL, o null. Se ofrece una API pequeña para que sea fácil añadir más webs.
function find(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  return CONNECTORS.find((c) => c.matches(u)) || null;
}

module.exports = { find, manhwawebId };
