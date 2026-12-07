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

// Recorre los enlaces: candidatos a capítulo y enlaces cuyo texto es solo un número.
function scanAnchors(html, baseUrl) {
  const cands = [];
  const numeric = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  let links = 0;
  while ((m = re.exec(html)) && links++ < 20000) {
    const href = m[1].match(/href\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!href || /^(#|javascript:|mailto:)/i.test(href)) continue;
    const url = absUrl(href, baseUrl);
    if (!url) continue;
    const text = stripTags(m[2]).slice(0, 200);
    const num = chapterFrom(text, url);
    if (num !== null) cands.push({ chapter: num, url, text: text.slice(0, 80) });
    else if (/^#?\s*\d{1,5}([.,]\d{1,2})?$/.test(text)) numeric.push({ chapter: toNum(text.replace('#', '').trim()), url, text });
  }
  return { cands, numeric, links };
}

function textMax(html) {
  const all = new RegExp(TEXT_RE.source, 'gi');
  const text = stripTags(html);
  let m;
  let max = null;
  while ((m = all.exec(text))) { const v = toNum(m[1]); if (v !== null && (max === null || v > max)) max = v; }
  return max;
}

function detectAuto(html, baseUrl) {
  const { cands } = scanAnchors(html, baseUrl);
  if (cands.length) return pickRelated(cands, baseUrl).reduce((b, c) => (c.chapter > b.chapter ? c : b));
  // Sin enlaces reconocibles: mayor «Capítulo N» del texto visible.
  const max = textMax(html);
  return max === null ? null : { chapter: max, url: null };
}

function compileUserRegex(pattern) {
  const p = String(pattern || '');
  if (!p || p.length > 300) throw Object.assign(new Error('La expresión debe tener entre 1 y 300 caracteres'), { status: 400 });
  try { new RegExp(p, 'gi'); } catch (e) { throw Object.assign(new Error(`Expresión no válida: ${e.message}`), { status: 400 }); }
  return p;
}

// La expresión la escribe el usuario: se ejecuta en un contexto aislado con límite de tiempo
// para que una expresión catastrófica no bloquee el servidor. Devuelve los valores encontrados.
function regexValues(html, pattern) {
  const ctx = vm.createContext({ html, pattern, out: [] });
  try {
    vm.runInContext(`
      const re = new RegExp(pattern, 'gi'); let m, n = 0;
      while ((m = re.exec(html)) && n++ < 5000) {
        if (m[0] === '') { re.lastIndex++; continue; }
        const s = m[1] !== undefined ? m[1] : (m[0].match(/\\d+(?:[.,]\\d+)?/) || [])[0];
        const v = Number(String(s).replace(',', '.'));
        if (Number.isFinite(v)) out.push(v);
      }`, ctx, { timeout: 500 });
  } catch (e) {
    if (/timed out/i.test(e.message)) throw Object.assign(new Error('La expresión tarda demasiado; simplifícala'), { status: 400 });
    throw e;
  }
  return Array.from(ctx.out).map(toNum).filter((v) => v !== null);
}

function detectRegex(html, pattern) {
  const vals = regexValues(html, pattern);
  return vals.length ? { chapter: Math.max(...vals), url: null } : null;
}

function detect(html, baseUrl, site) {
  const info = pageInfo(html, baseUrl);
  const found = site?.check === 'regex' && site.pattern ? detectRegex(html, site.pattern) : detectAuto(html, baseUrl);
  return { ...info, latest: found?.chapter ?? null, latestUrl: found?.url ?? null };
}

// ---------- Diagnóstico ----------
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BLOCK_RE = /cf-chl|challenge-platform|cf-browser-verification|Just a moment\.\.\.|Attention Required!|ddos-guard|__cf_chl|g-recaptcha|h-captcha|cf-turnstile/i;
const JS_MARKERS = [
  ['__NEXT_DATA__', 'Next.js'], ['__NUXT__', 'Nuxt'], ['ng-version', 'Angular'], ['data-reactroot', 'React'],
  ['id="root"', 'React/Vite'], ['id="app"', 'Vue/SPA'], ['id="__next"', 'Next.js'], ['astro-island', 'Astro'], ['data-sveltekit', 'SvelteKit'],
];
const JSON_KEY_RE = /"(chapter_?number|chapterNumber|chapter_?num|chapter|capitulo|numero|episode_?number|episodeNumber|number|num)"\s*:\s*"?(\d{1,5}(?:\.\d{1,2})?)"?/gi;

// Propone una expresión a partir de los enlaces que solo llevan un número (ej.: /leer/serie/55).
function suggestFromNumeric(numeric) {
  const shapes = {};
  for (const c of numeric) {
    let path;
    try { path = new URL(c.url).pathname; } catch { continue; }
    const m = path.match(/^(.*?)(\d{1,5}(?:[.-]\d{1,2})?)(\/?)$/);
    if (!m) continue;
    (shapes[m[1]] ||= []).push(c.chapter);
  }
  const best = Object.entries(shapes).sort((a, b) => b[1].length - a[1].length)[0];
  return best && best[1].length >= 3 ? { pattern: `${escRe(best[0])}(\\d+(?:\\.\\d+)?)`, count: best[1].length, max: Math.max(...best[1]) } : null;
}

function diagnose(page, baseUrl, site, ms) {
  const html = page.html || '';
  const info = pageInfo(html, baseUrl);
  const { cands, numeric, links } = scanAnchors(html, baseUrl);
  const { path, slug } = seriesKey(baseUrl);
  const isRel = (u) => { const k = seriesKey(u).path; return (path.length > 1 && k.startsWith(path + '/')) || (slug && k.includes(slug)); };
  const candidates = cands.map((c) => ({ ...c, related: !!isRel(c.url) })).sort((a, b) => b.chapter - a.chapter);
  const related = candidates.filter((c) => c.related).length;
  const text = stripTags(html);
  const scripts = (html.match(/<script\b/gi) || []).length;
  const markers = JS_MARKERS.filter(([k]) => html.includes(k)).map(([, v]) => v).filter((v, i, a) => a.indexOf(v) === i);
  const blocked = [403, 429, 503].includes(page.status) || (BLOCK_RE.test(html) && text.length < 3000);
  const jsonKeys = {};
  let m;
  JSON_KEY_RE.lastIndex = 0;
  while ((m = JSON_KEY_RE.exec(html))) {
    const k = m[1];
    const v = toNum(m[2]);
    if (v === null) continue;
    const e = (jsonKeys[k] ||= { key: k, count: 0, max: 0 });
    e.count++;
    if (v > e.max) e.max = v;
  }
  const jsonList = Object.values(jsonKeys).filter((e) => e.count >= 2).sort((a, b) => b.count - a.count).slice(0, 5);
  let regex = null;
  if (site?.check === 'regex' && site.pattern) {
    try { const vals = regexValues(html, site.pattern); regex = { pattern: site.pattern, matches: vals.length, max: vals.length ? Math.max(...vals) : null, sample: vals.slice(0, 10) }; }
    catch (e) { regex = { pattern: site.pattern, error: e.message }; }
  }
  const result = detect(html, baseUrl, site);

  const hints = [];
  const suggestions = [];
  let verdict = 'ok';
  if (page.status >= 400 && !blocked) { verdict = 'error'; hints.push(`La web respondió HTTP ${page.status}. Comprueba que la URL abre en tu navegador.`); }
  if (blocked) {
    verdict = 'blocked';
    hints.push('La web muestra una protección antibots (Cloudflare o parecida) en lugar de su contenido. El servidor no puede pasarla: pon este sitio en «No comprobar» y usa la extensión del navegador.');
  } else if (!cands.length && !numeric.length && (text.length < 1500 || markers.length)) {
    verdict = 'js';
    hints.push(`La página llega casi vacía (${text.length} caracteres de texto, ${scripts} scripts${markers.length ? `, ${markers.join(', ')}` : ''}): los capítulos se cargan con JavaScript en tu navegador. Usa la extensión, que lee la página ya cargada.`);
  }
  if (jsonList.length && !cands.length) {
    const j = jsonList[0];
    suggestions.push({ pattern: `"${escRe(j.key)}"\\s*:\\s*"?(\\d+(?:\\.\\d+)?)`, why: `El HTML trae datos internos con «${j.key}» ${j.count} veces (máximo ${j.max}). Puede que sea el número de capítulo; pruébalo.` });
  }
  if (!cands.length && numeric.length) {
    const sug = suggestFromNumeric(numeric);
    if (verdict === 'ok') verdict = 'numbers';
    hints.push(`Hay ${numeric.length} enlaces cuyo texto es solo un número (sin «capítulo»), por eso el modo automático no los ve.`);
    if (sug) suggestions.unshift({ pattern: sug.pattern, why: `Coincide con ${sug.count} enlaces de la página; el mayor es ${sug.max}.` });
  }
  if (cands.length && !related && verdict === 'ok') {
    verdict = 'unrelated';
    hints.push('Se encontraron capítulos, pero ninguno comparte la ruta o el identificador de esta serie: pueden ser de otras series (barra lateral, portada). Revisa que la URL sea la página de la serie, no la portada de la web.');
  }
  if (verdict === 'ok' && result.latest === null && !blocked) {
    verdict = 'empty';
    hints.push('No se encontró ningún número de capítulo. Mira los candidatos y el texto, o prueba la extensión.');
  }
  if (verdict === 'ok') hints.push(`Detección correcta: último capítulo ${result.latest}${related ? ` (${related} enlaces de esta serie)` : ''}.`);
  if (regex && !regex.error && !regex.matches) hints.push('Tu expresión no coincide con nada en el HTML que recibe el servidor.');

  return {
    url: baseUrl, redirects: page.redirects || [], status: page.status, type: page.type, server: page.server, bytes: Buffer.byteLength(html), ms,
    title: info.title, textLength: text.length, scripts, links, markers, blocked, verdict, hints, suggestions,
    candidates: candidates.slice(0, 15), candidateCount: candidates.length, related, numeric: numeric.length, jsonKeys: jsonList, regex,
    result: { latest: result.latest, latestUrl: result.latestUrl, mode: site?.check || 'auto' },
    textSample: text.slice(0, 400),
  };
}

module.exports = { detect, chapterFrom, compileUserRegex, pageInfo, diagnose };
