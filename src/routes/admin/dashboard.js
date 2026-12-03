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
  const [inquiryData, waiting, served, quarters, requests, aiTrouble, accuracy] = await Promise.all([
    crm.dashboardData(req.user, WIDGET_ROWS),
    // The same count as the Field Entries Pending tab and the sidebar badge (one shared rule).
    entries.countWaitingForReview().then((n) => ({ n })),
    knex('v_approved_entry').whereRaw("entry_date >= date_trunc('quarter', current_date)").sum('people_served as n').max('reviewed_at as as_of').first(),
    knex('v_people_served_by_quarter').orderBy('quarter_start', 'desc').limit(6),
    knex('entry_edit_request as r').join('edit_request_status as s', 's.id', 'r.status_id').whereIn('s.code', ['pending', 'conflict']).count('* as n').first(),
    // v0.6: admins see here when the AI has been failing, so nobody needs the
    // server log or SQL to learn it is down (on AWS it failed for hours unseen).
    req.user.isAdmin ? aiFailures() : null,
    // v0.7: admins also see how often staff kept the AI's triage suggestions.
    req.user.isAdmin ? aiAccuracy() : null,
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
    aiTrouble,
    accuracy,
  });
});

// v0.7: the "AI Triage Accuracy" card. The client asked for staff overrides
// of the AI to be logged to measure accuracy; they were logged but shown
// nowhere. An earlier full page was removed in v0.2 as too complex, so this
// is one count and four percentages, nothing else.
const ACCURACY_DAYS = 90;
const ACCURACY_MINIMUM = 5; // below this a percentage would mislead

/**
 * How often staff kept the AI's suggestion, over inquiries a person has
 * reviewed in the last 90 days. A triage row exists only when the AI
 * answered (a failed call leaves none, v0.6), and "decision" leaves
 * 'pending' only when staff made the final choice, so both rules are in the
 * WHERE clause. IS NOT DISTINCT FROM treats "no pillar" = "no pillar" as kept.
 * Owner: staff assign by hand since v0.6, so this is "staff picked the owner
 * the AI suggested".
 */
async function aiAccuracy() {
  const kept = (field) => `ROUND(AVG((suggested_${field} IS NOT DISTINCT FROM final_${field})::int) * 100)::int`;
  const row = await knex('ai_triage')
    .whereNot({ decision: 'pending' })
    .whereRaw(`decided_at >= now() - make_interval(days => ?)`, [ACCURACY_DAYS])
    .select(knex.raw(`COUNT(*)::int AS reviewed, ${kept('inquiry_type_id')} AS type, ${kept('pillar_id')} AS pillar, ${kept('is_spam')} AS spam, ${kept('owner_user_id')} AS owner`))
    .first();
  const since = new Date(Date.now() - ACCURACY_DAYS * 24 * 60 * 60 * 1000);
  return { ...row, since, enough: row.reviewed >= ACCURACY_MINIMUM };
}

/** Failed AI calls in the last 24 hours: how many, and the latest one. Null when there were none. */
async function aiFailures() {
  const failed = () => knex('ai_call_log').whereNot({ status: 'ok' }).whereRaw("created_at > now() - interval '24 hours'");
  const [{ n }, latest] = await Promise.all([failed().count('* as n').first(), failed().orderBy('id', 'desc').first('status', 'error_message', 'created_at')]);
  if (!latest) return null;
  // The provider's message can be long and carries a request id; the first part says what is wrong.
  const message = latest.status === 'timeout' ? 'The AI service did not answer in time.' : String(latest.error_message || 'No message was recorded.').slice(0, 200);
  return { count: Number(n), message, at: latest.created_at };
}

module.exports = router;
