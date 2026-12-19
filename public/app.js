'use strict';
// MangaShelf — rastreador de bibliotecas de manga y manhwa (interfaz sin frameworks).

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const enc = encodeURIComponent;
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let me = null; // usuario con sesión iniciada

async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', headers: { 'X-Requested-With': 'MangaShelf' }, credentials: 'same-origin' };
  if (opts.body !== undefined) {
    init.body = JSON.stringify(opts.body);
    init.headers['Content-Type'] = 'application/json';
    if (!opts.method) init.method = 'POST';
  }
  const r = await fetch('/api' + path, init);
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && !path.startsWith('/auth/')) {
    me = null;
    boot();
    throw new Error('Tu sesión ha caducado. Vuelve a iniciar sesión.');
  }
  if (r.status === 403 && data.mustChange) { if (me) me.mustChange = true; mustChangeView(); }
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}
const isAdmin = () => me?.role === 'admin';

function toast(msg, err = false, undo = null) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (err ? ' err' : '');
  if (undo) {
    const b = document.createElement('button');
    b.className = 'btn sm';
    b.style.marginLeft = '10px';
    b.textContent = 'Deshacer';
    b.onclick = async () => { t.hidden = true; try { await undo(); } catch (e) { toast(e.message, true); } };
    t.append(b);
  }
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), err ? 6000 : undo ? 8000 : 3000);
}

const rtf = new Intl.RelativeTimeFormat('es', { numeric: 'auto' });
function ago(iso) {
  if (!iso) return '';
  const s = (new Date(iso) - Date.now()) / 1000;
  const units = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
  for (const [u, n] of units) if (Math.abs(s) >= n) return rtf.format(Math.round(s / n), u);
  return 'ahora';
}
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('es') : '');
const fmtCh = (n) => (n === null || n === undefined ? '—' : String(n));
const STATUS = { reading: 'Leyendo', plan: 'Pendiente', paused: 'En pausa', completed: 'Terminada', dropped: 'Abandonada' };
const VIA = { server: 'servidor', ext: 'extensión', manual: 'a mano' };
// Las portadas vienen de webs externas: sin Referer para no delatar desde dónde se piden.
const coverImg = (src, cls = 'cover') => (src ? `<img class="${cls}" src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<div class="${cls}"></div>`);
const errorBox = (e) => `<div class="error">${esc(e.message || e)}</div>`;
const extLink = (url, label, cls = 'btn sm', attrs = '') => `<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener noreferrer" ${attrs}>${label}</a>`;
// «1 solo capítulo nuevo»: vas por detrás del último, pero a no más de un capítulo.

// ---------- Arranque y sesión ----------
async function boot() {
  if (cleanup) { cleanup(); cleanup = null; }
  let state;
  try { state = await api('/auth/state'); } catch (e) { view.innerHTML = errorBox(e); return; }
  me = state.user;
  renderNav();
  if (state.setupRequired) return setupView();
  if (!me) return loginView();
  if (me.mustChange) return mustChangeView();
  router();
}

// Primera vez con la contraseña temporal que te dio el administrador: hay que elegir una propia para seguir.
function mustChangeView() {
  authCard('Elige tu contraseña', `
    <p class="muted small">Entraste con una contraseña temporal. Elige una nueva para empezar a usar MangaShelf.</p>
    <form class="form" id="mcf">
      <label>Contraseña temporal <input type="password" id="mcur" autocomplete="current-password" required autofocus></label>
      <label>Nueva contraseña (mín. 8) <input type="password" id="mnp" autocomplete="new-password" minlength="8" required></label>
      <label>Repite la nueva <input type="password" id="mnp2" autocomplete="new-password" required></label>
      <div id="mcerr"></div>
      <button class="btn primary">Guardar y entrar</button>
    </form>`);
  $('#mcf').onsubmit = async (e) => {
    e.preventDefault();
    if ($('#mnp').value !== $('#mnp2').value) { $('#mcerr').innerHTML = errorBox('Las contraseñas no coinciden'); return; }
    try {
      await api('/me/password', { method: 'PUT', body: { current: $('#mcur').value, password: $('#mnp').value } });
      toast('Contraseña guardada');
      boot();
    } catch (err) { $('#mcerr').innerHTML = errorBox(err); }
  };
}

function renderNav() {
  const links = [['library', 'Biblioteca'], ['add', 'Añadir'], ['updates', 'Novedades'], ['sites', 'Sitios']];
  if (isAdmin()) links.push(['admin', 'Admin']);
  $('#nav').innerHTML = me && !me.mustChange ? links.map(([k, v]) => `<a href="#/${k}" data-nav="${k}">${v}</a>`).join('') : '';
  $('#account').innerHTML = me
    ? `<a href="#/account" data-nav="account" class="who" title="Mi cuenta">${esc(me.username)}${isAdmin() ? ' <span class="pill">admin</span>' : ''}</a>
       <button class="btn sm ghost" id="logout">Salir</button>`
    : '';
  $('#logout') && ($('#logout').onclick = async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    me = null;
    location.hash = '#/library';
    boot();
  });
}

function authCard(title, inner) {
  view.innerHTML = `<div class="auth"><div class="box">
    <div class="brand" style="margin-bottom:14px"><span class="logo"></span>MangaShelf</div>
    <h1 style="margin-bottom:14px">${title}</h1>${inner}</div></div>`;
}

function loginView() {
  authCard('Iniciar sesión', `
    <form class="form" id="lf">
      <label>Usuario <input type="text" id="lu" autocomplete="username" required autofocus></label>
      <label>Contraseña <input type="password" id="lp" autocomplete="current-password" required></label>
      <div id="lerr"></div>
      <button class="btn primary">Entrar</button>
    </form>`);
  $('#lf').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/auth/login', { body: { username: $('#lu').value.trim(), password: $('#lp').value } });
      boot();
    } catch (err) { $('#lerr').innerHTML = errorBox(err); }
  };
}

function setupView() {
  authCard('Configuración inicial', `
    <p class="muted small">Crea la cuenta de administrador. El código de instalación aparece en la consola donde arrancaste el servidor.</p>
    <form class="form" id="sf">
      <label>Código de instalación <input type="text" id="st" required autocomplete="off" style="text-transform:uppercase"></label>
      <label>Usuario administrador <input type="text" id="su" required autocomplete="username" minlength="3" maxlength="32"></label>
      <label>Contraseña (mín. 8 caracteres) <input type="password" id="sp" required autocomplete="new-password" minlength="8"></label>
      <label>Repite la contraseña <input type="password" id="sp2" required autocomplete="new-password"></label>
      <div id="serr"></div>
      <button class="btn primary">Crear administrador</button>
    </form>`);
  $('#sf').onsubmit = async (e) => {
    e.preventDefault();
    if ($('#sp').value !== $('#sp2').value) { $('#serr').innerHTML = errorBox('Las contraseñas no coinciden'); return; }
    try {
      await api('/auth/setup', { body: { token: $('#st').value.trim(), username: $('#su').value.trim(), password: $('#sp').value } });
      location.hash = '#/add';
      boot();
    } catch (err) { $('#serr').innerHTML = errorBox(err); }
  };
}

