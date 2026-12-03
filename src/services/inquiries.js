// Inquiry intake, shared by every public form (Get Involved, Contact quick
// message) and by the CRM screens.
//
// What happens to a new inquiry:
//   1. The submitter is matched to one contact by email (repeat submitters
//      become one contact; a Closed contact reopens to New).
//   2. The inquiry is saved. The submitter never waits for the steps below.
//   3. In the background: AI triage, then the auto-reply. If the AI is
//      unavailable the inquiry simply shows "Not triaged" with a Retry button.
//
// Owner rules (team decision, changed in v0.6):
//   - a contact that already has an owner keeps them, and that owner is
//     emailed about the new inquiry;
//   - every other new inquiry stays Unassigned (shown on every editor's and
//     admin's dashboard) until staff assign it. The AI's suggested owner, or
//     else the inquiry type's usual owner, is only preselected in the Assign
//     and Assign All pop-ups.
//
// Each follow-up email is sent at most once per inquiry (v0.6): see
// claimEmail() below.

const config = require('../config');
const knex = require('../db/knex');
const ai = require('../ai');
const email = require('../email');
const { render: renderEmail } = require('../email/render');
const audit = require('./audit');
const navCounts = require('./nav-counts');
const submitOnce = require('./submit-once');
const { fmtDate } = require('../view-helpers');

const v = require('../validation');

const { SMALLINT_MAX } = v;
// Types that are asked for a giving range, and for an organization.
const GIVING_TYPES = ['donor', 'funder'];
const INDIVIDUAL_TYPES = ['donor', 'volunteer_mentor', 'question', 'other'];
// "Ask a question" (v0.2) is a short form: only name, email, message and
// consent are required, and pillars, support type, giving range and the
// university field do not apply.
const SHORT_TYPE = 'question';

/** Lookup lists for the forms (active values only). */
async function formOptions() {
  const [types, pillars, supportTypes, givingRanges, regions] = await Promise.all([
    knex('inquiry_type').where({ is_active: true }).orderBy('sort_order'),
    knex('pillar').where({ is_active: true }).orderBy('sort_order'),
    knex('support_type').where({ is_active: true }).orderBy('sort_order'),
    knex('giving_range').where({ is_active: true }).orderBy('sort_order'),
    knex('region').where({ is_active: true }).orderByRaw("case when country = 'United States' then 0 when country = 'Other' then 2 else 1 end, country, state_province"),
  ]);
  return { types, pillars, supportTypes, givingRanges, regions };
}

/**
 * Checks a submitted form. "quick" is the Contact page's short message form
 * (name, email, message, consent only), which is ALWAYS saved as an "Ask a
 * question" inquiry: an inquiry_type sent with it is ignored (PUB-06), because
 * the short form does not ask for the fields the other types require.
 * Choosing that type on the full form applies the same short rules.
 * Every field goes through src/validation.js (v0.4): text that is too long is
 * refused with a message, never cut; line breaks count as one character; ids
 * are plain digits; one strict email rule.
 * Returns { values, errors, options } where errors is { field: message }.
 */
async function validate(body, { quick = false } = {}) {
  const options = await formOptions();
  const errors = {};
  body = body && typeof body === 'object' ? body : {};
  const sent = typeof body.inquiry_type === 'string' ? body.inquiry_type : '';
  const type = quick
    ? options.types.find((t) => t.code === SHORT_TYPE) || options.types.find((t) => t.code === 'other')
    : options.types.find((t) => t.code === sent) || null;
  const short = quick || (type && type.code === SHORT_TYPE);

  // Reads one text field; the first problem for a field is the one shown.
  const field = (name, input, rules) => {
    const r = v.text(input, rules);
    if (r.error && !errors[name]) errors[name] = r.error;
    return r.value;
  };
  const fullName = field('name', body.name, { max: 200, required: true, label: 'your name' });
  const [firstName, ...rest] = fullName.split(/\s+/);
  const emailResult = v.email(body.email, { label: 'your email address' });
  if (emailResult.error) errors.email = emailResult.error;
  const pillars = v.idList(body.pillars, { max: SMALLINT_MAX, label: 'a pillar' });
  const support = v.idList(body.support, { max: SMALLINT_MAX, label: 'a type of support' });
  const region = v.number(body.region, { min: 1, max: SMALLINT_MAX, label: 'your country or state' });
  const giving = v.number(body.giving_range, { min: 1, max: SMALLINT_MAX, label: 'a giving range' });

  const values = {
    typeCode: type ? type.code : '',
    typeId: type ? type.id : null,
    name: fullName,
    firstName: (firstName || '').slice(0, 100),
    // A single-word name is stored with an EMPTY last name (v0.4, CRM-11),
    // never a placeholder such as "-".
    lastName: rest.join(' ').slice(0, 100),
    email: emailResult.value,
    phone: field('phone', body.phone, { max: 30, label: 'your phone number' }),
    organization: field('organization', body.organization, { max: 200, label: 'your organization' }),
    jobTitle: field('job_title', body.job_title, { max: 100, label: 'your job title' }),
    regionId: region.value,
    pillarIds: pillars.value.filter((id) => options.pillars.some((p) => p.id === id)), // repeats already removed by idList
    supportTypeIds: support.value.filter((id) => options.supportTypes.some((s) => s.id === id)),
    givingRangeId: giving.value,
    academicProgram: field('academic_program', body.academic_program, { max: 150, label: 'your university program' }),
    message: field('message', body.message, { max: 5000, required: true, label: 'your message', multiline: true }),
    consent: v.isChecked(body.consent),
    newsletter: v.isChecked(body.newsletter),
    sourcePage: v.text(body.source_page, { max: 255 }).value || '/',
  };
  if (pillars.error) errors.pillars = pillars.error;
  if (support.error) errors.support = support.error;

  if (!type) errors.inquiry_type = 'Choose an inquiry type.';
  if (!values.consent) errors.consent = 'Check the box to agree to be contacted about this inquiry.';

  if (!short) {
    if (!values.regionId || !options.regions.some((r) => r.id === values.regionId)) errors.region = 'Choose your country or state.';
    if (!pillars.error && values.pillarIds.length === 0) errors.pillars = 'Choose at least one pillar of interest.';
    if (!support.error && values.supportTypeIds.length === 0) errors.support = 'Choose at least one type of support.';
    if (type && !INDIVIDUAL_TYPES.includes(type.code) && !values.organization && !errors.organization) errors.organization = 'Enter your organization.';
    if (type && type.code === 'university' && !values.academicProgram && !errors.academic_program) errors.academic_program = 'Enter your university program.';
  } else {
    // Optional on the short form; anything that is not a real choice is dropped.
    if (quick || !options.regions.some((r) => r.id === values.regionId)) values.regionId = null;
    values.pillarIds = [];
    values.supportTypeIds = [];
    delete errors.pillars;
    delete errors.support;
  }
  // Fields that do not apply to the chosen type are dropped, not saved.
  if (!type || !GIVING_TYPES.includes(type.code) || !options.givingRanges.some((g) => g.id === values.givingRangeId)) values.givingRangeId = null;
  if (!type || type.code !== 'university') values.academicProgram = '';

  return { values, errors, options };
}

