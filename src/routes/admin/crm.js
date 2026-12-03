// Lite CRM: the inquiry inbox, inquiry and contact pages, notes, statuses,
// ownership, AI triage decisions, replies and the CSV export.
//
// Access: everyone with an admin-site role can read. Every write needs the
// "edit CRM" permission; the export needs "export"; restoring and erasing a
// contact need the Admin role.
//
// Status and owner live on the contact (the relationship), not on a single
// inquiry, so those routes are under /contacts/:id and the inquiry page
// posts to them with a "back" address to return to.
//
// v0.4 rules used all through this file:
//   - every id, text, email and filter is read with src/validation.js: over-long
//     text is refused with a message (never cut), ids outside the database's
//     range are "not found", and an array or object where text is expected is
//     an error;
//   - a form that creates something or sends an email carries a one-time
//     token (submit-once), so a double click or a repeat sends it once;
//   - the contact edit form carries the record's version (stale.js), so a save
//     over somebody else's newer save is shown to the person, not written;
//   - a value that is no longer a valid choice (a deactivated owner or region)
//     stays on the record, shown as "[name] (deactivated)", unless the person
//     picks something else.

const express = require('express');
const knex = require('../../db/knex');
const ai = require('../../ai');
const email = require('../../email');
const { render: renderEmail } = require('../../email/render');
const audit = require('../../services/audit');
const inquiries = require('../../services/inquiries');
const submitOnce = require('../../services/submit-once');
const stale = require('../../services/stale');
const validation = require('../../validation');
const { localDay, qs, errorTitle } = require('../../view-helpers');
const crm = require('../../db/queries/crm');
const { requirePermission, requireAdmin } = require('../../middleware/auth');

const router = express.Router();

// After an erase removed an organization's last contact, the contact page
// shows a one-time offer to archive that organization (SEC-05).
router.use((req, res, next) => {
  const offer = req.session && req.session.organizationOffer;
  if (offer && req.method === 'GET' && req.path === `/contacts/${offer.contactId}`) {
    res.locals.organizationOffer = offer;
    delete req.session.organizationOffer;
  }
  next();
});
const canEdit = requirePermission('can_edit_crm');
const canExport = requirePermission('can_export');

const { toId, toSmallId } = validation;
const { fullName } = crm;
const NOTES_PAGE = 25;

// Renders a view with the name helper every CRM template uses.
const show = (res, view, locals) => res.render(view, { fullName, ...locals });

// After a write we return to the page the form was on, but only ever to an
// address inside the admin site.
function backTo(req, fallback) {
  const back = req.body && req.body.back;
  return typeof back === 'string' && back.startsWith('/admin/') && !back.includes('//') && !back.includes('\\') ? back : fallback;
}

// The same check for a "back" address that arrives in a link (?back=...),
// which the small pop-up forms carry along so Save returns to the page the
// button was on (the contact page or an inquiry page).
function safeBack(value, fallback) {
  return backTo({ body: { back: value } }, fallback);
}

// The status to offer first in "Change status": the next step in the
// sequence (the lookup table's sort order). The last step, Closed, is never
// offered by itself; from the step before it the current status stays chosen.
function nextStatusCode(statuses, currentCode) {
  const position = statuses.findIndex((s) => s.code === currentCode);
  return position >= 0 && position < statuses.length - 2 ? statuses[position + 1].code : currentCode;
}

// Runs work that was claimed with a one-time token; if it fails, the token is
// given back so the person can press the button again.
async function withRelease(token, work) {
  try {
    return await work();
  } catch (err) {
    await submitOnce.release(token).catch(() => {});
    throw err;
  }
}

// A small error for next(): the app's handler shows it as a plain 400 page.
function badRequest(next, message) {
  const err = new Error(message);
  err.status = 400;
  return next(err);
}

/** One page of a list inside a page (notes, inquiries on a contact): 25 at a time. */
function pager(query, name, total) {
  const pages = Math.max(1, Math.ceil(total / NOTES_PAGE));
  const page = Math.min(validation.toId(query[name]) || 1, pages);
  return { name, page, pages, total, pageSize: NOTES_PAGE, offset: (page - 1) * NOTES_PAGE };
}

// ---------------------------------------------------------------- loaders
function loadContact(id) {
  if (!id) return null;
  return knex('contact as c')
    .join('contact_status as cs', 'cs.id', 'c.contact_status_id')
    .leftJoin('organization as o', 'o.id', 'c.organization_id')
    .leftJoin('staff_user as u', 'u.id', 'c.owner_user_id')
    .leftJoin('region as r', 'r.id', 'c.region_id')
    .where('c.id', id)
    .first('c.*', 'cs.code as status_code', 'cs.label as status_label', 'o.name as organization', 'o.website as organization_website', 'u.first_name as owner_first', 'u.last_name as owner_last', 'u.is_active as owner_active', 'r.country', 'r.state_province', 'r.is_active as region_active');
}

// Newest first; the id breaks ties so paging never repeats or skips a note.
async function contactNotes(contactId, query) {
  const total = Number((await knex('contact_note').where({ contact_id: contactId }).count('* as n').first()).n);
  const paging = pager(query || {}, 'notes_page', total);
  const rows = await knex('contact_note as n')
    .leftJoin('staff_user as u', 'u.id', 'n.author_user_id')
    .where('n.contact_id', contactId)
    .orderBy([{ column: 'n.created_at', order: 'desc' }, { column: 'n.id', order: 'desc' }])
    .limit(NOTES_PAGE)
    .offset(paging.offset)
    .select('n.*', 'u.first_name', 'u.last_name');
  return { rows, paging };
}

function otherContactsAt(contact) {
  if (!contact.organization_id) return [];
  return knex('contact').where({ organization_id: contact.organization_id }).whereNot({ id: contact.id }).whereNull('archived_at').whereNull('erased_at').orderBy(['first_name', 'last_name', 'id']).limit(50).select('id', 'first_name', 'last_name', 'email', 'job_title');
}

// The newest AI suggestion for an inquiry, with readable labels.
function loadTriage(inquiryId) {
  return knex('ai_triage as a')
    .leftJoin('inquiry_type as st', 'st.id', 'a.suggested_inquiry_type_id')
    .leftJoin('pillar as sp', 'sp.id', 'a.suggested_pillar_id')
    .leftJoin('likely_value as sv', 'sv.id', 'a.suggested_likely_value_id')
    .leftJoin('staff_user as so', 'so.id', 'a.suggested_owner_user_id')
    .leftJoin('inquiry_type as ft', 'ft.id', 'a.final_inquiry_type_id')
    .leftJoin('pillar as fp', 'fp.id', 'a.final_pillar_id')
    .leftJoin('likely_value as fv', 'fv.id', 'a.final_likely_value_id')
    .leftJoin('staff_user as fo', 'fo.id', 'a.final_owner_user_id')
    .leftJoin('staff_user as du', 'du.id', 'a.decided_by')
    .where('a.inquiry_id', inquiryId)
    .first(
      'a.*',
      'st.label as suggested_type',
      'sp.name as suggested_pillar',
      'sv.label as suggested_value',
      knex.raw("so.first_name || ' ' || so.last_name as suggested_owner"),
      'ft.label as final_type',
      'fp.name as final_pillar',
      'fv.label as final_value',
      knex.raw("fo.first_name || ' ' || fo.last_name as final_owner"),
      knex.raw("du.first_name || ' ' || du.last_name as decided_by_name")
    );
}

// Everything the inquiry page (and the triage form) needs.
async function loadInquiryPage(id, user, query = {}) {
  if (!id) return null;
  const inquiry = await knex('inquiry as i')
    .join('inquiry_type as t', 't.id', 'i.inquiry_type_id')
    .leftJoin('giving_range as g', 'g.id', 'i.giving_range_id')
    .leftJoin('likely_value as lv', 'lv.id', 'i.likely_value_id')
    .leftJoin('v_overdue_inquiry as ov', 'ov.inquiry_id', 'i.id')
    .where('i.id', id)
    .first('i.*', 't.code as type_code', 't.label as type_label', 'g.label as giving_range', 'lv.label as likely_value', 'ov.business_days_waiting');
  if (!inquiry) return null;
  const contact = await loadContact(inquiry.contact_id);
  const [pillars, support, notes, triage, draft, replies, others, additional, statuses, owners, types, allPillars, values] = await Promise.all([
    knex('inquiry_pillar as ip').join('pillar as p', 'p.id', 'ip.pillar_id').where('ip.inquiry_id', id).orderBy('p.sort_order').pluck('p.name'),
    knex('inquiry_support_type as s').join('support_type as st', 'st.id', 's.support_type_id').where('s.inquiry_id', id).orderBy('st.sort_order').pluck('st.label'),
    contactNotes(contact.id, query),
    loadTriage(id),
    knex('ai_reply_draft').where({ inquiry_id: id, status: 'draft' }).orderBy([{ column: 'created_at', order: 'desc' }, { column: 'id', order: 'desc' }]).first(),
    knex('email_message as m').leftJoin('staff_user as u', 'u.id', 'm.sent_by_user_id').where({ 'm.inquiry_id': id, 'm.email_type': 'staff_reply' }).orderBy([{ column: 'm.created_at', order: 'desc' }, { column: 'm.id', order: 'desc' }]).limit(50).select('m.*', 'u.first_name', 'u.last_name'),
    // The other inquiries from this person: the newest 25 here, all on the contact page.
    knex('inquiry as i').join('inquiry_type as t', 't.id', 'i.inquiry_type_id').where('i.contact_id', contact.id).whereNot('i.id', id).orderBy([{ column: 'i.submitted_at', order: 'desc' }, { column: 'i.id', order: 'desc' }]).limit(NOTES_PAGE).select('i.id', 'i.submitted_at', 't.label as type_label'),
    otherContactsAt(contact),
    knex('contact_status').orderBy('sort_order'),
    crm.ownerChoices(user, contact.owner_user_id),
    // Inactive types are not offered, except the one this inquiry already has (CRM-03).
    knex('inquiry_type').where((w) => w.where({ is_active: true }).orWhere('id', inquiry.inquiry_type_id)).orderBy('sort_order'),
    knex('pillar').orderBy('sort_order'),
    knex('likely_value').orderBy('sort_order'),
  ]);
  const otherCount = Number((await knex('inquiry').where({ contact_id: contact.id }).whereNot({ id }).count('* as n').first()).n);
  return { inquiry, contact, pillars, support, notes: notes.rows, notesPaging: notes.paging, triage, draft, replies, others, otherCount, additional, statuses, owners, types, allPillars, values };
}

