'use strict';
// Navegador con seguimiento para PC: abre las webs de lectura, reconoce el capítulo con el mismo detectPage de la
// extensión y se lo cuenta a tu servidor MangaShelf. Solo lee metadatos; nunca descarga capítulos.
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, WebContentsView, Menu, clipboard, ipcMain, net, screen, session, shell } = require('electron');
const prefs = require('./prefs');
const api = require('./api');
const adblock = require('./adblock');
const updater = require('./updater');
const createLibrary = require('./library');
const { isHttp, hostOf, originOf, isManhwaweb, isOlympus, isSignIn, siteOf, sameSite, normalize, cleanServer } = require('./urls');

const TOP = 46;
const STATUS = 44;
const SHARED = path.join(__dirname, '..', 'shared');
const commonJs = fs.readFileSync(path.join(SHARED, 'detect.js'), 'utf8');
const WORLD = 1001; // mundo aislado: la página no puede ver ni alterar el código que se ejecuta en ella

let win;
let view;
let web; // webContents de la página
let statusOn = false;
let statusTimer = null;
let panelOpen = false;
let immersive = false;
let userNavAt = 0;
let inputAt = 0;
let library;
const authIds = new Set(); // ventanas de inicio de sesión de Google

// ---------------------------------------------------------------- interfaz

const ui = (channel, data) => { if (win && !win.isDestroyed()) win.webContents.send(channel, data); };

function layout() {
  if (!win || win.isDestroyed()) return;
  const { width, height } = win.getContentBounds();
  const top = immersive ? 0 : TOP;
  const bottom = statusOn ? STATUS : 0;
  view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top - bottom) });
  view.setVisible(!panelOpen);
}

function setImmersive(on) {
  immersive = on;
  if (win.isFullScreen() !== on) win.setFullScreen(on);
  layout();
}

let statusAction = null;
function showStatus(text, action, onAction, hideAfterMs) {
  clearTimeout(statusTimer);
  statusAction = onAction || null;
  statusOn = true;
  ui('status', { text, action: action || null });
  layout();
  if (hideAfterMs) statusTimer = setTimeout(hideStatus, hideAfterMs);
}
function hideStatus() {
  clearTimeout(statusTimer);
  statusOn = false;
  statusAction = null;
  ui('status', null);
  layout();
}
const flash = (text) => showStatus(text, null, null, 5000);

function openPanel(on) {
  panelOpen = on;
  layout();
  if (on) win.webContents.focus();
  else web.focus();
}

// Diálogos: se describen aquí y los dibuja la interfaz. Devuelve { button, values } o null si se cancela.
let dialogSeq = 0;
let dialogWait = null;
function ask(spec) {
  dialogWait?.resolve(null);
  return new Promise((resolve) => {
    dialogWait = { id: ++dialogSeq, resolve };
    openPanel(true);
    ui('dialog', { id: dialogSeq, ...spec });
  });
}
const tell = (title, message) => ask({ title, message, buttons: ['Aceptar'] });

function sendState() {
  const url = web.getURL();
  const host = hostOf(url);
  ui('state', {
    url, back: web.navigationHistory.canGoBack(), forward: web.navigationHistory.canGoForward(), loading: web.isLoadingMainFrame(),
    shield: !isHttp(url) || isServer(url) ? null : shieldsOn(url), host,
  });
  win.setTitle(web.getTitle() ? `${web.getTitle()} — MangaShelf` : 'MangaShelf');
}

function showMenu() {
  const url = web.getURL();
  const host = hostOf(url);
  const server = prefs.server();
  Menu.buildFromTemplate([
    { label: 'Mi biblioteca', enabled: !!server, click: () => load(server) },
    { label: 'Añadir varias series de esta página', click: () => library.addFromList() },
    { label: 'Importar mi biblioteca de ManhwaWeb', visible: isManhwaweb(host), click: () => library.importManhwaweb() },
    { label: 'Importar mi biblioteca de Olympus', visible: isOlympus(host), click: () => library.importOlympus() },
    { type: 'separator' },
    { label: prefs.siteOff(host) ? 'Activar bloqueo en este sitio' : 'Desactivar bloqueo en este sitio', enabled: isHttp(url) && !isServer(url) && prefs.get('adblock'), click: toggleShield },
    { label: 'Abrir en otro navegador', enabled: isHttp(url), click: () => shell.openExternal(url) },
    { label: 'Pantalla completa', accelerator: 'F11', click: () => setImmersive(true) },
    { type: 'separator' },
    { label: 'Ajustes', click: openSettings },
  ]).popup({ window: win });
}

