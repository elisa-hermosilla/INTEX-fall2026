// Small enhancements for the reply form (loaded on the inquiry page and the
// reply page; the reply form itself also opens in a pop-up on the inquiry page,
// and a pop-up's own scripts do not run, so this file listens on the document).
//
// Everything here is optional: without JavaScript the server does the same
// checks (see the reply and draft routes in src/routes/admin/crm.js).
//
//   data-confirm-filled="Send this reply?"   ask only when the reply box has text.
//        An EMPTY box used to ask "Send this reply?" first and only then be told
//        it was empty (CRM-11); now the server answers an empty box at once.
//   data-draft-ai                            "Draft with AI": when the box already has
//        text, ask before replacing it (CRM-08), and tell the server the person agreed.
//
// Capture phase (the third argument true), so this runs before the shared
// confirm and submit handlers in admin.js and admin-modal.js; stopping the
// event here stops them too.

(function () {
  'use strict';

  document.addEventListener('submit', function (event) {
    var button = event.submitter;
    if (!button) return;
    var form = event.target;
    var area = form.querySelector('textarea[name="body"]');
    var filled = Boolean(area && area.value.trim() !== '');

    var sendMessage = button.getAttribute('data-confirm-filled');
    if (sendMessage && filled && !window.confirm(sendMessage)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }

    if (button.hasAttribute('data-draft-ai') && filled) {
      if (!window.confirm('Replace the text in the box with an AI draft? What you typed will be lost.')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      // The person agreed, so the server does not need to ask again.
      var agreed = form.querySelector('input[name="replace"]');
      if (!agreed) {
        agreed = document.createElement('input');
        agreed.type = 'hidden';
        agreed.name = 'replace';
        form.appendChild(agreed);
      }
      agreed.value = '1';
    }
  }, true);
})();
