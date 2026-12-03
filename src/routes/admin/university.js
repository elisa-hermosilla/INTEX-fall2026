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
//
// v0.4 (Area E): ids, numbers, dates and text go through src/validation.js
// (over-long text is refused, never cut); scores cannot change after a
// decision and are stored with the points each criterion was worth at the
// time (SITE-05); a problem whose status or pillar was deactivated stays
// editable (the saved value is kept and shown as "deactivated"); lists are
// paged at 50 and leave out long text; creating things is protected against
// double submits; the problem form carries the record's version.

const express = require('express');
const knex = require('../../db/knex');
const storage = require('../../storage');
const audit = require('../../services/audit');
const markdown = require('../../services/markdown');
const university = require('../../services/university');
const stale = require('../../services/stale');
const submitOnce = require('../../services/submit-once');
const validation = require('../../validation');
const { requirePermission } = require('../../middleware/auth');
const { errorTitle } = require('../../view-helpers');

const router = express.Router();
const canWrite = requirePermission('can_publish');
const PAGE_SIZE = 50;

const toId = (v) => validation.toId(typeof v === 'string' ? v : '');
const toSmallId = (v) => validation.toSmallId(typeof v === 'string' ? v : '');
const badRequest = () => Object.assign(new Error('That request was not understood.'), { status: 400 });
const searchText = (v) => validation.stripControl(typeof v === 'string' ? v : '').trim().slice(0, 100);

// ---------------------------------------------------------------- problems
// Pillars and statuses a problem may be given. Deactivated ones are not
// offered for a NEW choice, but the one a problem already has stays in its
// own form, labelled, so saving the problem keeps it (SITE-09: deactivating a
// problem status used to make every problem with it uneditable).
async function problemOptions(current = null) {
  const [pillars, statuses] = await Promise.all([knex('pillar').where({ is_active: true }).orderBy('sort_order'), knex('problem_status').where({ is_active: true }).orderBy('sort_order')]);
  if (current) {
    if (!pillars.some((p) => p.id === current.pillar_id)) {
      const kept = await knex('pillar').where({ id: current.pillar_id }).first();
      if (kept) pillars.push({ ...kept, name: `${kept.name} (deactivated)` });
    }
    if (!statuses.some((s) => s.id === current.problem_status_id)) {
      const kept = await knex('problem_status').where({ id: current.problem_status_id }).first();
      if (kept) statuses.push({ ...kept, label: `${kept.label} (deactivated)` });
    }
  }
  return { pillars, statuses };
}

// One page, three tabs (v0.2): Applications to Review, Progress Reports to
// Accept, Problems. Each tab uses the shared list header (search + Filters).
const likeOf = (text) => `%${text.replace(/[%_\\]/g, '\\$&')}%`; // bound as a parameter; % and _ match literally

// Applications still waiting for a decision. An archived problem is out of
// circulation, so its waiting applications leave this list too (SITE-09).
const waitingApplications = () =>
  knex('application as a')
    .join('application_status as st', 'st.id', 'a.application_status_id')
    .join('open_problem as p', 'p.id', 'a.problem_id')
    .whereIn('st.code', ['submitted', 'under_review'])
    .whereNull('p.archived_at');

// Progress reports nobody has accepted yet.
const waitingReports = () =>
  knex('progress_report as r')
    .join('milestone as m', 'm.id', 'r.milestone_id')
    .join('application as a', 'a.id', 'm.application_id')
    .join('open_problem as p', 'p.id', 'a.problem_id')
    .whereNull('r.accepted_at');

// Counts the rows of a filtered query and fetches one page of them (LOAD-09).
async function paged(req, build, order, columns) {
  const page = toId(req.query.page) || 1;
  const total = Number((await build().count('* as n').first()).n);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const at = Math.min(page, pages);
  const rows = await order(build().select(columns)).limit(PAGE_SIZE).offset((at - 1) * PAGE_SIZE);
  return { rows, total, page: at, pages };
}