function toggleShield() {
  const host = hostOf(web.getURL());
  if (!host) return;
  const off = prefs.toggleSite(host);
  web.reload();
  flash(`Bloqueo ${off ? 'desactivado' : 'activado'} en ${siteOf(host)}`);
}

function openSettings() {
  openPanel(true);
  ui('settings', {
    server: prefs.get('server'), token: prefs.get('token'), adblock: prefs.get('adblock'), noRedirects: prefs.get('noRedirects'),
    extraBlock: prefs.get('extraBlock'), lists: adblock.status(), version: app.getVersion(),
  });
}

// ---------------------------------------------------------------- navegador

const isServer = (url) => { const o = originOf(prefs.server()); return !!o && o === originOf(url); };
const shieldsOn = (url) => prefs.get('adblock') && !prefs.siteOff(hostOf(url)) && !isServer(url);
const gesture = () => Date.now() - inputAt < 1500;

function load(input) {
  const u = normalize(input);
  if (!u) return;
  userNavAt = Date.now();
  web.loadURL(u).catch(() => { /* lo avisa did-fail-load */ });
}

function notePopup(url) {
  showStatus(`Ventana o redirección bloqueada: ${hostOf(url)}`, 'Abrir', () => { hideStatus(); load(url); }, 7000);
}

/** Una página quiere abrir otra ventana: se abre aquí mismo solo si es de fiar. */
function popupTarget(url) {
  const opener = web.getURL();
  if (!isHttp(url)) return;
  if (isServer(opener)) load(url); // «Leer» / «Abrir» de tu biblioteca
  else if (shieldsOn(opener) && adblock.blockedPopup(url, opener)) notePopup(url);
  else if (sameSite(url, opener) || !prefs.get('noRedirects')) load(url);
  else notePopup(url);
}

const PAGE_PREFS = { partition: 'persist:web', sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false };

