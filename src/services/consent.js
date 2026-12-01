// Consent for people shown in photos or stories.
//
// Withdrawing consent takes effect immediately: the public views
// (report.v_publishable_photo, report.v_public_story) exclude anything
// linked to a person whose consent is withdrawn, and every image request is
// re-checked against those views (see routes/media.js).

const knex = require('../db/knex');
const audit = require('./audit');

/**
 * Records that a person withdrew consent. Returns the updated person row,
 * or null if there is no such person. Safe to call twice.
 */
async function withdraw(personId, req, reason = '') {
  const person = await knex('entry_person').where({ id: personId }).first();
  if (!person) return null;
  if (person.withdrawn_at) return person;
  const [updated] = await knex('entry_person')
    .where({ id: personId })
    .update({ withdrawn_at: knex.fn.now(), withdrawn_by: req.user.id, withdrawal_reason: String(reason || '').trim().slice(0, 1000) || null })
    .returning('*');
  await audit.log(req, {
    action: 'withdraw_consent',
    table: 'field.entry_person',
    recordId: personId,
    summary: `Consent withdrawn for ${person.full_name}. Their photos and stories left the public site.`,
    changes: { withdrawn_at: [null, updated.withdrawn_at] },
  });
  return updated;
}

/** What a person's consent allows, as a short status for screens. */
function status(person) {
  if (person.withdrawn_at) return { code: 'withdrawn', ok: false, label: 'Consent withdrawn' };
  if (!person.consent_given_at) return { code: 'none', ok: false, label: 'No consent recorded' };
  if (person.is_child && !person.guardian_name) return { code: 'no_guardian', ok: false, label: 'Child without guardian consent' };
  return { code: 'ok', ok: true, label: person.is_child ? `Guardian consent: ${person.guardian_name}` : 'Consent recorded' };
}

/** Everyone recorded on an entry, with which photos they appear in. */
async function peopleForEntry(entryId) {
  const people = await knex('entry_person').where({ entry_id: entryId }).orderBy('full_name');
  const links = await knex('photo_person').whereIn('person_id', people.map((p) => p.id));
  return people.map((p) => ({ ...p, consent: status(p), photoIds: links.filter((l) => l.person_id === p.id).map((l) => l.photo_id) }));
}

module.exports = { withdraw, status, peopleForEntry };
