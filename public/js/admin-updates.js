// Donor Newsletter: shows that the AI draft is being written (v0.3).
//
// Creating a draft is an ordinary form post that can take a while, because
// the server waits for the AI. Without a sign that something is happening,
// people pressed the button again or left the page. So when a form marked
// data-ai-draft is sent, its button is disabled, its label becomes a spinner
// with "Drafting...", and a status line (announced by screen readers) says
// to keep the page open. Without JavaScript the form still works; the
// browser's own loading indicator is all the person sees.

(function () {
  'use strict';

  var forms = document.querySelectorAll('form[data-ai-draft]');
  if (!forms.length) return;

  function start(form) {
    var button = form.querySelector('button[type="submit"]');
    var status = form.querySelector('[data-ai-status]');
    form.setAttribute('aria-busy', 'true');
    if (button) {
      button.setAttribute('data-label', button.innerHTML);
      button.innerHTML = '<span class="spinner" aria-hidden="true"></span> ' + (button.getAttribute('data-busy-label') || 'Drafting…');
      // Disabled a moment later: a button disabled during the submit event
      // would stop the form from being sent in some browsers.
      setTimeout(function () { button.disabled = true; }, 0);
    }
    if (status) {
      status.hidden = false;
      // Setting the text now (not in the HTML) makes screen readers announce it.
      status.textContent = status.getAttribute('data-ai-status');
    }
  }

  function reset(form) {
    var button = form.querySelector('button[type="submit"]');
    var status = form.querySelector('[data-ai-status]');
    form.removeAttribute('aria-busy');
    if (button && button.hasAttribute('data-label')) {
      button.innerHTML = button.getAttribute('data-label');
      button.removeAttribute('data-label');
      button.disabled = false;
    }
    if (status) { status.hidden = true; status.textContent = ''; }
  }

  // On the document, and added after admin.js: its "are you sure?" prompt
  // runs first, and a cancelled submit never reaches the loading state.
  document.addEventListener('submit', function (event) {
    var form = event.target;
    if (!form.hasAttribute || !form.hasAttribute('data-ai-draft') || event.defaultPrevented) return;
    if (form.getAttribute('aria-busy') === 'true') { event.preventDefault(); return; } // already sending
    start(form);
  });

  // Coming back with the Back button can show the page as it was left.
  window.addEventListener('pageshow', function (event) {
    if (event.persisted) forms.forEach(reset);
  });
})();
