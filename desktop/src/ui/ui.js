'use strict';
/* global ms */
const $ = (id) => document.getElementById(id);
const panel = $('panel');
const urlBox = $('url');

/** Crea un elemento; el texto siempre entra como texto, nunca como HTML. */
function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}

// ---------- barra ----------
for (const [id, ch] of [['back', 'back'], ['forward', 'forward'], ['reload', 'reload'], ['home', 'home'], ['more', 'menu'], ['shield', 'shield'], ['status-action', 'status-action'], ['status-close', 'status-close']]) {
  $(id).addEventListener('click', () => ms.call(ch));
}
$('nav').addEventListener('submit', (e) => {
  e.preventDefault();
  closePanel();
  urlBox.blur();
  ms.call('go', urlBox.value);
});
urlBox.addEventListener('focus', () => urlBox.select());

let current = '';
ms.on('state', (s) => {
  current = s.url;
  if (document.activeElement !== urlBox || !document.hasFocus()) urlBox.value = s.url;
  $('back').disabled = !s.back;
  $('forward').disabled = !s.forward;
  $('reload').textContent = s.loading ? '✕' : '⟳';
  $('reload').title = s.loading ? 'Detener' : 'Recargar (F5)';
  $('bar').className = s.loading ? 'on' : '';
  const sh = $('shield');
  sh.hidden = s.shield === null;
  sh.className = `word ${s.shield ? 'on' : 'off'}`;
  sh.textContent = s.shield ? 'Bloqueo activo' : 'Bloqueo apagado';
  sh.title = s.shield ? 'Desactivar el bloqueo de anuncios en este sitio' : 'Activar el bloqueo de anuncios en este sitio';
});
urlBox.addEventListener('keydown', (e) => { if (e.key === 'Escape') { urlBox.value = current; urlBox.blur(); } });
ms.on('focus-url', () => { urlBox.focus(); urlBox.select(); });

ms.on('status', (s) => {
  $('status').hidden = !s;
  panel.style.bottom = s ? '44px' : '0';
  if (!s) return;
  $('status-text').textContent = s.text;
  $('status-text').title = s.text;
  $('status-action').hidden = !s.action;
  $('status-action').textContent = s.action || '';
});

// ---------- paneles ----------
let cancel = null; // qué hacer si se cierra el panel sin responder
function openPanel(form, onCancel) {
  cancel?.();
  cancel = onCancel;
  panel.replaceChildren(form);
  panel.scrollTop = 0;
  (form.querySelector('[data-first]') || form.querySelector('button.main'))?.focus();
}
function closePanel() {
  const c = cancel;
  cancel = null;
  panel.replaceChildren();
  c?.();
}
function donePanel() { cancel = null; panel.replaceChildren(); }
addEventListener('keydown', (e) => { if (e.key === 'Escape' && cancel && document.activeElement !== urlBox) closePanel(); });

const label = (text, input) => el('label', { className: 'f' }, text, input);
const check = (text, input) => el('label', { className: 'c' }, input, el('span', { textContent: text }));
const checkbox = (on, value = '') => el('input', { type: 'checkbox', checked: on, value });

const FIELDS = {
  text: (f) => { const i = el('input', { value: f.value }); return [label(f.label, i), () => i.value]; },
  number: (f) => { const i = el('input', { type: 'number', min: 0, max: 20000, step: 'any', value: f.value }); return [label(f.label, i), () => i.value]; },
  select: (f) => { const i = el('select', {}, ...f.options.map((o) => el('option', { value: o.value, textContent: o.text }))); return [label(f.label, i), () => i.value]; },
  check: (f) => { const i = checkbox(f.value); return [check(f.label, i), () => i.checked]; },
  checklist: (f) => {
    const boxes = f.options.map((o) => checkbox(true, o.value));
    const all = el('button', { type: 'button', className: 'link', textContent: 'Marcar o desmarcar todas' });
    all.addEventListener('click', () => { const any = boxes.some((b) => b.checked); for (const b of boxes) b.checked = !any; });
    return [el('div', {}, all, el('div', { className: 'list' }, ...f.options.map((o, i) => check(o.text, boxes[i])))), () => boxes.filter((b) => b.checked).map((b) => b.value)];
  },
};