// ---------- Router ----------
let cleanup = null;
async function router() {
  if (cleanup) { cleanup(); cleanup = null; }
  if (!me) return;
  const hash = location.hash.slice(1) || '/library';
  const [pathPart, queryPart] = hash.split('?');
  const segs = pathPart.split('/').filter(Boolean).map(decodeURIComponent);
  const query = new URLSearchParams(queryPart || '');
  const page = segs[0] || 'library';
  $$('header a[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === page));
  window.scrollTo(0, 0);
  try {
    const views = { library, series, add, updates, sites, account };
    if (isAdmin()) views.admin = admin;
    await (views[page] || library)(segs.slice(1), query);
  } catch (e) {
    view.innerHTML = errorBox(e);
  }
}
window.addEventListener('hashchange', router);

function openModal(html) {
  $('#modal-body').innerHTML = html;
  $('#modal').showModal();
  return $('#modal-body');
}
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' || e.target.closest('[data-close]')) $('#modal').close(); });

// ---------- Biblioteca ----------
const FILTERS = [['new', 'Con capítulos nuevos'], ['reading', 'Leyendo'], ['all', 'Todas'], ['plan', 'Pendientes'],
  ['paused', 'En pausa'], ['completed', 'Terminadas'], ['dropped', 'Abandonadas']];
const matchFilter = (i, f) => (f === 'all' ? true : f === 'new' ? i.behind > 0 && !['dropped', 'plan'].includes(i.status) : i.status === f);
const lastChange = (i) => i.links.reduce((m, l) => (l.changedAt && l.changedAt > m ? l.changedAt : m), '');

async function library(_segs, query) {
  view.innerHTML = `<div class="loading">Cargando biblioteca…</div>`;
  const items = await api('/series');
  const filter = query.get('f') || (items.some((i) => matchFilter(i, 'new')) ? 'new' : 'all');
  view.innerHTML = `
    <div class="head">
      <h1>Biblioteca</h1><span class="muted">${items.length} series</span>
      <span class="spacer"></span>
      <div class="seg" id="viewseg" role="group" aria-label="Vista">
        <button type="button" data-v="grid" title="Portadas grandes" aria-label="Portadas grandes">▦</button>
        <button type="button" data-v="list" title="Lista" aria-label="Lista">☰</button>
      </div>
      <input type="search" id="filter" placeholder="Buscar título…">
      <select id="sort">
        <option value="behind">Más capítulos por leer</option>
        <option value="changed">Actualizado recientemente</option>
        <option value="readAt">Leído recientemente</option>
        <option value="title">Título</option>
      </select>
      <button class="btn" id="check"><span class="hide-sm">Comprobar ahora</span><span class="show-sm">Comprobar</span></button>
      <button class="btn" id="covers" title="Guarda en el servidor las portadas que aún se cargan desde otras webs"><span class="hide-sm">Descargar portadas</span><span class="show-sm">Portadas</span></button>
      <a class="btn primary" id="addbtn" href="#/add">Añadir</a>
    </div>
    <div class="tabs">${FILTERS.map(([k, v]) => `<a class="tab ${k === filter ? 'active' : ''}" href="#/library?f=${k}">${v}
      <span class="small">${items.filter((i) => matchFilter(i, k)).length}</span></a>`).join('')}</div>
    <div id="checkstatus"></div>
    <div id="coverstatus"></div>
    <div id="list"></div>`;
  const activeTab = $('.tabs .tab.active');
  if (activeTab) activeTab.parentElement.scrollLeft = activeTab.offsetLeft - 24;
  const getMode = () => { try { return localStorage.getItem('ms_view') === 'list' ? 'list' : 'grid'; } catch { return 'grid'; } };
  let mode = getMode();
  const draw = () => {
    $$('#viewseg button').forEach((b) => b.classList.toggle('on', b.dataset.v === mode));
    const q = $('#filter').value.toLowerCase();
    const sort = $('#sort').value;
    const list = items.filter((i) => matchFilter(i, filter) && i.title.toLowerCase().includes(q));
    if (sort === 'behind') list.sort((a, b) => (b.behind ?? -1) - (a.behind ?? -1) || a.title.localeCompare(b.title));
    if (sort === 'changed') list.sort((a, b) => lastChange(b).localeCompare(lastChange(a)));
    if (sort === 'readAt') list.sort((a, b) => String(b.readAt || '').localeCompare(String(a.readAt || '')));
    if (sort === 'title') list.sort((a, b) => a.title.localeCompare(b.title));
    $('#list').innerHTML = !items.length
      ? `<div class="empty">Tu biblioteca está vacía.<br><br>Añade una serie pegando la URL de su página en la web donde la lees, o usa la extensión del navegador.
         <br><br><a class="btn primary" href="#/add">Añadir serie</a></div>`
      : !list.length ? '<div class="empty">Nada en este filtro.</div>'
      : mode === 'grid' ? `<div class="pgrid">${list.map(cardHtml).join('')}</div>`
      : `<div class="shelf">${list.map(rowHtml).join('')}</div>`;
  };
  $('#filter').oninput = draw;
  $('#viewseg').onclick = (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    mode = b.dataset.v;
    try { localStorage.setItem('ms_view', mode); } catch { /* sin almacenamiento */ }
    draw();
  };
  $('#sort').onchange = draw;
  $('#check').onclick = () => startCheck($('#checkstatus'), () => library(null, query));
  $('#covers').onclick = async (e) => {
    e.target.disabled = true;
    try {
      const r = await api('/covers/download', { method: 'POST' });
      if (!r.queued) toast('No hay portadas pendientes: todas están guardadas o las series no tienen portada.');
      else await watchCovers($('#coverstatus'), () => library(null, query));
    } catch (err) { toast(err.message, true); }
    e.target.disabled = false;
  };
  $('#list').addEventListener('click', async (e) => {
    if (e.target.closest('[data-go]')) return; // «Leer» solo abre la web; el capítulo se marca al leerlo (extensión o app)
    const b = e.target.closest('[data-step]');
    if (!b) return;
    const item = items.find((i) => i.id === b.closest('[data-id]').dataset.id);
    const next = Math.max(0, Math.floor((item.read ?? 0) + Number(b.dataset.step)));
    try {
      Object.assign(item, await api(`/series/${enc(item.id)}`, { method: 'PUT', body: { read: next } }));
      draw();
    } catch (err) { toast(err.message, true); }
  });
  draw();
  watchCheck($('#checkstatus'));
}

// Sigue la descarga de portadas (en segundo plano en el servidor) y avisa al terminar.
async function watchCovers(el, onDone) {
  while (el.isConnected) {
    const st = await api('/covers/status');
    if (!st.running) {
      el.innerHTML = '';
      toast(st.failed
        ? `Portadas: ${st.total - st.failed} guardadas, ${st.failed} fallaron. Última: ${st.lastError}`
        : `Portadas guardadas: ${st.total}`, st.failed > 0);
      return onDone();
    }
    el.innerHTML = `<div class="box small">Descargando portadas… ${st.done} de ${st.total}</div>`;
    await new Promise((r) => setTimeout(r, 2000));
  }
}

// Tarjeta grande: la portada abre la ficha; debajo, − / + y el botón para leer (todo con tamaño táctil).
function cardHtml(i) {
  const errs = i.links.filter((l) => l.error).length;
  const go = i.behind > 0 ? (i.next?.url || i.best.url) : (i.readUrl || i.best?.url || i.links[0]?.url);
  const state = !i.best ? 'none' : i.behind > 0 ? 'behind' : 'ok';
  return `<div class="pcard" data-id="${esc(i.id)}">
    <a class="pc-cover" href="#/series/${enc(i.id)}" title="${esc(i.title)}">
      ${coverImg(i.cover, 'cover')}
      ${i.status !== 'reading' ? `<span class="pc-status">${esc(STATUS[i.status] || i.status)}</span>` : ''}
      ${i.behind > 0 ? `<span class="pc-new" title="Capítulos por leer">+${i.behind}</span>` : ''}
      ${errs ? `<span class="pc-err" title="Hay enlaces con errores; mira la ficha">!</span>` : ''}
      <span class="pc-bar ${state}" title="Vas en ${fmtCh(i.read)} · último ${fmtCh(i.best?.latest)}">${fmtCh(i.read)} / ${fmtCh(i.best?.latest)}</span>
    </a>
    <a class="pc-title" href="#/series/${enc(i.id)}">${esc(i.title)}</a>
    <div class="pc-actions">
      <button class="btn" data-step="-1" title="Un capítulo menos" aria-label="Un capítulo menos">−</button>
      <button class="btn" data-step="1" title="Un capítulo más" aria-label="Un capítulo más">+</button>
      ${go ? extLink(go, i.behind > 0 ? 'Leer' : 'Abrir', 'btn primary pc-go', `data-go${i.behind > 0 && i.next ? ` title="Abre el capítulo ${esc(fmtCh(i.next.n))}"` : ''}`) : '<span></span>'}
    </div>
  </div>`;
}

function rowHtml(i) {
  const others = i.links.filter((l) => l.id !== i.best?.linkId && l.latest !== null).sort((a, b) => b.latest - a.latest);
  const errs = i.links.filter((l) => l.error).length;
  const go = i.behind > 0 ? (i.next?.url || i.best.url) : (i.readUrl || i.best?.url || i.links[0]?.url);
  return `<div class="srow" data-id="${esc(i.id)}">
    <a href="#/series/${enc(i.id)}">${coverImg(i.cover, 'thumb')}</a>
    <div class="main">
      <a class="t" href="#/series/${enc(i.id)}">${esc(i.title)}</a>
      <div class="sub">
        <span class="pill">${esc(STATUS[i.status] || i.status)}</span>
        ${i.best ? `<span>Último: <b>${fmtCh(i.best.latest)}</b> en ${esc(i.best.siteName)}</span>` : '<span class="muted">Sin datos de capítulos</span>'}
        ${others.length ? `<span class="muted">${others.slice(0, 3).map((l) => `${esc(l.siteName)} ${fmtCh(l.latest)}`).join(' · ')}</span>` : ''}
        ${errs ? `<span class="badge bad" title="Hay enlaces con errores; mira la ficha">${errs} con error</span>` : ''}
      </div>
    </div>
    <div class="progressbox">
      <button class="btn sm ghost" data-step="-1" title="Un capítulo menos">−</button>
      <div class="readnum" title="Capítulo por el que vas"><span class="muted small">Vas en</span><b>${fmtCh(i.read)}</b></div>
      <button class="btn sm ghost" data-step="1" title="Un capítulo más">+</button>
    </div>
    <div class="actions">
      ${i.behind > 0 ? `<span class="badge">+${i.behind}</span>` : i.behind === 0 ? '<span class="badge ok">Al día</span>' : ''}
      ${go ? extLink(go, i.behind > 0 && i.next ? `Leer ${esc(fmtCh(i.next.n))}` : i.behind > 0 ? 'Leer' : 'Abrir', 'btn sm primary', 'data-go') : ''}
    </div>
  </div>`;
}

async function startCheck(el, after) {
  try {
    await api('/check', { method: 'POST' });
    el.dataset.watching = '1';
    watchCheck(el, after);
  } catch (e) { toast(e.message, true); }
}

function watchCheck(el, after) {
  let timer;
  const tick = async () => {
    const s = await api('/check/status').catch(() => null);
    if (!s || !el.isConnected) return;
    if (s.running) {
      el.dataset.watching = '1';
      el.innerHTML = `<div class="box" style="margin-bottom:18px">
        <div class="row"><b>Comprobando tus sitios…</b><span class="muted small">${s.done}/${s.total}</span></div>
        <div class="progress" style="margin-top:8px"><i style="width:${s.total ? (s.done / s.total) * 100 : 0}%"></i></div></div>`;
      timer = setTimeout(tick, 1500);
    } else if (el.dataset.watching) {
      delete el.dataset.watching;
      el.innerHTML = '';
      toast('Comprobación terminada');
      if (after) after();
    }
  };
  tick();
  const prev = cleanup;
  cleanup = () => { clearTimeout(timer); if (prev) prev(); };
}

// ---------- Portada manual ----------
// Reduce la imagen elegida (máx. 600 px de ancho) antes de subirla: la biblioteca carga muchas portadas a la vez.
// Los GIF se suben tal cual para no perder la animación; si el navegador no puede procesarla, se sube el original.
async function shrinkImage(file) {
  if (file.type === 'image/gif' || file.size < 150 * 1024) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 600 / bmp.width);
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((ok) => c.toBlob(ok, 'image/webp', 0.88));
    return blob && blob.type === 'image/webp' && blob.size < file.size ? blob : file;
  } catch { return file; }
}