// ---------------------------------------------------------------- inbox
router.get('/inquiries', async (req, res) => {
  const filters = crm.parseFilters(req.query, req.user);
  const [list, stats, options, tabCounts] = await Promise.all([crm.listInquiries(filters), crm.inboxStats(req.user), crm.filterOptions(), crm.inboxTabCounts(filters)]);
  show(res, 'admin/crm/inquiries', { title: 'Inquiries', section: 'inquiries', filters, params: crm.filterParams(filters), list, stats, options, tabCounts, filtersOpen: req.query.filters === 'open' });
});

// ---------------------------------------------------------------- CSV export
// A cell that starts with = + - or @ could be run as a formula when the file
// is opened in a spreadsheet, so those get a leading apostrophe. Quotes,
// commas and line breaks are escaped the standard CSV way.
//
// A phone number is the one exception (v0.4, CRM-11): "+677 12345" starts with
// a plus but is only digits, spaces, brackets and hyphens, which a
// spreadsheet cannot run as anything, so it is left as typed. Anything else
// that merely starts with + (for example "+cmd|...") is still guarded.
const PLAIN_PHONE = /^\+[0-9][0-9 ()-]*$/;
function csvCell(value, { phone = false } = {}) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text) && !(phone && PLAIN_PHONE.test(text))) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// The two choices of the Export CSV pop-up (CRM-10), read from the address.
//   scope=view  the tab, search and filters of the page the button was on
//               (from=inquiries: the inbox; from=contacts: the contact list)
//   scope=all   every contact that is not archived or erased
// Returns null for any other scope.
function readExportChoice(query, user, forceScope = null) {
  const wanted = forceScope || query.scope;
  const scope = wanted === undefined || wanted === 'view' ? 'view' : wanted === 'all' ? 'all' : null;
  if (!scope) return null;
  const from = query.from === 'contacts' ? 'contacts' : 'inquiries';
  const filters = crm.parseFilters(query, user);
  // The contact list's own tab (Active or Archived) is not an inbox tab.
  if (from === 'contacts') filters.archived = query.tab === 'archived';
  return { scope, from, filters };
}

// The search, filters and tab of a choice as address values, so the file and
// the page the button was on mean the same thing.
const viewParams = (choice) => ({ from: choice.from, tab: choice.from === 'contacts' ? (choice.filters.archived ? 'archived' : 'active') : choice.filters.tab, ...crm.filterParams(choice.filters) });

// The pop-up (and, without JavaScript, the page) that offers the two choices,
// each with its row count from the same query that writes the file.
router.get('/inquiries/export', canExport, async (req, res) => {
  const choice = readExportChoice(req.query, req.user, 'view');
  const params = viewParams(choice);
  const [viewCount, allCount] = await Promise.all([crm.countExport(choice), crm.countExport({ scope: 'all' })]);
  show(res, 'admin/crm/export', {
    title: 'Export CSV',
    section: 'inquiries',
    viewCount,
    allCount,
    viewHref: `/admin/inquiries/export.csv${qs({ scope: 'view', ...params })}`,
    allHref: `/admin/inquiries/export.csv${qs({ scope: 'all' })}`,
    // Back to the list the button was on, with its search and filters.
    back: choice.from === 'contacts' ? `/admin/contacts${qs({ tab: params.tab, q: params.q, status: params.status, owner: params.owner })}` : `/admin/inquiries${qs({ tab: params.tab, q: params.q, type: params.type, status: params.status, pillar: params.pillar, show: params.show })}`,
    from: choice.from,
  });
});

