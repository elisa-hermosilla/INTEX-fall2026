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

const express = require('express');
const knex = require('../../db/knex');
const ai = require('../../ai');
const email = require('../../email');
const { render: renderEmail } = require('../../email/render');
const audit = require('../../services/audit');
const inquiries = require('../../services/inquiries');
const crm = require('../../db/queries/crm');
const { requirePermission, requireAdmin } = require('../../middleware/auth');

const router = express.Router();
const canEdit = requirePermission('can_edit_crm');
const canExport = requirePermission('can_export');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const toId = (v) => (/^\d+$/.test(String(v || '')) ? Number(v) : null);
const clean = (v, max) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);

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

// ---------------------------------------------------------------- loaders
function loadContact(id) {
  if (!id) return null;
  return knex('contact as c')
    .join('contact_status as cs', 'cs.id', 'c.contact_status_id')
    .leftJoin('organization as o', 'o.id', 'c.organization_id')
    .leftJoin('staff_user as u', 'u.id', 'c.owner_user_id')
    .leftJoin('region as r', 'r.id', 'c.region_id')
    .where('c.id', id)
    .first('c.*', 'cs.code as status_code', 'cs.label as status_label', 'o.name as organization', 'o.website as organization_website', 'u.first_name as owner_first', 'u.last_name as owner_last', 'r.country', 'r.state_province');
}

function contactNotes(contactId) {
  return knex('contact_note as n').leftJoin('staff_user as u', 'u.id', 'n.author_user_id').where('n.contact_id', contactId).orderBy('n.created_at', 'desc').select('n.*', 'u.first_name', 'u.last_name');
}

function otherContactsAt(contact) {
  if (!contact.organization_id) return [];
  return knex('contact').where({ organization_id: contact.organization_id }).whereNot({ id: contact.id }).whereNull('archived_at').whereNull('erased_at').orderBy(['first_name', 'last_name']).select('id', 'first_name', 'last_name', 'email', 'job_title');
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
async function loadInquiryPage(id) {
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
    contactNotes(contact.id),
    loadTriage(id),
    knex('ai_reply_draft').where({ inquiry_id: id, status: 'draft' }).orderBy('created_at', 'desc').first(),
    knex('email_message as m').leftJoin('staff_user as u', 'u.id', 'm.sent_by_user_id').where({ 'm.inquiry_id': id, 'm.email_type': 'staff_reply' }).orderBy('m.created_at', 'desc').select('m.*', 'u.first_name', 'u.last_name'),
    knex('inquiry as i').join('inquiry_type as t', 't.id', 'i.inquiry_type_id').where('i.contact_id', contact.id).whereNot('i.id', id).orderBy('i.submitted_at', 'desc').select('i.id', 'i.submitted_at', 't.label as type_label'),
    otherContactsAt(contact),
    knex('contact_status').orderBy('sort_order'),
    inquiries.ownerCandidates(),
    knex('inquiry_type').where({ is_active: true }).orderBy('sort_order'),
    knex('pillar').orderBy('sort_order'),
    knex('likely_value').orderBy('sort_order'),
  ]);
  return { inquiry, contact, pillars, support, notes, triage, draft, replies, others, additional, statuses, owners, types, allPillars, values };
}

// ---------------------------------------------------------------- inbox
router.get('/inquiries', async (req, res) => {
  const filters = crm.parseFilters(req.query, req.user);
  const [list, stats, options, tabCounts] = await Promise.all([crm.listInquiries(filters), crm.inboxStats(), crm.filterOptions(), crm.inboxTabCounts(filters)]);
  res.render('admin/crm/inquiries', { title: 'Inquiries', section: 'inquiries', filters, params: crm.filterParams(filters), list, stats, options, tabCounts, filtersOpen: req.query.filters === 'open' });
});

// ---------------------------------------------------------------- CSV export
// A cell that starts with = + - or @ could be run as a formula when the file
// is opened in a spreadsheet, so those get a leading apostrophe. Quotes,
// commas and line breaks are escaped the standard CSV way.
function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const isoDay = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

