// Site Management enhancements: the "unsaved changes" bar, the warning before
// leaving with unsaved changes, and the full-screen preview.
// Everything still works without this file: the form has plain Save Draft,
// Publish and Preview buttons, and Preview links open in a new tab.

(function () {
  'use strict';

  var form = document.querySelector('[data-section-form]');
  var dialog = document.getElementById('preview-dialog');
  var frame = dialog && dialog.querySelector('[data-preview-frame]');
  var dirty = false;
  var leaving = false; // true while a Save Draft or Publish is being sent

  // ---------------------------------------------------------------- preview
  function openPreview() {
    if (dialog && !dialog.open) dialog.showModal();
  }

  if (dialog) {
    // Empty the frame when the preview closes, so an old preview never flashes up next time.
    dialog.addEventListener('close', function () { frame.src = 'about:blank'; });

    // The preview page asks to be closed (its Close button, or Escape pressed
    // while the keyboard focus is inside the frame).
    window.addEventListener('message', function (event) {
      if (event.origin === window.location.origin && event.data === 'srca-close-preview' && dialog.open) dialog.close();
    });

    // Preview links (a saved version, or the saved state of a section).
    document.addEventListener('click', function (event) {
      var link = event.target.closest('[data-preview-link]');
      if (!link) return;
      event.preventDefault();
      // With unsaved edits on the screen, preview those instead of what is saved.
      var liveButton = dirty && form ? form.querySelector('[data-preview-button]') : null;
      if (liveButton) {
        liveButton.click();
        return;
      }
      frame.src = link.href;
      openPreview();
    });
  }

  if (!form) return;

  // ---------------------------------------------------------------- unsaved changes
  var bar = form.querySelector('[data-unsaved-bar]');
  var plain = form.querySelector('[data-plain-buttons]');
  if (!bar) return; // view-only: nothing to save

  // The bar replaces the plain buttons.
  if (plain) plain.hidden = true;

  function markDirty() {
    if (dirty) return;
    dirty = true;
    bar.hidden = false;
  }
  form.addEventListener('input', markDirty);
  form.addEventListener('change', markDirty);
  // A form sent back with problems still holds edits that were not saved.
  if (document.querySelector('[data-error-summary]')) markDirty();

  // Listening on window means this runs after admin.js (on document) has had
  // its chance to cancel the submit with its "Publish ...?" question.
  window.addEventListener('submit', function (event) {
    if (event.target !== form) return;
    var button = event.submitter;
    if (button && button.hasAttribute('data-preview-button') && dialog) {
      // Send the form into the preview frame instead of leaving the page.
      form.target = frame.name;
      openPreview();
      setTimeout(function () { form.removeAttribute('target'); }, 0);
      return;
    }
    // Only stop warning about unsaved changes if the submit really goes ahead.
    if (!event.defaultPrevented) leaving = true;
  });

  // Browsers show their own wording; the event only decides whether to ask.
  window.addEventListener('beforeunload', function (event) {
    if (!dirty || leaving) return;
    event.preventDefault();
    event.returnValue = '';
  });
})();
