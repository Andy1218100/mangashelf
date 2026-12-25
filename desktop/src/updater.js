'use strict';
// Actualizaciones desde la release pública «desktop-latest» de GitHub. Siempre se pregunta antes de descargar.
const { app } = require('electron');

let up = null;
function updater() {
  if (!app.isPackaged) throw new Error('solo funciona en la app instalada');
  if (!up) {
    up = require('electron-updater').autoUpdater;
    up.autoDownload = false;
    up.autoInstallOnAppQuit = false;
    up.disableDifferentialDownload = true; // la release solo conserva la última versión
    up.logger = null;
    up.on('error', () => { /* el error llega por la promesa */ });
  }
  return up;
}

/** Devuelve la versión nueva, o null si ya tienes la última. */
async function check() {
  const u = updater();
  try {
    const r = await u.checkForUpdates();
    return r?.isUpdateAvailable ? r.updateInfo.version : null;
  } catch (e) {
    if (/404/.test(e.message)) throw new Error('no hay ninguna versión publicada en GitHub');
    throw new Error(e.message.split('\n')[0]);
  }
}

async function install(onProgress) {
  const u = updater();
  const cb = (p) => onProgress(p.percent);
  u.on('download-progress', cb);
  try { await u.downloadUpdate(); } finally { u.off('download-progress', cb); }
  u.quitAndInstall();
}

module.exports = { check, install };