router.get('/inquiries/export.csv', canExport, async (req, res) => {
  const filters = crm.parseFilters(req.query, req.user);
  const rows = await crm.exportContacts(filters);
  const header = ['Name', 'Email', 'Phone', 'Organization', 'Job title', 'Country / state', 'Contact status', 'Owner', 'Pillars of interest', 'Support types', 'Newsletter opt-in', 'First inquiry date', 'Latest inquiry date', 'Number of inquiries'];
  const lines = [header.map(csvCell).join(',')];
  for (const c of rows) {
    // An erased contact never exports personal fields, whatever is stored.
    const erased = Boolean(c.erased_at);
    lines.push(
      [
        erased ? 'Erased' : `${c.first_name} ${c.last_name}`.replace(/ -$/, ''),
        erased ? '' : c.email,
        erased ? '' : c.phone,
        c.organization,
        erased ? '' : c.job_title,
        c.country ? [c.country, c.state_province].filter(Boolean).join(' / ') : '',
        c.status_label,
        c.owner_first ? `${c.owner_first} ${c.owner_last}` : 'Unassigned',
        c.pillars,
        c.support_types,
        c.newsletter_opt_in_at ? 'Yes' : 'No',
        isoDay(c.first_inquiry_at),
        isoDay(c.latest_inquiry_at),
        c.inquiry_count,
      ]
        .map(csvCell)
        .join(',')
    );
  }
  // Who exported, with which filters, and how many rows.
  await audit.log(req, { action: 'export_csv', table: 'crm.contact', summary: `Exported ${rows.length} contacts to CSV`, changes: { filters: crm.filterParams(filters), row_count: rows.length } });
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="srca-contacts-${new Date().toISOString().slice(0, 10)}.csv"`,
  });
  // The byte-order mark makes Excel read accented names correctly.
  res.send(`﻿${lines.join('\r\n')}\r\n`);
});

// ---------------------------------------------------------------- inquiry page
router.get('/inquiries/:id', async (req, res, next) => {
  const page = await loadInquiryPage(toId(req.params.id));
  if (!page) return next();
  const name = `${page.contact.first_name} ${page.contact.last_name}`.replace(/ -$/, '');
  return res.render('admin/crm/inquiry', { title: name, section: 'inquiries', ...page });
});

router.post('/inquiries/:id/spam', canEdit, async (req, res, next) => {
  const id = toId(req.params.id);
  const inquiry = id && (await knex('inquiry').where({ id }).first());
  if (!inquiry) return next();
  const spam = req.body.spam === '1';
  if (inquiry.is_spam !== spam) {
    await knex('inquiry').where({ id }).update({ is_spam: spam });
    await inquiries.recordTriageOverride(id, { is_spam: spam }, req.user.id);
    await audit.log(req, { action: 'update', table: 'crm.inquiry', recordId: id, summary: spam ? 'Marked an inquiry as spam' : 'Marked an inquiry as not spam', changes: { is_spam: [inquiry.is_spam, spam] } });
  }
  req.flash('success', spam ? 'Marked as spam. It no longer counts as waiting for a reply.' : 'Marked as not spam.');
  return res.redirect(`/admin/inquiries/${id}`);
});

// ---------------------------------------------------------------- AI triage
router.post('/inquiries/:id/triage/retry', canEdit, async (req, res, next) => {
  const id = toId(req.params.id);
  if (!id || !(await knex('inquiry').where({ id }).first('id'))) return next();
  const result = await inquiries.runTriage(id, req.user.id);
  if (result) req.flash('success', 'Triage suggestion ready. Accept it or change it.');
  else req.flash('error', 'The AI service is not available right now. The inquiry is saved; try again later.');
  return res.redirect(`/admin/inquiries/${id}`);
});

router.post('/inquiries/:id/triage/accept', canEdit, async (req, res, next) => {
  const id = toId(req.params.id);
  if (!id || !(await inquiries.acceptTriage(id, req))) return next();
  req.flash('success', 'Suggestion accepted.');
  return res.redirect(`/admin/inquiries/${id}`);
});

// The Change form opens in a dialog on the inquiry page; this is the same
// form at its own address, so it works without JavaScript and can show errors.
router.get('/inquiries/:id/triage', canEdit, async (req, res, next) => {
  const page = await loadInquiryPage(toId(req.params.id));
  if (!page || !page.triage) return next();
  return res.render('admin/crm/triage', { title: 'Change triage', section: 'inquiries', ...page, errors: {} });
});

router.post('/inquiries/:id/triage', canEdit, async (req, res, next) => {
  const page = await loadInquiryPage(toId(req.params.id));
  if (!page || !page.triage) return next();
  const values = {
    typeId: toId(req.body.type),
    pillarId: toId(req.body.pillar),
    likelyValueId: toId(req.body.likely_value),
    isSpam: req.body.is_spam === '1',
    ownerId: toId(req.body.owner),
  };
  const errors = {};
  if (!page.types.some((t) => t.id === values.typeId)) errors.type = 'Choose a type.';
  if (!page.allPillars.some((p) => p.id === values.pillarId)) errors.pillar = 'Choose a pillar.';
  if (!page.values.some((v) => v.id === values.likelyValueId)) errors.likely_value = 'Choose a likely value.';
  if (values.ownerId && !page.owners.some((o) => o.id === values.ownerId)) errors.owner = 'Choose an active staff member who can edit the CRM.';
  if (Object.keys(errors).length) {
    return res.status(400).render('admin/crm/triage', { title: 'Change triage', section: 'inquiries', ...page, errors, submitted: values });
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
  return res.status(extra.replyError ? 400 : 200).render('admin/crm/reply-form', {
    title: `Reply to ${contact.first_name} ${contact.last_name}`.replace(/ -$/, ''),
    section: 'inquiries',
    ...page,
    replyText: null,
    replyError: null,
    notice: null,
    ...extra,
  });
}

// True when the form was sent from the pop-up (public/js/admin-modal.js).
const fromPopUp = (req) => req.get('x-modal') === '1';

router.get('/inquiries/:id/reply', canEdit, async (req, res, next) => {
  const page = await loadInquiryPage(toId(req.params.id));
  if (!page) return next();
  if (page.contact.erased_at) {
    req.flash('error', 'This contact was erased, so there is nobody to reply to.');
    return res.redirect(`/admin/inquiries/${page.inquiry.id}`);
  }
  return renderReply(res, page);
});

router.post('/inquiries/:id/draft', canEdit, async (req, res, next) => {
  const page = await loadInquiryPage(toId(req.params.id));
  if (!page) return next();
  const replyPage = `/admin/inquiries/${page.inquiry.id}/reply`;
  if (page.contact.erased_at) {
    req.flash('error', 'This contact was erased, so there is nobody to reply to.');
    return res.redirect(`/admin/inquiries/${page.inquiry.id}`);
  }
  // The AI gets the first name, the inquiry type, pillars and the message.
  // No email address, phone number or beneficiary information is sent.
  const result = await ai.draftReply({ firstName: page.contact.first_name, typeLabel: page.inquiry.type_label, pillars: page.pillars, message: page.inquiry.message, staffName: req.user.name }, req.user.id);
  if (!result.ok) {
    const sorry = 'The AI service is not available right now. You can write the reply yourself below.';
    // In the pop-up the form is sent back as it is, so the pop-up stays open.
    // 200 on purpose: nothing the person typed was wrong.
    if (fromPopUp(req)) return renderReply(res, page, { notice: sorry });
    req.flash('error', sorry);
    return res.redirect(replyPage);
  }
  await knex.transaction(async (trx) => {
    // Only one live draft per inquiry: an older one is replaced.
    await trx('ai_reply_draft').where({ inquiry_id: page.inquiry.id, status: 'draft' }).update({ status: 'discarded', resolved_by: req.user.id, resolved_at: trx.fn.now() });
    await trx('ai_reply_draft').insert({ inquiry_id: page.inquiry.id, ai_call_id: result.callId, draft_text: result.data.text });
  });
  const ready = 'Draft ready. Edit it, then send it yourself.';
  // From the pop-up: answer with the reply form again, now holding the
  // draft, so it appears in place. Otherwise the usual redirect.
  if (fromPopUp(req)) return renderReply(res, await loadInquiryPage(page.inquiry.id), { notice: ready });
  req.flash('success', ready);
  return res.redirect(replyPage);
});

router.post('/inquiries/:id/reply', canEdit, async (req, res, next) => {
  const page = await loadInquiryPage(toId(req.params.id));
  if (!page) return next();
  const { inquiry, contact } = page;
  const here = `/admin/inquiries/${inquiry.id}`;
  const draftId = toId(req.body.draft_id);
  const draft = draftId ? await knex('ai_reply_draft').where({ id: draftId, inquiry_id: inquiry.id, status: 'draft' }).first() : null;
  const body = String(req.body.body || '').trim().slice(0, 10000);
  const action = req.body.action;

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
  if (!body) return fail('Write the reply before saving or sending it.');

  if (action === 'save') {
    if (!draft) return fail('There is no draft to save. Send the reply, or draft one with AI first.');
    await knex('ai_reply_draft').where({ id: draft.id }).update({ draft_text: body });
    req.flash('success', 'Draft saved. Nothing was sent.');
    return res.redirect(`${here}#reply`);
  }

  if (contact.erased_at) return fail('This contact was erased, so there is nobody to reply to.');
  // The staff member's text (Markdown) is placed inside the branded layout.
  const message = await renderEmail('staff_reply', { body });
  const sent = await email.send({ to: contact.email, ...message, contactId: contact.id, inquiryId: inquiry.id, sentByUserId: req.user.id });
  if (!sent.ok) return fail('The email could not be sent. Your text is still here; please try again.');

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
    await audit.log(req, { action: 'send_email', table: 'crm.email_message', recordId: sent.id, summary: `Sent a reply to ${contact.first_name} ${contact.last_name} for inquiry ${inquiry.id}`, trx });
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
  res.render('admin/crm/contacts', { title: 'Contacts', section: 'inquiries', filters, tab, params: { ...crm.filterParams(filters), show: '', tab }, list, options, tabCounts, filtersOpen: req.query.filters === 'open' });
});