function setupWeb() {
  view = new WebContentsView({ webPreferences: PAGE_PREFS });
  view.setBackgroundColor('#ffffff'); // como cualquier navegador: hay webs que no definen su fondo
  web = view.webContents;
  win.contentView.addChildView(view);

  web.on('input-event', (_e, i) => { if (['mouseDown', 'rawKeyDown', 'keyDown', 'gestureTap', 'touchStart'].includes(i.type)) inputAt = Date.now(); });

  const guard = (e, redirect) => {
    if (!e.isMainFrame) return;
    const from = web.getURL();
    if (!isHttp(e.url)) { e.preventDefault(); return; } // sin abrir otras apps
    if (isServer(from) || isServer(e.url)) return;
    if (shieldsOn(from) && isHttp(from) && adblock.blockedPopup(e.url, from)) {
      e.preventDefault();
      notePopup(e.url);
    } else if (redirect) {
      // redirección del propio servidor web: solo cuentan las listas
    } else if (gesture()) {
      userNavAt = Date.now();
    } else if (prefs.get('noRedirects') && Date.now() - userNavAt > 4000 && isHttp(from) && !sameSite(from, e.url)) {
      e.preventDefault();
      notePopup(e.url);
    }
  };
  web.on('will-frame-navigate', (e) => guard(e, false));
  web.on('will-redirect', (e) => guard(e, true));

  web.setWindowOpenHandler(({ url }) => {
    if (!gesture() && prefs.get('noRedirects') && !isServer(web.getURL())) return { action: 'deny' }; // sin que toques nada: fuera
    const blank = !url || url === 'about:blank';
    if (!blank && !isSignIn(hostOf(url))) {
      setImmediate(popupTarget, url);
      return { action: 'deny' };
    }
    // Ventana en blanco: se crea oculta y sin red para averiguar su destino (ver filterRequest). La de Google se muestra.
    return {
      action: 'allow',
      overrideBrowserWindowOptions: { show: !blank, parent: win, width: 520, height: 680, autoHideMenuBar: true, title: 'Iniciar sesión con Google', webPreferences: PAGE_PREFS },
    };
  });
  web.on('did-create-window', (child, { url }) => {
    const id = child.webContents.id;
    if (isSignIn(hostOf(url))) authIds.add(id);
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    setTimeout(() => { if (!authIds.has(id) && !child.isDestroyed()) child.destroy(); }, 15000);
    child.on('closed', () => {
      if (authIds.delete(id) && isManhwaweb(hostOf(web.getURL()))) setTimeout(() => web.reload(), 1200);
    });
  });

  web.on('did-start-loading', sendState);
  web.on('did-stop-loading', sendState);
  web.on('page-title-updated', sendState);
  web.on('did-navigate', (_e, url) => {
    if (!library.busy()) hideStatus();
    if (isHttp(url)) prefs.set({ lastUrl: url });
    sendState();
  });
  web.on('did-navigate-in-page', (_e, url, main) => {
    if (!main) return;
    if (isHttp(url)) prefs.set({ lastUrl: url });
    sendState();
    library.maybeTrack(url, 2500); // webs de una sola página que cambian de capítulo sin recargar
  });
  web.on('dom-ready', () => applyCosmetics(web.getURL()));
  web.on('did-finish-load', () => {
    const url = web.getURL();
    setTimeout(applyCosmetics, 2500, url); // elementos que la web añade tarde
    library.maybeTrack(url, 1500);
  });
  web.on('did-fail-load', (_e, code, desc, url, main) => {
    if (main && code !== -3) showStatus(`No se pudo abrir ${hostOf(url) || url} (${desc || code})`, 'Reintentar', () => load(url));
  });
  web.on('render-process-gone', () => showStatus('La página dejó de funcionar.', 'Recargar', () => { hideStatus(); web.reload(); }));
  web.on('enter-html-full-screen', () => setImmersive(true));
  web.on('leave-html-full-screen', () => setImmersive(false));
  web.on('context-menu', (_e, p) => {
    const link = isHttp(p.linkURL) ? p.linkURL : '';
    Menu.buildFromTemplate([
      { label: 'Atrás', enabled: web.navigationHistory.canGoBack(), click: () => goBack() },
      { label: 'Recargar', click: () => web.reload() },
      { type: 'separator' },
      { label: 'Abrir enlace', visible: !!link, click: () => load(link) },
      { label: 'Copiar enlace', visible: !!link, click: () => clipboard.writeText(link) },
      { label: 'Cortar', role: 'cut', visible: p.isEditable },
      { label: 'Copiar', role: 'copy', enabled: !!p.selectionText },
      { label: 'Pegar', role: 'paste', visible: p.isEditable },
    ]).popup({ window: win });
  });
}

function goBack() { if (web.navigationHistory.canGoBack()) { userNavAt = Date.now(); web.navigationHistory.goBack(); } }
function goForward() { if (web.navigationHistory.canGoForward()) { userNavAt = Date.now(); web.navigationHistory.goForward(); } }

function setupSession() {
  const ses = session.fromPartition('persist:web');
  ses.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'fullscreen' || perm === 'clipboard-sanitized-write'));
  ses.setPermissionCheckHandler((_wc, perm) => perm === 'fullscreen' || perm === 'clipboard-sanitized-write');
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: filterRequest(d) }));
}

/** true = petición bloqueada. */
function filterRequest(d) {
  const id = d.webContentsId;
  if (id && id !== web.id) {
    if (authIds.has(id)) return false;
    // Ventana emergente en blanco que ahora revela adónde va: no se carga nada y se decide.
    if (d.resourceType !== 'mainFrame') return true;
    const child = BrowserWindow.getAllWindows().find((w) => w.webContents.id === id);
    if (isSignIn(hostOf(d.url))) {
      authIds.add(id);
      child?.show();
      return false;
    }
    setImmediate(() => { if (child && !child.isDestroyed()) child.destroy(); popupTarget(d.url); });
    return true;
  }
  if (d.resourceType === 'mainFrame') return false; // las navegaciones se deciden en guard()
  const page = web.getURL();
  return shieldsOn(page) && adblock.blocked(d.url, page, d.resourceType);
}

/** Oculta con CSS los elementos que las listas marcan como anuncios en esta página. */
async function applyCosmetics(url) {
  if (web.isDestroyed() || web.getURL() !== url || !isHttp(url) || !shieldsOn(url)) return;
  try {
    const dom = await runInPage(`const c=new Set(),i=new Set(),h=new Set();let n=0;
      for(const e of document.querySelectorAll('[class],[id],a[href]')){if(n++>20000)break;e.classList.forEach((x)=>c.add(x));if(e.id)i.add(e.id);if(e.href&&typeof e.href==='string')h.add(e.href);}
      return {classes:[...c],ids:[...i],hrefs:[...h]};`, 10000);
    const css = adblock.cosmetics(url, dom);
    if (css && web.getURL() === url) await web.insertCSS(css, { cssOrigin: 'user' });
  } catch { /* la página cambió mientras tanto */ }
}