// ---------- Ficha de una serie ----------
async function series([id]) {
  view.innerHTML = `<div class="loading">Cargando…</div>`;
  draw(await api(`/series/${enc(id)}`));

  function draw(s) {
    const links = [...s.links].sort((a, b) => (b.latest ?? -1) - (a.latest ?? -1));
    view.innerHTML = `
      <div class="head"><a class="btn sm ghost" href="#/library">← Biblioteca</a></div>
      <div class="detail">
        <div>${coverImg(s.cover)}
          <div class="row" style="margin-top:8px"><button type="button" class="btn sm" id="coverbtn">Cambiar portada</button></div>
          <div class="box coverbox" id="coverbox" hidden>
            <label class="form" style="max-width:none">Subir una imagen (JPG, PNG, WebP o GIF)
              <input type="file" id="cfile" accept="image/jpeg,image/png,image/webp,image/gif"></label>
            <form class="row" id="curlf">
              <input type="text" id="curl" placeholder="o pega la dirección de una imagen" style="flex:1;min-width:0">
              <button class="btn sm">Usar</button>
            </form>
            <button type="button" class="btn sm ghost danger" id="cclear">Quitar portada</button>
          </div>
        </div>
        <div class="meta">
          <h1>${esc(s.title)}</h1>
          <div class="stat">
            <div><span class="muted small">Vas en</span><b>${fmtCh(s.read)}</b></div>
            <div><span class="muted small">Último publicado</span><b>${fmtCh(s.best?.latest)}</b></div>
            <div><span class="muted small">Te faltan</span><b>${s.behind ?? '—'}</b></div>
            <div><span class="muted small">Última lectura</span><b class="small">${s.readAt ? esc(ago(s.readAt)) : '—'}</b></div>
          </div>
          <form class="row" id="pf">
            <label class="row">Vas en el capítulo <input type="number" id="read" step="any" min="0" value="${s.read ?? ''}" style="width:110px"></label>
            <select id="status">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === s.status ? 'selected' : ''}>${v}</option>`).join('')}</select>
            <button class="btn primary">Guardar</button>
            ${s.readUrl ? extLink(s.readUrl, 'Abrir el último que leíste') : ''}
          </form>
          <h2>Dónde se publica</h2>
          <div class="chapters" id="links">${links.length ? links.map((l) => `
            <div class="ch" data-lid="${esc(l.id)}">
              <div class="main">
                <div class="name">${esc(l.siteName)} ${s.best?.linkId === l.id && links.length > 1 ? '<span class="badge ok">más avanzado</span>' : ''}
                  ${l.check === 'off' ? '<span class="pill" title="Este sitio no se comprueba desde el servidor">solo extensión / a mano</span>' : ''}</div>
                <div class="sub">Último: <b>${fmtCh(l.latest)}</b>
                  · ${l.checkedAt ? `actualizado ${esc(ago(l.checkedAt))} (${esc(VIA[l.via] || l.via)})` : 'sin comprobar'}
                  ${l.changedAt ? ` · subió ${esc(ago(l.changedAt))}` : ''}</div>
                ${l.error ? `<div class="sub err">${esc(l.error)}</div>` : ''}
              </div>
              ${l.latestUrl ? extLink(l.latestUrl, `Cap. ${fmtCh(l.latest)}`, 'btn sm') : ''}
              ${extLink(l.url, 'Abrir')}
              <button class="btn sm" data-a="check" ${l.check === 'off' ? 'disabled title="Este sitio está en «No comprobar»: usa la extensión o Editar"' : 'title="Comprobar ahora el último capítulo de esta web"'}>Comprobar</button>
              <button class="btn sm ghost" data-a="diag" title="Ver por qué se detecta o no el último capítulo">Diagnóstico</button>
              <button class="btn sm ghost" data-a="set" title="Poner el último capítulo a mano">Editar</button>
              <button class="btn sm ghost danger" data-a="del" title="Quitar este enlace">✕</button>
            </div>`).join('') : '<div class="ch"><span class="muted">Sin enlaces todavía.</span></div>'}
          </div>
          <form class="row" id="lf">
            <input type="text" id="lurl" placeholder="Otra web: pega la URL de la serie en ese sitio" style="flex:1;min-width:240px" required>
            <button class="btn">Añadir enlace</button>
          </form>
          <div class="row">
            <button class="btn" id="checknow">Comprobar ahora</button>
            <button class="btn ghost" id="rename">Cambiar título</button>
            <span class="spacer"></span>
            <button class="btn ghost danger" id="delete">Borrar serie</button>
          </div>
          <label class="form" style="max-width:none">Notas
            <textarea id="notes" rows="3" placeholder="Opcional">${esc(s.notes || '')}</textarea></label>
        </div>
      </div>`;
    const put = (body) => api(`/series/${enc(s.id)}`, { method: 'PUT', body });
    $('#pf').onsubmit = async (e) => {
      e.preventDefault();
      try { draw(await put({ read: $('#read').value, status: $('#status').value })); toast('Guardado'); } catch (err) { toast(err.message, true); }
    };
    $('#lf').onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.submitter;
      btn.disabled = true;
      btn.textContent = 'Leyendo…';
      try {
        const p = await api('/preview', { body: { url: $('#lurl').value.trim() } });
        if (p.existing) throw new Error(`Ese enlace ya está en «${p.existing.title}»`);
        const next = await api(`/series/${enc(s.id)}/links`, { body: { url: p.url, latest: p.latest, latestUrl: p.latestUrl, cover: p.cover } });
        if (p.error) toast(`Enlace añadido, pero no se pudo leer la página: ${p.error}`, true);
        draw(next);
      } catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = 'Añadir enlace'; }
    };
    $('#checknow').onclick = async (e) => {
      e.target.disabled = true;
      e.target.textContent = 'Comprobando…';
      try { draw(await api(`/series/${enc(s.id)}/check`, { method: 'POST' })); } catch (err) { toast(err.message, true); e.target.disabled = false; }
    };
    $('#rename').onclick = async () => {
      const t = prompt('Nuevo título', s.title);
      if (!t) return;
      try { draw(await put({ title: t })); } catch (err) { toast(err.message, true); }
    };
    $('#delete').onclick = async () => {
      if (!confirm(`¿Borrar «${s.title}» de tu biblioteca? Se pierden sus enlaces y tu progreso. No se puede deshacer.`)) return;
      try { await api(`/series/${enc(s.id)}`, { method: 'DELETE' }); location.hash = '#/library'; } catch (err) { toast(err.message, true); }
    };
    $('#coverbtn').onclick = () => { $('#coverbox').hidden = !$('#coverbox').hidden; };
    $('#cfile').onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const blob = await shrinkImage(file);
        const r = await fetch(`/api/series/${enc(s.id)}/cover`, {
          method: 'PUT', credentials: 'same-origin', body: blob,
          headers: { 'X-Requested-With': 'MangaShelf', 'Content-Type': blob.type || 'application/octet-stream' },
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
        draw(data);
        toast('Portada actualizada');
      } catch (err) { toast(err.message, true); e.target.value = ''; }
    };
    $('#curlf').onsubmit = async (e) => {
      e.preventDefault();
      const url = $('#curl').value.trim();
      if (!/^https?:\/\//i.test(url)) return toast('Pega una dirección que empiece por http:// o https://', true);
      try { draw(await put({ cover: url })); toast('Portada actualizada'); } catch (err) { toast(err.message, true); }
    };
    $('#cclear').onclick = async () => {
      try { draw(await put({ cover: '' })); toast('Portada quitada'); } catch (err) { toast(err.message, true); }
    };
    $('#notes').onchange = async () => {
      try { await put({ notes: $('#notes').value }); toast('Notas guardadas'); } catch (err) { toast(err.message, true); }
    };
    $('#links').onclick = async (e) => {
      const b = e.target.closest('[data-a]');
      if (!b) return;
      const l = s.links.find((x) => x.id === b.closest('[data-lid]').dataset.lid);
      const path = `/series/${enc(s.id)}/links/${enc(l.id)}`;
      try {
        if (b.dataset.a === 'del') {
          if (!confirm(`¿Quitar el enlace de ${l.siteName}?`)) return;
          draw(await api(path, { method: 'DELETE' }));
        }
        if (b.dataset.a === 'diag') return diagModal(l.url);
        if (b.dataset.a === 'check') {
          const before = l.latest;
          b.disabled = true;
          b.textContent = 'Comprobando…';
          const next = await api(`${path}/check`, { method: 'POST' });
          const now = next.links.find((x) => x.id === l.id);
          draw(next);
          if (now?.error) toast(`${l.siteName}: ${now.error}`, true);
          else if (before !== null && now.latest > before) toast(`${l.siteName}: ¡capítulo nuevo! ${fmtCh(before)} → ${fmtCh(now.latest)}`);
          else toast(`${l.siteName}: sin cambios, último capítulo ${fmtCh(now?.latest)}`);
          return;
        }
        if (b.dataset.a === 'set') {
          const v = prompt(`Último capítulo publicado en ${l.siteName}`, l.latest ?? '');
          if (v === null) return;
          draw(await api(path, { method: 'PUT', body: { latest: v } }));
        }
      } catch (err) { toast(err.message, true); if (b.dataset.a === 'check') { b.disabled = false; b.textContent = 'Comprobar'; } }
    };
  }
}

// ---------- Añadir ----------
async function add(_segs, query) {
  view.innerHTML = `
    <div class="head"><h1>Añadir serie</h1></div>
    <div class="narrow">
      <div class="box">
        <form class="form" id="uf" style="max-width:none">
          <label>URL de la serie en la web donde la lees
            <input type="text" id="url" placeholder="https://…/serie/nombre-de-la-serie" required value="${esc(query.get('url') || '')}"></label>
          <div class="row"><button class="btn primary">Leer página</button>
            <span class="muted small">El servidor descarga la página una vez para sacar el título, la portada y el último capítulo.</span></div>
        </form>
      </div>
      <div id="pv" style="margin-top:18px"></div>
      <p class="muted small">Si la web carga los capítulos con JavaScript o bloquea las visitas automáticas, el servidor no podrá leerla.
        Puedes añadirla con los datos a mano o usar la <a href="#/account"><u>extensión del navegador</u></a>, que lee la página mientras navegas.</p>
    </div>`;
  const all = await api('/series');
  $('#uf').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#uf button');
    btn.disabled = true;
    $('#pv').innerHTML = '<div class="loading">Leyendo la página…</div>';
    try { showPreview(await api('/preview', { body: { url: $('#url').value.trim() } }), all); } catch (err) { $('#pv').innerHTML = errorBox(err); }
    btn.disabled = false;
  };
  if (query.get('url')) $('#uf').requestSubmit();
}

function showPreview(p, all) {
  if (p.existing) {
    $('#pv').innerHTML = `<div class="box">Este enlace ya está en tu biblioteca: <a href="#/series/${enc(p.existing.id)}"><u>${esc(p.existing.title)}</u></a></div>`;
    return;
  }
  const guess = all.find((s) => p.title && s.title.toLowerCase() === p.title.toLowerCase());
  $('#pv').innerHTML = `
    <div class="box">
      ${p.error ? `<div class="error" style="margin-bottom:12px">No se pudo leer la página: ${esc(p.error)}<br>Puedes añadirla igualmente rellenando los datos.</div>` : ''}
      ${p.error || p.latest === null ? `<div class="row" style="margin-bottom:12px"><span class="muted small">No se detectó el último capítulo.</span>
        <button type="button" class="btn sm" id="pdiag">Ver diagnóstico</button></div>` : ''}
      <div class="row" style="align-items:flex-start;flex-wrap:nowrap">
        ${coverImg(p.cover, 'thumb big')}
        <form class="form" id="af" style="flex:1;max-width:none">
          <label>Título <input type="text" id="atitle" value="${esc(p.title)}" required></label>
          <div class="row">
            <label>Último capítulo en ${esc(p.siteName)} <input type="number" id="alatest" step="any" min="0" value="${p.latest ?? ''}" style="width:120px"></label>
            <label>Vas en el capítulo <input type="number" id="aread" step="any" min="0" placeholder="opcional" style="width:120px"></label>
          </div>
          <label>Añadir como
            <select id="atarget">
              <option value="">Serie nueva</option>
              ${[...all].sort((a, b) => a.title.localeCompare(b.title)).map((s) => `<option value="${esc(s.id)}" ${guess?.id === s.id ? 'selected' : ''}>Otra web de «${esc(s.title)}»</option>`).join('')}
            </select></label>
          ${p.latestUrl ? `<div class="muted small">Capítulo detectado: <a href="${esc(p.latestUrl)}" target="_blank" rel="noopener noreferrer"><u>${esc(p.latestUrl)}</u></a></div>` : ''}
          <div class="row"><button class="btn primary">Añadir a mi biblioteca</button></div>
        </form>
      </div>
    </div>`;
  $('#pdiag') && ($('#pdiag').onclick = () => diagModal(p.url));
  $('#af').onsubmit = async (e) => {
    e.preventDefault();
    const target = $('#atarget').value;
    const data = { url: p.url, latest: $('#alatest').value, latestUrl: p.latestUrl, cover: p.cover };
    try {
      let s;
      if (target) {
        s = await api(`/series/${enc(target)}/links`, { body: data });
        if ($('#aread').value) s = await api(`/series/${enc(target)}`, { method: 'PUT', body: { read: $('#aread').value } });
      } else {
        s = await api('/series', { body: { ...data, title: $('#atitle').value, read: $('#aread').value } });
      }
      toast('Añadida');
      location.hash = `#/series/${enc(s.id)}`;
    } catch (err) { toast(err.message, true); }
  };
}