// Identical inquiries from one address inside this window are one inquiry
// (a double click, a retry, a second tab).
const DUPLICATE_WINDOW_SECONDS = 60;

/**
 * Saves an inquiry (and its contact) and starts the background steps.
 * Returns { inquiryId, contactId, duplicate }.
 *
 * Several posts for the same new email address can arrive in the same
 * moment (twenty were sent together in the deep test: 9 failed on the unique
 * email index and 11 created inquiries). Three things make that safe:
 *   - a transaction-level advisory lock on the address, so posts for one
 *     address take turns (other addresses never wait for each other);
 *   - the contact and the organization are created with INSERT ... ON
 *     CONFLICT, so even without the lock nobody gets an error page;
 *   - an identical inquiry (same type and message) from the same contact
 *     inside the last 60 seconds is returned as the existing one.
 * Everything inside the transaction uses trx, never the global knex.
 *
 * A new inquiry never changes an existing contact's newsletter opt-in,
 * organization or role (SEC-14): anyone can type anyone's address, so what the
 * form says must not rewrite what the contact already told us. The name typed
 * on this form is kept on the inquiry (crm.inquiry.submitted_name).
 */
async function create(values, req) {
  const result = await knex.transaction(async (trx) => {
    // hashtext gives an int; the lock is released when the transaction ends.
    await trx.raw('select pg_advisory_xact_lock(hashtext(?))', [`inquiry:${values.email}`]);
    const statuses = Object.fromEntries((await trx('contact_status').select('id', 'code')).map((s) => [s.code, s.id]));

    // One organization per name (unique on lower(name), migration 20261204000700).
    let organizationId = null;
    if (values.organization) {
      const org = await trx.raw('insert into organization (name) values (?) on conflict (lower(name)) do update set name = organization.name returning id', [values.organization]);
      organizationId = org.rows[0].id;
    }

    // One contact per email address.
    let contact = await trx('contact').whereRaw('lower(email) = ?', [values.email]).first();
    if (contact) {
      const update = {};
      // Blank details may be filled in; the newsletter choice, the organization
      // and the role are never changed by a new inquiry.
      if (!contact.phone && values.phone) update.phone = values.phone;
      if (!contact.region_id && values.regionId) update.region_id = values.regionId;
      // An archived contact who writes again becomes active again.
      if (contact.archived_at) Object.assign(update, { archived_at: null, archived_by: null });
      // A new inquiry from a Closed contact reopens them.
      if (contact.contact_status_id === statuses.closed) {
        update.contact_status_id = statuses.new;
        await trx('contact_status_history').insert({ contact_id: contact.id, from_status_id: statuses.closed, to_status_id: statuses.new });
      }
      if (Object.keys(update).length) await trx('contact').where({ id: contact.id }).update(update);
    } else {
      const inserted = await trx.raw(
        `insert into contact (first_name, last_name, email, phone, job_title, organization_id, region_id, contact_status_id, newsletter_opt_in_at)
         values (?, ?, ?, ?, ?, ?, ?, ?, ${values.newsletter ? 'now()' : 'null'})
         on conflict (lower(email)) do nothing returning *`,
        [values.firstName, values.lastName, values.email, values.phone || null, values.jobTitle || null, organizationId, values.regionId, statuses.new]
      );
      contact = inserted.rows[0];
      if (contact) await trx('contact_status_history').insert({ contact_id: contact.id, from_status_id: null, to_status_id: statuses.new });
      else contact = await trx('contact').whereRaw('lower(email) = ?', [values.email]).first(); // created a moment ago by another request
    }

    // The same inquiry again within a minute is the same inquiry.
    const same = await trx('inquiry')
      .where({ contact_id: contact.id, inquiry_type_id: values.typeId, message: values.message })
      .whereRaw(`submitted_at > now() - interval '${DUPLICATE_WINDOW_SECONDS} seconds'`)
      .first('id');
    if (same) return { inquiryId: same.id, contactId: contact.id, duplicate: true };

    const [inquiry] = await trx('inquiry')
      .insert({
        contact_id: contact.id,
        inquiry_type_id: values.typeId,
        giving_range_id: values.givingRangeId,
        academic_program: values.academicProgram || null,
        message: values.message,
        submitted_name: values.name || null,
        source_page: values.sourcePage,
        contact_consent_at: trx.fn.now(),
      })
      .returning('id');
    if (values.pillarIds.length) await trx('inquiry_pillar').insert(values.pillarIds.map((pillar_id) => ({ inquiry_id: inquiry.id, pillar_id })));
    if (values.supportTypeIds.length) await trx('inquiry_support_type').insert(values.supportTypeIds.map((support_type_id) => ({ inquiry_id: inquiry.id, support_type_id })));
    await audit.log(req, { action: 'create', table: 'crm.inquiry', recordId: inquiry.id, userId: null, summary: `New inquiry from the public form (${values.sourcePage})`, trx });
    return { inquiryId: inquiry.id, contactId: contact.id, duplicate: false };
  });

  // Not awaited: the visitor gets their confirmation page straight away.
  // A repeat of an inquiry that was just saved starts nothing: the first one already did.
  if (!result.duplicate) track(afterCreate(result.inquiryId), result.inquiryId);
  return result;
}