/** Ejecuta código en la página, con las funciones de la extensión a mano, y devuelve su resultado. */
function runInPage(body, timeoutMs) {
  const code = `(async()=>{${commonJs}\ntry{return JSON.stringify({ok:await(async()=>{${body}})()});}catch(e){return JSON.stringify({error:String(e&&e.message||e)});}})()`;
  return new Promise((resolve, reject) => {
    const stop = (e, _url, inPlace, main) => { if (main && !inPlace) done(reject, new Error('la página cambió')); };
    const timer = setTimeout(() => done(reject, new Error('la página tardó demasiado')), timeoutMs);
    const done = (fn, v) => { clearTimeout(timer); web.off('did-start-navigation', stop); fn(v); };
    web.on('did-start-navigation', stop);
    web.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]).then((t) => {
      const r = JSON.parse(t);
      if (r.error !== undefined) done(reject, new Error(r.error));
      else done(resolve, r.ok);
    }).catch((e) => done(reject, e));
  });
}

/** Borra la caché y las cookies que no son de sesión (se conservan las de tu servidor y las webs de lectura). */
async function clean() {
  const ses = web.session;
  const keep = ['olympusxyz.com', 'manhwaweb.com', 'lector-mangas.lat', hostOf(prefs.server())].filter(Boolean);
  await ses.clearCache();
  let kept = 0;
  for (const c of await ses.cookies.get({})) {
    const d = c.domain.replace(/^\./, '');
    if (d.startsWith('zonaolympus.') || keep.some((k) => d === k || d.endsWith(`.${k}`))) { kept++; continue; }
    await ses.cookies.remove(`${c.secure ? 'https' : 'http'}://${d}${c.path}`, c.name).catch(() => {});
  }
  await ses.cookies.flushStore();
  return kept;
}

// ---------------------------------------------------------------- teclado

function shortcuts(e, i) {
  if (i.type !== 'keyDown') return;
  const ctrl = i.control || i.meta;
  const k = i.key.toLowerCase();
  const zoom = (d) => web.setZoomLevel(d === 0 ? 0 : Math.max(-5, Math.min(7, web.getZoomLevel() + d)));
  let hit = true;
  if (k === 'f11') setImmersive(!immersive);
  else if (k === 'escape' && immersive) setImmersive(false);
  else if (panelOpen) hit = false;
  else if (i.alt && k === 'arrowleft') goBack();
  else if (i.alt && k === 'arrowright') goForward();
  else if (k === 'f5' || (ctrl && k === 'r')) { if (ctrl && i.shift) web.reloadIgnoringCache(); else web.reload(); }
  else if (ctrl && k === 'l') { if (immersive) setImmersive(false); win.webContents.focus(); ui('focus-url'); }
  else if (ctrl && (k === '+' || k === '=')) zoom(0.5);
  else if (ctrl && k === '-') zoom(-0.5);
  else if (ctrl && k === '0') zoom(0);
  else hit = false;
  if (hit) e.preventDefault();
}

// ---------------------------------------------------------------- mensajes de la interfaz