// ---------- Novedades ----------
async function updates() {
  view.innerHTML = `<div class="loading">Cargando…</div>`;
  const list = await api('/events');
  view.innerHTML = `
    <div class="head"><h1>Novedades</h1><span class="muted">capítulos nuevos detectados en tus sitios</span></div>
    ${list.length ? groupByDay(list).map(([day, items]) => `
      <h2>${esc(day)}</h2>
      <div class="chapters">${items.map((e) => `
        <div class="ch">
          ${coverImg(e.cover, 'thumb')}
          <div class="main">
            <a class="name" href="#/series/${enc(e.seriesId)}">${esc(e.title)}</a>
            <div class="sub">${esc(e.siteName)}: ${fmtCh(e.from)} → <b>${fmtCh(e.to)}</b> · vas en ${fmtCh(e.read)} · ${esc(ago(e.at))}</div>
          </div>
          ${e.read !== null && e.read >= e.to ? '<span class="badge ok">leído</span>' : ''}
          ${extLink(e.url, 'Abrir')}
        </div>`).join('')}</div>`).join('')
    : '<div class="empty">Todavía no se ha detectado ningún capítulo nuevo.<br>Aparecen cuando una comprobación (automática, manual o de la extensión) encuentra un número mayor que el anterior.</div>'}`;
}