router.get('/inquiries/export.csv', canExport, async (req, res, next) => {
  const choice = readExportChoice(req.query, req.user);
  if (!choice) return badRequest(next, 'Unknown export choice');
  const rows = await crm.exportContacts(choice);
  const header = ['Name', 'Email', 'Phone', 'Organization', 'Job title', 'Country / state', 'Contact status', 'Owner', 'Pillars of interest', 'Support types', 'Newsletter opt-in', 'First inquiry date', 'Latest inquiry date', 'Number of inquiries'];
  const lines = [header.map((h) => csvCell(h)).join(',')];
  for (const c of rows) {
    // An erased contact never exports personal fields, whatever is stored.
    const erased = Boolean(c.erased_at);
    lines.push(
      [
        erased ? 'Erased' : fullName(c.first_name, c.last_name),
        erased ? '' : c.email,
        erased ? '' : c.phone,
        c.organization,
        erased ? '' : c.job_title,
        c.country ? [c.country, c.state_province].filter(Boolean).join(' / ') : '',
        c.status_label,
        c.owner_first ? fullName(c.owner_first, c.owner_last) : 'Unassigned',
        c.pillars,
        c.support_types,
        c.newsletter_opt_in_at ? 'Yes' : 'No',
        // The day as the screens show it (the display time zone), not the UTC day.
        c.first_inquiry_at ? localDay(c.first_inquiry_at) : '',
        c.latest_inquiry_at ? localDay(c.latest_inquiry_at) : '',
        c.inquiry_count,
      ]
        .map((cell, i) => csvCell(cell, { phone: i === 2 }))
        .join(',')
    );
  }
  // Who exported, which choice, with which filters, and how many rows.
  await audit.log(req, {
    action: 'export_csv',
    table: 'crm.contact',
    summary: `Exported ${rows.length} contacts to CSV (${choice.scope === 'all' ? 'all contacts' : 'this view'})`,
    changes: { choice: choice.scope, filters: choice.scope === 'all' ? null : viewParams(choice), row_count: rows.length },
  });
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="sr-c-contacts-${localDay()}.csv"`,
  });
  // The byte-order mark makes Excel read accented names correctly.
  res.send(`﻿${lines.join('\r\n')}\r\n`);
});

// ---------------------------------------------------------------- assigning (v0.5)
// Two ways to give unassigned inquiries an owner from the Inquiries list.
//   Assign      one inquiry, in a pop-up. It posts to the Change Owner route
//               (POST /contacts/:id/owner) so the email, the audit log and the
//               AI accuracy record are exactly the ones Change Owner makes.
//   Assign All  many at once: POST /inquiries/assign-all, one transaction
//               (inquiries.assignMany).
// Both are plain pages without JavaScript; the pop-up only shows the same form.

// True when the inquiry can still be given an owner: open, not spam, its contact
// not archived or erased and not owned by anybody.
const assignable = (preview) => !preview.is_spam && !preview.archived_at && !preview.erased_at && !preview.owner_user_id && crm.OPEN_STATUSES.includes(preview.status_code);

// The first few lines of the message for the preview, never the whole text.
function messageStart(text) {
  const lines = String(text || '').split(/\n/).map((l) => l.trim()).filter(Boolean).slice(0, 4).join('\n');
  return lines.length > 400 ? `${lines.slice(0, 400).trimEnd()}...` : lines;
}

// Who the Assign and Assign All pop-ups preselect (v0.6, now that nothing is
// assigned automatically): the AI's suggested owner; if there is none, the
// inquiry type's usual owner; if that is empty too, nobody. Either must still
// be someone who can own inquiries. `why` feeds the hint under the select.
function preselectOwner(row, owners) {
  const can = (id) => Boolean(id) && owners.some((o) => o.id === id);
  if (can(row.suggested)) return { id: row.suggested, why: 'ai' };
  if (can(row.usual_owner)) return { id: row.usual_owner, why: 'usual' };
  return { id: null, why: null };
}

async function renderAssign(res, preview, { back, errors = {}, selected = null }) {
  const owners = await crm.ownerChoices(res.req.user, null);
  const pre = preselectOwner(preview, owners);
  // After an error the select shows what the person chose, and the hint no longer claims a suggestion.
  const chosen = selected === null ? pre : { id: selected, why: null };
  return show(res, 'admin/crm/assign', { title: errors.owner ? errorTitle('Assign inquiry', errors) : 'Assign inquiry', section: 'inquiries', preview: { ...preview, message: messageStart(preview.message) }, owners, selected: chosen.id, why: chosen.why, back, errors });
}

router.get('/inquiries/assign-all', canEdit, async (req, res) => {
  const filters = crm.parseFilters(req.query, req.user);
  const params = crm.filterParams(filters);
  const [data, owners] = await Promise.all([crm.assignAllRows(filters), crm.ownerChoices(req.user, null)]);
  for (const r of data.rows) r.preselect = preselectOwner(r, owners).id;
  return show(res, 'admin/crm/assign-all', { title: 'Assign all', section: 'inquiries', data, owners, back: `/admin/inquiries${qs({ tab: 'unassigned', ...params })}`, chosen: null, errors: {} });
});

router.post('/inquiries/assign-all', canEdit, async (req, res, next) => {
  const back = backTo(req, '/admin/inquiries?tab=unassigned');
  // The form sends one field per row: row_<inquiry id> = the owner's id, or empty to leave it.
  const rows = [];
  for (const [key, value] of Object.entries(req.body)) {
    const match = /^row_([0-9]{1,10})$/.exec(key);
    if (!match) continue;
    const inquiryId = toId(match[1]);
    if (!inquiryId) continue;
    if (typeof value !== 'string') return badRequest(next, 'Choose each owner from the list.');
    rows.push({ inquiryId, value: value.trim() });
  }
  if (rows.length > crm.ASSIGN_ALL_MAX) return badRequest(next, `Assign All handles ${crm.ASSIGN_ALL_MAX} rows at a time.`);
  // An owner must be one of the people the form offers; anything else is refused before anything is written.
  const allowed = new Set((await inquiries.ownerCandidates()).map((o) => o.id));
  const assignments = [];
  for (const row of rows) {
    const ownerId = row.value === '' ? null : toId(row.value);
    if (row.value !== '' && !allowed.has(ownerId)) return badRequest(next, 'Choose each owner from the list. Nothing was changed.');
    assignments.push({ inquiryId: row.inquiryId, ownerId });
  }
  if (!assignments.some((a) => a.ownerId)) {
    req.flash('info', 'No owners were chosen, so nothing was changed.');
    return res.redirect(back);
  }
  const result = await inquiries.assignMany(assignments, req, { token: req.body._once, back });
  if (result.repeat) return res.redirect(result.result || back);
  const count = result.assigned.reduce((sum, a) => sum + a.inquiries.length, 0);
  const parts = [];
  parts.push(count ? `${count} ${count === 1 ? 'inquiry' : 'inquiries'} assigned.` : 'Nothing was assigned.');
  if (result.left) parts.push(`${result.left} left unassigned.`);
  if (result.skipped.length) parts.push(`Skipped because someone else already handled them: ${result.skipped.join(', ')}.`);
  if (result.emailed) parts.push(result.emailed === 1 ? 'The new owner was emailed once.' : `Each of the ${result.emailed} new owners was emailed once.`);
  req.flash(count ? 'success' : 'warning', parts.join(' '));
  return res.redirect(back);
});

router.get('/inquiries/:id/assign', canEdit, async (req, res, next) => {
  const id = toId(req.params.id);
  const preview = id ? await crm.inquiryPreview(id) : null;
  if (!preview) return next();
  const back = safeBack(req.query.back, '/admin/inquiries?tab=unassigned');
  if (!assignable(preview)) {
    req.flash('warning', `${fullName(preview.first_name, preview.last_name)} is not waiting for an owner, so nothing was changed.`);
    return res.redirect(back);
  }
  return renderAssign(res, preview, { back });
});

// ---------------------------------------------------------------- inquiry page
router.get('/inquiries/:id', async (req, res, next) => {
  const page = await loadInquiryPage(toId(req.params.id), req.user, req.query);
  if (!page) return next();
  return show(res, 'admin/crm/inquiry', { title: fullName(page.contact.first_name, page.contact.last_name) || 'Inquiry', section: 'inquiries', query: req.query, ...page });
});

// Marking spam stops the inquiry counting as waiting. Clearing the flag
// ("This is not spam") runs the follow-up that was skipped while it was
// flagged: the auto-reply, and the email to the contact's owner if they have
// one (CRM-09). Since v0.6 no owner is assigned here: the inquiry waits in
// Unassigned like any other new inquiry.
router.post('/inquiries/:id/spam', canEdit, async (req, res, next) => {
  const id = toId(req.params.id);
  const inquiry = id && (await knex('inquiry').where({ id }).first());
  if (!inquiry) return next();
  const spam = req.body.spam === '1';
  // The flag flips in one conditional statement, so two clicks at the same
  // moment run the follow-up once: only the request that really changed the
  // flag gets a row back.
  const changed = await knex('inquiry').where({ id, is_spam: !spam }).update({ is_spam: spam });
  if (changed) {
    await inquiries.recordTriageOverride(id, { is_spam: spam }, req.user.id);
    await audit.log(req, { action: 'update', table: 'crm.inquiry', recordId: id, summary: spam ? 'Marked an inquiry as spam' : 'Marked an inquiry as not spam', changes: { is_spam: [!spam, spam] } });
  }
  if (spam) {
    req.flash('success', 'Marked as spam. It no longer counts as waiting for a reply.');
    return res.redirect(`/admin/inquiries/${id}`);
  }
  if (!changed) {
    req.flash('success', 'No changes. This inquiry is not marked as spam.');
    return res.redirect(`/admin/inquiries/${id}`);
  }
  const contact = await knex('contact').where({ id: inquiry.contact_id }).first('archived_at', 'erased_at');
  if (contact.erased_at || contact.archived_at) {
    req.flash('success', 'Marked as not spam. The contact is archived or erased, so no reply or owner email was sent.');
    return res.redirect(`/admin/inquiries/${id}`);
  }
  try {
    await inquiries.afterCreate(id, { reuseTriage: true });
    req.flash('success', 'Marked as not spam. The follow-up that was skipped has now run: the auto-reply was sent. If the contact has no owner yet, assign one.');
  } catch (err) {
    console.error(`Inquiry ${id}: the follow-up after "not spam" failed: ${err.message}`);
    req.flash('error', 'Marked as not spam, but the follow-up could not finish. Reply to the sender yourself, or try again later.');
  }
  return res.redirect(`/admin/inquiries/${id}`);
});

// ---------------------------------------------------------------- AI triage
// Staff decisions are final: once somebody accepted or changed the triage,
// Accept and Retry (which would overwrite their decision, even by a direct
// post) are refused (CRM-11).
async function triageDecided(inquiryId) {
  const triage = await knex('ai_triage').where({ inquiry_id: inquiryId }).first('decision');
  return Boolean(triage && triage.decision !== 'pending');
}

router.post('/inquiries/:id/triage/retry', canEdit, async (req, res, next) => {
  const id = toId(req.params.id);
  if (!id || !(await knex('inquiry').where({ id }).first('id'))) return next();
  if (await triageDecided(id)) {
    req.flash('error', 'Staff already decided this triage, so it cannot be run again. Use Change to edit it.');
    return res.redirect(`/admin/inquiries/${id}`);
  }
  const result = await inquiries.runTriage(id, req.user.id);
  if (result) req.flash('success', 'Triage suggestion ready. Accept it or change it.');
  else req.flash('error', 'The AI service is not available right now. The inquiry is saved; try again later.');
  return res.redirect(`/admin/inquiries/${id}`);
});

router.post('/inquiries/:id/triage/accept', canEdit, async (req, res, next) => {
  const id = toId(req.params.id);
  if (!id) return next();
  if (await triageDecided(id)) {
    req.flash('error', 'Staff already decided this triage, so the suggestion cannot be accepted now. Use Change to edit it.');
    return res.redirect(`/admin/inquiries/${id}`);
  }
  if (!(await inquiries.acceptTriage(id, req))) return next();
  req.flash('success', 'Suggestion accepted.');
  return res.redirect(`/admin/inquiries/${id}`);
});

// The Change form opens in a dialog on the inquiry page; this is the same
// form at its own address, so it works without JavaScript and can show errors.
router.get('/inquiries/:id/triage', canEdit, async (req, res, next) => {
  const page = await loadInquiryPage(toId(req.params.id), req.user);
  if (!page || !page.triage) return next();
  return show(res, 'admin/crm/triage', { title: 'Change triage', section: 'inquiries', ...page, errors: {} });
});

router.post('/inquiries/:id/triage', canEdit, async (req, res, next) => {
  const page = await loadInquiryPage(toId(req.params.id), req.user);
  if (!page || !page.triage) return next();
  const values = {
    typeId: toSmallId(req.body.type),
    pillarId: toSmallId(req.body.pillar),
    likelyValueId: toSmallId(req.body.likely_value),
    isSpam: validation.isChecked(req.body.is_spam),
    ownerId: toId(req.body.owner),
  };
  const errors = {};
  if (!page.types.some((t) => t.id === values.typeId)) errors.type = 'Choose a type.';
  if (!page.allPillars.some((p) => p.id === values.pillarId)) errors.pillar = 'Choose a pillar.';
  if (!page.values.some((v) => v.id === values.likelyValueId)) errors.likely_value = 'Choose a likely value.';
  // The current owner is kept even when deactivated; only a NEW choice must be an active owner.
  const typedOwner = typeof req.body.owner === 'string' ? req.body.owner.trim() : req.body.owner ? 'x' : '';
  if (typedOwner && !page.owners.some((o) => o.id === values.ownerId)) errors.owner = 'Choose an active staff member who can edit the CRM.';
  if (Object.keys(errors).length) {
    return show(res.status(400), 'admin/crm/triage', { title: errorTitle('Change triage', errors), section: 'inquiries', ...page, errors, submitted: values });
  }
  const result = await inquiries.changeTriage(page.inquiry.id, values, req);
  req.flash('success', result.decision === 'changed' ? 'Your changes were saved and logged as an override.' : 'Saved. Your choices match the suggestion.');
  return res.redirect(`/admin/inquiries/${page.inquiry.id}`);
});

// ---------------------------------------------------------------- replies
// Nothing is ever sent automatically: the AI only fills a textarea, and a
// staff member edits it and presses Send.
//
// The reply is written on its own small page (v0.3). The inquiry page opens
// it in a pop-up; without JavaScript the "Reply" button is a link to it.
function renderReply(res, page, extra = {}) {
  const { contact } = page;
  // A refusal uses the shared error pattern (A11Y-07): summary, aria-invalid, "Error:" in the title.
  const errors = extra.replyError ? { body: extra.replyError } : {};
  return show(res.status(extra.replyError ? 400 : 200), 'admin/crm/reply-form', {
    title: errorTitle(`Reply to ${fullName(contact.first_name, contact.last_name)}`, errors),
    errors,
    section: 'inquiries',
    ...page,
    replyText: null,
    replyError: null,
    notice: null,
    confirmReplace: false,
    ...extra,
  });
}

// True when the form was sent from the pop-up (public/js/admin-modal.js).
const fromPopUp = (req) => req.get('x-modal') === '1';

// The text of the reply box, refused (not cut) when over 10,000 characters.
const replyBody = (input) => validation.text(input, { max: 10000, multiline: true, label: 'the reply' });

router.get('/inquiries/:id/reply', canEdit, async (req, res, next) => {
  const page = await loadInquiryPage(toId(req.params.id), req.user);
  if (!page) return next();
  if (page.contact.erased_at) {
    req.flash('error', 'This contact was erased, so there is nobody to reply to.');
    return res.redirect(`/admin/inquiries/${page.inquiry.id}`);
  }
  return renderReply(res, page);
});

// "Draft with AI" is a button of the reply form itself (formaction), so the
// server sees what was typed. Text that is already in the box is only replaced
// when the person confirmed: the page script asks first, and without
// JavaScript the form comes back with the text kept and a second button
// "Replace my text with an AI draft" (CRM-08).
router.post('/inquiries/:id/draft', canEdit, async (req, res, next) => {
  const page = await loadInquiryPage(toId(req.params.id), req.user);
  if (!page) return next();
  const replyPage = `/admin/inquiries/${page.inquiry.id}/reply`;
  if (page.contact.erased_at) {
    req.flash('error', 'This contact was erased, so there is nobody to reply to.');
    return res.redirect(`/admin/inquiries/${page.inquiry.id}`);
  }
  const typed = replyBody(req.body.body);
  const draftText = page.draft ? page.draft.draft_text.trim() : '';
  const hasOwnText = typed.value !== '' && typed.value !== draftText;
  if (hasOwnText && req.body.replace !== '1') {
    return renderReply(res, page, { replyText: typed.value, confirmReplace: true, notice: 'You have already typed a reply. Drafting with AI would replace it. Your text is kept below; choose Replace my text with an AI draft to go ahead.' });
  }
  // The AI gets the first name, the inquiry type, pillars and the message.
  // No email address, phone number or beneficiary information is sent.
  const result = await ai.draftReply({ firstName: page.contact.first_name, typeLabel: page.inquiry.type_label, pillars: page.pillars, message: page.inquiry.message, staffName: req.user.name }, req.user.id);
  if (!result.ok) {
    const sorry = 'The AI service is not available right now. You can write the reply yourself below.';
    // The form is sent back as it is, with what was typed, so nothing is lost.
    // 200 on purpose: nothing the person typed was wrong.
    return renderReply(res, page, { notice: sorry, replyText: typed.value || null });
  }
  await knex.transaction(async (trx) => {
    // Only one live draft per inquiry: an older one is replaced.
    await trx('ai_reply_draft').where({ inquiry_id: page.inquiry.id, status: 'draft' }).update({ status: 'discarded', resolved_by: req.user.id, resolved_at: trx.fn.now() });
    await trx('ai_reply_draft').insert({ inquiry_id: page.inquiry.id, ai_call_id: result.callId, draft_text: result.data.text });
  });
  const ready = 'Draft ready. Edit it, then send it yourself.';
  // From the pop-up: answer with the reply form again, now holding the
  // draft, so it appears in place. Otherwise the usual redirect.
  if (fromPopUp(req)) return renderReply(res, await loadInquiryPage(page.inquiry.id, req.user), { notice: ready });
  req.flash('success', ready);
  return res.redirect(replyPage);
});

router.post('/inquiries/:id/reply', canEdit, async (req, res, next) => {
  const page = await loadInquiryPage(toId(req.params.id), req.user);
  if (!page) return next();
  const { inquiry, contact } = page;
  const here = `/admin/inquiries/${inquiry.id}`;
  const draftId = toId(req.body.draft_id);
  const draft = draftId ? await knex('ai_reply_draft').where({ id: draftId, inquiry_id: inquiry.id, status: 'draft' }).first() : null;
  const typed = replyBody(req.body.body);
  const body = typed.value;
  const action = typeof req.body.action === 'string' ? req.body.action : '';

  if (action === 'discard') {
    if (draft) {
      await knex('ai_reply_draft').where({ id: draft.id }).update({ status: 'discarded', resolved_by: req.user.id, resolved_at: knex.fn.now() });
      // A draft that was never sent may be removed; the discard is still logged.
      await audit.log(req, { action: 'delete', table: 'crm.ai_reply_draft', recordId: draft.id, summary: `Discarded an AI draft reply for inquiry ${inquiry.id}` });
    }
    req.flash('success', 'Draft discarded. Nothing was sent.');
    return res.redirect(`${here}#reply`);
  }

  // A problem shows on the reply form itself (inside the pop-up when that is
  // where it was sent from), with the text the person typed kept in the box.
  const fail = (message) => renderReply(res, page, { replyText: body, replyError: message });
  // Only the Send and Save draft buttons do anything. A form posted without a
  // button (a script, an old page) used to send the email.
  if (action !== 'send' && action !== 'save') return fail('Press Send to send this reply, or Save draft to keep it.');
  if (typed.error) return fail(typed.error);
  // The empty check comes before anything else, so an empty box is never asked about or sent.
  if (!body) return fail('Write the reply before saving or sending it.');

  if (action === 'save') {
    if (!draft) return fail('There is no draft to save. Send the reply, or draft one with AI first.');
    await knex('ai_reply_draft').where({ id: draft.id }).update({ draft_text: body });
    req.flash('success', 'Draft saved. Nothing was sent.');
    return res.redirect(`${here}#reply`);
  }

  if (contact.erased_at) return fail('This contact was erased, so there is nobody to reply to.');

  // One reply per form: the same form arriving again (a double click, three
  // posts at the same moment) is answered like the first and sends nothing.
  const once = await submitOnce.claim(req.body._once);
  if (once.repeat) return res.redirect(once.result || here);

  const sent = await withRelease(req.body._once, async () => {
    // The staff member's text (Markdown) is placed inside the branded layout.
    const message = await renderEmail('staff_reply', { body });
    return email.send({ to: contact.email, ...message, contactId: contact.id, inquiryId: inquiry.id, sentByUserId: req.user.id });
  });
  if (!sent.ok) {
    // Give the token back so pressing Send again, with the same text, works.
    await submitOnce.release(req.body._once);
    return fail('The email could not be sent. Your text is still here; please try again.');
  }

  await knex.transaction(async (trx) => {
    if (draft) await trx('ai_reply_draft').where({ id: draft.id }).update({ status: 'sent', draft_text: body, email_message_id: sent.id, resolved_by: req.user.id, resolved_at: trx.fn.now() });
    // The first reply stops the 5-business-day clock.
    if (!inquiry.first_response_at) await trx('inquiry').where({ id: inquiry.id }).update({ first_response_at: trx.fn.now() });
    await trx('contact_note').insert({ contact_id: contact.id, author_user_id: req.user.id, body: `Sent a reply by email${draft ? ' (started from an AI draft)' : ''}.` });
    // A New contact who has been answered moves to Contacted.
    if (contact.status_code === 'new') {
      const contacted = await trx('contact_status').where({ code: 'contacted' }).first('id');
      await trx('contact').where({ id: contact.id }).update({ contact_status_id: contacted.id });
      await trx('contact_status_history').insert({ contact_id: contact.id, from_status_id: contact.contact_status_id, to_status_id: contacted.id, changed_by: req.user.id });
    }
    await audit.log(req, { action: 'send_email', table: 'crm.email_message', recordId: sent.id, summary: `Sent a reply to ${fullName(contact.first_name, contact.last_name)} for inquiry ${inquiry.id}`, trx });
    await submitOnce.finish(req.body._once, here, trx);
  });
  req.flash('success', `Reply sent to ${contact.email}.`);
  return res.redirect(here);
});

