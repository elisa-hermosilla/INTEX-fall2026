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
const crm = require('../../db/queries/crm');
const { fullName } = crm;

const router = express.Router();
// How many inquiries each widget lists; the card above says how many there are in all.
const WIDGET_ROWS = 10;

router.get('/', async (req, res) => {
  // Every inquiry number on this page comes from one query module
  // (src/db/queries/crm.js), so a card's number is the number of rows of the
  // list it opens (CRM-01). Each widget shows the first rows of its inbox tab.
  const [inquiryData, waiting, served, quarters, requests] = await Promise.all([
    crm.dashboardData(req.user, WIDGET_ROWS),
    // The same count as the Field Entries Pending tab and the sidebar badge (one shared rule).
    entries.countWaitingForReview().then((n) => ({ n })),
    knex('v_approved_entry').whereRaw("entry_date >= date_trunc('quarter', current_date)").sum('people_served as n').max('reviewed_at as as_of').first(),
    knex('v_people_served_by_quarter').orderBy('quarter_start', 'desc').limit(6),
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
      open: inquiryData.counts.open,
      overdue: inquiryData.counts.overdue,
      waiting: Number(waiting.n),
      served: Number(served.n || 0),
      requests: Number(requests.n),
    },
    chart,
    fullName,
    widgetRows: WIDGET_ROWS,
    assignedToMe: inquiryData.mine,
    unassigned: inquiryData.unassigned,
  });
});

module.exports = router;