/** Staff who may own inquiries: active, with the "edit CRM" permission. */
async function ownerCandidates() {
  return knex('staff_user as u')
    .where('u.is_active', true)
    .whereExists(knex('user_role as ur').join('role as r', 'r.id', 'ur.role_id').whereRaw('ur.user_id = u.id').andWhere('r.can_edit_crm', true).andWhere('r.is_active', true))
    .orderBy(['u.first_name', 'u.last_name'])
    .select(
      'u.id',
      'u.first_name',
      'u.last_name',
      'u.email',
      knex.raw(`(select count(*)::int from inquiry i join contact c on c.id = i.contact_id
                 where c.owner_user_id = u.id and not i.is_spam and i.first_response_at is null) as open_inquiries`)
    );
}

async function loadInquiry(inquiryId) {
  return knex('inquiry as i')
    .join('contact as c', 'c.id', 'i.contact_id')
    .join('inquiry_type as t', 't.id', 'i.inquiry_type_id')
    .leftJoin('organization as o', 'o.id', 'c.organization_id')
    .leftJoin('giving_range as g', 'g.id', 'i.giving_range_id')
    .where('i.id', inquiryId)
    .first('i.*', 'c.first_name', 'c.last_name', 'c.email', 'c.owner_user_id', 't.code as type_code', 't.label as type_label', 't.default_owner_user_id', 'o.name as organization', 'g.label as giving_range');
}

/**
 * Runs AI triage for one inquiry and saves the suggestion in crm.ai_triage
 * (replacing an earlier pending suggestion). Used after submission and by
 * the Retry button. Returns the suggestion data, or null if the AI failed.
 */
