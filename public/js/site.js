// Public site enhancements. Every page works without this file; it only
// adds click, Enter/Space and Escape handling to the nav dropdowns (which
// already open on hover and keyboard focus through CSS).

(function () {
  'use strict';

  var menus = document.querySelectorAll('.has-menu');

  function close(item, restoreFocus) {
    var toggle = item.querySelector('.menu-toggle');
    item.classList.remove('open');
    toggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) toggle.focus();
  }

  menus.forEach(function (item) {
    var toggle = item.querySelector('.menu-toggle');

    // A <button> already fires "click" for Enter and Space.
    toggle.addEventListener('click', function () {
      var willOpen = !item.classList.contains('open');
      menus.forEach(function (other) { close(other, false); });
      item.classList.remove('force-closed');
      if (willOpen) {
        item.classList.add('open');
        toggle.setAttribute('aria-expanded', 'true');
      }
    });

    item.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        // "force-closed" beats the CSS hover/focus rule until the pointer or
        // focus leaves, so Escape really hides the menu.
        item.classList.add('force-closed');
        close(item, true);
      }
    });

    item.addEventListener('mouseleave', function () { item.classList.remove('force-closed'); });
    item.addEventListener('focusout', function (event) {
      if (!item.contains(event.relatedTarget)) {
        item.classList.remove('force-closed');
        close(item, false);
      }
    });
  });

  // Tapping anywhere else closes an open menu.
  document.addEventListener('click', function (event) {
    menus.forEach(function (item) {
      if (!item.contains(event.target)) close(item, false);
    });
  });
})();

// Inquiry form: show only the fields that fit the chosen inquiry type.
// Without this script every field stays visible with its helper text, and
// the server ignores values that do not apply.
(function () {
  'use strict';

  var form = document.querySelector('[data-inquiry-form]');
  if (!form) return;
  var type = form.querySelector('#inquiry_type');
  var conditional = form.querySelectorAll('[data-show-for]');

  function refresh() {
    conditional.forEach(function (field) {
      var types = field.getAttribute('data-show-for').split(' ');
      // With no type chosen yet, keep everything visible.
      field.hidden = type.value !== '' && types.indexOf(type.value) === -1;
    });
  }
  type.addEventListener('change', refresh);
  refresh();

  // After a failed submit, move focus to the list of problems.
  var summary = document.getElementById('error-summary');
  if (summary) summary.focus();
})();
