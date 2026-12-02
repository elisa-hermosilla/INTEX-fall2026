// Impact map (Impact & Results page).
//
// The pins come from a JSON data block the server puts in the page
// (<script type="application/json" data-map-points>). Without JavaScript the
// page links to Projects & Businesses, which lists the same places.
//
// To keep the first load small, Leaflet (about 150 KB) and the map tiles are
// requested only when the map box scrolls into view. Leaflet is served from
// our own /vendor/ folder, not a CDN.
//
// Scrolling (v0.3). A map that zooms whenever the pointer passes over it
// traps people who are only trying to scroll down the page. So:
//   - Mouse: the wheel scrolls the PAGE until the map has been clicked or
//     focused. After that the wheel zooms the map, until the pointer leaves it.
//   - Touch: one finger scrolls the page; two fingers move and zoom the map.
//   - Keyboard: Tab reaches the map and each pin; arrow keys move the map,
//     + and - zoom, Enter opens a pin. This is Leaflet's own behavior, kept on.

(function () {
  'use strict';

  var box = document.querySelector('[data-map]');
  var dataBlock = document.querySelector('[data-map-points]');
  if (!box || !dataBlock) return;

  // Choosing a pillar reloads the page with the filter applied on the server.
  var filter = document.querySelector('[data-map-filter] select');
  if (filter) filter.addEventListener('change', function () { filter.form.submit(); });

  var points = [];
  try { points = JSON.parse(dataBlock.textContent); } catch (e) { points = []; }

  // Without this script the box lists the places in words (inside <noscript>).
  // With it, say the map is on its way until it replaces this message.
  var loading = box.querySelector('[data-map-loading]');
  if (loading) loading.hidden = false;

  var selectedId = Number(box.getAttribute('data-selected')) || null;
  var help = document.querySelector('[data-map-help]');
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
  // strings), so a project name can never be read as markup.
  // v0.3: no link in the pop-up. There are no project pages to link to.
  function popupFor(point) {
    var wrap = document.createElement('div');
    wrap.className = 'map-popup';
    if (point.photo) {
      var img = document.createElement('img');
      img.src = point.photo;
      img.alt = point.photoAlt || '';
      img.width = 200;
      img.height = 150;
      img.loading = 'lazy';
      wrap.appendChild(img);
    }
    function line(text, tag, className) {
      if (!text) return;
      var node = document.createElement(tag);
      if (className) node.className = className;
      node.textContent = text;
      wrap.appendChild(node);
    }
    line(point.kind, 'p', 'eyebrow');
    line(point.name, 'strong');
    line(point.place, 'p', 'small');
    line(point.numbers, 'p', 'small');
    return wrap;
  }

  // The wheel zooms only between "clicked or focused" and "pointer left".
  function wireScrollZoom(map) {
    function arm() {
      map.scrollWheelZoom.enable();
      box.classList.add('map-active');
    }
    function disarm() {
      map.scrollWheelZoom.disable();
      box.classList.remove('map-active');
    }
    box.addEventListener('click', arm);
    box.addEventListener('focusin', arm);
    box.addEventListener('mouseleave', disarm);
    box.addEventListener('focusout', function (event) {
      // Focus moving between the map and one of its own pins is not leaving.
      if (!box.contains(event.relatedTarget)) disarm();
    });
  }

  function start() {
    if (started) return;
    started = true;
    loadLeaflet().then(
      function () {
        var L = window.L;
        box.textContent = '';
        // A finger is "coarse". There, dragging with one finger is switched
        // off so that finger scrolls the page; Leaflet's two-finger gesture
        // (touchZoom) still moves and zooms the map.
        var touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
        // Centered on the Solomon Islands; the pins set the final view below.
        var map = L.map(box, { scrollWheelZoom: false, dragging: !touch }).setView([-9.2, 160.2], 6);
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 13,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        }).addTo(map);
        wireScrollZoom(map);
        if (help) help.hidden = false;

        var spots = [];
        var selectedMarker = null;
        // The pin whose pop-up is open, so Escape can close it and put focus
        // back on that pin (A11Y-09). A keyboard user who opened a pop-up with
        // Enter otherwise has to tab through it to get away.
        var openMarker = null;
        map.on('popupopen', function (event) { openMarker = event.popup._source || null; });
        box.addEventListener('keydown', function (event) {
          if (event.key !== 'Escape' || !openMarker || !openMarker.isPopupOpen()) return;
          event.preventDefault();
          var pin = openMarker;
          pin.closePopup();
          var el = pin.getElement && pin.getElement();
          if (el) el.focus();
        });
        points.forEach(function (point) {
          if (isNaN(point.lat) || isNaN(point.lng)) return;
          var marker = L.marker([point.lat, point.lng], {
            // A CSS-drawn pin: teal for projects, orange for businesses.
            icon: L.divIcon({ className: '', html: '<span class="map-pin' + (point.business ? ' map-pin-business' : '') + '"></span>', iconSize: [24, 24], iconAnchor: [12, 24], popupAnchor: [0, -22] }),
            title: point.name + (point.business ? ' (business)' : ' (project)'),
            alt: point.name,
            keyboard: true,
          });
          marker.bindPopup(function () { return popupFor(point); }, { maxWidth: 240 });
          marker.addTo(map);
          spots.push([point.lat, point.lng]);
          if (point.id === selectedId) selectedMarker = marker;
        });

        if (selectedMarker) {
          // Arrived from a "Show ... on the map" button: go to that pin and
          // open it. Several pins share a town, so zoom in close enough to
          // tell them apart.
          map.setView(selectedMarker.getLatLng(), 11);
          selectedMarker.openPopup();
        } else if (spots.length > 1) {
          map.fitBounds(spots, { padding: [30, 30], maxZoom: 9 });
        } else if (spots.length === 1) {
          map.setView(spots[0], 9);
        }
      },
      function () {
        // Our own files could not be fetched: point to the list instead.
        box.textContent = '';
        var p = document.createElement('p');
        p.appendChild(document.createTextNode('The map could not be loaded. '));
        var a = document.createElement('a');
        a.href = '/projects';
        a.textContent = 'See the projects and businesses as a list instead';
        p.appendChild(a);
        p.appendChild(document.createTextNode('.'));
        box.appendChild(p);
      }
    );
  }

  // A visitor sent to one pin wants the map now, wherever it is on the page.
  if (selectedId) {
    start();
    box.scrollIntoView({ block: 'center' });
  } else if ('IntersectionObserver' in window) {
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
