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

  // The menu opens with CSS alone on hover and keyboard focus, so the script
  // cannot rely on its own clicks to know whether it is open. refresh() reads
  // the real state, and aria-expanded is set from it after every event that
  // could change it. (Before, a menu opened by hover or by tabbing into it was
  // announced as "collapsed".)
  function refresh(item) {
    var toggle = item.querySelector('.menu-toggle');
    var visible = !item.classList.contains('force-closed') && (item.classList.contains('open') || item.matches(':hover') || item.matches(':focus-within'));
    toggle.setAttribute('aria-expanded', visible ? 'true' : 'false');
  }

  function close(item, restoreFocus) {
    var toggle = item.querySelector('.menu-toggle');
    item.classList.remove('open');
    toggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) toggle.focus();
  }

  menus.forEach(function (item) {
    var toggle = item.querySelector('.menu-toggle');
    item.addEventListener('mouseenter', function () { refresh(item); });
    item.addEventListener('focusin', function () { refresh(item); });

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

    item.addEventListener('mouseleave', function () {
      item.classList.remove('force-closed');
      refresh(item);
    });
    item.addEventListener('focusout', function (event) {
      if (!item.contains(event.relatedTarget)) {
        item.classList.remove('force-closed');
        close(item, false);
      }
      // :focus-within is updated after the event, so look again a moment later.
      setTimeout(function () { refresh(item); }, 0);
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
    // After a failed submit, focus goes to the first field with a problem (form-errors.js, v0.6).
    if (window.focusFormErrors) window.focusFormErrors(document.querySelector('main'));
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

  // True while the form holds typed text that has not been sent. Escape, the
  // Close button and a click outside all ask before throwing it away (admin
  // pop-ups already did; A11Y-09).
  var dirty = false;
  var DISCARD = 'You have typed something that has not been sent. Close this form and lose it?';

  function requestClose() {
    if (dirty && !window.confirm(DISCARD)) return;
    dirty = false;
    dialog.close();
  }

  body.addEventListener('input', function () { dirty = true; });
  body.addEventListener('change', function () { dirty = true; });
  // Escape: the browser fires "cancel" first; stopping it keeps the dialog open.
  dialog.addEventListener('cancel', function (event) {
    if (dirty && !window.confirm(DISCARD)) event.preventDefault();
    else dirty = false;
  });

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
    // A form shown again with its problems still holds what the person typed.
    dirty = Boolean(body.querySelector('[data-error-summary]'));
    var form = body.querySelector('[data-inquiry-form]');
    if (form) {
      wireForm(form);
      form.addEventListener('submit', onSubmit);
    }
    // A form with problems: the first marked field (form-errors.js). The
    // thank-you: its heading. A fresh form: its first control.
    if (!(window.focusFormErrors && window.focusFormErrors(body))) {
      var target = body.querySelector('[data-inquiry-done] [tabindex]') || body.querySelector('select, input:not([type=hidden]):not([tabindex="-1"])');
      if (target) target.focus();
      dialog.querySelector('.dialog-scroll').scrollTop = 0;
    }
  }

  // Says why a send failed, in words that are true for that case (PUB-02).
  // Before, anything other than a thank-you or a form with problems was shown as
  // "check your connection", so a person who had hit the hourly limit kept
  // trying for an hour.
  //   429  too many sent: the server's own sentence says to wait an hour or email us
  //   5xx  the server failed: nothing was sent, trying again later may work
  //   4xx  the form was not accepted (for example it expired)
  //   no answer at all: the connection
  function failureMessage(error, serverText) {
    if (error && error.status === 429) return serverText || "You've sent several messages. Please try again in an hour or email us.";
    if (error && error.status >= 500) return 'Something went wrong on our side, so your inquiry was not sent. Please try again in a few minutes, or email us.';
    if (error && error.status) return 'Your inquiry was not accepted. Reload the page and try again, or email us.';
    return 'Your inquiry could not be sent. Check your connection and try again.';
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
        if (res.status === 200 || res.status === 422) {
          return res.text().then(function (html) {
            if (res.status === 200) dirty = false;
            fill(html);
          });
        }
        // The rate limit answers with a plain sentence; keep it to show.
        return res.text().then(
          function (text) { var e = new Error('status ' + res.status); e.status = res.status; e.serverText = res.status === 429 ? text : ''; throw e; },
          function () { var e = new Error('status ' + res.status); e.status = res.status; throw e; }
        );
      })
      .catch(function (error) {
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
        note.textContent = failureMessage(error, error && error.serverText);
        // A way to reach the office that does not depend on this form.
        var link = document.createElement('a');
        link.href = '/contact';
        link.textContent = 'Contact us';
        note.appendChild(document.createTextNode(' '));
        note.appendChild(link);
      });
  }

  document.addEventListener('click', function (event) {
    var closer = event.target.closest('[data-inquiry-close]');
    if (closer) {
      requestClose();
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

  // ---------------------------------------------- forms that stay on the page
  // v0.6: a form marked data-background-form (the Contact page's quick
  // message) is sent without leaving the page, and its thank-you shows in
  // this same pop-up. The form sits in a [data-background-area] wrapper:
  //   200  the thank-you goes into the pop-up; the form is emptied and gets
  //        the fresh one-time token from the X-Next-Token header, so a second
  //        message can be sent without reloading;
  //   422  the server sends the form again with its problems marked (and a
  //        fresh token); it replaces the form in the page;
  //   anything else: the reason is shown under the form, as for inquiries.
  // Without this script the form posts normally and the server redirects to
  // the thank-you page.
  var returnTo = null; // where focus goes when the thank-you pop-up closes

  dialog.addEventListener('close', function () {
    if (!returnTo) return;
    var target = document.contains(returnTo) ? returnTo : null;
    returnTo = null;
    // After the browser's own focus restore, which may run just after this event.
    if (target) window.setTimeout(function () { target.focus(); }, 0);
  });

  function sendInPlace(form) {
    var area = form.closest('[data-background-area]');
    var button = form.querySelector('button[type=submit]');
    var label = button ? button.textContent : '';
    var data = new URLSearchParams(new FormData(form));
    if (button) {
      button.disabled = true;
      button.textContent = 'Sending…';
    }
    var restore = function () {
      form.removeAttribute('data-sending'); // the next send is allowed again
      if (!button) return;
      button.disabled = false;
      button.textContent = label;
    };
    fetch(form.action, { method: 'POST', body: data, headers: MARK, credentials: 'same-origin' })
      .then(function (res) {
        return res.text().then(function (text) {
          if (res.status === 200) {
            restore();
            form.reset();
            var next = res.headers.get('X-Next-Token');
            if (next && form.elements._once) form.elements._once.value = next;
            // Old marks and the old "could not send" note no longer apply.
            Array.prototype.slice.call(area.querySelectorAll('[data-error-summary], .field-error')).forEach(function (el) { el.remove(); });
            Array.prototype.slice.call(area.querySelectorAll('.has-error')).forEach(function (el) { el.classList.remove('has-error'); });
            Array.prototype.slice.call(area.querySelectorAll('[aria-invalid]')).forEach(function (el) { el.removeAttribute('aria-invalid'); });
            returnTo = button;
            dirty = false;
            fill(text);
            if (!dialog.open) dialog.showModal();
            // showModal() focuses the first control (Close); the heading is what should be read first.
            var heading = body.querySelector('[data-inquiry-done] [tabindex]');
            if (heading) heading.focus();
            return;
          }
          if (res.status === 422) {
            area.innerHTML = text; // our own server's escaped template output
            if (window.focusFormErrors) window.focusFormErrors(area);
            return;
          }
          var e = new Error('status ' + res.status);
          e.status = res.status;
          e.serverText = res.status === 429 ? text : '';
          throw e;
        });
      })
      .catch(function (error) {
        restore();
        var note = form.querySelector('[data-send-error]');
        if (!note) {
          note = document.createElement('p');
          note.className = 'field-error';
          note.setAttribute('role', 'alert');
          note.setAttribute('data-send-error', '');
          form.appendChild(note);
        }
        note.textContent = failureMessage(error, error && error.serverText).replace('inquiry', 'message');
      });
  }

  // Delegated, because a 422 answer replaces the form element itself.
  document.addEventListener('submit', function (event) {
    var form = event.target;
    if (!form.matches || !form.matches('form[data-background-form]') || !form.closest('[data-background-area]')) return;
    event.preventDefault();
    // A second submit while the first is still on its way is ignored (Enter pressed twice).
    if (form.getAttribute('data-sending') === '1') return;
    form.setAttribute('data-sending', '1');
    sendInPlace(form);
  });

  // A click on the dimmed area outside the dialog closes it.
  dialog.addEventListener('click', function (event) {
    if (event.target !== dialog) return;
    // The dialog's own padding also reports the dialog as the target, so
    // compare the click position with the dialog's box.
    var box = dialog.getBoundingClientRect();
    var inside = event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
    if (!inside) requestClose();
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

  // A visible pause button (WCAG 2.2.2: moving content that lasts more than
  // five seconds needs a way to stop it). It is hidden in the page and shown
  // here, because without this script the strip already stops on hover and
  // focus and there is no animation to eases.
  var pauseButton = document.querySelector('[data-partner-pause]');
  var paused = false;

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
    target = hovering || focused || paused ? 0 : 1;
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

  if (pauseButton) {
    pauseButton.hidden = false;
    pauseButton.addEventListener('click', function () {
      paused = !paused;
      pauseButton.setAttribute('aria-pressed', paused ? 'true' : 'false');
      // The button shows an icon only, so its name and tooltip carry the words
      // (v0.5). CSS swaps the pause and play icons from aria-pressed.
      var label = paused ? 'Resume scrolling' : 'Pause scrolling';
      pauseButton.setAttribute('aria-label', label);
      pauseButton.setAttribute('title', label);
      update();
    });
  }
})();

// ---------------------------------------------------------------- send once
// A form marked data-once is sent once: the submit button is disabled as soon
// as the form is on its way, so a double click cannot send it twice. The
// server also ignores a repeat (its one-time token), which covers the Back
// button and a second tab. The pop-up form handles its own button.
(function () {
  'use strict';

  document.addEventListener('submit', function (event) {
    var form = event.target;
    if (!form.hasAttribute || !form.hasAttribute('data-once') || event.defaultPrevented) return;
    var buttons = form.querySelectorAll('button[type=submit], input[type=submit]');
    // Disable after the browser has collected the form's values.
    setTimeout(function () {
      buttons.forEach(function (button) { button.disabled = true; });
    }, 0);
  });

  // Coming back with the Back button should give the button back.
  window.addEventListener('pageshow', function (event) {
    if (!event.persisted) return;
    document.querySelectorAll('form[data-once] button[type=submit]').forEach(function (button) { button.disabled = false; });
  });
})();

// ---------------------------------------------------------------- Donate breathing
// The home header's Donate button breathes three times on load (that part is
// plain CSS, so it also works without this file). Here it is repeated three more
// times each time the button scrolls back into view, and when the mouse pointer
// rests on it (v0.5). A run is never started while one is still going, and
// nothing runs for people who ask their device for reduced motion.
(function () {
  'use strict';

  var button = document.querySelector('[data-breathe]');
  if (!button) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  var running = true; // the CSS run that starts on load
  button.addEventListener('animationstart', function () { running = true; });
  button.addEventListener('animationend', function () { running = false; });
  button.addEventListener('animationcancel', function () { running = false; });

  // Takes the animation off and puts it back, which starts it again from the first breath.
  function breatheAgain() {
    if (running) return;
    running = true;
    button.style.animation = 'none';
    void button.offsetWidth; // forces the browser to notice the change
    button.style.animation = '';
  }

  // Scrolled back into view: not on the first report (the load run covers it
  // when the button is in view at once), only when it comes in again.
  if ('IntersectionObserver' in window) {
    var seen = null;
    new IntersectionObserver(function (entries) {
      var visible = entries[entries.length - 1].isIntersecting;
      if (visible && seen === false) breatheAgain();
      seen = visible;
    }, { threshold: 0.6 }).observe(button);
  }

  // The pointer "rests": a real mouse stays over the button for a moment.
  var rest = null;
  button.addEventListener('pointerenter', function (event) {
    if (event.pointerType !== 'mouse') return;
    rest = setTimeout(breatheAgain, 350);
  });
  button.addEventListener('pointerleave', function () { clearTimeout(rest); });
})();
