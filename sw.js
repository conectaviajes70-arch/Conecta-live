/**
 * Conecta – Service Worker (con soporte para notificaciones de viaje)
 */
'use strict';

const VERSION = 'v1.5.0';
const PREFIX = 'conecta-';
const STATIC_CACHE = PREFIX + 'static-' + VERSION;
const PAGES_CACHE = PREFIX + 'pages-' + VERSION;
const API_CACHE = PREFIX + 'api-' + VERSION;
const NAV_TIMEOUT_MS = 4000;
const API_CACHE_MAX = 40;

const SCOPE = self.registration.scope;
const abs = (ruta) => new URL(ruta, SCOPE).href;

const PRECACHE_STATIC = [
  'manifest.json',
  'css/conecta.css',
  'js/core.js',
  'js/api.js',
  'js/conductor.js',
  'js/pasajero.js',
  'js/tablet.js',
  'assets/logo.png',
  'assets/icon-192.png',
  'assets/icon-512.png',
  'assets/icon-maskable-512.png',
  'assets/apple-touch-icon.png'
].map(abs);

const PRECACHE_PAGES = [
  './',
  'index.html',
  'conductor/',
  'conductor/index.html',
  'pasajero/',
  'pasajero/index.html',
  'tablet/',
  'tablet/index.html'
].map(abs);

function esApi(url) {
  const h = url.hostname;
  return h === '://google.com' || h === '://googleusercontent.com' || h.endsWith('.googleusercontent.com');
}

function claveApi(url) {
  const u = new URL(url.href);
  u.searchParams.delete('_t');
  return new Request(u.href);
}

function clavePagina(url) {
  const u = new URL(url.href);
  u.search = '';
  u.hash = '';
  return new Request(u.href);
}

async function precargar(nombreCache, urls) {
  const cache = await caches.open(nombreCache);
  await Promise.allSettled(urls.map(async (u) => {
    const res = await fetch(new Request(u, { cache: 'reload' }));
    if (res && res.ok) await cache.put(u, res);
  }));
}

async function recortar(nombreCache, max) {
  const cache = await caches.open(nombreCache);
  const claves = await cache.keys();
  for (let i = 0; i < claves.length - max; i++) await cache.delete(claves[i]);
}

function respuestaOffline() {
  return new Response(JSON.stringify({ ok: false, code: 'SIN_CONEXION', error: 'Sin conexión con el servidor.' }), {
    status: 503,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([precargar(STATIC_CACHE, PRECACHE_STATIC), precargar(PAGES_CACHE, PRECACHE_PAGES)])
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  const vigentes = [STATIC_CACHE, PAGES_CACHE, API_CACHE];
  event.waitUntil(
    caches.keys()
      .then((nombres) => Promise.all(
        nombres.filter((n) => n.startsWith(PREFIX) && !vigentes.includes(n)).map((n) => caches.delete(n))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

/* Al tocar la notificación emergente de un viaje, trae al frente la pantalla del conductor */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const destino = (event.notification.data && event.notification.data.url) || abs('conductor/');
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((ventanas) => {
      for (let i = 0; i < ventanas.length; i++) {
        const w = ventanas[i];
        if (w.url.indexOf('/conductor') >= 0 && 'focus' in w) {
          return w.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(destino);
    })
  );
});

async function apiNetworkFirst(request, url) {
  const cache = await caches.open(API_CACHE);
  const clave = claveApi(url);
  try {
    const res = await fetch(request);
    if (res && res.ok) {
      await cache.put(clave, res.clone());
      recortar(API_CACHE, API_CACHE_MAX);
    }
    return res;
  } catch (err) {
    const guardada = await cache.match(clave);
    if (guardada) {
      const headers = new Headers(guardada.headers);
      headers.set('X-Conecta-Cache', 'hit');
      return new Response(await guardada.blob(), { status: guardada.status, statusText: guardada.statusText, headers });
    }
    return respuestaOffline();
  }
}

async function assetCacheFirst(request, event) {
  const cache = await caches.open(STATIC_CACHE);
  const guardada = await cache.match(request);
  const red = fetch(request).then((res) => {
    if (res && res.ok) cache.put(request, res.clone());
    return res;
  }).catch(() => null);

  if (guardada) {
    event.waitUntil(red);
    return guardada;
  }
  const res = await red;
  return res || new Response('', { status: 504, statusText: 'Sin conexión' });
}

async function paginaNetworkFirst(request, url) {
  const cache = await caches.open(PAGES_CACHE);
  const clave = clavePagina(url);
  const red = fetch(request).then((res) => {
    if (res && res.ok) cache.put(clave, res.clone());
    return res;
  });
  const limite = new Promise((_, rechazar) => setTimeout(() => rechazar(new Error('timeout')), NAV_TIMEOUT_MS));
  try {
    return await Promise.race([red, limite]);
  } catch (err) {
    const guardada = await cache.match(clave);
    if (guardada) {
      red.catch(() => null);
      return guardada;
    }
    try {
      return await red;
    } catch (e2) {
      return (await cache.match(abs('index.html'))) || (await cache.match(abs('./'))) ||
        new Response('Sin conexión', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  if (esApi(url)) {
    event.respondWith(apiNetworkFirst(request, url));
    return;
  }

  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(paginaNetworkFirst(request, url));
    return;
  }

  event.respondWith(assetCacheFirst(request, event));
});

