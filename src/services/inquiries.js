// Inquiry intake, shared by every public form (Get Involved, Contact quick
// message) and by the CRM screens.
//
// What happens to a new inquiry:
//   1. The submitter is matched to one contact by email (repeat submitters
//      become one contact; a Closed contact reopens to New).
//   2. The inquiry is saved. The submitter never waits for the steps below.
//   3. In the background: AI triage, then the auto-reply, then an owner is
//      chosen and emailed. If the AI is unavailable the inquiry simply shows
//      "Not triaged" with a Retry button.
//
// Owner rules (team decision):
//   - a contact that already has an owner keeps them;
//   - otherwise the AI's suggested owner;
//   - otherwise the inquiry type's default owner;
//   - otherwise Unassigned (shown on every editor's and admin's dashboard).

const config = require('../config');
const knex = require('../db/knex');
const ai = require('../ai');
const email = require('../email');
const { render: renderEmail } = require('../email/render');
const audit = require('./audit');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const asArray = (v) => (v === undefined || v === null || v === '' ? [] : Array.isArray(v) ? v : [v]);
const clean = (v, max) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);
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
 * (name, email, message, consent only), which is saved as an "Ask a
 * question" inquiry. Choosing that type on the full form applies the same
 * short rules.
 * Returns { values, errors } where errors is { field: message }.
 */
async function validate(body, { quick = false } = {}) {
  const options = await formOptions();
  const errors = {};
  const type = options.types.find((t) => t.code === body.inquiry_type) || (quick ? options.types.find((t) => t.code === SHORT_TYPE) || options.types.find((t) => t.code === 'other') : null);
  const short = quick || (type && type.code === SHORT_TYPE);

  const fullName = clean(body.name, 200);
  const [firstName, ...rest] = fullName.split(/\s+/);
  const values = {
    typeCode: type ? type.code : '',
    typeId: type ? type.id : null,
    name: fullName,
    firstName: (firstName || '').slice(0, 100),
    // A single-word name is stored with an EMPTY last name (v0.4, CRM-11),
    // never a placeholder such as "-".
    lastName: rest.join(' ').slice(0, 100),
    email: clean(body.email, 254).toLowerCase(),
    phone: clean(body.phone, 30),
    organization: clean(body.organization, 200),
    jobTitle: clean(body.job_title, 100),
    regionId: Number(body.region) || null,
    pillarIds: asArray(body.pillars).map(Number).filter((id) => options.pillars.some((p) => p.id === id)),
    supportTypeIds: asArray(body.support).map(Number).filter((id) => options.supportTypes.some((s) => s.id === id)),
    givingRangeId: Number(body.giving_range) || null,
    academicProgram: clean(body.academic_program, 150),
    message: clean(body.message, 5000),
    consent: body.consent === 'yes',
    newsletter: body.newsletter === 'yes',
    sourcePage: clean(body.source_page, 255) || '/',
  };

  if (!type) errors.inquiry_type = 'Choose an inquiry type.';
  if (!fullName) errors.name = 'Enter your name.';
  if (!EMAIL.test(values.email)) errors.email = 'Enter a valid email address, like name@example.org.';
  if (!values.message) errors.message = 'Enter a message.';
  if (!values.consent) errors.consent = 'Tick the box to agree to be contacted about this inquiry.';

  if (!short) {
    if (!values.regionId || !options.regions.some((r) => r.id === values.regionId)) errors.region = 'Choose your country or state.';
    if (values.pillarIds.length === 0) errors.pillars = 'Choose at least one pillar of interest.';
    if (values.supportTypeIds.length === 0) errors.support = 'Choose at least one type of support.';
    if (type && !INDIVIDUAL_TYPES.includes(type.code) && !values.organization) errors.organization = 'Enter your organization.';
    if (type && type.code === 'university' && !values.academicProgram) errors.academic_program = 'Enter your university program.';
  } else {
    // Optional on the short form; anything that is not a real choice is dropped.
    if (quick || !options.regions.some((r) => r.id === values.regionId)) values.regionId = null;
    values.pillarIds = [];
    values.supportTypeIds = [];
  }
  // Fields that do not apply to the chosen type are dropped, not saved.
  if (!type || !GIVING_TYPES.includes(type.code) || !options.givingRanges.some((g) => g.id === values.givingRangeId)) values.givingRangeId = null;
  if (!type || type.code !== 'university') values.academicProgram = '';

  return { values, errors, options };
}

/**
 * Saves an inquiry (and its contact) and starts the background steps.
 * Returns { inquiryId, contactId }.
 */
