/* Офлайн-кэш оболочки, фраз и тайлов. */
var VER = 'tn-v23';
var SHELL = [
  './',
  'index.html',
  'assets/app.css',
  'assets/js/core.js',
  'assets/js/map.js',
  'assets/js/routing.js',
  'assets/js/guide.js',
  'assets/js/cameras.js',
  'assets/js/handshake.js',
  'assets/js/app.js',
  'send.html',
  'assets/vendor/leaflet.js',
  'assets/vendor/leaflet-rotate.js',
  'assets/vendor/leaflet.css',
  'assets/icon.svg'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(VER).then(function (c) {
      return Promise.all(SHELL.map(function (u) {
        return c.add(new Request(u, { cache: 'reload' })).catch(function () {});
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k !== VER) return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;

  var url;
  try { url = new URL(req.url); } catch (err) { return; }

  /* Range-запросы (аудио, докачка) не трогаем: 206 в Cache API не кладётся */
  if (req.headers.get('range')) return;

  /* тайлы и фразы — из кэша, с фоновым обновлением */
  var isTile = /(^|\.)maps\.2gis\.com$/.test(url.hostname) || /tile\.openstreetmap\.org$/.test(url.hostname);
  var isPhrase = url.pathname.indexOf('/assets/phrases/') !== -1;

  if (isTile || isPhrase) {
    e.respondWith(
      caches.open(VER + '-rt').then(function (c) {
        return c.match(req).then(function (hit) {
          var net = fetch(req).then(function (res) {
            if (res && res.status === 200) c.put(req, res.clone());
            return res;
          }).catch(function () { return hit; });
          return hit || net;
        });
      })
    );
    return;
  }

  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req, { cache: 'no-store' }).then(function (res) {
        if (res && res.status === 200) {
          var cp = res.clone();
          caches.open(VER).then(function (c) { c.put(req, cp); });
        }
        return res;
      }).catch(function () {
        return caches.match(req).then(function (hit) {
          return hit || caches.match('index.html');
        });
      })
    );
    return;
  }

  if (url.origin === self.location.origin) {
    e.respondWith(
      fetch(req, { cache: 'no-store' }).then(function (res) {
        if (res && res.status === 200) {
          var cp = res.clone();
          caches.open(VER).then(function (c) { c.put(req, cp); });
        }
        return res;
      }).catch(function () {
        return caches.match(req);
      })
    );
  }
});
