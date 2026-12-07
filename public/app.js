'use strict';
// MangaShelf — interfaz de una sola página (sin frameworks).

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
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}
const isAdmin = () => me?.role === 'admin';

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (err ? ' err' : '');
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), err ? 6000 : 3000);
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
const fmtNum = (n) => (n === null || n === undefined ? '—' : String(n));

const LANGS = {
  es: 'Español (España)', 'es-la': 'Español (Latam)', en: 'Inglés', 'pt-br': 'Portugués (Brasil)', fr: 'Francés',
  it: 'Italiano', de: 'Alemán', ru: 'Ruso', id: 'Indonesio', vi: 'Vietnamita', th: 'Tailandés', tr: 'Turco',
  pl: 'Polaco', ko: 'Coreano', ja: 'Japonés', zh: 'Chino', ar: 'Árabe',
};
const STATUS = { ongoing: 'En emisión', completed: 'Completado', hiatus: 'En pausa', cancelled: 'Cancelado' };

function chLabel(c) {
  const parts = [];
  if (c.volume) parts.push(`Vol. ${c.volume}`);
  if (c.chapter) parts.push(`Cap. ${c.chapter}`);
  let s = parts.join(' ') || 'Oneshot';
  if (c.title && c.title !== c.chapter) s += ` — ${c.title}`;
  return s;
}
const chNum = (c) => {
  const m = String(c?.chapter ?? '').match(/\d+(?:\.\d+)?/g);
  return m ? Math.max(...m.map(Number)) : NaN;
};
const mangaHref = (sid, mid) => `#/manga/${enc(sid)}/${enc(mid)}`;
const readHref = (sid, mid, cid) => `#/read/${enc(sid)}/${enc(mid)}/${enc(cid)}`;
const coverImg = (src, cls = 'cover') => (src ? `<img class="${cls}" src="${esc(src)}" alt="" loading="lazy">` : `<div class="${cls}"></div>`);
const errorBox = (e) => `<div class="error">${esc(e.message || e)}</div>`;

let settings = null;
async function getSettings() {
  if (!settings) settings = await api('/settings');
  return settings;
}

// ---------- Arranque y sesión ----------
async function boot() {
  if (cleanup) { cleanup(); cleanup = null; }
  let state;
  try { state = await api('/auth/state'); } catch (e) { view.innerHTML = errorBox(e); return; }
  me = state.user;
  settings = null;
  renderNav();
  if (state.setupRequired) return setupView();
  if (!me) return loginView();
  router();
}

function renderNav() {
  const links = [['library', 'Biblioteca'], ['browse', 'Explorar'], ['updates', 'Actualizaciones'], ['tracker', 'Tracker']];
  if (isAdmin()) links.push(['downloads', 'Descargas'], ['admin', 'Admin']);
  $('#nav').innerHTML = me ? links.map(([k, v]) => `<a href="#/${k}" data-nav="${k}">${v}</a>`).join('') : '';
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
  document.body.classList.remove('reading');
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
      location.hash = '#/browse';
      boot();
    } catch (err) { $('#serr').innerHTML = errorBox(err); }
  };
}