function groupByDay(list) {
  const out = new Map();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  for (const e of list) {
    const d = new Date(e.at);
    const diff = Math.round((today - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
    const key = diff === 0 ? 'Hoy' : diff === 1 ? 'Ayer' : d.toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long' });
    if (!out.has(key)) out.set(key, []);
    out.get(key).push(e);
  }
  return [...out];
}

// ---------- Diagnóstico ----------
const VERDICT = {
  ok: ['ok', 'Detección correcta'], blocked: ['bad', 'Protección antibots'], js: ['warn', 'Web con JavaScript'],
  numbers: ['warn', 'Enlaces solo con números'], unrelated: ['warn', 'Capítulos de otras series'], empty: ['warn', 'Sin capítulos'],
  error: ['bad', 'Error HTTP'], unreachable: ['bad', 'Sin conexión'],
};

function diagHtml(d) {
  const [cls, label] = VERDICT[d.verdict] || ['dim', d.verdict];
  const row = (k, v) => (v === undefined || v === null || v === '' ? '' : `<tr><td class="muted small">${k}</td><td class="small">${v}</td></tr>`);
  return `
    <div class="diag">
      <div class="row"><span class="badge ${cls}">${esc(label)}</span>${d.result ? `<span>Último detectado: <b>${fmtCh(d.result.latest)}</b> <span class="muted small">(modo ${esc(CHECK[d.result.mode] || d.result.mode)})</span></span>` : ''}</div>
      <ul class="hints">${(d.hints || []).map((h) => `<li>${esc(h)}</li>`).join('')}</ul>
      ${(d.suggestions || []).map((s, i) => `<div class="box sugg">
        <div class="small">${esc(s.why)}</div>
        <div class="row" style="margin-top:6px"><code>${esc(s.pattern)}</code><span class="spacer"></span>
          <button type="button" class="btn sm" data-sugg="${i}">Usar esta expresión</button></div></div>`).join('')}
      ${d.status ? `<details><summary class="small">Lo que recibió el servidor</summary><table class="kv">
        ${row('HTTP', `${d.status} ${esc(d.type || '')}`)}${row('Servidor web', esc(d.server))}
        ${row('Redirecciones', d.redirects?.length ? d.redirects.map(esc).join('<br>') : '')}
        ${row('Tamaño', `${Math.round(d.bytes / 1024)} KB en ${d.ms} ms`)}${row('Título', esc(d.title))}
        ${row('Texto visible', `${d.textLength} caracteres`)}${row('Scripts', d.scripts)}${row('Enlaces', d.links)}
        ${row('Tecnología', esc((d.markers || []).join(', ')))}
        ${row('Candidatos', `${d.candidateCount} (${d.related} de esta serie) · ${d.numeric} enlaces solo con número`)}
        ${row('Datos internos', (d.jsonKeys || []).map((j) => `«${esc(j.key)}» ×${j.count} (máx. ${j.max})`).join(', '))}
        ${d.regex ? row('Tu expresión', d.regex.error ? esc(d.regex.error) : `${d.regex.matches} coincidencias, máximo ${fmtCh(d.regex.max)}`) : ''}
      </table>
      ${d.textSample ? `<div class="muted small sample">${esc(d.textSample)}…</div>` : ''}</details>` : ''}
      ${d.candidates?.length ? `<details><summary class="small">Candidatos a capítulo (${d.candidateCount})</summary><table class="kv">
        ${d.candidates.map((c) => `<tr><td class="num"><b>${fmtCh(c.chapter)}</b></td><td class="small">${c.related ? '<span class="badge ok">esta serie</span> ' : ''}${esc(c.text || '')}<br>
          <span class="muted">${esc(c.url)}</span></td></tr>`).join('')}</table></details>` : ''}
    </div>`;
}

// Diagnostica una URL; onUse(pattern) recibe la expresión sugerida que el usuario elija.
async function runDiagnose(el, url, override, onUse) {
  el.innerHTML = '<div class="loading">Analizando la página…</div>';
  try {
    const d = await api('/diagnose', { body: { url, ...(override || {}) } });
    el.innerHTML = diagHtml(d);
    el.onclick = async (e) => {
      const b = e.target.closest('[data-sugg]');
      if (!b) return;
      const pattern = d.suggestions[Number(b.dataset.sugg)].pattern;
      if (onUse) return onUse(pattern, d);
      if (!d.siteId) { await navigator.clipboard?.writeText(pattern).catch(() => {}); return toast('Expresión copiada. Añade la serie y pégala en Sitios.'); }
      try {
        await api(`/sites/${enc(d.siteId)}`, { method: 'PUT', body: { check: 'regex', pattern } });
        toast(`Expresión guardada en ${d.siteName}`);
        runDiagnose(el, url, null, onUse);
      } catch (err) { toast(err.message, true); }
    };
    return d;
  } catch (err) { el.innerHTML = errorBox(err); return null; }
}

function diagModal(url) {
  const el = openModal(`<h2 style="margin-top:0">Diagnóstico</h2><div class="muted small" style="word-break:break-all">${esc(url)}</div>
    <div id="dg" style="margin-top:12px"></div><div class="row" style="margin-top:12px"><button class="btn ghost" data-close>Cerrar</button></div>`);
  runDiagnose($('#dg', el), url);
}

// ---------- Sitios ----------
const CHECK = { auto: 'Automático', regex: 'Expresión', off: 'No comprobar', connector: 'Conector' };

async function sites() {
  view.innerHTML = `<div class="loading">Cargando…</div>`;
  const list = await api('/sites');
  view.innerHTML = `
    <div class="head"><h1>Sitios</h1><span class="muted">se crean solos al añadir enlaces</span></div>
    <div class="box narrow" style="margin-bottom:18px">
      <form class="row" id="df"><b>Diagnosticar una página</b>
        <input type="text" id="durl" placeholder="URL de la serie en esa web" style="flex:1;min-width:220px" required>
        <button class="btn primary">Analizar</button></form>
      <div id="dres"></div>
    </div>
    <p class="muted small narrow">Para cada web eliges cómo se detecta el último capítulo.
      <b>Automático</b> busca enlaces tipo «Capítulo 100» o direcciones con <code>/capitulo-100</code> y toma el mayor.
      <b>Expresión</b> aplica tu expresión regular al HTML; el primer grupo es el número (ej.: <code>Cap[ií]tulo\s+(\d+)</code>).
      <b>No comprobar</b> deja la web solo para la extensión o para apuntarlo a mano, útil si bloquea las visitas automáticas.</p>
    ${list.length ? `<table><thead><tr><th>Nombre</th><th class="hide-sm">Dominio</th><th class="num">Enlaces</th><th>Detección</th><th></th></tr></thead><tbody>
      ${list.map((s) => `<tr data-id="${esc(s.id)}">
        <td><b>${esc(s.name)}</b></td><td class="small muted hide-sm">${esc(s.host)}</td><td class="num">${s.links}</td>
        <td class="small">${esc(CHECK[s.check])}${s.check === 'regex' ? ` <code>${esc(s.pattern)}</code>` : ''}</td>
        <td><div class="row" style="flex-wrap:nowrap"><button class="btn sm ghost" data-a="edit">Editar</button>
          <button class="btn sm ghost danger" data-a="del">Borrar</button></div></td></tr>`).join('')}</tbody></table>`
    : '<div class="empty">Aún no hay sitios. Aparecen al añadir tu primera serie.</div>'}`;
  $('#df').onsubmit = (e) => {
    e.preventDefault();
    $('#dres').style.marginTop = '12px';
    runDiagnose($('#dres'), $('#durl').value.trim());
  };
  const tbody = view.querySelector('tbody');
  if (!tbody) return;
  tbody.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const s = list.find((x) => x.id === b.closest('tr').dataset.id);
    if (b.dataset.a === 'edit') return siteModal(s);
    if (!confirm(`¿Borrar ${s.name}? Se quitarán sus ${s.links} enlaces de tus series.`)) return;
    try { await api(`/sites/${enc(s.id)}`, { method: 'DELETE' }); sites(); } catch (err) { toast(err.message, true); }
  });
}

