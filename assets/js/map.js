/* Карта, маркеры, отрисовка маршрута. */
(function () {
  'use strict';
  var TN = window.TN = window.TN || {};

  var M = TN.map = {
    map: null,
    base: 'gis',
    layers: {},
    car: null,
    carEl: null,
    accCircle: null,
    destMarker: null,
    routeGroup: null,
    altGroup: null,
    followMode: true,
    _errCount: 0,
    onTileFail: null,

    init: function (base) {
      var map = this.map = L.map('map', {
        zoomControl: false,
        attributionControl: false,
        minZoom: 3,
        maxZoom: 18,
        zoomSnap: 0.25,
        zoomDelta: 0.5,
        fadeAnimation: false,
        zoomAnimation: false,
        inertia: true,
        rotate: true,
        bearing: 0,
        pitch: 0,
        rotateControl: false,
        touchRotate: false,
        shiftKeyRotate: false,
        pitchDrag: false
      }).setView([55.751, 37.618], 14);

      this.layers.gis = L.tileLayer(
        'https://tile{s}.maps.2gis.com/tiles?x={x}&y={y}&z={z}&v=1',
        { subdomains: ['0', '1', '2', '3'], maxZoom: 18, minZoom: 3, keepBuffer: 4, updateWhenZooming: false }
      );
      this.layers.osm = L.tileLayer(
        'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        { maxZoom: 19, minZoom: 3, keepBuffer: 4, updateWhenZooming: false }
      );

      var self = this;
      this.layers.gis.on('tileload', function () { self._errCount = 0; });
      this.layers.osm.on('tileload', function () { self._errCount = 0; });
      this.layers.gis.on('tileerror', function () {
        self._errCount++;
        if (self._errCount > 10) {
          self._errCount = 0;
          if (self.base === 'gis') {
            self.setBase('osm');
            if (self.onTileFail) self.onTileFail();
          }
        }
      });

      this.altGroup = L.layerGroup().addTo(map);
      this.routeGroup = L.layerGroup().addTo(map);

      var carHtml =
        '<div class="car-inner">' +
          '<svg viewBox="0 0 64 64">' +
            '<path d="M32 3 L53 57 L32 46 L11 57 Z" fill="#3b8bff" stroke="#ffffff" stroke-width="3.5" stroke-linejoin="round"/>' +
          '</svg>' +
        '</div>';
      this.car = L.marker([55.751, 37.618], {
        icon: L.divIcon({ className: 'car-icon', html: carHtml, iconSize: [64, 64], iconAnchor: [32, 32] }),
        interactive: false,
        zIndexOffset: 1000,
        keyboard: false
      }).addTo(map);

      this.accCircle = L.circle([55.751, 37.618], {
        radius: 20,
        color: '#3b8bff',
        weight: 1,
        opacity: 0,
        fillColor: '#3b8bff',
        fillOpacity: 0,
        interactive: false
      }).addTo(map);

      this.car.setOpacity(0);

      this.setBase(base || 'gis');
      return map;
    },

    setBase: function (kind) {
      if (!this.map) return;
      if (this.layers[this.base]) this.map.removeLayer(this.layers[this.base]);
      this.base = kind === 'osm' ? 'osm' : 'gis';
      this.layers[this.base].addTo(this.map);
      this.layers[this.base].bringToBack();
    },

    /* ══════ машина ══════ */
    setCar: function (pos, heading, accuracy, silent) {
      if (!this.car) return;
      if (this._hidden !== false) {
        this._hidden = false;
        this.car.setOpacity(1);
        this.accCircle.setStyle({ opacity: .5, fillOpacity: .10 });
      }
      var ll = [pos.lat, pos.lon];
      this.car.setLatLng(ll);
      if (!this.carEl) {
        var el = this.car.getElement();
        this.carEl = el ? el.querySelector('.car-inner') : null;
      }
      if (this.carEl && heading != null && isFinite(heading)) {
        this.carEl.style.transform = 'rotate(' + heading + 'deg)';
      }
      if (accuracy) {
        this.accCircle.setLatLng(ll);
        this.accCircle.setRadius(Math.min(accuracy, 150));
      }
    },

    /* Только кружок точности — машину двигает плавная интерполяция */
    setAccuracy: function (pos, accuracy) {
      if (!this.accCircle || !accuracy) return;
      this.accCircle.setLatLng([pos.lat, pos.lon]);
      this.accCircle.setRadius(Math.min(accuracy, 150));
    },

    /* ══════ маршрут ══════ */
    showRoutes: function (routes, activeIndex) {
      var map = this.map;
      this.altGroup.clearLayers();
      this.routeGroup.clearLayers();
      if (!routes || !routes.length) return;

      var i, r;
      for (i = 0; i < routes.length; i++) {
        if (i === activeIndex) continue;
        r = routes[i];
        L.polyline(this._latlngs(r.coords), {
          color: '#8c98a6', weight: 7, opacity: .65, lineCap: 'round', lineJoin: 'round'
        }).addTo(this.altGroup);
      }

      var act = routes[activeIndex];
      L.polyline(this._latlngs(act.coords), {
        color: '#0b2a55', weight: 15, opacity: .55, lineCap: 'round', lineJoin: 'round'
      }).addTo(this.routeGroup);
      L.polyline(this._latlngs(act.coords), {
        color: '#3b8bff', weight: 9, opacity: 1, lineCap: 'round', lineJoin: 'round'
      }).addTo(this.routeGroup);

      var end = act.coords[act.coords.length - 1];
      if (this.destMarker) { this.destMarker.remove(); this.destMarker = null; }
      this.destMarker = L.marker([end.lat, end.lon], {
        icon: L.divIcon({
          className: 'pin-icon',
          html: '<div class="pin-inner"><svg viewBox="0 0 46 56">' +
                '<path d="M23 2C11.4 2 2 11.4 2 23c0 15 21 31 21 31s21-16 21-31C44 11.4 34.6 2 23 2z" fill="#ff5a5f" stroke="#fff" stroke-width="3"/>' +
                '<circle cx="23" cy="23" r="7" fill="#fff"/></svg></div>',
          iconSize: [46, 56],
          iconAnchor: [23, 56]
        }),
        interactive: false
      }).addTo(this.routeGroup);
    },

    clearRoutes: function () {
      if (this.altGroup) this.altGroup.clearLayers();
      if (this.routeGroup) this.routeGroup.clearLayers();
      if (this.destMarker) { this.destMarker.remove(); this.destMarker = null; }
    },

    fitRoutes: function (routes, activeIndex) {
      var r = routes[activeIndex || 0];
      if (!r || !r.coords.length) return;
      var b = L.latLngBounds(this._latlngs(r.coords));
      this.map.fitBounds(b, { padding: [70, 70], maxZoom: 16 });
    },

    _latlngs: function (coords) {
      var out = new Array(coords.length);
      for (var i = 0; i < coords.length; i++) out[i] = [coords[i].lat, coords[i].lon];
      return out;
    },

    /* ══════ ведение ══════ */
    follow: function (pos, zoom) {
      if (!this.followMode || !this.map) return;
      var z = zoom || this.map.getZoom();
      this.map.setView([pos.lat, pos.lon], z, { animate: true, duration: 0.85, easeLinearity: 0.25 });
    },

    setFollow: function (on) {
      this.followMode = !!on;
    },

    setBearing: function (deg) {
      if (this.map && this.map.setBearing) this.map.setBearing(deg, { animate: false });
    },

    setPitch: function (deg) {
      if (this.map && this.map.setPitch) this.map.setPitch(deg, { animate: false });
    },

    resetNorth: function () {
      if (this.map && this.map.setBearing) this.map.setBearing(0, { animate: false });
      if (this.map && this.map.setPitch) this.map.setPitch(0, { animate: false });
    },

    zoomForSpeed: function (speed) {
      var v = speed || 0;               // м/с
      if (v < 14) return 17;            // до ~50 км/ч — крупно
      if (v < 22) return 16;            // до ~80 км/ч
      if (v < 30) return 15;            // до ~108 км/ч
      return 14.5;                      // трасса
    }
  };
})();
