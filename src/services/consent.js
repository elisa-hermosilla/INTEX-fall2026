// Consent for people shown in photos or stories.
//
// Withdrawing consent takes effect immediately: the public views
// (report.v_publishable_photo, report.v_public_story) exclude anything
// linked to a person whose consent is withdrawn, and every image request is
// re-checked against those views (see routes/media.js).
//
// The views are the rule. The functions here that judge consent (status,
// photoState) only EXPLAIN that rule on admin screens, in the same words
// everywhere; they are written to match the views exactly (the migration
// 20261204000400 describes the rule, and tests/regressions/ent-04-consent
// compares what the screens say with what the views do).
//
// Consent has no history table. The audit log is the history: who withdrew
// and when, who recorded consent again, and the note saying how it was
// obtained (v0.4 decision, ENT-05).

const knex = require('../db/knex');
const audit = require('./audit');

/**
 * Records that a person withdrew consent. Returns the updated person row,
 * or null if there is no such person. Safe to call twice.
 */
async function withdraw(personId, req, reason = '') {
  return knex.transaction(async (trx) => {
    // Locked so two people pressing the button at once write one audit row.
    const person = await trx('entry_person').where({ id: personId }).forUpdate().first();
    if (!person) return null;
    if (person.withdrawn_at) return person;
    const [updated] = await trx('entry_person')
      .where({ id: personId })
      .update({ withdrawn_at: trx.fn.now(), withdrawn_by: req.user.id, withdrawal_reason: reason || null })
      .returning('*');
    await audit.log(req, {
      action: 'withdraw_consent',
      table: 'field.entry_person',
      recordId: personId,
      summary: `Consent withdrawn for ${person.full_name}. Their photos and stories left the public site.${reason ? ` Reason: ${reason}` : ''}`,
      changes: { withdrawn_at: [null, updated.withdrawn_at] },
      trx,
    });
    return updated;
  });
}

/**
 * Records consent (again) for a person: after a withdrawal made by mistake,
 * after the person changed their mind, or when consent was obtained later.
 *   note          how consent was obtained (required by the route)
 *   guardianName  for a child: the guardian who agreed
 * Sets a new consent time and clears the withdrawal. The earlier withdrawal
 * (who, when, why) stays readable in the audit log, as does this note.
 * Returns the updated person row, or null if there is no such person.
 */
async function recordAgain(personId, req, { note, guardianName = null }) {
  return knex.transaction(async (trx) => {
    const person = await trx('entry_person').where({ id: personId }).forUpdate().first();
    if (!person) return null;
    const update = { consent_given_at: trx.fn.now(), withdrawn_at: null, withdrawn_by: null, withdrawal_reason: null };
    if (person.is_child && guardianName) update.guardian_name = guardianName;
    const [updated] = await trx('entry_person').where({ id: personId }).update(update).returning('*');
    const changes = { consent_given_at: [person.consent_given_at, updated.consent_given_at], note };
    if (person.withdrawn_at) {
      changes.withdrawn_at = [person.withdrawn_at, null];
      changes.withdrawn_by = [person.withdrawn_by, null];
      if (person.withdrawal_reason) changes.withdrawal_reason = [person.withdrawal_reason, null];
    }
    if (update.guardian_name && update.guardian_name !== person.guardian_name) changes.guardian_name = [person.guardian_name, update.guardian_name];
    await audit.log(req, {
      action: 'record_consent',
      table: 'field.entry_person',
      recordId: personId,
      summary: `Consent recorded${person.withdrawn_at ? ' again' : ''} for ${person.full_name}. How it was obtained: ${note}`,
      changes,
      trx,
    });
    return updated;
  });
}

/**
 * Takes a person off a photo (the recovery tool for a wrong link, SEC-01):
 * the person stays on the entry, with their consent record untouched; only
 * the statement "this person is in this photo" is removed.
 * Returns { photo, person } or null when there was no such link.
 */