// ---------------------------------------------------------------- contacts: list and form
router.get('/contacts', async (req, res) => {
  const filters = crm.parseFilters(req.query, req.user);
  // The contact list has its own two tabs: Active, and Archived (which includes erased contacts).
  const tab = req.query.tab === 'archived' ? 'archived' : 'active';
  filters.archived = tab === 'archived';
  const [list, options, tabCounts] = await Promise.all([crm.listContacts(filters), crm.filterOptions(), crm.contactTabCounts(filters)]);
  show(res, 'admin/crm/contacts', { title: 'Contacts', section: 'inquiries', filters, tab, params: { ...crm.filterParams(filters), show: '', tab }, list, options, tabCounts, filtersOpen: req.query.filters === 'open' });
});

// What a contact form offers. A region or owner the contact already has but
// that is no longer a valid choice stays in the list, flagged `deactivated`,
// so the form can show it as "[name] (deactivated)" and keep it (CRM-03).
async function contactFormOptions(user, existing = null) {
  const currentRegion = existing && existing.region_id ? existing.region_id : null;
  const [statuses, owners, regions] = await Promise.all([
    knex('contact_status').orderBy('sort_order'),
    crm.ownerChoices(user, existing ? existing.owner_user_id : null),
    knex('region')
      .where((w) => w.where({ is_active: true }).orWhere('id', currentRegion || 0))
      .orderByRaw("case when country = 'United States' then 0 when country = 'Other' then 2 else 1 end, country, state_province, id"),
  ]);
  return { statuses, owners, regions: regions.map((r) => ({ ...r, deactivated: !r.is_active })) };
}

