// Runs inside the Site Management preview page. The Close button and the
// Escape key ask the admin page that opened the preview to close it. When the
// preview was opened in its own tab (no JavaScript on the admin page), they
// close the tab instead.

(function () {
  'use strict';

  function close() {
    if (window.parent !== window) window.parent.postMessage('srca-close-preview', window.location.origin);
    else window.close();
  }

  var button = document.querySelector('[data-preview-close]');
  if (button) button.addEventListener('click', close);
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') close();
  });
  // Put the keyboard focus on Close, so Escape and Enter both work at once.
  if (button) button.focus();
})();
