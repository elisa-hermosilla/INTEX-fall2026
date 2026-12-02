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
//
// Pins (v0.5): clicking a pin, or pressing Enter on a focused pin, opens a
// modal (the same native <dialog> shell as the inquiry form) instead of a small
// map pop-up. Its details are fetched when it opens, from /impact/pin/<id>,
// which returns only public data. Focus moves into the modal, Escape closes it
// and focus goes back to the pin.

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

  // ---------------------------------------------------------------- pin modal
  // Everything is built with DOM nodes and textContent (never HTML strings), so
  // a project name can never be read as markup. The one exception is the
  // description, which the server renders from Markdown with raw HTML switched
  // off (the same text the pages show).
  var dialog = document.getElementById('pin-dialog');
  var canModal = Boolean(dialog && typeof dialog.showModal === 'function' && window.fetch);
  var pinBody = dialog && dialog.querySelector('[data-pin-body]');
  var pinScroll = dialog && dialog.querySelector('.dialog-scroll');
  var pinOpener = null; // the pin that opened the modal, so focus can go back to it
  var pinRequest = 0; // lets a late answer for an earlier pin be ignored

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function pinLink(href, className, text, hiddenText) {
    var a = el('a', className, text);
    a.href = href;
    if (hiddenText) a.appendChild(el('span', 'visually-hidden', ': ' + hiddenText));
    return a;
  }

  // The name, kind and place are already known from the pin, so they show at once.
  function pinHeader(point) {
    var frag = document.createDocumentFragment();
    frag.appendChild(el('p', 'eyebrow', point.kind));
    frag.appendChild(el('h2', 'pin-title h2-small', point.name));
    frag.appendChild(el('p', 'muted', point.place));
    return frag;
  }

  function showPinLoading(point) {
    pinBody.textContent = '';
    pinBody.appendChild(pinHeader(point));
    pinBody.appendChild(el('p', 'dialog-loading', 'Loading the details…'));
  }

  function showPinFailure(point) {
    pinBody.textContent = '';
    pinBody.appendChild(pinHeader(point));
    var p = el('p', null, 'The details could not be loaded. ');
    p.appendChild(pinLink(point.url || '/projects', null, point.url ? 'Open the full profile' : 'See the project list'));
    p.appendChild(document.createTextNode('.'));
    pinBody.appendChild(p);
  }

  function showPinDetails(data) {
    pinBody.textContent = '';
    if (data.photos && data.photos.length) {
      var figure = el('div', 'pin-photos');
      data.photos.forEach(function (photo, i) {
        var img = document.createElement('img');
        img.src = photo.src;
        img.alt = photo.alt || '';
        img.width = photo.width;
        img.height = photo.height;
        if (i === 0) {
          img.className = 'pin-photo-main'; // the first photo is large
          figure.appendChild(img);
        } else {
          var thumbs = figure.querySelector('.pin-thumbs');
          if (!thumbs) { thumbs = el('div', 'pin-thumbs'); figure.appendChild(thumbs); }
          img.loading = 'lazy';
          thumbs.appendChild(img);
        }
      });
      pinBody.appendChild(figure);
    }
    pinBody.appendChild(el('p', 'eyebrow', data.pillar + ' · ' + data.kind));
    pinBody.appendChild(el('h2', 'pin-title h2-small', data.name));
    pinBody.appendChild(el('p', 'muted', data.place));
    if (data.descriptionHtml) {
      var desc = el('div', 'prose');
      desc.innerHTML = data.descriptionHtml; // our own server's Markdown, raw HTML escaped
      pinBody.appendChild(desc);
    }
    if (data.numbers && data.numbers.length) {
      var dl = el('dl', 'pin-numbers');
      data.numbers.forEach(function (n) {
        var row = el('div');
        row.appendChild(el('dt', null, n.label));
        row.appendChild(el('dd', null, n.value));
        dl.appendChild(row);
      });
      pinBody.appendChild(dl);
    }
    if (data.story) {
      var story = el('section', 'pin-story');
      story.setAttribute('aria-label', 'Latest story');
      story.appendChild(el('h3', null, data.story.title));
      if (data.story.excerpt) story.appendChild(el('p', null, data.story.excerpt));
      story.appendChild(pinLink(data.story.url, 'button button-small', 'Continue Reading', data.story.title));
      pinBody.appendChild(story);
    }
    // A business is shown in full here; its own page stays for sharing.
    if (data.profileUrl) {
      var share = el('p', 'pin-profile');
      share.appendChild(pinLink(data.profileUrl, 'pill-link', 'Open full profile'));
      pinBody.appendChild(share);
    }
  }

  function openPin(point, marker) {
    // No <dialog> or fetch: a business goes to its own page, as it does with no script at all.
    if (!canModal) {
      if (point.url) window.location.href = point.url;
      return;
    }
    pinOpener = marker;
    var mine = ++pinRequest;
    dialog.setAttribute('aria-label', point.name + (point.business ? ' (business)' : ' (project)'));
    showPinLoading(point);
    pinScroll.scrollTop = 0;
    if (!dialog.open) dialog.showModal(); // focus moves into the modal
    fetch('/impact/pin/' + encodeURIComponent(point.id), { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (res) {
        if (!res.ok) throw new Error('status ' + res.status);
        return res.json();
      })
      .then(function (data) { if (mine === pinRequest) showPinDetails(data); })
      .catch(function () { if (mine === pinRequest) showPinFailure(point); });
  }

  if (canModal) {
    dialog.querySelector('[data-pin-close]').addEventListener('click', function () { dialog.close(); });
    // A click on the dimmed area closes it. The box has no padding of its own (the inner
    // area does), so a click that lands on the dialog element itself is outside the box.
    dialog.addEventListener('click', function (event) { if (event.target === dialog) dialog.close(); });
    // Focus goes back to the pin that opened it (the browser does this too; this makes sure).
    dialog.addEventListener('close', function () {
      pinRequest++; // ignore a late answer
      var pin = pinOpener && pinOpener.getElement && pinOpener.getElement();
      if (pin) pin.focus();
    });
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
        var selectedPoint = null;
        points.forEach(function (point) {
          if (isNaN(point.lat) || isNaN(point.lng)) return;
          var marker = L.marker([point.lat, point.lng], {
            // A CSS-drawn pin: teal for projects, orange for businesses.
            icon: L.divIcon({ className: '', html: '<span class="map-pin' + (point.business ? ' map-pin-business' : '') + '"></span>', iconSize: [24, 24], iconAnchor: [12, 24], popupAnchor: [0, -22] }),
            title: point.name + (point.business ? ' (business)' : ' (project)'),
            alt: point.name,
            keyboard: true,
          });
          // A click, or Enter or Space on a focused pin, opens the modal. (Leaflet 1.9
          // only turns Enter into a click for its own pop-ups, so the key is handled here.)
          marker.on('click', function () { openPin(point, marker); });
          marker.on('keypress', function (event) {
            var key = event.originalEvent && event.originalEvent.key;
            if (key !== 'Enter' && key !== ' ') return;
            event.originalEvent.preventDefault(); // Space must not scroll the page
            openPin(point, marker);
          });
          marker.addTo(map);
          spots.push([point.lat, point.lng]);
          if (point.id === selectedId) { selectedMarker = marker; selectedPoint = point; }
        });

        if (selectedMarker) {
          // Arrived from a "Show ... on the map" button: go to that pin and
          // open its modal. Several pins share a town, so zoom in close enough to
          // tell them apart.
          map.setView(selectedMarker.getLatLng(), 11);
          openPin(selectedPoint, selectedMarker);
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
