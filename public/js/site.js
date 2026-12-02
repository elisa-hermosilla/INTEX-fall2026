// Public site enhancements. Every page works without this file:
//   - the Info dropdown already opens on hover and keyboard focus through CSS;
//   - every "open the inquiry form" button is an ordinary link to the form's
//     own page;
//   - the form shows every field and the server decides which ones apply.

// ---------------------------------------------------------------- nav dropdown
// Adds click, Enter/Space and Escape handling to the dropdown toggle.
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

// ---------------------------------------------------------------- inquiry form
(function () {
  'use strict';

  // Show only the fields that fit the chosen inquiry type:
  //   data-show-for="donor funder"   shown only for those types
  //   data-hide-for="question"       hidden for those types
  //   data-req-unless="question"     a "(required)" label that becomes "(optional)"
  // Hidden fields are also disabled so they are not sent.
  function wireForm(form) {
    var type = form.querySelector('[data-inquiry-type]');
    if (!type) return;
    var showFor = form.querySelectorAll('[data-show-for]');
    var hideFor = form.querySelectorAll('[data-hide-for]');
    var reqUnless = form.querySelectorAll('[data-req-unless]');

    function setHidden(field, hidden) {
      field.hidden = hidden;
      field.querySelectorAll('input, select, textarea').forEach(function (control) { control.disabled = hidden; });
      if (field.tagName === 'FIELDSET') field.disabled = hidden;
    }

    function refresh() {
      var chosen = type.value;
      showFor.forEach(function (field) {
        // With no type chosen yet, keep everything visible.
        setHidden(field, chosen !== '' && field.getAttribute('data-show-for').split(' ').indexOf(chosen) === -1);
      });
      hideFor.forEach(function (field) {
        setHidden(field, field.getAttribute('data-hide-for').split(' ').indexOf(chosen) !== -1);
      });
      reqUnless.forEach(function (label) {
        var optional = label.getAttribute('data-req-unless').split(' ').indexOf(chosen) !== -1;
        label.textContent = optional ? '(optional)' : '(required)';
        label.className = optional ? 'opt' : 'req';
      });
    }
    type.addEventListener('change', refresh);
    refresh();
  }

  // The form on its own page.
  var pageForm = document.querySelector('main [data-inquiry-form]');
  if (pageForm) {
    wireForm(pageForm);
    // After a failed submit, move focus to the list of problems.
    var summary = document.querySelector('main [data-error-summary]');
    if (summary) summary.focus();
  }

  // -------------------------------------------------------------- the pop-up
  // Any link with data-inquiry-open="<type>" opens the form in a <dialog>
  // with that type chosen. The link's href is the form's own page, which is
  // what happens with no JavaScript, in a browser without <dialog>, or if
  // the form cannot be fetched.
  var dialog = document.getElementById('inquiry-dialog');
  if (!dialog || typeof dialog.showModal !== 'function' || !window.fetch) return;
  var body = dialog.querySelector('[data-inquiry-body]');
  var MARK = { 'X-Requested-With': 'srca-inquiry-dialog' };

  function setBusy(text) {
    body.innerHTML = '';
    var p = document.createElement('p');
    p.className = 'dialog-loading';
    p.textContent = text;
    body.appendChild(p);
  }

  // Puts the server's HTML (the form, the form with errors, or the thank-you
  // message) into the dialog and moves focus to the right place.
  function fill(html) {
    body.innerHTML = html; // our own server's escaped template output
    var form = body.querySelector('[data-inquiry-form]');
    if (form) {
      wireForm(form);
      form.addEventListener('submit', onSubmit);
    }
    var target = body.querySelector('[data-error-summary]') || body.querySelector('[data-inquiry-done] [tabindex]') || body.querySelector('select, input:not([type=hidden]):not([tabindex="-1"])');
    if (target) target.focus();
    dialog.scrollTop = 0;
  }

  function onSubmit(event) {
    event.preventDefault();
    var form = event.target;
    var button = form.querySelector('button[type=submit]');
    // Disabled fields are left out, which is what we want for hidden ones.
    var data = new URLSearchParams(new FormData(form));
    if (button) {
      button.disabled = true;
      button.textContent = 'Sending…';
    }
    fetch(form.action, { method: 'POST', body: data, headers: MARK, credentials: 'same-origin' })
      .then(function (res) {
        // 200 = thank-you message, 422 = the form again with the problems marked.
        if (res.status === 200 || res.status === 422) return res.text().then(fill);
        throw new Error('status ' + res.status);
      })
      .catch(function () {
        if (button) {
          button.disabled = false;
          button.textContent = 'Send inquiry';
        }
        var note = form.querySelector('[data-send-error]');
        if (!note) {
          note = document.createElement('p');
          note.className = 'field-error';
          note.setAttribute('role', 'alert');
          note.setAttribute('data-send-error', '');
          form.appendChild(note);
        }
        note.textContent = 'Your inquiry could not be sent. Check your connection and try again in a little while.';
      });
  }

  document.addEventListener('click', function (event) {
    var closer = event.target.closest('[data-inquiry-close]');
    if (closer) {
      dialog.close();
      return;
    }
    var opener = event.target.closest('a[data-inquiry-open]');
    // Leave modified clicks alone (open in a new tab and so on).
    if (!opener || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    var type = opener.getAttribute('data-inquiry-open');
    var from = window.location.pathname + window.location.search;
    setBusy('Loading the form…');
    dialog.showModal(); // the browser returns focus to the button when it closes
    fetch('/get-involved/form?fragment=1&type=' + encodeURIComponent(type) + '&from=' + encodeURIComponent(from), { headers: MARK, credentials: 'same-origin' })
      .then(function (res) {
        if (!res.ok) throw new Error('status ' + res.status);
        return res.text();
      })
      .then(fill)
      .catch(function () {
        // Could not load the form into the pop-up: go to its own page instead.
        window.location.href = opener.href;
      });
  });

  // A click on the dimmed area outside the dialog closes it.
  dialog.addEventListener('click', function (event) {
    if (event.target !== dialog) return;
    // The dialog's own padding also reports the dialog as the target, so
    // compare the click position with the dialog's box.
    var box = dialog.getBoundingClientRect();
    var inside = event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
    if (!inside) dialog.close();
  });
})();

// ---------------------------------------------------------------- partners strip
// The strip of partner names scrolls by itself (a CSS animation, see
// partners.ejs). Stopping it dead under the pointer looked abrupt, so here
// the animation's speed is turned down gradually to a stop on hover or
// keyboard focus, and back up to full speed afterwards (v0.3).
//
// Without this script the CSS still pauses the strip, and for people who ask
// their device for reduced motion the strip does not move at all.
(function () {
  'use strict';

  var strip = document.querySelector('[data-partner-strip]');
  if (!strip || !strip.getAnimations || !window.requestAnimationFrame) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  var track = strip.querySelector('.partner-track');
  var animation = track && track.getAnimations()[0];
  if (!animation) return;

  // From here on the script is in charge; the CSS pause rule steps aside.
  strip.classList.add('is-eased');

  var RAMP_MS = 700; // time to go from full speed to a stop, or back
  var rate = 1; // 1 = normal speed, 0 = stopped
  var target = 1;
  var frame = null;
  var last = 0;
  var hovering = false;
  var focused = false;

  // Changing the speed a little on every frame makes the strip glide to a
  // stop instead of freezing.
  function step(now) {
    var change = (now - last) / RAMP_MS;
    last = now;
    rate = target > rate ? Math.min(target, rate + change) : Math.max(target, rate - change);
    animation.playbackRate = rate;
    frame = rate === target ? null : window.requestAnimationFrame(step);
  }

  function update() {
    target = hovering || focused ? 0 : 1;
    if (frame === null && rate !== target) {
      last = window.performance.now();
      frame = window.requestAnimationFrame(step);
    }
  }

  // Only a real mouse counts as hovering. A finger tap also reports "enter"
  // but never a matching "leave", which would leave the strip stopped.
  strip.addEventListener('pointerenter', function (event) {
    if (event.pointerType !== 'mouse') return;
    hovering = true;
    update();
  });
  strip.addEventListener('pointerleave', function () { hovering = false; update(); });
  strip.addEventListener('focusin', function () { focused = true; update(); });
  strip.addEventListener('focusout', function () { focused = false; update(); });
})();
