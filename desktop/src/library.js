'use strict';
// Seguimiento de capítulos, alta de series e importaciones. Mismo comportamiento que la app de Android.
const { isHttp, hostOf, isManhwaweb, listFunctions } = require('./urls');

const BATCH = 8;

module.exports = function createLibrary({ web, prefs, api, runInPage, ask, tell, flash, showStatus, hideStatus, isServer, load }) {
  const recent = new Map(); // url -> último envío (ms), para no repetir
  let working = false;

  // ---------------------------------------------------------------- seguimiento

  function maybeTrack(url, delay) {
    if (!prefs.configured() || !isHttp(url) || isServer(url) || working) return;
    if (Date.now() - (recent.get(url) || 0) < 60000) return;
    recent.set(url, Date.now());
    if (recent.size > 300) recent.delete(recent.keys().next().value);
    schedule(url, 0, delay);
  }

  function schedule(url, tries, delay) {
    setTimeout(() => {
      if (web.isDestroyed()) return;
      if (web.getURL() !== url) { recent.delete(url); return; } // ya cambiaste de página
      if (web.isLoading() && tries < 10) schedule(url, tries + 1, 1000);
      else track(url);
    }, delay);
  }

  async function track(url) {
    const rule = await api.call(`/rule?url=${encodeURIComponent(url)}`).catch(() => null);
    let d;
    try {
      if (web.getURL() !== url) return;
      d = await runInPage(`return detectPage(${JSON.stringify(rule)},false);`, 15000);
      if (d && isManhwaweb(hostOf(url))) {
        const ch = await runInPage('return readManhwawebChapters();', 20000).catch(() => null);
        if (Array.isArray(ch) && ch.length) d.chapters = ch;
      }
    } catch { return; }
    if (!d || (d.kind !== 'chapter' && d.kind !== 'series')) return;
    try {
      const res = await api.call('/report', d);
      if (!working && web.getURL() === url) afterReport(d, res);
    } catch (e) {
      recent.delete(url);
      if (!working) showStatus(`MangaShelf: ${e.message}`, null, null, 6000);
    }
  }

  function afterReport(d, res) {
    if (!res?.matched) {
      // Una página cualquiera (un buscador, una portada…) no se ofrece: solo capítulos o fichas con capítulos.
      if (d.kind === 'chapter' || d.latest !== null) showStatus('Esta página no está en tu biblioteca', 'Añadir', () => offerAdd(d));
      return;
    }
    const t = res.matched.title;
    const changed = res.changed || [];
    if (changed.includes('read') && d.chapter !== null) showStatus(`✓ «${t}»: leído hasta el cap. ${d.chapter}`, null, null, 4000);
    else if (changed.includes('latest')) showStatus(`«${t}»: último capítulo ${d.latest ?? d.chapter}`, null, null, 4000);
  }

  // ---------------------------------------------------------------- añadir

  async function offerAdd(d) {
    hideStatus();
    try {
      const list = await api.call('/series');
      if (d.kind === 'series') await addSeries(d, list);
      else await assignChapter(d, list);
    } catch (e) { flash(`MangaShelf: ${e.message}`); }
  }

  async function addSeries(d, list) {
    const r = await ask({
      title: 'Añadir a MangaShelf',
      fields: [
        { id: 'title', type: 'text', label: 'Título', value: d.title || '' },
        { id: 'target', type: 'select', label: 'Añadir como', options: [{ value: '', text: 'Serie nueva' }, ...list.map((s) => ({ value: s.id, text: `Otra web de: ${s.title}` }))] },
        { id: 'read', type: 'number', label: 'Vas en el capítulo (opcional)', value: '' },
      ],
      buttons: ['Añadir', 'Cancelar'],
    });
    if (r?.button !== 0) return;
    const body = { url: d.url, title: r.values.title.trim() };
    if (d.cover) body.cover = d.cover;
    if (d.latest !== null) body.latest = d.latest;
    if (d.latestUrl) body.latestUrl = d.latestUrl;
    if (r.values.target) body.seriesId = r.values.target;
    if (r.values.read !== '') body.read = Number(r.values.read);
    await api.call('/add', body);
    flash('Añadida a MangaShelf');
  }

  /** Capítulo de una serie desconocida: se asigna a una serie que ya tenga enlaces de esta web. */
  async function assignChapter(d, list) {
    const host = hostOf(d.url).replace(/^www\./, '');
    const mine = list.filter((s) => s.hosts.includes(host));
    if (!mine.length) {
      await tell('No sé a qué serie pertenece', `Ninguna serie de tu biblioteca tiene un enlace de ${host}. Abre la página de la serie en esta web y añádela desde ahí.`);
      return;
    }
    const r = await ask({
      title: `Voy en el capítulo ${d.chapter}`,
      fields: [{ id: 'series', type: 'select', label: 'Serie', options: mine.map((s) => ({ value: s.id, text: s.title })) }],
      buttons: ['Guardar', 'Cancelar'],
    });
    if (r?.button !== 0) return;
    await api.call('/assign', { seriesId: r.values.series, url: d.url, kind: 'chapter', chapter: d.chapter });
    flash('Guardado. Se recordará esta ruta.');
  }

  // ---------------------------------------------------------------- varias series e importaciones

  /** Un solo trabajo largo a la vez, con los errores a la vista. */
  async function job(title, fn) {
    if (!prefs.configured()) { flash('Configura el servidor y el token en Ajustes'); return; }
    if (working) { flash('Ya hay una importación en marcha.'); return; }
    working = true;
    try { await fn(); } catch (e) { hideStatus(); await tell(title, `No se pudo completar: ${e.message}.`); } finally { working = false; }
  }

  async function finish(totals, verb) {
    hideStatus();
    const { created, skipped, failed } = totals;
    const lines = failed.slice(0, 5).map((x) => `• ${x}`);
    if (failed.length > 5) lines.push(`… y ${failed.length - 5} más`);
    await tell('Listo', [`${created} ${verb}, ${skipped} ya estaban${failed.length ? `, ${failed.length} con error` : ''}.`, ...lines].join('\n'));
  }

  async function send(path, items, totals) {
    try {
      const r = await api.call(path, { items });
      totals.created += r.created || 0;
      totals.skipped += r.skipped || 0;
      for (const f of r.failed || []) totals.failed.push(`${f.title}: ${f.error}`);
    } catch (e) { totals.failed.push(`${items.length} series: ${e.message}`); }
  }

  /** De 8 en 8: cada serie se lee desde la propia página, con pausa entre una y otra. */
  async function readAndSend(entries, readFn, readOf, verb) {
    const totals = { created: 0, skipped: 0, failed: [] };
    for (let i = 0; i < entries.length; i += BATCH) {
      showStatus(`Leyendo series… ${i} de ${entries.length}. No cambies de página.`);
      const part = entries.slice(i, i + BATCH);
      let results;
      try { results = await runInPage(`return ${readFn}(${JSON.stringify(part.map((x) => x.slug))});`, 120000); }
      catch (e) { totals.failed.push(`${entries.length - i} series sin leer: ${e.message}`); break; }
      const items = [];
      for (const r of results) {
        const src = part.find((x) => x.slug === r.slug);
        if (r.error) { totals.failed.push(`${src?.title || r.slug}: ${r.error}`); continue; }
        const item = { url: r.url, title: r.title || src?.title };
        const cover = r.cover || src?.cover;
        if (cover) item.cover = cover;
        if (r.latest !== null) item.latest = r.latest;
        if (r.latestUrl) item.latestUrl = r.latestUrl;
        const read = readOf(r, src);
        if (read !== null && read !== undefined) item.read = read;
        items.push(item);
      }
      if (items.length) await send('/bulk', items, totals);
    }
    await finish(totals, verb);
  }

  const addFromList = () => job('Añadir varias series', async () => {
    const fn = listFunctions(hostOf(web.getURL()));
    if (!fn) { flash('Abre el catálogo de Lector Manga u Olympus y vuelve a probar.'); return; }
    const found = await runInPage(`return ${fn.scan}();`, 15000);
    if (!found?.length) { flash('No encontré series en esta página. Abre el catálogo, una lista o el inicio.'); return; }
    const r = await ask({
      title: `${found.length} series en esta página`,
      fields: [
        { id: 'atDay', type: 'check', label: 'Dejarlas al día (sin pendientes)', value: true },
        { id: 'slugs', type: 'checklist', options: found.map((s) => ({ value: s.slug, text: s.title })) },
      ],
      buttons: ['Añadir', 'Cancelar'],
    });
    if (r?.button !== 0 || !r.values.slugs.length) return;
    const chosen = new Set(r.values.slugs);
    await readAndSend(found.filter((s) => chosen.has(s.slug)), fn.read, (x) => (r.values.atDay ? x.latest : null), 'añadidas');
  });

  const importManhwaweb = () => job('Importar de ManhwaWeb', async () => {
    if (!isManhwaweb(hostOf(web.getURL()))) { load('https://manhwaweb.com'); return; }
    showStatus('Leyendo tus listas de ManhwaWeb…');
    const r = await runInPage('return readManhwawebLibrary();', 180000);
    if (r.error) {
      hideStatus();
      await tell('Importar de ManhwaWeb', `${r.error}\n\nSi tu cuenta entra con Google y Google no te deja iniciar sesión en esta app, importa la biblioteca con la extensión desde Chrome, Edge o Brave.`);
      return;
    }
    if (!r.items.length) { flash('Tu biblioteca de ManhwaWeb está vacía.'); return; }
    const totals = { created: 0, skipped: 0, failed: [] };
    for (let i = 0; i < r.items.length; i += 100) {
      showStatus(`Enviando a MangaShelf… ${Math.min(i + 100, r.items.length)} de ${r.items.length}`);
      await send('/import', r.items.slice(i, i + 100), totals);
    }
    await finish(totals, 'importadas');
  });

  const importOlympus = () => job('Importar de Olympus', async () => {
    showStatus('Leyendo tu biblioteca de Olympus…');
    const r = await runInPage('return readOlympusLibrary();', 120000);
    if (r.error) { hideStatus(); await tell('Importar de Olympus', r.error); return; }
    if (!r.items.length) { flash('No hay series en tus favoritos ni en tu historial.'); return; }
    await readAndSend(r.items, 'readOlympusSeries', (_x, src) => src?.read, 'importadas');
  });

  return { maybeTrack, addFromList, importManhwaweb, importOlympus, busy: () => working };
};
