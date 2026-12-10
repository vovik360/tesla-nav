/* Маршрутизация (OSRM) и поиск адресов (Photon / Nominatim). */
(function () {
  'use strict';
  var TN = window.TN = window.TN || {};
  var U = TN.util;

  var R = TN.routing = {
    servers: [
      'https://router.project-osrm.org/route/v1/driving/',
      'https://routing.openstreetmap.de/routed-car/route/v1/driving/'
    ],

    build: function (from, to, via) {
      var pts = [from].concat(via || []).concat([to]);
      var path = pts.map(function (p) {
        return p.lon.toFixed(6) + ',' + p.lat.toFixed(6);
      }).join(';');
      var query = '?overview=full&geometries=geojson&steps=true&alternatives=true&annotations=false';

      var chain = Promise.reject(new Error('start'));
      this.servers.forEach(function (srv) {
        chain = chain.catch(function () { return R._get(srv + path + query); });
      });
      return chain.then(function (j) {
        if (!j || j.code !== 'Ok' || !j.routes || !j.routes.length) throw new Error('Маршрут не найден');
        return j.routes.map(R.parse);
      });
    },

    _get: function (url) {
      var ctrl = ('AbortController' in window) ? new AbortController() : null;
      var t = setTimeout(function () { if (ctrl) ctrl.abort(); }, 14000);
      return fetch(url, { signal: ctrl ? ctrl.signal : undefined })
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        })
        .then(function (j) { clearTimeout(t); return j; })
        .catch(function (e) { clearTimeout(t); throw e; });
    },

    parse: function (r) {
      var gc = r.geometry.coordinates;
      var coords = new Array(gc.length);
      for (var i = 0; i < gc.length; i++) coords[i] = { lat: gc[i][1], lon: gc[i][0] };
      var cum = U.cumulative(coords);

      var moves = [], at = 0;
      for (var li = 0; li < r.legs.length; li++) {
        var steps = r.legs[li].steps || [];
        for (var si = 0; si < steps.length; si++) {
          var s = steps[si], man = s.maneuver || {};
          moves.push({
            at: at,
            kind: man.type || 'turn',
            mod: man.modifier || 'straight',
            exit: man.exit || 0,
            name: s.name || '',
            ref: s.ref || '',
            dist: s.distance || 0,
            loc: man.location ? { lat: man.location[1], lon: man.location[0] } : null
          });
          at += s.distance || 0;
        }
      }

      return {
        coords: coords,
        cum: cum,
        moves: moves,
        total: cum[cum.length - 1] || at,
        distance: r.distance,
        duration: r.duration
      };
    }
  };

  /* ══════════════════════ поиск ══════════════════════ */
  var S = TN.search = {
    _cache: {},

    query: function (text, bias) {
      var q = String(text || '').trim();
      if (q.length < 2) return Promise.resolve([]);

      var coords = this._parseCoords(q);
      if (coords) return Promise.resolve([coords]);

      var key = q.toLowerCase();
      if (this._cache[key]) return Promise.resolve(this._cache[key]);

      var self = this;
      return this._photon(q, bias).then(function (list) {
        if (list.length) { self._cache[key] = list; return list; }
        return self._nominatim(q).then(function (l2) {
          self._cache[key] = l2;
          return l2;
        });
      });
    },

    _parseCoords: function (q) {
      var m = q.match(/^\s*(-?\d{1,2}(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:[.,]\d+)?)\s*$/);
      if (!m) return null;
      var lat = parseFloat(m[1].replace(',', '.'));
      var lon = parseFloat(m[2].replace(',', '.'));
      if (!isFinite(lat) || !isFinite(lon)) return null;
      if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
      return {
        lat: lat, lon: lon,
        title: lat.toFixed(5) + ', ' + lon.toFixed(5),
        sub: 'Координаты', icon: '📍'
      };
    },

    _photon: function (q, bias) {
      var url = 'https://photon.komoot.io/api/?q=' + encodeURIComponent(q) + '&limit=10';
      if (bias && isFinite(bias.lat)) {
        url += '&lat=' + bias.lat.toFixed(4) + '&lon=' + bias.lon.toFixed(4);
      }
      return fetch(url).then(function (r) { return r.json(); }).then(function (j) {
        var out = [], seen = {};
        (j.features || []).forEach(function (f) {
          if (!f.geometry || f.geometry.type !== 'Point') return;
          var c = f.geometry.coordinates;
          if (!c || c.length < 2) return;
          var lat = c[1], lon = c[0];
          var k = lat.toFixed(4) + ',' + lon.toFixed(4);
          if (seen[k]) return;
          seen[k] = 1;

          var p = f.properties || {};
          var street = p.street ? p.street + (p.housenumber ? ', ' + p.housenumber : '') : '';
          var title = p.name || street || p.city || p.district || 'Место';
          if (p.name && p.housenumber && !/\d/.test(p.name)) title += ', ' + p.housenumber;

          var nameKey = (p.name || '') + '|' + (p.city || '') + '|' + (p.street || '') + '|' + (p.housenumber || '');
          if (seen[nameKey]) return;
          seen[nameKey] = 1;

          var subParts = [];
          [street, p.city, p.district, p.state].forEach(function (x) {
            if (x && x !== title && subParts.indexOf(x) === -1) subParts.push(x);
          });

          var d = bias ? U.dist(bias, { lat: lat, lon: lon }) : null;

          /* релевантность запросу + близость */
          var ql = q.toLowerCase().trim();
          var nl = String(title).toLowerCase();
          var sl = subParts.join(', ').toLowerCase();
          var score = 0;
          if (nl === ql) score += 120;
          else if (nl.indexOf(ql) === 0) score += 70;
          else if (nl.indexOf(ql) !== -1) score += 45;
          ql.split(/\s+/).forEach(function (tk) {
            if (!tk) return;
            if (nl.indexOf(tk) !== -1) score += 12;
            else if (sl.indexOf(tk) !== -1) score += 4;
          });
          if (d != null) score -= Math.min(40, d / 800);

          out.push({
            lat: lat, lon: lon,
            title: title,
            sub: subParts.join(', '),
            icon: S._icon(p),
            d: d,
            score: score
          });
        });
        out.sort(function (a, b) {
          return (b.score - a.score) || ((a.d || 0) - (b.d || 0));
        });
        return out;
      }).catch(function () { return []; });
    },

    _nominatim: function (q) {
      var url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=10&accept-language=ru&q=' +
                encodeURIComponent(q);
      return fetch(url).then(function (r) { return r.json(); }).then(function (arr) {
        var out = [];
        (arr || []).forEach(function (it) {
          var lat = parseFloat(it.lat), lon = parseFloat(it.lon);
          if (!isFinite(lat) || !isFinite(lon)) return;
          var parts = String(it.display_name || '').split(',').map(function (s) { return s.trim(); });
          var title = it.name || parts[0] || 'Место';
          if (it.address && it.address.house_number && title.indexOf(it.address.house_number) === -1) {
            title += ', ' + it.address.house_number;
          }
          out.push({
            lat: lat, lon: lon,
            title: title,
            sub: parts.slice(1, 4).join(', '),
            icon: '📍'
          });
        });
        return out;
      }).catch(function () { return []; });
    },

    _icon: function (p) {
      var t = (p.osm_value || p.type || '').toLowerCase();
      var k = (p.osm_key || '').toLowerCase();
      if (t === 'house' || t === 'residential' || k === 'building') return '🏠';
      if (k === 'highway' || t === 'street' || t === 'primary' || t === 'secondary') return '🛣';
      if (k === 'amenity' || k === 'shop' || k === 'tourism') return '🏪';
      if (t === 'city' || t === 'town' || t === 'village') return '🏙';
      if (k === 'railway' || k === 'aeroway') return '🚉';
      return '📍';
    },

    reverse: function (pos) {
      var url = 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&accept-language=ru&lat=' +
                pos.lat.toFixed(6) + '&lon=' + pos.lon.toFixed(6);
      return fetch(url).then(function (r) { return r.json(); }).then(function (j) {
        return j && j.display_name ? String(j.display_name).split(',').slice(0, 2).join(',').trim() : '';
      }).catch(function () { return ''; });
    }
  };
})();
