// Rules for field entries, shared by the phone sync API and the admin
// review screen so both validate exactly the same way. The phone runs the
// same checks before saving, but the server never trusts it.
//
// v0.4: every value is read through src/validation.js, so nothing is quietly
// converted ("0x10" is not 16, true is not 1, a consent time in year 9999 is
// not accepted). Each problem has a sentence for the admin form (`errors`)
// and a short stable code (`codes`) that the field app translates into the
// worker's language. The phone copies of these limits are in
// public/app/js/app.js (LIMITS, MIN_DATE): change them together.

const knex = require('../db/knex');
const v = require('../validation');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isUuid = (value) => typeof value === 'string' && UUID.test(value);

// Which numbers each entry type uses. Anything else is stored as NULL so a
// value typed under one type can never leak into another.
const FIELDS_BY_TYPE = {
  visit: ['people_served'],
  people_served: ['people_served'],
  business_metrics: ['employees', 'hours', 'monthly_revenue'],
  story: [],
};
const NUMBER_FIELDS = ['people_served', 'employees', 'hours', 'monthly_revenue'];
const LIMITS = { people_served: 1_000_000, employees: 100_000, hours: 99_999.9, monthly_revenue: 9_999_999_999.99 };
// Digits allowed after the decimal point: what the database column keeps.
// More would be rounded silently, so it is refused instead.
const DECIMALS = { people_served: 0, employees: 0, hours: 1, monthly_revenue: 2 };
const LABELS = { people_served: 'People served', employees: 'Employees', hours: 'Hours worked', monthly_revenue: 'Monthly revenue' };

const MIN_DATE = '2020-01-01';
const MIN_TIME = new Date('2020-01-01T00:00:00Z');
const HOUR = 60 * 60 * 1000;
const MAX_PEOPLE = 50; // people recorded with one entry
const MAX_PHOTOS = 10; // photos per entry (SEC-02); the photo route enforces it

/**
 * The number fields an entry type uses, or null when the type is not one of
 * ours. Object.hasOwn matters: "constructor" and "__proto__" are properties
 * of every object, and used to slip through as if they were entry types.
 */
function fieldsFor(typeCode) {
  return typeof typeCode === 'string' && Object.hasOwn(FIELDS_BY_TYPE, typeCode) ? FIELDS_BY_TYPE[typeCode] : null;
}

/**
 * Checks and tidies an entry.
 * input:   { project_id, entry_date, people_served, hours, employees,
 *            monthly_revenue, note, latitude, longitude }
 * project: the core.project row joined with its type code (project_type)
 * typeCode: entry type code
 * options.currentProjectId: the project the entry already has. A project that
 *   was deactivated later is still accepted when it is that one, so a change
 *   to a number does not force the worker to move the entry to another project.
 * Returns { values, errors, codes }: errors is { field: sentence } and codes
 * is { field: code } for the same fields.
 */
function validateEntry(input, project, typeCode, options = {}) {
  const errors = {};
  const codes = {};
  const values = {};
  const fail = (field, code, message) => {
    if (errors[field]) return; // keep the first problem per field
    errors[field] = message;
    codes[field] = code;
  };
  if (!input || typeof input !== 'object' || Array.isArray(input)) input = {};

  const keepsProject = project && options.currentProjectId && project.id === options.currentProjectId;
  if (!project || (!project.is_active && !keepsProject)) fail('project_id', 'project', 'Choose an active project.');

  const used = fieldsFor(typeCode);
  if (!used) fail('entry_type', 'entry_type', 'Choose an entry type.');
  else if (typeCode === 'business_metrics' && project && project.project_type !== 'business') {
    fail('entry_type', 'business_only', 'Business metrics can only be recorded for a business.');
  }

  // Phones in Honiara are up to a day ahead of the server clock (UTC+11), so
  // "not in the future" allows tomorrow's date as the server counts it.
  const day = v.date(input.entry_date, { min: MIN_DATE, max: v.dayFromNow(1), required: true });
  if (day.error) {
    if (typeof input.entry_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.entry_date) && input.entry_date < MIN_DATE && !/does not exist/.test(day.error)) {
      fail('entry_date', 'date_early', 'The date cannot be before January 1, 2020.');
    } else fail('entry_date', 'date', 'Enter a valid date that is not in the future.');
  } else values.entry_date = day.value;

  for (const field of NUMBER_FIELDS) {
    values[field] = null;
    if (!used || !used.includes(field)) continue;
    const decimals = DECIMALS[field];
    // Format first (plain digits, not negative), then the size, so each gets its own message.
    const n = v.number(input[field], { min: 0, max: Number.MAX_SAFE_INTEGER, decimals });
    if (n.error) {
      if (decimals === 0) fail(field, 'number_whole', `${LABELS[field]} must be a whole number of 0 or more.`);
      else fail(field, decimals === 1 ? 'number_tenths' : 'number_cents', `${LABELS[field]} must be a number of 0 or more, with at most ${decimals} ${decimals === 1 ? 'digit' : 'digits'} after the point.`);
    } else if (n.value !== null && n.value > LIMITS[field]) {
      fail(field, 'number_max', `${LABELS[field]} cannot be more than ${LIMITS[field].toLocaleString('en-US')}.`);
    } else values[field] = n.value === null ? null : n.value + 0; // + 0 turns "-0" into 0
  }

  const note = v.text(input.note, { max: 5000, multiline: true, label: 'the note' });
  if (note.error) fail('note', v.length(note.value) > 5000 ? 'note_long' : 'note_text', v.length(note.value) > 5000 ? 'Keep the note under 5,000 characters.' : note.error);
  values.note = note.value || null;

  // Required fields by type (team decision table).
  if (typeCode === 'visit' && !note.value) fail('note', 'visit_note', 'A visit needs a short note.');
  if (typeCode === 'story' && !note.value) fail('note', 'story_note', 'Write the story.');
  if (typeCode === 'people_served' && values.people_served === null) fail('people_served', 'people_served_required', 'Enter how many people were served.');
  if (typeCode === 'business_metrics') {
    for (const field of ['employees', 'hours', 'monthly_revenue']) {
      if (values[field] === null) fail(field, 'number_required', `${LABELS[field]} is required for business metrics.`);
    }
  }

  // GPS is optional: an entry without a fix still saves and syncs. Latitude
  // and longitude only make sense as a pair.
  const place = v.coordinates(input.latitude, input.longitude);
  if (place.error) {
    const pair = /both/.test(place.error);
    fail('location', pair ? 'location_pair' : 'location', pair ? 'Give both latitude and longitude, or neither.' : 'The location is not valid.');
  } else {
    values.latitude = place.value ? Number(place.value.latitude.toFixed(6)) : null;
    values.longitude = place.value ? Number(place.value.longitude.toFixed(6)) : null;
  }

  return { values, errors, codes };
}

