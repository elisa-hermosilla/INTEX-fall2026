// Donor Newsletter (admin; called "Donor updates" before v0.2, and the
// addresses and table names still say "update"): staff pick a period, SQL calculates the figures,
// the AI drafts the words using placeholders, and a person edits, approves
// and sends. Nothing is ever sent automatically.
//
// Status flow: draft -> approved -> sending -> sent. Editors and admins (the
// "can_publish" permission) do the work; viewers can read.
//
// v0.4:
//   - Every time a draft or approved newsletter is opened, approved or sent,
//     its figures are calculated again. If any differ from the saved ones,
//     Approve and Send are blocked until someone presses "Refresh figures"
//     (ENT-01): an entry rejected after the draft was made must not be
//     emailed to donors as a result.
//   - Sending queues one email per subscriber and works through the queue;
//     an interrupted send can be continued (ENT-09, LOAD-14).
//   - The editor refuses text over its limit instead of cutting it (ERR-05),
//     refuses dates that do not exist (ERR-03), and notices when someone
//     else saved the draft in the meantime.

const express = require('express');
const knex = require('../../db/knex');
const audit = require('../../services/audit');
const stale = require('../../services/stale');
const submitOnce = require('../../services/submit-once');
const updates = require('../../services/donor-updates');
const v = require('../../validation');
const { requirePermission } = require('../../middleware/auth');
const { isoDate, errorTitle } = require('../../view-helpers');

const router = express.Router();
const canPublish = requirePermission('can_publish');

const TITLE_MAX = 200;
const BODY_MAX = 20000;
const PAGE_SIZE = 50;
const LIST_PAGE_SIZE = 25; // rows per page of the newsletter list (v0.5)
// How long the request that starts (or continues) a send waits for it. A
// short send finishes inside this time and the page shows "Sent" at once; a
// long one carries on in the background and the page shows its progress.
const SEND_WAIT_MS = 6000;

const STATUS_LABELS = { draft: 'Draft', approved: 'Approved', sending: 'Sending', sent: 'Sent' };

// One newsletter with everything its pages need. The id comes from the
// address: plain digits within range, anything else is "not found" (ERR-02).
async function load(req) {
  const id = v.toId(req.params.id);
  if (!id) return null;
  const update = await knex('donor_update as d')
    .leftJoin('staff_user as c', 'c.id', 'd.created_by')
    .leftJoin('staff_user as a', 'a.id', 'd.approved_by')
    .leftJoin('staff_user as s', 's.id', 'd.sent_by')
    .leftJoin('ai_call_log as l', 'l.id', 'd.ai_call_id')
    .where('d.id', id)
    .first('d.*', knex.raw("c.first_name || ' ' || c.last_name as created_by_name"), knex.raw("a.first_name || ' ' || a.last_name as approved_by_name"), knex.raw("s.first_name || ' ' || s.last_name as sent_by_name"), 'l.status as ai_status', 'l.model as ai_model');
  if (!update) return null;
  update.figures = await updates.figuresFor(id);
  update.problems = updates.check(update.body, update.figures);
  // The saved figures against today's data. Empty when nothing changed, and
  // always empty once the newsletter has started going out (it is a record then).
  update.figureChanges = await updates.figureChanges(update, update.figures);
  update.statusLabel = STATUS_LABELS[update.status] || update.status;
  return update;
}

const page = (update) => `/admin/updates/${update.id}`;
const figuresChangedMessage = 'Figures have changed since this draft was created. Press "Refresh figures" and check the text before going on.';