async function contactFormOptions() {
  const [statuses, owners, regions] = await Promise.all([
    knex('contact_status').orderBy('sort_order'),
    inquiries.ownerCandidates(),
    knex('region').where({ is_active: true }).orderByRaw("case when country = 'United States' then 0 when country = 'Other' then 2 else 1 end, country, state_province"),
  ]);
  return { statuses, owners, regions };
}

// Reads and checks the contact form. Returns { values, errors }.
async function readContactForm(body, options, existing = null) {
  const values = {
    first_name: clean(body.first_name, 100),
    last_name: clean(body.last_name, 100),
    email: clean(body.email, 254).toLowerCase(),
    phone: clean(body.phone, 30),
    job_title: clean(body.job_title, 100),
    organization: clean(body.organization, 200),
    region_id: toId(body.region),
    contact_status_id: toId(body.status),
    owner_user_id: toId(body.owner),
    newsletter: body.newsletter === 'yes',
  };
  const errors = {};
  if (!values.first_name) errors.first_name = 'Enter a first name.';
  if (!values.last_name) errors.last_name = 'Enter a last name.';
  if (!EMAIL.test(values.email)) errors.email = 'Enter a valid email address, like name@example.org.';
  else {
    // One contact per email address, so repeat submitters match this record.
    const clash = await knex('contact').whereRaw('lower(email) = ?', [values.email]).modify((q) => existing && q.whereNot({ id: existing.id })).first('id');
    if (clash) errors.email = 'Another contact already has this email address.';
  }
  if (values.region_id && !options.regions.some((r) => r.id === values.region_id)) errors.region = 'Choose a country or state from the list.';
  if (!options.statuses.some((s) => s.id === values.contact_status_id)) errors.status = 'Choose a status.';
  if (values.owner_user_id && !options.owners.some((o) => o.id === values.owner_user_id)) errors.owner = 'Choose an active staff member who can edit the CRM.';
  return { values, errors };
}

