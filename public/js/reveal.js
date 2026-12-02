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
//
// v0.4 (A11Y-02). Before, an element counted as "in view" only when 8% of its
// OWN height was visible. A container taller than about twelve screens of a
// small phone (the whole privacy policy is one block 6,700 px tall) could never
// reach 8%, so it stayed invisible for ever and the page looked blank; the same
// happened on a phone turned sideways, and at 400% zoom for every page. Three
// rules now make that impossible:
//   1. an element is shown as soon as ANY part of it is in view (threshold 0,
//      no inset);
//   2. an element taller than the window is never hidden at all: it is shown
//      at once, because it cannot "enter" in the way the animation assumes;
//   3. a fallback shows everything 1.5 seconds after the page is ready, in case
//      anything else goes wrong (a script error, an observer that never fires).

(function () {
  'use strict';

  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced || !('IntersectionObserver' in window)) return;

  var root = document.documentElement;
  root.classList.add('reveal-on');

  var STEP_MS = 160; // gap between one item of a group and the next
  var FALLBACK_MS = 1500; // everything is shown this long after the page is ready

  function show(el, delay) {
    setTimeout(function () {
      el.classList.add('is-visible');
      // After the fade, hand the element back to its normal hover transition.
      setTimeout(function () { el.classList.add('is-settled'); }, 700);
    }, delay);
  }

  // Taller than the window: it can never be "scrolled into" the way a short
  // block can, so it is not animated.
  function tallerThanWindow(el) {
    return el.offsetHeight > (window.innerHeight || document.documentElement.clientHeight);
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
    // Any part of the element in the window counts (threshold 0), and the
    // window is not inset: both used to make elements wait for more than they should.
    }, { threshold: 0 });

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

    document.querySelectorAll('[data-reveal], [data-reveal-group]').forEach(function (el) {
      if (el.hasAttribute('data-reveal-group')) {
        // The group itself is never hidden; its children are. A child taller
        // than the window is shown at once, the rest appear as the group scrolls in.
        Array.prototype.forEach.call(el.children, function (child) {
          if (tallerThanWindow(child)) show(child, 0);
        });
      } else if (tallerThanWindow(el)) {
        show(el, 0);
        return;
      }
      observer.observe(el);
    });

    // Safety net: whatever is still hidden after a short while is shown, so a
    // page can never stay blank (A11Y-02). Removing the class lifts every rule
    // that hides anything.
    setTimeout(function () { root.classList.remove('reveal-on'); }, FALLBACK_MS);
    window.addEventListener('beforeprint', function () { root.classList.remove('reveal-on'); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