function setupIpc() {
  const on = (ch, fn) => ipcMain.handle(ch, (e, arg) => {
    if (e.sender !== win.webContents) throw new Error('Origen no permitido');
    return fn(arg);
  });
  on('ready', () => sendState());
  on('go', (url) => { load(url); web.focus(); });
  on('back', goBack);
  on('forward', goForward);
  on('reload', () => { if (web.isLoadingMainFrame()) web.stop(); else web.reload(); });
  on('home', () => { if (prefs.server()) load(prefs.server()); else openSettings(); });
  on('menu', showMenu);
  on('shield', toggleShield);
  on('status-action', () => statusAction?.());
  on('status-close', hideStatus);
  on('dialog-result', ({ id, result }) => {
    if (dialogWait?.id !== id) return;
    const { resolve } = dialogWait;
    dialogWait = null;
    openPanel(false);
    resolve(result);
  });
  on('settings-save', (s) => {
    const first = !prefs.configured();
    prefs.set({ server: cleanServer(s.server), token: String(s.token).trim(), adblock: !!s.adblock, noRedirects: !!s.noRedirects, extraBlock: String(s.extraBlock).trim() });
    loadBasic();
    openPanel(false);
    sendState();
    if ((first || !web.getURL()) && prefs.server()) load(prefs.server());
  });
  on('settings-close', () => openPanel(false));
  on('settings-test', async (s) => {
    try { return { ok: true, text: `Conectado como ${(await api.call('/ping', undefined, { server: cleanServer(s.server), token: String(s.token).trim() }))?.username || '?'}.` }; }
    catch (e) { return { ok: false, text: `No se pudo conectar: ${e.message}` }; }
  });
  on('lists-update', async () => { await updateLists(true); return adblock.status(); });
  on('clean', async () => `Listo: caché y cookies borradas; se conservaron ${await clean()} cookies de sesión. Recarga la página abierta.`);
  on('update-check', async () => {
    try {
      const v = await updater.check();
      if (!v) return `Tienes la última versión (${app.getVersion()}).`;
      offerUpdate(v);
      return `Versión nueva disponible: ${v}`;
    } catch (e) { return `No se pudo comprobar: ${e.message}`; }
  });
}

async function offerUpdate(v) {
  const r = await ask({ title: 'Actualización disponible', message: `Hay una versión nueva de MangaShelf: ${v} (tienes la ${app.getVersion()}).\n\nSe descarga, la app se cierra y se abre el instalador. No pierdes tus ajustes.`, buttons: ['Actualizar', 'Ahora no'] });
  if (r?.button !== 0) return;
  showStatus('Descargando la actualización…');
  try { await updater.install((p) => showStatus(`Descargando la actualización… ${Math.round(p)} %`)); }
  catch (e) { flash(`No se pudo actualizar: ${e.message}`); }
}

const loadBasic = () => adblock.setBasic(fs.readFileSync(path.join(SHARED, 'blocklist.txt'), 'utf8'), prefs.get('extraBlock'));
const updateLists = (force) => adblock.update(path.join(app.getPath('userData'), 'listas'), (u, o) => net.fetch(u, o), force);

// ---------------------------------------------------------------- arranque

const urlArg = (argv) => argv.slice(1).find(isHttp);

function createWindow() {
  let b = prefs.get('bounds');
  // Si el monitor donde estaba ya no existe, se vuelve al tamaño normal.
  if (b && !screen.getAllDisplays().some(({ workArea: a }) => b.x < a.x + a.width - 80 && b.x + b.width > a.x + 80 && b.y >= a.y - 10 && b.y < a.y + a.height - 80)) b = null;
  win = new BrowserWindow({
    width: 1200, height: 820, ...b, minWidth: 480, minHeight: 400, backgroundColor: '#14151a', title: 'MangaShelf',
    webPreferences: { preload: path.join(__dirname, 'ui', 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  setupWeb();
  library = createLibrary({ web, prefs, api, runInPage, ask, tell, flash, showStatus, hideStatus, isServer, load });
  setupSession();
  setupIpc();
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('before-input-event', shortcuts);
  web.on('before-input-event', shortcuts);
  win.on('resize', layout);
  win.on('enter-full-screen', layout);
  win.on('leave-full-screen', () => { immersive = false; layout(); });
  win.on('app-command', (_e, c) => { if (c === 'browser-backward') goBack(); else if (c === 'browser-forward') goForward(); });
  win.on('close', () => prefs.set({ bounds: win.getNormalBounds() }));
  win.on('closed', () => app.quit());
  layout();
  return win.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    const u = urlArg(argv);
    if (u) load(u);
  });
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    prefs.load();
    loadBasic();
    await createWindow();
    updateLists(false);
    setInterval(() => updateLists(false), 6 * 3600 * 1000);
    const start = urlArg(process.argv) || prefs.get('lastUrl') || prefs.server();
    if (start) load(start);
    else openSettings();
    if (Date.now() - prefs.get('updCheckedAt') > 12 * 3600 * 1000) {
      prefs.set({ updCheckedAt: Date.now() });
      updater.check().then((v) => { if (v) showStatus(`Hay una versión nueva de la app: ${v}`, 'Actualizar', () => { hideStatus(); offerUpdate(v); }); }).catch(() => {});
    }
  });
}