async function organizationId(trx, name) {
  if (!name) return null;
  const org = await trx('organization').whereRaw('lower(name) = ?', [name.toLowerCase()]).first('id');
  return org ? org.id : (await trx('organization').insert({ name }).returning('id'))[0].id;
}

router.get('/contacts/new', canEdit, async (req, res) => {
  const options = await contactFormOptions();
  const fresh = options.statuses.find((s) => s.code === 'new');
  res.render('admin/crm/contact-form', {
    title: 'Add contact',
    section: 'inquiries',
    contact: null,
    values: { first_name: '', last_name: '', email: '', phone: '', job_title: '', organization: clean(req.query.organization, 200), region_id: null, contact_status_id: fresh.id, owner_user_id: null, newsletter: false },
    errors: {},
    ...options,
  });
});

router.post('/contacts', canEdit, async (req, res) => {
  const options = await contactFormOptions();
  const { values, errors } = await readContactForm(req.body, options);
  if (Object.keys(errors).length) {
    return res.status(400).render('admin/crm/contact-form', { title: 'Add contact', section: 'inquiries', contact: null, values, errors, ...options });
  }
  const contact = await knex.transaction(async (trx) => {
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
    await audit.log(req, { action: 'create', table: 'crm.contact', recordId: row.id, summary: `Added contact ${row.first_name} ${row.last_name}`, trx });
    return row;
  });
  // Assigning here (outside the transaction) emails the owner.
  if (values.owner_user_id) await inquiries.assignOwner(contact.id, values.owner_user_id, req);
  req.flash('success', 'Contact added.');
  return res.redirect(`/admin/contacts/${contact.id}`);
});

