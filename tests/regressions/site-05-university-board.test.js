// University Board (Area E).
//
//   SITE-05  rubric scores cannot change after a decision; totals and maximums
//            use the criteria as they were when the application was scored
//            (retiring a criterion no longer gives "105 of 80").
//   SITE-09  an unknown decision value is a 400; "Release funds" shows only
//            with an accepted report; applications of an archived problem
//            leave the review list; a problem whose status was deactivated is
//            still editable; over-long problem text is refused, not cut.
//   Stale    a problem saved over someone else's newer save is not written.
//   ERR      impossible milestone dates, odd numbers, huge ids.

const t = require('./lib')(__filename);

const unescape = (s) => String(s).replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

t.run(async ({ client, signIn, sql }) => {
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const token = async (path) => (await admin.get(path)).text.match(/name="_csrf" value="([^"]*)"/)[1];
  const field = (html, name) => { const m = html.match(new RegExp(`name="${name}" value="([^"]*)"`)); return m ? unescape(m[1]) : ''; };

  const underReview = (await sql(`select a.id, a.problem_id from uni.application a join uni.application_status s on s.id = a.application_status_id where s.code = 'under_review' order by a.id limit 1`))[0];
  const approved = (await sql(`select a.id, a.problem_id from uni.application a join uni.application_status s on s.id = a.application_status_id where s.code = 'approved' order by a.id limit 1`))[0];
  const criteria = await sql('select id, name, max_points from uni.rubric_criterion where is_active order by sort_order');
  const maxTotal = criteria.reduce((n, c) => n + c.max_points, 0);
  const scoreForm = (csrf, n) => Object.fromEntries([['_csrf', csrf], ...criteria.flatMap((c) => [[`score_${c.id}`, String(n)], [`comment_${c.id}`, '']])]);

  // ---------------------------------------------------------------- scores after a decision
  const scoresBefore = await sql('select id, score from uni.application_score where application_id = ? order by id', [approved.id]);
  const csrfApproved = await token(`/admin/university/applications/${approved.id}`);
  const late = await admin.post(`/admin/university/applications/${approved.id}/score`, scoreForm(csrfApproved, 0));
  t.check('scoring an approved application is refused', late.status === 302 && JSON.stringify(await sql('select id, score from uni.application_score where application_id = ? order by id', [approved.id])) === JSON.stringify(scoresBefore));
  const adminHadNone = (await sql(`select count(*)::int n from uni.application_score s join core.staff_user u on u.id = s.reviewer_user_id where s.application_id = ? and u.email = 'admin.demo@example.org'`, [approved.id]))[0].n;
  t.check('...and no score row was added by the attempt', adminHadNone === scoresBefore.length - (await sql(`select count(*)::int n from uni.application_score s join core.staff_user u on u.id = s.reviewer_user_id where s.application_id = ? and u.email <> 'admin.demo@example.org'`, [approved.id]))[0].n);

  // ---------------------------------------------------------------- totals use the points at the time
  const csrf = await token(`/admin/university/applications/${underReview.id}`);
  const scored = await admin.post(`/admin/university/applications/${underReview.id}/score`, scoreForm(csrf, 5));
  t.check('a score on an undecided application is saved', scored.status === 302 && (await sql(`select count(*)::int n from uni.application_score s join core.staff_user u on u.id = s.reviewer_user_id where s.application_id = ? and u.email = 'admin.demo@example.org'`, [underReview.id]))[0].n === criteria.length);
  const stored = await sql(`select s.max_points, c.max_points as now_max from uni.application_score s join uni.rubric_criterion c on c.id = s.criterion_id where s.application_id = ?`, [underReview.id]);
  t.check('each score stores the points its criterion was worth', stored.every((r) => r.max_points === r.now_max));

  // Retire one criterion and double another's points, as the Manage Data note recommends.
  await sql('update uni.rubric_criterion set is_active = false where id = ?', [criteria[0].id]);
  await sql('update uni.rubric_criterion set max_points = max_points * 2 where id = ?', [criteria[1].id]);
  const page = await admin.get(`/admin/university/applications/${underReview.id}`);
  const text = unescape(page.text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
  const reviewerCount = (await sql('select count(distinct reviewer_user_id)::int n from uni.application_score where application_id = ?', [underReview.id]))[0].n;
  t.check('the application page still shows the maximum the scores were given against', new RegExp(`Average of ${reviewerCount} reviewers?: [\\d.]+ of ${maxTotal}\\b`).test(text), (text.match(/Average of[^.]{0,40}/) || [''])[0]);
  const problemPage = await admin.get(`/admin/university/problems/${underReview.problem_id}`);
  t.check('the problem page agrees (no total above its maximum)', new RegExp(`of ${maxTotal}\\b`).test(problemPage.text.replace(/<[^>]+>/g, ' ')), '');
  await sql('update uni.rubric_criterion set is_active = true where id = ?', [criteria[0].id]);
  await sql('update uni.rubric_criterion set max_points = max_points / 2 where id = ?', [criteria[1].id]);

  // ---------------------------------------------------------------- decisions
  const csrfD = await token(`/admin/university/applications/${underReview.id}`);
  const bad = await admin.post(`/admin/university/applications/${underReview.id}/decision`, { _csrf: csrfD, decision: 'maybe' });
  t.check('an unknown decision value is a 400', bad.status === 400, String(bad.status));
  const missing = await admin.post(`/admin/university/applications/${underReview.id}/decision`, { _csrf: csrfD });
  t.check('...so is no decision value', missing.status === 400, String(missing.status));
  const stillOpen = (await sql(`select s.code from uni.application a join uni.application_status s on s.id = a.application_status_id where a.id = ?`, [underReview.id]))[0].code;
  t.check('...and the application is still undecided', stillOpen === 'under_review');

  // ---------------------------------------------------------------- release funds button
  const appPage = await admin.get(`/admin/university/applications/${approved.id}`);
  const milestones = await sql(`select m.id, exists (select 1 from uni.progress_report r where r.milestone_id = m.id and r.accepted_at is not null) as accepted, m.released_at from uni.milestone m where m.application_id = ?`, [approved.id]);
  const unaccepted = milestones.filter((m) => !m.accepted && !m.released_at);
  const accepted = milestones.filter((m) => m.accepted && !m.released_at);
  t.check('the seed has a milestone without an accepted report', unaccepted.length >= 1, JSON.stringify(milestones));
  t.check('"Release funds" is not shown for a milestone with no accepted report', unaccepted.every((m) => !appPage.text.includes(`/milestones/${m.id}/release`)));
  await sql(`update uni.progress_report set accepted_at = now(), accepted_by = (select id from core.staff_user limit 1) where milestone_id = ?`, [unaccepted[0].id]).catch(() => {});
  const needsReport = (await sql('select count(*)::int n from uni.progress_report where milestone_id = ?', [unaccepted[0].id]))[0].n;
  if (needsReport) t.check('...and appears once the report is accepted', (await admin.get(`/admin/university/applications/${approved.id}`)).text.includes(`/milestones/${unaccepted[0].id}/release`));

  // ---------------------------------------------------------------- archived problem
  const waitingTab = async () => (await admin.get('/admin/university?tab=applications')).text;
  t.check('an application of an open problem is in the review list', (await waitingTab()).includes(`/admin/university/applications/${underReview.id}`));
  await admin.post(`/admin/university/problems/${underReview.problem_id}/archive`, { _csrf: await token(`/admin/university/problems/${underReview.problem_id}`), archive: '1' });
  t.check('after the problem is archived its applications leave the review list', !(await waitingTab()).includes(`/admin/university/applications/${underReview.id}`));
  const badArchive = await admin.post(`/admin/university/problems/${underReview.problem_id}/archive`, { _csrf: await token(`/admin/university/problems/${underReview.problem_id}`), archive: 'x' });
  t.check('an archive value other than 0 or 1 is a 400', badArchive.status === 400, String(badArchive.status));
  await admin.post(`/admin/university/problems/${underReview.problem_id}/archive`, { _csrf: await token(`/admin/university/problems/${underReview.problem_id}`), archive: '0' });

  // ---------------------------------------------------------------- deactivated status stays editable; refused over-long text; stale
  const problem = (await sql(`select p.id, p.title, p.pillar_id, p.description, p.problem_status_id from uni.open_problem p join uni.problem_status s on s.id = p.problem_status_id where s.code = 'open' order by p.id limit 1`))[0];
  await sql(`update uni.problem_status set is_active = false where id = ?`, [problem.problem_status_id]);
  const editPath = `/admin/university/problems/${problem.id}/edit`;
  const form = await admin.get(editPath);
  t.check('a problem with a deactivated status still opens for editing, showing it as deactivated', form.status === 200 && /\(deactivated\)/.test(form.text));
  const save = (extra = {}) => admin.post(`/admin/university/problems/${problem.id}`, { _csrf: field(form.text, '_csrf'), _version: field(form.text, '_version'), title: problem.title, pillar_id: String(problem.pillar_id), problem_status_id: String(problem.problem_status_id), description: problem.description, skills_needed: '', total_funding: '', ...extra });
  const ok = await save({ title: `${problem.title} (edited)` });
  t.check('...and saving keeps the deactivated status', ok.status === 302 && (await sql('select problem_status_id, title from uni.open_problem where id = ?', [problem.id]))[0].problem_status_id === problem.problem_status_id);

  const long = await save({ _version: field((await admin.get(editPath)).text, '_version'), title: 'T'.repeat(201) });
  t.check('a title over its limit is refused with the limit named, not cut', long.status === 400 && /under 200 characters/.test(long.text) && !(await sql('select 1 from uni.open_problem where title like ?', ['TTTTT%'])).length);
  const oddFunding = await save({ _version: field((await admin.get(editPath)).text, '_version'), total_funding: '1e3' });
  t.check('funding written as "1e3" is refused', oddFunding.status === 400 && /digits/.test(oddFunding.text), String(oddFunding.status));

  // The form opened earlier (old version) is now stale.
  const staleSave = await save({ title: 'Saved from an old form' });
  t.check('a problem saved over someone else\'s newer save is not written', staleSave.status === 409 && staleSave.text.includes('Someone else changed this while you were editing') && (await sql('select title from uni.open_problem where id = ?', [problem.id]))[0].title !== 'Saved from an old form');
  await sql(`update uni.problem_status set is_active = true where id = ?`, [problem.problem_status_id]);

  // ---------------------------------------------------------------- milestones and ids
  const mPath = `/admin/university/applications/${approved.id}/milestones`;
  const mCsrf = await token(`/admin/university/applications/${approved.id}`);
  const impossible = await admin.post(mPath, { _csrf: mCsrf, title: 'Bad date', due_date: '2026-02-31', amount: '1' });
  t.check('a milestone due on 2026-02-31 is refused', impossible.status === 400 && /real date/.test(impossible.text), String(impossible.status));
  const hex = await admin.post(mPath, { _csrf: mCsrf, title: 'Hex', due_date: '', amount: '0x10' });
  t.check('an amount written as 0x10 is refused', hex.status === 400, String(hex.status));
  t.check('no milestone was added by those', (await sql(`select count(*)::int n from uni.milestone where title in ('Bad date', 'Hex')`))[0].n === 0);
  t.check('a huge application id is a 404, not a crash', (await admin.get('/admin/university/applications/99999999999')).status === 404);
  t.check('so is a huge problem id with a score post', (await admin.post('/admin/university/applications/1e99/score', { _csrf: mCsrf })).status === 404);
  const twice = { _csrf: mCsrf, title: 'Once only', due_date: '2027-01-15', amount: '1', _once: require('../../src/services/submit-once').issue() };
  await Promise.all([admin.post(mPath, twice), admin.post(mPath, twice)]);
  t.check('adding the same milestone twice (one token) adds it once', (await sql(`select count(*)::int n from uni.milestone where title = 'Once only'`))[0].n === 1);
});