// ---------------------------------------------------------------- list
// v0.5: a status filter and a title search at the top. Both are read from the
// address (GET), work together, and are carried by every paging link, so a
// filtered view can be shared and survives a reload.
router.get('/updates', async (req, res) => {
  const typed = v.text(req.query.q, { max: 200 });
  const q = typed.error ? '' : typed.value;
  // Only a known status counts; anything else is "all statuses".
  const status = typeof req.query.status === 'string' && Object.hasOwn(STATUS_LABELS, req.query.status) ? req.query.status : '';
  const filtered = () => {
    const query = knex('donor_update as d');
    if (status) query.where('d.status', status);
    // Every word must appear in the title, in any order; % _ and ! typed by a person are literal (! is the escape character).
    for (const word of q.split(' ').filter(Boolean).slice(0, 10)) query.whereRaw("d.title ilike ? escape '!'", [`%${word.replace(/[%_!]/g, '!$&')}%`]);
    return query;
  };
  const total = Number((await filtered().count('* as n').first()).n);
  const pages = Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));
  const pageNo = Math.min(v.toId(req.query.page) || 1, pages);
  // No text column: the list shows titles and dates only.
  const rows = await filtered()
    .leftJoin('staff_user as c', 'c.id', 'd.created_by')
    .orderBy([{ column: 'd.created_at', order: 'desc' }, { column: 'd.id', order: 'desc' }])
    .limit(LIST_PAGE_SIZE)
    .offset((pageNo - 1) * LIST_PAGE_SIZE)
    .select('d.id', 'd.title', 'd.period_start', 'd.period_end', 'd.status', 'd.created_at', knex.raw("c.first_name || ' ' || c.last_name as created_by_name"));
  res.render('admin/updates/index', {
    title: 'Donor Newsletter',
    section: 'updates',
    rows,
    list: { total, page: pageNo, pages, pageSize: LIST_PAGE_SIZE },
    filters: { q, status, qError: typed.error },
    subscribers: await updates.recipientCount(),
    statusLabels: STATUS_LABELS,
  });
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
  const errors = {};
  const title = v.text(req.body.title, { max: TITLE_MAX, required: true, label: 'a title' });
  if (title.error) errors.title = title.error;
  // Real calendar dates only: 2026-02-31 used to reach the database and crash (ERR-03).
  const tomorrow = isoDate(new Date(Date.now() + 24 * 60 * 60 * 1000));
  const start = v.date(req.body.start, { min: '2000-01-01', max: tomorrow, required: true, label: 'the first day of the period' });
  const end = v.date(req.body.end, { min: '2000-01-01', max: tomorrow, required: true, label: 'the last day of the period' });
  if (start.error) errors.start = start.error;
  if (end.error) errors.end = end.error.includes('cannot be after') ? 'The period cannot end in the future.' : end.error;
  if (!errors.start && !errors.end && end.value < start.value) errors.end = 'The last day must be on or after the first day.';
  const values = { title: title.value, start: typeof req.body.start === 'string' ? req.body.start : '', end: typeof req.body.end === 'string' ? req.body.end : '' };
  if (Object.keys(errors).length) {
    return res.status(400).render('admin/updates/new', { title: errorTitle('New newsletter', errors), section: 'updates', values, errors });
  }

  // Creating asks the AI for a draft, which takes a while: exactly when
  // people press the button twice. The one-time token makes it one newsletter.
  const claim = await submitOnce.claim(req.body._once);
  if (claim.repeat) return res.redirect(303, claim.result || '/admin/updates');
  let created;
  try {
    created = await updates.create({ title: title.value, start: start.value, end: end.value }, req.user.id);
  } catch (err) {
    await submitOnce.release(req.body._once);
    throw err;
  }
  await submitOnce.finish(req.body._once, `/admin/updates/${created.id}`);
  await audit.log(req, { action: 'create', table: 'cms.donor_update', recordId: created.id, summary: `Created donor newsletter "${title.value}" for ${start.value} to ${end.value}${created.aiOk ? ' with an AI draft' : ' (AI unavailable, no draft)'}` });
  req.flash(created.aiOk ? 'success' : 'warning', created.aiOk ? 'Draft created. Check every sentence before approving.' : 'The AI service was unavailable, so there is no draft. The figures are ready below: write the update yourself, or try the AI again.');
  return res.redirect(`/admin/updates/${created.id}`);
});