function siteModal(s) {
  const el = openModal(`
    <h2 style="margin-top:0">${esc(s.host)}</h2>
    <form class="form" id="sf" style="max-width:none">
      <label>Nombre <input type="text" id="sname" value="${esc(s.name)}" required></label>
      <label>Detección del último capítulo
        <select id="scheck"><option value="auto">Automático</option><option value="regex">Expresión regular</option><option value="off">No comprobar (solo extensión o a mano)</option></select></label>
      <label id="spat">Expresión (el grupo 1 es el número) <input type="text" id="spattern" value="${esc(s.pattern)}" placeholder="Cap[ií]tulo\\s+(\\d+)"></label>
      <label>Probar con una URL de este sitio <input type="text" id="surl" placeholder="https://${esc(s.host)}/…"></label>
      <div id="sres"></div>
      <div class="row"><button class="btn primary">Guardar</button><button type="button" class="btn" id="stest">Probar</button><button type="button" class="btn" id="sdiag">Diagnóstico</button>
        <button type="button" class="btn ghost" data-close>Cancelar</button></div>
    </form>`);
  $('#scheck', el).value = s.check;
  const sync = () => { $('#spat', el).hidden = $('#scheck', el).value !== 'regex'; };
  $('#scheck', el).onchange = sync;
  sync();
  $('#stest', el).onclick = async (e) => {
    e.target.disabled = true;
    $('#sres', el).innerHTML = '<div class="muted">Leyendo…</div>';
    try {
      const r = await api(`/sites/${enc(s.id)}/test`, { body: { url: $('#surl', el).value.trim(), check: $('#scheck', el).value, pattern: $('#spattern', el).value } });
      $('#sres', el).innerHTML = `<div class="box">Título: <b>${esc(r.title || '—')}</b><br>Último capítulo: <b>${fmtCh(r.latest)}</b>
        ${r.latestUrl ? `<br><span class="small muted">${esc(r.latestUrl)}</span>` : ''}</div>`;
    } catch (err) { $('#sres', el).innerHTML = errorBox(err); }
    e.target.disabled = false;
  };
  $('#sdiag', el).onclick = () => {
    const url = $('#surl', el).value.trim();
    if (!url) return toast('Escribe una URL de este sitio para analizarla', true);
    runDiagnose($('#sres', el), url, { check: $('#scheck', el).value, pattern: $('#spattern', el).value }, (pattern) => {
      $('#scheck', el).value = 'regex';
      $('#spattern', el).value = pattern;
      sync();
      toast('Expresión puesta en el formulario: pulsa Probar y luego Guardar');
    });
  };
  $('#sf', el).onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api(`/sites/${enc(s.id)}`, { method: 'PUT', body: { name: $('#sname', el).value, check: $('#scheck', el).value, pattern: $('#spattern', el).value } });
      $('#modal').close();
      toast('Sitio guardado');
      sites();
    } catch (err) { toast(err.message, true); }
  };
}