const regionLabel = (r) => (r ? [r.country, r.state_province].filter(Boolean).join(' / ') : '');

// Reads and checks the contact form. Returns { values, errors }.
async function readContactForm(body, options, existing = null) {
  const errors = {};
  const first = validation.text(body.first_name, { max: 100, required: true, label: 'the first name' });
  const last = validation.text(body.last_name, { max: 100, label: 'the last name' });
  const mail = validation.email(body.email);
  const phone = validation.text(body.phone, { max: 30, label: 'the phone number' });
  const job = validation.text(body.job_title, { max: 100, label: 'the job title' });
  const org = validation.text(body.organization, { max: 200, label: 'the organization' });
  if (first.error) errors.first_name = first.error;
  if (last.error) errors.last_name = last.error;
  if (mail.error) errors.email = mail.error;
  if (phone.error) errors.phone = phone.error;
  if (job.error) errors.job_title = job.error;
  if (org.error) errors.organization = org.error;

  const blank = (v) => v === undefined || v === null || v === '';
  const values = {
    first_name: first.value,
    last_name: last.value,
    email: mail.value,
    phone: phone.value,
    job_title: job.value,
    organization: org.value,
    region_id: blank(body.region) ? null : toSmallId(body.region),
    contact_status_id: toSmallId(body.status),
    owner_user_id: blank(body.owner) ? null : toId(body.owner),
    newsletter: validation.isChecked(body.newsletter),
    // What the box showed when the form was opened: only a change from THIS counts as the person's decision.
    newsletterChanged: typeof body.newsletter_was === 'string' ? validation.isChecked(body.newsletter_was) !== validation.isChecked(body.newsletter) : true,
  };
  if (!mail.error) {
    // One contact per email address, so repeat submitters match this record.
    const clash = await knex('contact').whereRaw('lower(email) = ?', [values.email]).modify((q) => existing && q.whereNot({ id: existing.id })).first('id');
    if (clash) errors.email = 'Another contact already has this email address.';
  }
  if (!blank(body.region) && !options.regions.some((r) => r.id === values.region_id)) errors.region = 'Choose a country or state from the list.';
  if (!options.statuses.some((s) => s.id === values.contact_status_id)) errors.status = 'Choose a status.';
  if (!blank(body.owner) && !options.owners.some((o) => o.id === values.owner_user_id)) errors.owner = 'Choose an active staff member who can edit the CRM.';
  return { values, errors };
}

// Finds or creates an organization by name (case-insensitive). Inside the
// caller's transaction, so everything uses `trx`. Two people adding the same
// new organization at the same moment: the second insert fails on the unique
// name, that is caught inside a savepoint and the one that exists is used.
async function organizationId(trx, name) {
  if (!name) return null;
  const find = () => trx('organization').whereRaw('lower(name) = ?', [name.toLowerCase()]).first('id');
  const found = await find();
  if (found) return found.id;
  try {
    return await trx.transaction(async (savepoint) => (await savepoint('organization').insert({ name }).returning('id'))[0].id);
  } catch (err) {
    if (!validation.uniqueViolation(err)) throw err;
    return (await find()).id;
  }
}

function newContactValues(query) {
  return {
    first_name: '',
    last_name: '',
    email: '',
    phone: '',
    job_title: '',
    organization: typeof query.organization === 'string' ? validation.text(query.organization, { max: 200 }).value : '',
    region_id: null,
    contact_status_id: null,
    owner_user_id: null,
    newsletter: false,
  };
}

router.get('/contacts/new', canEdit, async (req, res) => {
  const options = await contactFormOptions(req.user);
  const fresh = options.statuses.find((s) => s.code === 'new');
  show(res, 'admin/crm/contact-form', {
    title: 'Add contact',
    section: 'inquiries',
    contact: null,
    values: { ...newContactValues(req.query), contact_status_id: fresh.id },
    errors: {},
    ...options,
  });
});

router.post('/contacts', canEdit, async (req, res) => {
  const options = await contactFormOptions(req.user);
  const { values, errors } = await readContactForm(req.body, options);
  const again = (status = 400) => show(res.status(status), 'admin/crm/contact-form', { title: errorTitle('Add contact', errors), section: 'inquiries', contact: null, values, errors, ...options });
  if (Object.keys(errors).length) return again();

  let repeat = null;
  const attempt = await validation.onDuplicate(
    () =>
      knex.transaction(async (trx) => {
        // The one-time token is claimed inside the same transaction as the
        // work: a second copy of this form waits here until the first has
        // committed, then is answered with the first one's result. A failed
        // attempt rolls the claim back, so the corrected form can be sent.
        const once = await submitOnce.claim(req.body._once, trx);
        if (once.repeat) {
          repeat = once.result || '/admin/contacts';
          return null;
        }
        const [row] = await trx('contact')
          .insert({
            first_name: values.first_name,
            last_name: values.last_name,
            email: values.email,
            phone: values.phone || null,
            job_title: values.job_title || null,
            organization_id: await organizationId(trx, values.organization),
            region_id: values.region_id,
            contact_status_id: values.contact_status_id,
            newsletter_opt_in_at: values.newsletter ? trx.fn.now() : null,
            created_by: req.user.id, // added by staff, not by a web form
          })
          .returning('*');
        await trx('contact_status_history').insert({ contact_id: row.id, from_status_id: null, to_status_id: values.contact_status_id, changed_by: req.user.id });
        await audit.log(req, { action: 'create', table: 'crm.contact', recordId: row.id, summary: `Added contact ${fullName(row.first_name, row.last_name)}`, trx });
        await submitOnce.finish(req.body._once, `/admin/contacts/${row.id}`, trx);
        return row;
      }),
    ['contact_email_lower_uq']
  );
  // Two people adding the same new address at the same moment: one wins, the
  // other gets the usual message beside the field (never a 500).
  if (attempt.duplicate) {
    errors.email = 'Another contact already has this email address.';
    return again();
  }
  if (repeat) return res.redirect(repeat);
  const contact = attempt.value;
  // Assigning here (outside the transaction) emails the owner.
  if (values.owner_user_id) await inquiries.assignOwner(contact.id, values.owner_user_id, req);
  req.flash('success', 'Contact added.');
  return res.redirect(`/admin/contacts/${contact.id}`);
});

