'use strict';
// Código compartido por el service worker, el popup y las opciones.

// Se inyecta en la página con chrome.scripting.executeScript: debe ser autosuficiente.
// Detección genérica: número de capítulo en la URL o el título, y el mayor capítulo enlazado
// en la página de la serie. rule = regla del sitio en tu servidor ({ check, pattern }).
// diag = true devuelve además un diagnóstico de la página ya cargada.
function detectPage(rule, diag) {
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
  const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();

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
  const isRel = (h) => { const p = pathOf(h); return (here.length > 1 && p.startsWith(here + '/')) || (slug && p.includes(slug)); };
  const cands = [];
  const numeric = [];
  let links = 0;
  for (const a of document.querySelectorAll('a[href]')) {
    if (links++ > 20000) break;
    const href = a.href;
    if (!/^https?:/.test(href)) continue;
    const text = clean(a.textContent).slice(0, 200);
    const v = fromText(text) ?? fromHref(href);
    if (v !== null) cands.push({ v, href, text: text.slice(0, 80) });
    else if (/^#?\s*\d{1,5}([.,]\d{1,2})?$/.test(text)) numeric.push({ v: toNum(text.replace('#', '').trim()), href, text });
  }
  const rel = cands.filter((c) => isRel(c.href));
  let best = (rel.length ? rel : cands).reduce((b, c) => (!b || c.v > b.v ? c : b), null);
  let method = best ? (rel.length ? 'enlaces de esta serie' : 'enlaces') : null;

  // Listas de capítulos sin enlaces (botones o elementos con clic, típico de webs con JavaScript).
  const loose = [];
  if (!best || diag) {
    let k = 0;
    for (const el of document.querySelectorAll('li,button,[role=button],[onclick],div,span,p,td')) {
      if (k++ > 8000) break;
      if (el.closest('a') || el.children.length > 3) continue;
      const t = clean(el.textContent);
      if (!t || t.length > 80) continue;
      const v = fromText(t);
      if (v !== null) loose.push({ v, text: t, tag: el.tagName.toLowerCase() });
    }
    if (!best && loose.length) {
      const m = loose.reduce((b, c) => (!b || c.v > b.v ? c : b), null);
      best = { v: m.v, href: null };
      method = 'texto sin enlace';
    }
  }

  // Regla del sitio con expresión: se aplica al HTML ya cargado por tu navegador.
  let regex = null;
  if (rule?.check === 'regex' && rule.pattern) {
    try {
      const re = new RegExp(rule.pattern, 'gi');
      const html = document.documentElement.outerHTML;
      const vals = [];
      let m;
      let n = 0;
      while ((m = re.exec(html)) && n++ < 5000) {
        if (m[0] === '') { re.lastIndex++; continue; }
        const v = toNum(m[1] !== undefined ? m[1] : (m[0].match(/\d+(?:[.,]\d+)?/) || [])[0]);
        if (v !== null) vals.push(v);
      }
      regex = { matches: vals.length, max: vals.length ? Math.max(...vals) : null };
      if (vals.length) { best = { v: regex.max, href: null }; method = 'tu expresión'; }
    } catch (e) { regex = { error: e.message }; }
  }

  const title = meta('og:title') || clean(document.querySelector('h1')?.textContent) || document.title;
  let cover = meta('og:image') || meta('twitter:image') || null;
  try { cover = cover ? new URL(cover, location.href).href : null; } catch { cover = null; }
  const out = {
    url: location.href, kind: chapter !== null ? 'chapter' : 'series', chapter, latest: best ? best.v : null, latestUrl: best?.href || null,
    title: clean(title).slice(0, 200), cover,
  };
  if (!diag) return out;

  // Propuesta de expresión para enlaces que solo llevan un número (ej.: /leer/serie/55).
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const shapes = {};
  for (const c of numeric) {
    const m = pathOf(c.href).match(/^(.*?)(\d{1,5}(?:[.-]\d{1,2})?)$/);
    if (m) (shapes[m[1]] ||= []).push(c.v);
  }
  const shape = Object.entries(shapes).sort((a, b) => b[1].length - a[1].length)[0];
  const suggestion = shape && shape[1].length >= 3 ? { pattern: `${escRe(shape[0])}(\\d+(?:\\.\\d+)?)`, count: shape[1].length, max: Math.max(...shape[1]) } : null;
  const markers = [['script#__NEXT_DATA__', 'Next.js'], ['#__nuxt', 'Nuxt'], ['[ng-version]', 'Angular'], ['#root', 'React/SPA'], ['#app', 'Vue/SPA']]
    .filter(([sel]) => document.querySelector(sel)).map(([, n]) => n);
  return {
    ...out, method, links, regex, suggestion, markers,
    candidates: cands.map((c) => ({ ...c, related: isRel(c.href) })).sort((a, b) => b.v - a.v).slice(0, 12),
    candidateCount: cands.length, related: rel.length, numeric: numeric.length,
    loose: loose.sort((a, b) => b.v - a.v).slice(0, 8), looseCount: loose.length,
    iframes: document.querySelectorAll('iframe').length, textLength: clean(document.body?.innerText).length,
  };
}

// Se inyecta en una página de manhwaweb.com con la sesión iniciada: lee tus listas (Siguiendo, Pendiente,
// Finalizado, Abandonado) con la misma API que usa esa web. Debe ser autosuficiente (chrome.scripting).
// La sesión de ManhwaWeb se queda en el navegador: solo se devuelven título, portada y capítulos.
async function readManhwawebLibrary() {
  const token = localStorage.getItem('tokenCommers');
  if (!token) return { error: 'No has iniciado sesión en ManhwaWeb. Inicia sesión en esa web y vuelve a intentarlo.' };
  const API = 'https://api.manhwaweb.com';
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const num = (v) => { const n = Number(String(v).replace(',', '.')); return v !== null && v !== undefined && v !== '' && Number.isFinite(n) && n >= 0 ? n : null; };
  const items = [];
  const seen = new Set();
  try {
    for (const list of ['siguiendo', 'pendiente', 'finalizado', 'abandonado']) {
      for (let page = 0; page < 60; page++) {
        const r = await fetch(`${API}/follow/manhwa/${list}?page=${page}`, { headers: { Authorization: `Bearer ${token}` } });
        if (r.status === 401 || r.status === 403) return { error: 'ManhwaWeb rechazó tu sesión. Vuelve a iniciar sesión en esa web.' };
        if (!r.ok) return { error: `ManhwaWeb respondió HTTP ${r.status} al leer la lista «${list}».` };
        const data = await r.json();
        for (const m of data.manhwas2 || []) {
          const id = m.real_id || m._id;
          if (!id || seen.has(id)) continue;
          seen.add(id); // si una serie apareciera en dos listas, se queda con la primera
          items.push({ id, list, title: String(m.the_real_name || m.name_esp || id), cover: m._imagen || null, latest: num(m._numero_cap ?? m.numero_cap_esp), read: num(m.chapter) });
        }
        if (!data.next) break;
        await wait(350);
      }
      await wait(350);
    }
  } catch (e) { return { error: `No se pudo leer tu biblioteca: ${e.message}` }; }
  return { items };
}

// Se inyecta en lector-mangas.lat: lista las series que enlaza la página (inicio, listados, listas…).
// Devuelve [{ slug, title }]; el título sale del texto del enlace o, si no hay, del propio identificador.
function scanLectorMangaSeries() {
  const found = new Map();
  const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim().replace(/^\d+\s+[\d.,]+\s*[KMkm]?\s+/, '');
  for (const a of document.querySelectorAll('a[href]')) {
    let u;
    try { u = new URL(a.href, location.href); } catch { continue; }
    if (u.hostname.replace(/^www\./, '') !== 'lector-mangas.lat') continue;
    const m = u.pathname.match(/^\/comics\/([^/]+)\/?$/);
    if (!m) continue;
    let slug = m[1];
    try { slug = decodeURIComponent(slug); } catch { /* se queda tal cual */ }
    const t = clean(a.textContent) || clean(a.getAttribute('aria-label'));
    const cur = found.get(slug) || { slug, title: '' };
    if (!cur.title && t.length > 1 && !/^(leer|ver)$/i.test(t)) cur.title = t.slice(0, 120);
    found.set(slug, cur);
  }
  const pretty = (s) => s.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return [...found.values()].map((x) => ({ slug: x.slug, title: x.title || pretty(x.slug) }));
}

// Se inyecta en lector-mangas.lat: abre la página de cada serie (desde tu navegador, con una pausa entre una y
// otra) y saca título, portada y último capítulo. Mismo análisis que server/connectors.js (parseLectorSeries).
async function readLectorMangaSeries(slugs) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const decode = (t) => t.replace(/&(amp|lt|gt|quot|#39|#x27);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'" }[e]));
  const out = [];
  for (const slug of slugs) {
    try {
      const r = await fetch(`${location.origin}/comics/${encodeURIComponent(slug)}`, { credentials: 'omit' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const html = await r.text();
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
        title = og ? decode(og[1]).replace(/\s*[-|]\s*Leer online.*$/i, '') : '';
      }
      if (!cover) {
        const og = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']*)["']/);
        cover = og ? decode(og[1]) : null;
      }
      const re = new RegExp(`/comics/${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/capitulo-(\\d+(?:\\.\\d+)?)(?=["'#?/\\s])`, 'g');
      let latest = null;
      for (const m of html.matchAll(re)) { const n = Number(m[1]); if (latest === null || n > latest) latest = n; }
      const base = `${location.origin}/comics/${encodeURIComponent(slug)}`;
      if (!isSeries && latest === null) throw new Error('esa serie no existe o la página no trae datos');
      out.push({ slug, url: base, title: title.replace(/\s+/g, ' ').trim().slice(0, 200), cover: cover && /^https?:\/\//.test(cover) ? cover : null, latest, latestUrl: latest === null ? base : `${base}/capitulo-${latest}` });
    } catch (e) { out.push({ slug, error: e.message }); }
    await wait(450);
  }
  return out;
}

// Se inyecta en olympusxyz.com (o su otro dominio): lista las series que enlaza la página.
// Devuelve [{ slug, title }] con el identificador de la API (sin el «comic-» de la URL).
function scanOlympusSeries() {
  // Olympus cambia de dominio: olympusxyz.com y cualquier «zonaolympus.<dominio>».
  const isOly = (h) => /^(www\.)?olympusxyz\.com$/i.test(h) || /^zonaolympus\./i.test(h);
  const found = new Map();
  // El texto de la tarjeta viene mezclado: inicial, «201 caps», estado y título. Se deja solo el título.
  const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim()
    .replace(/^[^\s]\s?(?=\d+\s*caps|Activo|Finalizado|Pausado|Cancelado|Hiato|Abandonado)/i, '')
    .replace(/^\d+\s*caps\s*/i, '')
    .replace(/^(Activo|Finalizado|Pausado|Cancelado|Hiato|Abandonado)\s*/i, '');
  for (const a of document.querySelectorAll('a[href]')) {
    let u;
    try { u = new URL(a.href, location.href); } catch { continue; }
    if (!isOly(u.hostname)) continue;
    const m = u.pathname.match(/^\/series\/comic-([\w.-]+)\/?$/);
    if (!m) continue;
    const t = clean(a.textContent) || clean(a.getAttribute('aria-label'));
    const cur = found.get(m[1]) || { slug: m[1], title: '' };
    if (!cur.title && t.length > 1) cur.title = t.slice(0, 120);
    found.set(m[1], cur);
  }
  const pretty = (s) => s.replace(/-\d{8}-\d+$/, '').replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return [...found.values()].map((x) => ({ slug: x.slug, title: x.title || pretty(x.slug) }));
}

// Se inyecta en olympusxyz.com: pide a la API del propio sitio (desde tu navegador, con pausa) la ficha y la
// primera página de capítulos de cada serie. Mismo análisis que server/connectors.js (parseOlympus).
async function readOlympusSeries(slugs) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const site = 'https://olympusxyz.com';
  const get = async (path) => {
    const r = await fetch(path, { credentials: 'omit', headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };
  const out = [];
  for (const slug of slugs) {
    try {
      const api = `/api/series/${encodeURIComponent(slug)}`;
      const d = (await get(api))?.data;
      if (!d?.name) throw new Error('esa serie no existe o no trae datos');
      const list = (await get(`${api}/chapters?page=1&direction=desc&type=comic`))?.data;
      let last = null;
      for (const c of Array.isArray(list) ? list : []) {
        const n = Number(String(c?.name).replace(',', '.'));
        if (Number.isFinite(n) && n >= 0 && n <= 20000 && (!last || n > last.n)) last = { n, name: String(c.name) };
      }
      const base = `${site}/series/comic-${encodeURIComponent(slug)}`;
      out.push({ slug, url: base, title: String(d.name).replace(/\s+/g, ' ').trim().slice(0, 200), cover: typeof d.cover === 'string' && /^https?:\/\//.test(d.cover) ? d.cover : null, latest: last ? last.n : null, latestUrl: last ? `${base}/capitulo/${encodeURIComponent(last.name)}` : base });
    } catch (e) { out.push({ slug, error: e.message }); }
    await wait(450);
  }
  return out;
}

// Se inyecta en manhwaweb.com: lista de capítulos de la serie de la página ([[número, enlace], …]), pedida a la API
// del sitio desde tu navegador. Sirve para que «Leer» abra el siguiente capítulo aunque el servidor no llegue a ManhwaWeb.
async function readManhwawebChapters() {
  const parts = location.pathname.split('/').filter(Boolean);
  let id = parts[1] ? decodeURIComponent(parts[1]) : '';
  if (parts[0] === 'leer' || parts[0] === 'leer_18') id = id.replace(/-\d+(?:\.\d+)?_\d+$/, '');
  else if (parts[0] !== 'manhwa') return null;
  if (!id) return null;
  try {
    const r = await fetch(`https://api.manhwaweb.com/manhwa/see/${encodeURIComponent(id)}`, { credentials: 'omit' });
    if (!r.ok) return null;
    const d = await r.json();
    const linkOf = (c) => (typeof c?.link === 'string' && c.link) || (Array.isArray(c?.versions) ? c.versions : []).map((x) => x?.link).find((x) => typeof x === 'string' && x)
      || `https://manhwaweb.com/leer/${encodeURIComponent(id)}-${c.chapter}`;
    return (Array.isArray(d.chapters) ? d.chapters : [])
      .filter((c) => Number.isFinite(Number(c?.chapter)))
      .map((c) => [Number(c.chapter), linkOf(c)]);
  } catch { return null; }
}

// Se inyecta en olympusxyz.com con tu sesión iniciada: lee tus favoritos y tu historial de lectura (el último
// capítulo leído de cada serie). Devuelve { items: [{ slug, title, cover, read, list }] } o { error }.
async function readOlympusLibrary() {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const get = async (path) => {
    const r = await fetch(path, { headers: { accept: 'application/json' } });
    if (r.status === 401 || r.status === 403) throw Object.assign(new Error('No has iniciado sesión en Olympus. Inicia sesión en esta web y vuelve a intentarlo.'), { auth: true });
    if (!r.ok) throw new Error(`Olympus respondió HTTP ${r.status}`);
    return r.json();
  };
  const abs = (u) => (typeof u === 'string' && u ? new URL(u, location.origin).href : null);
  const num = (v) => { const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) && n >= 0 && n <= 20000 ? n : null; };
  const all = async (path) => {
    const out = [];
    for (let page = 1; page <= 50; page++) {
      const j = await get(`${path}?page=${page}`);
      out.push(...(Array.isArray(j?.data) ? j.data : []));
      if (!j?.meta || page >= j.meta.last_page) break;
      await wait(350);
    }
    return out;
  };
  try {
    await get('/api/user');
    const items = new Map();
    for (const c of await all('/api/user/comic-chapters')) {
      if (c?.type && c.type !== 'comic') continue;
      const slug = c?.comic_slug;
      if (!slug || items.has(slug)) continue; // el historial viene del más reciente al más antiguo
      items.set(slug, { slug, title: String(c.comic_name || slug), cover: abs(c.comic_cover), read: num(c.name), list: 'historial' });
    }
    for (const b of await all('/api/user/bookmarks')) {
      if (b?.type && b.type !== 'comic') continue;
      if (!b?.slug) continue;
      const cur = items.get(b.slug);
      if (cur) { cur.list = 'favoritos'; cur.cover = abs(b.cover) || cur.cover; continue; }
      items.set(b.slug, { slug: b.slug, title: String(b.name || b.slug), cover: abs(b.cover), read: null, list: 'favoritos' });
    }
    return { items: [...items.values()] };
  } catch (e) { return { error: e.message || String(e) }; }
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
