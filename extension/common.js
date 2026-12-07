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
