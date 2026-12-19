'use strict';
// Seguimiento automático: solo en los sitios a los que diste permiso desde el popup.
importScripts('common.js');

const recent = new Map(); // url -> último envío (ms), para no repetir

async function track(tabId, url) {
  if (!/^https?:/.test(url || '')) return;
  const { server, token } = await getConfig();
  if (!server || !token || url.startsWith(server)) return;
  let allowed = false;
  try { allowed = await chrome.permissions.contains({ origins: [originPattern(url)] }); } catch { return; }
  if (!allowed) return;
  if (Date.now() - (recent.get(url) || 0) < 60000) return;
  recent.set(url, Date.now());
  if (recent.size > 300) recent.delete(recent.keys().next().value);
  try {
    // Margen para las webs que pintan los capítulos con JavaScript.
    await new Promise((r) => setTimeout(r, 1500));
    const rule = await apiCall(`/rule?url=${encodeURIComponent(url)}`).catch(() => null);
    const [{ result } = {}] = await chrome.scripting.executeScript({ target: { tabId }, func: detectPage, args: [rule, false] });
    if (!result) return;
    if (/(^|\.)manhwaweb\.com$/.test(new URL(url).hostname)) {
      const [{ result: ch } = {}] = await chrome.scripting.executeScript({ target: { tabId }, func: readManhwawebChapters }).catch(() => [{}]);
      if (Array.isArray(ch) && ch.length) result.chapters = ch;
    }
    const res = await apiCall('/report', result);
    if (res.matched && res.changed?.length) {
      chrome.action.setBadgeBackgroundColor({ tabId, color: '#37b26c' });
      chrome.action.setBadgeText({ tabId, text: result.kind === 'chapter' ? String(Math.floor(result.chapter)) : '✓' });
    } else if (res.matched) {
      chrome.action.setBadgeText({ tabId, text: '' });
    }
  } catch (e) {
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#e5484d' });
    chrome.action.setBadgeText({ tabId, text: '!' });
    console.warn('MangaShelf:', e.message);
  }
}

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === 'complete') track(tabId, tab.url);
});
// Webs de una sola página que cambian de capítulo sin recargar.
chrome.webNavigation.onHistoryStateUpdated.addListener((d) => {
  if (d.frameId === 0) track(d.tabId, d.url);
});
