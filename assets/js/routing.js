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
    _nomLast: 0,

    query: function (text, bias) {
      var q = String(text || '').trim();
      if (q.length < 2) return Promise.resolve([]);

      var coords = this._parseCoords(q);
      if (coords) return Promise.resolve([coords]);

      var key = this._norm(q);
      if (this._cache[key]) return Promise.resolve(this._cache[key]);

      var self = this;
      var variants = this._variants(q);
      var addressLike = /\d/.test(q);
      var landmark = this._isLandmark(q);
      var landmarkQuery = '';
      if (landmark) {
        var ls = this._stripStop(this._norm(q));
        landmarkQuery = this._alias(ls) || this._forms(ls)[0] || ls;
      }
      var photonQueries = variants.slice(0, 3);

      function tryPhoton(i) {
        if (i >= photonQueries.length) {
          return Promise.resolve({ list: [], variant: photonQueries[photonQueries.length - 1] || q });
        }
        return self._photon(photonQueries[i], bias).then(function (list) {
          if (list === null) return { list: [], variant: photonQueries[i], failed: true };
          if (list.length) return { list: list, variant: photonQueries[i] };
          return tryPhoton(i + 1);
        });
      }

      return tryPhoton(0).then(function (ph) {
        var phot = ph.list || [];

        function finish(list, extraQuery) {
          phot = list || [];
          var nums = addressLike ? (q.match(/\d+/g) || []) : [];
          var photHasNumber = nums.length > 0 && phot.some(function (r) {
            var text = (r.title || '') + ' ' + (r.sub || '');
            return nums.every(function (n) { return text.indexOf(n) !== -1; });
          });
          var needNom = !phot.length || (addressLike && !photHasNumber) || landmark;
          var rankQueries = [q, ph.variant].concat(variants);
          if (extraQuery && rankQueries.indexOf(extraQuery) === -1) rankQueries.push(extraQuery);

          if (!needNom) {
            var ranked = self._rank(phot, rankQueries, bias);
            self._store(key, ranked);
            return ranked;
          }

          var nomQueries = [];
          function addNom(s) {
            s = String(s || '').trim();
            if (s.length >= 2 && nomQueries.indexOf(s) === -1) nomQueries.push(s);
          }
          if (landmark) addNom(landmarkQuery);
          if (ph.failed) {
            addNom(variants[1] || variants[0]);
            addNom(variants[0]);
          } else {
            addNom(ph.variant || q);
            addNom(variants[1] || variants[0]);
            addNom(variants[0]);
          }
          if (addressLike) addNom(self._expand(self._norm(q)));
          nomQueries = nomQueries.slice(0, 2);

          function tryNom(i) {
            if (i >= nomQueries.length) return Promise.resolve([]);
            return self._nominatim(nomQueries[i], bias).then(function (list) {
              if (list === null) return [];
              if (list.length) return list;
              return tryNom(i + 1);
            });
          }

          return tryNom(0).then(function (nom) {
            var merged = self._merge(phot, nom || []);
            var ranked = self._rank(merged, rankQueries.concat(nomQueries), bias);
            self._store(key, ranked);
            return ranked;
          });
        }

        var typoQ = self._typoForms(self._norm(q))[0] || '';
        var qStrip = self._stripStop(self._norm(q));
        var strongPrimary = !!qStrip && phot.some(function (r) {
          return self._sameStems(self._norm(r.title), qStrip);
        });
        if (phot.length && !strongPrimary && typoQ && typoQ !== ph.variant) {
          return self._photon(typoQ, bias).then(function (extra) {
            return finish(self._merge(phot, extra || []), typoQ);
          });
        }
        return finish(phot, '');
      });
    },

    _store: function (key, list) {
      this._cache[key] = list;
      var ks = Object.keys(this._cache);
      while (ks.length > 200) { delete this._cache[ks.shift()]; }
    },

    _norm: function (s) {
      return String(s || '')
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/\bstreet\b/g, 'ulitsa')
        .replace(/\bavenue\b/g, 'prospekt')
        .replace(/\bsquare\b/g, 'ploshchad')
        .replace(/\blane\b/g, 'pereulok')
        .replace(/\bembankment\b/g, 'naberezhnaya')
        .replace(/\btheatre\b/g, 'teatr')
        .replace(/\btheater\b/g, 'teatr')
        .replace(/[“”"«»'`.,;:!?()[\]{}]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    },

    _stripStop: function (s) {
      var prev;
      do {
        prev = s;
        s = s.replace(/^(?:рядом с|возле|около|напротив|у|в|на|под|за|перед|к|до|от|из|по|м|метро)\s+/i, '').trim();
      } while (s !== prev);
      return s;
    },

    _noHouse: function (s) {
      return s.replace(/\s+(?:д\.?|дом|кв\.?|квартира)?\s*\d+[а-я]?(?:\s*(?:корп\.?|к|стр\.?|с)\s*\d+[а-я]?)?\s*$/i, '').trim();
    },

    _expand: function (s) {
      var map = {
        'ул': 'улица', 'улица': 'улица',
        'пр': 'проспект', 'пр-т': 'проспект', 'проспект': 'проспект',
        'пер': 'переулок', 'переулок': 'переулок',
        'б-р': 'бульвар', 'бульвар': 'бульвар',
        'ш': 'шоссе', 'шоссе': 'шоссе',
        'наб': 'набережная', 'набережная': 'набережная',
        'пл': 'площадь', 'площадь': 'площадь',
        'проезд': 'проезд', 'туп': 'тупик', 'тупик': 'тупик',
        'мкр': 'микрорайон', 'мкрн': 'микрорайон',
        'д': 'дом', 'дом': 'дом',
        'корп': 'корпус', 'корпус': 'корпус',
        'стр': 'строение', 'строение': 'строение',
        'тц': 'торговый центр', 'трц': 'торговый центр',
        'жк': 'жилой комплекс', 'бц': 'бизнес-центр',
        'жд': 'железнодорожный'
      };
      return s.split(' ').map(function (w) { return map[w] || w; }).join(' ');
    },

    _fixWords: function (s) {
      var dict = [
        'улица', 'проспект', 'переулок', 'бульвар', 'шоссе', 'набережная',
        'площадь', 'проезд', 'тупик', 'микрорайон', 'дом', 'корпус',
        'строение', 'метро', 'торговый', 'центр', 'жилой', 'комплекс',
        'бизнес', 'москва', 'петербург'
      ];
      var self = this;
      return s.split(' ').map(function (w) {
        if (w.length < 4) return w;
        var best = w, bd = 99;
        for (var i = 0; i < dict.length; i++) {
          var d = self._lev(w, dict[i]);
          if (d < bd) { bd = d; best = dict[i]; }
        }
        var max = w.length > 7 ? 2 : 1;
        return bd <= max ? best : w;
      }).join(' ');
    },

    _alias: function (s) {
      var map = {
        'макдак': 'макдоналдс', 'мак': 'макдоналдс', 'макдоналдс': 'макдоналдс',
        'мвидео': 'м.видео', 'днс': 'dns', 'озон': 'ozon',
        'кремль': 'московский кремль', 'кремля': 'московский кремль',
        'кремлю': 'московский кремль', 'кремле': 'московский кремль'
      };
      return map[s] || '';
    },

    _isLandmark: function (q) {
      var s = this._norm(q);
      return /^(?:рядом с|возле|около|напротив|на|в|у)\s+/.test(s) ||
             /(?:площад|парк|музей|театр|вокзал|аэропорт|метро|собор|церков|монастыр|кремл|университет|больниц|стадион|рынок|торговый центр|тц)/.test(s);
    },

    /* Простые формы для «красной площади» → «красная площадь» и т.п. */
    _forms: function (s) {
      var tokens = String(s || '').split(' ').filter(Boolean);
      if (!tokens.length) return [];
      function alt(w, next) {
        var arr = [];
        var fem = next ? (/[аяь]$/.test(next) || /и$/.test(next)) : true;
        if (/ой$/.test(w) && w.length > 4) {
          if (fem) arr.push(w.slice(0, -2) + 'ая');
        } else if (/ей$/.test(w) && w.length > 4) {
          if (fem) arr.push(w.slice(0, -2) + 'яя');
        } else if (/ую$/.test(w) && w.length > 4) {
          arr.push(w.slice(0, -2) + 'ая');
        } else if (/юю$/.test(w) && w.length > 4) {
          arr.push(w.slice(0, -2) + 'яя');
        } else if (/ого$/.test(w) && w.length > 4) {
          arr.push(w.slice(0, -3) + 'ый', w.slice(0, -3) + 'ое');
        } else if (/его$/.test(w) && w.length > 4) {
          arr.push(w.slice(0, -3) + 'ий', w.slice(0, -3) + 'ее');
        } else if (/ии$/.test(w) && w.length > 4) {
          arr.push(w.slice(0, -2) + 'ия');
        } else if (/и$/.test(w) && w.length > 4) {
          arr.push(w.slice(0, -1) + 'ь', w.slice(0, -1) + 'а', w.slice(0, -1) + 'я');
        } else if (/ью$/.test(w) && w.length > 4) {
          arr.push(w.slice(0, -2) + 'ь');
        } else if (/(?:ах|ях)$/.test(w) && w.length > 4) {
          arr.push(w.slice(0, -2) + 'а', w.slice(0, -2) + 'я');
        } else if (/ля$/.test(w) && w.length > 4) {
          arr.push(w.slice(0, -2) + 'ль');
        }
        return arr;
      }
      var alts = tokens.map(function (w, i) { return alt(w, tokens[i + 1]); });
      var out = [];
      var base = tokens.join(' ');
      var all = tokens.map(function (w, i) { return alts[i][0] || w; }).join(' ');
      if (all !== base) out.push(all);
      for (var i = 0; i < tokens.length; i++) {
        for (var j = 0; j < alts[i].length; j++) {
          var t = tokens.slice();
          t[i] = alts[i][j];
          var v = t.join(' ');
          if (v !== base && out.indexOf(v) === -1) out.push(v);
        }
      }
      return out.slice(0, 4);
    },

    /* Частые опечатки: перестановка соседних букв в самом длинном слове */
    _typoForms: function (s) {
      var tokens = String(s || '').split(' ').filter(Boolean);
      var idx = -1, best = 0;
      for (var k = 0; k < tokens.length; k++) {
        if (!/^\d+$/.test(tokens[k]) && tokens[k].length > best) {
          best = tokens[k].length;
          idx = k;
        }
      }
      if (idx < 0 || best < 5) return [];
      var w = tokens[idx], out = [];
      for (var i = w.length - 1; i > 0; i--) {
        if (w.charAt(i) === w.charAt(i - 1)) continue;
        var sw = w.slice(0, i - 1) + w.charAt(i) + w.charAt(i - 1) + w.slice(i + 1);
        var t = tokens.slice();
        t[idx] = sw;
        var v = t.join(' ');
        if (v !== s && out.indexOf(v) === -1) out.push(v);
        if (out.length >= 4) break;
      }
      return out;
    },

    _stem: function (w) {
      w = String(w || '').toLowerCase().replace(/ё/g, 'е');
      if (w.length < 4) return w;
      return w.replace(/(ыми|ими|ого|его|ому|ему|иями|ями|ами|ах|ях|ов|ев|ый|ий|ая|яя|ое|ее|ой|ей|ую|юю|ом|ем|ам|ям|ы|и|а|я|е|у|ю|о|ь)$/, '');
    },

    _sameStems: function (a, b) {
      var self = this;
      function norm(s) {
        return String(s || '').split(' ').filter(Boolean).map(function (w) {
          return self._stem(w);
        }).join(' ');
      }
      return norm(a) === norm(b);
    },

    _translit: function (s) {
      var ru = {
        'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'e',
        'ж': 'zh', 'з': 'z', 'и': 'i', 'й': 'y', 'к': 'k', 'л': 'l', 'м': 'm',
        'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u',
        'ф': 'f', 'х': 'kh', 'ц': 'ts', 'ч': 'ch', 'ш': 'sh', 'щ': 'shch',
        'ъ': '', 'ы': 'y', 'ь': '', 'э': 'e', 'ю': 'yu', 'я': 'ya'
      };
      var out = '';
      for (var i = 0; i < s.length; i++) out += (ru[s.charAt(i)] != null ? ru[s.charAt(i)] : s.charAt(i));
      return out;
    },

    _latToRu: function (s) {
      var map = [
        ['shch', 'щ'], ['zh', 'ж'], ['kh', 'х'], ['ts', 'ц'], ['ch', 'ч'],
        ['sh', 'ш'], ['yu', 'ю'], ['ya', 'я'], ['yo', 'ё'], ['ye', 'е'],
        ['a', 'а'], ['b', 'б'], ['v', 'в'], ['g', 'г'], ['d', 'д'], ['e', 'е'],
        ['z', 'з'], ['i', 'и'], ['y', 'й'], ['k', 'к'], ['l', 'л'], ['m', 'м'],
        ['n', 'н'], ['o', 'о'], ['p', 'п'], ['r', 'р'], ['s', 'с'], ['t', 'т'],
        ['u', 'у'], ['f', 'ф'], ['h', 'х'], ['c', 'к'], ['w', 'в'], ['q', 'к'],
        ['x', 'кс']
      ];
      var low = s.toLowerCase(), out = '', i = 0;
      while (i < low.length) {
        var matched = false;
        for (var j = 0; j < map.length; j++) {
          var d = map[j][0];
          if (low.substr(i, d.length) === d) {
            out += map[j][1];
            i += d.length;
            matched = true;
            break;
          }
        }
        if (!matched) { out += s.charAt(i); i++; }
      }
      return out;
    },

    _variants: function (q) {
      var base = this._norm(q);
      var out = [];
      var self = this;
      function add(s) {
        s = String(s || '').trim();
        if (s.length >= 2 && out.indexOf(s) === -1) out.push(s);
      }

      var al = this._alias(base);
      if (al) add(al);

      var fixed = this._fixWords(base);
      add(base);
      add(fixed);
      if (/[а-яё]/i.test(fixed)) add(this._translit(fixed));

      var typos = this._typoForms(base);
      if (typos[0]) {
        add(typos[0]);
        if (/[а-яё]/i.test(typos[0])) add(this._translit(typos[0]));
      }

      var latin = /[a-z]/i.test(base) && !/[а-яё]/i.test(base);
      if (latin) add(this._latToRu(base));

      var ns = this._stripStop(base);
      var alN = this._alias(ns);
      if (alN) add(alN);
      if (this._isLandmark(base)) {
        this._forms(ns || base).forEach(add);
      }
      if (ns !== base) add(ns);

      var nh = this._noHouse(base);
      if (nh !== base && nh.length >= 2) add(nh);

      add(this._expand(base));
      if (nh !== base) add(this._expand(nh));

      var ruVariants = out.slice();
      ruVariants.forEach(function (v) {
        if (/[а-яё]/i.test(v)) add(self._translit(v));
      });

      return out.slice(0, 6);
    },

    _lev: function (a, b) {
      a = String(a); b = String(b);
      var m = a.length, n = b.length;
      if (!m) return n;
      if (!n) return m;
      var prev = new Array(n + 1), cur = new Array(n + 1), i, j;
      for (j = 0; j <= n; j++) prev[j] = j;
      for (i = 1; i <= m; i++) {
        cur[0] = i;
        for (j = 1; j <= n; j++) {
          var cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
          cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        }
        var t = prev; prev = cur; cur = t;
      }
      return prev[n];
    },

    _merge: function (a, b) {
      var out = [], by = {};
      function add(list) {
        (list || []).forEach(function (r) {
          var k = r.lat.toFixed(4) + ',' + r.lon.toFixed(4);
          var ex = by[k];
          if (ex) {
            var exRu = /[а-яё]/i.test(ex.title || '');
            var rRu = /[а-яё]/i.test(r.title || '');
            if ((rRu && !exRu) || (r.sub || '').length > (ex.sub || '').length) {
              ex.sub = r.sub || ex.sub;
              ex.title = r.title || ex.title;
            }
            return;
          }
          by[k] = r;
          out.push(r);
        });
      }
      add(a); add(b);
      return out;
    },

    _rank: function (list, queries, bias) {
      var self = this;
      var qs = (queries || []).map(function (q) { return self._norm(q); }).filter(Boolean);

      list.forEach(function (r) {
        var text = self._norm(r.title + ' ' + (r.sub || ''));
        var title = self._norm(r.title);
        var tokens = text.split(' ');
        var stems = tokens.map(function (x) { return self._stem(x); });
        var best = -1000;

        qs.forEach(function (q) {
          var score = 0;
          if (text === q) score += 200;
          else if (text.indexOf(q) === 0) score += 120;
          else if (text.indexOf(q) !== -1) score += 70;

          var qStrip = self._stripStop(q);
          if (qStrip && self._sameStems(title, qStrip)) score += 150;
          else if (qStrip && title.indexOf(qStrip) === 0) score += 80;

          var qt = q.split(' ').filter(Boolean);
          qt.forEach(function (t) {
            if (t.length < 2) return;
            if (/^\d+$/.test(t)) {
              if (tokens.indexOf(t) !== -1) score += 50;
              return;
            }
            var ts = self._stem(t);
            if (ts.length >= 2 && stems.indexOf(ts) !== -1) {
              score += 22;
              return;
            }
            var d = 99;
            for (var i = 0; i < tokens.length; i++) {
              var dd = self._lev(t, tokens[i]);
              if (dd < d) d = dd;
            }
            var maxd = t.length > 5 ? 2 : (t.length > 4 ? 1 : 0);
            if (d <= maxd) score += 14;
            else if (text.indexOf(t) !== -1) score += 8;
          });

          if (r.d != null) {
            score -= Math.min(400, r.d / 300);
            score += Math.max(0, 40 - r.d / 2000);
          }
          if (score > best) best = score;
        });

        r.score = best;
      });

      list.sort(function (a, b) {
        return (b.score - a.score) || ((a.d || 0) - (b.d || 0));
      });
      return list.slice(0, 12);
    },

    _photon: function (q, bias) {
      var url = 'https://photon.komoot.io/api/?q=' + encodeURIComponent(q) + '&limit=10';
      if (bias && isFinite(bias.lat)) {
        url += '&lat=' + bias.lat.toFixed(4) + '&lon=' + bias.lon.toFixed(4);
      }
      return U.getJson(url, 6000).then(function (j) {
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
          var name = p.name || '';
          if (/^\d+[а-я]?$/i.test(name)) name = '';
          var title = name || street || p.city || p.district || 'Место';
          if (name && p.housenumber && !/\d/.test(name)) title += ', ' + p.housenumber;

          var nameKey = (p.name || '') + '|' + (p.city || '') + '|' + (p.street || '') + '|' + (p.housenumber || '');
          if (seen[nameKey]) return;
          seen[nameKey] = 1;

          var subParts = [];
          [street, p.city, p.district, p.state].forEach(function (x) {
            if (x && x !== title && subParts.indexOf(x) === -1) subParts.push(x);
          });

          var d = bias ? U.dist(bias, { lat: lat, lon: lon }) : null;

          out.push({
            lat: lat, lon: lon,
            title: title,
            sub: subParts.join(', '),
            icon: S._icon(p),
            d: d
          });
        });
        return out;
      }).catch(function () { return null; });
    },

    _nominatim: function (q, bias) {
      var self = this;
      var url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&namedetails=1&limit=10&accept-language=ru&q=' +
                encodeURIComponent(q);
      if (bias && isFinite(bias.lat)) {
        var d = 0.4;
        url += '&viewbox=' + (bias.lon - d) + ',' + (bias.lat + d) + ',' +
               (bias.lon + d) + ',' + (bias.lat - d) + '&bounded=0';
      }

      var wait = Math.max(0, 1100 - (Date.now() - this._nomLast));
      this._nomLast = Date.now() + wait;

      return new Promise(function (resolve) {
        setTimeout(function () {
          U.getJson(url, 7000).then(function (arr) {
            var out = [];
            (arr || []).forEach(function (it) {
              var lat = parseFloat(it.lat), lon = parseFloat(it.lon);
              if (!isFinite(lat) || !isFinite(lon)) return;
              var parts = String(it.display_name || '').split(',').map(function (s) { return s.trim(); });
              var name = it.name || '';
              if (/^\d+[а-я]?$/i.test(name)) name = '';
              var street = it.address ? [it.address.road, it.address.house_number].filter(Boolean).join(', ') : '';
              var title = name || street || parts[0] || 'Место';
              if (name && it.address && it.address.house_number && title.indexOf(it.address.house_number) === -1) {
                title += ', ' + it.address.house_number;
              }
              out.push({
                lat: lat, lon: lon,
                title: title,
                sub: parts.slice(1, 4).join(', '),
                icon: S._icon({ osm_key: it.class, osm_value: it.type }),
                d: bias ? U.dist(bias, { lat: lat, lon: lon }) : null
              });
            });
            resolve(out);
          }).catch(function () { resolve(null); });
        }, wait);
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
      return U.getJson(url, 8000).then(function (j) {
        return j && j.display_name ? String(j.display_name).split(',').slice(0, 2).join(',').trim() : '';
      }).catch(function () { return ''; });
    }
  };
})();