// ---------------------------------------------------------------- view / edit
// The page for one newsletter. `typed` holds what the person typed when the
// form is shown again after an error, so nothing they wrote is lost.
async function renderShow(req, res, update, { errors = {}, typed = null, staleRows = null, status = 200 } = {}) {
  const sending = update.status === 'sending' || update.status === 'sent' ? await updates.progress(update.id) : null;
  const active = updates.isSendActive(update);
  // While emails are going out the page reloads itself every few seconds to
  // show progress. A response header does it, so it needs no JavaScript.
  if (active) res.set('Refresh', '5');
  return res.status(status).render('admin/updates/show', {
    title: errorTitle(update.title, errors),
    section: 'updates',
    update,
    form: typed || { title: update.title, body: update.body },
    recipientCount: await updates.recipientCount(),
    previewHtml: updates.renderAdmin(update, update.figures),
    figureKey: updates.figureKey,
    formatValue: updates.displayValue,
    periodLabel: updates.periodLabel(update),
    errors,
    stale: staleRows,
    sending,
    sendActive: active,
    limits: { title: TITLE_MAX, body: BODY_MAX },
  });
}

router.get('/updates/:id', async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  return renderShow(req, res, update);
});

router.post('/updates/:id', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  if (update.status !== 'draft') {
    req.flash('error', 'Only a draft can be edited. Move it back to draft first.');
    return res.redirect(page(update));
  }
  const errors = {};
  // Over the limit is an error with the count, never a silent cut (ERR-05).
  const title = v.text(req.body.title, { max: TITLE_MAX, required: true, label: 'a title' });
  if (title.error) errors.title = title.error;
  const text = v.text(req.body.body, { max: BODY_MAX, multiline: true, label: 'the text' });
  if (text.error) errors.body = text.error;
  // Characters this app uses as internal markers are taken out (a pasted one used to crash the page, ERR-04).
  const typed = { title: title.value, body: updates.cleanBody(text.value) };
  if (Object.keys(errors).length) return renderShow(req, res, update, { errors, typed, status: 400 });

  // Someone else saved this draft after the form was opened: show their
  // version beside this one and save nothing. The form comes back holding
  // what this person typed, with the new version, so saving again works.
  if (stale.isStale(update, req.body._version)) {
    const rows = stale.compare(update, typed, [{ name: 'title', label: 'Title' }, { name: 'body', label: 'Text' }]);
    return renderShow(req, res, update, { typed, staleRows: rows, status: 409 });
  }
  const changes = audit.diff(update, typed, ['title', 'body']);
  if (Object.keys(changes).length === 0) {
    req.flash('success', 'No changes.');
  } else {
    // Only while it is still a draft: an approval in the same moment wins, and this text is not slipped in after it.
    const saved = await knex('donor_update').where({ id: update.id, status: 'draft' }).update(typed);
    if (!saved) {
      req.flash('error', 'This newsletter was approved while you were editing, so your changes were not saved. Move it back to draft to edit it.');
      return res.redirect(page(update));
    }
    await audit.log(req, { action: 'update', table: 'cms.donor_update', recordId: update.id, summary: `Edited donor newsletter "${typed.title}"`, changes });
    req.flash('success', 'Draft saved.');
  }
  // "Save and preview" goes to the full-page preview (works without JavaScript).
  return res.redirect(req.body.then === 'preview' ? `${page(update)}/preview` : page(update));
});

