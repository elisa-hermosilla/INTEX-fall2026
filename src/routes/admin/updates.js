// Donor Newsletter (admin; called "Donor updates" before v0.2, and the
// addresses and table names still say "update"): staff pick a period, SQL calculates the figures,
// the AI drafts the words using placeholders, and a person edits, approves
// and sends. Nothing is ever sent automatically.
//
// Status flow: draft -> approved -> sent. Editors and admins (the
// "can_publish" permission) do the work; viewers can read.

const express = require('express');
const knex = require('../../db/knex');
const audit = require('../../services/audit');
const updates = require('../../services/donor-updates');
const { requirePermission } = require('../../middleware/auth');
const { isoDate } = require('../../view-helpers');

const router = express.Router();
const canPublish = requirePermission('can_publish');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (v) => DATE.test(v || '') && !Number.isNaN(new Date(`${v}T00:00:00Z`).getTime());

async function load(req) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return null;
  const update = await knex('donor_update as d')
    .leftJoin('staff_user as c', 'c.id', 'd.created_by')
    .leftJoin('staff_user as a', 'a.id', 'd.approved_by')
    .leftJoin('ai_call_log as l', 'l.id', 'd.ai_call_id')
    .where('d.id', id)
    .first('d.*', knex.raw("c.first_name || ' ' || c.last_name as created_by_name"), knex.raw("a.first_name || ' ' || a.last_name as approved_by_name"), 'l.status as ai_status', 'l.model as ai_model');
  if (!update) return null;
  update.figures = await updates.figuresFor(id);
  update.problems = updates.check(update.body, update.figures);
  return update;
}

// ---------------------------------------------------------------- list
router.get('/updates', async (req, res) => {
  const rows = await knex('donor_update as d')
    .leftJoin('staff_user as c', 'c.id', 'd.created_by')
    .orderBy('d.created_at', 'desc')
    .select('d.*', knex.raw("c.first_name || ' ' || c.last_name as created_by_name"));
  const subscribers = (await updates.recipients()).length;
  res.render('admin/updates/index', { title: 'Donor Newsletter', section: 'updates', rows, subscribers });
});

// ---------------------------------------------------------------- create
function defaultPeriod() {
  // The last full quarter-length window: 90 days ending today.
  const end = new Date();
  const start = new Date(end.getTime() - 90 * 24 * 60 * 60 * 1000);
  return { start: isoDate(start), end: isoDate(end) };
}

router.get('/updates/new', canPublish, (req, res) => {
  const period = defaultPeriod();
  res.render('admin/updates/new', { title: 'New newsletter', section: 'updates', values: { title: '', ...period }, errors: {} });
});

router.post('/updates', canPublish, async (req, res) => {
  const values = { title: String(req.body.title || '').trim().slice(0, 200), start: String(req.body.start || ''), end: String(req.body.end || '') };
  const errors = {};
  if (!values.title) errors.title = 'Enter a title.';
  if (!validDate(values.start)) errors.start = 'Enter the first day of the period.';
  if (!validDate(values.end)) errors.end = 'Enter the last day of the period.';
  if (!errors.start && !errors.end && values.end < values.start) errors.end = 'The last day must be on or after the first day.';
  if (!errors.end && values.end > isoDate(new Date(Date.now() + 24 * 60 * 60 * 1000))) errors.end = 'The period cannot end in the future.';
  if (Object.keys(errors).length) {
    return res.status(400).render('admin/updates/new', { title: 'New newsletter', section: 'updates', values, errors });
  }

  const created = await updates.create(values, req.user.id);
  await audit.log(req, { action: 'create', table: 'cms.donor_update', recordId: created.id, summary: `Created donor newsletter "${values.title}" for ${values.start} to ${values.end}${created.aiOk ? ' with an AI draft' : ' (AI unavailable, no draft)'}` });
  req.flash(created.aiOk ? 'success' : 'warning', created.aiOk ? 'Draft created. Check every sentence before approving.' : 'The AI service was unavailable, so there is no draft. The figures are ready below: write the update yourself, or try the AI again.');
  return res.redirect(`/admin/updates/${created.id}`);
});

// ---------------------------------------------------------------- view / edit
router.get('/updates/:id', async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  const recipientCount = (await updates.recipients()).length;
  return res.render('admin/updates/show', {
    title: update.title,
    section: 'updates',
    update,
    recipientCount,
    previewHtml: updates.renderAdmin(update, update.figures),
    figureKey: updates.figureKey,
    formatValue: updates.displayValue,
    periodLabel: updates.periodLabel(update),
    errors: {},
  });
});