// ---------- Router ----------
let cleanup = null;
async function router() {
  if (cleanup) { cleanup(); cleanup = null; }
  if (!me) return;
  document.body.classList.remove('reading');
  const hash = location.hash.slice(1) || '/library';
  const [pathPart, queryPart] = hash.split('?');
  const segs = pathPart.split('/').filter(Boolean).map(decodeURIComponent);
  const query = new URLSearchParams(queryPart || '');
  const page = segs[0] || 'library';
  $$('header a[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === page));
  window.scrollTo(0, 0);
  try {
    const views = { library, browse, manga, read, updates, tracker, account };
    if (isAdmin()) Object.assign(views, { downloads, admin });
    await (views[page] || library)(segs.slice(1), query);
  } catch (e) {
    view.innerHTML = errorBox(e);
  }
}
window.addEventListener('hashchange', router);

// ---------- Biblioteca ----------
async function library() {
  view.innerHTML = `<div class="loading">Cargando biblioteca…</div>`;
  const items = await api('/library');
  view.innerHTML = `
    <div class="head">
      <h1>Biblioteca</h1><span class="muted">${items.length} títulos</span>
      <span class="spacer"></span>
      <input type="search" id="filter" placeholder="Filtrar…">
      <select id="sort">
        <option value="recent">Leído recientemente</option>
        <option value="unread">Más capítulos sin leer</option>
        <option value="behind">Más atrasados (tracker)</option>
        <option value="title">Título</option>
      </select>
      <button class="btn primary" id="check">Buscar actualizaciones</button>
    </div>
    <div id="checkstatus"></div>
    <div id="grid"></div>`;
  const draw = () => {
    const q = $('#filter').value.toLowerCase();
    const sort = $('#sort').value;
    let list = items.filter((i) => i.title.toLowerCase().includes(q));
    if (sort === 'unread') list.sort((a, b) => b.unread - a.unread);
    if (sort === 'behind') list.sort((a, b) => (b.behind || 0) - (a.behind || 0));
    if (sort === 'title') list.sort((a, b) => a.title.localeCompare(b.title));
    $('#grid').innerHTML = items.length
      ? `<div class="grid">${list.map((i) => `
        <a class="card" href="${mangaHref(i.sourceId, i.mangaId)}">
          ${coverImg(i.cover)}
          <div class="badges">
            ${i.unread ? `<span class="badge" title="Sin leer">${i.unread}</span>` : '<span></span>'}
            ${i.behind ? `<span class="badge warn" title="MangaUpdates registra ${i.behind} capítulos más que tu fuente">−${i.behind}</span>` : ''}
          </div>
          <div class="t">${esc(i.title)}</div>
          <div class="muted small">${esc(i.sourceName)} · cap. ${fmtNum(i.sourceLatest)}</div>
        </a>`).join('')}</div>`
      : `<div class="empty">Tu biblioteca está vacía.<br><br><a class="btn primary" href="#/browse">Explorar fuentes</a></div>`;
  };
  $('#filter').oninput = draw;
  $('#sort').onchange = draw;
  $('#check').onclick = () => startCheck($('#checkstatus'), library);
  draw();
  watchCheck($('#checkstatus'));
}

async function startCheck(el, after) {
  try {
    await api('/updates/check', { method: 'POST' });
    watchCheck(el, after);
  } catch (e) { toast(e.message, true); }
}

function watchCheck(el, after) {
  let timer;
  const tick = async () => {
    const s = await api('/updates/status').catch(() => null);
    if (!s || !el.isConnected) return;
    if (s.running) {
      el.innerHTML = `<div class="box" style="margin-bottom:18px">
        <div class="row"><b>Buscando actualizaciones…</b><span class="muted small">${s.done}/${s.total} · ${esc(s.current || '')}</span></div>
        <div class="progress" style="margin-top:8px"><i style="width:${s.total ? (s.done / s.total) * 100 : 0}%"></i></div></div>`;
      timer = setTimeout(tick, 1500);
    } else if (el.dataset.watching) {
      el.innerHTML = '';
      toast(`Comprobación terminada: ${s.newChapters} capítulos nuevos${s.errors.length ? `, ${s.errors.length} errores` : ''}`, s.errors.length > 0);
      if (s.errors.length) console.warn('Errores de actualización', s.errors);
      if (after) after();
    }
    if (s.running) el.dataset.watching = '1';
  };
  tick();
  const prev = cleanup;
  cleanup = () => { clearTimeout(timer); if (prev) prev(); };
}

// ---------- Explorar ----------
async function browse(segs, query) {
  const srcs = await api('/sources');
  const sid = segs[0] || 'mangadex';
  const src = srcs.find((s) => s.id === sid) || srcs[0];
  const q = query.get('q') || '';
  const type = query.get('type') || '';
  const kind = query.get('kind') || 'popular';
  const feed = query.get('feed') || '';
  const go = (patch) => {
    const p = new URLSearchParams({ q, type, kind, feed: '', ...patch });
    for (const [k, v] of [...p]) if (!v) p.delete(k);
    location.hash = `#/browse/${enc(src.id)}?${p}`;
  };
  view.innerHTML = `
    <div class="head"><h1>Explorar</h1></div>
    <div class="tabs">${srcs.map((s) => `<a class="tab ${s.id === src.id ? 'active' : ''}" href="#/browse/${enc(s.id)}">${esc(s.name)}</a>`).join('')}</div>
    <form class="row" id="sform" style="margin-bottom:18px">
      <input type="search" id="q" value="${esc(q)}" placeholder="Buscar en ${esc(src.name)}…" style="flex:1;min-width:220px">
      ${src.features.types ? `<select id="type">
        <option value="">Todos</option><option value="manhwa">Manhwa (coreano)</option>
        <option value="manga">Manga (japonés)</option><option value="manhua">Manhua (chino)</option></select>
        <select id="kind"><option value="popular">Más seguidos</option><option value="latest">Actualizados recientemente</option></select>` : ''}
      <button class="btn primary">Buscar</button>
    </form>
    ${src.id === 'local' && isAdmin() ? `<p class="muted small">Coloca series en <code>${esc((await getSettings()).localPath)}</code> — una carpeta por serie y, dentro, una carpeta o archivo .cbz por capítulo.</p>` : ''}
    ${feed ? `<div class="row" style="margin-bottom:14px"><button class="btn sm ghost" data-back>← Atrás</button><b id="feedtitle"></b></div>` : ''}
    <div id="results"><div class="loading">Cargando…</div></div>
    <div class="row" style="justify-content:center;margin-top:24px"><button class="btn" id="more" hidden>Cargar más</button></div>`;
  if ($('#type')) { $('#type').value = type; $('#kind').value = kind; }
  $('#sform').onsubmit = (e) => { e.preventDefault(); go({ q: $('#q').value.trim(), type: $('#type')?.value || '', kind: $('#kind')?.value || '' }); };
  if ($('#type')) { $('#type').onchange = () => $('#sform').requestSubmit(); $('#kind').onchange = () => $('#sform').requestSubmit(); }

  let pageNo = 0;
  const grid = document.createElement('div');
  grid.className = 'grid';
  const load = async () => {
    const params = new URLSearchParams({ page: pageNo, type, kind, ...(q ? { q } : {}), ...(feed && !q ? { feed } : {}) });
    const res = await api(`/sources/${enc(src.id)}/${q ? 'search' : 'browse'}?${params}`);
    if (res.isSeries) { location.replace(mangaHref(src.id, feed || '~')); return; }
    if (res.title && $('#feedtitle')) $('#feedtitle').textContent = res.title;
    if (pageNo === 0) {
      $('#results').innerHTML = '';
      $('#results').append(grid);
      if (!res.items.length) $('#results').innerHTML = `<div class="empty">Sin resultados.</div>`;
    }
    grid.insertAdjacentHTML('beforeend', res.items.map((m) => `
      <a class="card" href="${mangaHref(src.id, m.id)}">${coverImg(m.cover)}<div class="t">${esc(m.title)}</div></a>`).join(''));
    $('#more').hidden = !res.hasMore;
  };
  $('#more').onclick = async () => {
    $('#more').disabled = true;
    pageNo++;
    try { await load(); } catch (e) { toast(e.message, true); }
    $('#more').disabled = false;
  };
  try { await load(); } catch (e) { $('#results').innerHTML = errorBox(e); }
}

// ---------- Detalle del manga ----------
async function manga([sid, mid], query) {
  view.innerHTML = `<div class="loading">Cargando…</div>`;
  const d = await api(`/manga/${enc(sid)}/${enc(mid)}${query.get('fresh') ? '?fresh=1' : ''}`);
  const m = d.manga;
  // En catálogos OPDS, una entrada puede ser una carpeta en vez de una serie.
  if (m.folder) { location.replace(`#/browse/${enc(sid)}?feed=${enc(mid)}`); return; }
  const canDl = isAdmin() && d.inLibrary && sid !== 'local';
  const chapters = d.chapters;
  const langs = [...new Set(chapters.map((c) => c.lang).filter(Boolean))];
  const resume = pickResume(chapters);
  const t = d.tracker;

  view.innerHTML = `
    <div class="detail">
      <div>${coverImg(m.cover)}</div>
      <div class="meta">
        <h1>${esc(m.title)}</h1>
        <div class="row small muted">
          ${m.author ? `<span>${esc(m.author)}</span>·` : ''}
          ${m.status ? `<span class="pill">${esc(STATUS[m.status] || m.status)}</span>` : ''}
          ${m.year ? `<span class="pill">${m.year}</span>` : ''}
          <span class="pill">${esc(d.sourceName)}</span>
        </div>
        <div class="row">
          ${resume ? `<a class="btn primary" href="${readHref(sid, mid, resume.id)}">${resume.lastPage || resume.read ? 'Continuar' : 'Empezar'}: ${esc(chLabel(resume))}</a>` : ''}
          <button class="btn" id="lib">${d.inLibrary ? 'Quitar de la biblioteca' : '+ Añadir a la biblioteca'}</button>
          ${d.inLibrary ? `<button class="btn ghost" id="refresh">Recargar capítulos</button>` : ''}
          ${sid === 'mangadex' ? `<button class="btn ghost" id="compare">Comparar idiomas</button>` : ''}
          ${m.url ? `<a class="btn ghost" href="${esc(m.url)}" target="_blank" rel="noopener">Abrir en la web ↗</a>` : ''}
        </div>
        ${m.description ? `<div class="desc" id="desc">${esc(m.description)}</div>` : ''}
        ${m.tags?.length ? `<div class="row">${m.tags.slice(0, 14).map((x) => `<span class="pill">${esc(x)}</span>`).join('')}</div>` : ''}
        ${d.inLibrary ? trackerBox(d.summary, t) : `<div class="box muted small">Añádelo a la biblioteca para recibir actualizaciones y vincularlo con MangaUpdates.</div>`}
      </div>
    </div>
    <div class="head" style="margin-top:28px">
      <h2 style="margin:0">Capítulos</h2><span class="muted">${chapters.length}</span><span class="spacer"></span>
      ${langs.length > 1 ? `<select id="langf"><option value="">Todos los idiomas</option>${langs.map((l) => `<option value="${esc(l)}">${esc(LANGS[l] || l)}</option>`).join('')}</select>` : ''}
      <select id="order"><option value="desc">Más recientes primero</option><option value="asc">Más antiguos primero</option></select>
      ${d.inLibrary ? `<button class="btn sm" id="allread">Marcar todo como leído</button>` : ''}
      ${canDl ? `<button class="btn sm" id="dlunread">Descargar no leídos</button>` : ''}
    </div>
    <div id="chlist"></div>`;

  const drawChapters = () => {
    const lf = $('#langf')?.value || '';
    let list = chapters.filter((c) => !lf || c.lang === lf);
    if ($('#order').value === 'asc') list = [...list].reverse();
    $('#chlist').innerHTML = list.length ? `<div class="chapters">${list.map((c) => `
      <div class="ch ${c.read ? 'read' : ''}" data-id="${esc(c.id)}">
        <a class="main" href="${c.external ? esc(c.external) : readHref(sid, mid, c.id)}" ${c.external ? 'target="_blank" rel="noopener"' : ''}>
          <div class="name">${c.lang ? `<span class="lang">${esc(c.lang)}</span> ` : ''}${esc(chLabel(c))}</div>
          <div class="sub">${[c.group, fmtDate(c.date), c.external ? 'Enlace oficial externo ↗' : '', c.downloaded ? '✓ Descargado' : '', c.removed ? 'Retirado de la fuente' : '',
            !c.read && c.lastPage ? `Página ${c.lastPage + 1}` : ''].filter(Boolean).map(esc).join(' · ')}</div>
        </a>
        ${d.inLibrary ? `<button class="btn sm ghost" data-act="read">${c.read ? 'No leído' : 'Leído'}</button>` : ''}
        ${canDl && !c.external ? (c.downloaded
          ? `<button class="btn sm ghost danger" data-act="undl" title="Borrar descarga">Borrar</button>`
          : `<button class="btn sm ghost" data-act="dl" title="Descargar">⬇</button>`) : ''}
      </div>`).join('')}</div>`
      : `<div class="empty">No hay capítulos en los idiomas configurados (${esc((settings?.languages || []).join(', '))}). Cambia los idiomas en Ajustes o usa «Comparar idiomas».</div>`;
  };
  $('#langf') && ($('#langf').onchange = drawChapters);
  $('#order').onchange = drawChapters;
  getSettings().then(drawChapters);

  $('#chlist').onclick = async (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const id = b.closest('.ch').dataset.id;
    const c = chapters.find((x) => x.id === id);
    try {
      if (b.dataset.act === 'read') {
        c.read = !c.read;
        await api(`/library/${enc(d.key)}/mark`, { body: { chapterIds: [id], read: c.read } });
      } else if (b.dataset.act === 'dl') {
        await api('/downloads', { body: { key: d.key, chapterIds: [id] } });
        toast('Añadido a la cola de descargas');
        return;
      } else if (b.dataset.act === 'undl') {
        await api(`/downloads/${enc(d.key)}/${enc(id)}`, { method: 'DELETE' });
        c.downloaded = false;
      }
      drawChapters();
    } catch (err) { toast(err.message, true); }
  };

  $('#desc')?.addEventListener('click', (e) => e.currentTarget.classList.toggle('open'));
  $('#lib').onclick = async () => {
    $('#lib').disabled = true;
    try {
      if (d.inLibrary) {
        if (!confirm('¿Quitar de la biblioteca? Se perderá el progreso de lectura guardado.')) { $('#lib').disabled = false; return; }
        await api(`/library/${enc(d.key)}`, { method: 'DELETE' });
        toast('Quitado de la biblioteca');
      } else {
        await api('/library', { body: { sourceId: sid, mangaId: mid } });
        toast('Añadido. Vinculando con MangaUpdates…');
      }
      router();
    } catch (e) { toast(e.message, true); $('#lib').disabled = false; }
  };
  $('#refresh') && ($('#refresh').onclick = async () => {
    try {
      const r = await api(`/library/${enc(d.key)}/refresh`, { method: 'POST' });
      toast(`${r.added} capítulos nuevos`);
      router();
    } catch (e) { toast(e.message, true); }
  });
  $('#allread') && ($('#allread').onclick = async () => {
    await api(`/library/${enc(d.key)}/mark`, { body: { read: true } });
    router();
  });
  $('#dlunread') && ($('#dlunread').onclick = async () => {
    const ids = chapters.filter((c) => !c.read && !c.downloaded && !c.external && (!$('#langf')?.value || c.lang === $('#langf').value)).map((c) => c.id);
    if (ids.length > 30 && !confirm(`¿Descargar ${ids.length} capítulos?`)) return;
    try {
      const r = await api('/downloads', { body: { key: d.key, chapterIds: ids } });
      toast(`${r.queued} capítulos en cola`);
    } catch (e) { toast(e.message, true); }
  });
  $('#compare') && ($('#compare').onclick = () => compareModal(sid, mid));
  bindTrackerBox(d.key, m.title, d.summary?.muSuggestion);
}

function pickResume(chapters) {
  const readable = chapters.filter((c) => !c.external && !c.removed);
  const inProgress = readable.find((c) => !c.read && c.lastPage > 0);
  if (inProgress) return inProgress;
  const asc = [...readable].reverse();
  const lastRead = readable.find((c) => c.read);
  if (lastRead) {
    const n = chNum(lastRead);
    return asc.find((c) => !c.read && chNum(c) > n && c.lang === lastRead.lang) || lastRead;
  }
  return asc[0] || null;
}

function trackerBox(s, t) {
  if (!s) return '';
  let state;
  if (!t) state = s.muId === '' ? '<span class="badge dim">Sin vínculo exacto en MangaUpdates</span>' : '<span class="badge dim">Sin datos aún</span>';
  else if (s.behind === null) state = '<span class="badge dim">No comparable</span>';
  else state = s.behind > 0 ? `<span class="badge warn">${s.behind} capítulos por detrás</span>` : '<span class="badge ok">Al día</span>';
  return `<div class="box" id="tbox">
    <div class="row"><b>Tracker</b>${state}<span class="spacer"></span>
      <button class="btn sm ghost" data-t="refresh">Actualizar</button>
      <button class="btn sm ghost" data-t="link">${s.muId ? 'Cambiar vínculo' : 'Vincular'}</button></div>
    <div class="stat" style="margin-top:10px">
      <div><span class="muted small">Tu fuente</span><b class="num">${fmtNum(s.sourceLatest)}</b></div>
      <div><span class="muted small">MangaUpdates</span><b class="num">${fmtNum(s.muLatest)}</b></div>
      <div><span class="muted small">Sin leer</span><b class="num">${s.unread}</b></div>
    </div>
    ${t ? `<div class="small muted" style="margin-top:10px">
      Vinculado a <a href="${esc(t.url)}" target="_blank" rel="noopener"><u>${esc(t.muTitle)}</u></a>${s.muAuto ? ' (automático: compruébalo)' : ''}
      ${t.muStatus ? ` · ${esc(t.muStatus)}` : ''}${t.licensed ? ' · Con licencia oficial' : ''}<br>
      ${t.lastRelease ? `Último lanzamiento registrado: cap. ${esc(t.lastRelease.chapter)} el ${esc(t.lastRelease.date)}` : 'Sin lanzamientos registrados.'}
      · Comprobado ${esc(ago(t.checkedAt))}</div>
      ${publishersTable(t.publishers)}` : ''}
    ${!t && s.muSuggestion ? `<div class="small muted" style="margin-top:10px">Sin coincidencia exacta. ¿Es <b>${esc(s.muSuggestion.title)}</b>?
      <button class="btn sm" data-t="suggest">Sí, vincular</button></div>` : ''}
  </div>`;
}

// Dónde se publica oficialmente y cuánto lleva cada editorial (datos de MangaUpdates).
function publishersTable(list) {
  if (!list?.length) return '';
  const label = { Original: 'Original', English: 'Inglés' };
  return `<details style="margin-top:10px"><summary class="small"><b>Dónde leerlo oficialmente</b> (${list.length} editoriales)</summary>
    <table style="margin-top:8px"><thead><tr><th>Editorial</th><th>Edición</th><th>Avance según MangaUpdates</th></tr></thead><tbody>
    ${list.map((p) => `<tr><td><a href="${esc(p.url)}" target="_blank" rel="noopener"><u>${esc(p.name)}</u></a></td>
      <td>${esc(label[p.type] || p.type || '')}</td><td class="small">${esc(p.notes || '—')}</td></tr>`).join('')}
    </tbody></table></details>`;
}

function bindTrackerBox(key, title, suggestion) {
  const box = $('#tbox');
  if (!box) return;
  box.onclick = async (e) => {
    const b = e.target.closest('button[data-t]');
    if (!b) return;
    if (b.dataset.t === 'link') return linkModal(key, title, router);
    b.disabled = true;
    try {
      if (b.dataset.t === 'suggest') await api(`/tracker/${enc(key)}/link`, { body: { muId: suggestion.id, muTitle: suggestion.title } });
      else await api(`/tracker/${enc(key)}/refresh`, { method: 'POST' });
      router();
    }
    catch (err) { toast(err.message, true); b.disabled = false; }
  };
}

function openModal(html) {
  $('#modal-body').innerHTML = html;
  $('#modal').showModal();
  return $('#modal-body');
}
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' || e.target.closest('[data-close]')) $('#modal').close(); });
document.addEventListener('click', (e) => { if (e.target.closest('[data-back]')) history.back(); });

function linkModal(key, title, after) {
  const body = openModal(`
    <div class="row" style="margin-bottom:12px"><h2 style="margin:0">Vincular con MangaUpdates</h2><span class="spacer"></span><button class="btn sm ghost" id="mclose">✕</button></div>
    <form class="row" id="mform"><input type="search" id="mq" value="${esc(title)}" style="flex:1"><button class="btn primary">Buscar</button></form>
    <div id="mres" style="margin-top:12px"></div>
    <div class="row" style="margin-top:12px"><button class="btn sm ghost danger" id="unlink">Quitar vínculo</button></div>`);
  $('#mclose').onclick = () => $('#modal').close();
  const search = async () => {
    $('#mres').innerHTML = '<div class="loading">Buscando…</div>';
    try {
      const res = await api(`/mu/search?q=${enc($('#mq').value)}`);
      $('#mres').innerHTML = res.length ? res.map((r, i) => `
        <div class="result" data-i="${i}">${r.image ? `<img src="/img?u=${enc(r.image)}" alt="">` : '<img alt="">'}
          <div><b>${esc(r.title)}</b><div class="small muted">${esc([r.type, r.year, r.latestChapter ? `último cap. ${r.latestChapter}` : ''].filter(Boolean).join(' · '))}</div></div></div>`).join('')
        : '<div class="empty">Sin resultados</div>';
      body.querySelectorAll('.result').forEach((el) => (el.onclick = async () => {
        const r = res[el.dataset.i];
        try {
          await api(`/tracker/${enc(key)}/link`, { body: { muId: r.id, muTitle: r.title } });
          $('#modal').close();
          toast(`Vinculado a ${r.title}`);
          after && after();
        } catch (e) { toast(e.message, true); }
      }));
    } catch (e) { $('#mres').innerHTML = errorBox(e); }
  };
  $('#mform').onsubmit = (e) => { e.preventDefault(); search(); };
  $('#unlink').onclick = async () => {
    await api(`/tracker/${enc(key)}/link`, { body: { muId: null } });
    $('#modal').close();
    after && after();
  };
  search();
}

async function compareModal(sid, mid) {
  openModal('<div class="loading">Consultando el último capítulo por idioma…</div>');
  try {
    const r = await api(`/compare/${enc(sid)}/${enc(mid)}`);
    const best = Math.max(...r.rows.map((x) => chNum(x)).filter((n) => !Number.isNaN(n)));
    $('#modal-body').innerHTML = `
      <div class="row" style="margin-bottom:12px"><h2 style="margin:0">Qué idioma va más adelantado</h2><span class="spacer"></span><button class="btn sm ghost" data-close>✕</button></div>
      ${r.rows.length ? `<table><thead><tr><th>Idioma</th><th>Último cap.</th><th>Fecha</th><th>Grupo</th><th class="num">Caps.</th></tr></thead><tbody>
      ${r.rows.map((x) => `<tr><td>${esc(LANGS[x.lang] || x.lang)} ${chNum(x) === best ? '<span class="badge ok">más avanzado</span>' : ''}</td>
        <td class="num">${esc(x.chapter || '—')}</td><td>${esc(fmtDate(x.date))}</td><td>${esc(x.group)}</td>
        <td class="num">${x.total}${x.external ? ` <span class="muted small">(${x.external} oficiales externos)</span>` : ''}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">MangaDex no tiene capítulos de esta obra.</div>'}
      ${r.lastChapter ? `<p class="small muted">Último capítulo de la obra según MangaDex: ${esc(r.lastChapter)}</p>` : ''}
      ${r.staleLanguages.length ? `<p class="small muted">MangaDex anuncia ${r.staleLanguages.map((l) => esc(LANGS[l] || l)).join(', ')}, pero no hay capítulos en esos idiomas.</p>` : ''}
      <p class="small muted">Para añadir un idioma a tu lista de capítulos, actívalo en Ajustes y pulsa «Recargar capítulos».</p>`;
  } catch (e) { $('#modal-body').innerHTML = errorBox(e); }
}

// ---------- Lector ----------
async function read([sid, mid, cid]) {
  document.body.classList.add('reading');
  view.innerHTML = `<div class="reader"><div class="loading">Cargando capítulo…</div></div>`;
  const s = me.prefs;
  const [d, p] = await Promise.all([api(`/manga/${enc(sid)}/${enc(mid)}`), api(`/pages/${enc(sid)}/${enc(mid)}/${enc(cid)}`)]);
  const ch = d.chapters.find((c) => c.id === cid) || { id: cid, chapter: '?' };
  const { prev, next } = neighbours(d.chapters, ch);
  const pages = p.pages;
  let mode = s.readerMode;
  let dir = s.readerDirection;
  let width = s.readerWidth;
  let current = Math.min(ch.read ? 0 : ch.lastPage || 0, pages.length - 1);
  let markedRead = !!ch.read;

  const root = $('.reader');
  root.innerHTML = `
    <div class="rbar">
      <a class="btn sm ghost" href="${mangaHref(sid, mid)}">← Volver</a>
      <div class="title"><b>${esc(d.manga.title)}</b> <span class="muted">· ${esc(chLabel(ch))}${ch.group ? ' · ' + esc(ch.group) : ''}${p.offline ? ' · sin conexión' : ''}</span></div>
      <span class="muted small num" id="pg"></span>
      <button class="btn sm" id="mode">${mode === 'webtoon' ? 'Modo: Webtoon' : 'Modo: Páginas'}</button>
      <button class="btn sm hide-sm" id="dir" ${mode === 'webtoon' ? 'hidden' : ''}>${dir === 'rtl' ? 'Der → Izq' : 'Izq → Der'}</button>
      <label class="hide-sm small muted" id="wwrap" ${mode !== 'webtoon' ? 'hidden' : ''}>Ancho <input type="range" id="width" min="300" max="1600" step="50" value="${width}"></label>
    </div>
    <div id="pages"></div>
    <div class="rbar bottom">
      ${prev ? `<a class="btn sm" href="${readHref(sid, mid, prev.id)}">← ${esc(chLabel(prev))}</a>` : '<span></span>'}
      <span class="spacer"></span>
      ${next ? `<a class="btn sm primary" href="${readHref(sid, mid, next.id)}">${esc(chLabel(next))} →</a>` : '<span class="muted small">Último capítulo disponible</span>'}
    </div>`;

  const persist = (patch) => api('/me/prefs', { method: 'PUT', body: patch }).then((p) => (me.prefs = p)).catch(() => {});
  let saveTimer;
  const saveProgress = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!d.inLibrary) return;
      api('/progress', { body: { sourceId: sid, mangaId: mid, chapterId: cid, page: current } }).catch(() => {});
    }, 1200);
  };
  const markRead = () => {
    if (markedRead || !d.inLibrary) return;
    markedRead = true;
    api('/progress', { body: { sourceId: sid, mangaId: mid, chapterId: cid, page: 0, read: true } }).catch(() => {});
  };
  const showPg = () => ($('#pg').textContent = `${current + 1} / ${pages.length}`);
  let observer;

  const renderWebtoon = () => {
    const box = $('#pages');
    box.className = 'strip';
    box.style.maxWidth = width + 'px';
    box.innerHTML = pages.map((src, i) => `<img data-i="${i}" src="${esc(src)}" ${i > current + 3 ? 'loading="lazy"' : ''} alt="Página ${i + 1}">`).join('')
      + `<div class="end" id="end">Fin de ${esc(chLabel(ch))}<br><br>${next ? `<a class="btn primary" href="${readHref(sid, mid, next.id)}">Siguiente: ${esc(chLabel(next))}</a>` : 'No hay más capítulos por ahora.'}</div>`;
    $$('img', box).forEach((img) => img.addEventListener('load', () => img.classList.add('loaded'), { once: true }));
    observer = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        if (en.target.id === 'end') { markRead(); continue; }
        current = Number(en.target.dataset.i);
        showPg();
        saveProgress();
      }
    }, { rootMargin: '-45% 0px -45% 0px' });
    $$('img', box).forEach((img) => observer.observe(img));
    const endObs = new IntersectionObserver((en) => en[0].isIntersecting && markRead());
    endObs.observe($('#end'));
    const prevObs = observer;
    observer = { disconnect: () => { prevObs.disconnect(); endObs.disconnect(); } };
    if (current > 0) {
      const target = box.querySelector(`img[data-i="${current}"]`);
      const go = () => target.scrollIntoView({ block: 'start' });
      setTimeout(go, 50);
      target.addEventListener('load', go, { once: true });
    }
    showPg();
  };

  const renderPaged = () => {
    const box = $('#pages');
    box.className = 'paged';
    box.style.maxWidth = '';
    const draw = () => {
      box.innerHTML = `<img src="${esc(pages[current])}" alt="Página ${current + 1}">`;
      [pages[current + 1], pages[current + 2]].filter(Boolean).forEach((u) => { const i = new Image(); i.src = u; });
      showPg();
      saveProgress();
      if (current === pages.length - 1) markRead();
    };
    box.onclick = (e) => {
      const x = e.clientX / window.innerWidth;
      if (x > 0.35 && x < 0.65) return root.classList.toggle('hide-ui');
      const forward = (x >= 0.65) !== (dir === 'rtl');
      step(forward ? 1 : -1);
    };
    renderPaged.draw = draw;
    draw();
  };

  const step = (delta) => {
    const n = current + delta;
    if (n < 0) { if (prev) location.hash = readHref(sid, mid, prev.id); return; }
    if (n >= pages.length) { markRead(); if (next) location.hash = readHref(sid, mid, next.id); return; }
    current = n;
    renderPaged.draw();
  };

  const render = () => {
    observer?.disconnect();
    observer = null;
    $('#pages').onclick = null;
    (mode === 'webtoon' ? renderWebtoon : renderPaged)();
    if (mode === 'webtoon') $('#pages').onclick = () => root.classList.toggle('hide-ui');
  };

  $('#mode').onclick = () => {
    mode = mode === 'webtoon' ? 'paged' : 'webtoon';
    $('#mode').textContent = mode === 'webtoon' ? 'Modo: Webtoon' : 'Modo: Páginas';
    $('#dir').hidden = mode === 'webtoon';
    $('#wwrap').hidden = mode !== 'webtoon';
    persist({ readerMode: mode });
    render();
  };
  $('#dir').onclick = () => {
    dir = dir === 'rtl' ? 'ltr' : 'rtl';
    $('#dir').textContent = dir === 'rtl' ? 'Der → Izq' : 'Izq → Der';
    persist({ readerDirection: dir });
  };
  $('#width').oninput = (e) => { width = Number(e.target.value); $('#pages').style.maxWidth = width + 'px'; };
  $('#width').onchange = () => persist({ readerWidth: width });

  const onKey = (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (mode === 'paged') {
      if (e.key === 'ArrowRight') step(dir === 'rtl' ? -1 : 1);
      else if (e.key === 'ArrowLeft') step(dir === 'rtl' ? 1 : -1);
      else if (e.key === ' ') { e.preventDefault(); step(1); }
    }
    if (e.key === 'n' && next) location.hash = readHref(sid, mid, next.id);
    if (e.key === 'p' && prev) location.hash = readHref(sid, mid, prev.id);
  };
  document.addEventListener('keydown', onKey);
  cleanup = () => {
    document.removeEventListener('keydown', onKey);
    observer?.disconnect();
    clearTimeout(saveTimer);
    if (d.inLibrary && !markedRead) api('/progress', { body: { sourceId: sid, mangaId: mid, chapterId: cid, page: current } }).catch(() => {});
  };
  render();
}