router.get('/university', async (req, res) => {
  const tab = ['applications', 'reports', 'problems'].includes(req.query.tab) ? req.query.tab : 'applications';
  const search = searchText(req.query.q);
  const options = await problemOptions();
  const [appCount, reportCount, problemCount, problemList] = await Promise.all([
    waitingApplications().count('* as n').first(),
    waitingReports().count('* as n').first(),
    knex('open_problem').whereNull('archived_at').count('* as n').first(),
    knex('open_problem').whereNull('archived_at').orderBy('title').orderBy('id').select('id', 'title'),
  ]);
  const tabs = [
    { key: 'applications', label: 'Applications to Review', count: Number(appCount.n) },
    { key: 'reports', label: 'Progress Reports to Accept', count: Number(reportCount.n) },
    { key: 'problems', label: 'Problems', count: Number(problemCount.n) },
  ];
  const problemFilter = toId(req.query.problem);
  const view = { title: 'University Board', section: 'university', styles: ['/css/admin-updates.css', '/css/admin-manage.css'], tab, tabs, search, filtersOpen: req.query.filters === 'open', problemList, problemFilter, ...options };

  if (tab === 'applications') {
    const list = await paged(
      req,
      () => waitingApplications().modify((q) => {
        if (search) q.where((w) => w.where('a.team_name', 'ilike', likeOf(search)).orWhere('a.university', 'ilike', likeOf(search)).orWhere('p.title', 'ilike', likeOf(search)));
        if (problemFilter) q.where('a.problem_id', problemFilter);
      }),
      (q) => q.orderBy('a.submitted_at').orderBy('a.id'),
      ['a.id', 'a.team_name', 'a.university', 'a.program', 'a.submitted_at', 'st.code as status', 'st.label as status_label', 'p.title as problem_title']
    );
    return res.render('admin/university/index', { ...view, queue: list.rows, total: list.total, page: list.page, pages: list.pages, keep: { tab, q: search, problem: problemFilter } });
  }

  if (tab === 'reports') {
    const list = await paged(
      req,
      () => waitingReports().modify((q) => {
        if (search) q.where((w) => w.where('a.team_name', 'ilike', likeOf(search)).orWhere('m.title', 'ilike', likeOf(search)).orWhere('p.title', 'ilike', likeOf(search)));
        if (problemFilter) q.where('a.problem_id', problemFilter);
      }),
      (q) => q.orderBy('r.submitted_at').orderBy('r.id'),
      ['r.id', 'r.submitted_at', 'm.title as milestone_title', 'm.amount', 'a.id as application_id', 'a.team_name', 'p.title as problem_title']
    );
    return res.render('admin/university/index', { ...view, reports: list.rows, total: list.total, page: list.page, pages: list.pages, keep: { tab, q: search, problem: problemFilter } });
  }

  // Problems. "?archived=1" is the older address for the archived list.
  const status = req.query.status === 'archived' || req.query.archived === '1' ? 'archived' : options.statuses.some((s) => s.code === req.query.status) ? req.query.status : '';
  const pillar = options.pillars.some((p) => p.id === toSmallId(req.query.pillar)) ? toSmallId(req.query.pillar) : '';
  // The long description is left out of the list (LOAD-09): the list shows
  // titles, skills and counts only.
  const list = await paged(
    req,
    () => knex('open_problem as p')
      .join('problem_status as s', 's.id', 'p.problem_status_id')
      .join('pillar as pl', 'pl.id', 'p.pillar_id')
      .modify((q) => {
        if (status === 'archived') q.whereNotNull('p.archived_at');
        else q.whereNull('p.archived_at');
        if (status && status !== 'archived') q.where('s.code', status);
        if (pillar) q.where('p.pillar_id', pillar);
        if (search) q.where((w) => w.where('p.title', 'ilike', likeOf(search)).orWhere('p.skills_needed', 'ilike', likeOf(search)).orWhere('p.description', 'ilike', likeOf(search)));
      }),
    (q) => q.orderByRaw('s.sort_order, p.posted_at desc nulls last, p.id desc'),
    [
      'p.id', 'p.title', 'p.pillar_id', 'p.skills_needed', 'p.total_funding', 'p.problem_status_id', 'p.posted_at', 'p.archived_at',
      's.code as status',
      's.label as status_label',
      'pl.name as pillar_name',
      knex.raw('(select count(*)::int from application a where a.problem_id = p.id) as applications'),
      knex.raw("(select count(*)::int from application a join application_status st on st.id = a.application_status_id where a.problem_id = p.id and st.code in ('submitted','under_review')) as waiting"),
    ]
  );
  return res.render('admin/university/index', { ...view, problems: list.rows, total: list.total, page: list.page, pages: list.pages, status, pillar, keep: { tab, q: search, status, pillar } });
});

