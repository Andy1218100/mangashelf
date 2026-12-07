'use strict';
const $ = (s) => document.querySelector(s);
const show = (text, ok) => { $('#msg').className = ok ? 'ok' : 'err'; $('#msg').textContent = text; };

getConfig().then(({ server, token }) => { $('#server').value = server; $('#token').value = token; });

$('#f').onsubmit = async (e) => {
  e.preventDefault();
  let server;
  try {
    const u = new URL($('#server').value.trim());
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error();
    server = u.origin;
  } catch { return show('Dirección no válida', false); }
  // Permiso para hablar con tu servidor (se pide al guardar porque necesita un clic).
  const granted = await chrome.permissions.request({ origins: [originPattern(server)] });
  if (!granted) return show('Sin permiso para conectar con el servidor no puede funcionar.', false);
  await chrome.storage.local.set({ server, token: $('#token').value.trim() });
  try {
    const r = await apiCall('/ping');
    show(`Conectado como ${r.username}.`, true);
  } catch (err) { show(`Guardado, pero la prueba falló: ${err.message}`, false); }
};
