'use strict';
// Detección genérica del último capítulo en una página de serie, sin reglas específicas por sitio.
// Modo "auto": busca enlaces cuyo texto o URL indiquen un número de capítulo y toma el mayor.
// Modo "regex": la expresión del usuario; el grupo 1 (o el primer número) es el capítulo.
const vm = require('vm');

const MAX_CHAPTER = 20000;
const WORD = '(?:cap[ií]tulo|capitulo|chapter|chap|cap|ch|episodio|episode|ep)';
const TEXT_RE = new RegExp(`(?:^|[^a-z])${WORD}\\.?\\s*[-#:nº°]*\\s*(\\d{1,5}(?:[.,]\\d{1,2})?)`, 'i');
const HREF_RE = new RegExp(`(?:^|[/_.-])${WORD}[-_/]?(\\d{1,5}(?:[.-]\\d{1,2})?)(?=$|[/?#_.-])`, 'i');

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') {
    const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
  }
  return ENTITIES[e.toLowerCase()] ?? m;
});
const stripTags = (s) => decode(String(s).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

const toNum = (s) => {
  const n = Number(String(s).replace(',', '.').replace(/-(\d{1,2})$/, '.$1'));
  return Number.isFinite(n) && n >= 0 && n <= MAX_CHAPTER ? n : null;
};

function absUrl(href, base) {
  try {
    const u = new URL(decode(href), base);
    return ['http:', 'https:'].includes(u.protocol) ? u.href : null;
  } catch { return null; }
}

function meta(html, prop) {
  const re = new RegExp(`<meta[^>]+(?:property|name)\\s*=\\s*["']${prop}["'][^>]*>`, 'i');
  const tag = html.match(re)?.[0];
  return tag ? decode(tag.match(/content\s*=\s*["']([^"']*)["']/i)?.[1] || '').trim() : '';
}

function pageInfo(html, baseUrl) {
  const title = meta(html, 'og:title') || stripTags(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '')
    || stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
  const img = meta(html, 'og:image') || meta(html, 'twitter:image');
  return { title: title.slice(0, 200), cover: img ? absUrl(img, baseUrl) : null };
}

// Número de capítulo de una URL o un texto sueltos (lo usa también la extensión vía API).
function chapterFrom(text, href) {
  const t = text ? String(text).match(TEXT_RE) : null;
  if (t) return toNum(t[1]);
  let path = '';
  try { path = new URL(href).pathname; } catch { path = String(href || ''); }
  const h = path.match(HREF_RE);
  return h ? toNum(h[1]) : null;
}

// Las páginas suelen tener enlaces a capítulos de OTRAS series (barras laterales, «últimas
// actualizaciones»). Si hay enlaces que comparten la ruta o el identificador de la serie, solo cuentan esos.
const GENERIC = new Set(['manga', 'mangas', 'manhwa', 'manhua', 'series', 'serie', 'comic', 'comics', 'obra', 'obras', 'webtoon',
  'webtoons', 'title', 'titles', 'ver', 'leer', 'read', 'reader', 'book', 'books', 'novel', 'es', 'en', 'chapter', 'capitulo', 'episode']);
function seriesKey(url) {
  let p = '';
  try { p = decodeURIComponent(new URL(url).pathname).toLowerCase().replace(/\/+$/, ''); } catch { return { path: '', slug: null }; }
  const slug = p.split('/').filter((x) => x.length >= 4 && !GENERIC.has(x) && !/^\d+$/.test(x)).sort((a, b) => b.length - a.length)[0] || null;
  return { path: p, slug };
}
function pickRelated(cands, baseUrl) {
  const { path, slug } = seriesKey(baseUrl);
  const rel = cands.filter((c) => {
    const k = seriesKey(c.url).path;
    return (path.length > 1 && k.startsWith(path + '/')) || (slug && k.includes(slug));
  });
  return rel.length ? rel : cands;
}

function detectAuto(html, baseUrl) {
  const cands = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  let n = 0;
  while ((m = re.exec(html)) && n++ < 20000) {
    const href = m[1].match(/href\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!href || /^(#|javascript:|mailto:)/i.test(href)) continue;
    const url = absUrl(href, baseUrl);
    if (!url) continue;
    const num = chapterFrom(stripTags(m[2]).slice(0, 200), url);
    if (num !== null) cands.push({ chapter: num, url });
  }
  if (cands.length) return pickRelated(cands, baseUrl).reduce((b, c) => (c.chapter > b.chapter ? c : b));
  // Sin enlaces reconocibles: mayor «Capítulo N» del texto visible.
  const text = stripTags(html);
  const all = new RegExp(TEXT_RE.source, 'gi');
  let max = null;
  while ((m = all.exec(text))) { const v = toNum(m[1]); if (v !== null && (max === null || v > max)) max = v; }
  return max === null ? null : { chapter: max, url: null };
}

function compileUserRegex(pattern) {
  const p = String(pattern || '');
  if (!p || p.length > 300) throw Object.assign(new Error('La expresión debe tener entre 1 y 300 caracteres'), { status: 400 });
  try { new RegExp(p, 'gi'); } catch (e) { throw Object.assign(new Error(`Expresión no válida: ${e.message}`), { status: 400 }); }
  return p;
}

// La expresión la escribe el usuario: se ejecuta en un contexto aislado con límite de tiempo
// para que una expresión catastrófica no bloquee el servidor.
function detectRegex(html, pattern) {
  const ctx = vm.createContext({ html, pattern, out: null });
  try {
    vm.runInContext(`
      const re = new RegExp(pattern, 'gi'); let m, max = null, n = 0;
      while ((m = re.exec(html)) && n++ < 5000) {
        if (m[0] === '') { re.lastIndex++; continue; }
        const s = m[1] !== undefined ? m[1] : (m[0].match(/\\d+(?:[.,]\\d+)?/) || [])[0];
        const v = Number(String(s).replace(',', '.'));
        if (Number.isFinite(v) && (max === null || v > max)) max = v;
      }
      out = max;`, ctx, { timeout: 500 });
  } catch (e) {
    if (/timed out/i.test(e.message)) throw Object.assign(new Error('La expresión tarda demasiado; simplifícala'), { status: 400 });
    throw e;
  }
  const v = ctx.out === null ? null : toNum(ctx.out);
  return v === null ? null : { chapter: v, url: null };
}

function detect(html, baseUrl, site) {
  const info = pageInfo(html, baseUrl);
  const found = site?.check === 'regex' && site.pattern ? detectRegex(html, site.pattern) : detectAuto(html, baseUrl);
  return { ...info, latest: found?.chapter ?? null, latestUrl: found?.url ?? null };
}

module.exports = { detect, chapterFrom, compileUserRegex, pageInfo };