async function runTriage(inquiryId, triggeredBy = null) {
  const inquiry = await loadInquiry(inquiryId);
  if (!inquiry) return null;
  const [types, pillars, values, owners, formPillars, formSupport] = await Promise.all([
    knex('inquiry_type').where({ is_active: true }).orderBy('sort_order').select('id', 'code', 'label'),
    knex('pillar').orderBy('sort_order').select('id', 'code', 'name as label'),
    knex('likely_value').orderBy('sort_order').select('id', 'code', 'label'),
    ownerCandidates(),
    knex('inquiry_pillar as ip').join('pillar as p', 'p.id', 'ip.pillar_id').where('ip.inquiry_id', inquiryId).pluck('p.name'),
    knex('inquiry_support_type as s').join('support_type as st', 'st.id', 's.support_type_id').where('s.inquiry_id', inquiryId).pluck('st.label'),
  ]);

  // Only what the sender typed about their inquiry goes to the AI: no email
  // address, no phone number, and never any beneficiary information.
  const result = await ai.triage(
    {
      message: inquiry.message,
      formType: inquiry.type_label,
      formTypeCode: inquiry.type_code,
      organization: inquiry.organization,
      academicProgram: inquiry.academic_program,
      givingRange: inquiry.giving_range,
      formPillars,
      formSupport,
      options: {
        types,
        pillars,
        values,
        owners: owners.map((o) => ({ id: o.id, name: `${o.first_name} ${o.last_name}`, openInquiries: o.open_inquiries, isDefaultForType: o.id === inquiry.default_owner_user_id })),
      },
    },
    triggeredBy
  );
  if (!result.ok) {
    // v0.6: a failed call is counted on the inquiry, so recovery can wait
    // between tries and stop after TRIAGE_ATTEMPTS. Before this nothing was
    // recorded and recovery re-ran the whole follow-up every 10 minutes.
    const [counted] = await knex('inquiry').where({ id: inquiryId })
      .update({ triage_attempts: knex.raw('triage_attempts + 1'), triage_last_attempt_at: knex.fn.now() })
      .returning('triage_attempts');
    // Exactly at the limit, one note tells staff no suggestion is coming.
    if (counted && counted.triage_attempts === TRIAGE_ATTEMPTS) {
      await knex('contact_note').insert({ contact_id: inquiry.contact_id, author_user_id: null, body: 'AI triage was unavailable; assign by hand.' });
    }
    return null;
  }

  const d = result.data;
  const byCode = (list, code) => (list.find((x) => x.code === code) || {}).id || null;
  const row = {
    inquiry_id: inquiryId,
    ai_call_id: result.callId,
    suggested_inquiry_type_id: byCode(types, d.inquiry_type),
    suggested_pillar_id: byCode(pillars, d.pillar),
    suggested_likely_value_id: byCode(values, d.likely_value),
    suggested_is_spam: Boolean(d.is_spam),
    // v0.7: the current owner takes precedence. When the contact already has
    // an owner (a returning contact, or staff assigned one before the AI
    // answered), the triage does not put a different name forward: staff
    // would see two owners on the page, and "Accept" would record the wrong
    // one. The AI's own pick is used only for a contact nobody owns yet.
    suggested_owner_user_id: inquiry.owner_user_id || d.owner_id || null,
    decision: 'pending',
  };
  await knex('ai_triage').insert(row).onConflict('inquiry_id').merge();
  // The spam flag takes effect at once so staff are not emailed about junk.
  // Staff can clear it, and that counts as an override.
  if (row.suggested_is_spam) await knex('inquiry').where({ id: inquiryId }).update({ is_spam: true });
  return { ...row, reason: d.reason };
}

/** Sets a contact's owner and emails them. Pass req for the audit log. Only staff assign owners since v0.6. */
async function assignOwner(contactId, ownerId, req, { inquiryId = null } = {}) {
  // The new owner's sidebar badge changes (LOAD-08).
  navCounts.clear();
  const contact = await knex('contact').where({ id: contactId }).first();
  if (!contact) return;
  const owner = ownerId ? await knex('staff_user').where({ id: ownerId, is_active: true }).first() : null;
  await knex('contact').where({ id: contactId }).update({ owner_user_id: owner ? owner.id : null });
  await audit.log(req, {
    action: 'update',
    table: 'crm.contact',
    recordId: contactId,
    userId: req && req.user ? req.user.id : null,
    summary: owner ? `Assigned ${contact.first_name} ${contact.last_name} to ${owner.first_name} ${owner.last_name}` : `Removed the owner of ${contact.first_name} ${contact.last_name}`,
    changes: { owner_user_id: [contact.owner_user_id, owner ? owner.id : null] },
  });
  if (owner) await notifyOwner(owner, contact, inquiryId, 'An inquiry was assigned to you');
}

// existingId: an email_message row already claimed for this email (see claimEmail).
async function notifyOwner(owner, contact, inquiryId, subject, existingId = null) {
  const link = inquiryId ? `${config.appBaseUrl}/admin/inquiries/${inquiryId}` : `${config.appBaseUrl}/admin/contacts/${contact.id}`;
  // A contact staff added by hand never sent an inquiry, so the notice says who
  // added them instead (v0.4, CRM-11). A contact that did write in keeps the usual wording.
  const adder = !inquiryId && contact.created_by ? await knex('staff_user').where({ id: contact.created_by }).first('first_name', 'last_name') : null;
  const message = await renderEmail('owner_notification', {
    heading: adder ? 'A contact was assigned to you' : subject,
    ownerFirstName: owner.first_name,
    contactName: [contact.first_name, contact.last_name].filter(Boolean).join(' '),
    addedBy: adder ? [adder.first_name, adder.last_name].filter(Boolean).join(' ') : null,
    link,
  });
  const sent = await email.send({ to: owner.email, ...message, contactId: contact.id, inquiryId, existingId });
  // The note says what happened (v0.6): it used to claim "notified" even when the send failed.
  const body = sent.ok ? `${owner.first_name} ${owner.last_name} was notified by email.` : `The email to notify ${owner.first_name} ${owner.last_name} failed. Tell them yourself.`;
  await knex('contact_note').insert({ contact_id: contact.id, author_user_id: null, body });
}

// How many failed AI triage calls an inquiry may have before recovery stops asking.
const TRIAGE_ATTEMPTS = 3;
// Any fixed numbers: they only have to differ from other advisory locks the app takes.
const RECOVERY_LOCK = 40413;
const EMAIL_CLAIM_LOCK = 40414;

/**
 * Claims the one auto-reply or the one "new inquiry" owner notice of an
 * inquiry (v0.6). Returns the id of a new "queued" email_message row to send
 * with, or null when that email already went out or is being sent.
 *
 * Why a claim and not a plain "was it sent?" check: the follow-up can run for
 * the same inquiry in several places at once (the first run, recovery, "This
 * is not spam", a second copy of the app). The check and the insert happen
 * under one short database lock per inquiry, so only one of them gets the row
 * and the others send nothing. The lock is released before the email is sent,
 * so no connection is held while the mail service answers.
 *
 * A row with status "failed" does not block: "This is not spam" may try again.
 */
