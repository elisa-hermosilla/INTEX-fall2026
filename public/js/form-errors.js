// The browser side of the shared error pattern (views/partials/form-errors.ejs).
//
// Since v0.6 a form with problems shows one short red line at the top and
// marks each field. This script does two things with that:
//
//   1. Focus goes to the FIRST FIELD with a problem, so the person can start
//      fixing straight away. (The line is role="alert", so a screen reader
//      still announces it.) When no field is marked, focus goes to the line.
//   2. A field's red state is cleared as soon as the person changes it, and
//      the line goes when no marked field is left. The server checks
//      everything again on the next send; this only stops a fixed field from
//      still looking wrong.
//
// Also used after a pop-up form is re-shown with errors: admin-modal.js and
// site.js call window.focusFormErrors(container).

(function () {
  'use strict';

  // Admin pages load this on every page (for pop-ups) and the partial adds it
  // again when a page has errors; run once.
  if (window.focusFormErrors) return;

  // The form (or pop-up body) a line belongs to: the line sits just above or inside its form.
  function scopeOf(line) {
    return line.closest('form') || line.parentNode || document;
  }

  function firstInvalid(scope) {
    // Either mark counts: aria-invalid on the control, or the wrapper class
    // (a group of checkboxes has only the class).
    var marked = scope.querySelector('[aria-invalid="true"], .has-error input, .has-error select, .has-error textarea');
    if (!marked) return null;
    // A group (fieldset of checkboxes) cannot take focus itself: use its first control.
    if (marked.matches('input, select, textarea, button')) return marked;
    return marked.querySelector('input, select, textarea, button') || marked;
  }

  function focusErrors(root) {
    var line = (root || document).querySelector('[data-error-summary]');
    if (!line) return false;
    var target = firstInvalid(scopeOf(line)) || firstInvalid(root || document) || line;
    target.focus();
    // Keep it clear of the sticky top bar.
    if (target.scrollIntoView) target.scrollIntoView({ block: 'center' });
    return true;
  }

  window.focusFormErrors = focusErrors;

  // Takes the red state off one field: the wrapper class, aria-invalid, the
  // short message, and the message's id in aria-describedby.
  function clearField(control) {
    var box = control.closest('.has-error') || control.closest('[aria-invalid="true"]');
    if (!box && control.getAttribute('aria-invalid') !== 'true') return null;
    var scope = control.closest('form') || document;
    var area = box || control;
    area.classList.remove('has-error');
    [area].concat(Array.prototype.slice.call(area.querySelectorAll('[aria-invalid="true"]'))).forEach(function (el) {
      el.removeAttribute('aria-invalid');
    });
    Array.prototype.slice.call(area.querySelectorAll('.field-error')).forEach(function (message) {
      if (message.hasAttribute('data-send-error')) return; // "could not send" is about the whole form
      var id = message.id;
      if (id) {
        Array.prototype.slice.call(scope.querySelectorAll('[aria-describedby~="' + id + '"]')).forEach(function (el) {
          var rest = el.getAttribute('aria-describedby').split(/\s+/).filter(function (x) { return x && x !== id; });
          if (rest.length) el.setAttribute('aria-describedby', rest.join(' '));
          else el.removeAttribute('aria-describedby');
        });
      }
      message.remove();
    });
    return scope;
  }

  function onChange(event) {
    var control = event.target;
    if (!control || !control.closest || !control.matches('input, select, textarea')) return;
    var scope = clearField(control);
    if (!scope) return;
    // Nothing marked any more: the line at the top would now be wrong.
    if (!scope.querySelector('[aria-invalid="true"], .has-error')) {
      // The line is inside the form, or just above it (next to it in the same parent).
      var line = scope.querySelector('[data-error-summary]') || (scope.parentNode && scope.parentNode.querySelector ? scope.parentNode.querySelector(':scope > [data-error-summary]') : null);
      if (line) line.remove();
    }
  }

  document.addEventListener('input', onChange);
  document.addEventListener('change', onChange);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { focusErrors(document); });
  else focusErrors(document);
})();