// ---------------------------------------------------------------- contact page
router.get('/contacts/:id', async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact) return next();
  const inquiryTotal = Number((await knex('inquiry').where({ contact_id: contact.id }).count('* as n').first()).n);
  const inquiryPaging = pager(req.query, 'inquiries_page', inquiryTotal);
  const [notes, allInquiries, history, emails, additional, statuses] = await Promise.all([
    contactNotes(contact.id, req.query),
    knex('inquiry as i')
      .join('inquiry_type as t', 't.id', 'i.inquiry_type_id')
      .leftJoin('v_overdue_inquiry as ov', 'ov.inquiry_id', 'i.id')
      .where('i.contact_id', contact.id)
      .orderBy([{ column: 'i.submitted_at', order: 'desc' }, { column: 'i.id', order: 'desc' }])
      .limit(NOTES_PAGE)
      .offset(inquiryPaging.offset)
      .select('i.id', 'i.submitted_at', 'i.first_response_at', 'i.is_spam', 'i.message', 't.label as type_label', 'ov.business_days_waiting'),
    knex('contact_status_history as h')
      .leftJoin('contact_status as f', 'f.id', 'h.from_status_id')
      .join('contact_status as t', 't.id', 'h.to_status_id')
      .leftJoin('staff_user as u', 'u.id', 'h.changed_by')
      .where('h.contact_id', contact.id)
      .orderBy([{ column: 'h.changed_at', order: 'desc' }, { column: 'h.id', order: 'desc' }])
      .limit(50)
      .select('h.changed_at', 'f.label as from_label', 't.label as to_label', 't.code as to_code', 'u.first_name', 'u.last_name'),
    knex('email_message').where({ contact_id: contact.id }).orderBy([{ column: 'created_at', order: 'desc' }, { column: 'id', order: 'desc' }]).limit(30).select('id', 'email_type', 'subject', 'status', 'created_at'),
    otherContactsAt(contact),
    knex('contact_status').orderBy('sort_order'),
  ]);
  return show(res, 'admin/crm/contact', { title: fullName(contact.first_name, contact.last_name) || 'Contact', section: 'inquiries', query: req.query, contact, notes: notes.rows, notesPaging: notes.paging, allInquiries, inquiryPaging, history, emails, additional, statuses });
});

// The values the edit form starts with (the saved record).
function editValues(contact) {
  return { ...contact, organization: contact.organization || '', phone: contact.phone || '', job_title: contact.job_title || '', newsletter: Boolean(contact.newsletter_opt_in_at) };
}

router.get('/contacts/:id/edit', canEdit, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact || contact.erased_at) return next();
  const options = await contactFormOptions(req.user, contact);
  return show(res, 'admin/crm/contact-form', { title: `Edit ${fullName(contact.first_name, contact.last_name)}`, section: 'inquiries', contact, values: editValues(contact), errors: {}, ...options });
});

// The fields shown beside each other when a save is stale (see stale.js).
const COMPARE_FIELDS = [
  { name: 'first_name', label: 'First name' },
  { name: 'last_name', label: 'Last name' },
  { name: 'email', label: 'Email' },
  { name: 'phone', label: 'Phone' },
  { name: 'organization', label: 'Organization' },
  { name: 'job_title', label: 'Job title' },
  { name: 'region', label: 'Country / state' },
  { name: 'status', label: 'Status' },
  { name: 'owner', label: 'Owner' },
  { name: 'newsletter', label: 'Donor newsletter' },
];

router.post('/contacts/:id', canEdit, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact || contact.erased_at) return next();
  const options = await contactFormOptions(req.user, contact);
  const { values, errors } = await readContactForm(req.body, options, contact);
  const title = `Edit ${fullName(contact.first_name, contact.last_name)}`;
  if (Object.keys(errors).length) {
    return show(res.status(400), 'admin/crm/contact-form', { title: errorTitle(title, errors), section: 'inquiries', contact, values, errors, ...options });
  }

  // The newsletter opt-in is only ever changed by the person who changed that
  // box. A form opened earlier shows an older answer; saving it must not undo
  // what somebody else did since (an unsubscribe was turned back into a new opt-in).
  const wasOptedIn = Boolean(contact.newsletter_opt_in_at);
  const optIn = values.newsletterChanged ? values.newsletter : wasOptedIn;

  // "Someone else changed this while you were editing": nothing is written.
  // The form comes back with the person's own values, the other person's saved
  // values beside them, and the new version, so saving again (after looking) works.
  const staleAnswer = (current) => {
    const ownerOf = (id) => {
      const o = options.owners.find((x) => x.id === id);
      return o ? fullName(o.first_name, o.last_name) : 'Unassigned';
    };
    const regionOf = (id) => regionLabel(options.regions.find((r) => r.id === id));
    const theirs = { first_name: current.first_name, last_name: current.last_name, email: current.email, phone: current.phone || '', organization: current.organization || '', job_title: current.job_title || '', region: regionLabel(current), status: current.status_label, owner: current.owner_first ? fullName(current.owner_first, current.owner_last) : 'Unassigned', newsletter: current.newsletter_opt_in_at ? 'Yes' : 'No' };
    const yours = { first_name: values.first_name, last_name: values.last_name, email: values.email, phone: values.phone, organization: values.organization, job_title: values.job_title, region: regionOf(values.region_id), status: (options.statuses.find((s) => s.id === values.contact_status_id) || {}).label, owner: ownerOf(values.owner_user_id), newsletter: optIn ? 'Yes' : 'No' };
    // The box the person did not touch follows the saved record, so saving again cannot change it.
    return show(res.status(409), 'admin/crm/contact-form', {
      title,
      section: 'inquiries',
      contact: current,
      values: { ...values, newsletter: optIn },
      errors: {},
      stale: stale.compare(theirs, yours, COMPARE_FIELDS),
      when: current.updated_at,
      ...options,
    });
  };
  if (stale.isStale(contact, req.body._version)) return staleAnswer(contact);

  // Nothing changed? Say so, write nothing.
  const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  const orgUnchanged = sameName(values.organization, contact.organization);
  const ownerUnchanged = (values.owner_user_id || null) === (contact.owner_user_id || null);
  const plain = { first_name: values.first_name, last_name: values.last_name, email: values.email, phone: values.phone || null, job_title: values.job_title || null, region_id: values.region_id, contact_status_id: values.contact_status_id };
  const quickChanges = audit.diff(contact, plain, Object.keys(plain));
  if (!Object.keys(quickChanges).length && orgUnchanged && ownerUnchanged && optIn === wasOptedIn) {
    req.flash('success', 'No changes.');
    return res.redirect(`/admin/contacts/${contact.id}`);
  }

  const STALE = Symbol('stale');
  let latest = null;
  const saved = await validation
    .onDuplicate(
      () =>
        knex.transaction(async (trx) => {
          // The row is locked and its version checked again, so two saves at the same
          // moment cannot both pass the check above and then overwrite each other.
          const locked = await trx('contact').where({ id: contact.id }).forUpdate().first();
          if (stale.isStale(locked, req.body._version)) return STALE;
          const update = { ...plain, organization_id: orgUnchanged ? contact.organization_id : await organizationId(trx, values.organization) };
          if (optIn && !wasOptedIn) update.newsletter_opt_in_at = trx.fn.now();
          else if (!optIn && wasOptedIn) update.newsletter_opt_in_at = null;
          const changes = audit.diff(contact, update, ['first_name', 'last_name', 'email', 'phone', 'job_title', 'organization_id', 'region_id', 'contact_status_id']);
          if (optIn !== wasOptedIn) changes.newsletter_opt_in = [wasOptedIn, optIn];
          await trx('contact').where({ id: contact.id }).update(update);
          if (update.contact_status_id !== contact.contact_status_id) {
            await trx('contact_status_history').insert({ contact_id: contact.id, from_status_id: contact.contact_status_id, to_status_id: update.contact_status_id, changed_by: req.user.id });
          }
          await audit.log(req, { action: 'update', table: 'crm.contact', recordId: contact.id, summary: `Edited contact ${fullName(values.first_name, values.last_name)}`, changes, trx });
          return true;
        }),
      ['contact_email_lower_uq']
    );
  if (saved.duplicate) {
    errors.email = 'Another contact already has this email address.';
    return show(res.status(400), 'admin/crm/contact-form', { title: errorTitle(title, errors), section: 'inquiries', contact, values, errors, ...options });
  }
  if (saved.value === STALE) {
    latest = await loadContact(contact.id);
    return staleAnswer(latest);
  }
  if (!ownerUnchanged) await inquiries.assignOwner(contact.id, values.owner_user_id, req);
  req.flash('success', 'Changes saved.');
  return res.redirect(`/admin/contacts/${contact.id}`);
});

// ---------------------------------------------------------------- contact: status, owner, notes
// Each of these three has a small form page of its own (v0.3). The contact
// and inquiry pages open it in a pop-up; without JavaScript the button is a
// plain link to it. A mistake re-shows the same form with status 400, which
// is what lets the pop-up show the message inside itself. Each carries a
// one-time token, so a double click or a repeat does the work once.
router.get('/contacts/:id/status', canEdit, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact) return next();
  const statuses = await knex('contact_status').orderBy('sort_order');
  return show(res, 'admin/crm/status-form', { title: 'Change status', section: 'inquiries', contact, statuses, selected: nextStatusCode(statuses, contact.status_code), back: safeBack(req.query.back, `/admin/contacts/${contact.id}`), errors: {} });
});