/**
 * Checks the people recorded with an entry (for photos or a story).
 * Returns { people, errors[], codes[] } (matching positions). For a Story,
 * everyone must have consent.
 */
function validatePeople(list, typeCode) {
  const errors = [];
  const codes = [];
  const people = [];
  const fail = (code, message) => { errors.push(message); codes.push(code); };

  if (list === undefined) return { people, errors, codes };
  if (!Array.isArray(list)) { fail('people_list', 'People must be a list.'); return { people, errors, codes }; }
  if (list.length > MAX_PEOPLE) { fail('too_many_people', `An entry can have at most ${MAX_PEOPLE} people.`); return { people, errors, codes }; }

  const seen = new Set();
  // The phone records the consent time with its own clock, which may run a
  // little ahead of the server's. More than an hour ahead is not believable.
  const latestConsent = Date.now() + HOUR;
  for (const p of list) {
    // [null], ["x"], [5] and [[]] are not people.
    if (!p || typeof p !== 'object' || Array.isArray(p)) { fail('person_id', 'A person has no valid id.'); continue; }
    const id = isUuid(p.id) ? p.id.toLowerCase() : null;
    if (!id || seen.has(id)) fail('person_id', id ? 'The same person is listed twice.' : 'A person has no valid id.');
    if (id) seen.add(id);

    const name = v.text(p.name, { max: 100, required: true, label: 'a name' });
    if (name.error) fail('person_name', 'Every person needs a name of up to 100 characters.');
    const guardian = v.text(p.guardian_name, { max: 100, label: 'the guardian name' });
    if (guardian.error) fail('guardian_long', 'Keep the guardian name under 100 characters.');
    // Only a real yes or no: the text "false" used to count as yes.
    const childOk = p.is_child === undefined || p.is_child === null || typeof p.is_child === 'boolean';
    if (!childOk) fail('person_invalid', 'Say whether each person is a child with yes or no.');
    const isChild = p.is_child === true;

    let consentAt = null;
    const consent = v.timestamp(p.consent_given_at, { min: MIN_TIME, max: new Date(8.64e15), label: 'a consent time' });
    if (consent.error) fail('consent_time', 'A consent time is not valid.');
    else if (consent.value && consent.value.getTime() > latestConsent) fail('consent_future', 'A consent time is in the future.');
    else consentAt = consent.value;

    if (isChild && !guardian.value) fail('guardian_required', `${name.value || 'A child'} is a child, so a guardian name is required.`);
    if (typeCode === 'story' && !consentAt && !consent.error) fail('story_consent', `${name.value || 'Everyone'} in a story must have agreed before it is saved.`);
    people.push({ id, full_name: name.value, is_child: isChild, guardian_name: guardian.value || null, consent_given_at: consentAt });
  }
  return { people, errors, codes };
}

/**
 * The values only the field app sends with a new entry: when it was recorded
 * on the phone, and how many photos will follow.
 * Returns { values: { recorded_at, expected_photos }, errors, codes }.
 */
