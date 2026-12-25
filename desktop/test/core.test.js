'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const u = require('../src/urls');
const ad = require('../src/adblock');

test('normalize: direcciones, IP locales y búsquedas', () => {
  assert.equal(u.normalize('manhwaweb.com'), 'https://manhwaweb.com');
  assert.equal(u.normalize('192.168.1.10:4580'), 'http://192.168.1.10:4580');
  assert.equal(u.normalize('localhost:4580/x'), 'http://localhost:4580/x');
  assert.equal(u.normalize('solo leveling'), 'https://duckduckgo.com/?q=solo%20leveling');
  assert.equal(u.normalize('javascript:alert(1)').startsWith('https://duckduckgo.com/'), true);
});

test('cleanServer: se queda solo con el origen', () => {
  assert.equal(u.cleanServer('ejemplo.com/'), 'https://ejemplo.com');
  assert.equal(u.cleanServer('https://ejemplo.com/#/biblioteca'), 'https://ejemplo.com');
  assert.equal(u.cleanServer(' http://192.168.1.10:4580/index.html?x=1 '), 'http://192.168.1.10:4580');
  assert.equal(u.cleanServer(''), '');
});

test('sameSite: Olympus cambia de dominio y cuenta como uno', () => {
  assert.ok(u.sameSite('https://olympusxyz.com/a', 'https://zonaolympus.milkchoco.online/b'));
  assert.ok(u.sameSite('https://a.x.com', 'https://x.com'));
  assert.ok(!u.sameSite('https://a.co.uk', 'https://b.co.uk'));
  assert.ok(!u.sameSite('http://10.0.0.1', 'http://9.0.0.1'));
});

test('bloqueo: lista básica, listas completas, popups y CSS', () => {
  ad.setBasic('# nota\nads.example', 'https://extra.example/x');
  assert.ok(ad.blocked('https://a.ads.example/x.js', 'https://web.com', 'script'));
  assert.ok(ad.blocked('https://extra.example/', 'https://web.com', 'image'));
  assert.ok(!ad.blocked('https://web.com/a.png', 'https://web.com', 'image'));
  ad.build(['||tracker.test^$third-party\n||pop.test^$popup,third-party\n||ok.test/ad.js$script\n##.banner-ad\nweb.com##.caja']);
  assert.ok(ad.blocked('https://tracker.test/a', 'https://web.com', 'xhr'));
  assert.ok(!ad.blocked('https://pop.test/a.png', 'https://web.com', 'image'));
  assert.ok(ad.blockedPopup('https://pop.test/a', 'https://web.com'));
  assert.ok(!ad.blockedPopup('https://ok.test/', 'https://web.com'));
  const css = ad.cosmetics('https://web.com/', { classes: ['banner-ad'], ids: [], hrefs: [] });
  assert.match(css, /\.banner-ad/);
  assert.match(css, /\.caja/);
});
