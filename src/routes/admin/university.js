// University project board (admin).
//
//   Problems      staff post open problems for student teams (Draft / Open / Closed)
//   Applications  reviewers score each one against the shared rubric;
//                 an editor or admin approves or declines
//   Milestones    agreed with an approved team; funds are marked released
//                 only after that milestone's progress report is accepted
//
// Viewers can read everything. Writing needs the "can_publish" permission
// (editors and admins). Every change is written to the audit log.

const express = require('express');
const knex = require('../../db/knex');
const storage = require('../../storage');
const audit = require('../../services/audit');
const markdown = require('../../services/markdown');
const university = require('../../services/university');
const { requirePermission } = require('../../middleware/auth');

const router = express.Router();
const canWrite = requirePermission('can_publish');

const clean = (v, max) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);
const toId = (v) => (/^\d+$/.test(String(v)) ? Number(v) : null);
const money = (v) => {
  if (v === '' || v === undefined || v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 9_999_999_999 ? Math.round(n * 100) / 100 : NaN;
};

// ---------------------------------------------------------------- problems
async function problemOptions() {
  const [pillars, statuses] = await Promise.all([knex('pillar').where({ is_active: true }).orderBy('sort_order'), knex('problem_status').where({ is_active: true }).orderBy('sort_order')]);
  return { pillars, statuses };
}

// One page, three tabs (v0.2): Applications to Review, Progress Reports to
// Accept, Problems. Each tab uses the shared list header (search + Filters).
const likeOf = (text) => `%${text.replace(/[%_\\]/g, '\\$&')}%`; // bound as a parameter; % and _ match literally

// Applications still waiting for a decision.
const waitingApplications = () =>
  knex('application as a')
    .join('application_status as st', 'st.id', 'a.application_status_id')
    .join('open_problem as p', 'p.id', 'a.problem_id')
    .whereIn('st.code', ['submitted', 'under_review']);

// Progress reports nobody has accepted yet.
const waitingReports = () =>
  knex('progress_report as r')
    .join('milestone as m', 'm.id', 'r.milestone_id')
    .join('application as a', 'a.id', 'm.application_id')
    .join('open_problem as p', 'p.id', 'a.problem_id')
    .whereNull('r.accepted_at');

router.get('/university', async (req, res) => {
  const tab = ['applications', 'reports', 'problems'].includes(req.query.tab) ? req.query.tab : 'applications';
  const search = clean(req.query.q, 100);
  const options = await problemOptions();
  const [appCount, reportCount, problemCount, problemList] = await Promise.all([
    waitingApplications().count('* as n').first(),
    waitingReports().count('* as n').first(),
    knex('open_problem').whereNull('archived_at').count('* as n').first(),
    knex('open_problem').whereNull('archived_at').orderBy('title').select('id', 'title'),
  ]);
  const tabs = [
    { key: 'applications', label: 'Applications to Review', count: Number(appCount.n) },
    { key: 'reports', label: 'Progress Reports to Accept', count: Number(reportCount.n) },
    { key: 'problems', label: 'Problems', count: Number(problemCount.n) },
  ];
  const problemFilter = toId(req.query.problem);
  const view = { title: 'University Board', section: 'university', styles: ['/css/admin-updates.css', '/css/admin-manage.css'], tab, tabs, search, filtersOpen: req.query.filters === 'open', problemList, problemFilter, ...options };

  if (tab === 'applications') {
    const queue = await waitingApplications()
      .modify((q) => {
        if (search) q.where((w) => w.where('a.team_name', 'ilike', likeOf(search)).orWhere('a.university', 'ilike', likeOf(search)).orWhere('p.title', 'ilike', likeOf(search)));
        if (problemFilter) q.where('a.problem_id', problemFilter);
      })
      .orderBy('a.submitted_at')
      .select('a.id', 'a.team_name', 'a.university', 'a.program', 'a.submitted_at', 'st.code as status', 'st.label as status_label', 'p.title as problem_title');
    return res.render('admin/university/index', { ...view, queue });
  }

  if (tab === 'reports') {
    const reports = await waitingReports()
      .modify((q) => {
        if (search) q.where((w) => w.where('a.team_name', 'ilike', likeOf(search)).orWhere('m.title', 'ilike', likeOf(search)).orWhere('p.title', 'ilike', likeOf(search)));
        if (problemFilter) q.where('a.problem_id', problemFilter);
      })
      .orderBy('r.submitted_at')
      .select('r.id', 'r.submitted_at', 'm.title as milestone_title', 'm.amount', 'a.id as application_id', 'a.team_name', 'p.title as problem_title');
    return res.render('admin/university/index', { ...view, reports });
  }

  // Problems. "?archived=1" is the older address for the archived list.
  const status = req.query.status === 'archived' || req.query.archived === '1' ? 'archived' : options.statuses.some((s) => s.code === req.query.status) ? req.query.status : '';
  const pillar = options.pillars.some((p) => p.id === toId(req.query.pillar)) ? toId(req.query.pillar) : '';
  const problems = await knex('open_problem as p')
    .join('problem_status as s', 's.id', 'p.problem_status_id')
    .join('pillar as pl', 'pl.id', 'p.pillar_id')
    .modify((q) => {
      if (status === 'archived') q.whereNotNull('p.archived_at');
      else q.whereNull('p.archived_at');
      if (status && status !== 'archived') q.where('s.code', status);
      if (pillar) q.where('p.pillar_id', pillar);
      if (search) q.where((w) => w.where('p.title', 'ilike', likeOf(search)).orWhere('p.skills_needed', 'ilike', likeOf(search)).orWhere('p.description', 'ilike', likeOf(search)));
    })
    .orderByRaw('s.sort_order, p.posted_at desc nulls last, p.id desc')
    .select(
      'p.*',
      's.code as status',
      's.label as status_label',
      'pl.name as pillar_name',
      knex.raw('(select count(*)::int from application a where a.problem_id = p.id) as applications'),
      knex.raw("(select count(*)::int from application a join application_status st on st.id = a.application_status_id where a.problem_id = p.id and st.code in ('submitted','under_review')) as waiting")
    );
  return res.render('admin/university/index', { ...view, problems, status, pillar });
});

function readProblem(body, options) {
  const values = {
    title: clean(body.title, 200),
    pillar_id: toId(body.pillar_id),
    description: clean(body.description, 10000),
    skills_needed: clean(body.skills_needed, 255),
    total_funding: clean(body.total_funding, 20),
    problem_status_id: toId(body.problem_status_id),
  };
  const errors = {};
  if (!values.title) errors.title = 'Enter a title.';
  if (!options.pillars.some((p) => p.id === values.pillar_id)) errors.pillar_id = 'Choose a pillar.';
  if (!values.description) errors.description = 'Describe the problem.';
  if (!options.statuses.some((s) => s.id === values.problem_status_id)) errors.problem_status_id = 'Choose a status.';
  if (Number.isNaN(money(values.total_funding))) errors.total_funding = 'Total funding must be a number, 0 or more.';
  return { values, errors };
}

router.get('/university/problems/new', canWrite, async (req, res) => {
  const options = await problemOptions();
  const draft = options.statuses.find((s) => s.code === 'draft');
  res.render('admin/university/problem-form', { title: 'New Problem', section: 'university', problem: null, values: { title: '', pillar_id: null, description: '', skills_needed: '', total_funding: '', problem_status_id: draft ? draft.id : null }, errors: {}, ...options });
});

router.post('/university/problems', canWrite, async (req, res) => {
  const options = await problemOptions();
  const { values, errors } = readProblem(req.body, options);
  if (Object.keys(errors).length) {
    return res.status(400).render('admin/university/problem-form', { title: 'New Problem', section: 'university', problem: null, values, errors, ...options });
  }
  const isOpen = options.statuses.find((s) => s.id === values.problem_status_id).code === 'open';
  const [row] = await knex('open_problem')
    .insert({ ...values, skills_needed: values.skills_needed || null, total_funding: money(values.total_funding), posted_at: isOpen ? knex.fn.now() : null, created_by: req.user.id })
    .returning('id');
  await audit.log(req, { action: 'create', table: 'uni.open_problem', recordId: row.id, summary: `Created university problem "${values.title}"` });
  req.flash('success', isOpen ? 'Problem created and open for applications.' : 'Problem saved. It is not public until its status is Open.');
  return res.redirect(`/admin/university/problems/${row.id}`);
});

async function loadProblem(id) {
  if (!id) return null;
  return knex('open_problem as p')
    .join('problem_status as s', 's.id', 'p.problem_status_id')
    .join('pillar as pl', 'pl.id', 'p.pillar_id')
    .leftJoin('staff_user as u', 'u.id', 'p.created_by')
    .where('p.id', id)
    .first('p.*', 's.code as status', 's.label as status_label', 'pl.name as pillar_name', knex.raw("u.first_name || ' ' || u.last_name as created_by_name"));
}

router.get('/university/problems/:id', async (req, res, next) => {
  const problem = await loadProblem(toId(req.params.id));
  if (!problem) return next();
  const applications = await knex('application as a')
    .join('application_status as st', 'st.id', 'a.application_status_id')
    .join('contact as c', 'c.id', 'a.contact_id')
    .where('a.problem_id', problem.id)
    .orderBy('a.submitted_at', 'desc')
    .select(
      'a.*',
      'st.code as status',
      'st.label as status_label',
      'c.first_name',
      'c.last_name',
      // Average of each reviewer's total.
      knex.raw(`(select round(avg(t.total), 1) from (select sum(score) as total from application_score s where s.application_id = a.id group by s.reviewer_user_id) t) as average_score`),
      knex.raw('(select count(distinct reviewer_user_id)::int from application_score s where s.application_id = a.id) as reviewers')
    );
  const maxScore = await knex('rubric_criterion').where({ is_active: true }).sum('max_points as n').first();
  return res.render('admin/university/problem', { title: problem.title, section: 'university', problem, applications, maxScore: Number(maxScore.n || 0), descriptionHtml: markdown.render(problem.description) });
});

router.get('/university/problems/:id/edit', canWrite, async (req, res, next) => {
  const problem = await loadProblem(toId(req.params.id));
  if (!problem) return next();
  return res.render('admin/university/problem-form', { title: `Edit: ${problem.title}`, section: 'university', problem, values: { ...problem, total_funding: problem.total_funding === null ? '' : Number(problem.total_funding) }, errors: {}, ...(await problemOptions()) });
});

router.post('/university/problems/:id', canWrite, async (req, res, next) => {
  const problem = await loadProblem(toId(req.params.id));
  if (!problem) return next();
  const options = await problemOptions();
  const { values, errors } = readProblem(req.body, options);
  // Funding already promised to teams in milestones cannot be undercut.
  const committed = await knex('milestone as m').join('application as a', 'a.id', 'm.application_id').where('a.problem_id', problem.id).sum('m.amount as total').first();
  if (!errors.total_funding && money(values.total_funding) !== null && Number(committed.total || 0) > money(values.total_funding)) {
    errors.total_funding = 'Total funding is lower than the milestones already agreed with teams.';
  }
  if (Object.keys(errors).length) {
    return res.status(400).render('admin/university/problem-form', { title: `Edit: ${problem.title}`, section: 'university', problem, values, errors, ...options });
  }
  const becameOpen = options.statuses.find((s) => s.id === values.problem_status_id).code === 'open' && !problem.posted_at;
  const update = { ...values, skills_needed: values.skills_needed || null, total_funding: money(values.total_funding) };
  if (becameOpen) update.posted_at = knex.fn.now();
  await knex('open_problem').where({ id: problem.id }).update(update);
  await audit.log(req, { action: 'update', table: 'uni.open_problem', recordId: problem.id, summary: `Edited university problem "${values.title}"`, changes: audit.diff({ ...problem, total_funding: problem.total_funding === null ? null : Number(problem.total_funding) }, { ...update, posted_at: undefined }, ['title', 'pillar_id', 'description', 'skills_needed', 'total_funding', 'problem_status_id']) });
  req.flash('success', 'Changes saved.');
  return res.redirect(`/admin/university/problems/${problem.id}`);
});

// Archive instead of delete: an archived problem leaves the public site and
// the lists but keeps its applications and history. Admins and editors can restore it.
router.post('/university/problems/:id/archive', canWrite, async (req, res, next) => {
  const problem = await loadProblem(toId(req.params.id));
  if (!problem) return next();
  const archive = req.body.archive === '1';
  await knex('open_problem').where({ id: problem.id }).update(archive ? { archived_at: knex.fn.now(), archived_by: req.user.id } : { archived_at: null, archived_by: null });
  await audit.log(req, { action: archive ? 'archive' : 'restore', table: 'uni.open_problem', recordId: problem.id, summary: `${archive ? 'Archived' : 'Restored'} university problem "${problem.title}"` });
  req.flash('success', archive ? 'Problem archived. It is no longer public.' : 'Problem restored.');
  return res.redirect(archive ? '/admin/university?tab=problems' : `/admin/university/problems/${problem.id}`);
});

// ---------------------------------------------------------------- applications
async function loadApplication(id) {
  if (!id) return null;
  return knex('application as a')
    .join('application_status as st', 'st.id', 'a.application_status_id')
    .join('open_problem as p', 'p.id', 'a.problem_id')
    .join('contact as c', 'c.id', 'a.contact_id')
    .where('a.id', id)
    .first('a.*', 'st.code as status', 'st.label as status_label', 'p.title as problem_title', 'p.total_funding', 'c.first_name', 'c.last_name', 'c.email');
}

async function applicationPage(req, res, application, { scoreErrors = {}, scoreValues = null, milestoneErrors = {}, milestoneValues = null, status = 200 } = {}) {
  const [criteria, scores, milestones] = await Promise.all([
    knex('rubric_criterion').where({ is_active: true }).orderBy('sort_order'),
    knex('application_score as s').join('staff_user as u', 'u.id', 's.reviewer_user_id').join('rubric_criterion as c', 'c.id', 's.criterion_id').where('s.application_id', application.id).select('s.*', 'c.name as criterion', 'c.max_points', 'c.sort_order', knex.raw("u.first_name || ' ' || u.last_name as reviewer")),
    university.milestonesFor(application.id),
  ]);

  // One column per reviewer for the comparison table.
  const reviewers = [];
  for (const s of scores) {
    let r = reviewers.find((x) => x.id === s.reviewer_user_id);
    if (!r) {
      r = { id: s.reviewer_user_id, name: s.reviewer, byCriterion: {}, total: 0 };
      reviewers.push(r);
    }
    r.byCriterion[s.criterion_id] = s;
    r.total += s.score;
  }
  const average = reviewers.length ? Math.round((reviewers.reduce((t, r) => t + r.total, 0) / reviewers.length) * 10) / 10 : null;
  const mine = reviewers.find((r) => r.id === req.user.id);
  const myScores = scoreValues || Object.fromEntries(criteria.map((c) => [c.id, mine && mine.byCriterion[c.id] ? { score: mine.byCriterion[c.id].score, comment: mine.byCriterion[c.id].comment || '' } : { score: '', comment: '' }]));
  const committed = milestones.reduce((t, m) => t + Number(m.amount), 0);

  return res.status(status).render('admin/university/application', {
    title: `${application.team_name} application`,
    section: 'university',
    application,
    criteria,
    reviewers,
    average,
    maxScore: criteria.reduce((t, c) => t + c.max_points, 0),
    myScores,
    hasScored: Boolean(mine),
    scoreErrors,
    milestones,
    committed,
    milestoneErrors,
    milestoneValues: milestoneValues || { title: '', due_date: '', amount: '' },
  });
}

router.get('/university/applications/:id', async (req, res, next) => {
  const application = await loadApplication(toId(req.params.id));
  if (!application) return next();
  return applicationPage(req, res, application);
});

// A reviewer's scores: one per rubric criterion, saved together, editable later.
router.post('/university/applications/:id/score', canWrite, async (req, res, next) => {
  const application = await loadApplication(toId(req.params.id));
  if (!application) return next();
  const criteria = await knex('rubric_criterion').where({ is_active: true }).orderBy('sort_order');
  const errors = {};
  const values = {};
  for (const c of criteria) {
    const raw = clean(req.body[`score_${c.id}`], 6);
    const comment = clean(req.body[`comment_${c.id}`], 2000);
    values[c.id] = { score: raw, comment };
    const n = Number(raw);
    // Checked here because the database only knows scores cannot be negative.
    if (raw === '' || !Number.isInteger(n) || n < 0 || n > c.max_points) errors[c.id] = `${c.name}: enter a whole number from 0 to ${c.max_points}.`;
  }
  if (Object.keys(errors).length) return applicationPage(req, res, application, { scoreErrors: errors, scoreValues: values, status: 400 });

  const statuses = await university.codeIds('application_status');
  await knex.transaction(async (trx) => {
    for (const c of criteria) {
      await trx('application_score')
        .insert({ application_id: application.id, criterion_id: c.id, reviewer_user_id: req.user.id, score: Number(values[c.id].score), comment: values[c.id].comment || null, scored_at: trx.fn.now() })
        .onConflict(['application_id', 'criterion_id', 'reviewer_user_id'])
        .merge(['score', 'comment', 'scored_at']);
    }
    // The first score moves a new application to "Under review".
    if (application.status === 'submitted') await trx('application').where({ id: application.id }).update({ application_status_id: statuses.under_review });
    const total = criteria.reduce((t, c) => t + Number(values[c.id].score), 0);
    await audit.log(req, { action: 'score', table: 'uni.application', recordId: application.id, summary: `${req.user.name} scored team ${application.team_name}: ${total} points`, changes: { scores: [null, Object.fromEntries(criteria.map((c) => [c.name, Number(values[c.id].score)]))] }, trx });
  });
  req.flash('success', 'Your scores were saved. You can change them until a decision is made.');
  return res.redirect(`/admin/university/applications/${application.id}`);
});

// Approve or decline. Approving emails the team lead their private progress-report link.
router.post('/university/applications/:id/decision', canWrite, async (req, res, next) => {
  const application = await loadApplication(toId(req.params.id));
  if (!application) return next();
  const decision = req.body.decision === 'approve' ? 'approved' : req.body.decision === 'decline' ? 'declined' : null;
  if (!decision || !['submitted', 'under_review'].includes(application.status)) {
    req.flash('error', 'A decision has already been made on this application.');
    return res.redirect(`/admin/university/applications/${application.id}`);
  }
  const scored = await knex('application_score').where({ application_id: application.id }).first('id');
  if (decision === 'approved' && !scored) {
    req.flash('error', 'Score the application against the rubric before approving it.');
    return res.redirect(`/admin/university/applications/${application.id}`);
  }
  const statuses = await university.codeIds('application_status');
  await knex('application').where({ id: application.id }).update({ application_status_id: statuses[decision] });
  await audit.log(req, { action: decision === 'approved' ? 'approve' : 'decline', table: 'uni.application', recordId: application.id, summary: `${decision === 'approved' ? 'Approved' : 'Declined'} team ${application.team_name} for "${application.problem_title}"`, changes: { status: [application.status, decision] } });
  if (decision === 'approved') {
    const sent = await university.sendReportLink(application.id, req.user.id);
    req.flash(sent.ok ? 'success' : 'warning', sent.ok ? `Approved. ${application.first_name} was emailed the team's private progress-report link. Add the milestones below.` : 'Approved, but the email could not be sent. Use "Send a new link" to try again.');
  } else {
    req.flash('success', 'Application declined. No email is sent automatically; reply to the team lead from their contact page.');
  }
  return res.redirect(`/admin/university/applications/${application.id}`);
});

// A fresh link (the old one stops working), for a lost email.
router.post('/university/applications/:id/link', canWrite, async (req, res, next) => {
  const application = await loadApplication(toId(req.params.id));
  if (!application || application.status !== 'approved') return next();
  const sent = await university.sendReportLink(application.id, req.user.id);
  await audit.log(req, { action: 'update', table: 'uni.application', recordId: application.id, summary: `Sent team ${application.team_name} a new progress-report link` });
  req.flash(sent.ok ? 'success' : 'error', sent.ok ? `A new link was emailed to ${application.email}. The old link no longer works.` : 'The email could not be sent. Try again in a moment.');
  return res.redirect(`/admin/university/applications/${application.id}`);
});

// ---------------------------------------------------------------- milestones
router.post('/university/applications/:id/milestones', canWrite, async (req, res, next) => {
  const application = await loadApplication(toId(req.params.id));
  if (!application) return next();
  if (application.status !== 'approved') {
    req.flash('error', 'Milestones can be added only after the application is approved.');
    return res.redirect(`/admin/university/applications/${application.id}`);
  }
  const values = { title: clean(req.body.title, 200), due_date: clean(req.body.due_date, 10), amount: clean(req.body.amount, 20) };
  const errors = {};
  const amount = money(values.amount);
  if (!values.title) errors.title = 'Enter a milestone title.';
  if (values.due_date && !/^\d{4}-\d{2}-\d{2}$/.test(values.due_date)) errors.due_date = 'Enter a valid date.';
  if (amount === null || Number.isNaN(amount)) errors.amount = 'Enter the amount for this milestone, 0 or more.';
  else if (application.total_funding !== null) {
    // All milestones for this problem (every approved team) share one funding pot.
    const used = await knex('milestone as m').join('application as a', 'a.id', 'm.application_id').where('a.problem_id', application.problem_id).sum('m.amount as n').first();
    const left = Number(application.total_funding) - Number(used.n || 0);
    if (amount > left + 0.001) errors.amount = `Only $${left.toLocaleString('en-US')} of this problem's funding is left to assign.`;
  }
  if (Object.keys(errors).length) return applicationPage(req, res, application, { milestoneErrors: errors, milestoneValues: values, status: 400 });

  const [row] = await knex('milestone').insert({ application_id: application.id, title: values.title, due_date: values.due_date || null, amount }).returning('id');
  await audit.log(req, { action: 'create', table: 'uni.milestone', recordId: row.id, summary: `Added milestone "${values.title}" ($${amount}) for team ${application.team_name}` });
  req.flash('success', 'Milestone added.');
  return res.redirect(`/admin/university/applications/${application.id}#milestones`);
});

async function loadMilestone(id) {
  if (!id) return null;
  return knex('milestone as m').join('application as a', 'a.id', 'm.application_id').where('m.id', id).first('m.*', 'a.team_name');
}

// Funds are marked released only after the milestone's report is accepted, and only once.
router.post('/university/milestones/:id/release', canWrite, async (req, res, next) => {
  const milestone = await loadMilestone(toId(req.params.id));
  if (!milestone) return next();
  const back = `/admin/university/applications/${milestone.application_id}#milestones`;
  if (milestone.released_at) {
    req.flash('error', 'These funds were already released.');
    return res.redirect(back);
  }
  const accepted = await knex('progress_report').where({ milestone_id: milestone.id }).whereNotNull('accepted_at').first('id');
  if (!accepted) {
    req.flash('error', 'Funds cannot be released yet. Accept this milestone’s progress report first.');
    return res.redirect(back);
  }
  // The WHERE clause makes a double click or two people at once release only once.
  const changed = await knex('milestone').where({ id: milestone.id }).whereNull('released_at').update({ released_at: knex.fn.now(), released_by: req.user.id });
  if (changed) {
    await audit.log(req, { action: 'release_funds', table: 'uni.milestone', recordId: milestone.id, summary: `Marked $${Number(milestone.amount)} released for "${milestone.title}" (team ${milestone.team_name})` });
    req.flash('success', 'Funds marked as released.');
  }
  return res.redirect(back);
});

// A milestone with no report and no release can be removed (a typing mistake); it is logged.
router.post('/university/milestones/:id/delete', canWrite, async (req, res, next) => {
  const milestone = await loadMilestone(toId(req.params.id));
  if (!milestone) return next();
  const back = `/admin/university/applications/${milestone.application_id}#milestones`;
  const report = await knex('progress_report').where({ milestone_id: milestone.id }).first('id');
  if (milestone.released_at || report) {
    req.flash('error', 'This milestone has a report or released funds, so it is kept as a record.');
    return res.redirect(back);
  }
  await knex('milestone').where({ id: milestone.id }).del();
  await audit.log(req, { action: 'delete', table: 'uni.milestone', recordId: milestone.id, summary: `Removed unused milestone "${milestone.title}" (team ${milestone.team_name})` });
  req.flash('success', 'Milestone removed.');
  return res.redirect(back);
});

// ---------------------------------------------------------------- progress reports
async function loadReport(id) {
  if (!id) return null;
  return knex('progress_report as r').join('milestone as m', 'm.id', 'r.milestone_id').join('application as a', 'a.id', 'm.application_id').where('r.id', id).first('r.*', 'm.title as milestone_title', 'm.application_id', 'a.team_name');
}

router.post('/university/reports/:id/accept', canWrite, async (req, res, next) => {
  const report = await loadReport(toId(req.params.id));
  if (!report) return next();
  if (!report.accepted_at) {
    await knex('progress_report').where({ id: report.id }).update({ accepted_by: req.user.id, accepted_at: knex.fn.now() });
    await audit.log(req, { action: 'accept_report', table: 'uni.progress_report', recordId: report.id, summary: `Accepted the progress report for "${report.milestone_title}" (team ${report.team_name})` });
    req.flash('success', 'Report accepted. The funds for this milestone can now be released.');
  }
  return res.redirect(`/admin/university/applications/${report.application_id}#milestones`);
});

// The attached PDF, served through the app so only signed-in staff can read it.
router.get('/university/reports/:id/file', async (req, res, next) => {
  const report = await loadReport(toId(req.params.id));
  if (!report || !report.file_key) return next();
  const data = await storage.get(report.file_key);
  if (!data) return next();
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="progress-report-${report.id}.pdf"` });
  return res.send(data);
});

module.exports = router;
