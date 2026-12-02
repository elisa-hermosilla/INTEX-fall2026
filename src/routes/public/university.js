// Public university project pages:
//   /university-projects/:id              an open problem and its apply form
//   /university-projects/:id/applied      confirmation after applying
//   /university-projects/report/:token    an approved team's private page for
//                                         sending progress reports
// There are no student accounts and no roster. Teams apply with a form, and
// approved teams use a private emailed link.
//
// v0.4: every refused post answers 422 (so it is not counted against the
// hourly form limit); the forms carry a one-time token so a double click does
// one thing (PUB-03); the same team cannot apply twice to one problem; and the
// report page thanks a team only after a real submission (PUB-06).

const crypto = require('node:crypto');
const express = require('express');
const config = require('../../config');
const knex = require('../../db/knex');
const storage = require('../../storage');
const audit = require('../../services/audit');
const markdown = require('../../services/markdown');
const university = require('../../services/university');
const submitOnce = require('../../services/submit-once');
const v = require('../../validation');
const { publicFormLimit } = require('../../middleware/security');
const { parseUpload } = require('../../middleware/upload');
const { checkPdf } = require('../../admin/pdf-check');

const router = express.Router();

// Progress report files: one PDF of up to 5 MB. The link's token is checked
// BEFORE the upload is read, so someone without a real link cannot make the
// server parse (and hold in memory) a large body at all.
const receiveFile = parseUpload({
  maxFileMb: 5,
  files: 1,
  fields: 20,
  fieldKb: 64,
  check: async (req, res) => {
    const application = await university.findByReportToken(req.params.token);
    if (!application) { notFound(res); return false; }
    req.reportApplication = application;
    return true;
  },
});

function notFound(res) {
  return res.status(404).render('error', { title: 'Page not found', heading: 'Page not found', message: 'That link does not match a page on this site. Check that the whole link was copied.' });
}

// Pages with a one-time token in them are different for every visitor.
const noStore = (res) => res.set('Cache-Control', 'private, no-store');

// ---------------------------------------------------------------- "report sent" proof
// After a real submission the team is sent back to the page with
// ?sent=<report id>.<signature>. The signature is an HMAC of the report id made
// with the server secret, and the report must belong to this team and be
// recent, so "?sent=1" typed by hand (or an old link) shows no thank-you.
const sentSignature = (reportId) => crypto.createHmac('sha256', config.sessionSecret).update(`report-sent:${reportId}`).digest('base64url').slice(0, 22);

async function reportWasJustSent(application, proof) {
  const m = /^([1-9][0-9]{0,9})\.([A-Za-z0-9_-]{22})$/.exec(typeof proof === 'string' ? proof : '');
  if (!m) return false;
  const given = Buffer.from(m[2]);
  const expected = Buffer.from(sentSignature(m[1]));
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return false;
  const row = await knex('progress_report as r')
    .join('milestone as ms', 'ms.id', 'r.milestone_id')
    .where({ 'r.id': Number(m[1]), 'ms.application_id': application.id })
    .whereRaw("r.submitted_at > now() - interval '1 hour'")
    .first('r.id');
  return Boolean(row);
}

// ---------------------------------------------------------------- progress reports (private link)
// Registered before /:id so "report" is never read as a problem id.
async function reportPage(req, res, { values = { summary: '' }, errors = {}, status = 200 } = {}) {
  const application = await university.findByReportToken(req.params.token);
  if (!application) return notFound(res);
  const milestones = await university.milestonesFor(application.id);
  // Reports go to the next milestone whose funds have not been released yet.
  const next = milestones.find((m) => !m.released_at) || null;
  noStore(res);
  return res.status(status).render('public/university/report', {
    title: `Progress reports: ${application.team_name}`,
    application,
    milestones,
    next,
    values,
    errors,
    sent: status === 200 && (await reportWasJustSent(application, req.query.sent)),
    token: req.params.token,
  });
}

router.get('/university-projects/report/:token', (req, res) => reportPage(req, res));

