// Public university project pages:
//   /university-projects/:id              an open problem and its apply form
//   /university-projects/:id/applied      confirmation after applying
//   /university-projects/report/:token    an approved team's private page for
//                                         sending progress reports
// There are no student accounts. Teams apply with a form, and approved teams
// use a private emailed link.

const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');
const knex = require('../../db/knex');
const storage = require('../../storage');
const audit = require('../../services/audit');
const markdown = require('../../services/markdown');
const university = require('../../services/university');
const { publicFormLimit } = require('../../middleware/security');

const router = express.Router();

// Progress report files are held in memory just long enough to hand to the
// storage module. One PDF of up to 5 MB.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
function receiveFile(req, res, next) {
  upload.single('file')(req, res, (err) => {
    // Too large (or otherwise refused): carry on and report it beside the field.
    if (err) req.uploadError = err.code === 'LIMIT_FILE_SIZE' ? 'The file is larger than 5 MB. Send a smaller PDF.' : 'The file could not be read. Try again.';
    next();
  });
}

function notFound(res) {
  return res.status(404).render('error', { title: 'Page not found', heading: 'Page not found', message: 'That link does not match a page on this site. Check that the whole link was copied.' });
}

// ---------------------------------------------------------------- progress reports (private link)
// Registered before /:id so "report" is never read as a problem id.
async function reportPage(req, res, { values = { summary: '' }, errors = {}, status = 200 } = {}) {
  const application = await university.findByReportToken(req.params.token);
  if (!application) return notFound(res);
  const milestones = await university.milestonesFor(application.id);
  // Reports go to the next milestone whose funds have not been released yet.
  const next = milestones.find((m) => !m.released_at) || null;
  res.set('Cache-Control', 'private, no-store');
  return res.status(status).render('public/university/report', {
    title: `Progress reports: ${application.team_name}`,
    application,
    milestones,
    next,
    values,
    errors,
    sent: req.query.sent === '1',
    token: req.params.token,
  });
}

router.get('/university-projects/report/:token', (req, res) => reportPage(req, res));

router.post('/university-projects/report/:token', publicFormLimit, receiveFile, async (req, res) => {
  const application = await university.findByReportToken(req.params.token);
  if (!application) return notFound(res);
  // Honeypot: real people never see or fill this field.
  if (req.body.website) return res.redirect(`/university-projects/report/${req.params.token}?sent=1`);

  const milestones = await university.milestonesFor(application.id);
  const next = milestones.find((m) => !m.released_at);
  const values = { summary: String(req.body.summary || '').trim().slice(0, 8000) };
  const errors = {};
  if (!next) errors.summary = 'There is no milestone waiting for a report.';
  else if (next.hasWaitingReport) errors.summary = 'A report for this milestone is already waiting for review.';
  else if (next.hasAcceptedReport) errors.summary = 'The report for this milestone was already accepted.';
  if (!errors.summary && values.summary.length < 30) errors.summary = 'Describe your progress in at least a few sentences.';
  if (req.body.consent !== 'yes') errors.consent = 'Tick the box to confirm you may share this report with SRCA.';
  if (req.uploadError) errors.file = req.uploadError;
  // Check the file really is a PDF by its first bytes, not just its name.
  else if (req.file && !(req.file.mimetype === 'application/pdf' && req.file.buffer.subarray(0, 5).toString('latin1') === '%PDF-')) errors.file = 'The file must be a PDF.';
  if (Object.keys(errors).length) return reportPage(req, res, { values, errors, status: 400 });

  let fileKey = null;
  if (req.file) {
    fileKey = `documents/reports/${crypto.randomUUID()}.pdf`;
    await storage.save(fileKey, req.file.buffer, 'application/pdf');
  }
  const [report] = await knex('progress_report').insert({ milestone_id: next.id, summary: values.summary, file_key: fileKey }).returning('id');
  await audit.log(req, { action: 'create', table: 'uni.progress_report', recordId: report.id, userId: null, summary: `Team ${application.team_name} sent a progress report for "${next.title}"` });
  return res.redirect(`/university-projects/report/${req.params.token}?sent=1`);
});

// ---------------------------------------------------------------- problem page and apply form
async function problemPage(req, res, next, { values = null, errors = {}, status = 200 } = {}) {
  const problem = await university.findOpenProblem(req.params.id);
  // Draft, closed and archived problems are not public.
  if (!problem) return next();
  return res.status(status).render('public/university/problem', {
    title: problem.title,
    description: markdown.excerpt(problem.description, 155),
    problem,
    descriptionHtml: markdown.render(problem.description),
    values: values || { team_name: '', university: '', program: '', team_size: '', lead_name: '', lead_email: '', proposal: '', consent: false },
    errors,
  });
}

router.get('/university-projects/:id', (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return next();
  return problemPage(req, res, next);
});

router.post('/university-projects/:id/apply', publicFormLimit, async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return next();
  const problem = await university.findOpenProblem(req.params.id);
  if (!problem) return next();
  // Honeypot: pretend it worked, save nothing.
  if (req.body.website) return res.redirect(`/university-projects/${problem.id}/applied`);

  const { values, errors } = university.validateApplication(req.body);
  if (Object.keys(errors).length) return problemPage(req, res, next, { values, errors, status: 400 });

  const created = await university.createApplication(problem, values);
  await audit.log(req, { action: 'create', table: 'uni.application', recordId: created.applicationId, userId: null, summary: `Team ${values.team_name} (${values.university}) applied to "${problem.title}"` });
  return res.redirect(`/university-projects/${problem.id}/applied`);
});

router.get('/university-projects/:id/applied', async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return next();
  const problem = await university.findOpenProblem(req.params.id);
  if (!problem) return next();
  return res.render('public/university/applied', { title: 'Application received', problem });
});

module.exports = router;