function readProblem(body, options) {
  const title = validation.text(body.title, { max: 200, required: true, label: 'a title' });
  const description = validation.text(body.description, { max: 10000, required: true, label: 'the description', multiline: true });
  const skills = validation.text(body.skills_needed, { max: 255, label: 'the skills needed' });
  const funding = validation.number(body.total_funding, { min: 0, max: 9999999999, decimals: 2, label: 'the total funding' });
  const values = {
    title: title.value,
    pillar_id: toSmallId(body.pillar_id),
    description: description.value,
    skills_needed: skills.value,
    total_funding: funding.value === null ? '' : String(funding.value),
    problem_status_id: toSmallId(body.problem_status_id),
  };
  const errors = {};
  // Over-long text is refused with the limit named, never cut (ERR-05).
  if (title.error) errors.title = title.error;
  if (description.error) errors.description = description.error.replace(/^Enter the description\.$/, 'Describe the problem.');
  if (skills.error) errors.skills_needed = skills.error;
  if (funding.error) errors.total_funding = funding.error;
  if (!options.pillars.some((p) => p.id === values.pillar_id)) errors.pillar_id = 'Choose a pillar.';
  if (!options.statuses.some((s) => s.id === values.problem_status_id)) errors.problem_status_id = 'Choose a status.';
  return { values, errors };
}

const fundingOf = (values) => (values.total_funding === '' ? null : Number(values.total_funding));

const problemFormPage = (res, status, extra) => res.status(status).render('admin/university/problem-form', { section: 'university', stale: null, who: null, when: null, forEditor: markdown.forEditor, ...extra });

router.get('/university/problems/new', canWrite, async (req, res) => {
  const options = await problemOptions();
  const draft = options.statuses.find((s) => s.code === 'draft');
  problemFormPage(res, 200, { title: 'New Problem', problem: null, values: { title: '', pillar_id: null, description: '', skills_needed: '', total_funding: '', problem_status_id: draft ? draft.id : null }, errors: {}, ...options });
});