// Capítulo anterior/siguiente: mismo idioma y, si es posible, mismo grupo.
function neighbours(chapters, ch) {
  const n = chNum(ch);
  const pool = chapters.filter((c) => c.id !== ch.id && !c.external && !c.removed && (!ch.lang || c.lang === ch.lang) && !Number.isNaN(chNum(c)));
  const pick = (cands, better) => {
    if (!cands.length) return null;
    const target = cands.reduce((a, b) => (better(chNum(b), chNum(a)) ? b : a));
    const same = cands.filter((c) => chNum(c) === chNum(target));
    return same.find((c) => c.group === ch.group) || same[0];
  };
  if (Number.isNaN(n)) return { prev: null, next: null };
  return {
    next: pick(pool.filter((c) => chNum(c) > n), (a, b) => a < b),
    prev: pick(pool.filter((c) => chNum(c) < n), (a, b) => a > b),
  };
}

// ---------- Actualizaciones ----------
async function updates() {
  view.innerHTML = `<div class="loading">Cargando…</div>`;
  const list = await api('/updates');
  view.innerHTML = `
    <div class="head"><h1>Actualizaciones</h1><span class="spacer"></span>
      ${list.length ? '<button class="btn ghost" id="clear">Vaciar lista</button>' : ''}
      <button class="btn primary" id="check">Buscar actualizaciones</button></div>
    <div id="checkstatus"></div>
    ${list.length ? groupByDay(list) : `<div class="empty">Aún no hay capítulos nuevos detectados. Se buscan automáticamente cada ${(await getSettings()).updateIntervalMin} min para los títulos de tu biblioteca.</div>`}`;
  $('#check').onclick = () => startCheck($('#checkstatus'), updates);
  $('#clear') && ($('#clear').onclick = async () => { await api('/updates', { method: 'DELETE' }); updates(); });
  watchCheck($('#checkstatus'));
}

