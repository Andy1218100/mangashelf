'use strict';
// Peticiones HTTP salientes: User-Agent propio, limitación por host y reintentos.
const UA = 'MangaShelf/0.1 (self-hosted reader)';

// Separación mínima entre peticiones por host (ms). MangaDex pide ~5 req/s como máximo.
const MIN_GAP = {
  'api.mangadex.org': 250,
  'api.mangaupdates.com': 1000,
};
const chains = new Map();

async function throttle(host) {
  const gap = MIN_GAP[host] || 0;
  if (!gap) return;
  const prev = chains.get(host) || Promise.resolve();
  let release;
  const mine = new Promise((r) => (release = r));
  chains.set(host, prev.then(() => mine));
  await prev;
  setTimeout(release, gap);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function request(url, opts = {}, attempt = 0) {
  const u = new URL(url);
  await throttle(u.hostname);
  let res;
  try {
    res = await fetch(url, {
      ...opts,
      headers: { 'User-Agent': UA, Accept: '*/*', ...(opts.headers || {}) },
      signal: AbortSignal.timeout(opts.timeout || 25000),
    });
  } catch (err) {
    if (attempt < 2) {
      await sleep(1000 * (attempt + 1));
      return request(url, opts, attempt + 1);
    }
    // fetch() solo dice «fetch failed»; la causa real (DNS, certificados, conexión rechazada…) va en err.cause.
    const c = err.cause;
    const why = c ? `${c.code || c.name || ''} ${c.message || ''}`.trim() : '';
    const hint = /CERT|ISSUER|SELF_SIGNED/.test(why) ? ' (faltan certificados raíz: instala ca-certificates)'
      : /ENOTFOUND|EAI_AGAIN/.test(why) ? ' (no se resuelve el nombre: revisa el DNS)' : '';
    throw new Error(`Error de red con ${u.hostname}: ${err.message}${why ? ` — ${why}` : ''}${hint}`);
  }
  if ((res.status === 429 || res.status >= 500) && attempt < 3) {
    const ra = Number(res.headers.get('retry-after'));
    await sleep(ra > 0 ? Math.min(ra, 30) * 1000 : 1500 * (attempt + 1));
    return request(url, opts, attempt + 1);
  }
  return res;
}

async function fetchJson(url, opts = {}) {
  const init = { ...opts };
  if (opts.json !== undefined) {
    init.method = init.method || 'POST';
    init.body = JSON.stringify(opts.json);
    init.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    delete init.json;
  }
  const res = await request(url, init);
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`Respuesta no JSON de ${new URL(url).hostname} (HTTP ${res.status})`);
  }
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error(`${new URL(url).hostname}: credenciales rechazadas (HTTP ${res.status})`), { status: 502 });
  }
  if (!res.ok) {
    const msg = data?.errors?.[0]?.detail || data?.reason || data?.message || `HTTP ${res.status}`;
    throw new Error(`${new URL(url).hostname}: ${msg}`);
  }
  return data;
}

async function fetchBuffer(url, opts = {}) {
  const res = await request(url, opts);
  if (!res.ok) throw new Error(`HTTP ${res.status} al descargar ${new URL(url).hostname}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return { buf, type: res.headers.get('content-type') || 'application/octet-stream' };
}

async function fetchText(url, opts = {}) {
  const res = await request(url, opts);
  const text = await res.text();
  if (res.status === 401 || res.status === 403) throw Object.assign(new Error(`${new URL(url).hostname}: credenciales rechazadas (HTTP ${res.status})`), { status: 502 });
  if (!res.ok) throw new Error(`${new URL(url).hostname}: HTTP ${res.status}`);
  return text;
}

// Construye query strings con soporte de arrays estilo MangaDex (clave[]=a&clave[]=b).
function qs(params) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach((x) => sp.append(k, x));
    else sp.append(k, String(v));
  }
  return sp.toString();
}

module.exports = { fetchJson, fetchBuffer, fetchText, qs, UA };
