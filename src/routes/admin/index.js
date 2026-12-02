// Admin site. Everything under /admin requires a signed-in user with an
// admin-site role (admin, editor or viewer); individual routes then check
// the specific permission they need.

const express = require('express');
const knex = require('../../db/knex');
const { requireAdminSite } = require('../../middleware/auth');
const entries = require('../../services/entries');

const router = express.Router();

// Forms sent from a pop-up (public/js/admin-modal.js) arrive with the
// X-Modal header. For those, a redirect is answered as { redirect: url }
// instead of a 302. The browser's fetch() would otherwise follow the
// redirect by itself and use up the one-time success message before the
// person ever sees the page. Set before the sign-in check, so an expired
// session also comes back as a redirect the pop-up can follow.
router.use((req, res, next) => {
  if (req.method === 'POST' && req.get('x-modal') === '1') {
    res.redirect = (...args) => res.json({ redirect: args.length === 2 ? args[1] : args[0] });
  }
  next();
});

router.use(requireAdminSite);

// Admin pages are private: never cached by shared caches or indexed.
router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

// Counts for the sidebar badges, on every admin page.
router.use(async (req, res, next) => {
  const [inquiries, waitingEntries] = await Promise.all([
    // Inquiries nobody has answered yet.
    knex('inquiry').where({ is_spam: false }).whereNull('first_response_at').count('* as n').first(),
    // Entries waiting for a reviewer: the same function the Pending tab of
    // Field Entries uses, so the badge and the tab always show one number.
    entries.countWaitingForReview(),
  ]);
  res.locals.navCounts = { inquiries: Number(inquiries.n), entries: waitingEntries };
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
