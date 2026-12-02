// "Load more" that loads by itself (public site; used by the Stories page).
//
//   <div id="story-list"> <article data-item="12">...</article> ... </div>
//   <a href="/stories?page=2" data-load-more="#story-list">Load more stories</a>
//
// The link is a real link: without JavaScript it opens the same page showing
// more items. With JavaScript, when the link scrolls into view this file
// fetches that address, takes the items it does not have yet (by data-item)
// and adds them to the list, then points the link at the next page. When the
// server sends no further link, the link is removed.
//
// Clicking the link does the same thing, so it also works for someone who
// reaches it with the keyboard before it has loaded by itself.

(function () {
  'use strict';

  var link = document.querySelector('a[data-load-more]');
  if (!link || !window.fetch || !window.DOMParser) return;
  var list = document.querySelector(link.getAttribute('data-load-more'));
  if (!list) return;
  var status = document.querySelector('[data-load-more-status]');
  var label = link.textContent;
  var busy = false;
  var observer = null;

  // reveal.js hides the children of a [data-reveal-group] until it has faded
  // them in, and it only does that once per group. Cards added later have to
  // be faded in here, or they would stay invisible.
  function reveal(items) {
    if (!document.documentElement.classList.contains('reveal-on')) return;
    items.forEach(function (item, i) {
      setTimeout(function () {
        item.classList.add('is-visible');
        setTimeout(function () { item.classList.add('is-settled'); }, 700);
      }, 60 + i * 120);
    });
  }

  function load() {
    if (busy) return;
    busy = true;
    link.textContent = 'Loading…';
    link.setAttribute('aria-busy', 'true');
    fetch(link.href, { credentials: 'same-origin', headers: { 'X-Requested-With': 'fetch' } })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      })
      .then(function (html) {
        var doc = new DOMParser().parseFromString(html, 'text/html');
        var have = {};
        list.querySelectorAll('[data-item]').forEach(function (el) { have[el.getAttribute('data-item')] = true; });
        var added = [];
        var source = doc.querySelector(link.getAttribute('data-load-more'));
        if (source) {
          source.querySelectorAll('[data-item]').forEach(function (el) {
            if (have[el.getAttribute('data-item')]) return;
            var copy = document.importNode(el, true);
            list.appendChild(copy);
            added.push(copy);
          });
        }
        reveal(added);
        if (status) status.textContent = added.length === 1 ? '1 more story loaded.' : added.length + ' more stories loaded.';

        var next = doc.querySelector('a[data-load-more]');
        link.removeAttribute('aria-busy');
        // No next link, or nothing new came back: everything is shown.
        if (!next || added.length === 0) {
          if (observer) observer.disconnect();
          var row = link.parentNode;
          // Keep keyboard focus somewhere sensible if it was on the link.
          if (document.activeElement === link && added[0]) {
            var first = added[0].querySelector('a');
            if (first) first.focus();
          }
          row.parentNode.removeChild(row);
          return;
        }
        link.href = next.getAttribute('href');
        link.textContent = label;
        busy = false;
        // Still on screen (a tall window)? Then keep going.
        if (observer) { observer.unobserve(link); observer.observe(link); }
      })
      .catch(function () {
        // Leave an ordinary link behind: clicking it opens the next page.
        link.textContent = label;
        link.removeAttribute('aria-busy');
        link.removeEventListener('click', onClick);
        if (observer) observer.disconnect();
      });
  }

  function onClick(event) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    load();
  }
  link.addEventListener('click', onClick);

  if ('IntersectionObserver' in window) {
    observer = new IntersectionObserver(function (entries) {
      if (entries[0].isIntersecting) load();
    }, { rootMargin: '400px' });
    observer.observe(link);
  }
})();
