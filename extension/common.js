'use strict';
// Código compartido por el service worker, el popup y las opciones.

// Se inyecta en la página con chrome.scripting.executeScript: debe ser autosuficiente.
// Detección genérica (sin reglas por sitio): número de capítulo en la URL o el título,
// y el mayor capítulo enlazado en la página de la serie.
function detectPage() {
  const WORD = '(?:cap[ií]tulo|capitulo|chapter|chap|cap|ch|episodio|episode|ep)';
  const TEXT_RE = new RegExp(`(?:^|[^a-z])${WORD}\\.?\\s*[-#:nº°]*\\s*(\\d{1,5}(?:[.,]\\d{1,2})?)`, 'i');
  const HREF_RE = new RegExp(`(?:^|[/_.-])${WORD}[-_/]?(\\d{1,5}(?:[.-]\\d{1,2})?)(?=$|[/?#_.-])`, 'i');
  const toNum = (s) => {
    const n = Number(String(s).replace(',', '.').replace(/-(\d{1,2})$/, '.$1'));
    return Number.isFinite(n) && n >= 0 && n <= 20000 ? n : null;
  };
  const fromHref = (h) => {
    try { const m = decodeURIComponent(new URL(h, location.href).pathname).match(HREF_RE); return m ? toNum(m[1]) : null; } catch { return null; }
  };
  const fromText = (t) => { const m = String(t || '').match(TEXT_RE); return m ? toNum(m[1]) : null; };
  const meta = (p) => document.querySelector(`meta[property="${p}"],meta[name="${p}"]`)?.content?.trim() || '';

  let chapter = fromHref(location.href);
  if (chapter === null) {
    // URLs tipo /leer/serie-55: el número del título debe aparecer en la propia URL.
    const t = fromText(document.querySelector('h1')?.textContent) ?? fromText(document.title);
    if (t !== null && new RegExp(`(^|\\D)${String(t).replace('.', '[.-]')}(\\D|$)`).test(location.pathname)) chapter = t;
  }

  // Candidatos a «último capítulo»; si algunos comparten la ruta o el identificador de esta serie,
  // solo cuentan esos (así no se cuelan los capítulos de otras series de la barra lateral).
  const GENERIC = new Set(['manga', 'mangas', 'manhwa', 'manhua', 'series', 'serie', 'comic', 'comics', 'obra', 'obras', 'webtoon',
    'webtoons', 'title', 'titles', 'ver', 'leer', 'read', 'reader', 'book', 'books', 'novel', 'es', 'en', 'chapter', 'capitulo', 'episode']);
  const pathOf = (h) => { try { return decodeURIComponent(new URL(h, location.href).pathname).toLowerCase().replace(/\/+$/, ''); } catch { return ''; } };
  const here = pathOf(location.href);
  const slug = here.split('/').filter((x) => x.length >= 4 && !GENERIC.has(x) && !/^\d+$/.test(x)).sort((a, b) => b.length - a.length)[0] || null;
  const cands = [];
  let n = 0;
  for (const a of document.querySelectorAll('a[href]')) {
    if (n++ > 20000) break;
    const href = a.href;
    if (!/^https?:/.test(href)) continue;
    const v = fromText((a.textContent || '').slice(0, 200)) ?? fromHref(href);
    if (v !== null) cands.push({ v, href });
  }
  const rel = cands.filter((c) => { const p = pathOf(c.href); return (here.length > 1 && p.startsWith(here + '/')) || (slug && p.includes(slug)); });
  const best = (rel.length ? rel : cands).reduce((b, c) => (!b || c.v > b.v ? c : b), null);
  const latest = best ? best.v : null;
  const latestUrl = best ? best.href : null;

  const title = meta('og:title') || document.querySelector('h1')?.textContent?.trim() || document.title;
  let cover = meta('og:image') || meta('twitter:image') || null;
  try { cover = cover ? new URL(cover, location.href).href : null; } catch { cover = null; }
  return {
    url: location.href, kind: chapter !== null ? 'chapter' : 'series', chapter, latest, latestUrl,
    title: String(title || '').replace(/\s+/g, ' ').trim().slice(0, 200), cover,
  };
}

async function getConfig() {
  const { server = '', token = '' } = await chrome.storage.local.get(['server', 'token']);
  return { server: server.replace(/\/+$/, ''), token };
}

async function apiCall(path, body) {
  const { server, token } = await getConfig();
  if (!server || !token) throw new Error('Configura la dirección del servidor y el token en las opciones de la extensión.');
  const r = await fetch(server + '/api/ext' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}

// Patrón de permiso para un origen (Chrome ignora el puerto en los patrones).
const originPattern = (url) => { const u = new URL(url); return `${u.protocol}//${u.hostname}/*`; };