function groupByDay(list) {
  const groups = new Map();
  for (const u of list) {
    const day = new Date(u.foundAt).toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long' });
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(u);
  }
  return [...groups].map(([day, items]) => `
    <h2 style="text-transform:capitalize">${esc(day)}</h2>
    <div class="chapters">${items.map((u) => `
      <a class="ch ${u.read ? 'read' : ''}" href="${readHref(u.sourceId, u.mangaId, u.chapterId)}">
        ${coverImg(u.cover, 'thumb')}
        <div class="main"><div class="name">${esc(u.mangaTitle)}</div>
          <div class="sub">${u.lang ? `<span class="lang">${esc(u.lang)}</span> ` : ''}${esc(chLabel(u))}${u.group ? ' · ' + esc(u.group) : ''} · ${esc(ago(u.foundAt))}</div></div>
      </a>`).join('')}</div>`).join('');
}

// ---------- Tracker ----------
async function tracker() {
  view.innerHTML = `<div class="loading">Cargando…</div>`;
  const rows = await api('/tracker');
  const order = { atrasado: 0, 'sin-vincular': 1, 'no-encontrado': 2, desconocido: 3, 'al-dia': 4 };
  rows.sort((a, b) => order[a.state] - order[b.state] || (b.behind || 0) - (a.behind || 0));
  const counts = rows.reduce((acc, r) => ((acc[r.state] = (acc[r.state] || 0) + 1), acc), {});
  const badge = (r) => ({
    atrasado: `<span class="badge warn">−${r.behind}</span>`,
    'al-dia': '<span class="badge ok">Al día</span>',
    'sin-vincular': '<span class="badge dim">Sin vincular</span>',
    'no-encontrado': '<span class="badge bad">Sin vínculo exacto</span>',
    desconocido: '<span class="badge dim">No comparable</span>',
  }[r.state]);
  view.innerHTML = `
    <div class="head"><h1>Tracker</h1><span class="spacer"></span>
      <button class="btn primary" id="check">Comprobar todo</button></div>
    <p class="muted small">Compara el último capítulo de tu fuente con el último lanzamiento registrado en
      <a href="https://www.mangaupdates.com" target="_blank" rel="noopener"><u>MangaUpdates</u></a>, que recopila lanzamientos de todos los grupos y editoriales.
      «Atrasado» significa que la obra va más adelantada en otro sitio que en tu fuente.</p>
    <div class="row" style="margin:10px 0 18px">
      <span class="pill">Atrasados: ${counts.atrasado || 0}</span><span class="pill">Al día: ${counts['al-dia'] || 0}</span>
      <span class="pill">Sin vincular: ${(counts['sin-vincular'] || 0) + (counts['no-encontrado'] || 0)}</span></div>
    <div id="checkstatus"></div>
    ${rows.length ? `<table><thead><tr><th></th><th>Título</th><th>Estado</th><th class="num">Tu fuente</th><th class="num">MangaUpdates</th>
      <th class="hide-sm">Último lanzamiento</th><th></th></tr></thead><tbody>
      ${rows.map((r) => `<tr data-key="${esc(r.key)}">
        <td>${coverImg(r.cover, 'thumb')}</td>
        <td><a href="${mangaHref(r.sourceId, r.mangaId)}"><b>${esc(r.title)}</b></a>
          <div class="small muted">${r.muTitle ? `MU: ${esc(r.muTitle)}${r.muAuto ? ' (auto)' : ''}` : ''}</div></td>
        <td>${badge(r)}</td>
        <td class="num">${fmtNum(r.sourceLatest)}</td>
        <td class="num">${fmtNum(r.muLatest)}</td>
        <td class="hide-sm small">${r.tracker?.lastRelease ? `Cap. ${esc(r.tracker.lastRelease.chapter)} · ${esc(r.tracker.lastRelease.date)}` : '<span class="muted">—</span>'}
          ${r.tracker?.licensed ? '<br><span class="muted">Con licencia oficial</span>' : ''}
          ${!r.tracker && r.muSuggestion ? `<br><span class="muted">¿${esc(r.muSuggestion.title)}?</span>` : ''}</td>
        <td><div class="row" style="flex-wrap:nowrap"><button class="btn sm ghost" data-a="refresh">↻</button><button class="btn sm ghost" data-a="link">Vincular</button></div></td>
      </tr>`).join('')}</tbody></table>`
      : '<div class="empty">Añade títulos a la biblioteca para seguirlos.</div>'}`;
  $('#check').onclick = () => startCheck($('#checkstatus'), tracker);
  watchCheck($('#checkstatus'));
  view.querySelector('tbody')?.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-a]');
    if (!b) return;
    const key = b.closest('tr').dataset.key;
    const row = rows.find((r) => r.key === key);
    if (b.dataset.a === 'link') return linkModal(key, row.title, tracker);
    b.disabled = true;
    try { await api(`/tracker/${enc(key)}/refresh`, { method: 'POST' }); tracker(); }
    catch (err) { toast(err.message, true); b.disabled = false; }
  });
}

