// The "show password" eye button (v0.6), for every password field.
//
// Markup (written by passwordToggle() in src/view-helpers.js):
//   <div class="password-field">
//     <input id="password" type="password" ...>
//     <button type="button" hidden data-password-toggle aria-controls="password"
//             aria-pressed="false" aria-label="Show password">eye icons</button>
//   </div>
//
// Decisions:
//   - The button is in the page but hidden; this script un-hides it. Without
//     JavaScript there is no dead button, and the field works as before.
//   - type="button", so it can never submit the form.
//   - The caret and focus stay in the field: people toggle while typing.
//   - The field goes back to hidden when its form is sent, so a shown
//     password is not left readable on screen (or offered to the browser's
//     form history as plain text).
//   - autocomplete is never touched: password managers keep working.

(function () {
  'use strict';

  function setShown(button, input, shown) {
    // Changing the type can reset the caret, so remember it first.
    var start = null;
    var end = null;
    try { start = input.selectionStart; end = input.selectionEnd; } catch (e) { /* not available for this type */ }
    input.type = shown ? 'text' : 'password';
    button.setAttribute('aria-pressed', shown ? 'true' : 'false');
    button.setAttribute('aria-label', shown ? 'Hide password' : 'Show password');
    button.title = shown ? 'Hide password' : 'Show password';
    return { start: start, end: end };
  }

  function setUp(root) {
    Array.prototype.slice.call((root || document).querySelectorAll('[data-password-toggle][hidden]')).forEach(function (button) {
      var input = document.getElementById(button.getAttribute('aria-controls'));
      if (!input) return;
      button.hidden = false;
      // Room for the button inside the field (see .password-field in base.css).
      button.parentNode.classList.add('has-toggle');
    });
  }

  document.addEventListener('click', function (event) {
    var button = event.target.closest('[data-password-toggle]');
    if (!button) return;
    var input = document.getElementById(button.getAttribute('aria-controls'));
    if (!input) return;
    var caret = setShown(button, input, input.type === 'password');
    input.focus();
    if (caret.start !== null) {
      try { input.setSelectionRange(caret.start, caret.end); } catch (e) { /* leave the caret where the browser put it */ }
    }
  });

  // Capture phase: runs before any other submit handler reads or sends the form.
  document.addEventListener('submit', function (event) {
    Array.prototype.slice.call(event.target.querySelectorAll('[data-password-toggle][aria-pressed="true"]')).forEach(function (button) {
      var input = document.getElementById(button.getAttribute('aria-controls'));
      if (input) setShown(button, input, false);
    });
  }, true);

  // Admin pop-ups put new forms into the page (public/js/admin-modal.js).
  document.addEventListener('admin:content', function (event) { setUp(event.target); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setUp(document); });
  else setUp(document);
})();
