'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const CALLS = ['ready', 'go', 'back', 'forward', 'reload', 'home', 'menu', 'shield', 'status-action', 'status-close', 'dialog-result',
  'settings-save', 'settings-close', 'settings-test', 'lists-update', 'clean', 'update-check'];
const EVENTS = ['state', 'status', 'dialog', 'settings', 'focus-url'];

contextBridge.exposeInMainWorld('ms', {
  call: (ch, arg) => (CALLS.includes(ch) ? ipcRenderer.invoke(ch, arg) : Promise.reject(new Error(ch))),
  on: (ch, fn) => { if (EVENTS.includes(ch)) ipcRenderer.on(ch, (_e, d) => fn(d)); },
});