// ---------------------------------------------------------------- contact page
router.get('/contacts/:id', async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact) return next();
  const [notes, allInquiries, history, emails, additional, statuses, owners] = await Promise.all([
    contactNotes(contact.id),
    knex('inquiry as i').join('inquiry_type as t', 't.id', 'i.inquiry_type_id').leftJoin('v_overdue_inquiry as ov', 'ov.inquiry_id', 'i.id').where('i.contact_id', contact.id).orderBy('i.submitted_at', 'desc').select('i.id', 'i.submitted_at', 'i.first_response_at', 'i.is_spam', 'i.message', 't.label as type_label', 'ov.business_days_waiting'),
    knex('contact_status_history as h')
      .leftJoin('contact_status as f', 'f.id', 'h.from_status_id')
      .join('contact_status as t', 't.id', 'h.to_status_id')
      .leftJoin('staff_user as u', 'u.id', 'h.changed_by')
      .where('h.contact_id', contact.id)
      .orderBy('h.changed_at', 'desc')
      .select('h.changed_at', 'f.label as from_label', 't.label as to_label', 't.code as to_code', 'u.first_name', 'u.last_name'),
    knex('email_message').where({ contact_id: contact.id }).orderBy('created_at', 'desc').limit(30).select('id', 'email_type', 'subject', 'status', 'created_at'),
    otherContactsAt(contact),
    knex('contact_status').orderBy('sort_order'),
    inquiries.ownerCandidates(),
  ]);
  return res.render('admin/crm/contact', { title: `${contact.first_name} ${contact.last_name}`.replace(/ -$/, ''), section: 'inquiries', contact, notes, allInquiries, history, emails, additional, statuses, owners });
});

router.get('/contacts/:id/edit', canEdit, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact || contact.erased_at) return next();
  const options = await contactFormOptions();
  return res.render('admin/crm/contact-form', {
    title: `Edit ${contact.first_name} ${contact.last_name}`,
    section: 'inquiries',
    contact,
    values: { ...contact, organization: contact.organization || '', phone: contact.phone || '', job_title: contact.job_title || '', newsletter: Boolean(contact.newsletter_opt_in_at) },
    errors: {},
    ...options,
  });
});

router.post('/contacts/:id', canEdit, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact || contact.erased_at) return next();
  const options = await contactFormOptions();
  const { values, errors } = await readContactForm(req.body, options, contact);
  if (Object.keys(errors).length) {
    return res.status(400).render('admin/crm/contact-form', { title: `Edit ${contact.first_name} ${contact.last_name}`, section: 'inquiries', contact, values, errors, ...options });
  }
  await knex.transaction(async (trx) => {
    const update = {
      first_name: values.first_name,
      last_name: values.last_name,
      email: values.email,
      phone: values.phone || null,
      job_title: values.job_title || null,
      organization_id: await organizationId(trx, values.organization),
      region_id: values.region_id,
      contact_status_id: values.contact_status_id,
    };
    // Keep the original opt-in time unless the box changed.
    if (values.newsletter && !contact.newsletter_opt_in_at) update.newsletter_opt_in_at = trx.fn.now();
    if (!values.newsletter) update.newsletter_opt_in_at = null;
    const changes = audit.diff(contact, update, ['first_name', 'last_name', 'email', 'phone', 'job_title', 'organization_id', 'region_id', 'contact_status_id']);
    if (Boolean(contact.newsletter_opt_in_at) !== values.newsletter) changes.newsletter_opt_in = [Boolean(contact.newsletter_opt_in_at), values.newsletter];
    await trx('contact').where({ id: contact.id }).update(update);
    if (update.contact_status_id !== contact.contact_status_id) {
      await trx('contact_status_history').insert({ contact_id: contact.id, from_status_id: contact.contact_status_id, to_status_id: update.contact_status_id, changed_by: req.user.id });
    }
    await audit.log(req, { action: 'update', table: 'crm.contact', recordId: contact.id, summary: `Edited contact ${values.first_name} ${values.last_name}`, changes, trx });
  });
  if ((values.owner_user_id || null) !== (contact.owner_user_id || null)) await inquiries.assignOwner(contact.id, values.owner_user_id, req);
  req.flash('success', 'Changes saved.');
  return res.redirect(`/admin/contacts/${contact.id}`);
});

