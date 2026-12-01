// Impact map (Info page). The page already lists every project as plain
// HTML; this script turns that list into map pins.
//
// To keep the first load small, Leaflet (about 150 KB) and the map tiles are
// requested only when the map box scrolls into view. Leaflet is served from
// our own /vendor/ folder, not a CDN.

(function () {
  'use strict';

  var box = document.querySelector('[data-map]');
  var list = document.querySelector('[data-map-list]');
  if (!box || !list) return;

  // Choosing a pillar reloads the page with the filter applied on the server,
  // so the list and the pins always agree.
  var filter = document.querySelector('[data-map-filter] select');
  if (filter) filter.addEventListener('change', function () { filter.form.submit(); });

  var started = false;

  function loadLeaflet() {
    return new Promise(function (resolve, reject) {
      var css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = '/vendor/leaflet/leaflet.css';
      document.head.appendChild(css);
      var script = document.createElement('script');
      script.src = '/vendor/leaflet/leaflet.js';
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    });
  }

  // Popup content is built with DOM nodes and textContent (never HTML
  // strings), using the text already on the page.
  function popupFor(item) {
    var wrap = document.createElement('div');
    wrap.className = 'map-popup';
    var photo = item.getAttribute('data-photo');
    if (photo) {
      var img = document.createElement('img');
      img.src = photo;
      img.alt = item.getAttribute('data-photo-alt') || '';
      img.width = 200;
      img.height = 150;
      img.loading = 'lazy';
      wrap.appendChild(img);
    }
    function line(selector, tag, className) {
      var source = item.querySelector(selector);
      if (!source) return;
      var node = document.createElement(tag);
      if (className) node.className = className;
      node.textContent = source.textContent.replace(/\s+/g, ' ').trim();
      wrap.appendChild(node);
    }
    line('[data-kind]', 'p', 'eyebrow');
    line('[data-name]', 'strong');
    line('[data-place]', 'p', 'small');
    line('[data-numbers]', 'p', 'small');
    var link = item.querySelector('[data-link]');
    if (link) {
      var a = document.createElement('a');
      a.href = link.getAttribute('href');
      a.textContent = link.textContent.replace(/\s+/g, ' ').trim();
      wrap.appendChild(a);
    }
    return wrap;
  }

  function start() {
    if (started) return;
    started = true;
    loadLeaflet().then(
      function () {
        var L = window.L;
        box.textContent = '';
        // Centerd on the Solomon Islands; pins set the final view below.
        var map = L.map(box, { scrollWheelZoom: false }).setView([-9.2, 160.2], 6);
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 13,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        }).addTo(map);

        var points = [];
        list.querySelectorAll('li[data-lat]').forEach(function (item) {
          var lat = parseFloat(item.getAttribute('data-lat'));
          var lng = parseFloat(item.getAttribute('data-lng'));
          if (isNaN(lat) || isNaN(lng)) return;
          var isBusiness = item.getAttribute('data-type') === 'business';
          var name = item.querySelector('[data-name]').textContent.trim();
          var marker = L.marker([lat, lng], {
            // A CSS-drawn pin: teal for projects, orange for businesses.
            icon: L.divIcon({ className: '', html: '<span class="map-pin' + (isBusiness ? ' map-pin-business' : '') + '"></span>', iconSize: [22, 22], iconAnchor: [11, 22], popupAnchor: [0, -20] }),
            title: name + (isBusiness ? ' (business)' : ' (project)'),
            alt: name,
            keyboard: true,
          });
          marker.bindPopup(function () { return popupFor(item); }, { maxWidth: 240 });
          marker.addTo(map);
          points.push([lat, lng]);
        });
        if (points.length > 1) map.fitBounds(points, { padding: [30, 30], maxZoom: 9 });
        else if (points.length === 1) map.setView(points[0], 9);
      },
      function () {
        // No connection to our own files: the list below still has everything.
        box.textContent = 'The map could not be loaded. The list below shows the same projects.';
      }
    );
  }

  if ('IntersectionObserver' in window) {
    var observer = new IntersectionObserver(
      function (entries) {
        if (entries.some(function (e) { return e.isIntersecting; })) {
          observer.disconnect();
          start();
        }
      },
      { rootMargin: '200px' }
    );
    observer.observe(box);
  } else {
    start();
  }
})();