// ---------- Mi cuenta ----------
async function account() {
  view.innerHTML = `
    <div class="head"><h1>Mi cuenta</h1><span class="muted">${esc(me.username)} · ${isAdmin() ? 'Administrador' : 'Usuario'}</span></div>
    <div class="cols">
      <div class="box">
        <h2 style="margin-top:0">Extensión del navegador</h2>
        <p class="small">Apunta el capítulo que lees y el último publicado mientras navegas por tus sitios, también en los que bloquean las comprobaciones automáticas.
          Funciona en Chrome, Edge, Brave y otros navegadores basados en Chromium.</p>
        <ol class="small">
          <li><a href="/extension.zip"><u>Descarga la extensión</u></a> y descomprímela.</li>
          <li>Abre <code>chrome://extensions</code>, activa el <b>Modo de desarrollador</b> y pulsa <b>Cargar descomprimida</b> eligiendo la carpeta.</li>
          <li>Crea un token aquí y pégalo en las opciones de la extensión junto a la dirección <code>${esc(location.origin)}</code>.</li>
        </ol>
        <form class="row" id="tf"><input type="text" id="tname" placeholder="Nombre (ej.: portátil)" maxlength="60"><button class="btn primary">Crear token</button></form>
        <div id="newtok"></div>
        <div id="toks" style="margin-top:12px"></div>
      </div>
      <div class="box">
        <h2 style="margin-top:0">Nombre de usuario</h2>
        <form class="form" id="uf">
          <label>Nuevo nombre <input type="text" id="un" value="${esc(me.username)}" autocomplete="username" minlength="3" maxlength="32" required></label>
          <label>Contraseña actual <input type="password" id="ucur" autocomplete="current-password" required></label>
          <div><button class="btn primary">Cambiar nombre</button></div>
          <p class="muted small">3-32 caracteres: letras, números, punto, guion o guion bajo. Con él inicias sesión; tus series y tokens no cambian.</p>
        </form>
        <h2>Cambiar contraseña</h2>
        <form class="form" id="cf">
          <label>Contraseña actual <input type="password" id="cur" autocomplete="current-password" required></label>
          <label>Nueva contraseña (mín. 8) <input type="password" id="np" autocomplete="new-password" minlength="8" required></label>
          <label>Repite la nueva <input type="password" id="np2" autocomplete="new-password" required></label>
          <div><button class="btn primary">Cambiar</button></div>
          <p class="muted small">Al cambiarla se cierran tus sesiones en otros dispositivos. Los tokens de la extensión siguen activos: revócalos aparte.</p>
        </form>
      </div>
    </div>
    <h2>Sesiones abiertas</h2><div id="sess"><div class="loading">Cargando…</div></div>`;
  const drawTokens = async () => {
    const toks = await api('/me/tokens');
    $('#toks').innerHTML = toks.length ? `<table><thead><tr><th>Token</th><th>Creado</th><th>Último uso</th><th></th></tr></thead><tbody>
      ${toks.map((t) => `<tr data-id="${esc(t.id)}"><td>${esc(t.name)}</td><td class="small">${esc(fmtDate(t.createdAt))}</td>
        <td class="small">${esc(t.lastUsed ? ago(t.lastUsed) : 'nunca')}</td><td><button class="btn sm ghost danger" data-a="rev">Revocar</button></td></tr>`).join('')}</tbody></table>`
      : '<p class="muted small">No tienes tokens.</p>';
  };
  $('#tf').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const t = await api('/me/tokens', { body: { name: $('#tname').value } });
      $('#newtok').innerHTML = `<div class="box" style="margin-top:10px;border-color:var(--accent)">Copia el token ahora; no se volverá a mostrar:
        <input type="text" readonly value="${esc(t.token)}" style="width:100%;margin-top:6px" id="tokval"></div>`;
      $('#tokval').select();
      e.target.reset();
      drawTokens();
    } catch (err) { toast(err.message, true); }
  };
  $('#toks').onclick = async (e) => {
    const b = e.target.closest('[data-a=rev]');
    if (!b || !confirm('¿Revocar este token? La extensión que lo use dejará de funcionar.')) return;
    try { await api(`/me/tokens/${enc(b.closest('tr').dataset.id)}`, { method: 'DELETE' }); drawTokens(); } catch (err) { toast(err.message, true); }
  };
  $('#uf').onsubmit = async (e) => {
    e.preventDefault();
    try {
      me = await api('/me/username', { method: 'PUT', body: { username: $('#un').value.trim(), current: $('#ucur').value } });
      $('#ucur').value = '';
      renderNav();
      toast(`Ahora eres «${me.username}»`);
      account();
    } catch (err) { toast(err.message, true); }
  };
  $('#cf').onsubmit = async (e) => {
    e.preventDefault();
    if ($('#np').value !== $('#np2').value) return toast('Las contraseñas no coinciden', true);
    try {
      await api('/me/password', { method: 'PUT', body: { current: $('#cur').value, password: $('#np').value } });
      e.target.reset();
      toast('Contraseña cambiada');
    } catch (err) { toast(err.message, true); }
  };
  drawTokens();
  const sessions = await api('/me/sessions');
  $('#sess').innerHTML = `<table><thead><tr><th>Dispositivo</th><th>IP</th><th>Inicio</th><th>Última actividad</th></tr></thead><tbody>
    ${sessions.map((s) => `<tr><td class="small">${esc(shortUa(s.ua))} ${s.current ? '<span class="badge ok">esta</span>' : ''}</td>
      <td class="small num">${esc(s.ip)}</td><td class="small">${esc(fmtDate(s.createdAt))}</td><td class="small">${esc(ago(s.lastSeen))}</td></tr>`).join('')}
    </tbody></table>`;
}

function shortUa(ua) {
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return [br, os].filter(Boolean).join(' · ') || ua.slice(0, 40) || 'Desconocido';
}

