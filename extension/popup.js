'use strict';
const $ = (s) => document.querySelector(s);
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (n === null || n === undefined ? '—' : String(n));
const fail = (e) => { app.innerHTML = `<p class="err">${esc(e.message || e)}</p>`; };

let tab;
let page;
let rule = null;

async function main() {
  const { server, token } = await getConfig();
  $('#open').onclick = (e) => { e.preventDefault(); if (server) chrome.tabs.create({ url: server }); else chrome.runtime.openOptionsPage(); };
  if (!server || !token) {
    app.innerHTML = '<p>Primero conecta la extensión con tu servidor.</p><button class="primary" id="opt">Abrir opciones</button>';
    $('#opt').onclick = () => chrome.runtime.openOptionsPage();
    $('footer').hidden = true;
    return;
  }
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^https?:/.test(tab.url || '') || tab.url.startsWith(server)) {
    app.innerHTML = '<p class="muted">Abre la página de una serie o de un capítulo en la web donde lees.</p>';
    $('footer').hidden = true;
    return;
  }
  setupAuto();
  setupImport();
  rule = await apiCall(`/rule?url=${encodeURIComponent(tab.url)}`).catch(() => null);
  $('#diag').onclick = (e) => { e.preventDefault(); showDiag(); };
  try {
    [{ result: page }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: detectPage, args: [rule, false] });
  } catch (e) { return fail(`No se puede leer esta página: ${e.message}`); }
  const { matched } = await apiCall(`/match?url=${encodeURIComponent(page.url)}`);
  if (matched) showMatched(matched);
  else showUnmatched();
}

function detected() {
  return page.kind === 'chapter'
    ? `<p>Capítulo detectado: <b>${fmt(page.chapter)}</b></p>`
    : `<p>Página de serie · último capítulo detectado: <b>${fmt(page.latest)}</b></p>`;
}

function showMatched(s) {
  const link = s.links.find((l) => page.url.includes(new URL(l.url).hostname.replace(/^www\./, '')));
  app.innerHTML = `
    <h3>${esc(s.title)}</h3>
    <p class="muted">Vas en <b>${fmt(s.read)}</b> · último publicado <b>${fmt(s.best?.latest)}</b>${s.best ? ` (${esc(s.best.siteName)})` : ''}</p>
    ${detected()}
    <div class="col">
      ${page.kind === 'chapter' && page.chapter !== null ? `<button class="primary" id="save">Guardar: voy en el ${fmt(page.chapter)}</button>` : ''}
      ${page.kind === 'series' && page.latest !== null && link ? `<button id="latest">Actualizar último de ${esc(link.siteName)} a ${fmt(page.latest)}</button>` : ''}
    </div>
    <div id="msg"></div>`;
  const done = (res) => { $('#msg').className = 'ok'; $('#msg').textContent = res.changed?.length ? 'Guardado.' : 'Sin cambios.'; };
  $('#save') && ($('#save').onclick = async () => {
    try { done(await apiCall('/assign', { seriesId: s.id, url: page.url, kind: 'chapter', chapter: page.chapter })); } catch (e) { fail(e); }
  });
  $('#latest') && ($('#latest').onclick = async () => {
    try { done(await apiCall('/report', page)); } catch (e) { fail(e); }
  });
}

