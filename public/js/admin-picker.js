// Searchable picker for a long list of checkboxes (v0.3). Used for "Assigned
// projects" on the Invite User and user edit forms.
//
// The checkboxes in the page are the real form fields: they are what the
// server receives, and without this file they are a plain checklist that
// works by itself. This file only adds two conveniences on top:
//
//   - a search box that hides the options that do not match
//   - the ticked options shown as "chips" above the list; pressing a chip
//     removes it (unticks its checkbox)
//
// Markup (see views/admin/users/form.ejs):
//   <fieldset data-picker>
//     <div data-picker-tools hidden>
//       <div data-picker-chosen></div>            chips are put here
//       <p data-picker-count aria-live="polite">  "2 projects selected"
//       <input type="search" data-picker-search>
//     </div>
//     <div data-picker-options>
//       <label><input type="checkbox" ...> <span data-picker-name>Name</span></label> ...
//     </div>
//     <p data-picker-empty hidden>No project matches that search.</p>
//   </fieldset>

(function () {
  'use strict';

  function setUp(picker) {
    if (picker.hasAttribute('data-picker-ready')) return;
    var tools = picker.querySelector('[data-picker-tools]');
    var chosen = picker.querySelector('[data-picker-chosen]');
    var count = picker.querySelector('[data-picker-count]');
    var search = picker.querySelector('[data-picker-search]');
    var empty = picker.querySelector('[data-picker-empty]');
    var one = picker.getAttribute('data-picker-noun') || 'project';
    var many = picker.getAttribute('data-picker-noun-plural') || 'projects';
    var options = Array.prototype.slice.call(picker.querySelectorAll('[data-picker-options] label'));
    if (!tools || !chosen || !search || options.length === 0) return;
    picker.setAttribute('data-picker-ready', '');
    picker.classList.add('picker-on');
    tools.hidden = false;

    var box = function (label) { return label.querySelector('input[type="checkbox"]'); };
    var nameOf = function (label) {
      var el = label.querySelector('[data-picker-name]');
      return (el ? el.textContent : label.textContent).trim();
    };

    // Rebuilds the chips from the checkboxes, so the two can never disagree.
    function showChosen(focusIndex) {
      chosen.textContent = '';
      var picked = options.filter(function (label) { return box(label).checked; });
      picked.forEach(function (label) {
        var chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'picker-chip';
        // The visible "×" alone says nothing to a screen reader.
        chip.setAttribute('aria-label', 'Remove ' + nameOf(label));
        chip.textContent = nameOf(label);
        var cross = document.createElement('span');
        cross.setAttribute('aria-hidden', 'true');
        cross.textContent = ' ×';
        chip.appendChild(cross);
        chip.addEventListener('click', function () {
          var index = Array.prototype.indexOf.call(chosen.children, chip);
          box(label).checked = false;
          // Tell the form something changed (the pop-up's unsaved-changes check listens).
          box(label).dispatchEvent(new Event('change', { bubbles: true }));
          showChosen(index);
        });
        chosen.appendChild(chip);
      });
      // The noun is project(s) by default; Manage Staff on a project sets person/people.
      if (count) count.textContent = picked.length === 0 ? 'No ' + many + ' selected.' : picked.length === 1 ? '1 ' + one + ' selected.' : picked.length + ' ' + many + ' selected.';
      // After removing a chip, keep the keyboard somewhere sensible: the chip
      // that took its place, or the search box when none are left.
      if (focusIndex !== undefined) {
        var next = chosen.children[Math.min(focusIndex, chosen.children.length - 1)];
        (next || search).focus();
      }
    }

    function filter() {
      var words = search.value.trim().toLowerCase();
      var shown = 0;
      options.forEach(function (label) {
        var match = !words || nameOf(label).toLowerCase().indexOf(words) !== -1;
        label.hidden = !match;
        if (match) shown += 1;
      });
      if (empty) empty.hidden = shown > 0;
    }

    options.forEach(function (label) {
      box(label).addEventListener('change', function () { showChosen(); });
    });
    search.addEventListener('input', filter);
    search.addEventListener('keydown', function (event) {
      // Enter in the search box must not send the whole form.
      if (event.key === 'Enter') event.preventDefault();
      // Escape clears the search first; only an empty box lets it close a pop-up.
      if (event.key === 'Escape' && search.value) {
        event.preventDefault();
        search.value = '';
        filter();
      }
    });

    showChosen();
    filter();
  }

  function setUpAll(root) {
    root.querySelectorAll('[data-picker]').forEach(setUp);
  }
  setUpAll(document);
  // A form opened in a pop-up arrives later; admin-modal.js announces it.
  document.addEventListener('admin:content', function (event) { setUpAll(event.target); });
})();
