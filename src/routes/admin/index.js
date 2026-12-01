// Admin site. Everything under /admin requires a signed-in user with an
// admin-site role (admin, editor or viewer); individual routes then check
// the specific permission they need.

const express = require('express');
const knex = require('../../db/knex');
const { requireAdminSite } = require('../../middleware/auth');

const router = express.Router();

router.use(requireAdminSite);

// Admin pages are private: never cached by shared caches or indexed.
router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

// Counts for the sidebar badges, on every admin page.
router.use(async (req, res, next) => {
  const [inquiries, entries] = await Promise.all([
    // Inquiries nobody has answered yet.
    knex('inquiry').where({ is_spam: false }).whereNull('first_response_at').count('* as n').first(),
    // Entries waiting for a reviewer (new uploads and conflicts).
    knex('field_entry').join('review_status as rs', 'rs.id', 'field_entry.review_status_id').whereIn('rs.code', ['pending', 'conflict']).count('* as n').first(),
  ]);
  res.locals.navCounts = { inquiries: Number(inquiries.n), entries: Number(entries.n) };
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

module.exports = router;