// ---------------------------------------------------------------- contact: status, owner, notes
// Each of these three has a small form page of its own (v0.3). The contact
// and inquiry pages open it in a pop-up; without JavaScript the button is a
// plain link to it. A mistake re-shows the same form with status 400, which
// is what lets the pop-up show the message inside itself.
router.get('/contacts/:id/status', canEdit, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact) return next();
  const statuses = await knex('contact_status').orderBy('sort_order');
  return res.render('admin/crm/status-form', { title: 'Change status', section: 'inquiries', contact, statuses, selected: nextStatusCode(statuses, contact.status_code), back: safeBack(req.query.back, `/admin/contacts/${contact.id}`), error: null });
});

router.post('/contacts/:id/status', canEdit, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact) return next();
  const back = backTo(req, `/admin/contacts/${contact.id}`);
  const target = await knex('contact_status').where({ code: clean(req.body.status, 30) }).first();
  if (!target) {
    const statuses = await knex('contact_status').orderBy('sort_order');
    return res.status(400).render('admin/crm/status-form', { title: 'Change status', section: 'inquiries', contact, statuses, selected: contact.status_code, back, error: 'Choose a status from the list.' });
  }
  if (target.id !== contact.contact_status_id) {
    await knex.transaction(async (trx) => {
      await trx('contact').where({ id: contact.id }).update({ contact_status_id: target.id });
      // Every status change is kept, which powers the timeline.
      await trx('contact_status_history').insert({ contact_id: contact.id, from_status_id: contact.contact_status_id, to_status_id: target.id, changed_by: req.user.id });
      await audit.log(req, { action: 'update', table: 'crm.contact', recordId: contact.id, summary: `Moved ${contact.first_name} ${contact.last_name} from ${contact.status_label} to ${target.label}`, changes: { status: [contact.status_label, target.label] }, trx });
    });
  }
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
  return res.render('admin/crm/owner-form', { title: 'Change owner', section: 'inquiries', contact, owners: await inquiries.ownerCandidates(), selected: contact.owner_user_id, back: safeBack(req.query.back, `/admin/contacts/${contact.id}`), inquiryId: inquiry ? inquiry.id : null, error: null });
});

router.post('/contacts/:id/owner', canEdit, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact) return next();
  const back = backTo(req, `/admin/contacts/${contact.id}`);
  const ownerId = toId(req.body.owner);
  // Owners must be active staff who can edit the CRM. Anything typed that is
  // not empty and not a listed person is refused (not silently "Unassigned").
  const owners = await inquiries.ownerCandidates();
  const typed = clean(req.body.owner, 20);
  if (typed && !owners.some((o) => o.id === ownerId)) {
    return res.status(400).render('admin/crm/owner-form', { title: 'Change owner', section: 'inquiries', contact, owners, selected: contact.owner_user_id, back, inquiryId: toId(req.body.inquiry_id), error: 'Choose an active staff member who can edit the CRM.' });
  }
  if ((ownerId || null) === (contact.owner_user_id || null)) return res.redirect(back);

  const inquiryId = toId(req.body.inquiry_id);
  const inquiry = inquiryId ? await knex('inquiry').where({ id: inquiryId, contact_id: contact.id }).first('id') : null;
  // assignOwner updates the contact, writes the audit log and emails the new owner.
  await inquiries.assignOwner(contact.id, ownerId, req, { inquiryId: inquiry ? inquiry.id : null });
  // Moving away from the owner the AI suggested counts as an override.
  if (inquiry) await inquiries.recordTriageOverride(inquiry.id, { owner_user_id: ownerId }, req.user.id);
  const owner = owners.find((o) => o.id === ownerId);
  req.flash('success', owner ? `Assigned to ${owner.first_name} ${owner.last_name}. They were emailed.` : 'Owner removed. This contact is now unassigned.');
  return res.redirect(back);
});