router.post('/university-projects/report/:token', publicFormLimit('report'), receiveFile, async (req, res) => {
  const application = req.reportApplication;
  const back = `/university-projects/report/${req.params.token}`;
  // Honeypot: real people never see or fill this field. A bot gets the plain
  // page again (any shape of the field counts), and nothing is saved.
  if (v.isFilled(req.body.website)) return res.redirect(303, back);

  const token = req.body._once;
  const once = await submitOnce.claim(token);
  if (once.repeat) return res.redirect(303, once.result || back);

  const milestones = await university.milestonesFor(application.id);
  const next = milestones.find((m) => !m.released_at);
  const summary = v.text(req.body.summary, { max: 8000, label: 'the report', multiline: true });
  const values = { summary: summary.value };
  const errors = {};
  if (!next) errors.summary = 'There is no milestone waiting for a report.';
  else if (next.hasWaitingReport) errors.summary = 'A report for this milestone is already waiting for review.';
  else if (next.hasAcceptedReport) errors.summary = 'The report for this milestone was already accepted.';
  if (!errors.summary && summary.error) errors.summary = summary.error;
  if (!errors.summary && Array.from(values.summary).length < 30) errors.summary = 'Describe your progress in at least a few sentences.';
  if (!v.isChecked(req.body.consent)) errors.consent = 'Check the box to confirm you may share this report with SR&C.';
  if (req.uploadError) errors.file = req.uploadError;
  // The whole file is checked (the same check as documents staff upload),
  // not just its first bytes: SEC-14. Staff open this file from the admin site.
  else if (req.file) {
    const check = req.file.mimetype === 'application/pdf' ? checkPdf(req.file.buffer) : { ok: false, reason: 'it is not a PDF' };
    if (!check.ok) errors.file = `The file must be a real PDF (${check.reason}).`;
  }
  if (Object.keys(errors).length) {
    await submitOnce.release(token);
    return reportPage(req, res, { values, errors, status: 422 });
  }

  try {
    let fileKey = null;
    if (req.file) {
      fileKey = `documents/reports/${crypto.randomUUID()}.pdf`;
      await storage.save(fileKey, req.file.buffer, 'application/pdf');
    }
    const [report] = await knex('progress_report').insert({ milestone_id: next.id, summary: values.summary, file_key: fileKey }).returning('id');
    await audit.log(req, { action: 'create', table: 'uni.progress_report', recordId: report.id, userId: null, summary: `Team ${application.team_name} sent a progress report for "${next.title}"` });
    const to = `${back}?sent=${report.id}.${sentSignature(report.id)}`;
    await submitOnce.finish(token, to);
    return res.redirect(303, to);
  } catch (err) {
    await submitOnce.release(token);
    throw err;
  }
});

// ---------------------------------------------------------------- problem page and apply form
async function problemPage(req, res, next, { values = null, errors = {}, status = 200 } = {}) {
  const problem = await university.findOpenProblem(req.params.id);
  // Draft, closed and archived problems are not public.
  if (!problem) return next();
  noStore(res); // the form holds a one-time token
  return res.status(status).render('public/university/problem', {
    title: problem.title,
    description: markdown.excerpt(problem.description, 155),
    problem,
    descriptionHtml: markdown.render(problem.description),
    values: values || { team_name: '', university: '', program: '', team_size: '', lead_name: '', lead_email: '', proposal: '', consent: false },
    errors,
  });
}

// Only a plain, in-range number is a problem id; anything else is "not found".
const problemId = (req) => v.toId(req.params.id);

router.get('/university-projects/:id', (req, res, next) => {
  if (problemId(req) === null) return next();
  return problemPage(req, res, next);
});

router.post('/university-projects/:id/apply', publicFormLimit('apply'), async (req, res, next) => {
  if (problemId(req) === null) return next();
  const problem = await university.findOpenProblem(req.params.id);
  if (!problem) return next();
  const applied = `/university-projects/${problem.id}/applied`;
  // Honeypot: pretend it worked, save nothing.
  if (v.isFilled(req.body.website)) return res.redirect(303, applied);

  const token = req.body._once;
  const once = await submitOnce.claim(token);
  if (once.repeat) return res.redirect(303, applied);

  const { values, errors } = university.validateApplication(req.body);
  if (Object.keys(errors).length) {
    await submitOnce.release(token);
    return problemPage(req, res, next, { values, errors, status: 422 });
  }

  let created;
  try {
    created = await university.createApplication(problem, values);
  } catch (err) {
    await submitOnce.release(token);
    throw err;
  }
  if (created.duplicate) {
    // The same team already applied to this problem (perhaps a minute ago).
    await submitOnce.release(token);
    return problemPage(req, res, next, {
      values,
      errors: { team_name: 'A team with this name has already applied to this problem. If you need to change your application, email us and we will help.' },
      status: 422,
    });
  }
  await audit.log(req, { action: 'create', table: 'uni.application', recordId: created.applicationId, userId: null, summary: `Team ${values.team_name} (${values.university}) applied to "${problem.title}"` });
  await submitOnce.finish(token, applied);
  return res.redirect(303, applied);
});

router.get('/university-projects/:id/applied', async (req, res, next) => {
  if (problemId(req) === null) return next();
  const problem = await university.findOpenProblem(req.params.id);
  if (!problem) return next();
  return res.render('public/university/applied', { title: 'Application received', problem });
});

module.exports = router;