async function showUnmatched() {
  const list = await apiCall('/series');
  const host = new URL(page.url).hostname.replace(/^www\./, '');
  const options = (filter) => list.filter(filter).map((s) => `<option value="${esc(s.id)}">${esc(s.title)}</option>`).join('');
  if (page.kind === 'series') {
    app.innerHTML = `
      <p class="muted">Esta página no está en tu biblioteca.</p>
      ${detected()}
      <form id="f" class="col">
        <label>Título <input type="text" id="title" value="${esc(page.title)}" required></label>
        <label>Añadir como
          <select id="target"><option value="">Serie nueva</option>${options(() => true).replace(/<option value="([^"]+)">/g, '<option value="$1">Otra web de: ')}</select></label>
        <label>Vas en el capítulo <input type="number" id="read" step="any" min="0" placeholder="opcional"></label>
        <button class="primary">Añadir a MangaShelf</button>
      </form>
      <div id="msg"></div>`;
    $('#f').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await apiCall('/add', { url: page.url, title: $('#title').value, cover: page.cover, latest: page.latest, latestUrl: page.latestUrl,
          seriesId: $('#target').value || undefined, read: $('#read').value || undefined });
        app.innerHTML = '<p class="ok">Añadida. Activa abajo el seguimiento automático para que se actualice sola al visitarla.</p>';
      } catch (err) { fail(err); }
    };
    return;
  }
  const sameHost = options((s) => s.hosts.includes(host));
  app.innerHTML = `
    <p class="muted">No sé a qué serie pertenece este capítulo.</p>
    ${detected()}
    ${sameHost ? `<form id="f" class="col">
        <label>Serie <select id="sid">${sameHost}</select></label>
        <button class="primary">Guardar: voy en el ${fmt(page.chapter)}</button>
      </form>
      <p class="muted small">Se recordará esta ruta para reconocer los siguientes capítulos.</p>`
    : `<p>Ninguna serie de tu biblioteca tiene un enlace de <b>${esc(host)}</b>. Abre la página de la serie en esta web y añádela desde ahí.</p>`}
    <div id="msg"></div>`;
  $('#f') && ($('#f').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await apiCall('/assign', { seriesId: $('#sid').value, url: page.url, kind: 'chapter', chapter: page.chapter });
      $('#msg').className = 'ok';
      $('#msg').textContent = 'Guardado.';
    } catch (err) { fail(err); }
  });
}

// ---------- Importar la biblioteca de ManhwaWeb ----------
const LIST_NAME = { siguiendo: 'Siguiendo', pendiente: 'Pendiente', finalizado: 'Finalizado', abandonado: 'Abandonado' };

function setupImport() {
  let host = '';
  try { host = new URL(tab.url).hostname.toLowerCase(); } catch { return; }
  const list = LIST_SITES[host.replace(/^www\./, '')];
  if (list) return setupLector(list);
  if (host !== 'manhwaweb.com' && host !== 'www.manhwaweb.com') return;
  const box = $('#imp');
  box.hidden = false;
  box.innerHTML = `<div class="sugg"><b>Tu biblioteca de ManhwaWeb</b>
    <p class="small muted">Trae a MangaShelf todo lo que sigues allí, con tu capítulo y la portada. Lo que ya tengas aquí no se toca.</p>
    <button id="imp-go">Importar mi biblioteca</button><div id="imp-msg" class="small"></div></div>`;
  $('#imp-go').onclick = runImport;
}

async function runImport() {
  const btn = $('#imp-go');
  const msg = $('#imp-msg');
  const say = (text, cls = '') => { msg.className = `small ${cls}`; msg.textContent = text; };
  btn.disabled = true;
  try {
    say('Leyendo tus listas de ManhwaWeb…');
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readManhwawebLibrary });
    if (!result || result.error) throw new Error(result?.error || 'No se pudo leer la biblioteca');
    if (!result.items.length) throw new Error('Tu biblioteca de ManhwaWeb está vacía.');
    const total = { created: 0, skipped: 0, failed: [] };
    for (let i = 0; i < result.items.length; i += 100) {
      say(`Enviando a MangaShelf… ${Math.min(i + 100, result.items.length)} de ${result.items.length}`);
      const r = await apiCall('/import', { items: result.items.slice(i, i + 100) });
      total.created += r.created;
      total.skipped += r.skipped;
      total.failed.push(...r.failed);
    }
    const byList = {};
    for (const it of result.items) byList[it.list] = (byList[it.list] || 0) + 1;
    const detail = Object.entries(byList).map(([l, n]) => `${LIST_NAME[l]}: ${n}`).join(' · ');
    msg.className = 'small ok';
    msg.innerHTML = `Listo: ${total.created} importadas, ${total.skipped} ya estaban${total.failed.length ? `, ${total.failed.length} con error` : ''}.<br><span class="muted">${esc(detail)}</span>`
      + (total.failed.length ? `<ul class="hints">${total.failed.slice(0, 5).map((f) => `<li>${esc(f.title)}: ${esc(f.error)}</li>`).join('')}</ul>` : '');
    btn.textContent = 'Importar de nuevo';
  } catch (e) { say(e.message || String(e), 'err'); }
  btn.disabled = false;
}

