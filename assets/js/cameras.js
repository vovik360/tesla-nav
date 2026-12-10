/* Камеры контроля скорости: встроенная база (OSM) + подгрузка по маршруту. */
(function () {
  'use strict';
  var TN = window.TN = window.TN || {};
  var U = TN.util;

  function parseLimit(v) {
    if (!v) return 0;
    var s = String(v).trim().toLowerCase();
    var zones = { 'ru:urban': 60, 'ru:rural': 90, 'ru:motorway': 110, 'ru:living_street': 20 };
    if (zones[s]) return zones[s];
    var m = s.match(/(\d+)/);
    return m ? parseInt(m[1], 10) : 0;
  }

  var C = TN.cams = {
    list: [],
    grid: {},
    cell: 0.02,
    bundleBox: null,
    routeCams: [],
    warned: {},
    _fetched: {},

    init: function () {
      var self = this;
      fetch('assets/cameras-msk.json?v=2', { cache: 'force-cache' })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          self.bundleBox = j.bbox || null;
          (j.pts || []).forEach(function (p) {
            self.list.push({ lat: p[0], lon: p[1], limit: p[2] || 0 });
          });
          self._index();
        })
        .catch(function () {});
    },

    _ckey: function (lat, lon) {
      return Math.floor(lat / this.cell) + ',' + Math.floor(lon / this.cell);
    },

    _index: function () {
      var g = {};
      for (var i = 0; i < this.list.length; i++) {
        var p = this.list[i];
        var k = this._ckey(p.lat, p.lon);
        (g[k] || (g[k] = [])).push(i);
      }
      this.grid = g;
    },

    near: function (pos, radius) {
      var r = radius || 1000, out = [];
      var dLat = r / 111000;
      var cos = Math.cos(U.rad(pos.lat)) || 0.2;
      var dLon = r / (111000 * cos);
      var x1 = Math.floor((pos.lon - dLon) / this.cell), x2 = Math.floor((pos.lon + dLon) / this.cell);
      var y1 = Math.floor((pos.lat - dLat) / this.cell), y2 = Math.floor((pos.lat + dLat) / this.cell);
      for (var y = y1; y <= y2; y++) {
        for (var x = x1; x <= x2; x++) {
          var arr = this.grid[y + ',' + x];
          if (!arr) continue;
          for (var i = 0; i < arr.length; i++) {
            var p = this.list[arr[i]];
            var d = U.dist(pos, p);
            if (d <= r) out.push({ idx: arr[i], lat: p.lat, lon: p.lon, limit: p.limit || 0, d: d });
          }
        }
      }
      out.sort(function (a, b) { return a.d - b.d; });
      return out;
    },

    _bounds: function (coords) {
      var minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
      for (var i = 0; i < coords.length; i++) {
        var p = coords[i];
        if (p.lat < minLat) minLat = p.lat;
        if (p.lat > maxLat) maxLat = p.lat;
        if (p.lon < minLon) minLon = p.lon;
        if (p.lon > maxLon) maxLon = p.lon;
      }
      return { minLat: minLat, maxLat: maxLat, minLon: minLon, maxLon: maxLon };
    },

    _outsideBundle: function (b) {
      if (!this.bundleBox) return true;
      var bb = this.bundleBox;
      return b.minLat < bb[0] - 0.05 || b.minLon < bb[1] - 0.05 ||
             b.maxLat > bb[2] + 0.05 || b.maxLon > bb[3] + 0.05;
    },

    /* считает камеры, стоящие на самом маршруте */
    forRoute: function (route, done) {
      var self = this;
      this.routeCams = [];
      this.warned = {};
      var b = this._bounds(route.coords);
      var run = function () {
        self._project(route);
        if (done) done(self.routeCams.length);
      };
      if (this._outsideBundle(b)) this._fetchBox(b).then(run, run);
      else run();
    },

    _project: function (route) {
      var step = Math.max(1, Math.floor(route.coords.length / 400));
      var cand = {}, i, j;
      for (i = 0; i < route.coords.length; i += step) {
        var ns = this.near(route.coords[i], 70);
        for (j = 0; j < ns.length; j++) cand[ns[j].idx] = ns[j];
      }
      var keys = Object.keys(cand);
      var out = [];
      for (i = 0; i < keys.length; i++) {
        var c = cand[keys[i]];
        var pr = U.projectOnLine(route.coords, route.cum, c, 0);
        if (pr && pr.off < 45) {
          out.push({ at: pr.progress, lat: c.lat, lon: c.lon, key: c.idx, limit: c.limit || 0 });
        }
      }
      out.sort(function (a, b) { return a.at - b.at; });
      this.routeCams = out;
    },

    _fetchBox: function (b) {
      var self = this;
      var key = [b.minLat.toFixed(1), b.minLon.toFixed(1), b.maxLat.toFixed(1), b.maxLon.toFixed(1)].join('_');
      if (this._fetched[key]) return Promise.resolve();

      var cache = U.store.get('tn.cams.cache', {}) || {};
      if (cache[key] && Date.now() - cache[key].ts < 7 * 864e5) {
        this._merge(cache[key].pts);
        this._fetched[key] = 1;
        return Promise.resolve();
      }

      var box = b.minLat.toFixed(5) + ',' + b.minLon.toFixed(5) + ',' +
                b.maxLat.toFixed(5) + ',' + b.maxLon.toFixed(5);
      var q = '[out:json][timeout:25];(' +
              'node["highway"="speed_camera"](' + box + ');' +
              'node["enforcement"="maxspeed"](' + box + ');' +
              ');out body;';

      var servers = [
        'https://overpass-api.de/api/interpreter',
        'https://overpass.kumi.systems/api/interpreter',
        'https://overpass.private.coffee/api/interpreter'
      ];
      var chain = Promise.reject(new Error('start'));
      servers.forEach(function (s) {
        chain = chain.catch(function () { return self._post(s, q); });
      });

      return chain.then(function (j) {
        var pts = [];
        (j.elements || []).forEach(function (e) {
          if (e.type === 'node' && e.lat != null && e.lon != null) {
            pts.push([e.lat, e.lon, parseLimit(e.tags && e.tags.maxspeed)]);
          }
        });
        self._merge(pts);
        self._fetched[key] = 1;
        cache[key] = { ts: Date.now(), pts: pts };
        var ks = Object.keys(cache);
        while (ks.length > 6) { delete cache[ks.shift()]; }
        U.store.set('tn.cams.cache', cache);
      }).catch(function () {});
    },

    _post: function (url, q) {
      var ctrl = window.AbortController ? new AbortController() : null;
      var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 12000);
      return fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(q),
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(
        function (j) { clearTimeout(timer); return j; },
        function (e) { clearTimeout(timer); throw e; }
      );
    },

    _merge: function (pts) {
      for (var i = 0; i < pts.length; i++) {
        this.list.push({ lat: pts[i][0], lon: pts[i][1], limit: pts[i][2] || 0 });
      }
      this._index();
    },

    /* ближайшая камера впереди по маршруту */
    next: function (progress, win) {
      var w = win || 800;
      for (var i = 0; i < this.routeCams.length; i++) {
        var c = this.routeCams[i];
        if (c.at > progress + 4 && c.at - progress <= w) return { cam: c, dist: c.at - progress };
      }
      return null;
    }
  };
})();