// ---------- Descargas ----------
async function downloads() {
  const draw = async () => {
    if (!$('#dl')) return;
    const list = await api('/downloads');
    $('#dl').innerHTML = list.length ? `<div class="chapters">${list.slice().reverse().map((j) => `
      <div class="ch"><div class="main">
        <div class="name">${esc(j.mangaTitle)} · ${esc(chLabel(j))} ${j.lang ? `<span class="lang">${esc(j.lang)}</span>` : ''}</div>
        <div class="sub">${esc(j.status)}${j.total ? ` · ${j.progress}/${j.total}` : ''}${j.error ? ' · ' + esc(j.error) : ''}</div>
        ${j.status === 'descargando' ? `<div class="progress" style="margin-top:6px"><i style="width:${j.total ? (j.progress / j.total) * 100 : 0}%"></i></div>` : ''}
      </div></div>`).join('')}</div>` : '<div class="empty">No hay descargas. Descarga capítulos desde la página de un manga de tu biblioteca.</div>';
    if (list.some((j) => j.status === 'pendiente' || j.status === 'descargando')) timer = setTimeout(draw, 1500);
  };
  let timer;
  view.innerHTML = `<div class="head"><h1>Descargas</h1><span class="spacer"></span>
    <button class="btn ghost" id="retry">Reintentar fallidas</button><button class="btn ghost" id="clear">Limpiar terminadas</button></div>
    <p class="muted small">Los capítulos descargados se leen sin conexión y se guardan en <code>data/downloads</code>.</p><div id="dl"></div>`;
  $('#retry').onclick = async () => { await api('/downloads/retry', { method: 'POST' }); draw(); };
  $('#clear').onclick = async () => { await api('/downloads/clear', { method: 'POST' }); draw(); };
  cleanup = () => clearTimeout(timer);
  await draw();
}