// ---------- Añadir varias series desde una lista (Lector Manga, Olympus) ----------
let lectorFound = [];
let listSite = null;
// Webs sin biblioteca que importar: se eligen series de la página abierta.
const LIST_SITES = {
  'lector-mangas.lat': { name: 'Lector Manga', scan: scanLectorMangaSeries, read: readLectorMangaSeries, empty: 'Abre el catálogo, una lista o el inicio.' },
  'olympusxyz.com': { name: 'Olympus', scan: scanOlympusSeries, read: readOlympusSeries, library: readOlympusLibrary, empty: 'Abre el archivo de series, los rankings o el inicio.' },
  'zonaolympus.gettocaboca.com': { name: 'Olympus', scan: scanOlympusSeries, read: readOlympusSeries, library: readOlympusLibrary, empty: 'Abre el archivo de series, los rankings o el inicio.' },
};

async function setupLector(site) {
  listSite = site;
  const box = $('#imp');
  box.hidden = false;
  box.innerHTML = (site.library ? `<div class="sugg"><b>Tu biblioteca de ${esc(site.name)}</b>
      <p class="small muted">Importa tus favoritos y tu historial de lectura (por dónde vas en cada serie). Necesitas tener la sesión iniciada en esta web.</p>
      <button id="lib-go">Importar mi biblioteca</button><div id="lib-msg" class="small"></div></div>` : '')
    + '<div class="sugg"><b>Series de esta página</b><div id="lm" class="small muted">Buscando series…</div></div>';
  if (site.library) $('#lib-go').onclick = runLibraryImport;
  const lm = $('#lm');
  try {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: site.scan });
    lectorFound = result || [];
  } catch (e) { lm.className = 'small err'; lm.textContent = `No se pudo leer la página: ${e.message}`; return; }
  if (!lectorFound.length) { lm.textContent = `No hay series en esta página. ${site.empty}`; return; }
  lm.className = 'small';
  lm.innerHTML = `<p class="muted">${lectorFound.length} series. Marca las que quieras seguir; se añaden con su portada y su último capítulo.</p>
    <div class="row"><a href="#" id="lm-all">Todas</a> · <a href="#" id="lm-none">Ninguna</a></div>
    <div id="lm-list" style="max-height:170px;overflow:auto;margin:6px 0">${lectorFound.map((x, i) => `<label class="check" style="display:block"><input type="checkbox" data-i="${i}" checked> ${esc(x.title)}</label>`).join('')}</div>
    <label class="check"><input type="checkbox" id="lm-read" checked> Dejarlas al día (sin pendientes)</label>
    <p class="muted" style="margin:2px 0 6px">Si lo desmarcas, empiezan «sin leer» y verás todos sus capítulos como nuevos.</p>
    <button id="lm-go">Añadir a MangaShelf</button><div id="lm-msg" class="small"></div>`;
  const boxes = () => [...lm.querySelectorAll('#lm-list input')];
  const count = () => { const n = boxes().filter((b) => b.checked).length; $('#lm-go').textContent = n ? `Añadir ${n} serie${n === 1 ? '' : 's'}` : 'Elige alguna serie'; $('#lm-go').disabled = !n; };
  lm.addEventListener('change', count);
  $('#lm-all').onclick = (e) => { e.preventDefault(); boxes().forEach((b) => { b.checked = true; }); count(); };
  $('#lm-none').onclick = (e) => { e.preventDefault(); boxes().forEach((b) => { b.checked = false; }); count(); };
  $('#lm-go').onclick = runLector;
  count();
}