async function create(values, req) {
  const result = await knex.transaction(async (trx) => {
    const statuses = Object.fromEntries((await trx('contact_status').select('id', 'code')).map((s) => [s.code, s.id]));

    let organizationId = null;
    if (values.organization) {
      const org = await trx('organization').whereRaw('lower(name) = ?', [values.organization.toLowerCase()]).first('id');
      organizationId = org ? org.id : (await trx('organization').insert({ name: values.organization }).returning('id'))[0].id;
    }

    // One contact per email address.
    let contact = await trx('contact').whereRaw('lower(email) = ?', [values.email]).first();
    if (contact) {
      const update = {};
      if (!contact.phone && values.phone) update.phone = values.phone;
      if (!contact.organization_id && organizationId) update.organization_id = organizationId;
      if (!contact.job_title && values.jobTitle) update.job_title = values.jobTitle;
      if (!contact.region_id && values.regionId) update.region_id = values.regionId;
      if (values.newsletter && !contact.newsletter_opt_in_at) update.newsletter_opt_in_at = trx.fn.now();
      // An archived contact who writes again becomes active again.
      if (contact.archived_at) Object.assign(update, { archived_at: null, archived_by: null });
      // A new inquiry from a Closed contact reopens them.
      if (contact.contact_status_id === statuses.closed) {
        update.contact_status_id = statuses.new;
        await trx('contact_status_history').insert({ contact_id: contact.id, from_status_id: statuses.closed, to_status_id: statuses.new });
      }
      if (Object.keys(update).length) await trx('contact').where({ id: contact.id }).update(update);
    } else {
      [contact] = await trx('contact')
        .insert({
          first_name: values.firstName,
          last_name: values.lastName,
          email: values.email,
          phone: values.phone || null,
          job_title: values.jobTitle || null,
          organization_id: organizationId,
          region_id: values.regionId,
          contact_status_id: statuses.new,
          newsletter_opt_in_at: values.newsletter ? trx.fn.now() : null,
        })
        .returning('*');
      await trx('contact_status_history').insert({ contact_id: contact.id, from_status_id: null, to_status_id: statuses.new });
    }

    const [inquiry] = await trx('inquiry')
      .insert({
        contact_id: contact.id,
        inquiry_type_id: values.typeId,
        giving_range_id: values.givingRangeId,
        academic_program: values.academicProgram || null,
        message: values.message,
        source_page: values.sourcePage,
        contact_consent_at: trx.fn.now(),
      })
      .returning('id');
    if (values.pillarIds.length) await trx('inquiry_pillar').insert(values.pillarIds.map((pillar_id) => ({ inquiry_id: inquiry.id, pillar_id })));
    if (values.supportTypeIds.length) await trx('inquiry_support_type').insert(values.supportTypeIds.map((support_type_id) => ({ inquiry_id: inquiry.id, support_type_id })));
    await audit.log(req, { action: 'create', table: 'crm.inquiry', recordId: inquiry.id, userId: null, summary: `New inquiry from the public form (${values.sourcePage})`, trx });
    return { inquiryId: inquiry.id, contactId: contact.id };
  });

  // Not awaited: the visitor gets their confirmation page straight away.
  afterCreate(result.inquiryId).catch((err) => console.error(`Inquiry ${result.inquiryId} follow-up failed: ${err.message}`));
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
  if (!result.ok) return null;

  const d = result.data;
  const byCode = (list, code) => (list.find((x) => x.code === code) || {}).id || null;
  const row = {
    inquiry_id: inquiryId,
    ai_call_id: result.callId,
    suggested_inquiry_type_id: byCode(types, d.inquiry_type),
    suggested_pillar_id: byCode(pillars, d.pillar),
    suggested_likely_value_id: byCode(values, d.likely_value),
    suggested_is_spam: Boolean(d.is_spam),
    suggested_owner_user_id: d.owner_id || null,
    decision: 'pending',
  };
  await knex('ai_triage').insert(row).onConflict('inquiry_id').merge();
  // The spam flag takes effect at once so staff are not emailed about junk.
  // Staff can clear it, and that counts as an override.
  if (row.suggested_is_spam) await knex('inquiry').where({ id: inquiryId }).update({ is_spam: true });
  return { ...row, reason: d.reason };
}

