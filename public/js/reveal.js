// Scroll-in animations for the public site.
//
//   <section data-reveal>            fades in when it scrolls into view
//   <div data-reveal-group> ...      its direct children appear one at a time
//
// This file is loaded at the top of <body>, before the content, so it can
// add the "reveal-on" class to <html> before anything is painted. The CSS
// only hides things when that class is present. So:
//   - with JavaScript off, nothing is ever hidden;
//   - for people who ask their device for reduced motion, nothing is hidden;
//   - in an old browser without IntersectionObserver, nothing is hidden.

(function () {
  'use strict';

  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced || !('IntersectionObserver' in window)) return;

  var root = document.documentElement;
  root.classList.add('reveal-on');

  var STEP_MS = 160; // gap between one item of a group and the next

  function show(el, delay) {
    setTimeout(function () {
      el.classList.add('is-visible');
      // After the fade, hand the element back to its normal hover transition.
      setTimeout(function () { el.classList.add('is-settled'); }, 700);
    }, delay);
  }

  function start() {
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        var el = entry.target;
        observer.unobserve(el);
        if (el.hasAttribute('data-reveal-group')) {
          // If the group sits inside a revealing section, let that fade start first.
          var base = el.closest('[data-reveal]') ? 250 : 0;
          Array.prototype.forEach.call(el.children, function (child, i) { show(child, base + i * STEP_MS); });
        } else {
          show(el, 0);
        }
      });
    }, { threshold: 0.08, rootMargin: '0px 0px -40px 0px' });

    // Every section loads in, including ones nobody marked (v0.3). A section
    // of <main> that has no data-reveal anywhere in it gets it here, on its
    // container. public.css hides exactly these sections from the first paint
    // with a :has() selector, so this is only done in browsers that
    // understand :has(); elsewhere those sections are simply shown.
    var hasSupport = window.CSS && CSS.supports && CSS.supports('selector(:has(*))');
    if (hasSupport) {
      document.querySelectorAll('main > section:not([data-reveal])').forEach(function (section) {
        if (section.querySelector('[data-reveal], [data-reveal-group]')) return;
        var box = section.querySelector(':scope > .container');
        if (box) box.setAttribute('data-reveal', '');
      });
    }

    document.querySelectorAll('[data-reveal], [data-reveal-group]').forEach(function (el) { observer.observe(el); });

    // Safety net: if something goes wrong and items are still hidden after a
    // while (for example a print preview), show everything.
    window.addEventListener('beforeprint', function () { root.classList.remove('reveal-on'); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