// Importa favoritos + historial de una web con cuenta (Olympus). Lo lee todo tu navegador: la sesión no sale de él.
async function runLibraryImport() {
  const btn = $('#lib-go');
  const msg = $('#lib-msg');
  const say = (text, cls = '') => { msg.className = `small ${cls}`; msg.textContent = text; };
  btn.disabled = true;
  try {
    say('Leyendo tu biblioteca…');
    const [{ result: lib }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: listSite.library });
    if (!lib || lib.error) throw new Error(lib?.error || 'No se pudo leer tu biblioteca');
    if (!lib.items.length) throw new Error('No hay series en tus favoritos ni en tu historial.');
    const total = { created: 0, skipped: 0, failed: [] };
    for (let i = 0; i < lib.items.length; i += 8) {
      const part = lib.items.slice(i, i + 8);
      say(`Leyendo series… ${i} de ${lib.items.length}`);
      const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: listSite.read, args: [part.map((x) => x.slug)] });
      const ok = [];
      for (const r of result || []) {
        const it = part.find((x) => x.slug === r.slug);
        if (r.error) { total.failed.push({ title: it?.title || r.slug, error: r.error }); continue; }
        ok.push({ url: r.url, title: r.title || it?.title, cover: r.cover || it?.cover, latest: r.latest, latestUrl: r.latestUrl, read: it?.read ?? null });
      }
      if (ok.length) {
        const r = await apiCall('/bulk', { items: ok });
        total.created += r.created;
        total.skipped += r.skipped;
        total.failed.push(...r.failed);
      }
    }
    msg.className = 'small ok';
    msg.innerHTML = `Listo: ${total.created} importadas, ${total.skipped} ya estaban${total.failed.length ? `, ${total.failed.length} con error` : ''}.`
      + (total.failed.length ? `<ul class="hints">${total.failed.slice(0, 5).map((f) => `<li>${esc(f.title)}: ${esc(f.error)}</li>`).join('')}</ul>` : '');
  } catch (e) { say(e.message || String(e), 'err'); }
  btn.disabled = false;
}

async function runLector() {
  const btn = $('#lm-go');
  const msg = $('#lm-msg');
  const say = (text, cls = '') => { msg.className = `small ${cls}`; msg.textContent = text; };
  const picked = [...document.querySelectorAll('#lm-list input')].filter((b) => b.checked).map((b) => lectorFound[Number(b.dataset.i)]);
  if (!picked.length) return;
  const upToDate = $('#lm-read').checked;
  btn.disabled = true;
  const total = { created: 0, skipped: 0, failed: [] };
  try {
    // De 8 en 8: cada una abre la página de la serie en tu navegador, con una pausa para no saturar la web.
    for (let i = 0; i < picked.length; i += 8) {
      const part = picked.slice(i, i + 8);
      say(`Leyendo series… ${i} de ${picked.length}`);
      const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: listSite.read, args: [part.map((x) => x.slug)] });
      const ok = [];
      for (const r of result || []) {
        if (r.error) { total.failed.push({ title: part.find((x) => x.slug === r.slug)?.title || r.slug, error: r.error }); continue; }
        ok.push({ url: r.url, title: r.title || part.find((x) => x.slug === r.slug)?.title, cover: r.cover, latest: r.latest, latestUrl: r.latestUrl, read: upToDate ? r.latest : null });
      }
      if (ok.length) {
        const r = await apiCall('/bulk', { items: ok });
        total.created += r.created;
        total.skipped += r.skipped;
        total.failed.push(...r.failed);
      }
    }
    msg.className = 'small ok';
    msg.innerHTML = `Listo: ${total.created} añadidas, ${total.skipped} ya estaban${total.failed.length ? `, ${total.failed.length} con error` : ''}.`
      + (total.failed.length ? `<ul class="hints">${total.failed.slice(0, 5).map((f) => `<li>${esc(f.title)}: ${esc(f.error)}</li>`).join('')}</ul>` : '');
  } catch (e) { say(e.message || String(e), 'err'); }
  btn.disabled = false;
}

