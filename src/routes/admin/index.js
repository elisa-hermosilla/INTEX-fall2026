// Admin site. Everything under /admin requires a signed-in user with an
// admin-site role (admin, editor or viewer); individual routes then check
// the specific permission they need.

const express = require('express');
const navCounts = require('../../services/nav-counts');
const { requireAdminSite } = require('../../middleware/auth');
const entries = require('../../services/entries');
const crm = require('../../db/queries/crm');

const router = express.Router();

// Forms sent from a pop-up (public/js/admin-modal.js) arrive with the
// X-Modal header. For those, a redirect is answered as { redirect: url }
// instead of a 302. The browser's fetch() would otherwise follow the
// redirect by itself and use up the one-time success message before the
// person ever sees the page. Set before the sign-in check, so an expired
// session also comes back as a redirect the pop-up can follow.
//
// v0.4 (CRM-05): when the session has expired, requireAdminSite redirects a
// POST to /sign-in?next=<the POST address>. After signing in the person would
// land on an address that only accepts POST ("Page not found"). For every
// non-GET request the "next" address is therefore replaced by the page the
// form was sent from (the Referer, if it is a page of this admin site), or
// the dashboard. The pop-up script also keeps what the person typed
// (see admin-modal.js) and puts it back after sign-in.
function pageBefore(req) {
  try {
    const from = new URL(req.get('referer') || '');
    const ok = from.host === req.get('host') && /^\/admin(\/|$)/.test(from.pathname) && !from.pathname.includes('//');
    return ok ? from.pathname + from.search : '/admin';
  } catch (err) {
    return '/admin';
  }
}

router.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const redirect = res.redirect.bind(res);
  res.redirect = (...args) => {
    const status = args.length === 2 ? args[0] : 302;
    let target = args.length === 2 ? args[1] : args[0];
    if (typeof target === 'string' && target.startsWith('/sign-in?next=')) target = `/sign-in?next=${encodeURIComponent(pageBefore(req))}`;
    if (req.method === 'POST' && req.get('x-modal') === '1') return res.json({ redirect: target });
    return redirect(status, target);
  };
  return next();
});

router.use(requireAdminSite);

// Admin pages are private: never cached by shared caches or indexed.
router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

// Counts for the sidebar badges, on every admin page. Remembered for 30
// seconds and cleared after any change (v0.4, LOAD-08; see services/nav-counts.js).
router.use(async (req, res, next) => {
  const [inquiries, waitingEntries] = await Promise.all([
    // Open inquiries assigned to this person: the same definition as the
    // "Assigned to Me" tab the sidebar item opens, so the badge equals its rows
    // (v0.4, CRM-01; archived and erased contacts are never counted).
    navCounts.cached(`inquiries:${req.user.id}`, () => crm.sidebarBadge(req.user)),
    // Entries waiting for a reviewer: the same function the Pending tab of
    // Field Entries uses, so the badge and the tab always show one number.
    navCounts.cached('entries', () => entries.countWaitingForReview()),
  ]);
  res.locals.navCounts = { inquiries, entries: waitingEntries };
  next();
});

router.use(require('./dashboard'));
router.use(require('./users'));
router.use(require('./entries'));
router.use(require('./stories'));
router.use(require('./crm'));
router.use(require('./site'));
router.use(require('./projects'));
router.use(require('./data'));
router.use(require('./audit'));
router.use(require('./updates'));
router.use(require('./university'));
router.use(require('./emails'));

module.exports = router;