// ---------- Mi cuenta ----------
async function account() {
  const p = me.prefs;
  view.innerHTML = `
    <div class="head"><h1>Mi cuenta</h1><span class="muted">${esc(me.username)} · ${isAdmin() ? 'Administrador' : 'Usuario'}</span></div>
    <div class="cols">
      <div class="box">
        <h2 style="margin-top:0">Lector</h2>
        <form class="form" id="pf">
          <label>Modo de lectura por defecto
            <select id="rmode"><option value="webtoon">Webtoon (scroll vertical, ideal para manhwa)</option><option value="paged">Páginas</option></select></label>
          <label>Dirección en modo páginas
            <select id="rdir"><option value="ltr">Izquierda → derecha</option><option value="rtl">Derecha → izquierda (manga japonés)</option></select></label>
          <label>Ancho en modo webtoon (px) <input type="number" id="rwidth" min="300" max="2000" step="50" value="${p.readerWidth}"></label>
          <div><button class="btn primary">Guardar</button></div>
        </form>
      </div>
      <div class="box">
        <h2 style="margin-top:0">Cambiar contraseña</h2>
        <form class="form" id="cf">
          <label>Contraseña actual <input type="password" id="cur" autocomplete="current-password" required></label>
          <label>Nueva contraseña (mín. 8) <input type="password" id="np" autocomplete="new-password" minlength="8" required></label>
          <label>Repite la nueva <input type="password" id="np2" autocomplete="new-password" required></label>
          <div><button class="btn primary">Cambiar</button></div>
          <p class="muted small">Al cambiarla se cierran tus sesiones en otros dispositivos.</p>
        </form>
      </div>
    </div>
    <h2>Sesiones abiertas</h2><div id="sess"><div class="loading">Cargando…</div></div>`;
  $('#rmode').value = p.readerMode;
  $('#rdir').value = p.readerDirection;
  $('#pf').onsubmit = async (e) => {
    e.preventDefault();
    try {
      me.prefs = await api('/me/prefs', { method: 'PUT', body: { readerMode: $('#rmode').value, readerDirection: $('#rdir').value, readerWidth: Number($('#rwidth').value) } });
      toast('Preferencias guardadas');
    } catch (err) { toast(err.message, true); }
  };
  $('#cf').onsubmit = async (e) => {
    e.preventDefault();
    if ($('#np').value !== $('#np2').value) return toast('Las contraseñas no coinciden', true);
    try {
      await api('/me/password', { method: 'PUT', body: { current: $('#cur').value, password: $('#np').value } });
      e.target.reset();
      toast('Contraseña cambiada');
      account();
    } catch (err) { toast(err.message, true); }
  };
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
  const tabs = [['users', 'Usuarios'], ['sources', 'Fuentes'], ['server', 'Servidor']];
  view.innerHTML = `
    <div class="head"><h1>Administración</h1></div>
    <div class="tabs">${tabs.map(([k, v]) => `<a class="tab ${k === tab ? 'active' : ''}" href="#/admin/${k}">${v}</a>`).join('')}</div>
    <div id="adm"><div class="loading">Cargando…</div></div>`;
  await ({ users: adminUsers, sources: adminSources, server: adminServer }[tab] || adminUsers)($('#adm'));
}