// Diagnóstico de la página tal como la ve tu navegador (ya cargada, con JavaScript).
async function showDiag() {
  let d;
  try {
    [{ result: d }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: detectPage, args: [rule, true] });
  } catch (e) { return fail(`No se puede leer esta página: ${e.message}`); }
  const hints = [];
  if (d.kind === 'chapter') hints.push(`Es un capítulo: el ${fmt(d.chapter)} (sacado de la URL o del título).`);
  if (d.latest !== null) hints.push(`Último capítulo: ${fmt(d.latest)}, detectado por ${d.method}.`);
  else hints.push('No se encontró ningún número de capítulo en la página.');
  if (d.candidateCount && !d.related) hints.push('Los capítulos enlazados no comparten la ruta de esta serie: pueden ser de otras series. Abre la página de la serie, no la portada.');
  if (!d.candidateCount && d.looseCount) hints.push(`Hay ${d.looseCount} textos de capítulo sin enlace (botones o listas con JavaScript); se usa el mayor.`);
  if (!d.candidateCount && d.numeric) hints.push(`Hay ${d.numeric} enlaces que solo tienen un número.`);
  if (d.iframes && d.latest === null) hints.push(`La página tiene ${d.iframes} iframes: la lista podría estar dentro de uno y no se puede leer.`);
  if (d.regex) hints.push(d.regex.error ? `Tu expresión falla: ${d.regex.error}` : `Tu expresión del sitio: ${d.regex.matches} coincidencias, máximo ${fmt(d.regex.max)}.`);
  app.innerHTML = `
    <h3>Diagnóstico</h3>
    <ul class="hints">${hints.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>
    ${d.suggestion ? `<div class="sugg"><div class="small">Expresión propuesta (${d.suggestion.count} enlaces, máximo ${d.suggestion.max}). Pégala en Sitios → Editar → Expresión:</div>
      <code>${esc(d.suggestion.pattern)}</code> <button id="cp">Copiar</button></div>` : ''}
    <details><summary class="small">Datos (${d.links} enlaces · ${d.textLength} caracteres${d.markers.length ? ' · ' + esc(d.markers.join(', ')) : ''})</summary>
      <ol class="small">${d.candidates.map((c) => `<li><b>${fmt(c.v)}</b>${c.related ? ' ✓' : ''} ${esc(c.text)}</li>`).join('') || '<li>Sin enlaces de capítulo</li>'}</ol>
      ${d.loose.length ? `<div class="small muted">Sin enlace: ${d.loose.map((l) => esc(l.text)).join(' · ')}</div>` : ''}
    </details>
    <button id="back">Volver</button>`;
  $('#cp') && ($('#cp').onclick = () => navigator.clipboard.writeText(d.suggestion.pattern).then(() => { $('#cp').textContent = 'Copiada'; }));
  $('#back').onclick = () => location.reload();
}

async function setupAuto() {
  const pattern = originPattern(tab.url);
  $('#host').textContent = new URL(tab.url).hostname;
  $('#auto').checked = await chrome.permissions.contains({ origins: [pattern] });
  $('#auto').onchange = async (e) => {
    // El permiso se pide aquí porque necesita un clic del usuario; se puede quitar cuando quieras.
    if (e.target.checked) e.target.checked = await chrome.permissions.request({ origins: [pattern] });
    else await chrome.permissions.remove({ origins: [pattern] });
  };
}

main().catch(fail);
