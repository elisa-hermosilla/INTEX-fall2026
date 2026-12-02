// Pop-ups ("modals") for the admin site (v0.3). Loaded on every admin page.
//
// Two kinds, one look and one behavior:
//
//   1. A dialog already in the page:
//        <button data-open-dialog="some-id">...</button>
//        <dialog id="some-id"> <h2>Title</h2> ... </dialog>
//
//   2. A short form that lives on its own page, opened in the shared pop-up:
//        <a href="/admin/contacts/5/edit" data-modal>Edit record</a>
//      The link is an ordinary link, so without JavaScript it simply opens
//      the form's page. With JavaScript this file fetches that same page,
//      takes the part marked data-modal-form out of it, and shows it in the
//      pop-up. Saving posts the form in the background:
//        - the server redirects (success)  -> the browser goes there
//        - the server sends the form again -> validation errors show inside
//                                             the pop-up
//      So every form is written once, as a normal page, and works both ways.
//
//      On the form's page:
//        <div data-modal-form> ... <form method="post"> ... </form> </div>
//        <a href="/back" data-modal-cancel>Cancel</a>   closes the pop-up
//      Optional: data-modal-title="..." on the data-modal-form element
//      (otherwise the page's <h1> is the title); data-modal-size="wide" on
//      the link for a wider pop-up.
//
// Every pop-up gets: an X button at the top right, closing on Escape and on a
// click outside (asking first if a form in it has unsaved changes), focus
// moved inside and returned to the button that opened it, and a body that
// scrolls inside the rounded corners.
//
// After new content is put in a pop-up, the event "admin:content" is sent
// from it, so other scripts (the visual editor, pickers) can set themselves up.
//
// Three v0.4 additions (Area D, CRM-05 and CRM-10):
//   - A session that expired while a pop-up was open: Save used to jump to the
//     sign-in page and the typed text was lost; after signing in the person
//     landed on an address that only accepts POST. Now the typed text is kept
//     in sessionStorage (this tab only, removed as soon as it is put back, and
//     dropped after an hour), the person signs in and returns to the page the
//     pop-up was opened from, and the same pop-up opens again with the text
//     in it (see stashForm and restoreAfterSignIn).
//   - A button with its own formaction (the reply form's "Draft with AI") posts
//     to that address, as a browser would.
//   - A link marked data-close-after (the two Export CSV choices, which start a
//     download) closes the pop-up once clicked.