// Recalculates the figures from the entries that are approved now (ENT-01).
router.post('/updates/:id/refresh-figures', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  const result = await updates.refreshFigures(update.id);
  if (!result) {
    req.flash('error', 'The figures of a newsletter that is being sent, or was sent, are a record and cannot be changed.');
    return res.redirect(page(update));
  }
  if (result.changes.length === 0) {
    req.flash('success', 'The figures already match the approved entries. Nothing was changed.');
    return res.redirect(page(update));
  }
  await audit.log(req, {
    action: 'update',
    table: 'cms.donor_update',
    recordId: update.id,
    summary: `Refreshed the figures of donor newsletter "${update.title}" (${result.changes.length} changed)${result.backToDraft ? '; it went back to draft' : ''}`,
    changes: Object.fromEntries(result.changes.map((c) => [c.label, [c.before, c.after]])),
  });
  req.flash('success', `Figures refreshed: ${result.changes.length} changed. Read the text again, the numbers in it have changed with them.${result.backToDraft ? ' The newsletter is a draft again, because it was approved with the old numbers.' : ''}`);
  return res.redirect(page(update));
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

// Every figure links here: the approved entries it is calculated from.
// For a draft or approved newsletter only entries that STILL count are
// listed (approved, and dated inside the period), so the list cannot show a
// rejected entry under "calculated from" (ENT-01). Once the newsletter is
// going out, the list is the record of what was counted, with a note on any
// entry that has changed status since. 50 rows a page (LOAD-09).
router.get('/updates/:id/figures/:figureId', async (req, res, next) => {
  const update = await load(req);
  const figureId = v.toId(req.params.figureId);
  const figure = update && figureId && update.figures.find((f) => f.id === figureId);
  if (!figure) return next();
  const live = updates.figuresAreLive(update);
  const pageNo = v.toId(req.query.page, { max: 100000 }) || 1;
  const linked = () => {
    const q = knex('update_figure_entry as fe')
      .join('field_entry as e', 'e.id', 'fe.entry_id')
      .join('review_status as rs', 'rs.id', 'e.review_status_id')
      .where('fe.figure_id', figure.id);
    if (live) q.where('rs.code', 'approved').whereBetween('e.entry_date', [update.period_start, update.period_end]);
    return q;
  };
  const [count, entries] = await Promise.all([
    linked().count('* as n').first(),
    linked()
      .join('entry_type as et', 'et.id', 'e.entry_type_id')
      .join('project as p', 'p.id', 'e.project_id')
      .join('staff_user as u', 'u.id', 'e.recorded_by')
      .orderBy([{ column: 'e.entry_date', order: 'desc' }, { column: 'e.id', order: 'asc' }])
      .limit(PAGE_SIZE)
      .offset((pageNo - 1) * PAGE_SIZE)
      .select('e.id', 'e.entry_date', 'e.people_served', 'e.employees', 'e.monthly_revenue', 'et.label as entry_type', 'p.name as project', 'rs.code as status', 'rs.label as status_label', knex.raw("u.first_name || ' ' || u.last_name as recorded_by")),
  ]);
  const total = Number(count.n);
  return res.render('admin/updates/figure', {
    title: figure.label,
    section: 'updates',
    update,
    figure,
    entries,
    live,
    changed: update.figureChanges.find((c) => c.key === updates.figureKey(figure)) || null,
    pager: { page: pageNo, pageSize: PAGE_SIZE, total, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) },
    figureKey: updates.figureKey,
    formatValue: updates.displayValue,
  });
});

// Ask the AI again (for example after an outage). Replaces the draft text.
router.post('/updates/:id/regenerate', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  if (update.status !== 'draft') return res.redirect(page(update));
  const draft = await updates.draftWithAi(update, update.figures, req.user.id);
  if (!draft.ok) {
    req.flash('error', 'The AI service is still unavailable. Your text was not changed.');
    return res.redirect(page(update));
  }
  const saved = await knex('donor_update').where({ id: update.id, status: 'draft' }).update({ body: draft.text, ai_call_id: draft.callId });
  if (!saved) return res.redirect(page(update));
  await audit.log(req, { action: 'update', table: 'cms.donor_update', recordId: update.id, summary: `Replaced the text of "${update.title}" with a new AI draft` });
  req.flash('success', 'New AI draft created. Check every sentence before approving.');
  return res.redirect(page(update));
});

