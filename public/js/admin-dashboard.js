// Dashboard list widgets (v0.7): each list shows 5 rows and scrolls inside
// its widget for the rest. Rows differ in height (an overdue inquiry has a
// third line), so the exact height of the first 5 is measured here.
//
// Without this file the page still works: the stylesheet gives the scroll
// area a height of about 5 ordinary rows.

(function () {
  'use strict';

  var ROWS = 5;
  var areas = document.querySelectorAll('[data-dash-scroll]');
  if (!areas.length) return;

  function fit(area) {
    var items = area.querySelectorAll('.item-list > li');
    if (items.length <= ROWS) {
      // A short list needs no scroll area at all.
      area.style.maxHeight = 'none';
      area.removeAttribute('tabindex');
      return;
    }
    // From the top of the first row to the bottom of the fifth.
    var height = items[ROWS - 1].getBoundingClientRect().bottom - items[0].getBoundingClientRect().top;
    area.style.maxHeight = Math.ceil(height) + 'px';
    // A scrolling area must be reachable with the keyboard, so the arrow keys can scroll it.
    area.setAttribute('tabindex', '0');
  }

  function fitAll() {
    for (var i = 0; i < areas.length; i += 1) fit(areas[i]);
  }

  fitAll();
  // Rows change height whenever their text wraps differently: the window or
  // the zoom changes, or the columns are laid out again. Watching the lists
  // themselves catches all of these; an older browser falls back to the
  // window's resize event.
  if (window.ResizeObserver) {
    var observer = new ResizeObserver(function (entries) {
      for (var i = 0; i < entries.length; i += 1) fit(entries[i].target.parentNode);
    });
    for (var j = 0; j < areas.length; j += 1) {
      var list = areas[j].querySelector('.item-list');
      if (list) observer.observe(list);
    }
  } else {
    var timer = null;
    window.addEventListener('resize', function () {
      clearTimeout(timer);
      timer = setTimeout(fitAll, 150);
    });
  }
})();