/** Sets a contact's owner and emails them. Pass req for the audit log (null for automatic assignment). */
async function assignOwner(contactId, ownerId, req, { inquiryId = null, automatic = false } = {}) {
  const contact = await knex('contact').where({ id: contactId }).first();
  if (!contact) return;
  const owner = ownerId ? await knex('staff_user').where({ id: ownerId, is_active: true }).first() : null;
  await knex('contact').where({ id: contactId }).update({ owner_user_id: owner ? owner.id : null });
  await audit.log(req, {
    action: 'update',
    table: 'crm.contact',
    recordId: contactId,
    userId: req && req.user ? req.user.id : null,
    summary: owner ? `${automatic ? 'Automatically assigned' : 'Assigned'} ${contact.first_name} ${contact.last_name} to ${owner.first_name} ${owner.last_name}` : `Removed the owner of ${contact.first_name} ${contact.last_name}`,
    changes: { owner_user_id: [contact.owner_user_id, owner ? owner.id : null] },
  });
  if (owner) await notifyOwner(owner, contact, inquiryId, automatic ? 'A new inquiry was assigned to you' : 'An inquiry was assigned to you');
}

async function notifyOwner(owner, contact, inquiryId, subject) {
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
  await email.send({ to: owner.email, ...message, contactId: contact.id, inquiryId });
  await knex('contact_note').insert({ contact_id: contact.id, author_user_id: null, body: `${owner.first_name} ${owner.last_name} was notified by email.` });
}

// The background steps after an inquiry is saved.
//
// reuseTriage: true is for "This is not spam" (v0.4, CRM-09). The inquiry was
// triaged when it arrived and its follow-up was skipped because it was
// flagged as spam; now staff cleared the flag, so the skipped steps run
// without asking the AI again (which could flag it as spam a second time).
// Each step is skipped if its email already went out, so clearing the flag
// twice never sends a second auto-reply or a second owner notice.
async function afterCreate(inquiryId, { reuseTriage = false } = {}) {
  const triage = reuseTriage ? await knex('ai_triage').where({ inquiry_id: inquiryId }).first() : await runTriage(inquiryId);
  const inquiry = await loadInquiry(inquiryId);
  if (!inquiry || inquiry.is_spam) return; // no auto-reply and no owner email for spam
  const alreadySent = async (type) => reuseTriage && Boolean(await knex('email_message').where({ inquiry_id: inquiryId, email_type: type }).whereNot({ status: 'failed' }).first('id'));

  if (!(await alreadySent('auto_reply'))) {
    const receipt = await renderEmail('auto_reply', { firstName: inquiry.first_name, message: inquiry.message });
    await email.send({ to: inquiry.email, ...receipt, contactId: inquiry.contact_id, inquiryId });
    await knex('contact_note').insert({ contact_id: inquiry.contact_id, author_user_id: null, body: 'Auto-reply sent to submitter.' });
  }

  const contact = await knex('contact').where({ id: inquiry.contact_id }).first();
  if (contact.owner_user_id) {
    const owner = await knex('staff_user').where({ id: contact.owner_user_id, is_active: true }).first();
    if (owner && !(await alreadySent('owner_notification'))) await notifyOwner(owner, contact, inquiryId, 'New inquiry from one of your contacts');
    return;
  }
  const candidates = (await ownerCandidates()).map((o) => o.id);
  const suggested = triage && candidates.includes(triage.suggested_owner_user_id) ? triage.suggested_owner_user_id : null;
  const fallback = candidates.includes(inquiry.default_owner_user_id) ? inquiry.default_owner_user_id : null;
  const ownerId = suggested || fallback;
  if (ownerId) await assignOwner(contact.id, ownerId, null, { inquiryId, automatic: true });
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
  await knex.transaction(async (trx) => {
    await trx('ai_triage').where({ id: triage.id }).update({ ...final, decision: 'accepted', decided_by: req.user.id, decided_at: trx.fn.now() });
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
 */
async function recordTriageOverride(inquiryId, override, userId) {
  const triage = await knex('ai_triage').where({ inquiry_id: inquiryId }).first();
  if (!triage) return;
  const row = { ...triage };
  // Fields staff have not looked at yet keep the AI's value.
  if (triage.decision === 'pending') for (const f of TRIAGE_FIELDS) row[`final_${f}`] = triage[`suggested_${f}`];
  for (const [field, value] of Object.entries(override)) row[`final_${field}`] = value;
  const update = { decision: decisionFor(row), decided_by: userId, decided_at: knex.fn.now() };
  for (const f of TRIAGE_FIELDS) update[`final_${f}`] = row[`final_${f}`];
  await knex('ai_triage').where({ id: triage.id }).update(update);
}

module.exports = {
  formOptions,
  validate,
  create,
  runTriage,
  assignOwner,
  ownerCandidates,
  afterCreate,
  loadInquiry,
  businessDaysSince,
  acceptTriage,
  changeTriage,
  recordTriageOverride,
  OVERDUE_AFTER_DAYS: 5,
};