// ---------------------------------------------------------------- approve
router.post('/updates/:id/approve', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  const refuse = (message) => {
    req.flash('error', message);
    return res.redirect(page(update));
  };
  if (update.status !== 'draft') return refuse(update.status === 'approved' ? `Already approved by ${update.approved_by_name || 'someone else'}.` : 'Only a draft can be approved.');
  if (!update.body.trim()) return refuse('Write the newsletter before approving it.');
  // The figures are recalculated in load(): approving numbers that no longer match the data is refused (ENT-01).
  if (update.figureChanges.length) return refuse(figuresChangedMessage);
  if (update.problems.unknown.length) return refuse(`Fix these first, they are not valid placeholders and would be emailed exactly as typed: ${update.problems.unknown.join(', ')}`);
  // Typed numbers are allowed (a year, for example) but the approver must say they checked them.
  if (update.problems.rawNumbers.length && !v.isChecked(req.body.confirm_numbers)) return refuse('Check the box to confirm you checked the typed numbers, then approve.');
  // Only the text this person read is approved: if the draft was saved again
  // in the meantime, the update below finds different text and stops.
  const approved = await knex('donor_update').where({ id: update.id, status: 'draft', title: update.title, body: update.body }).update({ status: 'approved', approved_by: req.user.id, approved_at: knex.fn.now() });
  if (!approved) return refuse('This newsletter changed while you were reading it. Check it again, then approve.');
  await audit.log(req, { action: 'publish', table: 'cms.donor_update', recordId: update.id, summary: `Approved donor newsletter "${update.title}"`, changes: { status: ['draft', 'approved'] } });
  req.flash('success', 'Approved. Send yourself a test, then send it to subscribers.');
  return res.redirect(page(update));
});

router.post('/updates/:id/unapprove', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  const moved = await knex('donor_update').where({ id: update.id, status: 'approved' }).update({ status: 'draft', approved_by: null, approved_at: null });
  if (moved) {
    await audit.log(req, { action: 'update', table: 'cms.donor_update', recordId: update.id, summary: `Moved donor newsletter "${update.title}" back to draft`, changes: { status: ['approved', 'draft'] } });
    req.flash('success', 'Back to draft. You can edit it again.');
  } else if (update.status === 'sending' || update.status === 'sent') {
    req.flash('error', 'This newsletter is being sent or was sent, so it can no longer be changed.');
  }
  return res.redirect(page(update));
});

// ---------------------------------------------------------------- send
router.post('/updates/:id/send-test', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  if (update.status === 'draft') {
    req.flash('error', 'Approve the newsletter before sending a test.');
    return res.redirect(page(update));
  }
  // One test email per press, also for a double click.
  const claim = await submitOnce.claim(req.body._once);
  if (claim.repeat) return res.redirect(303, claim.result || page(update));
  const result = await updates.sendOne(update, update.figures, { to: req.user.email, sentBy: req.user.id, test: true });
  await submitOnce.finish(req.body._once, page(update));
  await audit.log(req, { action: 'send_test', table: 'cms.donor_update', recordId: update.id, summary: `Sent a test of "${update.title}" to ${req.user.email}` });
  req.flash(result.ok ? 'success' : 'error', result.ok ? `Test sent to ${req.user.email}.` : 'The test email could not be sent. Try again in a moment.');
  return res.redirect(page(update));
});

// Confirm step: shows who will receive it before anything goes out.
router.get('/updates/:id/send', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  if (update.status !== 'approved') return res.redirect(page(update));
  const [count, list] = await Promise.all([updates.recipientCount(), updates.recipients({ limit: 200 })]);
  return res.render('admin/updates/send', { title: `Send: ${update.title}`, section: 'updates', update, recipients: list, recipientCount: count });
});

// Runs the queue, waiting only a few seconds: a long send continues in the
// background (updates.runSend never throws, and writes its own audit row
// when the last email is done).
async function sendAndWait(updateId) {
  const run = updates.runSend(updateId);
  let timer;
  const waited = new Promise((resolve) => { timer = setTimeout(() => resolve(null), SEND_WAIT_MS); });
  const result = await Promise.race([run, waited]);
  clearTimeout(timer);
  return result;
}