router.post('/contacts/:id/status', canEdit, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  // An erased contact is read-only (SEC-05): treated as not found for changes.
  if (!contact || contact.erased_at) return next();
  const back = backTo(req, `/admin/contacts/${contact.id}`);
  const code = validation.text(req.body.status, { max: 30 });
  const target = code.error ? null : await knex('contact_status').where({ code: code.value }).first();
  if (!target) {
    const statuses = await knex('contact_status').orderBy('sort_order');
    return show(res.status(400), 'admin/crm/status-form', { title: errorTitle('Change status', { status: 1 }), section: 'inquiries', contact, statuses, selected: contact.status_code, back, errors: { status: 'Choose a status from the list.' } });
  }
  if (target.id === contact.contact_status_id) {
    req.flash('success', 'No changes. The status is already ' + target.label + '.');
    return res.redirect(back);
  }
  const once = await submitOnce.claim(req.body._once);
  if (once.repeat) return res.redirect(once.result || back);
  await withRelease(req.body._once, () => knex.transaction(async (trx) => {
    await trx('contact').where({ id: contact.id }).update({ contact_status_id: target.id });
    // Every status change is kept, which powers the timeline.
    await trx('contact_status_history').insert({ contact_id: contact.id, from_status_id: contact.contact_status_id, to_status_id: target.id, changed_by: req.user.id });
    await audit.log(req, { action: 'update', table: 'crm.contact', recordId: contact.id, summary: `Moved ${fullName(contact.first_name, contact.last_name)} from ${contact.status_label} to ${target.label}`, changes: { status: [contact.status_label, target.label] }, trx });
    await submitOnce.finish(req.body._once, back, trx);
  }));
  req.flash('success', `Status is now ${target.label}.`);
  return res.redirect(back);
});

router.get('/contacts/:id/owner', canEdit, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact || contact.erased_at) return next();
  // Opened from an inquiry page, the link names that inquiry, so the change
  // can be compared with the owner the AI suggested for it.
  const inquiryId = toId(req.query.inquiry);
  const inquiry = inquiryId ? await knex('inquiry').where({ id: inquiryId, contact_id: contact.id }).first('id') : null;
  return show(res, 'admin/crm/owner-form', { title: 'Change owner', section: 'inquiries', contact, owners: await crm.ownerChoices(req.user, contact.owner_user_id), selected: contact.owner_user_id, back: safeBack(req.query.back, `/admin/contacts/${contact.id}`), inquiryId: inquiry ? inquiry.id : null, errors: {} });
});

router.post('/contacts/:id/owner', canEdit, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  // An erased contact is read-only (SEC-05): treated as not found for changes.
  if (!contact || contact.erased_at) return next();
  const back = backTo(req, `/admin/contacts/${contact.id}`);
  const typed = typeof req.body.owner === 'string' ? req.body.owner.trim() : req.body.owner ? 'x' : '';
  const ownerId = toId(typed);
  // Owners must be active staff who can edit the CRM. Anything typed that is
  // not empty and not a listed person is refused (not silently "Unassigned").
  // The contact's CURRENT owner is listed even when deactivated, so saving
  // with that person still chosen keeps them.
  const owners = await crm.ownerChoices(req.user, contact.owner_user_id);
  // v0.5: the Assign pop-up (views/admin/crm/assign.ejs) posts here with form=assign. Same
  // code below, but it must pick somebody, shows its own form again on a problem, and
  // never takes over a contact that somebody else assigned since the list was drawn.
  if (req.body.form === 'assign') {
    const preview = await crm.inquiryPreview(toId(req.body.inquiry_id));
    if (!preview || preview.contact_id !== contact.id) return next();
    if (contact.owner_user_id) {
      req.flash('warning', `${fullName(contact.first_name, contact.last_name)} already has an owner (${fullName(contact.owner_first, contact.owner_last)}), so nothing was changed.`);
      return res.redirect(back);
    }
    const problem = !typed ? 'Choose who should own this inquiry.' : !owners.some((o) => o.id === ownerId) ? 'Choose an active staff member who can edit the CRM.' : null;
    if (problem) return renderAssign(res.status(400), preview, { back, errors: { owner: problem }, selected: ownerId || '' });
  }
  if (typed && !owners.some((o) => o.id === ownerId)) {
    return show(res.status(400), 'admin/crm/owner-form', { title: errorTitle('Change owner', { owner: 1 }), section: 'inquiries', contact, owners, selected: contact.owner_user_id, back, inquiryId: toId(req.body.inquiry_id), errors: { owner: 'Choose an active staff member who can edit the CRM.' } });
  }
  if ((ownerId || null) === (contact.owner_user_id || null)) {
    req.flash('success', 'No changes. The owner is the same.');
    return res.redirect(back);
  }

  const once = await submitOnce.claim(req.body._once);
  if (once.repeat) return res.redirect(once.result || back);
  const inquiryId = toId(req.body.inquiry_id);
  const inquiry = inquiryId ? await knex('inquiry').where({ id: inquiryId, contact_id: contact.id }).first('id') : null;
  await withRelease(req.body._once, async () => {
    // assignOwner updates the contact, writes the audit log and emails the new owner.
    await inquiries.assignOwner(contact.id, ownerId, req, { inquiryId: inquiry ? inquiry.id : null });
    // Moving away from the owner the AI suggested counts as an override.
    if (inquiry) await inquiries.recordTriageOverride(inquiry.id, { owner_user_id: ownerId }, req.user.id);
    await submitOnce.finish(req.body._once, back);
  });
  const owner = owners.find((o) => o.id === ownerId);
  req.flash('success', owner ? `Assigned to ${fullName(owner.first_name, owner.last_name)}. They were emailed.` : 'Owner removed. This contact is now unassigned.');
  return res.redirect(back);
});

router.get('/contacts/:id/notes/new', canEdit, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact) return next();
  return show(res, 'admin/crm/note-form', { title: 'Add note', section: 'inquiries', contact, back: safeBack(req.query.back, `/admin/contacts/${contact.id}`), body: '', errors: {} });
});

router.post('/contacts/:id/notes', canEdit, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  // An erased contact is read-only (SEC-05): treated as not found for changes.
  if (!contact || contact.erased_at) return next();
  const back = backTo(req, `/admin/contacts/${contact.id}`);
  const note = validation.text(req.body.body, { max: 5000, required: true, multiline: true, label: 'the note' });
  if (note.error) {
    return show(res.status(400), 'admin/crm/note-form', { title: errorTitle('Add note', { body: 1 }), section: 'inquiries', contact, back, body: note.value, errors: { body: note.error === 'Enter the note.' ? 'Write the note before saving it.' : note.error } });
  }
  const once = await submitOnce.claim(req.body._once);
  if (once.repeat) return res.redirect(`${once.result || back}#notes`);
  await withRelease(req.body._once, async () => {
    const [added] = await knex('contact_note').insert({ contact_id: contact.id, author_user_id: req.user.id, body: note.value }).returning('id');
    await audit.log(req, { action: 'create', table: 'crm.contact_note', recordId: added.id, summary: `Added a note on ${fullName(contact.first_name, contact.last_name)}` });
    await submitOnce.finish(req.body._once, back);
  });
  req.flash('success', 'Note added.');
  return res.redirect(`${back}#notes`);
});

// Notes are one of the few things that can really be deleted: by the note's
// author or an admin. The deleted text is kept in the audit log. A System
// note (no author: "Auto-reply sent", "Owner was notified") is part of the
// record of what the app did and cannot be deleted by anyone (v0.4, CRM-11).
router.post('/contacts/:id/notes/:noteId/delete', canEdit, async (req, res, next) => {
  const contactId = toId(req.params.id);
  const noteId = toId(req.params.noteId);
  const note = contactId && noteId && (await knex('contact_note').where({ id: noteId, contact_id: contactId }).first());
  if (!note) return next();
  const back = backTo(req, `/admin/contacts/${contactId}`);
  if (note.author_user_id === null) {
    req.flash('error', 'System notes record what the app did and cannot be deleted.');
    return res.redirect(`${back}#notes`);
  }
  if (note.author_user_id !== req.user.id && !req.user.isAdmin) {
    req.flash('error', 'Only the person who wrote a note, or an admin, can delete it.');
    return res.redirect(`${back}#notes`);
  }
  await knex('contact_note').where({ id: note.id }).del();
  await audit.log(req, { action: 'delete', table: 'crm.contact_note', recordId: note.id, summary: 'Deleted a contact note', changes: { body: [note.body, null] } });
  req.flash('success', 'Note deleted.');
  return res.redirect(`${back}#notes`);
});

// ---------------------------------------------------------------- contact: archive, restore, erase
router.post('/contacts/:id/archive', canEdit, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact) return next();
  if (!contact.archived_at) {
    await knex('contact').where({ id: contact.id }).update({ archived_at: knex.fn.now(), archived_by: req.user.id });
    await audit.log(req, { action: 'archive', table: 'crm.contact', recordId: contact.id, summary: `Archived contact ${fullName(contact.first_name, contact.last_name)}` });
  }
  req.flash('success', 'Contact archived. It is hidden from lists and exports but keeps its history. An admin can restore it.');
  return res.redirect(`/admin/contacts/${contact.id}`);
});

router.post('/contacts/:id/restore', requireAdmin, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact) return next();
  if (contact.archived_at) {
    await knex('contact').where({ id: contact.id }).update({ archived_at: null, archived_by: null });
    await audit.log(req, { action: 'restore', table: 'crm.contact', recordId: contact.id, summary: `Restored contact ${fullName(contact.first_name, contact.last_name)}` });
  }
  req.flash('success', 'Contact restored.');
  return res.redirect(`/admin/contacts/${contact.id}`);
});