router.post('/updates/:id', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  if (update.status !== 'draft') {
    req.flash('error', 'Only a draft can be edited. Move it back to draft first.');
    return res.redirect(`/admin/updates/${update.id}`);
  }
  const title = String(req.body.title || '').trim().slice(0, 200);
  const body = String(req.body.body || '').replace(/\r\n/g, '\n').slice(0, 20000);
  if (!title) {
    req.flash('error', 'The newsletter needs a title. Nothing was saved.');
    return res.redirect(`/admin/updates/${update.id}`);
  }
  await knex('donor_update').where({ id: update.id }).update({ title, body });
  await audit.log(req, { action: 'update', table: 'cms.donor_update', recordId: update.id, summary: `Edited donor newsletter "${title}"`, changes: audit.diff(update, { title, body }, ['title', 'body']) });
  req.flash('success', 'Draft saved.');
  // "Save and preview" goes to the full-page preview (works without JavaScript).
  return res.redirect(req.body.then === 'preview' ? `/admin/updates/${update.id}/preview` : `/admin/updates/${update.id}`);
});

// Full-page preview: what subscribers will read, with source links for staff.
router.get('/updates/:id/preview', async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  return res.render('admin/updates/preview', {
    title: `Preview: ${update.title}`,
    section: 'updates',
    update,
    previewHtml: updates.renderAdmin(update, update.figures),
    emailText: updates.toPlainText(updates.fillPlaceholders(update.body, update.figures)),
    periodLabel: updates.periodLabel(update),
  });
});

// Every figure links here: the exact approved entries it was calculated from.
router.get('/updates/:id/figures/:figureId', async (req, res, next) => {
  const update = await load(req);
  const figure = update && update.figures.find((f) => f.id === Number(req.params.figureId));
  if (!figure) return next();
  const entries = await knex('update_figure_entry as fe')
    .join('field_entry as e', 'e.id', 'fe.entry_id')
    .join('entry_type as et', 'et.id', 'e.entry_type_id')
    .join('project as p', 'p.id', 'e.project_id')
    .join('staff_user as u', 'u.id', 'e.recorded_by')
    .where('fe.figure_id', figure.id)
    .orderBy('e.entry_date', 'desc')
    .select('e.id', 'e.entry_date', 'e.people_served', 'e.employees', 'e.monthly_revenue', 'et.label as entry_type', 'p.name as project', knex.raw("u.first_name || ' ' || u.last_name as recorded_by"));
  return res.render('admin/updates/figure', { title: figure.label, section: 'updates', update, figure, entries, figureKey: updates.figureKey, formatValue: updates.displayValue });
});

// Ask the AI again (for example after an outage). Replaces the draft text.
router.post('/updates/:id/regenerate', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  if (update.status !== 'draft') return res.redirect(`/admin/updates/${update.id}`);
  const draft = await updates.draftWithAi(update, update.figures, req.user.id);
  if (!draft.ok) {
    req.flash('error', 'The AI service is still unavailable. Your text was not changed.');
    return res.redirect(`/admin/updates/${update.id}`);
  }
  await knex('donor_update').where({ id: update.id }).update({ body: draft.text, ai_call_id: draft.callId });
  await audit.log(req, { action: 'update', table: 'cms.donor_update', recordId: update.id, summary: `Replaced the text of "${update.title}" with a new AI draft` });
  req.flash('success', 'New AI draft created. Check every sentence before approving.');
  return res.redirect(`/admin/updates/${update.id}`);
});

// ---------------------------------------------------------------- approve
router.post('/updates/:id/approve', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  if (update.status !== 'draft') return res.redirect(`/admin/updates/${update.id}`);
  if (!update.body.trim()) {
    req.flash('error', 'Write the newsletter before approving it.');
    return res.redirect(`/admin/updates/${update.id}`);
  }
  if (update.problems.unknown.length) {
    req.flash('error', `Fix these placeholders first, they do not match a figure: ${update.problems.unknown.join(', ')}`);
    return res.redirect(`/admin/updates/${update.id}`);
  }
  // Typed numbers are allowed (a year, for example) but the approver must say they checked them.
  if (update.problems.rawNumbers.length && req.body.confirm_numbers !== 'yes') {
    req.flash('error', 'Tick the box to confirm you checked the typed numbers, then approve.');
    return res.redirect(`/admin/updates/${update.id}`);
  }
  await knex('donor_update').where({ id: update.id }).update({ status: 'approved', approved_by: req.user.id, approved_at: knex.fn.now() });
  await audit.log(req, { action: 'publish', table: 'cms.donor_update', recordId: update.id, summary: `Approved donor newsletter "${update.title}"`, changes: { status: ['draft', 'approved'] } });
  req.flash('success', 'Approved. Send yourself a test, then send it to subscribers.');
  return res.redirect(`/admin/updates/${update.id}`);
});