ms.on('dialog', (d) => {
  const form = el('form', {}, el('h1', { textContent: d.title }));
  if (d.message) form.append(el('p', { textContent: d.message }));
  const read = {};
  for (const f of d.fields || []) {
    const [node, get] = FIELDS[f.type](f);
    read[f.id] = get;
    form.append(node);
  }
  const answer = (button) => {
    donePanel();
    ms.call('dialog-result', { id: d.id, result: { button, values: Object.fromEntries(Object.entries(read).map(([k, g]) => [k, g()])) } });
  };
  const row = el('div', { className: 'row' });
  d.buttons.forEach((text, i) => {
    const b = el('button', { type: i ? 'button' : 'submit', className: i ? '' : 'main', textContent: text });
    if (i) b.addEventListener('click', () => answer(i));
    row.append(b);
  });
  form.append(row);
  form.addEventListener('submit', (e) => { e.preventDefault(); answer(0); });
  const first = form.querySelector('input:not([type=checkbox]),select');
  if (first) first.dataset.first = '1';
  openPanel(form, () => ms.call('dialog-result', { id: d.id, result: null }));
});

ms.on('settings', (s) => {
  const server = el('input', { value: s.server, placeholder: 'https://mangashelf.ejemplo.com o http://192.168.1.10:4580', spellcheck: false });
  server.dataset.first = '1';
  const token = el('input', { type: 'password', value: s.token, placeholder: 'mst_…', autocomplete: 'off' });
  const ads = checkbox(s.adblock);
  const redirects = checkbox(s.noRedirects);
  const extra = el('textarea', { value: s.extraBlock, rows: 2, placeholder: 'anuncios.ejemplo.com', spellcheck: false });
  const msg = el('p');
  const values = () => ({ server: server.value, token: token.value, adblock: ads.checked, noRedirects: redirects.checked, extraBlock: extra.value });
  const button = (text, fn, cls = '') => {
    const b = el('button', { type: 'button', className: cls, textContent: text });
    b.addEventListener('click', async () => { b.disabled = true; try { await fn(); } finally { b.disabled = false; } });
    return b;
  };
  const tool = (text, action, wait, ch) => {
    const p = el('p', { textContent: text });
    return [el('hr'), p, button(action, async () => { p.textContent = wait; p.textContent = await ms.call(ch); })];
  };
  const form = el('form', {},
    el('h1', { textContent: 'Ajustes de MangaShelf' }),
    label('Dirección del servidor (la misma que usas en el navegador)', server),
    label('Token (el mismo de la extensión: MangaShelf → Mi cuenta → Extensión del navegador)', token),
    check('Bloquear anuncios (listas de EasyList y uBlock Origin)', ads),
    check('Bloquear ventanas emergentes y redirecciones que no empiezas tú', redirects),
    el('br'),
    label('Dominios extra a bloquear (separados por espacios)', extra),
    el('div', { className: 'row' },
      el('button', { type: 'submit', className: 'main', textContent: 'Guardar' }),
      button('Probar conexión', async () => {
        msg.className = '';
        msg.textContent = 'Conectando…';
        const r = await ms.call('settings-test', values());
        msg.className = r.ok ? 'ok' : 'bad';
        msg.textContent = r.text;
      }),
      button('Cancelar', closePanel)),
    el('br'), msg,
    ...tool(s.lists, 'Actualizar listas de bloqueo', 'Actualizando listas…', 'lists-update'),
    ...tool('Si una web se ve vieja o falla tras una actualización: borra la caché y las cookies que no son de sesión. No cierra tu sesión en MangaShelf, Olympus, ManhwaWeb ni Lector Manga.', 'Borrar caché y cookies no necesarias', 'Limpiando…', 'clean'),
    ...tool(`Versión de la app: ${s.version}`, 'Buscar actualizaciones', 'Buscando…', 'update-check'));
  form.addEventListener('submit', (e) => { e.preventDefault(); const v = values(); donePanel(); ms.call('settings-save', v); });
  openPanel(form, () => ms.call('settings-close'));
});

ms.call('ready');