// ---------- Administración ----------
async function admin([tab = 'users']) {
  const tabs = [['users', 'Usuarios'], ['server', 'Servidor']];
  view.innerHTML = `
    <div class="head"><h1>Administración</h1></div>
    <div class="tabs">${tabs.map(([k, v]) => `<a class="tab ${k === tab ? 'active' : ''}" href="#/admin/${k}">${v}</a>`).join('')}</div>
    <div id="adm"><div class="loading">Cargando…</div></div>`;
  await ({ users: adminUsers, server: adminServer }[tab] || adminUsers)($('#adm'));
}

async function adminUsers(el, notice = null) {
  const users = await api('/admin/users');
  el.innerHTML = `
    ${notice ? `<div class="box" style="margin-bottom:18px;border-color:var(--accent)">
      <b>${esc(notice.title)}</b>
      <p class="small" style="margin:6px 0">Contraseña temporal de <b>${esc(notice.username)}</b>. Pásasela; al entrar tendrá que elegir una propia. No se volverá a mostrar.</p>
      <div class="row"><input type="text" readonly id="tmppw" value="${esc(notice.password)}" style="font-family:monospace;font-size:1.1em;max-width:240px">
        <button class="btn sm" id="tmpcopy" type="button">Copiar</button><button class="btn sm ghost" id="tmpok" type="button">Listo</button></div>
    </div>` : ''}
    <div class="box" style="margin-bottom:18px">
      <form class="row" id="nu">
        <b>Nuevo usuario</b>
        <input type="text" id="nuname" placeholder="Usuario" required minlength="3" maxlength="32" autocomplete="off">
        <select id="nurole"><option value="user">Usuario</option><option value="admin">Administrador</option></select>
        <button class="btn primary">Crear</button>
      </form>
      <p class="muted small" style="margin:6px 0 0">Se genera una contraseña temporal; el usuario la cambia al iniciar sesión y luego puede cambiar también su nombre de usuario.</p>
    </div>
    <table><thead><tr><th>Usuario</th><th>Rol</th><th>Estado</th><th class="num">Series</th><th class="num hide-sm">Sesiones</th><th class="hide-sm">Último acceso</th><th></th></tr></thead><tbody>
    ${users.map((u) => `<tr data-id="${esc(u.id)}">
      <td><b>${esc(u.username)}</b>${u.id === me.id ? ' <span class="pill">tú</span>' : ''}</td>
      <td><select data-a="role" ${u.id === me.id ? 'disabled' : ''}><option value="user" ${u.role === 'user' ? 'selected' : ''}>Usuario</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Administrador</option></select></td>
      <td>${u.disabled ? '<span class="badge bad">Desactivado</span>' : u.mustChange ? '<span class="badge" title="Aún no ha cambiado la contraseña temporal">Pendiente</span>' : '<span class="badge ok">Activo</span>'}</td>
      <td class="num">${u.titles}</td><td class="num hide-sm">${u.sessions}</td>
      <td class="hide-sm small">${esc(u.lastLoginAt ? ago(u.lastLoginAt) : 'nunca')}</td>
      <td><div class="row" style="flex-wrap:nowrap">
        ${u.id === me.id ? '' : '<button class="btn sm ghost" data-a="pass">Restablecer contraseña</button>'}
        ${u.id === me.id ? '' : `<button class="btn sm ghost" data-a="toggle">${u.disabled ? 'Activar' : 'Desactivar'}</button>
        <button class="btn sm ghost danger" data-a="del">Borrar</button>`}
      </div></td></tr>`).join('')}</tbody></table>
    <p class="muted small">Cada usuario tiene su propia biblioteca, sus sitios y su progreso. Los administradores además gestionan usuarios y los ajustes del servidor.</p>`;
  if (notice) {
    $('#tmppw').select();
    $('#tmpcopy').onclick = async () => { try { await navigator.clipboard.writeText(notice.password); toast('Copiada'); } catch { $('#tmppw').select(); document.execCommand('copy'); toast('Copiada'); } };
    $('#tmpok').onclick = () => adminUsers(el);
  }
  $('#nu').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api('/admin/users', { body: { username: $('#nuname').value.trim(), role: $('#nurole').value } });
      adminUsers(el, { title: 'Usuario creado', username: r.user.username, password: r.tempPassword });
    } catch (err) { toast(err.message, true); }
  };
  const act = async (e) => {
    const t = e.target.closest('[data-a]');
    if (!t || (e.type === 'click' && t.tagName === 'SELECT')) return;
    const id = t.closest('tr').dataset.id;
    const u = users.find((x) => x.id === id);
    try {
      if (t.dataset.a === 'role') await api(`/admin/users/${enc(id)}`, { method: 'PUT', body: { role: t.value } });
      if (t.dataset.a === 'toggle') await api(`/admin/users/${enc(id)}`, { method: 'PUT', body: { disabled: !u.disabled } });
      if (t.dataset.a === 'pass') {
        if (!confirm(`¿Restablecer la contraseña de ${u.username}? Se le dará una temporal, se cerrarán sus sesiones y su extensión dejará de funcionar hasta que elija una nueva.`)) return;
        const r = await api(`/admin/users/${enc(id)}`, { method: 'PUT', body: { resetPassword: true } });
        return adminUsers(el, { title: 'Contraseña restablecida', username: u.username, password: r.tempPassword });
      }
      if (t.dataset.a === 'del') {
        if (!confirm(`¿Borrar a ${u.username}? Se perderán su biblioteca, sus sitios y sus tokens. No se puede deshacer.`)) return;
        await api(`/admin/users/${enc(id)}`, { method: 'DELETE' });
      }
      toast('Hecho');
      adminUsers(el);
    } catch (err) { toast(err.message, true); adminUsers(el); }
  };
  el.querySelector('tbody').addEventListener('click', act);
  el.querySelector('tbody').addEventListener('change', act);
}

async function adminServer(el) {
  const s = await api('/settings');
  el.innerHTML = `
    <form class="form" id="sf">
      <label>Comprobar los enlaces de todos los usuarios cada (minutos; 0 = nunca, mínimo 30)
        <input type="number" id="interval" min="0" max="10080" value="${s.checkIntervalMin}"></label>
      <label class="check"><input type="checkbox" id="priv" ${s.allowPrivateHosts ? 'checked' : ''}>
        Permitir enlaces a direcciones de la red local (192.168.x.x, localhost…)</label>
      <p class="muted small" style="margin:0">Déjalo desactivado salvo que sigas webs alojadas en tu propia red: activado, cualquier usuario podría usar el servidor para consultar servicios internos de tu red.</p>
      <label class="check"><input type="checkbox" id="dlc" ${s.downloadCovers ? 'checked' : ''}>
        Descargar las portadas al servidor (en vez de enlazar la imagen de la web)</label>
      <p class="muted small" style="margin:0">Las portadas quedan guardadas en <code>data/covers</code> y se ven aunque la web original las bloquee o cambie. Se descargan en segundo plano, una a una; si una web las bloquea, la serie sigue usando la imagen original.</p>
      <div><button class="btn primary">Guardar</button></div>
    </form>`;
  $('#sf').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/settings', { method: 'PUT', body: { checkIntervalMin: Number($('#interval').value), allowPrivateHosts: $('#priv').checked, downloadCovers: $('#dlc').checked } });
      toast('Ajustes guardados');
    } catch (err) { toast(err.message, true); }
  };
}

boot();
