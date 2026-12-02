// Map picker on the reviewer's "Edit entry" page. An enhancement only: the
// latitude and longitude fields work without it. Leaflet is served from our
// own /vendor folder, not a CDN.

(function () {
  'use strict';

  var box = document.getElementById('location-map');
  var latInput = document.getElementById('latitude');
  var lngInput = document.getElementById('longitude');
  if (!box || !window.L || !latInput || !lngInput) return;
  box.hidden = false;

  // Center on the entry's position, or on the Solomon Islands if it has none.
  var lat = parseFloat(box.getAttribute('data-lat'));
  var lng = parseFloat(box.getAttribute('data-lng'));
  var hasPoint = isFinite(lat) && isFinite(lng);
  var map = window.L.map(box).setView(hasPoint ? [lat, lng] : [-9.2, 160.2], hasPoint ? 12 : 6);
  window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  var pin = window.L.divIcon({ className: '', html: '<span class="map-pin"></span>', iconSize: [24, 24], iconAnchor: [12, 24] });
  // The pin needs a name for screen readers (A11Y-09); Leaflet puts title on the marker.
  var pinName = { icon: pin, title: 'Entry location', alt: 'Entry location' };
  var marker = hasPoint ? window.L.marker([lat, lng], pinName).addTo(map) : null;

  function place(point) {
    if (marker) marker.setLatLng(point);
    else marker = window.L.marker(point, pinName).addTo(map);
  }

  map.on('click', function (event) {
    place(event.latlng);
    latInput.value = event.latlng.lat.toFixed(6);
    lngInput.value = event.latlng.lng.toFixed(6);
  });

  // Typing coordinates moves the pin too.
  function fromInputs() {
    var a = parseFloat(latInput.value);
    var b = parseFloat(lngInput.value);
    if (isFinite(a) && isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180) {
      place([a, b]);
      map.panTo([a, b]);
    }
  }
  latInput.addEventListener('change', fromInputs);
  lngInput.addEventListener('change', fromInputs);
})();