(function () {
  'use strict';

  var CLOSE_ICON = '<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  var UNSAVED = 'Close without saving your changes?';

  // ---------------------------------------------------------------- shared behavior
  // Gives any <dialog> the standard head (title + X) and a scrolling body.
  function upgrade(dialog) {
    if (dialog.hasAttribute('data-modal-ready') || dialog.hasAttribute('data-no-upgrade')) return;
    dialog.setAttribute('data-modal-ready', '');
    dialog.classList.add('modal');

    var body = dialog.querySelector(':scope > .modal-body');
    if (!body) {
      body = document.createElement('div');
      body.className = 'modal-body';
      while (dialog.firstChild) body.appendChild(dialog.firstChild);
      var head = document.createElement('div');
      head.className = 'modal-head';
      // The dialog's own heading becomes the title in the head.
      var title = body.querySelector(':scope > h2, :scope > form > h2:first-child');
      if (title) head.appendChild(title);
      else head.appendChild(document.createElement('span'));
      dialog.appendChild(head);
      dialog.appendChild(body);
    }
    var headEl = dialog.querySelector(':scope > .modal-head');
    if (headEl && !headEl.querySelector('.modal-close')) {
      var close = document.createElement('button');
      close.type = 'button';
      close.className = 'modal-close';
      close.setAttribute('aria-label', 'Close');
      close.setAttribute('data-close-dialog', '');
      close.innerHTML = CLOSE_ICON;
      headEl.appendChild(close);
    }

    // Typing or choosing anything marks the pop-up as having unsaved changes.
    // Filters apply at once, so they never count.
    function touch(event) {
      if (event.target.closest('[data-autosubmit], [type="search"]')) return;
      dialog.setAttribute('data-dirty', '');
    }
    dialog.addEventListener('input', touch);
    dialog.addEventListener('change', touch);

    // Escape. The browser fires "cancel" first; stopping it keeps the dialog open.
    dialog.addEventListener('cancel', function (event) {
      if (!mayClose(dialog)) event.preventDefault();
    });
    // A click on the dimmed area outside lands on the <dialog> element itself.
    // mousedown is checked too, so dragging a text selection out of a field
    // and releasing over the backdrop does not close the pop-up.
    var downOutside = false;
    dialog.addEventListener('mousedown', function (event) { downOutside = event.target === dialog; });
    dialog.addEventListener('click', function (event) {
      if (event.target === dialog && downOutside) requestClose(dialog);
    });
    dialog.addEventListener('close', function () { dialog.removeAttribute('data-dirty'); });
  }

  function mayClose(dialog) {
    return !dialog.hasAttribute('data-dirty') || window.confirm(UNSAVED);
  }

  function requestClose(dialog) {
    if (mayClose(dialog)) dialog.close();
  }

  function open(dialog) {
    upgrade(dialog);
    dialog.removeAttribute('data-dirty');
    if (!dialog.open) dialog.showModal(); // the browser returns focus to the opener on close
  }

  // ---------------------------------------------------------------- the shared pop-up for forms
  var shared = null;
  function sharedDialog() {
    if (shared) return shared;
    shared = document.createElement('dialog');
    shared.id = 'admin-modal';
    shared.setAttribute('aria-labelledby', 'admin-modal-title');
    shared.innerHTML = '<div class="modal-head"><h2 id="admin-modal-title"></h2></div><div class="modal-body" data-modal-content></div>';
    document.body.appendChild(shared);
    upgrade(shared);
    shared.addEventListener('close', function () { shared.querySelector('[data-modal-content]').textContent = ''; });
    return shared;
  }

  function parse(html) {
    return new DOMParser().parseFromString(html, 'text/html');
  }

  // Puts the form part of a fetched page into the pop-up. Returns false when
  // the page has no such part (then the caller falls back to a normal visit).
  function fill(dialog, doc) {
    var part = doc.querySelector('[data-modal-form]');
    if (!part) return false;
    var heading = part.getAttribute('data-modal-title') || (doc.querySelector('h1') ? doc.querySelector('h1').textContent : '');
    dialog.querySelector('#admin-modal-title').textContent = heading.trim();
    var content = dialog.querySelector('[data-modal-content]');
    content.textContent = '';
    content.appendChild(document.importNode(part, true));
    content.dispatchEvent(new CustomEvent('admin:content', { bubbles: true }));
    return true;
  }

  function focusFirst(dialog) {
    var content = dialog.querySelector('[data-modal-content]');
    // The shared error pattern (A11Y-07): when the form came back with
    // problems, focus goes to the summary that lists them (form-errors.js).
    if (window.focusFormErrors && window.focusFormErrors(content)) return;
    var target =
      content.querySelector('[aria-invalid="true"]') ||
      content.querySelector('[autofocus]') ||
      content.querySelector('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])') ||
      dialog.querySelector('.modal-close');
    if (target) target.focus();
  }

  function showMessage(dialog, text) {
    var content = dialog.querySelector('[data-modal-content]');
    var old = content.querySelector('[data-modal-problem]');
    if (old) old.remove();
    var box = document.createElement('div');
    box.className = 'alert alert-error';
    box.setAttribute('role', 'alert');
    box.setAttribute('data-modal-problem', '');
    box.textContent = text;
    content.insertBefore(box, content.firstChild);
  }

  function openRemote(link, after) {
    var url = link.href;
    var dialog = sharedDialog();
    dialog.classList.toggle('modal-wide', link.getAttribute('data-modal-size') === 'wide');
    // Remembered so an expired session can bring the same pop-up back after sign-in.
    dialog.setAttribute('data-opened-from', url);
    dialog.setAttribute('data-opened-size', link.getAttribute('data-modal-size') || '');
    link.setAttribute('aria-busy', 'true');
    fetch(url, { credentials: 'same-origin', headers: { 'X-Requested-With': 'fetch' } })
      .then(function (res) { return res.text(); })
      .then(function (html) {
        if (!fill(dialog, parse(html))) { window.location.href = url; return; }
        open(dialog);
        focusFirst(dialog);
        if (after) after(dialog);
      })
      .catch(function () { window.location.href = url; }) // offline or blocked: let the browser show why
      .finally(function () { link.removeAttribute('aria-busy'); });
  }

  // Sends a form from the pop-up in the background.
  function submitRemote(dialog, form, submitter) {
    var data = new FormData(form);
    if (submitter && submitter.name) data.append(submitter.name, submitter.value);
    var multipart = (form.getAttribute('enctype') || '').toLowerCase() === 'multipart/form-data';
    var buttons = form.querySelectorAll('button');
    buttons.forEach(function (b) { b.disabled = true; });
    dialog.setAttribute('aria-busy', 'true');

    // getAttribute, not form.action: a form with a button named "action"
    // (the reply form has one) makes form.action point at that button.
    // A button with its own formaction (Draft with AI) posts there instead.
    var target = (submitter && submitter.getAttribute('formaction')) || form.getAttribute('action') || window.location.href;
    fetch(target, {
      method: 'POST',
      credentials: 'same-origin',
      // X-Modal asks the server to answer a redirect as { redirect: url }
      // (see src/routes/admin/index.js), so the one-time success message is
      // still there when the browser goes to that page.
      headers: { 'X-Requested-With': 'fetch', 'X-Modal': '1' },
      body: multipart ? data : new URLSearchParams(data),
    })
      .then(function (res) {
        var type = res.headers.get('content-type') || '';
        if (type.indexOf('application/json') !== -1) {
          return res.json().then(function (answer) {
            if (!answer.redirect) throw new Error('unexpected answer');
            // The session expired: keep what was typed, sign in, come back to this page.
            if (answer.redirect.indexOf('/sign-in') === 0) {
              stashForm(dialog, form);
              dialog.removeAttribute('data-dirty');
              window.location.assign('/sign-in?next=' + encodeURIComponent(window.location.pathname + window.location.search));
              return;
            }
            dialog.removeAttribute('data-dirty');
            var here = window.location.pathname + window.location.search;
            var there = answer.redirect.split('#')[0];
            // Going to the page we are already on does not reload it by itself.
            if (there === here) window.location.reload();
            else window.location.assign(answer.redirect);
          });
        }
        return res.text().then(function (html) {
          var doc = parse(html);
          if (fill(dialog, doc)) { focusFirst(dialog); return; }
          // Not a form (for example "You do not have access"): show its message.
          var main = doc.querySelector('main');
          showMessage(dialog, main ? main.textContent.replace(/\s+/g, ' ').trim().slice(0, 300) : 'That did not work. Please try again.');
          buttons.forEach(function (b) { b.disabled = false; });
        });
      })
      .catch(function () {
        showMessage(dialog, 'Could not save. Check your connection and try again. Nothing you typed is lost.');
        buttons.forEach(function (b) { b.disabled = false; });
      })
      .finally(function () { dialog.removeAttribute('aria-busy'); });
  }

  // ---------------------------------------------------------------- expired session (CRM-05)
  var STASH = 'srcAdminPopupDraft';
  var STASH_MAX_AGE = 60 * 60 * 1000; // an hour: long enough to sign in again, short enough not to linger

  // Keeps the visible things the person typed or chose. Hidden fields (tokens,
  // versions, ids) are not kept: the pop-up is fetched again and brings new ones.
  // Passwords and files are never kept.
  function stashForm(dialog, form) {
    try {
      var fields = [];
      Array.prototype.forEach.call(form.elements, function (el) {
        var type = (el.type || '').toLowerCase();
        if (!el.name || el.disabled || el.name.charAt(0) === '_') return;
        if (['hidden', 'password', 'file', 'submit', 'button', 'image', 'reset'].indexOf(type) !== -1) return;
        if (type === 'checkbox' || type === 'radio') fields.push({ name: el.name, value: el.value, checked: el.checked });
        else fields.push({ name: el.name, value: el.value });
      });
      window.sessionStorage.setItem(STASH, JSON.stringify({
        page: window.location.pathname + window.location.search,
        formUrl: dialog.getAttribute('data-opened-from'),
        size: dialog.getAttribute('data-opened-size') || '',
        at: Date.now(),
        fields: fields
      }));
    } catch (e) { /* storage blocked or full: the person simply signs in again */ }
  }

  function restoreAfterSignIn() {
    var saved = null;
    try {
      var raw = window.sessionStorage.getItem(STASH);
      if (!raw) return;
      saved = JSON.parse(raw);
      // Only on the page the pop-up was opened from; anywhere else it waits.
      if (!saved || Date.now() - saved.at > STASH_MAX_AGE) { window.sessionStorage.removeItem(STASH); return; }
      if (saved.page !== window.location.pathname + window.location.search) return;
      window.sessionStorage.removeItem(STASH);
    } catch (e) { return; }
    if (!saved.formUrl || !('showModal' in HTMLDialogElement.prototype)) return;
    var opener = document.createElement('a');
    opener.href = saved.formUrl;
    if (saved.size) opener.setAttribute('data-modal-size', saved.size);
    openRemote(opener, function (dialog) {
      var content = dialog.querySelector('[data-modal-content]');
      saved.fields.forEach(function (f) {
        Array.prototype.forEach.call(content.querySelectorAll('input, select, textarea'), function (el) {
          if (el.name !== f.name) return;
          var type = (el.type || '').toLowerCase();
          if (type === 'checkbox' || type === 'radio') { if (el.value === f.value) el.checked = Boolean(f.checked); }
          else if (type !== 'hidden') el.value = f.value;
        });
      });
      dialog.setAttribute('data-dirty', ''); // closing it still asks first
      showMessage(dialog, 'You were signed out while this window was open. You are signed in again and what you typed was put back. Check it, then save.');
    });
  }

  // ---------------------------------------------------------------- wiring
  document.querySelectorAll('dialog').forEach(upgrade);
  restoreAfterSignIn();

  // Capture phase, so this runs before the older opener in admin.js.
  document.addEventListener('click', function (event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;

    var opener = event.target.closest('[data-open-dialog]');
    if (opener) {
      var target = document.getElementById(opener.getAttribute('data-open-dialog'));
      if (target && target.showModal) {
        event.preventDefault();
        event.stopPropagation();
        open(target);
      }
      return;
    }

    // A link that starts a download: close the pop-up it is in, and let the click go through.
    var after = event.target.closest('a[data-close-after]');
    if (after && after.closest('dialog')) {
      var holder = after.closest('dialog');
      setTimeout(function () { holder.removeAttribute('data-dirty'); if (holder.open) holder.close(); }, 400);
      return;
    }

    var closer = event.target.closest('[data-close-dialog], [data-modal-cancel]');
    if (closer) {
      var parent = closer.closest('dialog');
      if (parent && parent.open) {
        event.preventDefault();
        event.stopPropagation();
        requestClose(parent);
      }
      return;
    }

    var link = event.target.closest('a[data-modal]');
    if (link && 'showModal' in HTMLDialogElement.prototype) {
      event.preventDefault();
      openRemote(link);
    }
  }, true);

  // A form inside the shared pop-up is sent in the background. This listener
  // is on the document (bubble phase, added after admin.js), so the confirm
  // prompts in admin.js run first and can cancel.
  document.addEventListener('submit', function (event) {
    var form = event.target;
    var dialog = form.closest('#admin-modal');
    if (!dialog || event.defaultPrevented) return;
    if ((form.getAttribute('method') || 'get').toLowerCase() !== 'post' || form.hasAttribute('data-modal-skip')) return;
    event.preventDefault();
    submitRemote(dialog, form, event.submitter);
  });

  // ---------------------------------------------------------------- notifications
  // Every message can be dismissed. Messages are one-time already: they are
  // not shown again on the next page.
  function dismissible(alert) {
    if (alert.querySelector('.alert-close') || alert.closest('dialog') || alert.hasAttribute('data-keep')) return;
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'alert-close';
    button.setAttribute('aria-label', 'Dismiss this message');
    button.innerHTML = CLOSE_ICON;
    button.addEventListener('click', function () { alert.remove(); });
    alert.appendChild(button);
  }
  document.querySelectorAll('.staff-main .alert-success, .staff-main .alert-info, .staff-main > .alert').forEach(dismissible);

  // Some pages show a message because of a marker in the address
  // (for example ?created=1). Remove the marker, so reloading or coming back
  // with the Back button does not show the message again.
  var marked = document.querySelector('[data-clear-query]');
  if (marked && window.history.replaceState) {
    var params = new URLSearchParams(window.location.search);
    marked.getAttribute('data-clear-query').split(',').forEach(function (name) { params.delete(name.trim()); });
    var query = params.toString();
    window.history.replaceState(null, '', window.location.pathname + (query ? '?' + query : '') + window.location.hash);
  }
})();
