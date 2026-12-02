// Admin home page. Shows the four numbers staff act on each day (this is
// also the IS 403 "meaningful metric" for signed-in users):
//   open inquiries, overdue inquiries, field entries waiting for review,
//   and people served this quarter.
// Overdue inquiries are only surfaced here and in the inbox: there are no
// reminder emails and no scheduled jobs (team decision).

const express = require('express');
const knex = require('../../db/knex');
const charts = require('../../services/charts');
const entries = require('../../services/entries');

const router = express.Router();

router.get('/', async (req, res) => {
  const unanswered = () =>
    knex('inquiry as i')
      .join('contact as c', 'c.id', 'i.contact_id')
      .join('inquiry_type as t', 't.id', 'i.inquiry_type_id')
      .leftJoin('v_overdue_inquiry as o', 'o.inquiry_id', 'i.id')
      .where('i.is_spam', false)
      .whereNull('i.first_response_at')
      .whereNull('c.archived_at')
      .select('i.id', 'i.submitted_at', 'c.first_name', 'c.last_name', 't.label as type_label', 'o.business_days_waiting')
      // Overdue first, then oldest first.
      .orderByRaw('o.business_days_waiting desc nulls last, i.submitted_at asc');

  const [open, overdue, waiting, served, quarters, assignedToMe, unassigned, requests] = await Promise.all([
    // Open = a real inquiry whose contact is still being worked (not a partner/donor yet, not closed).
    knex('inquiry as i').join('contact as c', 'c.id', 'i.contact_id').join('contact_status as s', 's.id', 'c.contact_status_id').where('i.is_spam', false).whereNull('c.archived_at').whereIn('s.code', ['new', 'contacted', 'in_conversation']).count('* as n').first(),
    knex('v_overdue_inquiry').count('* as n').first(),
    // The same count as the Field Entries Pending tab and the sidebar badge (one shared rule).
    entries.countWaitingForReview().then((n) => ({ n })),
    knex('v_approved_entry').whereRaw("entry_date >= date_trunc('quarter', current_date)").sum('people_served as n').max('reviewed_at as as_of').first(),
    knex('v_people_served_by_quarter').orderBy('quarter_start', 'desc').limit(6),
    unanswered().where('c.owner_user_id', req.user.id).limit(10),
    // Unassigned inquiries are everyone's problem, so every editor and admin sees them.
    unanswered().whereNull('c.owner_user_id').limit(10),
    knex('entry_edit_request as r').join('edit_request_status as s', 's.id', 'r.status_id').whereIn('s.code', ['pending', 'conflict']).count('* as n').first(),
  ]);

  const chart = charts.barChart({
    title: 'People served by quarter',
    data: quarters.reverse().map((q) => ({ label: charts.quarterLabel(q.quarter_start), value: Number(q.people_served) })),
    asOf: served.as_of,
    note: 'From approved field entries.',
    valueLabel: 'People served',
    categoryLabel: 'Quarter',
  });

  res.render('admin/dashboard', {
    title: 'Dashboard',
    section: 'dashboard',
    metrics: {
      open: Number(open.n),
      overdue: Number(overdue.n),
      waiting: Number(waiting.n),
      served: Number(served.n || 0),
      requests: Number(requests.n),
    },
    chart,
    assignedToMe,
    unassigned,
  });
});

module.exports = router;