router.post('/university/problems', canWrite, async (req, res) => {
  // A double click or a second tab creates the problem once.
  const once = await submitOnce.claim(req.body._once);
  if (once.repeat) return res.redirect(once.result || '/admin/university?tab=problems');
  const options = await problemOptions();
  const { values, errors } = readProblem(req.body, options);
  if (Object.keys(errors).length) {
    await submitOnce.release(req.body._once);
    return problemFormPage(res, 400, { title: errorTitle('New Problem', errors), problem: null, values, errors, ...options });
  }
  const isOpen = options.statuses.find((s) => s.id === values.problem_status_id).code === 'open';
  const [row] = await knex('open_problem')
    .insert({ ...values, skills_needed: values.skills_needed || null, total_funding: fundingOf(values), posted_at: isOpen ? knex.fn.now() : null, created_by: req.user.id })
    .returning('id');
  await audit.log(req, { action: 'create', table: 'uni.open_problem', recordId: row.id, summary: `Created university problem "${values.title}"` });
  req.flash('success', isOpen ? 'Problem created and open for applications.' : 'Problem saved. It is not public until its status is Open.');
  await submitOnce.finish(req.body._once, `/admin/university/problems/${row.id}`);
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
  // Each team's average is the mean of its reviewers' totals, and its maximum
  // is what those reviewers' criteria were worth when they scored (SITE-05),
  // so retiring a criterion later cannot make "105 of 80".
  const applications = await knex('application as a')
    .join('application_status as st', 'st.id', 'a.application_status_id')
    .join('contact as c', 'c.id', 'a.contact_id')
    .where('a.problem_id', problem.id)
    .orderBy('a.submitted_at', 'desc')
    .orderBy('a.id', 'desc')
    .select(
      'a.*',
      'st.code as status',
      'st.label as status_label',
      'c.first_name',
      'c.last_name',
      knex.raw(`(select round(avg(t.total), 1) from (select sum(score) as total from application_score s where s.application_id = a.id group by s.reviewer_user_id) t) as average_score`),
      knex.raw(`(select max(t.max_total)::int from (select sum(max_points) as max_total from application_score s where s.application_id = a.id group by s.reviewer_user_id) t) as max_score`),
      knex.raw('(select count(distinct reviewer_user_id)::int from application_score s where s.application_id = a.id) as reviewers')
    );
  return res.render('admin/university/problem', { title: problem.title, section: 'university', problem, applications, descriptionHtml: markdown.render(problem.description) });
});

router.get('/university/problems/:id/edit', canWrite, async (req, res, next) => {
  const problem = await loadProblem(toId(req.params.id));
  if (!problem) return next();
  return problemFormPage(res, 200, { title: `Edit: ${problem.title}`, problem, values: { ...problem, total_funding: problem.total_funding === null ? '' : Number(problem.total_funding) }, errors: {}, ...(await problemOptions(problem)) });
});

