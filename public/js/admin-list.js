// Shared behavior for admin list pages (views/admin/partials/list-head.ejs).
// Everything here is an enhancement: the same form works as a plain GET form.

(function () {
  'use strict';

  var form = document.querySelector('[data-list-form]');
  if (!form) return;

  // Filters apply the moment one changes (admin.js submits [data-autosubmit]
  // selects), so the Apply button is only for browsers without JavaScript.
  var apply = form.querySelector('[data-filters-apply]');
  var close = form.querySelector('[data-filters-close]');
  if (apply) apply.hidden = true;
  if (close) close.hidden = false;

  // A dialog the server rendered open (the no-JavaScript path) becomes a
  // proper modal one, so Escape and the backdrop behave as expected.
  var dialog = form.querySelector('dialog[open]');
  if (dialog && dialog.showModal) {
    dialog.close();
    dialog.showModal();
  }

  // Infinite scroll: <a data-load-more href="...next page..."> inside a list.
  // The link is the fallback; with JavaScript the next batch is fetched and
  // appended when the link scrolls into view. The server answers the same URL
  // with a full page, from which the rows and the next link are taken.
  function wireLoadMore(link) {
    if (!link || !('IntersectionObserver' in window)) return;
    var target = document.querySelector(link.getAttribute('data-load-more'));
    if (!target) return;
    var busy = false;
    var observer = new IntersectionObserver(function (entries) {
      if (!entries[0].isIntersecting || busy) return;
      busy = true;
      link.textContent = 'Loading…';
      fetch(link.href, { credentials: 'same-origin', headers: { 'X-Requested-With': 'fetch' } })
        .then(function (res) { return res.text(); })
        .then(function (html) {
          var doc = new DOMParser().parseFromString(html, 'text/html');
          var rows = doc.querySelector(link.getAttribute('data-load-more'));
          if (rows) Array.prototype.slice.call(rows.children).forEach(function (row) { target.appendChild(document.importNode(row, true)); });
          var next = doc.querySelector('[data-load-more]');
          observer.disconnect();
          if (next) {
            link.href = next.href;
            link.textContent = next.textContent;
            busy = false;
            observer.observe(link);
          } else {
            link.remove();
          }
        })
        .catch(function () {
          // Leave the plain link in place so the user can still click it.
          link.textContent = 'Load more';
          observer.disconnect();
        });
    }, { rootMargin: '300px' });
    observer.observe(link);
  }
  wireLoadMore(document.querySelector('[data-load-more]'));
})();