async function claimEmail(inquiryId, type, to, contactId) {
  return knex.transaction(async (trx) => {
    await trx.raw('select pg_advisory_xact_lock(?, ?)', [EMAIL_CLAIM_LOCK, inquiryId]);
    const before = await trx('email_message').where({ inquiry_id: inquiryId, email_type: type }).whereNot({ status: 'failed' }).first('id');
    if (before) return null;
    // Subject and body are filled in by email.send(); the columns cannot be empty.
    const [row] = await trx('email_message')
      .insert({ to_email: to, email_type: type, subject: '(being sent)', body: '(being sent)', contact_id: contactId, inquiry_id: inquiryId, status: 'queued' })
      .returning('id');
    return row.id;
  });
}

// The background steps after an inquiry is saved.
//
// reuseTriage: true means "do not ask the AI". It is used by "This is not
// spam" (v0.4, CRM-09: the inquiry was triaged when it arrived, and asking
// again could flag it as spam a second time) and by recovery, which runs
// triage as its own separate job (v0.6).
//
// Every email step claims its email first (claimEmail), whatever the caller,
// so running this any number of times sends one auto-reply and at most one
// owner notice. Before v0.6 that check was skipped unless reuseTriage was
// set, and recovery re-sent both emails every 10 minutes while the AI was down.
async function afterCreate(inquiryId, { reuseTriage = false } = {}) {
  if (!reuseTriage) await runTriage(inquiryId);
  const inquiry = await loadInquiry(inquiryId);
  if (!inquiry || inquiry.is_spam) return; // no auto-reply and no owner email for spam

  // The reply does not quote the message back (SEC-14): it says only that we
  // received it.
  const replyId = await claimEmail(inquiryId, 'auto_reply', inquiry.email, inquiry.contact_id);
  if (replyId) {
    const receipt = await renderEmail('auto_reply', { firstName: inquiry.first_name });
    const sent = await email.send({ to: inquiry.email, ...receipt, contactId: inquiry.contact_id, inquiryId, existingId: replyId });
    await knex('contact_note').insert({ contact_id: inquiry.contact_id, author_user_id: null, body: sent.ok ? 'Auto-reply sent to submitter.' : 'Auto-reply failed. The submitter did not get a confirmation email.' });
  }

  // v0.6: no owner is chosen here any more. A returning contact keeps their
  // owner, who is told about the new inquiry; everyone else waits in
  // Unassigned for staff (Assign, Assign All).
  const contact = await knex('contact').where({ id: inquiry.contact_id }).first();
  if (!contact.owner_user_id) return;
  const owner = await knex('staff_user').where({ id: contact.owner_user_id, is_active: true }).first();
  if (!owner) return;
  const noticeId = await claimEmail(inquiryId, 'owner_notification', owner.email, contact.id);
  if (noticeId) await notifyOwner(owner, contact, inquiryId, 'New inquiry from one of your contacts', noticeId);
}

/**
 * Business days (Monday to Friday, no holiday calendar) between a date and
 * now, not counting the starting day. Overdue means more than 5.
 */
function businessDaysSince(date, now = new Date()) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  const end = new Date(now);
  end.setHours(0, 0, 0, 0);
  let days = 0;
  for (d.setDate(d.getDate() + 1); d <= end; d.setDate(d.getDate() + 1)) {
    if (d.getDay() !== 0 && d.getDay() !== 6) days += 1;
  }
  return days;
}

// ---------------------------------------------------------------- triage decisions
// What staff decide is stored next to what the AI suggested (final_* beside
// suggested_*), so report.v_triage_accuracy can measure how often the AI
// was right. "accepted" = every final value equals the suggestion.

const TRIAGE_FIELDS = ['inquiry_type_id', 'pillar_id', 'likely_value_id', 'is_spam', 'owner_user_id'];

function decisionFor(row) {
  const same = TRIAGE_FIELDS.every((f) => {
    const a = row[`suggested_${f}`];
    const b = row[`final_${f}`];
    return (a === null || a === undefined ? null : a) === (b === null || b === undefined ? null : b);
  });
  return same ? 'accepted' : 'changed';
}

/**
 * Staff keep the AI's suggestion. Copies suggested_* to final_* and applies
 * the type, likely value and spam flag to the inquiry.
 */
async function acceptTriage(inquiryId, req) {
  const triage = await knex('ai_triage').where({ inquiry_id: inquiryId }).first();
  if (!triage) return null;
  const final = {};
  for (const f of TRIAGE_FIELDS) final[`final_${f}`] = triage[`suggested_${f}`];
  // v0.7: accepting never names a different owner than the one the contact
  // has. Accept does not assign anyone (staff do that), so the record keeps
  // the real owner; where that differs from an older suggestion, the
  // decision is logged as "changed", as it is when staff pick someone else.
  const contact = await knex('inquiry as i').join('contact as c', 'c.id', 'i.contact_id').where('i.id', inquiryId).first('c.owner_user_id');
  if (contact && contact.owner_user_id) final.final_owner_user_id = contact.owner_user_id;
  const decision = decisionFor({ ...triage, ...final });
  await knex.transaction(async (trx) => {
    await trx('ai_triage').where({ id: triage.id }).update({ ...final, decision, decided_by: req.user.id, decided_at: trx.fn.now() });
    const update = { is_spam: Boolean(triage.suggested_is_spam), likely_value_id: triage.suggested_likely_value_id };
    if (triage.suggested_inquiry_type_id) update.inquiry_type_id = triage.suggested_inquiry_type_id;
    await trx('inquiry').where({ id: inquiryId }).update(update);
    await audit.log(req, { action: 'update', table: 'crm.ai_triage', recordId: triage.id, summary: `Accepted the AI triage for inquiry ${inquiryId}`, trx });
  });
  return triage;
}