async function removeFromPhoto(photoId, personId, req, reason) {
  return knex.transaction(async (trx) => {
    const link = await trx('photo_person as pp')
      .join('entry_person as pe', 'pe.id', 'pp.person_id')
      .join('photo as ph', 'ph.id', 'pp.photo_id')
      .where({ 'pp.photo_id': photoId, 'pp.person_id': personId })
      .first('pe.full_name', 'ph.entry_id');
    if (!link) return null;
    const removed = await trx('photo_person').where({ photo_id: photoId, person_id: personId }).del();
    if (!removed) return null; // someone else removed it in the same moment
    await audit.log(req, {
      action: 'remove_person_from_photo',
      table: 'core.photo',
      recordId: photoId,
      summary: `Removed ${link.full_name} from a photo. Reason: ${reason}`,
      changes: { person_id: [personId, null], person_name: [link.full_name, null], reason },
      trx,
    });
    return { full_name: link.full_name, entry_id: link.entry_id };
  });
}

/**
 * What a person's consent allows, as a short status for screens. Matches
 * "lacks consent" in the database views: no consent time, a consent time in
 * the future, withdrawn, or a child with no guardian named.
 */
function status(person, now = new Date()) {
  if (person.withdrawn_at) return { code: 'withdrawn', ok: false, label: 'Consent withdrawn' };
  if (!person.consent_given_at) return { code: 'none', ok: false, label: 'No consent recorded' };
  if (new Date(person.consent_given_at).getTime() > now.getTime()) return { code: 'future', ok: false, label: 'Consent time is in the future, so it does not count yet' };
  if (person.is_child && !person.guardian_name) return { code: 'no_guardian', ok: false, label: 'Child without guardian consent' };
  return { code: 'ok', ok: true, label: person.is_child ? `Guardian consent: ${person.guardian_name}` : 'Consent recorded' };
}

/** Everyone recorded on an entry, with which photos they appear in. Pass `db` inside a transaction. */
async function peopleForEntry(entryId, db = knex) {
  const people = await db('entry_person').where({ entry_id: entryId }).orderBy('full_name');
  const links = people.length ? await db('photo_person').whereIn('person_id', people.map((p) => p.id)) : [];
  return people.map((p) => ({ ...p, consent: status(p), photoIds: links.filter((l) => l.person_id === p.id).map((l) => l.photo_id) }));
}

/**
 * Consent for ONE photo, in the words the screens use. The same rule as
 * report.v_publishable_photo (see the migration for the reasoning):
 *   - people linked to the photo: every one of them needs consent;
 *   - nobody linked, and the worker chose "No identifiable people": fine;
 *   - nobody linked and no such choice: we do not know who is in it, so it
 *     is treated as possibly showing anyone recorded on the entry.
 *
 * photo:        { no_people, entry_id }
 * linked:       the people linked to this photo (each with .consent)
 * entryPeople:  everyone recorded on the photo's entry (each with .consent)
 * Returns { kind, ok, label, blockers[] } where kind is
 *   'people' | 'no_people' | 'none_recorded' | 'unmarked'.
 */
function photoState(photo, linked, entryPeople) {
  if (linked.length) {
    const blockers = linked.filter((p) => !p.consent.ok);
    return { kind: 'people', ok: blockers.length === 0, label: '', blockers };
  }
  if (photo.no_people) return { kind: 'no_people', ok: true, label: 'No identifiable people', blockers: [] };
  if (!photo.entry_id || entryPeople.length === 0) return { kind: 'none_recorded', ok: true, label: 'No people recorded', blockers: [] };
  const blockers = entryPeople.filter((p) => !p.consent.ok);
  return {
    kind: 'unmarked',
    ok: blockers.length === 0,
    label: blockers.length ? 'Nobody was marked in this photo, so it counts as showing everyone on the entry' : 'Nobody was marked in this photo',
    blockers,
  };
}

module.exports = { withdraw, recordAgain, removeFromPhoto, status, peopleForEntry, photoState };
