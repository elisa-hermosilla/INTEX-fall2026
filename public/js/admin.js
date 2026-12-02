// Admin site enhancements. Forms and links all work without this file.

(function () {
  'use strict';

  // --- The sidebar <details> is closed in the HTML (so phones do not jump when
  //     this script runs, A11Y-05). The desktop CSS shows the menu whatever its
  //     state; here it is also opened on desktop so a screen reader hears
  //     "expanded", and so browsers without ::details-content show it too.
  var menu = document.querySelector('.sidebar details');
  if (menu) {
    var desktop = window.matchMedia('(min-width: 960px)');
    var syncMenu = function () { if (desktop.matches) menu.setAttribute('open', ''); };
    syncMenu();
    if (desktop.addEventListener) desktop.addEventListener('change', syncMenu);
  }

  // --- Confirm destructive or outward-facing actions in plain language.
  //     <form data-confirm="This sends the update to 42 people."> ...
  document.addEventListener('submit', function (event) {
    var form = event.target;
    var submitter = event.submitter;
    var message = (submitter && submitter.getAttribute('data-confirm')) || form.getAttribute('data-confirm');
    if (message && !window.confirm(message)) {
      event.preventDefault();
      return;
    }
    // Prevent an accidental second click from sending the form twice.
    if (form.hasAttribute('data-once')) {
      var buttons = form.querySelectorAll('button[type="submit"], button:not([type])');
      setTimeout(function () {
        buttons.forEach(function (b) { b.disabled = true; });
      }, 0);
    }
  });

  // --- Native dialogs: <button data-open-dialog="id"> and <button data-close-dialog>.
  //     Each dialog's form also exists at a full-page URL, so it works without JS.
  document.addEventListener('click', function (event) {
    var opener = event.target.closest('[data-open-dialog]');
    if (opener) {
      var dialog = document.getElementById(opener.getAttribute('data-open-dialog'));
      if (dialog && dialog.showModal) {
        event.preventDefault();
        dialog.showModal(); // the browser restores focus to the opener on close
      }
      return;
    }
    var closer = event.target.closest('[data-close-dialog]');
    if (closer) {
      var parent = closer.closest('dialog');
      if (parent) parent.close();
    }
  });

  // --- Selects that filter a list submit their form when changed.
  document.querySelectorAll('[data-autosubmit]').forEach(function (el) {
    el.addEventListener('change', function () { el.form.submit(); });
  });

  // --- Markdown toolbar: inserts Markdown around the selection. The textarea
  //     works fine without it.
  document.querySelectorAll('[data-md-toolbar]').forEach(function (bar) {
    var area = document.getElementById(bar.getAttribute('data-md-toolbar'));
    if (!area) return;
    bar.hidden = false;

    function wrap(before, after, placeholder) {
      var start = area.selectionStart;
      var end = area.selectionEnd;
      var selected = area.value.slice(start, end) || placeholder;
      area.setRangeText(before + selected + after, start, end, 'select');
      area.selectionStart = start + before.length;
      area.selectionEnd = start + before.length + selected.length;
      area.focus();
    }

    bar.addEventListener('click', function (event) {
      var button = event.target.closest('button[data-md]');
      if (!button) return;
      var kind = button.getAttribute('data-md');
      if (kind === 'bold') wrap('**', '**', 'bold text');
      if (kind === 'italic') wrap('*', '*', 'italic text');
      if (kind === 'link') wrap('[', '](https://)', 'link text');
      if (kind === 'list') {
        var start = area.selectionStart;
        var end = area.selectionEnd;
        var lines = (area.value.slice(start, end) || 'List item').split('\n');
        area.setRangeText(lines.map(function (l) { return '- ' + l; }).join('\n'), start, end, 'end');
        area.focus();
      }
      if (kind === 'preview') {
        var target = document.getElementById(bar.getAttribute('data-md-preview'));
        var token = bar.getAttribute('data-csrf');
        button.disabled = true;
        fetch('/admin/markdown-preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
          body: JSON.stringify({ text: area.value }),
        })
          .then(function (res) { return res.ok ? res.json() : Promise.reject(); })
          .then(function (data) {
            target.hidden = false;
            target.innerHTML = data.html; // HTML comes from our server's sanitizing Markdown renderer
          })
          .catch(function () {
            target.hidden = false;
            target.textContent = 'Preview is not available right now. Your text is unchanged.';
          })
          .finally(function () { button.disabled = false; });
      }
    });
  });
})();
