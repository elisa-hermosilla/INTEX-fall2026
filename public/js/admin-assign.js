// Assign All pop-up helper (v0.5). Loaded on the Inquiries page and on the
// Assign All page. Optional: without JavaScript the form still works, each row
// has its own select, and "Set all to" (which needs this file) stays hidden.
//
// The pop-up's content is fetched and inserted by admin-modal.js, and scripts
// inside it do not run, so this file listens on the document:
//   - a change of "Set all to" fills every row's select (rows can still be
//     changed after); "Choose to fill every row" does nothing;
//   - "Set all to" is revealed when the form arrives (admin:content) or when
//     the page itself has it.

(function () {
  'use strict';

  function reveal(root) {
    root.querySelectorAll('[data-js-only][hidden]').forEach(function (el) { el.hidden = false; });
  }

  reveal(document);
  document.addEventListener('admin:content', function (event) { reveal(event.target); });

  document.addEventListener('change', function (event) {
    var picker = event.target.closest && event.target.closest('[data-set-all]');
    if (!picker || picker.value === '') return;
    var form = picker.closest('form');
    if (!form) return;
    // "none" is the empty choice of every row, "Leave unassigned".
    var value = picker.value === 'none' ? '' : picker.value;
    form.querySelectorAll('select[data-row-owner]').forEach(function (select) {
      select.value = value;
    });
    // Let the pop-up know something was chosen (it asks before closing with unsaved changes).
    form.dispatchEvent(new Event('change', { bubbles: true }));
  });
})();
