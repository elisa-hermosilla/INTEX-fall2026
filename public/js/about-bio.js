// About page: the "Read Bio" chip on each board card opens the bio in a pop-up.
//
// Without this script nothing is hidden: every bio sits in a <details> on its
// card and opens in place. With it, each <details> is replaced by a real
// button (the chip) that opens the one shared <dialog> (same pattern as the
// inquiry form's pop-up in site.js): focus moves into it, Escape closes it,
// and focus goes back to the chip that opened it.
(function () {
  'use strict';

  var dialog = document.getElementById('bio-dialog');
  if (!dialog || typeof dialog.showModal !== 'function') return;
  var title = dialog.querySelector('[data-bio-title]');
  var role = dialog.querySelector('[data-bio-role]');
  var body = dialog.querySelector('[data-bio-body]');
  var scroller = dialog.querySelector('.dialog-scroll');
  var opener = null;

  document.querySelectorAll('details[data-bio]').forEach(function (details) {
    var name = details.getAttribute('data-bio-name') || '';
    var chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.setAttribute('aria-haspopup', 'dialog');
    chip.appendChild(document.createTextNode('Read Bio'));
    var hidden = document.createElement('span');
    hidden.className = 'visually-hidden';
    hidden.textContent = ' of ' + name;
    chip.appendChild(hidden);
    chip.addEventListener('click', function () {
      opener = chip;
      title.textContent = name;
      role.textContent = details.getAttribute('data-bio-role') || '';
      // The bio is our own server's rendered (and sanitized) Markdown.
      body.innerHTML = details.querySelector('[data-bio-text]').innerHTML;
      scroller.scrollTop = 0;
      dialog.showModal();
      // Move focus to the heading's pop-up close button so a screen reader starts at the top.
      var close = dialog.querySelector('[data-bio-close]');
      if (close) close.focus();
    });
    details.parentNode.insertBefore(chip, details);
    details.hidden = true;
  });

  function close() { dialog.close(); }
  dialog.querySelector('[data-bio-close]').addEventListener('click', close);
  // A click on the dimmed area closes it. The dialog has no padding of its own
  // (its inner area has), so a click on the dialog element itself is outside the box.
  dialog.addEventListener('click', function (event) {
    if (event.target === dialog) close();
  });
  // The browser already returns focus on close; this makes sure of it.
  dialog.addEventListener('close', function () {
    if (opener) opener.focus();
  });
})();