async function adminUsers(el) {
  const users = await api('/admin/users');
  el.innerHTML = `
    <div class="box" style="margin-bottom:18px">
      <form class="row" id="nu">
        <b>Nuevo usuario</b>
        <input type="text" id="nuname" placeholder="Usuario" required minlength="3" maxlength="32" autocomplete="off">
        <input type="password" id="nupass" placeholder="Contraseña (mín. 8)" required minlength="8" autocomplete="new-password">
        <select id="nurole"><option value="user">Usuario</option><option value="admin">Administrador</option></select>
        <button class="btn primary">Crear</button>
      </form>
    </div>
    <table><thead><tr><th>Usuario</th><th>Rol</th><th>Estado</th><th class="num">Títulos</th><th class="num hide-sm">Sesiones</th><th class="hide-sm">Último acceso</th><th></th></tr></thead><tbody>
    ${users.map((u) => `<tr data-id="${esc(u.id)}">
      <td><b>${esc(u.username)}</b>${u.id === me.id ? ' <span class="pill">tú</span>' : ''}</td>
      <td><select data-a="role" ${u.id === me.id ? 'disabled' : ''}><option value="user" ${u.role === 'user' ? 'selected' : ''}>Usuario</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Administrador</option></select></td>
      <td>${u.disabled ? '<span class="badge bad">Desactivado</span>' : '<span class="badge ok">Activo</span>'}</td>
      <td class="num">${u.titles}</td><td class="num hide-sm">${u.sessions}</td>
      <td class="hide-sm small">${esc(u.lastLoginAt ? ago(u.lastLoginAt) : 'nunca')}</td>
      <td><div class="row" style="flex-wrap:nowrap">
        <button class="btn sm ghost" data-a="pass">Contraseña</button>
        ${u.id === me.id ? '' : `<button class="btn sm ghost" data-a="toggle">${u.disabled ? 'Activar' : 'Desactivar'}</button>
        <button class="btn sm ghost danger" data-a="del">Borrar</button>`}
      </div></td></tr>`).join('')}</tbody></table>
    <p class="muted small">Cada usuario tiene su propia biblioteca y su progreso de lectura. Los administradores además gestionan usuarios, fuentes, descargas y los ajustes del servidor.</p>`;
  $('#nu').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/admin/users', { body: { username: $('#nuname').value.trim(), password: $('#nupass').value, role: $('#nurole').value } });
      toast('Usuario creado');
      adminUsers(el);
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
        const pw = prompt(`Nueva contraseña para ${u.username} (mín. 8 caracteres). Se cerrarán sus sesiones.`);
        if (!pw) return;
        await api(`/admin/users/${enc(id)}`, { method: 'PUT', body: { password: pw } });
      }
      if (t.dataset.a === 'del') {
        if (!confirm(`¿Borrar a ${u.username}? Se perderán su biblioteca y su progreso. No se puede deshacer.`)) return;
        await api(`/admin/users/${enc(id)}`, { method: 'DELETE' });
      }
      toast('Hecho');
      adminUsers(el);
    } catch (err) { toast(err.message, true); adminUsers(el); }
  };
  el.querySelector('tbody').addEventListener('click', act);
  el.querySelector('tbody').addEventListener('change', act);
}

