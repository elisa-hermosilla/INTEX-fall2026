// Invite User form (v0.6): the Temporary password field is shown only while
// "Set a password now" is selected.
//
// Markup (views/admin/users/form.ejs):
//   <input type="radio" name="setup" value="invite|password">
//   <div data-invite-password> label, password field, hint, error </div>
//
// Decisions:
//   - Without JavaScript the container is simply visible, with its "(only for
//     Set a password now)" note, as before. This script only hides it.
//   - Hiding clears the value and sets `disabled`, so a password typed and then
//     abandoned is never sent (and never saved). The server ignores it as well
//     unless setup=password.
//   - Focus is never moved: the field comes right after the radio buttons in
//     the tab order, so a keyboard user simply tabs into it.
//   - A form that comes back with an error while "Set a password now" was
//     chosen has that radio checked, so the field shows (with its error).
//   - Set up again for pop-ups, which arrive after the page loads
//     ("admin:content", sent by admin-modal.js).

(function () {
  'use strict';

  function setUp(root) {
    root.querySelectorAll('[data-invite-password]').forEach(function (box) {
      if (box.hasAttribute('data-invite-ready')) return;
      var form = box.closest('form');
      var input = box.querySelector('input[name="temp_password"]');
      if (!form || !input) return;
      box.setAttribute('data-invite-ready', '');
      var radios = form.querySelectorAll('input[type="radio"][name="setup"]');

      function update() {
        var wanted = form.querySelector('input[type="radio"][name="setup"]:checked');
        var show = Boolean(wanted) && wanted.value === 'password';
        box.hidden = !show;
        input.disabled = !show;
        if (!show) {
          input.value = '';
          // Put the show-password eye back to "hidden" so the next time starts clean.
          var eye = box.querySelector('[data-password-toggle][aria-pressed="true"]');
          if (eye) eye.click();
        }
      }

      Array.prototype.forEach.call(radios, function (radio) { radio.addEventListener('change', update); });
      update();
    });
  }

  setUp(document);
  document.addEventListener('admin:content', function (event) { setUp(event.target); });
})();