/**
 * Staff choose their own values. Saves them as final_*, records whether
 * anything differs from the suggestion, and applies them to the inquiry.
 * values: { typeId, pillarId, likelyValueId, isSpam, ownerId }
 */
async function changeTriage(inquiryId, values, req) {
  const triage = await knex('ai_triage').where({ inquiry_id: inquiryId }).first();
  const inquiry = await loadInquiry(inquiryId);
  if (!triage || !inquiry) return null;
  const row = {
    ...triage,
    final_inquiry_type_id: values.typeId,
    final_pillar_id: values.pillarId,
    final_likely_value_id: values.likelyValueId,
    final_is_spam: Boolean(values.isSpam),
    final_owner_user_id: values.ownerId,
  };
  const decision = decisionFor(row);
  await knex.transaction(async (trx) => {
    await trx('ai_triage').where({ id: triage.id }).update({
      final_inquiry_type_id: row.final_inquiry_type_id,
      final_pillar_id: row.final_pillar_id,
      final_likely_value_id: row.final_likely_value_id,
      final_is_spam: row.final_is_spam,
      final_owner_user_id: row.final_owner_user_id,
      decision,
      decided_by: req.user.id,
      decided_at: trx.fn.now(),
    });
    await trx('inquiry').where({ id: inquiryId }).update({ inquiry_type_id: values.typeId, likely_value_id: values.likelyValueId, is_spam: Boolean(values.isSpam) });
    const changes = {};
    for (const f of TRIAGE_FIELDS) {
      if ((triage[`suggested_${f}`] ?? null) !== (row[`final_${f}`] ?? null)) changes[f] = [triage[`suggested_${f}`], row[`final_${f}`]];
    }
    await audit.log(req, {
      action: 'update',
      table: 'crm.ai_triage',
      recordId: triage.id,
      summary: decision === 'changed' ? `Overrode the AI triage for inquiry ${inquiryId}` : `Confirmed the AI triage for inquiry ${inquiryId}`,
      changes: Object.keys(changes).length ? changes : null,
      trx,
    });
  });
  // The owner lives on the contact; changing it emails the new owner.
  if ((values.ownerId || null) !== (inquiry.owner_user_id || null)) await assignOwner(inquiry.contact_id, values.ownerId, req, { inquiryId });
  return { decision };
}

/**
 * Records a single change made outside the triage form (reassigning the
 * owner, or marking spam / not spam) as an override of the AI's suggestion.
 * Does nothing when the inquiry was never triaged.
 * override: { owner_user_id } or { is_spam }
 * db: pass a transaction to make the record part of it (Assign All, v0.5).
 */
async function recordTriageOverride(inquiryId, override, userId, db = knex) {
  const triage = await db('ai_triage').where({ inquiry_id: inquiryId }).first();
  if (!triage) return;
  const row = { ...triage };
  // Fields staff have not looked at yet keep the AI's value.
  if (triage.decision === 'pending') for (const f of TRIAGE_FIELDS) row[`final_${f}`] = triage[`suggested_${f}`];
  for (const [field, value] of Object.entries(override)) row[`final_${field}`] = value;
  const update = { decision: decisionFor(row), decided_by: userId, decided_at: knex.fn.now() };
  for (const f of TRIAGE_FIELDS) update[`final_${f}`] = row[`final_${f}`];
  await db('ai_triage').where({ id: triage.id }).update(update);
}

// ---- Assign All (v0.5) ----
//
// Many contacts get an owner in one request. The owner lives on the CONTACT, so
// one contact with two unassigned inquiries is ONE assignment that covers both
// inquiries: the caller names one inquiry per contact (the row the person saw),
// and everything below counts, records and emails per contact, while the
// message and the email speak in inquiries (all of the contact's open ones).
//
// One transaction does every database write, so the whole save is all or
// nothing and a double submit is claimed in the same transaction (the
// one-time token). Each contact is locked with FOR UPDATE and checked again
// as still unassigned and still open, because somebody may have assigned it
// since the page was drawn: such a row is skipped (its name is returned), not
// an error. The emails go out AFTER the commit, one per new owner, so a failed
// save never emails anyone and a mail outage never undoes a save.

/** Open means the contact is in New, Contacted or In conversation and the inquiry is not spam (src/db/queries/crm.js). */
const openStatusCodes = () => require('../db/queries/crm').OPEN_STATUSES;

/**
 * assignments  [{ inquiryId, ownerId }]; ownerId null means "leave unassigned".
 *              Ids are already validated and every ownerId is one of ownerCandidates().
 * Returns { repeat: true, result } for a repeated submit, or
 * { assigned: [{ contactId, name, ownerId, inquiries: [{ id, submitted_at, type_label }] }],
 *   skipped: [names], left: number of inquiries still unassigned from the rows left blank,
 *   emailed: number of emails sent }.
 */
