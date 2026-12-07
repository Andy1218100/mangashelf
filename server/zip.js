'use strict';
// Lector mínimo de ZIP/CBZ (sin dependencias). Soporta "store" y "deflate".
const fs = require('fs');
const zlib = require('zlib');

const cache = new Map(); // ruta -> { mtime, buf, entries }
const MAX_CACHE = 4;

function parse(buf) {
  const min = Math.max(0, buf.length - 65557);
  let i = buf.length - 22;
  for (; i >= min; i--) if (buf.readUInt32LE(i) === 0x06054b50) break;
  if (i < min) throw new Error('Archivo ZIP/CBZ inválido');
  const count = buf.readUInt16LE(i + 10);
  let off = buf.readUInt32LE(i + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nlen = buf.readUInt16LE(off + 28);
    const elen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nlen);
    if (!name.endsWith('/')) entries.push({ name, method, csize, lho });
    off += 46 + nlen + elen + clen;
  }
  return entries;
}

function open(file) {
  const mtime = fs.statSync(file).mtimeMs;
  const hit = cache.get(file);
  if (hit && hit.mtime === mtime) {
    cache.delete(file);
    cache.set(file, hit);
    return hit;
  }
  const buf = fs.readFileSync(file);
  const item = { mtime, buf, entries: parse(buf) };
  cache.set(file, item);
  while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
  return item;
}

function list(file) {
  return open(file).entries.map((e) => e.name);
}

function read(file, name) {
  const { buf, entries } = open(file);
  const e = entries.find((x) => x.name === name);
  if (!e) return null;
  const nlen = buf.readUInt16LE(e.lho + 26);
  const elen = buf.readUInt16LE(e.lho + 28);
  const start = e.lho + 30 + nlen + elen;
  const data = buf.subarray(start, start + e.csize);
  if (e.method === 0) return data;
  if (e.method === 8) return zlib.inflateRawSync(data);
  throw new Error(`Compresión ZIP no soportada (método ${e.method})`);
}

module.exports = { list, read };