function validateSyncFields(input) {
  const errors = {};
  const codes = {};
  const values = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) input = {};

  // A phone with a wrong clock (1970, or years ahead) must be told, not
  // stored: the worker fixes the clock and sends the entry again. A missing
  // time is not a wrong time; the server's own clock is used for it.
  const at = v.timestamp(input.recorded_at, { min: MIN_TIME, label: 'the time the entry was recorded' });
  if (at.error) { errors.recorded_at = "The phone's date and time are not valid. Check the phone's clock."; codes.recorded_at = 'recorded_at'; }
  else values.recorded_at = at.value || new Date();

  // Up to 100 is believed (older copies of the app allowed more than 10
  // photos); the photo route still stores at most MAX_PHOTOS, so that is the
  // most the entry can expect.
  const photos = v.number(input.expected_photos, { min: 0, max: 100 });
  if (photos.error) { errors.expected_photos = 'The number of photos is not valid.'; codes.expected_photos = 'expected_photos'; }
  else values.expected_photos = Math.min(photos.value || 0, MAX_PHOTOS);

  return { values, errors, codes };
}

/**
 * The extra values of a change request: why, and which version of the entry
 * the phone last saw. Returns { values: { reason, base_version }, errors, codes }.
 */
function validateRequestFields(input) {
  const errors = {};
  const codes = {};
  const values = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) input = {};

  const reason = v.text(input.reason, { max: 2000, required: true, multiline: true, label: 'the reason' });
  if (reason.error) {
    const long = v.length(reason.value) > 2000;
    errors.reason = long ? 'Keep the reason under 2,000 characters.' : 'Say why the change is needed.';
    codes.reason = long ? 'reason_long' : 'reason';
  } else values.reason = reason.value;

  // Plain digits within the integer range: 3000000000 used to crash the insert.
  const base = v.toId(input.base_version);
  if (base === null) { errors.base_version = 'The entry version is not valid. Sync, then try again.'; codes.base_version = 'base_version'; }
  else values.base_version = base;

  return { values, errors, codes };
}

/** The project with its type and pillar codes, or undefined. Only a plain whole-number id finds one (not 1.5, "1e400" or true). */
function findProject(id) {
  return knex('project as p')
    .join('project_type as t', 't.id', 'p.project_type_id')
    .join('pillar as pl', 'pl.id', 'p.pillar_id')
    .where('p.id', v.toId(id) || 0)
    .first('p.*', 't.code as project_type', 'pl.code as pillar_code', 'pl.name as pillar_name');
}

/**
 * The earliest other entry with the same project, date and type (whoever
 * recorded it), ignoring rejected entries. Used to flag possible duplicates.
 */
async function findPossibleDuplicate(db, { id, projectId, entryDate, entryTypeId }) {
  const row = await db('field_entry as e')
    .join('review_status as rs', 'rs.id', 'e.review_status_id')
    .where({ 'e.project_id': projectId, 'e.entry_date': entryDate, 'e.entry_type_id': entryTypeId })
    .whereNot('e.id', id)
    .whereNot('rs.code', 'rejected')
    .orderBy('e.synced_at')
    .first('e.id');
  return row ? row.id : null;
}

// ---------------------------------------------------------------- waiting for review
// The ONE definition of "waiting for a reviewer" (v0.3). The Pending tab of
// Field Entries, its count and the sidebar badge all use it, so they can
// never disagree. An entry is waiting when either:
//   - the entry itself is Pending or Conflict, or
//   - it has a change request nobody has decided yet (request status
//     Pending or Conflict). A request that was merged or rejected is decided
//     and does not count, whatever the entry's own status, or
//   - it has a photo that arrived after the entry was approved and that no
//     reviewer has accepted or hidden yet (v0.4, SEC-02). The entry itself
//     stays Approved; only the new photo waits.
const UNDECIDED_REQUEST_CODES = ['pending', 'conflict'];
const WAITING_ENTRY_CODES = ['pending', 'conflict'];
const undecidedRequestSql = (entryAlias) =>
  `exists (select 1 from entry_edit_request r join edit_request_status s on s.id = r.status_id where r.entry_id = ${entryAlias}.id and s.code in ('pending', 'conflict'))`;
// A hidden photo is decided (it can never be public), so it no longer waits.
const newPhotoSql = (entryAlias) =>
  `exists (select 1 from photo np where np.entry_id = ${entryAlias}.id and np.needs_review and not np.is_hidden)`;

/** Narrows a query on field_entry (alias e) joined to review_status (alias rs) to entries waiting for review. */
function whereWaitingForReview(query, { entry = 'e', status = 'rs' } = {}) {
  return query.where((w) => w.whereIn(`${status}.code`, WAITING_ENTRY_CODES).orWhereRaw(undecidedRequestSql(entry)).orWhereRaw(newPhotoSql(entry)));
}

/** How many entries are waiting for review: the number on the sidebar badge and on the Pending tab with no search or filters. */
async function countWaitingForReview() {
  const row = await whereWaitingForReview(knex('field_entry as e').join('review_status as rs', 'rs.id', 'e.review_status_id')).count('* as n').first();
  return Number(row.n);
}

module.exports = { validateEntry, validatePeople, validateSyncFields, validateRequestFields, fieldsFor, MAX_PHOTOS, MAX_PEOPLE, LIMITS, findProject, findPossibleDuplicate, isUuid, FIELDS_BY_TYPE, NUMBER_FIELDS, LABELS, whereWaitingForReview, countWaitingForReview, UNDECIDED_REQUEST_CODES, newPhotoSql };