async function assignMany(assignments, req, { token = null, back = null } = {}) {
  const owners = new Map((await ownerCandidates()).map((o) => [o.id, o]));
  const wantsOwner = assignments.filter((a) => a.ownerId);
  const blank = assignments.filter((a) => !a.ownerId);
  const open = openStatusCodes();

  const outcome = await knex.transaction(async (trx) => {
    const once = await submitOnce.claim(token, trx);
    if (once.repeat) return { repeat: true, result: once.result };

    // Which contact each named inquiry belongs to; locking in contact order
    // means two overlapping Assign All requests cannot deadlock.
    const found = await trx('inquiry').whereIn('id', wantsOwner.map((a) => a.inquiryId)).select('id', 'contact_id');
    const contactOf = new Map(found.map((r) => [r.id, r.contact_id]));
    const ordered = wantsOwner.filter((a) => contactOf.has(a.inquiryId)).sort((x, y) => contactOf.get(x.inquiryId) - contactOf.get(y.inquiryId));

    const assigned = [];
    const skipped = [];
    const seen = new Set();
    for (const a of ordered) {
      const contactId = contactOf.get(a.inquiryId);
      if (seen.has(contactId)) continue; // two rows of one contact: the first one counts
      seen.add(contactId);
      const contact = await trx('contact').where({ id: contactId }).forUpdate().first();
      const status = await trx('contact_status').where({ id: contact.contact_status_id }).first('code');
      const name = [contact.first_name, contact.last_name].filter((p) => p && p !== '-').join(' ');
      // Archived and erased contacts are never assignable; an owner who appeared meanwhile, or a contact
      // that is no longer open, means somebody else handled it: skip and say so.
      if (contact.erased_at || contact.archived_at || contact.owner_user_id || !open.includes(status.code)) {
        skipped.push(name);
        continue;
      }
      const inquiries = await trx('inquiry as i')
        .join('inquiry_type as t', 't.id', 'i.inquiry_type_id')
        .where('i.contact_id', contactId)
        .andWhere('i.is_spam', false)
        .orderBy([{ column: 'i.submitted_at' }, { column: 'i.id' }])
        .select('i.id', 'i.submitted_at', 't.label as type_label');
      if (inquiries.length === 0) {
        skipped.push(name);
        continue;
      }
      const owner = owners.get(a.ownerId);
      await trx('contact').where({ id: contactId }).update({ owner_user_id: owner.id });
      await audit.log(req, {
        action: 'update',
        table: 'crm.contact',
        recordId: contactId,
        summary: `Assigned ${name} to ${owner.first_name} ${owner.last_name} (Assign All)`,
        changes: { owner_user_id: [null, owner.id] },
        trx,
      });
      // The final owner for the AI accuracy tracking, the same as a single assignment.
      for (const inquiry of inquiries) await recordTriageOverride(inquiry.id, { owner_user_id: owner.id }, req.user.id, trx);
      assigned.push({ contactId, name, ownerId: owner.id, inquiries });
    }

    // How many inquiries the blank rows leave waiting (counted per contact, like the rest).
    const blankContacts = [...new Set((await trx('inquiry').whereIn('id', blank.map((b) => b.inquiryId)).pluck('contact_id')).filter((c) => !seen.has(c)))];
    const left = blankContacts.length
      ? Number((await trx('inquiry as i').join('contact as c', 'c.id', 'i.contact_id').join('contact_status as cs', 'cs.id', 'c.contact_status_id').whereIn('c.id', blankContacts).whereNull('c.owner_user_id').whereNull('c.archived_at').whereNull('c.erased_at').whereIn('cs.code', open).andWhere('i.is_spam', false).count('* as n').first()).n)
      : 0;

    await submitOnce.finish(token, back, trx);
    return { assigned, skipped, left };
  });
  if (outcome.repeat) return outcome;

  // The sidebar badges changed for every new owner.
  navCounts.clear();

  // One email per new owner, listing everything they received.
  const byOwner = new Map();
  for (const item of outcome.assigned) {
    if (!byOwner.has(item.ownerId)) byOwner.set(item.ownerId, []);
    byOwner.get(item.ownerId).push(item);
  }
  let emailed = 0;
  for (const [ownerId, items] of byOwner) {
    const owner = owners.get(ownerId);
    const lines = items.flatMap((item) => item.inquiries.map((inq) => ({ name: item.name, type: inq.type_label, received: fmtDate(inq.submitted_at, { year: false }), link: `${config.appBaseUrl}/admin/inquiries/${inq.id}`, contactId: item.contactId, inquiryId: inq.id })));
    if (lines.length === 1) {
      // One inquiry: the usual single notice, worded as before.
      const contact = await knex('contact').where({ id: items[0].contactId }).first();
      await notifyOwner(owner, contact, lines[0].inquiryId, 'An inquiry was assigned to you');
    } else {
      const message = await renderEmail('owner_notification_many', { ownerFirstName: owner.first_name, items: lines, listLink: `${config.appBaseUrl}/admin/inquiries` });
      await email.send({ to: owner.email, ...message, contactId: lines[0].contactId, inquiryId: lines[0].inquiryId });
      // The same "was notified" note a single notice leaves, on each contact.
      for (const item of items) await knex('contact_note').insert({ contact_id: item.contactId, author_user_id: null, body: `${owner.first_name} ${owner.last_name} was notified by email.` });
    }
    emailed += 1;
  }
  return { ...outcome, emailed };
}

