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
const university = require('./university');
const { fullName } = crm;

const router = express.Router();
// How many rows a list widget loads. It shows 5 at a time and scrolls inside
// itself for the rest (v0.7; before, it showed 10 and grew down the page).
// Past this number the widget says "Showing 50 of N" and links to the full list.
const WIDGET_ROWS = 50;
// A field worker whose phone has not synced for this long is flagged.
const STALE_SYNC_DAYS = 7;

router.get('/', async (req, res) => {
  // Every inquiry number on this page comes from one query module
  // (src/db/queries/crm.js), so a card's number is the number of rows of the
  // list it opens (CRM-01). Each widget shows the first rows of its inbox tab.
  const [inquiryData, waiting, served, quarters, requests, accuracy, triageCalls, toReview, statuses, uniTodo, fieldStaff] = await Promise.all([
    crm.dashboardData(req.user, WIDGET_ROWS),
    // The same count as the Field Entries Pending tab and the sidebar badge (one shared rule).
    entries.countWaitingForReview().then((n) => ({ n })),
    knex('v_approved_entry').whereRaw("entry_date >= date_trunc('quarter', current_date)").sum('people_served as n').max('reviewed_at as as_of').first(),
    knex('v_people_served_by_quarter').orderBy('quarter_start', 'desc').limit(6),
    knex('entry_edit_request as r').join('edit_request_status as s', 's.id', 'r.status_id').whereIn('s.code', ['pending', 'conflict']).count('* as n').first(),
    // v0.7: admins see how often staff kept the AI's triage suggestions, and
    // how many of the last day's triage calls worked. That second line
    // replaces the red "the AI service failed" notice of v0.6 (Jared, Dec 3).
    req.user.isAdmin ? aiAccuracy() : null,
    req.user.isAdmin ? triageCallsToday() : null,
    entriesToReview(),
    inquiriesByStatus(req.user),
    universityTodo(),
    // Admins only: its rows open Users & Access, which only admins can use.
    req.user.isAdmin ? fieldStaffSync() : null,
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
    accuracy,
    triageCalls,
    toReview,
    statuses,
    uniTodo,
    fieldStaff,
    staleSyncDays: STALE_SYNC_DAYS,
  });
});

// ---------------------------------------------------------------- widgets (v0.7)

/**
 * Entries waiting for review, oldest upload first (the ones waiting longest).
 * The rule is entries.whereWaitingForReview: the same one as the Pending tab,
 * the sidebar badge and the number tile above, so the four always agree.
 */
function entriesToReview() {
  return entries
    .whereWaitingForReview(
      knex('field_entry as e')
        .join('review_status as rs', 'rs.id', 'e.review_status_id')
        .join('project as p', 'p.id', 'e.project_id')
        .join('entry_type as et', 'et.id', 'e.entry_type_id')
        .join('staff_user as u', 'u.id', 'e.recorded_by'),
    )
    .orderBy([{ column: 'e.synced_at', order: 'asc' }, { column: 'e.id', order: 'asc' }])
    .limit(WIDGET_ROWS)
    .select('e.id', 'e.entry_date', 'p.name as project', 'et.label as type_label', 'u.first_name', 'u.last_name');
}

/**
 * One count per contact status. Each is counted with the inbox's own filter
 * (crm.parseFilters + crm.countInquiries), so a number here is the number of
 * rows of the list its link opens.
 */
async function inquiriesByStatus(user) {
  const rows = await knex('contact_status').orderBy('sort_order').select('id', 'code', 'label');
  const counts = await Promise.all(rows.map((s) => crm.countInquiries(crm.parseFilters({ tab: 'all', status: String(s.id) }, user))));
  return rows.map((s, i) => ({ ...s, count: counts[i] }));
}

/** Applications waiting for a decision and progress reports waiting to be accepted: the two queues of the University Board. */
async function universityTodo() {
  const [applications, reports, appCount, reportCount] = await Promise.all([
    university.waitingApplications().orderBy('a.submitted_at').orderBy('a.id').limit(WIDGET_ROWS)
      .select('a.id', 'a.team_name', 'a.submitted_at', 'p.title as problem', knex.raw('(select count(distinct s.reviewer_user_id)::int from application_score s where s.application_id = a.id) as reviewers')),
    university.waitingReports().orderBy('r.submitted_at').orderBy('r.id').limit(WIDGET_ROWS)
      .select('r.id', 'r.submitted_at', 'a.id as application_id', 'a.team_name', 'm.title as milestone'),
    university.waitingApplications().count('* as n').first(),
    university.waitingReports().count('* as n').first(),
  ]);
  return { applications, reports, total: Number(appCount.n) + Number(reportCount.n) };
}

/**
 * Active field workers and when each phone last synced, longest ago first
 * (never synced comes first), so a phone with a problem is at the top.
 */
async function fieldStaffSync() {
  const base = () => knex('staff_user as u').where('u.is_active', true)
    .whereExists(knex('user_role as ur').join('role as r', 'r.id', 'ur.role_id').whereRaw('ur.user_id = u.id').where('r.code', 'field_staff'));
  const [rows, total] = await Promise.all([
    base().orderByRaw('u.last_synced_at asc nulls first').orderBy('u.id').limit(WIDGET_ROWS)
      .select('u.id', 'u.first_name', 'u.last_name', 'u.last_synced_at',
        knex.raw('(select count(*)::int from user_assignment a where a.user_id = u.id) as projects'),
        knex.raw('(u.last_synced_at is null or u.last_synced_at < now() - make_interval(days => ?)) as stale', [STALE_SYNC_DAYS])),
    base().count('* as n').first(),
  ]);
  return { rows, total: Number(total.n) };
}

/** AI triage calls in the last 24 hours: how many, and how many worked. */
async function triageCallsToday() {
  const row = await knex('ai_call_log')
    .where({ feature: 'triage' })
    .whereRaw("created_at > now() - interval '24 hours'")
    .select(knex.raw("count(*)::int as total, (count(*) filter (where status = 'ok'))::int as ok"))
    .first();
  return { ...row, percent: row.total ? Math.round((row.ok / row.total) * 100) : null };
}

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

module.exports = router;
