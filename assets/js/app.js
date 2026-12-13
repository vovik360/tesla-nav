/* Сборка интерфейса: поиск → маршрут → ведение. */
(function () {
  'use strict';
  var U = TN.util, G = TN.geo, V = TN.voice, M = TN.map, R = TN.routing, S = TN.search, GD = TN.guide;

  function $(id) { return document.getElementById(id); }
  var el = {};

  var DEF = { voice: true, voiceMode: 'bank', base: 'gis', night: false, demo: false, debug: false,
              handshake: true, speedo: true, headingUp: true, pitch3d: true };
  var settings = Object.assign({}, DEF, U.store.get('tn.settings', {}) || {});

  var A = {
    state: 'idle',
    dest: null,
    routes: [],
    active: 0,
    lastPos: null,
    lastFixAt: 0,
    firstFix: true,
    searchSeq: 0,
    recents: U.store.get('tn.recent', []) || [],
    places: U.store.get('tn.places', {}) || {},
    pickFor: null,
    via: [],
    trfScore: null,
    autoGo: false,
    motion: {
      active: false, raf: 0, progress: 0, targetProgress: 0,
      speed: 0, heading: 0, zoom: 15, targetZoom: 16,
      lastTs: 0, lastRender: 0, autoZoom: false,
      lastCenter: null, lastAppliedZoom: 0,
      freeLook: false, freeLookUntil: 0, returning: false,
      returnFrom: null, returnFromZoom: 0, returnT0: 0
    },
    rerouting: false,
    offRoute: false,
    rerouteRetry: null,
    zooming: false,
    zoomTimer: null,
    freeHeading: null,
    demoTimer: null,
    demoD: 0,
    demoPrev: null,
    gateShown: false,
    gpsLostSaid: false,
    log: []
  };

  function note(s) {
    try {
      A.log.push(new Date().toISOString().slice(11, 19) + ' ' + s);
      if (A.log.length > 300) A.log.shift();
    } catch (e) {}
  }

  /* ══════════════════════ запуск ══════════════════════ */
  function init() {
    cacheEls();
    M.init(settings.base);
    M.onTileFail = function () {
      toast('Карта 2ГИС недоступна — включил OpenStreetMap');
      settings.base = 'osm';
      saveSettings();
      if (el.setBase) el.setBase.value = 'osm';
    };

    V.enabled = !!settings.voice;
    V.mode = settings.voiceMode || 'bank';
    V.init();
    if (TN.cams) TN.cams.init();
    if (TN.handshake) {
      TN.handshake.enabled = settings.handshake !== false;
      TN.handshake.onMessage = onPhoneRoute;
      TN.handshake.init();
    }
    applyNight();
    applySpeedo();
    applyView3d();
    el.btnNorth.classList.toggle('active', settings.headingUp !== false);

    bindUI();
    G.on(onGeo);
    G.start();

    if (navigator.serviceWorker) {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    }
    if ('wakeLock' in navigator) {
      try { navigator.wakeLock.request('screen').catch(function () {}); } catch (e) {}
    }

    document.addEventListener('contextmenu', function (e) { e.preventDefault(); });

    setTimeout(updateGpsChip, 300);
    updateTraffic();
    setInterval(updateTraffic, 300000);
    setInterval(tick, 1000);
    restoreLast();
    if (settings.demo) setTimeout(function () { toast('Демо-режим включён — GPS игнорируется', 4000); }, 800);
  }

  function cacheEls() {
    ['banner', 'bnArrow', 'bnDist', 'bnStreet', 'bnNext', 'searchbar', 'btnSearch',
     'fabs', 'btnNorth', 'btnRecenter', 'btnSettings', 'gpsChip', 'gpsText', 'hud',
     'speedVal', 'etaTime', 'etaSub', 'btnStop', 'sheet', 'sheetClose', 'searchInput',
     'searchClear', 'results', 'chips', 'sheetHint', 'preview', 'pvTime', 'pvSub',
     'pvDest', 'pvAlts', 'pvClose', 'btnGo', 'arriveCard', 'arriveAddr', 'arriveDone',
     'gpsGate', 'gpsAsk', 'gpsRetry', 'gpsLater', 'gpsGateText', 'settings', 'setClose', 'setVoice',
     'setVoiceMode', 'btnVoiceTest', 'setBase', 'setNight', 'setDemo', 'setDebug',
     'debugBox', 'toast', 'attrib', 'verLine', 'map', 'camChip', 'camDist',
     'lblHome', 'lblWork', 'setHome', 'setWork', 'trfChip', 'trfText',
     'setHandshake', 'hsBox', 'hsCode', 'hsQr', 'hsUrl', 'hsStatus', 'hsNew', 'camLimit',
     'limitSign', 'limitVal', 'setSpeedo', 'setHeading', 'setPitch'].forEach(function (id) { el[id] = $(id); });
  }

  function saveSettings() { U.store.set('tn.settings', settings); }

  function applyNight() {
    document.body.classList.toggle('night', !!settings.night);
  }

  function applySpeedo() {
    el.hud.classList.toggle('no-speedo', settings.speedo === false);
  }

  function applyView3d() {
    if (A.state !== 'nav') {
      M.resetNorth();
      return;
    }
    M.setPitch(settings.pitch3d ? 38 : 0);
  }

  /* ══════════════════════ GPS ══════════════════════ */
  function onGeo(pos, err) {
    if (settings.demo) return;
    if (err) {
      if (err.code === 1 && A.state === 'idle' && !A.dest) showGate('denied');
      updateGpsChip();
      return;
    }
    if (pos) handlePos(pos);
  }

  function handlePos(pos) {
    A.lastPos = pos;
    A.lastFixAt = Date.now();
    A.gpsLostSaid = false;
    if (A.gateShown) hideGate();

    if (A.state === 'nav') {
      /* курс в навигации считаем по маршруту и сглаживаем — сырой GPS-курс даёт тремор */
      M.setAccuracy(pos, pos.acc);
      var snap = GD.update(pos);
      if (snap) renderNav(snap, pos);
      speedVal.textContent = String(Math.max(0, Math.round((pos.speed || 0) * 3.6)));
    } else {
      if (pos.heading != null && (pos.speed || 0) > 1) {
        A.freeHeading = A.freeHeading == null ? pos.heading : smoothAngle(A.freeHeading, pos.heading, 0.25);
      }
      M.setCar(pos, A.freeHeading, pos.acc);
      speedVal.textContent = String(Math.max(0, Math.round((pos.speed || 0) * 3.6)));
      if (A.firstFix) {
        A.firstFix = false;
        M.map.setView([pos.lat, pos.lon], 16, { animate: false });
      } else if (M.followMode) {
        M.follow(pos, M.map.getZoom());
      }
    }
    updateGpsChip();
  }

  function updateGpsChip() {
    var p = A.lastPos, e = G.err, age = A.lastFixAt ? Date.now() - A.lastFixAt : 1e9;
    el.gpsChip.classList.remove('ok', 'warn');
    if (settings.demo) {
      el.gpsChip.classList.add('ok');
      gpsText.textContent = 'Демо';
      return;
    }
    if (p && age < 8000) {
      el.gpsChip.classList.add('ok');
      gpsText.textContent = p.acc ? Math.round(p.acc) + ' м' : 'GPS';
    } else if (e && e.code === 1) {
      gpsText.textContent = 'GPS выкл';
    } else if (e) {
      el.gpsChip.classList.add('warn');
      gpsText.textContent = e.code === 3 ? 'нет сигнала' : 'GPS…';
    } else {
      el.gpsChip.classList.add('warn');
      gpsText.textContent = 'GPS…';
    }
  }

  function showGate(reason) {
    if (A.gateShown || settings.demo) return;
    A.gateShown = true;
    el.gpsGateText.textContent = reason === 'denied'
      ? 'Доступ к геолокации запрещён. Разрешите его для этого сайта и нажмите «Проверить ещё раз».'
      : 'Браузер машины отдаёт свои координаты сайту, но только после разрешения. Нажмите кнопку и подтвердите запрос, который появится сверху экрана.';
    el.gpsGate.classList.remove('hidden');
  }

  function hideGate() {
    A.gateShown = false;
    el.gpsGate.classList.add('hidden');
  }

  /* ══════════════════════ поиск ══════════════════════ */
  function openSheet() {
    el.sheet.classList.remove('hidden');
    el.searchInput.value = '';
    el.searchClear.classList.add('hidden');
    el.results.innerHTML = '';
    renderChips();
    showRecents();
    setTimeout(function () { try { el.searchInput.focus(); } catch (e) {} }, 80);
  }

  function closeSheet() { el.sheet.classList.add('hidden'); A.pickFor = null; }

  function showRecents() {
    if (!A.recents.length) {
      el.results.innerHTML = '<div class="res"><div class="ic">🔎</div><div class="tx">' +
        '<div class="t1">Введите адрес</div><div class="t2">Улица и дом, место или «55.75, 37.61»</div></div></div>';
      el.sheetHint.classList.remove('hidden');
      return;
    }
    el.sheetHint.classList.add('hidden');
    el.results.innerHTML = '<div class="tiny" style="padding:8px 14px 4px">Недавние</div>' +
      A.recents.map(function (r, i) {
        return rowHtml(r, i, 'rec');
      }).join('');
    bindRows('rec', A.recents);
  }

  function renderChips() {
    var chips = [];
    if (A.recents.length) {
      chips.push({ label: '🕘 Недавние', action: 'recents' });
    }
    chips.push({ label: '🏠 Дом', action: 'home' });
    chips.push({ label: '💼 Работа', action: 'work' });
    chips.push({ label: '📍 Центр карты', action: 'center' });
    if (A.lastPos) chips.push({ label: '🚗 Я здесь', action: 'here' });

    el.chips.innerHTML = chips.map(function (c) {
      return '<button class="chip" data-act="' + c.action + '">' + c.label + '</button>';
    }).join('');
    Array.prototype.forEach.call(el.chips.querySelectorAll('.chip'), function (b) {
      b.addEventListener('click', function () {
        var act = b.getAttribute('data-act');
        if (act === 'recents') { if (A.recents.length) showRecents(); }
        if (act === 'home') { if (A.places.home) chooseDest(A.places.home); else pickPlace('home'); }
        if (act === 'work') { if (A.places.work) chooseDest(A.places.work); else pickPlace('work'); }
        if (act === 'center') {
          var c = M.map.getCenter();
          chooseDest({ lat: c.lat, lon: c.lng, title: 'Центр карты', sub: '' });
        }
        if (act === 'here' && A.lastPos) {
          chooseDest({ lat: A.lastPos.lat, lon: A.lastPos.lon, title: 'Моё местоположение', sub: '' });
        }
      });
    });
  }

  function rowHtml(r, i, kind) {
    return '<button class="res" data-k="' + kind + '" data-i="' + i + '">' +
      '<div class="ic">' + (r.icon || '📍') + '</div>' +
      '<div class="tx"><div class="t1">' + U.escape(r.title) + '</div>' +
      '<div class="t2">' + U.escape(r.sub || '') + '</div></div>' +
      (r.d ? '<div class="km">' + U.fmtDist(r.d) + '</div>' : '') +
      '</button>';
  }

  function bindRows(kind, list) {
    Array.prototype.forEach.call(el.results.querySelectorAll('.res[data-k]'), function (b) {
      b.addEventListener('click', function () {
        var i = +b.getAttribute('data-i');
        if (kind === 'rec') chooseDest(list[i]);
        else chooseDest(list[i]);
      });
    });
  }

  function quickIntent(q) {
    var s = String(q || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
    if (/^(домой|дом|дома)$/.test(s)) {
      if (A.places.home) { chooseDest(A.places.home); return true; }
      toast('Дом не задан: Настройки → Дом');
      return true;
    }
    if (/^(на работу|работа|работу|работе)$/.test(s)) {
      if (A.places.work) { chooseDest(A.places.work); return true; }
      toast('Работа не задана: Настройки → Работа');
      return true;
    }
    if (/^(я здесь|мое местоположение|моё местоположение|тут|где я)$/.test(s)) {
      if (A.lastPos) {
        chooseDest({ lat: A.lastPos.lat, lon: A.lastPos.lon, title: 'Моё местоположение', sub: '' });
        return true;
      }
      toast('GPS ещё не поймал координаты');
      return true;
    }
    if (/^(центр карты|центр)$/.test(s)) {
      var c = M.map.getCenter();
      chooseDest({ lat: c.lat, lon: c.lng, title: 'Центр карты', sub: '' });
      return true;
    }
    return false;
  }

  function runSearch(q) {
    if (quickIntent(q)) return;
    if (importYandexLink(q)) return;
    if (isYandexText(q)) {
      el.sheetHint.classList.add('hidden');
      el.results.innerHTML = '<div class="res"><div class="ic">🗺</div><div class="tx">' +
        '<div class="t1">Ссылка Яндекс.Карт без точек маршрута</div>' +
        '<div class="t2">Постройте маршрут в Яндекс.Картах и нажмите «Поделиться маршрутом»</div></div></div>';
      return;
    }
    var seq = ++A.searchSeq;
    el.sheetHint.classList.add('hidden');
    el.results.innerHTML = '<div class="res"><div class="ic">⏳</div><div class="tx">' +
      '<div class="t1">Ищем «' + U.escape(q) + '»…</div></div></div>';
    S.query(q, A.lastPos).then(function (list) {
      if (seq !== A.searchSeq) return;
      if (!list.length) {
        el.results.innerHTML = '<div class="res"><div class="ic">🤷</div><div class="tx">' +
          '<div class="t1">Ничего не найдено</div><div class="t2">Попробуйте иначе: «улица, дом, город»</div></div></div>';
        return;
      }
      A._searchResults = list;
      el.results.innerHTML = list.map(function (r, i) { return rowHtml(r, i, 'q'); }).join('');
      bindRows('q', list);
    });
  }

  function pickPlace(kind) {
    A.pickFor = kind;
    el.sheetHint.textContent = 'Выберите адрес для «' + (kind === 'home' ? 'Дом' : 'Работа') + '»';
    el.sheetHint.classList.remove('hidden');
    try { el.searchInput.focus(); } catch (e) {}
  }

  function savePlace(kind, r) {
    A.places[kind] = { lat: r.lat, lon: r.lon, title: r.title, sub: r.sub || '' };
    U.store.set('tn.places', A.places);
    A.pickFor = null;
    refreshPlaces();
    toast((kind === 'home' ? 'Дом' : 'Работа') + ': ' + r.title, 3200);
  }

  function refreshPlaces() {
    var h = A.places.home, w = A.places.work;
    el.lblHome.textContent = h ? ('Дом: ' + h.title) : 'Дом — не задан';
    el.lblWork.textContent = w ? ('Работа: ' + w.title) : 'Работа — не задана';
  }

  function onPhoneRoute(text) {
    if (!text || A.pickFor) return;
    A.autoGo = true;

    var res = importYandexLink(text, true);
    if (res === 'pending') { V.chime('turn'); return; }
    if (res) {
      V.chime('turn');
      toast('Маршрут с телефона получен', 2500);
      return;
    }

    if (isYandexText(text)) {
      A.autoGo = false;
      toast('Ссылка Яндекс.Карт не содержит точек маршрута. Нажмите «Поделиться маршрутом».', 6500);
      return;
    }

    var c = S._parseCoords(text);
    if (c) {
      A.via = [];
      A.dest = { lat: c.lat, lon: c.lon, title: c.title, sub: 'с телефона' };
      closeSheet();
      buildRoute();
      V.chime('turn');
      toast('Маршрут с телефона получен', 2500);
      return;
    }

    S.query(text, A.lastPos).then(function (list) {
      if (!list || !list[0]) { A.autoGo = false; return; }
      V.chime('turn');
      toast('Маршрут с телефона получен', 2500);
      A.via = [];
      chooseDest(list[0]);
    });
  }

  function updateHandshakeUi() {
    if (!TN.handshake || !el.hsCode) return;
    var h = TN.handshake;
    el.hsCode.textContent = h.channel || '—';
    var qr = h.qrUrl();
    if (el.hsQr.getAttribute('src') !== qr) el.hsQr.src = qr;
    if (el.hsUrl) el.hsUrl.textContent = 'Телефон: ' + h.sendUrl();
    el.hsStatus.textContent = !h.enabled
      ? 'Выключено'
      : (h.connected ? 'Связь с релеем есть — можно отправлять с телефона.'
                     : 'Подключаюсь к релею…');
    el.hsBox.classList.toggle('off', !h.enabled);
  }

  function chooseDest(r) {
    if (A.pickFor) { savePlace(A.pickFor, r); closeSheet(); return; }
    A.via = [];
    A.dest = { lat: r.lat, lon: r.lon, title: r.title, sub: r.sub || '' };
    addRecent(A.dest);
    closeSheet();
    buildRoute();
  }

  function addRecent(d) {
    A.recents = A.recents.filter(function (r) {
      return U.dist(r, d) > 40;
    });
    A.recents.unshift({ lat: d.lat, lon: d.lon, title: d.title, sub: d.sub, icon: '🕘' });
    A.recents = A.recents.slice(0, 8);
    U.store.set('tn.recent', A.recents);
  }

  /* ══════════════════════ маршрут ══════════════════════ */
  /* Ссылки Яндекс.Карт / Навигатора.
     rtext — точки маршрута: lat,lon~lat,lon (широта, долгота).
     ll, pt, poi[point], whatshere[point] — наоборот: lon,lat.
     Короткие ссылки (/maps/-/…, clck.ru/…) разворачиваются отдельно. */
  function parseQuery(str) {
    var qs = String(str || '').split('#')[0].split('?')[1] || '';
    var q = {};
    qs.split('&').forEach(function (kv) {
      if (!kv) return;
      var i = kv.indexOf('=');
      var k = i < 0 ? kv : kv.slice(0, i);
      var v = i < 0 ? '' : kv.slice(i + 1);
      try { k = decodeURIComponent(k.replace(/\+/g, ' ')); } catch (e) {}
      try { v = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e) {}
      q[k] = v;
    });
    return q;
  }

  function parsePair(s) {
    var arr = String(s || '').trim().replace(/^\*/, '').split(',');
    if (arr.length < 2) return null;
    var lat = parseFloat(arr[0]), lon = parseFloat(arr[1]);
    if (!isFinite(lat) || !isFinite(lon)) return null;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    return { lat: lat, lon: lon };
  }

  function parseLonLat(s) {
    var arr = String(s || '').trim().replace(/^\*/, '').split(',');
    if (arr.length < 2) return null;
    return parsePair(arr[1] + ',' + arr[0]);
  }

  function isYandexText(text) {
    return /(?:https?:\/\/|yandexmaps:\/\/|yandexnavi:\/\/)[^\s"'<>]*(?:yandex|clck\.ru)/i.test(String(text || ''));
  }

  function parseYandexLink(str) {
    var m = String(str || '').match(/(?:https?:\/\/|yandexmaps:\/\/|yandexnavi:\/\/)[^\s"'<>]+/i);
    if (!m) return null;
    var url = m[0].replace(/[.,;:!?)\]}»]+$/, '');
    if (!/yandex|clck\.ru/i.test(url)) return null;

    var q = parseQuery(url);
    var isShort = /\/maps\/-\/[A-Za-z0-9_-]+/i.test(url) ||
                  /^https?:\/\/(?:www\.)?clck\.ru\//i.test(url);

    if (q.rtext) {
      var pts = q.rtext.split('~').map(parsePair).filter(Boolean);
      if (pts.length) return { points: pts, raw: url };
    }

    /* Яндекс.Навигатор: build_route_on_map / show_route */
    if (q.lat_to != null && q.lon_to != null) {
      var pts2 = [];
      if (q.lat_from != null && q.lon_from != null) {
        var fr = parsePair(q.lat_from + ',' + q.lon_from);
        if (fr) pts2.push(fr);
      }
      var to = parsePair(q.lat_to + ',' + q.lon_to);
      if (to) { pts2.push(to); return { points: pts2, raw: url }; }
    }

    /* Конкретное место / организация */
    var single = q['poi[point]'] || q['whatshere[point]'] ||
                 (q.pt && q.pt.indexOf('~') === -1 ? q.pt : '');
    if (single) {
      var poi = parseLonLat(single);
      if (poi) return { points: [poi], raw: url };
    }

    if (q.text) return { query: q.text, raw: url };

    if (q.ll) {
      var c = parseLonLat(q.ll);
      if (c) return { points: [c], raw: url };
    }

    if (isShort) return { short: url, raw: url };
    return null;
  }

  function applyYandex(p, autoPick) {
    if (p.query) {
      el.searchInput.value = p.query;
      if (autoPick) {
        S.query(p.query, A.lastPos).then(function (list) {
          if (list && list[0]) chooseDest(list[0]);
        });
      } else {
        runSearch(p.query);
      }
      return;
    }
    var pts = p.points || [];
    if (!pts.length) return;
    var dest = pts[pts.length - 1];
    A.via = pts.length > 2 ? pts.slice(1, -1) : [];
    A.dest = {
      lat: dest.lat, lon: dest.lon,
      title: 'Точка из Яндекс.Карт',
      sub: pts.length > 1 ? 'точек: ' + pts.length : ''
    };
    closeSheet();
    toast(A.via.length
      ? 'Маршрут из Яндекса, промежуточных точек: ' + A.via.length
      : 'Маршрут из Яндекс.Карт', 2600);
    buildRoute();
    refineDestTitle(A.dest);
  }

  /* Подтягиваем человеческий адрес вместо «Точка из Яндекс.Карт» */
  function refineDestTitle(dest) {
    if (!dest || !S.reverse) return;
    S.reverse(dest).then(function (name) {
      if (!name || A.dest !== dest || dest.title !== 'Точка из Яндекс.Карт') return;
      dest.title = name;
      if (A.state === 'preview') renderPreview();
      var last = U.store.get('tn.last', null);
      if (last && last.dest && last.dest.lat === dest.lat && last.dest.lon === dest.lon) {
        last.dest.title = name;
        U.store.set('tn.last', last);
      }
    });
  }

  function resolveShortYandex(shortUrl, autoPick) {
    if (A._expanding) return;
    A._expanding = true;
    toast('Разбираю ссылку Яндекс.Карт…', 3500);
    U.expandUrl(shortUrl).then(function (full) {
      A._expanding = false;
      var p = parseYandexLink(full);
      if (!p || p.short) throw new Error('bad link');
      applyYandex(p, autoPick);
      if (autoPick) V.chime('turn');
      toast(autoPick ? 'Маршрут с телефона получен' : 'Маршрут из Яндекс.Карт', 2500);
    }).catch(function () {
      A._expanding = false;
      if (autoPick) A.autoGo = false;
      toast('Не удалось разобрать короткую ссылку. Откройте её в Яндекс.Картах и скопируйте адрес из строки браузера.', 7000);
    });
  }

  function importYandexLink(text, autoPick) {
    var p = parseYandexLink(text);
    if (!p) return false;
    if (p.short) { resolveShortYandex(p.short, autoPick); return 'pending'; }
    applyYandex(p, autoPick);
    return true;
  }

  function updateTraffic() {
    try {
      var b = M.map.getBounds();
      var view = [
        b.getWest().toFixed(4), b.getNorth().toFixed(4),
        b.getEast().toFixed(4), b.getSouth().toFixed(4)
      ].join(',');
      var z = Math.round(M.map.getZoom());
      U.getJson('https://jam.api.2gis.com/scores?view=' + encodeURIComponent(view) + '&z=' + z, 8000)
        .then(function (j) {
          var p = (j.projects || [])[0];
          if (!p) { el.trfChip.classList.add('hidden'); return; }
          var s = p.score;
          A.trfScore = s;
          A.trfCity = p.name;
          el.trfText.textContent = 'Пробки ' + s;
          el.trfChip.classList.remove('ok', 'warn', 'bad');
          el.trfChip.classList.add(s <= 3 ? 'ok' : (s <= 6 ? 'warn' : 'bad'));
          el.trfChip.classList.remove('hidden');
        })
        .catch(function () {});
    } catch (e) {}
  }

  function buildRoute() {
    if (!A.dest) return;
    note('buildRoute');
    var from = A.lastPos;
    if (settings.demo && !from) from = demoFallbackPos();
    if (!from) {
      var c = M.map.getCenter();
      from = { lat: c.lat, lon: c.lng };
      if (!A._warnedNoGps) {
        A._warnedNoGps = true;
        toast('Нет GPS — маршрут от центра карты');
      }
    }
    A.state = 'loading';
    toast('Строим маршрут…', 1400);
    R.build(from, A.dest, A.via).then(function (routes) {
      A.routes = routes;
      A.active = 0;
      M.showRoutes(routes, 0);
      M.fitRoutes(routes, 0);
      renderPreview();
      el.preview.classList.remove('hidden');
      el.searchbar.classList.add('hidden');
      A.state = 'preview';
      if (A.autoGo) {
        A.autoGo = false;
        var still = !A.lastPos || (A.lastPos.speed || 0) < 3;
        if (still) setTimeout(function () { if (A.state === 'preview') startNav(); }, 1500);
      }
      if (GD.moves) { /* noop */ }
    }).catch(function (e) {
      A.state = 'idle';
      el.searchbar.classList.remove('hidden');
      toast('Не удалось построить маршрут. Проверьте интернет.');
      console.error(e);
    });
  }

  function renderPreview() {
    var routes = A.routes, i = A.active, r = routes[i];
    el.pvTime.textContent = U.fmtDur(r.duration);
    el.pvSub.textContent = U.fmtDist(r.distance) + ' · прибытие в ' + U.fmtClock(Date.now() + r.duration * 1000);
    el.pvDest.textContent = 'до ' + A.dest.title;
    el.pvAlts.innerHTML = routes.map(function (rr, k) {
      var cls = k === i ? 'alt on' : 'alt';
      return '<button class="' + cls + '" data-i="' + k + '">' +
        '<div class="a1">' + U.fmtDur(rr.duration) + '</div>' +
        '<div class="a2">' + U.fmtDist(rr.distance) + (k === 0 ? ' · быстрый' : ' · альтернатива') + '</div>' +
        '</button>';
    }).join('');
    Array.prototype.forEach.call(el.pvAlts.querySelectorAll('.alt'), function (b) {
      b.addEventListener('click', function () {
        A.active = +b.getAttribute('data-i');
        M.showRoutes(A.routes, A.active);
        M.fitRoutes(A.routes, A.active);
        renderPreview();
      });
    });
  }

  function startNav() {
    if (!A.routes.length) return;
    note('startNav');
    V.prime();
    A.state = 'nav';
    A.offRoute = false;
    A.rerouting = false;
    A.zooming = false;
    clearZoomTimer();
    if (A.rerouteRetry) { clearTimeout(A.rerouteRetry); A.rerouteRetry = null; }
    el.preview.classList.add('hidden');
    el.searchbar.classList.add('hidden');
    el.banner.classList.remove('hidden');
    el.hud.classList.remove('hidden');
    el.arriveCard.classList.add('hidden');

    M.showRoutes(A.routes, A.active);
    M.setFollow(true);
    GD.start(A.routes[A.active], A.dest);
    GD.onArrive = onArrive;
    GD.onOffRoute = onOffRoute;
    if (settings.demo) { GD.progress = 0; GD.hint = 0; A.demoD = 0; }

    startMotion();
    M.setPitch(settings.pitch3d ? 38 : 0);

    var p = A.lastPos || (settings.demo ? demoFallbackPos() : null);
    if (settings.demo && GD.route) {
      var sp = U.pointAt(GD.route.coords, GD.route.cum, 0);
      var fp = { lat: sp.lat, lon: sp.lon, acc: 5, speed: 14, heading: null, ts: Date.now() };
      var s0 = GD.update(fp);
      if (s0) renderNav(s0, fp);
      M.follow(fp, 16);
    } else if (p) {
      var s = GD.update(p);
      if (s) renderNav(s, p);
      M.follow(p, 16);
    }

    V.say({ bank: ['route_built', 'go'], text: 'Маршрут построен. Поехали.' });
    V.preload();
    U.store.set('tn.last', { dest: A.dest, via: A.via, ts: Date.now(), nav: true });
    if (settings.demo) startDemo();
  }

  function stopNav() {
    note('stopNav');
    stopMotion();
    M.resetNorth();
    GD.stop();
    A.state = 'idle';
    A.rerouting = false;
    A.offRoute = false;
    A.zooming = false;
    clearZoomTimer();
    A.motion.freeLook = false;
    A.motion.returning = false;
    if (A.rerouteRetry) { clearTimeout(A.rerouteRetry); A.rerouteRetry = null; }
    el.banner.classList.add('hidden');
    el.hud.classList.add('hidden');
    el.camChip.classList.add('hidden');
    el.limitSign.classList.add('hidden');
    el.speedVal.classList.remove('over');
    el.searchbar.classList.remove('hidden');
    M.clearRoutes();
    U.store.del('tn.last');
    V.stop();
    if (settings.demo) stopDemo();
  }

  function onArrive() {
    note('onArrive remain=' + Math.round(GD.route ? GD.route.total - GD.progress : -1));
    stopMotion();
    M.resetNorth();
    var title = A.dest ? A.dest.title : '';
    A.state = 'idle';
    A.offRoute = false;
    A.zooming = false;
    clearZoomTimer();
    A.motion.freeLook = false;
    A.motion.returning = false;
    if (A.rerouteRetry) { clearTimeout(A.rerouteRetry); A.rerouteRetry = null; }
    el.banner.classList.add('hidden');
    el.hud.classList.add('hidden');
    el.camChip.classList.add('hidden');
    el.limitSign.classList.add('hidden');
    el.speedVal.classList.remove('over');
    el.searchbar.classList.remove('hidden');
    el.arriveAddr.textContent = title;
    el.arriveCard.classList.remove('hidden');
    M.clearRoutes();
    U.store.del('tn.last');
    if (settings.demo) stopDemo();
  }

  function onOffRoute() {
    note('offRoute');
    if (A.rerouting || A.rerouteRetry) return;
    A.rerouting = true;
    A.offRoute = true;
    V.say({ bank: ['off_route', 'rerouting'], text: 'Вы отклонились от маршрута. Перестраиваю маршрут.' });
    setTimeout(function () { doReroute(); }, 700);
  }

  /* Оставляем только те via-точки, которые ещё впереди по старому маршруту */
  function futureVia() {
    var old = A.routes[A.active];
    if (!old || !A.via.length) return A.via.slice();
    var base = Math.max(0, GD.progress || 0);
    return A.via.filter(function (v) {
      var pr = U.projectOnLine(old.coords, old.cum, v, 0);
      return !pr || pr.progress > base + 80;
    });
  }

  function resetMotionToRoute() {
    var m = A.motion;
    m.progress = GD.progress || 0;
    m.targetProgress = m.progress;
    m.fromP = m.progress;
    m.toP = m.progress;
    m.t0 = performance.now();
    m.dur = 1;
    m.lastFix = 0;
    m.lastRender = 0;
    m.lastCenter = null;
    m.lastAppliedZoom = 0;
    m.freeLook = false;
    m.returning = false;
    m.freeLookUntil = 0;
    m.speed = A.lastPos ? (A.lastPos.speed || 0) : 0;
    var h0 = routeHeadingAt(m.progress);
    m.heading = h0;
    m.bearing = h0;
    m.appliedBearing = null;
    if (settings.headingUp) M.setBearing(-h0);
  }

  function doReroute() {
    if (A.state !== 'nav') { A.rerouting = false; return; }
    if (!GD.off) { A.rerouting = false; GD.rerouting = false; A.offRoute = false; return; }
    var from = A.lastPos;
    if (!from || !A.dest) { A.rerouting = false; GD.rerouting = false; return; }
    var via = futureVia();
    R.build(from, A.dest, via).then(function (routes) {
      if (!routes || !routes[0]) throw new Error('no route');
      A.via = via;
      A.routes = routes;
      A.active = 0;
      M.showRoutes(routes, 0);
      GD.start(routes[0], A.dest);
      GD.graceUntil = Date.now() + 4000;
      GD.onArrive = onArrive;
      GD.onOffRoute = onOffRoute;
      resetMotionToRoute();
      A.offRoute = false;
      U.store.set('tn.last', { dest: A.dest, via: A.via, ts: Date.now(), nav: true });
      V.say({ bank: ['rerouted'], text: 'Маршрут перестроен' });
      setTimeout(function () { A.rerouting = false; }, 1200);
    }).catch(function () {
      A.rerouting = false;
      GD.rerouting = false;
      A.offRoute = true;
      if (!A.rerouteRetry) {
        A.rerouteRetry = setTimeout(function () {
          A.rerouteRetry = null;
          if (A.state === 'nav' && A.offRoute && GD.off) doReroute();
        }, 5000);
      }
    });
  }

  function renderNav(s, pos) {
    if (!s) return;
    if (s.arrived) return;

    if (s.off != null) A.offRoute = s.off > 45;

    var info = s.next.info;
    el.bnArrow.innerHTML = iconSvg(info);
    el.bnDist.textContent = U.fmtDist(s.next.dist);
    el.bnStreet.textContent = s.next.street || info.text;
    if (s.after) {
      el.bnNext.textContent = 'затем ' + s.after.info.short + (s.after.street ? ' на ' + s.after.street : '');
    } else {
      el.bnNext.textContent = '';
    }

    var overLimit = !!(s.cam && s.cam.limit && s.cam.over != null && s.cam.over >= 19);
    if (s.cam && s.cam.limit) {
      el.limitSign.classList.remove('hidden');
      el.limitVal.textContent = s.cam.limit;
      el.limitSign.classList.toggle('over', overLimit);
      el.speedVal.classList.toggle('over', overLimit);
    } else {
      el.limitSign.classList.add('hidden');
      el.limitSign.classList.remove('over');
      el.speedVal.classList.remove('over');
    }

    if (s.cam) {
      el.camChip.classList.remove('hidden');
      el.camDist.textContent = U.fmtDist(s.cam.dist);
      if (s.cam.limit) {
        if (s.cam.over != null && s.cam.over >= 19) {
          el.camLimit.textContent = '· ' + s.cam.limit + ' → +' + s.cam.over;
          el.camChip.classList.add('over');
        } else {
          el.camLimit.textContent = '· ' + s.cam.limit;
          el.camChip.classList.remove('over');
        }
      } else {
        el.camLimit.textContent = 'камера';
        el.camChip.classList.remove('over');
      }
    } else {
      el.camChip.classList.add('hidden');
      el.camChip.classList.remove('over');
    }

    el.etaTime.textContent = U.fmtClock(Date.now() + s.remainTime * 1000);
    el.etaSub.textContent = U.fmtDist(s.remain) + ' · ' + U.fmtDur(s.remainTime);

    var mt = A.motion;
    var nowMs = performance.now();
    mt.fromP = mt.progress;
    mt.toP = s.progress;
    mt.dur = mt.lastFix ? Math.max(0.35, Math.min(2, (nowMs - mt.lastFix) / 1000)) : 1;
    mt.t0 = nowMs;
    mt.lastFix = nowMs;
    mt.speed = pos.speed || 0;
    mt.targetZoom = M.zoomForSpeed(pos.speed);
  }

  function iconSvg(info) {
    if (info.icon === 'roundabout') {
      return '<svg viewBox="0 0 100 100">' +
        '<path d="M50 12a38 38 0 1 0 27 11" fill="none" stroke="currentColor" stroke-width="11" stroke-linecap="round"/>' +
        '<path d="M79 4l14 19-23 6z" fill="currentColor"/></svg>';
    }
    if (info.icon === 'arrive') {
      return '<svg viewBox="0 0 100 100">' +
        '<path d="M30 6v88" stroke="currentColor" stroke-width="9" stroke-linecap="round"/>' +
        '<path d="M36 10h46L70 32l12 22H36z" fill="currentColor"/></svg>';
    }
    return '<svg viewBox="0 0 100 100" style="transform:rotate(' + info.rot + 'deg)">' +
      '<path d="M50 4 L84 50 H64 V96 H36 V50 H16 Z" fill="currentColor"/></svg>';
  }

  /* ══════════════════════ плавное движение ══════════════════════ */
  function smoothAngle(from, to, k) {
    return (from + U.angleDiff(from, to) * k + 360) % 360;
  }

  function clearZoomTimer() {
    if (A.zoomTimer) { clearTimeout(A.zoomTimer); A.zoomTimer = null; }
  }

  function routeHeadingAt(prog) {
    if (!GD.route) return 0;
    var a = U.pointAt(GD.route.coords, GD.route.cum, prog);
    var b = U.pointAt(GD.route.coords, GD.route.cum, Math.min(prog + 25, GD.route.total));
    return (a && b && U.dist(a, b) > 2) ? U.bearing(a, b) : 0;
  }

  /* setView без «пользовательского» зума: не будим обработчики zoomstart/zoomend */
  function mapView(center, zoom) {
    A.motion.autoZoom = true;
    try { M.map.setView(center, zoom, { animate: false }); }
    finally { A.motion.autoZoom = false; }
  }

  /* Ведение карты: обычный follow, свободный просмотр и плавный возврат */
  function followView(center, targetZoom) {
    var m = A.motion;
    var now = Date.now();

    if (m.freeLook) {
      if (now < m.freeLookUntil) return;
      m.freeLook = false;
      m.returning = true;
      m.returnFrom = M.map.getCenter();
      m.returnFromZoom = M.map.getZoom();
      m.returnT0 = now;
      M.setFollow(true);
      toast('Возвращаюсь к маршруту', 1800);
    }

    if (m.returning) {
      var k = Math.min(1, (now - m.returnT0) / 1200);
      var e = k * k * (3 - 2 * k);
      var c0 = m.returnFrom;
      var lat = c0.lat + (center.lat - c0.lat) * e;
      var lng = c0.lng + (center.lon - c0.lng) * e;
      var z = m.returnFromZoom + (targetZoom - m.returnFromZoom) * e;
      m.zoom = z;
      mapView([lat, lng], z);
      if (k >= 1) {
        m.returning = false;
        m.lastCenter = { lat: center.lat, lon: center.lon };
        m.lastAppliedZoom = z;
      }
      return;
    }

    if (!M.followMode) return;
    m.zoom += (targetZoom - m.zoom) * 0.15;
    if (!m.lastCenter || U.dist(center, m.lastCenter) > 1.5 || Math.abs(m.zoom - m.lastAppliedZoom) > 0.03) {
      m.lastCenter = { lat: center.lat, lon: center.lon };
      m.lastAppliedZoom = m.zoom;
      mapView([center.lat, center.lon], m.zoom);
    }
  }
  function startMotion() {
    var m = A.motion;
    if (m.active) return;
    m.active = true;
    m.progress = GD.progress || 0;
    m.targetProgress = m.progress;
    m.fromP = m.progress;
    m.toP = m.progress;
    var h0 = routeHeadingAt(m.progress);
    m.heading = h0;
    m.bearing = h0;
    m.appliedBearing = null;
    if (settings.headingUp) M.setBearing(-h0);
    m.t0 = performance.now();
    m.dur = 1;
    m.lastFix = 0;
    m.speed = 0;
    m.zoom = M.map.getZoom();
    m.targetZoom = m.zoom;
    m.lastTs = 0;
    m.lastRender = 0;
    m.lastCenter = null;
    m.lastAppliedZoom = 0;
    m.freeLook = false;
    m.returning = false;
    m.freeLookUntil = 0;
    m.raf = requestAnimationFrame(motionTick);
  }

  function stopMotion() {
    var m = A.motion;
    m.active = false;
    if (m.raf) cancelAnimationFrame(m.raf);
    m.raf = 0;
  }

  function motionTick(ts) {
    var m = A.motion;
    if (!m.active) return;
    if (!GD.route) { m.active = false; return; }
    if (A.zooming) { m.raf = requestAnimationFrame(motionTick); return; }
    if (!m.lastTs) m.lastTs = ts;
    var dt = Math.min(0.12, (ts - m.lastTs) / 1000);
    m.lastTs = ts;

    /* вне маршрута (или пока строим новый) машина едет по реальному GPS, а не по старой линии */
    if (A.offRoute || GD.off || A.rerouting) {
      var opos = A.lastPos || (settings.demo ? demoFallbackPos() : null);
      if (opos) {
        var oh = (opos.heading != null && (opos.speed || 0) > 1) ? opos.heading : m.heading;
        m.heading = smoothAngle(m.heading, oh, 0.2);
        m.speed = opos.speed || 0;
        m.targetZoom = M.zoomForSpeed(opos.speed);
        if (settings.headingUp) {
          m.bearing = m.heading;
          if (m.appliedBearing == null || Math.abs(U.angleDiff(m.appliedBearing, m.heading)) > 0.5) {
            m.appliedBearing = m.heading;
            M.setBearing(-m.heading);
          }
          M.setCar(opos, 0, opos.acc);
        } else {
          M.setCar(opos, m.heading, opos.acc);
        }
        followView({ lat: opos.lat, lon: opos.lon }, m.targetZoom);
      }
      m.raf = requestAnimationFrame(motionTick);
      return;
    }

    /* линейная интерполяция между GPS-точками + лёгкая экстраполяция */
    var k = m.dur > 0 ? (ts - m.t0) / (m.dur * 1000) : 1;
    if (!isFinite(k) || k < 0) k = 0;
    var prog;
    if (k < 1) {
      prog = m.fromP + (m.toP - m.fromP) * k;
    } else {
      var over = Math.max(0, (ts - m.t0) / 1000 - m.dur);
      prog = m.toP + Math.min(6, (m.speed || 0) * over);
    }
    m.progress = Math.max(0, Math.min(GD.route.total, prog));

    if (ts - m.lastRender >= 33) {
      m.lastRender = ts;
      var route = GD.route;
      var p = U.pointAt(route.coords, route.cum, m.progress);
      var p2 = U.pointAt(route.coords, route.cum, Math.min(m.progress + 30, route.total));
      if (p) {
        var hRoute = (p2 && U.dist(p, p2) > 3) ? U.bearing(p, p2) : m.heading;
        /* на месте и на совсем малой скорости курс не дёргаем */
        if ((m.speed || 0) > 1.0) m.heading = smoothAngle(m.heading, hRoute, 0.18);
        if (settings.headingUp) {
          m.bearing = m.heading;
          if (m.appliedBearing == null || Math.abs(U.angleDiff(m.appliedBearing, m.heading)) > 0.5) {
            m.appliedBearing = m.heading;
            M.setBearing(-m.heading);
          }
          M.setCar(p, 0, A.lastPos && A.lastPos.acc);
        } else {
          M.setCar(p, m.heading, A.lastPos && A.lastPos.acc);
        }
        var c = U.pointAt(route.coords, route.cum, Math.min(m.progress + 35, route.total)) || p;
        followView(c, m.targetZoom);
      }
    }
    m.raf = requestAnimationFrame(motionTick);
  }

  /* ══════════════════════ демо ══════════════════════ */
  function demoFallbackPos() {
    var c = M.map.getCenter();
    return { lat: c.lat, lon: c.lng, acc: 5, speed: 0, heading: 0, ts: Date.now() };
  }

  function startDemo() {
    stopDemo();
    A.demoD = GD.progress || 0;
    A.demoTimer = setInterval(function () {
      if (!settings.demo || A.state !== 'nav' || !GD.route) return;
      A.demoD += 14;
      if (A.demoD >= GD.route.total) A.demoD = GD.route.total - 1;
      var pt = U.pointAt(GD.route.coords, GD.route.cum, A.demoD);
      var pt2 = U.pointAt(GD.route.coords, GD.route.cum, Math.min(A.demoD + 12, GD.route.total));
      var hd = U.bearing(pt, pt2);
      handlePos({ lat: pt.lat, lon: pt.lon, acc: 5, speed: 14, heading: hd, ts: Date.now() });
    }, 1000);
  }

  function stopDemo() {
    if (A.demoTimer) clearInterval(A.demoTimer);
    A.demoTimer = null;
  }

  function setDemo(on) {
    note('demo=' + on);
    settings.demo = !!on;
    saveSettings();
    if (on) {
      hideGate();
      A.firstFix = true;
      handlePos(demoFallbackPos());
      if (A.state === 'nav') startDemo();
      toast('Демо: машина поедет по маршруту сама');
    } else {
      stopDemo();
      A.firstFix = true;
      G.start();
    }
  }

  /* ══════════════════════ настройки ══════════════════════ */
  function openSettings() {
    el.setHandshake.checked = settings.handshake !== false;
    updateHandshakeUi();
    el.setVoice.checked = !!settings.voice;
    el.setVoiceMode.value = settings.voiceMode;
    el.setBase.value = settings.base;
    el.setNight.checked = !!settings.night;
    el.setSpeedo.checked = settings.speedo !== false;
    el.setHeading.checked = settings.headingUp !== false;
    el.btnNorth.classList.toggle('active', settings.headingUp !== false);
    el.setPitch.checked = !!settings.pitch3d;
    el.setDemo.checked = !!settings.demo;
    el.setDebug.checked = !!settings.debug;
    el.debugBox.classList.toggle('hidden', !settings.debug);
    refreshPlaces();
    el.settings.classList.remove('hidden');
  }

  function bindUI() {
    el.verLine.textContent = 'Версия 1.0 · ' + (window.isSecureContext ? 'HTTPS' : 'http — GPS не даст координаты');

    el.btnSearch.addEventListener('click', openSheet);
    el.sheetClose.addEventListener('click', closeSheet);
    el.pvClose.addEventListener('click', function () {
      el.preview.classList.add('hidden');
      el.searchbar.classList.remove('hidden');
      M.clearRoutes();
      A.state = 'idle';
    });
    el.btnGo.addEventListener('click', startNav);
    el.btnStop.addEventListener('click', stopNav);
    el.arriveDone.addEventListener('click', function () {
      el.arriveCard.classList.add('hidden');
    });

    var t = null;
    el.searchInput.addEventListener('input', function () {
      var q = this.value.trim();
      el.searchClear.classList.toggle('hidden', !q);
      clearTimeout(t);
      if (!q) { showRecents(); return; }
      if (q.length < 2) return;
      t = setTimeout(function () { runSearch(q); }, 350);
    });
    el.searchInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        var q = this.value.trim();
        if (q.length >= 2) {
          clearTimeout(t);
          if (quickIntent(q)) return;
          if (importYandexLink(q)) return;
          runSearch(q);
        }
      }
    });
    el.searchClear.addEventListener('click', function () {
      el.searchInput.value = '';
      el.searchClear.classList.add('hidden');
      showRecents();
      el.searchInput.focus();
    });

    el.btnRecenter.addEventListener('click', function () {
      var m = A.motion;
      m.freeLook = false;
      m.returning = false;
      m.lastCenter = null;
      m.lastAppliedZoom = 0;
      A.zooming = false;
      clearZoomTimer();
      M.setFollow(true);
      el.btnRecenter.classList.remove('off');
      var p = A.lastPos || (settings.demo ? demoFallbackPos() : null);
      if (p) {
        var z = A.state === 'nav' ? M.zoomForSpeed(p.speed || 0) : 16;
        m.zoom = z;
        m.targetZoom = z;
        if (A.state === 'nav') mapView([p.lat, p.lon], z);
        else M.map.setView([p.lat, p.lon], z, { animate: true });
      }
    });
    el.btnNorth.addEventListener('click', function () {
      settings.headingUp = settings.headingUp === false;
      saveSettings();
      el.setHeading.checked = settings.headingUp;
      if (!settings.headingUp) {
        M.setBearing(0);
      } else {
        A.motion.bearing = A.motion.heading;
        A.motion.appliedBearing = null;
        M.setBearing(-A.motion.heading);
      }
      el.btnNorth.classList.toggle('active', settings.headingUp);
      toast(settings.headingUp ? 'Карта по курсу' : 'Север вверху');
    });

    el.btnSettings.addEventListener('click', openSettings);
    el.setClose.addEventListener('click', function () { el.settings.classList.add('hidden'); });
    el.settings.addEventListener('click', function (e) {
      if (e.target === el.settings) el.settings.classList.add('hidden');
    });

    el.setVoice.addEventListener('change', function () {
      settings.voice = this.checked; V.enabled = this.checked; saveSettings();
    });
    el.setVoiceMode.addEventListener('change', function () {
      settings.voiceMode = this.value; V.mode = this.value; saveSettings();
    });
    el.setBase.addEventListener('change', function () {
      settings.base = this.value; M.setBase(this.value); saveSettings();
    });
    el.setNight.addEventListener('change', function () {
      settings.night = this.checked; applyNight(); saveSettings();
    });
    el.setSpeedo.addEventListener('change', function () {
      settings.speedo = this.checked; applySpeedo(); saveSettings();
    });
    el.setHeading.addEventListener('change', function () {
      settings.headingUp = this.checked;
      saveSettings();
      if (!this.checked) {
        M.setBearing(0);
      } else {
        A.motion.bearing = A.motion.heading;
        A.motion.appliedBearing = null;
        M.setBearing(-A.motion.heading);
      }
    });
    el.setPitch.addEventListener('change', function () {
      settings.pitch3d = this.checked;
      saveSettings();
      applyView3d();
    });
    el.setDemo.addEventListener('change', function () { setDemo(this.checked); });
    el.setHandshake.addEventListener('change', function () {
      settings.handshake = this.checked;
      saveSettings();
      if (!TN.handshake) return;
      TN.handshake.enabled = this.checked;
      if (this.checked) TN.handshake.connect();
      else TN.handshake.disconnect();
      updateHandshakeUi();
    });
    el.hsNew.addEventListener('click', function () {
      if (!TN.handshake) return;
      TN.handshake.rotate();
      updateHandshakeUi();
      toast('Новый код: ' + TN.handshake.channel, 3000);
    });
    el.setHome.addEventListener('click', function () {
      el.settings.classList.add('hidden');
      openSheet();
      pickPlace('home');
    });
    el.setWork.addEventListener('click', function () {
      el.settings.classList.add('hidden');
      openSheet();
      pickPlace('work');
    });
    el.setDebug.addEventListener('change', function () {
      settings.debug = this.checked;
      el.debugBox.classList.toggle('hidden', !this.checked);
      saveSettings();
    });
    el.btnVoiceTest.addEventListener('click', function () {
      V.prime();
      V.enabled = true;
      V.say({ bank: ['d_300', 'm_right'], text: 'Через 300 метров поверните направо' });
    });

    el.gpsAsk.addEventListener('click', function () {
      V.prime();
      G.ask();
      setTimeout(function () {
        if (A.lastPos && Date.now() - A.lastFixAt < 4000) hideGate();
      }, 1200);
    });
    el.gpsRetry.addEventListener('click', function () {
      G.start();
      toast('Проверяю GPS…');
      setTimeout(function () {
        if (A.lastPos && Date.now() - A.lastFixAt < 4000) { hideGate(); toast('GPS работает'); }
        else toast('Сигнала нет. Проверьте разрешение.');
      }, 2500);
    });
    el.gpsGate.addEventListener('click', function (e) {
      if (e.target === el.gpsGate) hideGate();
    });
    el.gpsLater.addEventListener('click', hideGate);
    el.trfChip.addEventListener('click', function () {
      if (A.trfScore == null) return;
      toast('Пробки: ' + A.trfScore + ' из 10' + (A.trfCity ? ' · ' + A.trfCity : '') + ' (2ГИС)', 2600);
    });
    el.gpsChip.addEventListener('click', function () {
      if (G.err && G.err.code === 1) showGate('denied');
      else if (A.lastPos) toast('GPS: точность ' + Math.round(A.lastPos.acc) + ' м, обновление ' +
        (G.interval ? (G.interval / 1000).toFixed(1) + ' с' : '—'));
      else showGate();
    });

    M.map.on('dragstart', function () {
      M.setFollow(false);
      el.btnRecenter.classList.add('off');
      if (A.state === 'nav') {
        var m = A.motion;
        if (!m.freeLook) toast('Свободный просмотр: 15 с, потом вернусь', 2600);
        m.freeLook = true;
        m.freeLookUntil = Date.now() + 15000;
        m.returning = false;
      }
    });
    M.map.on('zoomstart', function () {
      if (A.motion.autoZoom || A.state !== 'nav') return;
      var m = A.motion;
      A.zooming = true;
      m.zoom = M.map.getZoom();
      m.targetZoom = m.zoom;
      m.returning = false;
      if (!m.freeLook) {
        m.freeLook = true;
        m.freeLookUntil = Date.now() + 15000;
        M.setFollow(false);
        toast('Свободный просмотр: 15 с, потом вернусь', 2600);
      } else {
        m.freeLookUntil = Date.now() + 15000;
      }
      if (settings.pitch3d) M.setPitch(0);
      clearTimeout(A.zoomTimer);
      A.zoomTimer = setTimeout(function () {
        A.zooming = false;
        if (settings.pitch3d) M.setPitch(38);
      }, 3000);
    });
    M.map.on('zoomend', function () {
      if (A.motion.autoZoom || A.state !== 'nav') return;
      clearTimeout(A.zoomTimer);
      A.zoomTimer = null;
      A.zooming = false;
      A.motion.zoom = M.map.getZoom();
      A.motion.targetZoom = A.motion.zoom;
      A.motion.fromP = A.motion.progress;
      A.motion.toP = A.motion.progress;
      A.motion.t0 = performance.now();
      A.motion.dur = 1;
      if (settings.pitch3d) M.setPitch(38);
    });

    /* нельзя масштабировать страницу жестами */
    document.addEventListener('gesturestart', function (e) { e.preventDefault(); });
  }

  /* ══════════════════════ диагностика / тик ══════════════════════ */
  function tick() {
    updateGpsChip();

    var p = A.lastPos;
    if (A.state === 'nav' && p) {
      var age = Date.now() - A.lastFixAt;
      if (age > 9000 && !A.gpsLostSaid) {
        A.gpsLostSaid = true;
        V.say({ bank: ['gps_lost'], text: 'Нет сигнала GPS' });
      }
    }

    if (!el.settings.classList.contains('hidden')) updateHandshakeUi();

    if (settings.debug) {
      var lines = [];
      lines.push('secure: ' + window.isSecureContext);
      lines.push('gps err: ' + (G.err ? G.err.code + ' ' + (G.err.message || '') : '—'));
      if (p) {
        lines.push('lat/lon: ' + p.lat.toFixed(6) + ', ' + p.lon.toFixed(6));
        lines.push('точность: ' + Math.round(p.acc) + ' м');
        lines.push('скорость: ' + ((p.speed || 0) * 3.6).toFixed(1) + ' км/ч');
        lines.push('курс: ' + (p.heading == null ? '—' : Math.round(p.heading) + '°'));
        lines.push('возраст: ' + ((Date.now() - p.ts) / 1000).toFixed(1) + ' с');
        lines.push('интервал: ' + (G.interval ? (G.interval / 1000).toFixed(2) + ' с' : '—'));
      } else {
        lines.push('координат ещё нет');
      }
      if (GD.route) {
        lines.push('маршрут: ' + Math.round(GD.progress) + ' / ' + Math.round(GD.route.total) + ' м');
      }
      el.debugBox.textContent = lines.join('\n');
    }
  }

  /* ══════════════════════ восстановление маршрута ══════════════════════ */
  function restoreLast() {
    note('restoreCheck');
    var last = U.store.get('tn.last', null);
    if (!last || !last.nav || !last.dest) return;
    if (Date.now() - last.ts > 2 * 3600 * 1000) { U.store.del('tn.last'); return; }

    var tries = 0;
    var iv = setInterval(function () {
      if (A.state !== 'idle' || A.dest) { clearInterval(iv); return; }
      tries++;
      if (A.lastPos || settings.demo || tries > 12) {
        clearInterval(iv);
        A.dest = last.dest;
        A.via = last.via || [];
        toast('Восстанавливаю прошлый маршрут…', 1600);
        buildRoute();
        setTimeout(function () {
          if (A.state === 'preview') toast('Маршрут готов — нажмите «Поехали»', 2200);
        }, 1800);
      }
    }, 500);
  }

  /* ══════════════════════ тост ══════════════════════ */
  var toastTimer = null;
  function toast(text, ms) {
    el.toast.textContent = text;
    el.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.classList.add('hidden'); }, ms || 2400);
  }

  TN.app = A;
  TN.note = note;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