// ---- Follow-ups that survive a restart (v0.4, LOAD-13) ----
//
// The follow-up runs after the visitor already has their confirmation page.
// If the app stopped in that moment, the inquiry stayed with no triage, no
// auto-reply and no owner, and nothing ever came back for it. Two guards:
//   1. shutdown waits for the follow-ups that are running (settle);
//   2. on start and every 10 minutes, any recent inquiry that was missed is
//      picked up (recoverMissed).

const inFlight = new Set();

/** Remembers a running follow-up until it ends, and logs (never throws) if it fails. */
function track(promise, inquiryId) {
  const tracked = promise
    .catch((err) => console.error(`Inquiry ${inquiryId} follow-up failed: ${err.message}`))
    .finally(() => inFlight.delete(tracked));
  inFlight.add(tracked);
  return tracked;
}

/** Waits for the running follow-ups, but never longer than the limit (20 seconds at shutdown). */
async function settle(limitMs = 20000) {
  if (!inFlight.size) return;
  let timer;
  const limit = new Promise((resolve) => { timer = setTimeout(resolve, limitMs); });
  await Promise.race([Promise.allSettled([...inFlight]), limit]);
  clearTimeout(timer);
}

/**
 * Picks up inquiries from the last 24 hours whose follow-up did not finish.
 * Two separate jobs since v0.6, so a failing AI can never cause an email:
 *
 *   1. Needs triage: no crm.ai_triage row, fewer than TRIAGE_ATTEMPTS failed
 *      calls, and at least 10 minutes since the last try. Asks the AI only.
 *      It sends nothing.
 *   2. Needs an auto-reply: not spam and no auto-reply row at all. Runs the
 *      email steps only. It never asks the AI.
 *
 * - Inquiries younger than two minutes are left alone: their own follow-up
 *   is probably still running.
 * - An auto-reply that was tried and FAILED is not retried here; the note on
 *   the contact says "Auto-reply failed" and staff decide. Retrying every 10
 *   minutes would fill the email log while the mail service is down.
 * - With more than one copy of the app running: triage is claimed by an
 *   atomic update of triage_last_attempt_at (only one copy's update matches),
 *   and each email is claimed in claimEmail(). Nobody gets two replies.
 *
 * Returns how many inquiries it did something for.
 */
async function recoverMissed() {
  const recent = () => knex('inquiry as i')
    .join('contact as c', 'c.id', 'i.contact_id')
    .whereRaw("i.submitted_at > now() - interval '24 hours'")
    .whereRaw("i.submitted_at < now() - interval '2 minutes'")
    .whereNull('c.erased_at')
    .whereNull('c.archived_at')
    .orderBy('i.id')
    .limit(50);
  const touched = new Set();
  const failed = (id) => (err) => console.error(`Inquiry ${id} recovery failed: ${err.message}`);

  // Job 1 comes first: a spam verdict must be known before job 2 decides to reply.
  const due = (q) => q
    .whereNotExists(knex('ai_triage as t').whereRaw('t.inquiry_id = i.id').select(knex.raw('1')))
    .where('i.triage_attempts', '<', TRIAGE_ATTEMPTS)
    .where((w) => w.whereNull('i.triage_last_attempt_at').orWhereRaw("i.triage_last_attempt_at < now() - interval '10 minutes'"));
  for (const id of await due(recent()).pluck('i.id')) {
    // The claim: the same conditions again in one UPDATE. A second copy of the
    // app (or a second run) matches no row and moves on.
    const claimed = await due(knex('inquiry as i').where('i.id', id)).update({ triage_last_attempt_at: knex.fn.now() }).catch(failed(id));
    if (!claimed) continue;
    await runTriage(id).catch(failed(id));
    touched.add(id);
  }

  const unanswered = await recent()
    .where('i.is_spam', false)
    .whereNotExists(knex('email_message as m').whereRaw('m.inquiry_id = i.id').where('m.email_type', 'auto_reply').select(knex.raw('1')))
    .pluck('i.id');
  for (const id of unanswered) {
    // One copy at a time per inquiry; the lock lasts as long as this transaction.
    await knex.transaction(async (trx) => {
      const lock = await trx.raw('select pg_try_advisory_xact_lock(?, ?) as mine', [RECOVERY_LOCK, id]);
      if (!lock.rows[0].mine) return;
      await afterCreate(id, { reuseTriage: true });
      touched.add(id);
    }).catch(failed(id));
  }

  const done = touched.size;
  if (done) console.log(`Ran the follow-up for ${done} inquir${done === 1 ? 'y' : 'ies'} that had been missed.`);
  return done;
}

module.exports = {
  settle,
  recoverMissed,
  formOptions,
  validate,
  create,
  runTriage,
  assignOwner,
  assignMany,
  ownerCandidates,
  afterCreate,
  loadInquiry,
  businessDaysSince,
  acceptTriage,
  changeTriage,
  recordTriageOverride,
  TRIAGE_ATTEMPTS,
  OVERDUE_AFTER_DAYS: 5,
};