// Privacy erase: personal details are replaced with "Erased" and the rows are
// kept, so counts and reports stay correct. This cannot be undone.
// (v0.4 SEC-05 rewrites this route; it is not part of the CRM area's changes.)
router.post('/contacts/:id/erase', requireAdmin, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact) return next();
  if (contact.erased_at) return res.redirect(`/admin/contacts/${contact.id}`);
  if (req.body.confirm !== 'ERASE') {
    req.flash('error', 'To erase this contact, type ERASE in the box.');
    return res.redirect(`/admin/contacts/${contact.id}#erase`);
  }
  // What "erase" means (v0.4, SEC-05). The person's details are removed from
  // every place the app stores them, not only from the contact row:
  //   - the contact itself, its inquiries, staff notes, AI drafts, email text;
  //   - email SUBJECTS and system notes, which name the person
  //     ("An inquiry was assigned to you: <name>");
  //   - the audit log's summaries and stored old/new values about them. This
  //     is the one deliberate exception to "the audit log is never edited":
  //     the database only allows it inside a transaction marked as an erase,
  //     and one new entry records how many earlier entries were rewritten;
  //   - university applications tied to the contact (the application and its
  //     scores stay, so counts and funding history stay right);
  //   - the link to their organization and their country/state.
  // The contact is then closed and read-only.
  const applications = await knex('application').where({ contact_id: contact.id }).select('id', 'team_name', 'university');
  const organization = contact.organization_id ? await knex('organization').where({ id: contact.organization_id }).first('id', 'name', 'archived_at') : null;
  const placeholder = `erased-${contact.id}@erased.invalid`;

  // Every spelling of the person that free text may hold, longest first, each
  // replaced with a neutral phrase. Single names are matched as whole words.
  const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const first = String(contact.first_name || '').trim();
  const last = String(contact.last_name || '').trim();
  const phrases = [
    [`${first} ${last}`.trim(), 'Erased contact'],
    [last && first ? `${last}, ${first}` : '', 'Erased contact'],
    [contact.email, 'erased'],
    [contact.phone || '', 'erased'],
    ...applications.map((app) => [app.team_name, 'Erased']),
    [last.length >= 3 ? last : '', 'Erased contact'],
    [first.length >= 3 ? first : '', 'Erased contact'],
  ].filter(([text]) => text && text.length >= 3);
  const scrub = (text) => {
    if (text === null || text === undefined) return text;
    let out = String(text);
    for (const [phrase, replacement] of phrases) {
      const wordy = /^[\p{L}\p{N}]/u.test(phrase) && /[\p{L}\p{N}]$/u.test(phrase);
      out = out.replace(new RegExp(wordy ? `(?<![\\p{L}\\p{N}])${escapeRe(phrase)}(?![\\p{L}\\p{N}])` : escapeRe(phrase), 'giu'), replacement);
    }
    // Two neighbouring replacements read as one.
    return out.replace(/Erased contact(\s+Erased contact)+/g, 'Erased contact');
  };

  let rewritten = 0;
  await knex.transaction(async (trx) => {
    const closed = await trx('contact_status').where({ code: 'closed' }).first('id');
    await trx('contact').where({ id: contact.id }).update({
      first_name: 'Erased',
      last_name: 'contact',
      // Email must stay unique, so each erased contact gets its own placeholder.
      email: placeholder,
      phone: null,
      job_title: null,
      newsletter_opt_in_at: null,
      owner_user_id: null,
      organization_id: null,
      region_id: null,
      // Closed, so its inquiries never count as open or overdue again.
      contact_status_id: closed.id,
      erased_at: trx.fn.now(),
    });
    await trx('inquiry').where({ contact_id: contact.id }).update({ message: 'Erased', academic_program: null, submitted_name: null });
    // Notes, unsent drafts and stored email text can also hold personal details.
    // Staff notes are replaced whole; system notes keep their meaning with the name removed.
    await trx('contact_note').where({ contact_id: contact.id }).whereNotNull('author_user_id').update({ body: 'Erased' });
    for (const note of await trx('contact_note').where({ contact_id: contact.id }).whereNull('author_user_id').select('id', 'body')) {
      const body = scrub(note.body);
      if (body !== note.body) await trx('contact_note').where({ id: note.id }).update({ body });
    }
    await trx('ai_reply_draft').whereIn('inquiry_id', trx('inquiry').where({ contact_id: contact.id }).select('id')).update({ draft_text: 'Erased' });
    for (const mail of await trx('email_message').where({ contact_id: contact.id }).select('id', 'subject')) {
      await trx('email_message').where({ id: mail.id }).update({ to_email: placeholder, body: 'Erased', subject: scrub(mail.subject).slice(0, 200) });
    }
    // Emails about this person sent to someone else (the owner's notice) are
    // not tied to the contact by id in older rows, so they are found by text.
    // v0.5: one "Assign All" email lists several contacts and is filed under
    // the first of them, so the BODY of other emails is searched too, and
    // only the name is taken out of it (the rest is about other people).
    const fullNameLike = `%${`${first} ${last}`.trim().replace(/[%_\\]/g, '\\$&')}%`;
    for (const mail of await trx('email_message').whereRaw('(subject ilike ? or body ilike ?)', [fullNameLike, fullNameLike]).select('id', 'subject', 'body')) {
      const subject = scrub(mail.subject);
      const body = scrub(mail.body);
      if (subject !== mail.subject || body !== mail.body) await trx('email_message').where({ id: mail.id }).update({ subject: subject.slice(0, 200), body });
    }
    // University applications: kept with their scores, without the team's words.
    // The team name stays unique per problem, so it carries the application number.
    for (const app of applications) {
      await trx('application').where({ id: app.id }).update({ team_name: `Erased (${app.id})`, university: 'Erased', proposal: 'Erased' });
    }

    // The audit log. Entries about this contact's own records, and any entry
    // whose text names the person, have the name, email and phone removed.
    const inquiryIds = (await trx('inquiry').where({ contact_id: contact.id }).select('id')).map((r) => String(r.id));
    const noteIds = (await trx('contact_note').where({ contact_id: contact.id }).select('id')).map((r) => String(r.id));
    const appIds = applications.map((app) => String(app.id));
    const like = (text) => `%${String(text).replace(/[%_\\]/g, '\\$&')}%`;
    const entries = await trx('audit_log')
      .where((w) => {
        w.where((x) => x.where({ schema_name: 'crm', table_name: 'contact', record_id: String(contact.id) }));
        if (inquiryIds.length) w.orWhere((x) => x.where({ schema_name: 'crm' }).whereIn('table_name', ['inquiry', 'ai_triage']).whereIn('record_id', inquiryIds));
        if (noteIds.length) w.orWhere((x) => x.where({ schema_name: 'crm', table_name: 'contact_note' }).whereIn('record_id', noteIds));
        if (appIds.length) w.orWhere((x) => x.where({ schema_name: 'uni', table_name: 'application' }).whereIn('record_id', appIds));
        for (const [phrase] of phrases.filter(([text]) => text.length >= 5)) {
          w.orWhereRaw('summary ilike ?', [like(phrase)]).orWhereRaw('changes::text ilike ?', [like(phrase)]);
        }
      })
      .select('id', 'summary', 'changes', 'table_name');
    // The mark that lets this one transaction update the log (see migration 20261204000800).
    await trx.raw(`select set_config('srandc.audit_rewrite', 'erase', true)`);
    for (const entry of entries) {
      const summary = scrub(entry.summary);
      // Stored old and new values: a deleted note's text is dropped whole; other values have the name removed.
      let changes = entry.changes;
      if (changes !== null && changes !== undefined) {
        changes = entry.table_name === 'contact_note' ? { erased: [null, 'Erased'] } : JSON.parse(scrub(JSON.stringify(changes)));
      }
      const before = JSON.stringify([entry.summary, entry.changes]);
      if (before !== JSON.stringify([summary, changes])) {
        await trx('audit_log').where({ id: entry.id }).update({ summary, changes: changes === null || changes === undefined ? null : JSON.stringify(changes) });
        rewritten += 1;
      }
    }
    await trx.raw(`select set_config('srandc.audit_rewrite', '', true)`);
    // The log records that an erase happened and how much it rewrote, not what was erased.
    await audit.log(req, { action: 'erase', table: 'crm.contact', recordId: contact.id, summary: `Erased the personal details of contact ${contact.id}; rewrote ${rewritten} earlier log ${rewritten === 1 ? 'entry' : 'entries'}`, trx });
  });

  // The organization is not personal data, so it stays. If this was its last
  // contact, the next page offers to archive it.
  if (organization && !organization.archived_at) {
    const others = await knex('contact').where({ organization_id: organization.id }).whereNull('erased_at').count('* as n').first();
    if (Number(others.n) === 0) req.session.organizationOffer = { id: organization.id, name: organization.name, contactId: contact.id };
  }
  req.flash('success', 'Personal details erased. The record is kept so counts stay correct.');
  return res.redirect(`/admin/contacts/${contact.id}`);
});

module.exports = router;
