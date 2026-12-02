// Moves focus to a form's error summary (views/partials/form-errors.ejs), so
// keyboard and screen reader users land on the list of problems instead of at
// the top of the page. The summary's links then jump to each field.
//
// Also used after a pop-up form is re-shown with errors: admin-modal.js and
// site.js call window.focusFormErrors(container).

(function () {
  'use strict';

  // Admin pages load this on every page (for pop-ups) and the partial adds it
  // again when a page has errors; run once.
  if (window.focusFormErrors) return;

  function focusErrors(root) {
    var summary = (root || document).querySelector('[data-error-summary]');
    if (!summary) return false;
    summary.focus();
    // Keep it clear of the sticky top bar.
    if (summary.scrollIntoView) summary.scrollIntoView({ block: 'center' });
    return true;
  }

  window.focusFormErrors = focusErrors;

  // A link in the summary focuses its field, not just scrolls to it.
  document.addEventListener('click', function (event) {
    var link = event.target.closest('[data-error-summary] a[href^="#"]');
    if (!link) return;
    var field = document.getElementById(link.getAttribute('href').slice(1));
    if (!field) return;
    event.preventDefault();
    field.focus();
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { focusErrors(document); });
  else focusErrors(document);
})();
