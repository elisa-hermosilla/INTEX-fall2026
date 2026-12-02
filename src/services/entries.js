// Rules for field entries, shared by the phone sync API and the admin
// review screen so both validate exactly the same way. The phone runs the
// same checks before saving, but the server never trusts it.

const knex = require('../db/knex');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isUuid = (v) => typeof v === 'string' && UUID.test(v);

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
const LABELS = { people_served: 'People served', employees: 'Employees', hours: 'Hours worked', monthly_revenue: 'Monthly revenue' };

function toNumber(value, { integer }) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return NaN;
  if (integer && !Number.isInteger(n)) return NaN;
  return n;
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) return false;
  // Phones in Honiara are up to a day ahead of the server clock (UTC+11).
  return d.getTime() <= Date.now() + 36 * 60 * 60 * 1000 && value >= '2020-01-01';
}

/**
 * Checks and tidies an entry.
 * input:   { project_id, entry_date, people_served, hours, employees,
 *            monthly_revenue, note, latitude, longitude }
 * project: the core.project row joined with its type code (project_type)
 * typeCode: entry type code
 * Returns { values, errors } where errors is { field: message }.
 */
function validateEntry(input, project, typeCode) {
  const errors = {};
  const values = {};

  if (!project || !project.is_active) errors.project_id = 'Choose an active project.';
  if (!FIELDS_BY_TYPE[typeCode]) errors.entry_type = 'Choose an entry type.';
  else if (typeCode === 'business_metrics' && project && project.project_type !== 'business') {
    errors.entry_type = 'Business metrics can only be recorded for a business.';
  }

  if (!validDate(input.entry_date)) errors.entry_date = 'Enter a valid date that is not in the future.';
  else values.entry_date = input.entry_date;

  const used = FIELDS_BY_TYPE[typeCode] || [];
  for (const field of NUMBER_FIELDS) {
    if (!used.includes(field)) {
      values[field] = null;
      continue;
    }
    const n = toNumber(input[field], { integer: field === 'people_served' || field === 'employees' });
    if (Number.isNaN(n) || (n !== null && n > LIMITS[field])) errors[field] = `${LABELS[field]} must be a ${field === 'hours' || field === 'monthly_revenue' ? 'number' : 'whole number'} of 0 or more.`;
    else values[field] = n;
  }

  const note = typeof input.note === 'string' ? input.note.trim() : '';
  if (note.length > 5000) errors.note = 'Keep the note under 5,000 characters.';
  values.note = note || null;

  // Required fields by type (team decision table).
  if (typeCode === 'visit' && !note) errors.note = 'A visit needs a short note.';
  if (typeCode === 'story' && !note) errors.note = 'Write the story.';
  if (typeCode === 'people_served' && values.people_served === null && !errors.people_served) errors.people_served = 'Enter how many people were served.';
  if (typeCode === 'business_metrics') {
    for (const field of ['employees', 'hours', 'monthly_revenue']) {
      if (values[field] === null && !errors[field]) errors[field] = `${LABELS[field]} is required for business metrics.`;
    }
  }

  // GPS is optional: an entry without a fix still saves and syncs.
  const lat = toCoordinate(input.latitude, 90);
  const lng = toCoordinate(input.longitude, 180);
  if (lat === undefined || lng === undefined) errors.location = 'The location is not valid.';
  else if ((lat === null) !== (lng === null)) errors.location = 'Give both latitude and longitude, or neither.';
  else {
    values.latitude = lat;
    values.longitude = lng;
  }

  return { values, errors };
}

function toCoordinate(value, max) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || Math.abs(n) > max) return undefined;
  return Number(n.toFixed(6));
}

/**
 * Checks the people recorded with an entry (for photos or a story).
 * Returns { people, errors[] }. For a Story, everyone must have consent.
 */
function validatePeople(list, typeCode) {
  const errors = [];
  const people = [];
  if (list !== undefined && !Array.isArray(list)) return { people, errors: ['People must be a list.'] };
  for (const p of list || []) {
    const name = typeof p.name === 'string' ? p.name.trim() : '';
    const guardian = typeof p.guardian_name === 'string' ? p.guardian_name.trim() : '';
    const isChild = Boolean(p.is_child);
    const consentAt = p.consent_given_at ? new Date(p.consent_given_at) : null;
    if (!isUuid(p.id)) errors.push('A person has no valid id.');
    if (!name || name.length > 100) errors.push('Every person needs a name of up to 100 characters.');
    if (guardian.length > 100) errors.push('Keep the guardian name under 100 characters.');
    if (consentAt && Number.isNaN(consentAt.getTime())) errors.push('A consent time is not valid.');
    if (isChild && !guardian) errors.push(`${name || 'A child'} is a child, so a guardian name is required.`);
    if (typeCode === 'story' && !consentAt) errors.push(`${name || 'Everyone'} in a story must have agreed before it is saved.`);
    people.push({ id: p.id, full_name: name, is_child: isChild, guardian_name: guardian || null, consent_given_at: consentAt });
  }
  return { people, errors };
}

/** The project with its type and pillar codes, or undefined. */
function findProject(id) {
  return knex('project as p')
    .join('project_type as t', 't.id', 'p.project_type_id')
    .join('pillar as pl', 'pl.id', 'p.pillar_id')
    .where('p.id', Number(id) || 0)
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

module.exports = { validateEntry, validatePeople, findProject, findPossibleDuplicate, isUuid, FIELDS_BY_TYPE, NUMBER_FIELDS, LABELS, whereWaitingForReview, countWaitingForReview, UNDECIDED_REQUEST_CODES, newPhotoSql };
