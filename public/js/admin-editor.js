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
//
// v0.4 changes, all in this file:
//   SEC-07   text is cleaned of raw HTML before the editor sees it, and the
//            editor's own sanitizer is replaced (public/js/md-sanitize.js).
//   SITE-02  text nobody touched comes back unchanged (same file).
//   A11Y-01  Tab and Shift+Tab leave the editing area.
//   A11Y-08  the editing area has a role and a name from its visible label;
//            the toolbar's "more" button has a name; focus shows an outline.

(function () {
  'use strict';

  if (!window.toastui || !window.toastui.Editor) return;
  var clean = window.srcaMdSanitize || { toEditor: function (t) { return t; }, fromEditor: function (t) { return t.trim(); }, sanitizeHtml: null };

  var uid = 0;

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

    // What the editor starts with. Nothing is written back to the textarea
    // until the person really edits, so an untouched field is saved exactly
    // as it was loaded.
    var start = clean.toEditor(area.value);

    var editor;
    try {
      editor = new window.toastui.Editor({
        el: holder,
        initialEditType: 'wysiwyg',
        hideModeSwitch: true, // staff never see Markdown
        usageStatistics: false, // the library must not report to its maker
        initialValue: start,
        // The editor's own safety net, on top of cleaning the text first.
        customHTMLSanitizer: clean.sanitizeHtml || undefined,
        height: 'auto',
        minHeight: area.rows > 6 ? '260px' : '120px',
        autofocus: false,
        toolbarItems: [['heading', 'bold', 'italic'], ['ul', 'ol'], ['link']],
      });
    } catch (err) {
      holder.remove();
      return;
    }

    // Kept on the textarea so a browser test can read what the editor holds
    // (tests/regressions/site-02-roundtrip.test.js). Nothing else uses it.
    area.richEditor = editor;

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

    // A11Y-08: the editing area is a text box named by the field's visible
    // label (aria-labelledby, so the name follows the label), and a label
    // click sends focus to it.
    var label = scope.querySelector('label[for="' + area.id + '"]');
    var surface = holder.querySelector('.toastui-editor-ww-container .ProseMirror') || holder.querySelector('.toastui-editor-ww-container [contenteditable]');
    if (surface) {
      surface.setAttribute('role', 'textbox');
      surface.setAttribute('aria-multiline', 'true');
      if (label) {
        if (!label.id) label.id = 'rich-label-' + (uid += 1);
        surface.setAttribute('aria-labelledby', label.id);
      } else {
        surface.setAttribute('aria-label', 'Text');
      }
      var described = area.getAttribute('aria-describedby');
      if (described) surface.setAttribute('aria-describedby', described);
      surface.setAttribute('data-rich-surface', '');
    }
    if (label) label.addEventListener('click', function (event) { event.preventDefault(); editor.focus(); });

    // Second layer (SEC-07). The editor's own sanitizer handles raw HTML, but
    // Markdown's own syntax, [text](javascript:...) and ![](https://elsewhere/x.png),
    // still becomes a link or an image. The text is cleaned before it gets here;
    // this guard watches the editing area and strips any link or image address
    // that is not allowed, any event-handler attribute and any inline style,
    // whatever way it arrived (a paste, a bug in the first layer).
    function guard(root) {
      root.querySelectorAll('img[src]').forEach(function (img) {
        if (clean.isSameSiteImage && !clean.isSameSiteImage(img.getAttribute('src'))) img.removeAttribute('src');
      });
      root.querySelectorAll('a[href]').forEach(function (a) {
        if (clean.isSafeLink && !clean.isSafeLink(a.getAttribute('href'))) a.removeAttribute('href');
      });
      root.querySelectorAll('*').forEach(function (el) {
        Array.prototype.slice.call(el.attributes).forEach(function (attr) {
          if (/^on/i.test(attr.name) || (attr.name === 'style' && el !== root && !el.closest('.toastui-editor-defaultUI-toolbar'))) {
            // The editor sets its own min-height inline on its outer box; leave that.
            if (attr.name === 'style' && /^(min-)?height/.test(attr.value.trim())) return;
            el.removeAttribute(attr.name);
          }
        });
      });
    }
    if (surface && window.MutationObserver) {
      guard(surface);
      new MutationObserver(function () { guard(surface); }).observe(surface, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'href', 'style'] });
    }

    // The toolbar's "more" button appears only when the toolbar is too narrow
    // for every button; it is an icon with no text, so it needs a name. The
    // toolbar can be redrawn when it resizes, so the name is set again then.
    var toolbarEl = holder.querySelector('.toastui-editor-defaultUI-toolbar');
    function nameToolbarButtons() {
      holder.querySelectorAll('.toastui-editor-toolbar-icons').forEach(function (button) {
        if (button.getAttribute('aria-label')) return;
        if (button.classList.contains('more')) {
          button.setAttribute('aria-label', 'More formatting tools');
          button.setAttribute('aria-haspopup', 'true');
        }
      });
    }
    nameToolbarButtons();
    if (toolbarEl && window.MutationObserver) new MutationObserver(nameToolbarButtons).observe(toolbarEl, { childList: true, subtree: true });

    // A11Y-01 (WCAG 2.1.2): the editor must not keep the keyboard. Tab inside
    // the editing area used to indent or insert spaces and focus never left.
    // This listener sees the key first (capture phase, on the holder around the
    // editing area) and stops the editor from using it, so the browser moves
    // focus to the next control (Shift+Tab: the previous one). Indenting is
    // still possible with the toolbar's list buttons.
    holder.addEventListener('keydown', function (event) {
      if (event.key !== 'Tab' || event.ctrlKey || event.altKey || event.metaKey) return;
      if (!event.target.closest || !event.target.closest('.toastui-editor-ww-container')) return;
      event.stopPropagation();
    }, true);

    // Copy every change into the textarea as Markdown. The "input" event lets
    // the page know something was edited (the unsaved-changes bar listens for it).
    var ready = false;
    setTimeout(function () { ready = true; }, 0);
    editor.on('change', function () {
      if (!ready) return; // the editor's own start-up is not an edit
      var markdown = clean.fromEditor(editor.getMarkdown());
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