function sendOutcomeMessage(req, result, totals) {
  if (result && result.finished) {
    req.flash(totals.failed ? 'warning' : 'success', `Sent to ${totals.sent} subscriber${totals.sent === 1 ? '' : 's'}.${totals.failed ? ` ${totals.failed} could not be sent; see the email log.` : ''}${result.skipped ? ` ${result.skipped} unsubscribed during the send and got nothing.` : ''}`);
  } else {
    req.flash('success', `Sending: ${totals.sent} sent so far, ${totals.queued} to go. This page shows the progress.`);
  }
}

router.post('/updates/:id/send', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  const refuse = (message) => {
    req.flash('error', message);
    return res.redirect(page(update));
  };
  if (update.status !== 'approved') {
    return refuse(update.status === 'sent' ? 'This newsletter was already sent.' : update.status === 'sending' ? `This newsletter is already being sent${update.sent_by_name ? ` (started by ${update.sent_by_name})` : ''}.` : 'Approve the newsletter before sending it.');
  }
  // Checked again at the last moment: what goes out must match the approved entries (ENT-01).
  if (update.figureChanges.length) return refuse(figuresChangedMessage);
  if (update.problems.unknown.length) return refuse(`Fix these first, they are not valid placeholders: ${update.problems.unknown.join(', ')}`);

  // A second click, or the Back button, never starts a second send.
  const claim = await submitOnce.claim(req.body._once);
  if (claim.repeat) return res.redirect(303, claim.result || page(update));
  const started = await updates.startSend(update.id, req.user.id);
  await submitOnce.finish(req.body._once, page(update));
  if (!started.started) {
    return refuse(started.reason === 'nobody' ? 'Nobody is opted in to the newsletter right now, so nothing was sent.' : 'Someone else started sending this newsletter a moment ago.');
  }
  await audit.log(req, { action: 'send', table: 'cms.donor_update', recordId: update.id, summary: `Started sending donor newsletter "${update.title}" to ${started.queued} subscriber${started.queued === 1 ? '' : 's'}`, changes: { status: ['approved', 'sending'], queued: [null, started.queued] } });
  const result = await sendAndWait(update.id);
  sendOutcomeMessage(req, result, await updates.progress(update.id));
  return res.redirect(page(update));
});

// Continue a send that stopped part-way (the server restarted, for example).
// Only the emails still queued are sent; nobody gets a second copy.
router.post('/updates/:id/continue', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  if (update.status !== 'sending') {
    req.flash(update.status === 'sent' ? 'success' : 'error', update.status === 'sent' ? 'This newsletter has finished sending.' : 'This newsletter is not being sent.');
    return res.redirect(page(update));
  }
  // The database decides who continues, so two people pressing at once start one run.
  if (!(await updates.claimStalledSend(update.id))) {
    req.flash('success', 'This newsletter is still being sent. The page shows its progress.');
    return res.redirect(page(update));
  }
  const before = await updates.progress(update.id);
  await audit.log(req, { action: 'send', table: 'cms.donor_update', recordId: update.id, summary: `Continued sending donor newsletter "${update.title}" after an interruption (${before.queued} still to send)` });
  const result = await sendAndWait(update.id);
  sendOutcomeMessage(req, result, await updates.progress(update.id));
  return res.redirect(page(update));
});

// ---------------------------------------------------------------- delete a draft
// Real delete is allowed only for drafts that were never approved or sent, and is logged.
router.post('/updates/:id/delete', canPublish, async (req, res, next) => {
  const update = await load(req);
  if (!update) return next();
  const deleted = await knex('donor_update').where({ id: update.id, status: 'draft' }).del(); // figures and their entry links go with it
  if (!deleted) {
    req.flash('error', 'Only a draft can be deleted.');
    return res.redirect(page(update));
  }
  await audit.log(req, { action: 'delete', table: 'cms.donor_update', recordId: update.id, summary: `Deleted draft donor newsletter "${update.title}"` });
  req.flash('success', 'Draft deleted.');
  return res.redirect('/admin/updates');
});

module.exports = router;
