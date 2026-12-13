/* Движок ведения по маршруту: прогресс, манёвры, подсказки, перестройка. */
(function () {
  'use strict';
  var TN = window.TN = window.TN || {};
  var U = TN.util, V = TN.voice;

  var EX = ['', 'первый', 'второй', 'третий', 'четвёртый'];

  function manInfo(m) {
    var k = m.kind, mod = m.mod || 'straight';
    var left = /left/.test(mod), right = /right/.test(mod);
    var slight = /slight/.test(mod), sharp = /sharp/.test(mod), uturn = /uturn/.test(mod);

    if (k === 'arrive') {
      return { text: 'Вы прибыли', short: 'прибытие', rot: 0, icon: 'arrive', bank: 'arrive' };
    }

    if (k === 'roundabout' || k === 'rotary' || k === 'roundabout turn') {
      var ex = Math.max(1, Math.min(4, m.exit || 1));
      return {
        text: 'На круге сверните на ' + EX[ex] + ' съезд',
        short: 'круг, ' + ex + '-й съезд',
        rot: 0, icon: 'roundabout', bank: 'r_' + ex
      };
    }

    if (k === 'fork') {
      if (left) return { text: 'Держитесь левее', short: 'левее', rot: -38, icon: 'arrow', bank: 'm_keep_left' };
      if (right) return { text: 'Держитесь правее', short: 'правее', rot: 38, icon: 'arrow', bank: 'm_keep_right' };
      return { text: 'Продолжайте движение прямо', short: 'прямо', rot: 0, icon: 'arrow', bank: 'm_straight' };
    }

    if (k === 'merge') {
      return { text: 'Продолжайте движение по главной дороге', short: 'по главной', rot: 0, icon: 'arrow', bank: 'm_merge' };
    }

    if (k === 'on ramp') {
      return left
        ? { text: 'Сверните налево на съезд', short: 'налево на съезд', rot: -90, icon: 'arrow', bank: 'm_ramp_left' }
        : { text: 'Сверните направо на съезд', short: 'направо на съезд', rot: 90, icon: 'arrow', bank: 'm_ramp_right' };
    }

    if (k === 'off ramp') {
      return left
        ? { text: 'Сверните налево', short: 'налево', rot: -90, icon: 'arrow', bank: 'm_exit_left' }
        : { text: 'Сверните направо', short: 'направо', rot: 90, icon: 'arrow', bank: 'm_exit_right' };
    }

    if (k === 'end of road') {
      if (left) return { text: 'В конце дороги поверните налево', short: 'налево', rot: -90, icon: 'arrow', bank: 'm_left' };
      if (right) return { text: 'В конце дороги поверните направо', short: 'направо', rot: 90, icon: 'arrow', bank: 'm_right' };
    }

    if (uturn) return { text: 'Развернитесь', short: 'разворот', rot: 180, icon: 'arrow', bank: 'm_uturn' };

    if (left || right) {
      var dir = left ? -1 : 1;
      if (slight) {
        return left
          ? { text: 'Плавно поверните налево', short: 'плавно налево', rot: 40 * dir, icon: 'arrow', bank: 'm_slight_left' }
          : { text: 'Плавно поверните направо', short: 'плавно направо', rot: 40 * dir, icon: 'arrow', bank: 'm_slight_right' };
      }
      if (sharp) {
        return left
          ? { text: 'Резко поверните налево', short: 'резко налево', rot: 135 * dir, icon: 'arrow', bank: 'm_sharp_left' }
          : { text: 'Резко поверните направо', short: 'резко направо', rot: 135 * dir, icon: 'arrow', bank: 'm_sharp_right' };
      }
      return left
        ? { text: 'Поверните налево', short: 'налево', rot: -90, icon: 'arrow', bank: 'm_left' }
        : { text: 'Поверните направо', short: 'направо', rot: 90, icon: 'arrow', bank: 'm_right' };
    }

    return { text: 'Продолжайте движение прямо', short: 'прямо', rot: 0, icon: 'arrow', bank: 'm_straight' };
  }

  function isRealManeuver(m) {
    var k = m.kind;
    if (k === 'depart') return false;
    if (k === 'new name') return false;
    if (k === 'continue' && (m.mod === 'straight' || !m.mod)) return false;
    return true;
  }

  var DKEY = {
    50: 'd_50', 100: 'd_100', 150: 'd_150', 200: 'd_200', 250: 'd_250',
    300: 'd_300', 350: 'd_350', 400: 'd_400', 450: 'd_450', 500: 'd_500',
    600: 'd_600', 700: 'd_700', 800: 'd_800', 900: 'd_900', 1000: 'km_1'
  };

  function words(m) {
    if (m >= 1000) {
      if (m === 1000) return '1 километр';
      var km = m / 1000;
      return String(km).replace('.', ',') + ' километра';
    }
    return Math.round(m) + ' метров';
  }

  var GD = TN.guide = {
    active: false,
    route: null,
    dest: null,
    moves: null,
    progress: 0,
    hint: 0,
    offCount: 0,
    off: false,
    offSince: 0,
    graceUntil: 0,
    nextIdx: -1,
    announced: {},
    lastSpeakAt: 0,
    arrived: false,
    onArrive: null,
    onOffRoute: null,
    rerouting: false,

    start: function (route, dest) {
      this.route = route;
      this.dest = dest;
      this.moves = route.moves.filter(isRealManeuver).map(function (m) {
        m.info = manInfo(m);
        return m;
      });
      this.active = true;
      this.arrived = false;
      this.offCount = 0;
      this.off = false;
      this.offSince = 0;
      this.graceUntil = 0;
      this.rerouting = false;
      this.nextIdx = -1;
      this.announced = {};
      this.progress = 0;
      this.hint = 0;
      this.lastSpeakAt = 0;
      this.camWarned = {};
      if (TN.cams && TN.cams.forRoute) TN.cams.forRoute(route);

      var pos = TN.geo.pos;
      if (pos) {
        var pr = U.projectOnLine(route.coords, route.cum, pos, 0);
        if (pr && pr.off < 250 && pr.progress < 400) {
          this.progress = pr.progress;
          this.hint = pr.index;
        }
      }
    },

    stop: function () {
      this.active = false;
      this.route = null;
      this.moves = null;
      this.nextIdx = -1;
      this.arrived = false;
      this.rerouting = false;
      this.off = false;
      this.offCount = 0;
      this.offSince = 0;
      this.graceUntil = 0;
    },

    update: function (pos) {
      if (!this.active || !this.route) return null;
      var route = this.route;
      var pr = U.projectOnLine(route.coords, route.cum, pos, this.hint);
      if (!pr) return null;
      this.hint = pr.index;

      var off = pr.off;
      var now = Date.now();
      var urgent = off > 150;
      var badAcc = pos.acc && pos.acc > 80;

      if (badAcc) {
        /* при плохом фиксе не перестраиваем и не прыгаем прогрессом */
        this.off = true;
        this.offCount = 0;
        this.offSince = 0;
      } else if (off > 45 || urgent) {
        if (!this.offSince) this.offSince = now;
        this.offCount++;
        this.off = true;
        if (urgent) this.offCount = Math.max(this.offCount, 3);
      } else if (off < 30) {
        this.off = false;
        this.offCount = 0;
        this.offSince = 0;
      } else if (this.offCount > 0) {
        this.offCount--;
      }

      /* пока реально вне маршрута — прогресс не примагничиваем к точке съезда */
      if (!this.off && pr.progress > this.progress - 40) this.progress = pr.progress;
      if (this.progress > route.total) this.progress = route.total;

      if (!badAcc && !this.rerouting && now >= this.graceUntil && this.onOffRoute &&
          (this.offCount >= 2 || urgent || (this.offSince && now - this.offSince > 2000))) {
        this.rerouting = true;
        this.onOffRoute();
      }

      var remain = Math.max(0, route.total - this.progress);
      var remainTime = route.duration * (route.total > 0 ? remain / route.total : 0);

      /* прибытие */
      if (!this.arrived && (remain < 25 || (this.dest && remain < 300 && U.dist(pos, this.dest) < 30))) {
        this.arrived = true;
        this.active = false;
        V.chime('arrive');
        setTimeout(function () {
          V.say({ bank: ['arrive'], text: 'Вы прибыли в пункт назначения' });
        }, 220);
        if (this.onArrive) this.onArrive();
        return {
          progress: this.progress, total: route.total, remain: 0, remainTime: 0,
          next: null, after: null, off: off, arrived: true
        };
      }

      /* ближайший манёвр */
      var idx = -1;
      for (var i = 0; i < this.moves.length; i++) {
        if (this.moves[i].at > this.progress + 2) { idx = i; break; }
      }
      if (idx === -1) idx = this.moves.length - 1;

      var move = this.moves[idx] || null;
      var after = this.moves[idx + 1] || null;
      var dNext = move ? Math.max(0, move.at - this.progress) : 0;

      if (idx !== this.nextIdx) {
        this.nextIdx = idx;
        this.announced = {};
        var th0 = this._thresholds(pos);
        for (var t = 0; t < th0.length; t++) if (th0[t] > dNext) this.announced[th0[t]] = 1;
      }

      if (move && !this.arrived) this._announce(move, dNext, pos);

      var p1 = pr.point;
      var p2 = U.pointAt(route.coords, route.cum, Math.min(this.progress + 16, route.total));
      var heading = (p1 && p2 && U.dist(p1, p2) > 1) ? U.bearing(p1, p2) : pos.heading;

      /* камеры */
      var camOut = null;
      if (TN.cams) {
        var cam = TN.cams.next(this.progress, 800);
        if (cam) {
          var cid = cam.cam.key;
          if (cam.dist <= 500 && !this.camWarned[cid + '_500']) {
            this.camWarned[cid + '_500'] = 1;
            V.say({ bank: ['cam_500'], text: 'Камера через 500 метров' });
          } else if (cam.dist <= 200 && !this.camWarned[cid + '_200']) {
            this.camWarned[cid + '_200'] = 1;
            V.say({ bank: ['cam_200'], text: 'Камера через 200 метров' });
          }
          var lim = cam.cam.limit || 0;
          var over = (lim && pos.speed) ? Math.round(pos.speed * 3.6 - lim) : null;
          if (lim && pos.speed && (pos.speed * 3.6) >= lim + 19 && !this.camWarned[cid + '_spd']) {
            this.camWarned[cid + '_spd'] = 1;
            V.chime('alarm');
            V.say({ bank: ['cam_speed'], text: 'Сбросьте скорость' });
          }
          camOut = { dist: cam.dist, limit: lim, over: over };
        }
      }

      return {
        progress: this.progress,
        total: route.total,
        remain: remain,
        remainTime: remainTime,
        point: p1,
        heading: heading,
        cam: camOut,
        next: move ? { dist: dNext, info: move.info, street: move.name } : null,
        after: after ? { info: after.info, street: after.name } : null,
        off: off,
        arrived: false
      };
    },

    _thresholds: function (pos) {
      var v = (pos && pos.speed) || 0;
      if (v > 22) return [1000, 500, 300];
      if (v > 11) return [500, 300, 150];
      return [300, 150, 100];
    },

    _announce: function (move, d, pos) {
      var now = Date.now();

      /* действие голосом — один раз на манёвр, до голосового троттлинга */
      if (d <= 55 && !this.announced.action) {
        this.announced.action = 1;
        V.say({ bank: [move.info.bank], text: move.info.text });
      }

      /* в момент манёвра — только сигнал, без слов */
      if (d <= 22 && !this.announced.beep) {
        this.announced.beep = 1;
        V.chime('turn');
      }

      if (now - this.lastSpeakAt < 2600) return;

      var th = this._thresholds(pos);
      for (var i = 0; i < th.length; i++) {
        var t = th[i];
        if (!this.announced[t] && d <= t && d > 60) {
          this.announced[t] = 1;
          this.lastSpeakAt = now;
          var info = move.info;
          V.say({
            bank: [DKEY[t] || 'd_300', info.bank],
            text: 'Через ' + words(t) + ' ' + info.text.toLowerCase()
          });
          return;
        }
      }

    }
  };

  GD.manInfo = manInfo;
})();
