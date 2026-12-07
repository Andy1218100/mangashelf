'use strict';
const $ = (s) => document.querySelector(s);
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (n === null || n === undefined ? '—' : String(n));
const fail = (e) => { app.innerHTML = `<p class="err">${esc(e.message || e)}</p>`; };

let tab;
let page;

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
  try {
    [{ result: page }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: detectPage });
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
