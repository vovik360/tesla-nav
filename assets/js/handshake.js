/* Приём маршрута с телефона через публичный релей ntfy.sh (без аккаунта). */
(function () {
  'use strict';
  var TN = window.TN = window.TN || {};
  var U = TN.util;

  var H = TN.handshake = {
    channel: '',
    es: null,
    connected: false,
    enabled: true,
    seen: {},
    onMessage: null,

    init: function () {
      this.channel = U.store.get('tn.channel', '') || this.makeCode();
      U.store.set('tn.channel', this.channel);
      this.since = Math.floor(Date.now() / 1000);
      if (this.enabled) this.connect();
      var self = this;
      setInterval(function () {
        if (self.enabled && (!self.es || self.es.readyState === 2)) self.connect();
      }, 20000);
    },

    makeCode: function () {
      var a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', s = '';
      for (var i = 0; i < 8; i++) s += a.charAt(Math.floor(Math.random() * a.length));
      return s;
    },

    topic: function () { return 'tesla-nav-' + String(this.channel || '').toLowerCase(); },

    sendUrl: function () {
      var base = location.href.split('?')[0].split('#')[0].replace(/[^/]*$/, '');
      return base + 'send.html#c=' + encodeURIComponent(this.channel);
    },

    qrUrl: function () {
      return 'https://api.qrserver.com/v1/create-qr-code/?size=190x190&margin=6&data=' +
        encodeURIComponent(this.sendUrl());
    },

    connect: function () {
      var self = this;
      this.disconnect();
      if (!this.enabled || !('EventSource' in window)) return;
      try {
        var since = this.since || Math.floor(Date.now() / 1000);
        this.es = new EventSource('https://ntfy.sh/' + this.topic() + '/sse?since=' + since);
        this.es.onopen = function () { self.connected = true; };
        this.es.onerror = function () {
          self.connected = false;
          try {
            if (self.es && self.es.readyState === 2) {
              clearTimeout(self._retry);
              self._retry = setTimeout(function () { self.connect(); }, 3000);
            }
          } catch (e) {}
        };
        this.es.onmessage = function (ev) {
          self.connected = true;
          var d;
          try { d = JSON.parse(ev.data); } catch (e) { return; }
          if (!d || d.event !== 'message' || !d.message) return;
          if (d.id && self.seen[d.id]) return;
          if (d.id) self.seen[d.id] = 1;
          if (self.onMessage) self.onMessage(String(d.message), d);
        };
      } catch (e) {}
    },

    disconnect: function () {
      clearTimeout(this._retry);
      if (this.es) {
        try { this.es.close(); } catch (e) {}
        this.es = null;
      }
      this.connected = false;
    },

    rotate: function () {
      this.channel = this.makeCode();
      U.store.set('tn.channel', this.channel);
      this.seen = {};
      if (this.enabled) this.connect();
    }
  };
})();