async function adminSources(el) {
  const { types, sources: list } = await api('/admin/sources');
  el.innerHTML = `
    <p class="muted small">Las fuentes integradas son <b>MangaDex</b> y la <b>biblioteca local</b>. Aquí puedes añadir tus propios servidores:
      <b>Komga</b> (API nativa) o cualquier catálogo <b>OPDS</b> con streaming de páginas (Kavita, Komga, Stump, Codex…).
      Las credenciales se guardan en el servidor y nunca se envían a los usuarios.</p>
    ${list.length ? `<table style="margin-bottom:18px"><thead><tr><th>Nombre</th><th>Tipo</th><th class="hide-sm">URL</th><th>Estado</th><th></th></tr></thead><tbody>
      ${list.map((s) => `<tr data-id="${esc(s.id)}"><td><b>${esc(s.name)}</b></td><td>${esc(s.typeLabel)}</td>
        <td class="hide-sm small">${esc(s.url)}</td>
        <td>${s.enabled ? '<span class="badge ok">Activa</span>' : '<span class="badge dim">Desactivada</span>'}</td>
        <td><div class="row" style="flex-wrap:nowrap"><button class="btn sm ghost" data-a="test">Probar</button><button class="btn sm ghost" data-a="edit">Editar</button>
          <button class="btn sm ghost" data-a="toggle">${s.enabled ? 'Desactivar' : 'Activar'}</button><button class="btn sm ghost danger" data-a="del">Borrar</button></div></td></tr>`).join('')}
      </tbody></table>` : '<div class="empty" style="margin-bottom:18px">Aún no hay fuentes propias configuradas.</div>'}
    <div class="box"><h2 style="margin-top:0" id="sftitle">Añadir fuente</h2>${sourceForm(types)}</div>`;
  bindSourceForm(el, types, null);
  el.querySelector('tbody')?.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-a]');
    if (!b) return;
    const s = list.find((x) => x.id === b.closest('tr').dataset.id);
    try {
      if (b.dataset.a === 'test') {
        b.disabled = true;
        const r = await api('/admin/sources/test', { body: { id: s.id } });
        toast(`Conexión correcta: ${r.items} elementos${r.sample.length ? ' (' + r.sample.join(', ') + ')' : ''}`);
        b.disabled = false;
        return;
      }
      if (b.dataset.a === 'edit') {
        $('#sftitle').textContent = `Editar «${s.name}»`;
        bindSourceForm(el, types, s);
        $('#sftitle').scrollIntoView({ behavior: 'smooth' });
        return;
      }
      if (b.dataset.a === 'toggle') await api(`/admin/sources/${enc(s.id)}`, { method: 'PUT', body: { enabled: !s.enabled } });
      if (b.dataset.a === 'del') {
        if (!confirm(`¿Borrar la fuente «${s.name}»? Los títulos de esa fuente dejarán de actualizarse.`)) return;
        await api(`/admin/sources/${enc(s.id)}`, { method: 'DELETE' });
      }
      adminSources(el);
    } catch (err) { toast(err.message, true); b.disabled = false; }
  });
}

function sourceForm(types) {
  return `<form class="form" id="srcf">
    <label>Tipo <select id="stype">${types.map((t) => `<option value="${t.id}">${esc(t.label)}</option>`).join('')}</select></label>
    <p class="muted small" id="shelp"></p>
    <label>Nombre <input type="text" id="sname" maxlength="60" required placeholder="Mi Komga"></label>
    <label>URL <input type="text" id="surl" required placeholder="http://192.168.1.10:25600"></label>
    <label>Usuario (opcional) <input type="text" id="suser" autocomplete="off"></label>
    <label>Contraseña (opcional) <input type="password" id="spass" autocomplete="new-password" placeholder=""></label>
    <label id="skeywrap">Clave API (opcional, en lugar de usuario y contraseña) <input type="password" id="skey" autocomplete="off"></label>
    <div class="row"><button class="btn primary" id="ssave">Guardar</button><button type="button" class="btn" id="stest">Probar conexión</button>
      <button type="button" class="btn ghost" id="scancel" hidden>Cancelar edición</button></div>
    <div id="sres"></div>
  </form>`;
}

function bindSourceForm(el, types, editing) {
  const f = $('#srcf');
  f.reset();
  const help = () => {
    const t = types.find((x) => x.id === $('#stype').value);
    $('#shelp').textContent = t?.help || '';
    $('#skeywrap').hidden = $('#stype').value !== 'komga';
  };
  $('#stype').disabled = !!editing;
  $('#scancel').hidden = !editing;
  if (editing) {
    $('#stype').value = editing.type;
    $('#sname').value = editing.name;
    $('#surl').value = editing.url;
    $('#suser').value = editing.username || '';
    $('#spass').placeholder = editing.hasPassword ? '•••••• (vacío = mantener)' : '';
    $('#skey').placeholder = editing.hasApiKey ? '•••••• (vacío = mantener)' : '';
  }
  help();
  $('#stype').onchange = help;
  const data = () => ({
    ...(editing ? { id: editing.id } : { type: $('#stype').value }),
    name: $('#sname').value.trim(), url: $('#surl').value.trim(), username: $('#suser').value.trim(),
    password: $('#spass').value, apiKey: $('#skey').value,
  });
  $('#stest').onclick = async () => {
    $('#sres').innerHTML = '<div class="loading">Probando…</div>';
    try {
      const r = await api('/admin/sources/test', { body: data() });
      $('#sres').innerHTML = `<div class="box small">Conexión correcta: ${r.items} elementos en la primera página${r.sample.length ? ` — ${r.sample.map(esc).join(', ')}` : ''}</div>`;
    } catch (err) { $('#sres').innerHTML = errorBox(err); }
  };
  $('#scancel').onclick = () => adminSources(el);
  f.onsubmit = async (e) => {
    e.preventDefault();
    try {
      if (editing) await api(`/admin/sources/${enc(editing.id)}`, { method: 'PUT', body: data() });
      else await api('/admin/sources', { body: data() });
      toast('Fuente guardada');
      adminSources(el);
    } catch (err) { $('#sres').innerHTML = errorBox(err); }
  };
}

async function adminServer(el) {
  const s = await getSettings();
  el.innerHTML = `
    <form class="form" id="sf">
      <div><b>Idiomas de capítulos</b> <span class="muted small">(filtra MangaDex para todos los usuarios)</span>
        <div class="langs" style="margin-top:8px">${Object.entries(LANGS).map(([k, v]) => `
          <label><input type="checkbox" name="lang" value="${k}" ${s.languages.includes(k) ? 'checked' : ''}> ${esc(v)} <span class="muted small">${k}</span></label>`).join('')}</div></div>
      <label>Buscar actualizaciones cada (minutos, 0 = nunca, mínimo 15)
        <input type="number" id="interval" min="0" max="10080" value="${s.updateIntervalMin}"></label>
      <label>Carpeta de la biblioteca local
        <input type="text" id="lpath" value="${esc(s.localPath)}"></label>
      <label class="check"><input type="checkbox" id="saver" ${s.dataSaver ? 'checked' : ''}> Ahorro de datos (imágenes comprimidas de MangaDex)</label>
      <label class="check"><input type="checkbox" id="autodl" ${s.autoDownload ? 'checked' : ''}> Descargar automáticamente los capítulos nuevos</label>
      <div><button class="btn primary">Guardar</button></div>
    </form>
    <h2>Fuentes de datos</h2>
    <p class="muted small">Capítulos: <a href="https://api.mangadex.org/docs/" target="_blank" rel="noopener"><u>API pública de MangaDex</u></a>, tu carpeta local y las fuentes que configures.
      Seguimiento: <a href="https://api.mangaupdates.com" target="_blank" rel="noopener"><u>API de MangaUpdates</u></a>.</p>`;
  $('#sf').onsubmit = async (e) => {
    e.preventDefault();
    const languages = $$('input[name=lang]:checked').map((x) => x.value);
    if (!languages.length) return toast('Elige al menos un idioma', true);
    try {
      settings = await api('/settings', { method: 'PUT', body: {
        languages, updateIntervalMin: Number($('#interval').value), localPath: $('#lpath').value,
        dataSaver: $('#saver').checked, autoDownload: $('#autodl').checked,
      } });
      toast('Ajustes guardados. Usa «Recargar capítulos» en cada manga para aplicar los idiomas nuevos.');
    } catch (err) { toast(err.message, true); }
  };
}

boot();