router.post('/updates/:id/unapprove', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  if (update.status === 'approved') {
    await knex('donor_update').where({ id: update.id }).update({ status: 'draft', approved_by: null, approved_at: null });
    await audit.log(req, { action: 'update', table: 'cms.donor_update', recordId: update.id, summary: `Moved donor newsletter "${update.title}" back to draft`, changes: { status: ['approved', 'draft'] } });
    req.flash('success', 'Back to draft. You can edit it again.');
  }
  return res.redirect(`/admin/updates/${update.id}`);
});

// ---------------------------------------------------------------- send
router.post('/updates/:id/send-test', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  if (update.status === 'draft') {
    req.flash('error', 'Approve the newsletter before sending a test.');
    return res.redirect(`/admin/updates/${update.id}`);
  }
  const result = await updates.sendOne(update, update.figures, { to: req.user.email, firstName: req.user.first_name, sentBy: req.user.id, test: true });
  await audit.log(req, { action: 'send_test', table: 'cms.donor_update', recordId: update.id, summary: `Sent a test of "${update.title}" to ${req.user.email}` });
  req.flash(result.ok ? 'success' : 'error', result.ok ? `Test sent to ${req.user.email}.` : 'The test email could not be sent. Try again in a moment.');
  return res.redirect(`/admin/updates/${update.id}`);
});

// Confirm step: shows who will receive it before anything goes out.
router.get('/updates/:id/send', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  if (update.status !== 'approved') return res.redirect(`/admin/updates/${update.id}`);
  const list = await updates.recipients();
  return res.render('admin/updates/send', { title: `Send: ${update.title}`, section: 'updates', update, recipients: list });
});

router.post('/updates/:id/send', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  if (update.status !== 'approved') {
    req.flash('error', update.status === 'sent' ? 'This newsletter was already sent.' : 'Approve the newsletter before sending it.');
    return res.redirect(`/admin/updates/${update.id}`);
  }
  // Claim the update first, so a second click or a second person cannot send it twice.
  const claimed = await knex('donor_update').where({ id: update.id, status: 'approved' }).update({ status: 'sent' });
  if (!claimed) return res.redirect(`/admin/updates/${update.id}`);

  const list = await updates.recipients();
  let sent = 0;
  let failed = 0;
  for (const contact of list) {
    // One email (and one crm.email_message row) per subscriber, each with their own unsubscribe link.
    const result = await updates.sendOne(update, update.figures, { to: contact.email, firstName: contact.first_name, contactId: contact.id, sentBy: req.user.id });
    if (result.ok) sent += 1;
    else failed += 1;
  }
  await audit.log(req, { action: 'send', table: 'cms.donor_update', recordId: update.id, summary: `Sent donor newsletter "${update.title}" to ${sent} subscribers${failed ? ` (${failed} failed)` : ''}`, changes: { status: ['approved', 'sent'], recipients: [null, sent] } });
  req.flash(failed ? 'warning' : 'success', `Sent to ${sent} subscriber${sent === 1 ? '' : 's'}.${failed ? ` ${failed} could not be sent; see the email log.` : ''}`);
  return res.redirect(`/admin/updates/${update.id}`);
});

// ---------------------------------------------------------------- delete a draft
// Real delete is allowed only for drafts that were never approved or sent, and is logged.
router.post('/updates/:id/delete', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  if (update.status !== 'draft') {
    req.flash('error', 'Only a draft can be deleted.');
    return res.redirect(`/admin/updates/${update.id}`);
  }
  await knex('donor_update').where({ id: update.id }).del(); // figures and their entry links go with it
  await audit.log(req, { action: 'delete', table: 'cms.donor_update', recordId: update.id, summary: `Deleted draft donor newsletter "${update.title}"` });
  req.flash('success', 'Draft deleted.');
  return res.redirect('/admin/updates');
});

module.exports = router;