router.post('/university/problems/:id', canWrite, async (req, res, next) => {
  const problem = await loadProblem(toId(req.params.id));
  if (!problem) return next();
  const options = await problemOptions(problem);
  const { values, errors } = readProblem(req.body, options);

  // Stale form: someone else saved this problem after the form was opened.
  // Nothing is written; the person sees their values beside the saved ones.
  if (stale.isStale(problem, req.body._version)) {
    const label = (list, id, key) => (list.find((x) => x.id === id) || {})[key] || '';
    const rows = stale.compare(
      { title: problem.title, pillar: label(options.pillars, problem.pillar_id, 'name'), description: problem.description, skills_needed: problem.skills_needed, total_funding: problem.total_funding === null ? '' : Number(problem.total_funding), status: label(options.statuses, problem.problem_status_id, 'label') },
      { title: values.title, pillar: label(options.pillars, values.pillar_id, 'name'), description: values.description, skills_needed: values.skills_needed, total_funding: values.total_funding, status: label(options.statuses, values.problem_status_id, 'label') },
      [{ name: 'title', label: 'Title' }, { name: 'pillar', label: 'Pillar' }, { name: 'status', label: 'Status' }, { name: 'description', label: 'Description' }, { name: 'skills_needed', label: 'Skills needed' }, { name: 'total_funding', label: 'Total funding' }]
    );
    return problemFormPage(res, 409, { title: `Edit: ${problem.title}`, problem, values, errors: {}, ...options, stale: rows, when: problem.updated_at });
  }

  // Funding already promised to teams in milestones cannot be undercut.
  const committed = await knex('milestone as m').join('application as a', 'a.id', 'm.application_id').where('a.problem_id', problem.id).sum('m.amount as total').first();
  if (!errors.total_funding && fundingOf(values) !== null && Number(committed.total || 0) > fundingOf(values)) {
    errors.total_funding = 'Total funding is lower than the milestones already agreed with teams.';
  }
  if (Object.keys(errors).length) {
    return problemFormPage(res, 400, { title: errorTitle(`Edit: ${problem.title}`, errors), problem, values, errors, ...options });
  }
  const becameOpen = options.statuses.find((s) => s.id === values.problem_status_id).code === 'open' && !problem.posted_at;
  const update = { ...values, skills_needed: values.skills_needed || null, total_funding: fundingOf(values) };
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
  if (req.body.archive !== '0' && req.body.archive !== '1') return next(badRequest());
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

const isUndecided = (application) => ['submitted', 'under_review'].includes(application.status);

async function applicationPage(req, res, application, { scoreErrors = {}, scoreValues = null, milestoneErrors = {}, milestoneValues = null, status = 200 } = {}) {
  const [criteria, scores, milestones] = await Promise.all([
    knex('rubric_criterion').where({ is_active: true }).orderBy('sort_order').orderBy('id'),
    knex('application_score as s').join('staff_user as u', 'u.id', 's.reviewer_user_id').join('rubric_criterion as c', 'c.id', 's.criterion_id').where('s.application_id', application.id).select('s.*', 'c.name as criterion', 'c.sort_order', knex.raw("u.first_name || ' ' || u.last_name as reviewer")).orderBy('c.sort_order').orderBy('c.id'),
    university.milestonesFor(application.id),
  ]);

  // One column per reviewer for the comparison table. A reviewer's total and
  // maximum use the points each criterion was worth WHEN THEY SCORED (stored
  // on the score), so a criterion retired or reweighted later changes nothing
  // already scored (SITE-05).
  const reviewers = [];
  for (const s of scores) {
    let r = reviewers.find((x) => x.id === s.reviewer_user_id);
    if (!r) {
      r = { id: s.reviewer_user_id, name: s.reviewer, byCriterion: {}, total: 0, max: 0 };
      reviewers.push(r);
    }
    r.byCriterion[s.criterion_id] = s;
    r.total += s.score;
    r.max += s.max_points;
  }
  const average = reviewers.length ? Math.round((reviewers.reduce((t, r) => t + r.total, 0) / reviewers.length) * 10) / 10 : null;
  const mine = reviewers.find((r) => r.id === req.user.id);
  const myScores = scoreValues || Object.fromEntries(criteria.map((c) => [c.id, mine && mine.byCriterion[c.id] ? { score: mine.byCriterion[c.id].score, comment: mine.byCriterion[c.id].comment || '' } : { score: '', comment: '' }]));
  const committed = milestones.reduce((t, m) => t + Number(m.amount), 0);

  // The rows of the table: every criterion that was scored (with its points at
  // that time, even if retired since), plus, while a decision is still open,
  // the active criteria nobody has scored yet.
  const rubricRows = [];
  for (const s of scores) if (!rubricRows.some((x) => x.id === s.criterion_id)) rubricRows.push({ id: s.criterion_id, name: s.criterion, max: s.max_points });
  if (isUndecided(application)) for (const c of criteria) if (!rubricRows.some((x) => x.id === c.id)) rubricRows.push({ id: c.id, name: c.name, max: c.max_points });

  return res.status(status).render('admin/university/application', {
    title: errorTitle(`${application.team_name} application`, { ...scoreErrors, ...milestoneErrors }),
    section: 'university',
    application,
    criteria,
    rubricRows,
    reviewers,
    average,
    // With scores: the largest maximum among the reviewers (they match unless
    // the rubric changed between two reviews). Without: the rubric as it is now.
    maxScore: reviewers.length ? Math.max(...reviewers.map((r) => r.max)) : criteria.reduce((t, c) => t + c.max_points, 0),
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

// A reviewer's scores: one per rubric criterion, saved together, editable
// until a decision is made. After that the scores are the record the decision
// rested on, so they are refused (SITE-05).
router.post('/university/applications/:id/score', canWrite, async (req, res, next) => {
  const application = await loadApplication(toId(req.params.id));
  if (!application) return next();
  if (!isUndecided(application)) {
    req.flash('error', 'A decision has already been made on this application, so its scores can no longer be changed.');
    return res.redirect(`/admin/university/applications/${application.id}`);
  }
  const criteria = await knex('rubric_criterion').where({ is_active: true }).orderBy('sort_order').orderBy('id');
  const errors = {};
  const values = {};
  const scoresToSave = {};
  for (const c of criteria) {
    const rawScore = req.body[`score_${c.id}`];
    const comment = validation.text(req.body[`comment_${c.id}`], { max: 2000, label: 'the comment' });
    values[c.id] = { score: typeof rawScore === 'string' ? rawScore.trim() : '', comment: comment.value };
    // Digits only, a whole number from 0 up to the criterion's points: "1e1" and "0x5" are refused.
    const n = validation.number(rawScore, { min: 0, max: c.max_points, required: true, label: 'the score' });
    if (n.error) errors[c.id] = `${c.name}: ${n.error}`;
    else scoresToSave[c.id] = n.value;
    if (comment.error) errors[c.id] = `${c.name}: ${comment.error}`;
  }
  if (Object.keys(errors).length) return applicationPage(req, res, application, { scoreErrors: errors, scoreValues: values, status: 400 });

  const statuses = await university.codeIds('application_status');
  const saved = await knex.transaction(async (trx) => {
    // Re-check inside the transaction: a decision made a moment ago must win.
    const fresh = await trx('application').where({ id: application.id }).whereIn('application_status_id', [statuses.submitted, statuses.under_review]).forUpdate().first('id');
    if (!fresh) return false;
    for (const c of criteria) {
      await trx('application_score')
        .insert({ application_id: application.id, criterion_id: c.id, reviewer_user_id: req.user.id, score: scoresToSave[c.id], max_points: c.max_points, comment: values[c.id].comment || null, scored_at: trx.fn.now() })
        .onConflict(['application_id', 'criterion_id', 'reviewer_user_id'])
        .merge(['score', 'max_points', 'comment', 'scored_at']);
    }
    // The first score moves a new application to "Under review".
    if (application.status === 'submitted') await trx('application').where({ id: application.id }).update({ application_status_id: statuses.under_review });
    const total = criteria.reduce((t, c) => t + scoresToSave[c.id], 0);
    await audit.log(req, { action: 'score', table: 'uni.application', recordId: application.id, summary: `${req.user.name} scored team ${application.team_name}: ${total} points`, changes: { scores: [null, Object.fromEntries(criteria.map((c) => [c.name, scoresToSave[c.id]]))] }, trx });
    return true;
  });
  if (!saved) {
    req.flash('error', 'A decision was made on this application just now, so your scores were not saved.');
    return res.redirect(`/admin/university/applications/${application.id}`);
  }
  req.flash('success', 'Your scores were saved. You can change them until a decision is made.');
  return res.redirect(`/admin/university/applications/${application.id}`);
});

// Approve or decline. Approving emails the team lead their private progress-report link.
router.post('/university/applications/:id/decision', canWrite, async (req, res, next) => {
  const application = await loadApplication(toId(req.params.id));
  if (!application) return next();
  const back = `/admin/university/applications/${application.id}`;
  // Only the two real choices. Anything else is a bad request, not "a
  // decision has already been made" (SITE-09).
  const decision = req.body.decision === 'approve' ? 'approved' : req.body.decision === 'decline' ? 'declined' : null;
  if (!decision) return next(badRequest());
  // A double click or two people deciding at once decide once.
  const once = await submitOnce.claim(req.body._once);
  if (once.repeat) return res.redirect(once.result || back);
  if (!isUndecided(application)) {
    await submitOnce.release(req.body._once);
    req.flash('error', 'A decision has already been made on this application.');
    return res.redirect(back);
  }
  const scored = await knex('application_score').where({ application_id: application.id }).first('id');
  if (decision === 'approved' && !scored) {
    await submitOnce.release(req.body._once);
    req.flash('error', 'Score the application against the rubric before approving it.');
    return res.redirect(back);
  }
  const statuses = await university.codeIds('application_status');
  // The WHERE clause is the lock: only a still-undecided application changes.
  const changed = await knex('application').where({ id: application.id }).whereIn('application_status_id', [statuses.submitted, statuses.under_review]).update({ application_status_id: statuses[decision] });
  if (!changed) {
    req.flash('error', 'A decision has already been made on this application.');
    return res.redirect(back);
  }
  await audit.log(req, { action: decision === 'approved' ? 'approve' : 'decline', table: 'uni.application', recordId: application.id, summary: `${decision === 'approved' ? 'Approved' : 'Declined'} team ${application.team_name} for "${application.problem_title}"`, changes: { status: [application.status, decision] } });
  if (decision === 'approved') {
    const sent = await university.sendReportLink(application.id, req.user.id);
    req.flash(sent.ok ? 'success' : 'warning', sent.ok ? `Approved. ${application.first_name} was emailed the team's private progress-report link. Add the milestones below.` : 'Approved, but the email could not be sent. Use "Send a new link" to try again.');
  } else {
    req.flash('success', 'Application declined. No email is sent automatically; reply to the team lead from their contact page.');
  }
  await submitOnce.finish(req.body._once, back);
  return res.redirect(back);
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
  // A double click or a second tab adds the milestone once.
  const once = await submitOnce.claim(req.body._once);
  if (once.repeat) return res.redirect(once.result || `/admin/university/applications/${application.id}#milestones`);

  const title = validation.text(req.body.title, { max: 200, required: true, label: 'a milestone title' });
  const due = validation.date(req.body.due_date, { min: '2020-01-01', max: '2100-12-31', label: 'the due date' });
  const amountResult = validation.number(req.body.amount, { min: 0, max: 9999999999, decimals: 2, required: true, label: 'the amount' });
  const values = { title: title.value, due_date: typeof req.body.due_date === 'string' ? req.body.due_date.trim() : '', amount: typeof req.body.amount === 'string' ? req.body.amount.trim() : '' };
  const errors = {};
  if (title.error) errors.title = title.error;
  if (due.error) errors.due_date = due.error;
  const amount = amountResult.value;
  if (amountResult.error) errors.amount = amountResult.error;
  else if (application.total_funding !== null) {
    // All milestones for this problem (every approved team) share one funding pot.
    const used = await knex('milestone as m').join('application as a', 'a.id', 'm.application_id').where('a.problem_id', application.problem_id).sum('m.amount as n').first();
    const left = Number(application.total_funding) - Number(used.n || 0);
    if (amount > left + 0.001) errors.amount = `Only $${left.toLocaleString('en-US')} of this problem's funding is left to assign.`;
  }
  if (Object.keys(errors).length) {
    await submitOnce.release(req.body._once);
    return applicationPage(req, res, application, { milestoneErrors: errors, milestoneValues: values, status: 400 });
  }

  const [row] = await knex('milestone').insert({ application_id: application.id, title: values.title, due_date: due.value || null, amount }).returning('id');
  await audit.log(req, { action: 'create', table: 'uni.milestone', recordId: row.id, summary: `Added milestone "${values.title}" ($${amount}) for team ${application.team_name}` });
  req.flash('success', 'Milestone added.');
  await submitOnce.finish(req.body._once, `/admin/university/applications/${application.id}#milestones`);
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
// The dashboard's "University board to-do" widget lists the same two queues
// (v0.7), so it uses these rules and can never disagree with the tabs here.
module.exports.waitingApplications = waitingApplications;
module.exports.waitingReports = waitingReports;