router.get('/contacts/:id/notes/new', canEdit, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact) return next();
  return res.render('admin/crm/note-form', { title: 'Add note', section: 'inquiries', contact, back: safeBack(req.query.back, `/admin/contacts/${contact.id}`), body: '', error: null });
});

router.post('/contacts/:id/notes', canEdit, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact) return next();
  const back = backTo(req, `/admin/contacts/${contact.id}`);
  const body = clean(req.body.body, 5000);
  if (!body) {
    return res.status(400).render('admin/crm/note-form', { title: 'Add note', section: 'inquiries', contact, back, body: '', error: 'Write the note before saving it.' });
  }
  const [note] = await knex('contact_note').insert({ contact_id: contact.id, author_user_id: req.user.id, body }).returning('id');
  await audit.log(req, { action: 'create', table: 'crm.contact_note', recordId: note.id, summary: `Added a note on ${contact.first_name} ${contact.last_name}` });
  req.flash('success', 'Note added.');
  return res.redirect(`${back}#notes`);
});

// Notes are one of the few things that can really be deleted: by the note's
// author or an admin. The deleted text is kept in the audit log.
router.post('/contacts/:id/notes/:noteId/delete', canEdit, async (req, res, next) => {
  const contactId = toId(req.params.id);
  const note = contactId && (await knex('contact_note').where({ id: toId(req.params.noteId) || 0, contact_id: contactId }).first());
  if (!note) return next();
  const back = backTo(req, `/admin/contacts/${contactId}`);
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
    await audit.log(req, { action: 'archive', table: 'crm.contact', recordId: contact.id, summary: `Archived contact ${contact.first_name} ${contact.last_name}` });
  }
  req.flash('success', 'Contact archived. It is hidden from lists and exports but keeps its history. An admin can restore it.');
  return res.redirect(`/admin/contacts/${contact.id}`);
});

router.post('/contacts/:id/restore', requireAdmin, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact) return next();
  if (contact.archived_at) {
    await knex('contact').where({ id: contact.id }).update({ archived_at: null, archived_by: null });
    await audit.log(req, { action: 'restore', table: 'crm.contact', recordId: contact.id, summary: `Restored contact ${contact.first_name} ${contact.last_name}` });
  }
  req.flash('success', 'Contact restored.');
  return res.redirect(`/admin/contacts/${contact.id}`);
});

// Privacy erase: personal details are replaced with "Erased" and the rows are
// kept, so counts and reports stay correct. This cannot be undone.
router.post('/contacts/:id/erase', requireAdmin, async (req, res, next) => {
  const contact = await loadContact(toId(req.params.id));
  if (!contact) return next();
  if (contact.erased_at) return res.redirect(`/admin/contacts/${contact.id}`);
  if (req.body.confirm !== 'ERASE') {
    req.flash('error', 'To erase this contact, type ERASE in the box.');
    return res.redirect(`/admin/contacts/${contact.id}#erase`);
  }
  await knex.transaction(async (trx) => {
    await trx('contact').where({ id: contact.id }).update({
      first_name: 'Erased',
      last_name: 'Erased',
      // Email must stay unique, so each erased contact gets its own placeholder.
      email: `erased-${contact.id}@erased.invalid`,
      phone: null,
      job_title: null,
      newsletter_opt_in_at: null,
      owner_user_id: null,
      erased_at: trx.fn.now(),
    });
    await trx('inquiry').where({ contact_id: contact.id }).update({ message: 'Erased', academic_program: null });
    // Notes, unsent drafts and stored email text can also hold personal details.
    await trx('contact_note').where({ contact_id: contact.id }).whereNotNull('author_user_id').update({ body: 'Erased' });
    await trx('ai_reply_draft').whereIn('inquiry_id', trx('inquiry').where({ contact_id: contact.id }).select('id')).update({ draft_text: 'Erased' });
    await trx('email_message').where({ contact_id: contact.id }).update({ to_email: `erased-${contact.id}@erased.invalid`, body: 'Erased' });
    // The log records that an erase happened, not what was erased.
    await audit.log(req, { action: 'erase', table: 'crm.contact', recordId: contact.id, summary: `Erased the personal details of contact ${contact.id}`, trx });
  });
  req.flash('success', 'Personal details erased. The record is kept so counts stay correct.');
  return res.redirect(`/admin/contacts/${contact.id}`);
});

module.exports = router;
