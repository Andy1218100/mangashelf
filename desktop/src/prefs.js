'use strict';
// Ajustes guardados en este equipo. El token se cifra con el almacén del sistema (DPAPI en Windows) si está disponible.
const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage } = require('electron');
const { siteOf, cleanServer } = require('./urls');

const DEFAULTS = { server: '', token: '', adblock: true, noRedirects: true, extraBlock: '', siteOff: [], lastUrl: '', bounds: null, updCheckedAt: 0 };
const file = () => path.join(app.getPath('userData'), 'ajustes.json');
let data = { ...DEFAULTS };

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
    data = { ...DEFAULTS, ...raw };
    if (raw.tokenEnc) {
      try { data.token = safeStorage.decryptString(Buffer.from(raw.tokenEnc, 'base64')); } catch { data.token = ''; }
    }
    delete data.tokenEnc;
  } catch { data = { ...DEFAULTS }; }
}

function set(patch) {
  Object.assign(data, patch);
  const out = { ...data };
  if (data.token && safeStorage.isEncryptionAvailable()) {
    out.tokenEnc = safeStorage.encryptString(data.token).toString('base64');
    delete out.token;
  }
  const tmp = `${file()}.tmp`;
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file());
}

module.exports = {
  load,
  set,
  get: (k) => data[k],
  server: () => cleanServer(data.server),
  configured: () => !!cleanServer(data.server) && !!data.token,
  siteOff: (host) => !!host && data.siteOff.includes(siteOf(host)),
  /** Activa o desactiva el bloqueo en un sitio. Devuelve true si queda desactivado. */
  toggleSite(host) {
    const k = siteOf(host);
    const off = !data.siteOff.includes(k);
    set({ siteOff: off ? [...data.siteOff, k] : data.siteOff.filter((x) => x !== k) });
    return off;
  },
};
