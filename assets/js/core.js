/* Ядро: утилиты, геометрия, GPS, голос. */
(function () {
  'use strict';
  var TN = window.TN = window.TN || {};

  /* ══════════════════════ util ══════════════════════ */
  var U = TN.util = {};
  var R = 6371000;

  U.rad = function (d) { return d * Math.PI / 180; };
  U.deg = function (r) { return r * 180 / Math.PI; };

  U.dist = function (a, b) {
    var dLat = U.rad(b.lat - a.lat), dLon = U.rad(b.lon - a.lon);
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(U.rad(a.lat)) * Math.cos(U.rad(b.lat)) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  };

  U.bearing = function (a, b) {
    var y = Math.sin(U.rad(b.lon - a.lon)) * Math.cos(U.rad(b.lat));
    var x = Math.cos(U.rad(a.lat)) * Math.sin(U.rad(b.lat)) -
            Math.sin(U.rad(a.lat)) * Math.cos(U.rad(b.lat)) * Math.cos(U.rad(b.lon - a.lon));
    return (U.deg(Math.atan2(y, x)) + 360) % 360;
  };

  U.angleDiff = function (a, b) {
    var d = (b - a + 540) % 360 - 180;
    return d;
  };

  U.fmtDist = function (m) {
    if (!isFinite(m) || m < 0) return '—';
    if (m < 12) return 'сейчас';
    if (m < 1000) return (Math.round(m / 10) * 10) + ' м';
    var km = m / 1000;
    return String(km < 10 ? km.toFixed(1) : Math.round(km)).replace('.', ',') + ' км';
  };

  U.fmtDur = function (sec) {
    if (!isFinite(sec) || sec < 0) return '—';
    var m = Math.round(sec / 60);
    if (m < 1) return 'меньше минуты';
    if (m < 60) return m + ' мин';
    var h = Math.floor(m / 60), mm = m % 60;
    return h + ' ч' + (mm ? ' ' + mm + ' мин' : '');
  };

  U.fmtClock = function (ts) {
    var d = new Date(ts);
    var h = d.getHours(), m = d.getMinutes();
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  };

  U.store = {
    get: function (k, def) {
      try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : def; }
      catch (e) { return def; }
    },
    set: function (k, v) {
      try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {}
    },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };

  /* Накопленная длина по точкам маршрута */
  U.cumulative = function (pts) {
    var cum = new Float64Array(pts.length);
    for (var i = 1; i < pts.length; i++) cum[i] = cum[i - 1] + U.dist(pts[i - 1], pts[i]);
    return cum;
  };

  /* Проекция точки на ломаную. Возвращает {off, progress, point, index}. */
  U.projectOnLine = function (pts, cum, p, hint) {
    var n = pts.length;
    if (n < 2) return null;
    var cosLat = Math.cos(U.rad(p.lat));
    var best = { off: Infinity, progress: 0, point: null, index: 0 };

    function scan(from, to) {
      for (var i = from; i <= to; i++) {
        var a = pts[i], b = pts[i + 1];
        var ax = (a.lon - p.lon) * 111320 * cosLat, ay = (a.lat - p.lat) * 110540;
        var bx = (b.lon - p.lon) * 111320 * cosLat, by = (b.lat - p.lat) * 110540;
        var dx = bx - ax, dy = by - ay;
        var l2 = dx * dx + dy * dy;
        var t = l2 > 1e-9 ? -(ax * dx + ay * dy) / l2 : 0;
        if (t < 0) t = 0; else if (t > 1) t = 1;
        var x = ax + t * dx, y = ay + t * dy;
        var off = Math.sqrt(x * x + y * y);
        if (off < best.off) {
          best.off = off;
          best.index = i;
          best.progress = cum[i] + t * (cum[i + 1] - cum[i]);
          best.point = {
            lat: a.lat + (b.lat - a.lat) * t,
            lon: a.lon + (b.lon - a.lon) * t
          };
        }
      }
    }

    if (typeof hint === 'number' && hint > 0 && hint < n - 2) {
      scan(Math.max(0, hint - 60), Math.min(n - 2, hint + 180));
      if (best.off > 120) {
        best.off = Infinity;
        scan(0, n - 2);
      }
    } else {
      scan(0, n - 2);
    }
    return best;
  };

  /* Точка на маршруте через d метров от начала */
  U.pointAt = function (pts, cum, d) {
    var n = pts.length;
    if (!n) return null;
    if (d <= 0) return pts[0];
    if (d >= cum[n - 1]) return pts[n - 1];
    var lo = 0, hi = n - 1;
    while (lo < hi - 1) {
      var mid = (lo + hi) >> 1;
      if (cum[mid] <= d) lo = mid; else hi = mid;
    }
    var seg = cum[hi] - cum[lo] || 1;
    var t = (d - cum[lo]) / seg;
    return {
      lat: pts[lo].lat + (pts[hi].lat - pts[lo].lat) * t,
      lon: pts[lo].lon + (pts[hi].lon - pts[lo].lon) * t
    };
  };

  U.escape = function (s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  };

  /* Разворачивает короткую ссылку (yandex.ru/maps/-/…, clck.ru/…) в полную.
     Прямой fetch Яндекс режет CORS, поэтому идём через публичный Reader r.jina.ai. */
  U.expandUrl = function (url) {
    function jina(target) {
      var ctrl = window.AbortController ? new AbortController() : null;
      var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 14000);
      return fetch('https://r.jina.ai/' + target, { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined })
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.text();
        })
        .then(function (txt) {
          var m = txt.match(/Final URL:\s*(\S+)/i);
          if (m) return m[1];
          var m2 = txt.match(/URL Source:\s*(\S+)/i);
          if (m2 && m2[1] !== target) return m2[1];
          var m3 = txt.match(/https?:\/\/[^\s)\]]*yandex\.[^\s)\]]*(?:rtext|poi)/i);
          return m3 ? m3[0] : null;
        })
        .catch(function () { return null; })
        .then(function (u) { clearTimeout(timer); return u; });
    }
    return jina(url).then(function (u) {
      return u || jina(url.replace(/^https:\/\//, 'http://'));
    }).then(function (u) {
      if (!u) throw new Error('Не удалось развернуть ссылку');
      return u;
    });
  };

  /* fetch → JSON с таймаутом, чтобы зависший сервис не блокировал поиск */
  U.getJson = function (url, ms) {
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, ms || 10000);
    return fetch(url, { signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(
        function (j) { clearTimeout(timer); return j; },
        function (e) { clearTimeout(timer); throw e; }
      );
  };

  /* ══════════════════════ GPS ══════════════════════ */
  var G = TN.geo = {
    pos: null,
    err: null,
    watchId: null,
    listeners: [],
    lastTs: 0,
    interval: 0,
    _raw: null,
    _rawTs: 0,

    on: function (cb) { this.listeners.push(cb); },
    emit: function () {
      for (var i = 0; i < this.listeners.length; i++) {
        try { this.listeners[i](this.pos, this.err); } catch (e) { console.error(e); }
      }
    },

    start: function () {
      if (!('geolocation' in navigator)) {
        this.err = { code: -1, message: 'Геолокация недоступна в этом браузере' };
        this.emit();
        return;
      }
      var self = this;
      if (this.watchId != null) navigator.geolocation.clearWatch(this.watchId);
      this.watchId = navigator.geolocation.watchPosition(
        function (p) { self._accept(p); },
        function (e) { self.err = e; self.emit(); },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 25000 }
      );
    },

    stop: function () {
      if (this.watchId != null) { try { navigator.geolocation.clearWatch(this.watchId); } catch (e) {} }
      this.watchId = null;
    },

    ask: function () {
      var self = this;
      if (!('geolocation' in navigator)) return;
      navigator.geolocation.getCurrentPosition(
        function (p) { self._accept(p); },
        function (e) { self.err = e; self.emit(); },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 25000 }
      );
    },

    _accept: function (p) {
      var now = Date.now();
      var c = p.coords;
      var fix = {
        lat: c.latitude,
        lon: c.longitude,
        acc: c.accuracy || 0,
        alt: c.altitude,
        speed: (c.speed != null && isFinite(c.speed)) ? c.speed : null,
        heading: (c.heading != null && isFinite(c.heading) && c.heading >= 0) ? c.heading : null,
        ts: now
      };

      var dt = (now - this._rawTs) / 1000;
      if (dt > 0.2 && this._raw) {
        this.interval = now - this._rawTs;
        if (fix.speed == null) {
          var d = U.dist(this._raw, fix);
          if (d < 500) fix.speed = d / dt;
        }
        if (fix.heading == null && fix.speed > 1.2) {
          var moved = U.dist(this._raw, fix);
          if (moved > 2) fix.heading = U.bearing(this._raw, fix);
        }
      }

      if (this.pos) {
        if (fix.speed == null) fix.speed = this.pos.speed;
        if (fix.heading == null) fix.heading = this.pos.heading;
        else if (this.pos.heading != null && isFinite(this.pos.heading)) {
          fix.heading = (this.pos.heading + U.angleDiff(this.pos.heading, fix.heading) * 0.5 + 360) % 360;
        }
      }

      this._raw = { lat: fix.lat, lon: fix.lon };
      this._rawTs = now;
      this.pos = fix;
      this.lastTs = now;
      this.err = null;
      this.emit();
    },

    demoPos: null
  };

  /* ══════════════════════ голос ══════════════════════ */
  var V = TN.voice = {
    enabled: true,
    mode: 'bank',
    index: {},
    texts: {},
    cache: {},
    queue: [],
    playing: false,
    ready: false,
    ttsVoices: [],
    lastAt: 0,

    init: function () {
      var self = this;
      fetch('assets/phrases/index.json?v=8', { cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (list) {
          list.forEach(function (it) {
            self.index[it.key] = 'assets/' + it.file;
            self.texts[it.key] = it.text;
          });
          self.ready = true;
        })
        .catch(function () { self.ready = true; });

      if ('speechSynthesis' in window) {
        var load = function () {
          try { self.ttsVoices = window.speechSynthesis.getVoices() || []; } catch (e) { self.ttsVoices = []; }
        };
        load();
        try { window.speechSynthesis.onvoiceschanged = load; } catch (e) {}
      }
    },

    ttsAvailable: function () {
      for (var i = 0; i < this.ttsVoices.length; i++) {
        if (/^ru/i.test(this.ttsVoices[i].lang)) return true;
      }
      return false;
    },

    useTts: function () {
      if (this.mode === 'tts') return this.ttsAvailable();
      if (this.mode === 'auto') return this.ttsAvailable();
      return false;
    },

    /* parts: {bank: ['d_300','m_right'], text: 'Через 300 метров поверните направо'} */
    say: function (parts) {
      if (!this.enabled) return;
      if (this.useTts()) {
        this._tts(parts.text || this._bankText(parts.bank));
        return;
      }
      this._enqueue(parts.bank || []);
    },

    _bankText: function (keys) {
      var out = [];
      for (var i = 0; i < (keys || []).length; i++) if (this.texts[keys[i]]) out.push(this.texts[keys[i]]);
      return out.join(' ');
    },

    _tts: function (text) {
      if (!text) return;
      try {
        window.speechSynthesis.cancel();
        var u = new SpeechSynthesisUtterance(text);
        u.lang = 'ru-RU';
        u.rate = 1.0;
        u.pitch = 1.0;
        var ru = null;
        for (var i = 0; i < this.ttsVoices.length; i++) {
          if (/^ru/i.test(this.ttsVoices[i].lang)) { ru = this.ttsVoices[i]; break; }
        }
        if (ru) u.voice = ru;
        window.speechSynthesis.speak(u);
        this.lastAt = Date.now();
      } catch (e) {}
    },

    _enqueue: function (keys) {
      for (var i = 0; i < keys.length; i++) this.queue.push(keys[i]);
      if (!this.playing) this._next();
    },

    _next: function () {
      var self = this;
      if (!this.queue.length) { this.playing = false; return; }
      var key = this.queue.shift();
      var src = this.index[key];
      if (!src) return this._next();

      var a = this.cache[key];
      if (!a) {
        a = this.cache[key] = new Audio(src);
        a.preload = 'auto';
      }
      this.playing = true;
      this.lastAt = Date.now();
      var done = false;
      var finish = function () {
        if (done) return;
        done = true;
        clearTimeout(wd);
        setTimeout(function () { self._next(); }, 110);
      };
      var wd = setTimeout(finish, 8000);
      a.onended = finish;
      a.onerror = finish;
      try { a.currentTime = 0; } catch (e) {}
      var p = a.play();
      if (p && p.catch) p.catch(function () { self.playing = false; finish(); });
    },

    stop: function () {
      this.queue.length = 0;
      try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e) {}
      for (var k in this.cache) {
        try { this.cache[k].pause(); } catch (e) {}
      }
      this.playing = false;
    },

    /* «Разбудить» аудио в рамках жеста пользователя */
    prime: function () {
      try {
        var Ctx = window.AudioContext || window.webkitAudioContext;
        if (Ctx) {
          if (!this.ctx) this.ctx = new Ctx();
          if (this.ctx.state === 'suspended' && this.ctx.resume) this.ctx.resume();
          var b = this.ctx.createBuffer(1, 1, 22050);
          var s = this.ctx.createBufferSource();
          s.buffer = b;
          s.connect(this.ctx.destination);
          s.start(0);
        }
      } catch (e) {}
      if ('speechSynthesis' in window) {
        try {
          var u = new SpeechSynthesisUtterance(' ');
          u.volume = 0;
          window.speechSynthesis.speak(u);
        } catch (e) {}
      }
    },

    /* Мягкий «дзынь» перед манёвром — как в навигаторе премиальной машины */
    chime: function (kind) {
      try {
        if (!this.ctx) {
          var Ctx = window.AudioContext || window.webkitAudioContext;
          if (!Ctx) return;
          this.ctx = new Ctx();
        }
        var ctx = this.ctx;
        if (ctx.state === 'suspended' && ctx.resume) ctx.resume();
        var t0 = ctx.currentTime + 0.01;
        if (kind === 'alarm') {
          for (var k = 0; k < 3; k++) {
            var ta = t0 + k * 0.17;
            var oa = ctx.createOscillator();
            var ga = ctx.createGain();
            oa.type = 'sine';
            oa.frequency.setValueAtTime(1046.5, ta);
            ga.gain.setValueAtTime(0.0001, ta);
            ga.gain.exponentialRampToValueAtTime(0.22, ta + 0.008);
            ga.gain.exponentialRampToValueAtTime(0.0001, ta + 0.13);
            oa.connect(ga);
            ga.connect(ctx.destination);
            oa.start(ta);
            oa.stop(ta + 0.15);
          }
          return;
        }
        var notes = kind === 'arrive' ? [523.25, 659.25, 783.99] : [987.77, 1318.51];
        for (var i = 0; i < notes.length; i++) {
          var t = t0 + i * 0.085;
          var o = ctx.createOscillator();
          var g = ctx.createGain();
          o.type = 'sine';
          o.frequency.setValueAtTime(notes[i], t);
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(0.16, t + 0.012);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
          o.connect(g);
          g.connect(ctx.destination);
          o.start(t);
          o.stop(t + 0.6);
        }
      } catch (e) {}
    },

    preload: function () {
      var self = this;
      Object.keys(this.index).forEach(function (k) {
        if (!self.cache[k]) {
          var a = new Audio(self.index[k]);
          a.preload = 'auto';
          self.cache[k] = a;
        }
      });
    }
  };
})();
