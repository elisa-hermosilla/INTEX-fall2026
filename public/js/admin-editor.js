// Visual (Word-style) editor for long text fields in the admin site.
//
// Any <textarea data-rich-editor> becomes a WYSIWYG editor with bold, italic,
// headings, lists and links, and the usual keyboard shortcuts (Ctrl+B,
// Ctrl+I ...). The text is still stored as Markdown: the editor writes
// Markdown back into the textarea, which stays in the form and is what the
// server receives. Public pages keep rendering that Markdown on the server
// with raw HTML switched off, so nothing typed here can inject HTML.
//
// The editor is Toast UI Editor, served from /vendor/toastui/ (no CDN, no
// build step). Without JavaScript, or if the editor fails to load, the
// plain textarea is simply left as it is.

(function () {
  'use strict';

  if (!window.toastui || !window.toastui.Editor) return;

  // The editor writes "<br>" lines for empty paragraphs. Raw HTML is off on
  // the public site, so those would show as text: drop them and tidy the
  // blank lines.
  function clean(markdown) {
    return markdown
      .replace(/^\s*<br\s*\/?>\s*$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  // Turns one textarea into the visual editor. Safe to call twice: a
  // textarea that already has its editor is skipped.
  function upgrade(area) {
    if (area.disabled || area.readOnly) return; // view-only: leave the text as it is
    if (area.hasAttribute('data-rich-ready')) return;
    area.setAttribute('data-rich-ready', '');
    // Look for the field's label and old toolbar near the textarea first: a
    // form shown in a pop-up may repeat an id that is also on the page.
    var scope = area.closest('form') || document;

    var holder = document.createElement('div');
    holder.className = 'rich-editor';
    area.parentNode.insertBefore(holder, area.nextSibling);

    var editor;
    try {
      editor = new window.toastui.Editor({
        el: holder,
        initialEditType: 'wysiwyg',
        hideModeSwitch: true, // staff never see Markdown
        usageStatistics: false, // the library must not report to its maker
        initialValue: area.value,
        height: 'auto',
        minHeight: area.rows > 6 ? '260px' : '120px',
        autofocus: false,
        toolbarItems: [['heading', 'bold', 'italic'], ['ul', 'ol'], ['link']],
      });
    } catch (err) {
      holder.remove();
      return;
    }

    // The textarea stays in the form (hidden) and carries the value. Its
    // "required" check moves to the server, because a hidden required field
    // would silently stop the form from sending.
    area.hidden = true;
    area.required = false;

    // The older Markdown toolbar, hint and preview belong to the plain textarea.
    var toolbar = scope.querySelector('[data-md-toolbar="' + area.id + '"]');
    if (toolbar) {
      toolbar.hidden = true;
      toolbar.setAttribute('data-replaced', '');
      var oldPreview = scope.querySelector('[id="' + toolbar.getAttribute('data-md-preview') + '"]');
      if (oldPreview) oldPreview.hidden = true;
    }
    var field = area.closest('.field') || area.parentNode;
    var hint = field.querySelector('[data-md-hint]');
    if (hint) hint.hidden = true;

    // Give the editing area the field's label, and send label clicks to it.
    var label = scope.querySelector('label[for="' + area.id + '"]');
    var surface = holder.querySelector('.toastui-editor-ww-container [contenteditable]');
    if (surface) {
      surface.setAttribute('role', 'textbox');
      surface.setAttribute('aria-multiline', 'true');
      if (label) surface.setAttribute('aria-label', label.textContent.trim());
    }
    if (label) label.addEventListener('click', function (event) { event.preventDefault(); editor.focus(); });

    // Copy every change into the textarea as Markdown. The "input" event lets
    // the page know something was edited (the unsaved-changes bar listens for it).
    var ready = false;
    setTimeout(function () { ready = true; }, 0);
    editor.on('change', function () {
      if (!ready) return; // the editor's own start-up is not an edit
      var markdown = clean(editor.getMarkdown());
      if (markdown === area.value) return;
      area.value = markdown;
      area.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  function upgradeAll(root) {
    root.querySelectorAll('textarea[data-rich-editor]').forEach(upgrade);
  }
  upgradeAll(document);

  // A form opened in a pop-up arrives after the page has loaded.
  // admin-modal.js announces it with "admin:content"; start its editors then.
  // The textarea inside the pop-up still carries the Markdown, so the form
  // sends the same fields whether it is posted normally or in the background.
  document.addEventListener('admin:content', function (event) { upgradeAll(event.target); });

  // admin.js un-hides every Markdown toolbar when it starts, and may run
  // after this file: hide the replaced ones again once the page has loaded.
  window.addEventListener('load', function () {
    document.querySelectorAll('[data-md-toolbar][data-replaced]').forEach(function (bar) { bar.hidden = true; });
  });
})();
