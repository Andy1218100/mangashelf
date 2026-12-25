'use strict';
// Copia lo que la app comparte con el resto del repositorio: la detección de la extensión y la lista básica de Android.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const out = path.join(__dirname, '..', 'shared');
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(path.join(root, 'extension', 'common.js'), path.join(out, 'detect.js'));
fs.copyFileSync(path.join(root, 'android', 'app', 'src', 'main', 'assets', 'blocklist.txt'), path.join(out, 'blocklist.txt'));
