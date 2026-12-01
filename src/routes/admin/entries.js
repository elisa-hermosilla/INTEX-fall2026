// Field entry review: the queue, the review screen, reviewer edits, hiding
// photos, duplicates, consent withdrawal, and change requests from the phone
// (including the conflict screen).
//
// Only Approved entries feed the public site (through the report views), so
// this is the gate between what field staff record and what donors see.

const express = require('express');
const knex = require('../../db/knex');
const audit = require('../../services/audit');
const consent = require('../../services/consent');
const entries = require('../../services/entries');
const { requirePermission } = require('../../middleware/auth');

const router = express.Router();
const canReview = requirePermission('can_review_entries');
const { isUuid } = entries;

// The fields a reviewer or a change request may alter.
const EDITABLE = ['project_id', 'entry_date', 'people_served', 'hours', 'employees', 'monthly_revenue', 'note'];
const FIELD_LABELS = { project_id: 'Project', entry_date: 'Date', people_served: 'People served', hours: 'Hours worked', employees: 'Employees', monthly_revenue: 'Monthly revenue (SBD)', note: 'Note', latitude: 'Latitude', longitude: 'Longitude' };

const statusId = async (table, code) => (await knex(table).where({ code }).first('id')).id;
const dateText = (d) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : d ? String(d).slice(0, 10) : null);

// Values as comparable text, so 24 and "24.0" or two Date objects match.
function same(a, b) {
  const norm = (v) => (v === null || v === undefined || v === '' ? null : v instanceof Date ? dateText(v) : /^-?\d+(\.\d+)?$/.test(String(v)) ? String(Number(v)) : String(v));
  return norm(a) === norm(b);
}

function entryQuery() {
  return knex('field_entry as e')
    .join('project as p', 'p.id', 'e.project_id')
    .join('project_type as pt', 'pt.id', 'p.project_type_id')
    .join('pillar as pl', 'pl.id', 'p.pillar_id')
    .join('entry_type as et', 'et.id', 'e.entry_type_id')
    .join('review_status as rs', 'rs.id', 'e.review_status_id')
    .join('staff_user as u', 'u.id', 'e.recorded_by')
    .leftJoin('staff_user as rv', 'rv.id', 'e.reviewed_by')
    .select(
      'e.*',
      'p.name as project_name', 'p.village', 'pt.code as project_type', 'pl.name as pillar_name',
      'et.code as entry_type', 'et.label as entry_type_label', 'rs.code as status', 'rs.label as status_label',
      knex.raw("u.first_name || ' ' || u.last_name as recorded_by_name"),
      knex.raw("rv.first_name || ' ' || rv.last_name as reviewed_by_name")
    );
}

// Everything the review screen shows for one entry.
async function loadEntry(id) {
  if (!isUuid(id)) return null;
  const entry = await entryQuery().where('e.id', id).first();
  if (!entry) return null;
  const [photos, people, assigned, openRequests, duplicate] = await Promise.all([
    knex('photo').where({ entry_id: id }).orderBy('created_at'),
    consent.peopleForEntry(id),
    knex('user_assignment').where({ user_id: entry.recorded_by, project_id: entry.project_id }).first('id'),
    knex('entry_edit_request as r').join('edit_request_status as s', 's.id', 'r.status_id').where('r.entry_id', id).whereIn('s.code', ['pending', 'conflict']).select('r.id', 's.code as status'),
    entry.possible_duplicate_of_id ? entryQuery().where('e.id', entry.possible_duplicate_of_id).first() : null,
  ]);

  // A photo is publishable only if it is not hidden and nobody in it lacks consent.
  entry.photos = photos.map((ph) => {
    const shown = people.filter((p) => p.photoIds.includes(ph.id));
    const blockers = shown.filter((p) => !p.consent.ok);
    return { ...ph, people: shown, blockers, publishable: ph.upload_status === 'uploaded' && !ph.is_hidden && blockers.length === 0 };
  });
  entry.people = people;
  entry.assigned = Boolean(assigned);
  entry.openRequests = openRequests;
  entry.duplicate = duplicate;
  entry.photosReceived = photos.filter((ph) => ph.upload_status === 'uploaded').length;
  return entry;
}

// ---------------------------------------------------------------- queue
router.get('/entries', async (req, res) => {
  const tab = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
  const projectId = Number(req.query.project) || null;
  const byUser = Number(req.query.by) || null;
  const q = String(req.query.q || '').trim();

  const filter = (query) => {
    if (projectId) query.where('e.project_id', projectId);
    if (byUser) query.where('e.recorded_by', byUser);
    if (q) query.where((w) => w.whereILike('e.note', `%${q}%`).orWhereILike('p.name', `%${q}%`));
    return query;
  };
  // "Pending" also holds entries with a conflicting change request.
  const codes = tab === 'pending' ? ['pending', 'conflict'] : [tab];
  const list = await filter(entryQuery().whereIn('rs.code', codes))
    .orderBy('e.synced_at', 'desc')
    .limit(100)
    .select(knex.raw("(select count(*)::int from photo ph where ph.entry_id = e.id and ph.upload_status = 'uploaded') as photos_received"));

  const [counts, projects, staff, openRequests] = await Promise.all([
    knex('field_entry as e').join('review_status as rs', 'rs.id', 'e.review_status_id').groupBy('rs.code').select('rs.code', knex.raw('count(*)::int as n')),
    knex('project').orderBy('name').select('id', 'name'),
    knex('staff_user as u').whereExists(knex('field_entry as f').whereRaw('f.recorded_by = u.id')).orderBy('u.first_name').select('u.id', 'u.first_name', 'u.last_name'),
    knex('entry_edit_request as r').join('edit_request_status as s', 's.id', 'r.status_id').whereIn('s.code', ['pending', 'conflict']).count('* as n').first(),
  ]);
  const count = Object.fromEntries(counts.map((c) => [c.code, c.n]));

  // Master-detail: show the chosen entry, or the first in the list.
  const selectedId = isUuid(req.query.id) ? req.query.id : list[0] ? list[0].id : null;
  const entry = selectedId ? await loadEntry(selectedId) : null;

  res.render('admin/entries/index', {
    title: 'Field entry review',
    section: 'entries',
    tab,
    list,
    entry,
    projects,
    staff,
    filters: { status: tab, project: projectId || '', by: byUser || '', q },
    pendingCount: (count.pending || 0) + (count.conflict || 0),
    requestCount: Number(openRequests.n),
    labels: FIELD_LABELS,
  });
});

// The same review screen on its own page (linked from emails, the dashboard and the phone layout).
router.get('/entries/:id', async (req, res, next) => {
  const entry = await loadEntry(req.params.id);
  if (!entry) return next();
  return res.render('admin/entries/show', { title: `${entry.project_name}: ${entry.entry_type_label}`, section: 'entries', entry, labels: FIELD_LABELS });
});

const back = (req, id) => (typeof req.body.return_to === 'string' && req.body.return_to.startsWith('/admin/') ? req.body.return_to : `/admin/entries/${id}`);

// ---------------------------------------------------------------- decisions
router.post('/entries/:id/approve', canReview, async (req, res, next) => {
  const entry = await loadEntry(req.params.id);
  if (!entry) return next();
  if (entry.openRequests.some((r) => r.status === 'conflict')) {
    req.flash('error', 'This entry has a conflicting change request. Resolve it before approving.');
    return res.redirect(back(req, entry.id));
  }
  const note = String(req.body.review_note || '').trim().slice(0, 2000) || null;
  await knex.transaction(async (trx) => {
    await trx('field_entry').where({ id: entry.id }).update({ review_status_id: await statusId('review_status', 'approved'), reviewed_by: req.user.id, reviewed_at: trx.fn.now(), review_note: note });
    await audit.log(req, { action: 'approve_entry', table: 'field.field_entry', recordId: entry.id, summary: `Approved ${entry.entry_type_label} for ${entry.project_name} (${dateText(entry.entry_date)})`, changes: { status: [entry.status, 'approved'] }, trx });
  });
  req.flash('success', 'Entry approved. It now counts toward the public results.');
  return res.redirect(back(req, entry.id));
});

router.post('/entries/:id/reject', canReview, async (req, res, next) => {
  const entry = await loadEntry(req.params.id);
  if (!entry) return next();
  const note = String(req.body.review_note || '').trim().slice(0, 2000);
  // The worker sees this note on their phone, so a reason is required.
  if (!note) {
    req.flash('error', 'Write a note to the field worker saying why the entry is rejected.');
    return res.redirect(back(req, entry.id));
  }
  await knex.transaction(async (trx) => {
    await trx('field_entry').where({ id: entry.id }).update({ review_status_id: await statusId('review_status', 'rejected'), reviewed_by: req.user.id, reviewed_at: trx.fn.now(), review_note: note });
    await audit.log(req, { action: 'reject_entry', table: 'field.field_entry', recordId: entry.id, summary: `Rejected ${entry.entry_type_label} for ${entry.project_name}: ${note}`, changes: { status: [entry.status, 'rejected'] }, trx });
  });
  req.flash('success', 'Entry rejected. The worker will see your note after their next sync.');
  return res.redirect(back(req, entry.id));
});

// Flagged duplicates: reject one as a duplicate, or clear the flag.
router.post('/entries/:id/duplicate', canReview, async (req, res, next) => {
  const entry = await loadEntry(req.params.id);
  if (!entry) return next();
  if (req.body.decision === 'reject') {
    await knex.transaction(async (trx) => {
      await trx('field_entry').where({ id: entry.id }).update({ review_status_id: await statusId('review_status', 'rejected'), reviewed_by: req.user.id, reviewed_at: trx.fn.now(), review_note: 'Duplicate of another entry for the same project, date and type.' });
      await audit.log(req, { action: 'reject_entry', table: 'field.field_entry', recordId: entry.id, summary: `Rejected as a duplicate of entry ${entry.possible_duplicate_of_id}`, changes: { status: [entry.status, 'rejected'] }, trx });
    });
    req.flash('success', 'Rejected as a duplicate.');
  } else {
    await knex('field_entry').where({ id: entry.id }).update({ possible_duplicate_of_id: null });
    await audit.log(req, { action: 'update', table: 'field.field_entry', recordId: entry.id, summary: 'Marked as not a duplicate', changes: { possible_duplicate_of_id: [entry.possible_duplicate_of_id, null] } });
    req.flash('success', 'Marked as not a duplicate.');
  }
  return res.redirect(back(req, entry.id));
});

// ---------------------------------------------------------------- reviewer edits
async function editOptions() {
  return { projects: await knex('project').where({ is_active: true }).orderBy('name').select('id', 'name', 'latitude', 'longitude') };
}

router.get('/entries/:id/edit', canReview, async (req, res, next) => {
  const entry = await loadEntry(req.params.id);
  if (!entry) return next();
  return res.render('admin/entries/edit', { title: 'Edit entry', section: 'entries', entry, values: { ...entry, entry_date: dateText(entry.entry_date) }, errors: {}, ...(await editOptions()) });
});

router.post('/entries/:id/edit', canReview, async (req, res, next) => {
  const entry = await loadEntry(req.params.id);
  if (!entry) return next();
  const project = await entries.findProject(req.body.project_id);
  const { values, errors } = entries.validateEntry(req.body, project, entry.entry_type);
  if (Object.keys(errors).length) {
    return res.status(400).render('admin/entries/edit', { title: 'Edit entry', section: 'entries', entry, values: { ...req.body }, errors, ...(await editOptions()) });
  }
  const after = { project_id: project.id, ...values };
  const fields = [...EDITABLE, 'latitude', 'longitude'];
  const changes = {};
  for (const f of fields) if (!same(entry[f], after[f])) changes[f] = [f === 'entry_date' ? dateText(entry[f]) : entry[f], after[f]];
  if (Object.keys(changes).length === 0) {
    req.flash('success', 'Nothing was changed.');
    return res.redirect(`/admin/entries/${entry.id}`);
  }

  await knex.transaction(async (trx) => {
    // Every edit raises the version; change requests use it to detect conflicts.
    await trx('field_entry').where({ id: entry.id }).update({ ...after, version: entry.version + 1 });
    changes.version = [entry.version, entry.version + 1];
    await audit.log(req, { action: 'update', table: 'field.field_entry', recordId: entry.id, summary: `Reviewer edited ${Object.keys(changes).filter((k) => k !== 'version').map((k) => FIELD_LABELS[k]).join(', ')}`, changes, trx });
    // A change request written against the old version is now a conflict.
    const pending = await statusId('edit_request_status', 'pending');
    const conflict = await statusId('edit_request_status', 'conflict');
    const hit = await trx('entry_edit_request').where({ entry_id: entry.id, status_id: pending }).update({ status_id: conflict });
    if (hit && entry.status === 'pending') await trx('field_entry').where({ id: entry.id }).update({ review_status_id: await statusId('review_status', 'conflict') });
  });
  req.flash('success', 'Entry updated. The change is recorded in the audit log.');
  return res.redirect(`/admin/entries/${entry.id}`);
});

// ---------------------------------------------------------------- photos and consent
// Hide one photo without rejecting the whole entry (and show it again).
router.post('/photos/:id/hidden', canReview, async (req, res, next) => {
  if (!isUuid(req.params.id)) return next();
  const photo = await knex('photo').where({ id: req.params.id }).first();
  if (!photo) return next();
  const hide = req.body.hidden === '1';
  await knex('photo').where({ id: photo.id }).update({ is_hidden: hide });
  await audit.log(req, { action: 'update', table: 'core.photo', recordId: photo.id, summary: hide ? 'Hid a photo from the public site' : 'Made a hidden photo available again', changes: { is_hidden: [photo.is_hidden, hide] } });
  req.flash('success', hide ? 'Photo hidden. It will never appear publicly.' : 'Photo is no longer hidden.');
  return res.redirect(back(req, photo.entry_id));
});

router.post('/people/:id/withdraw', canReview, async (req, res, next) => {
  if (!isUuid(req.params.id)) return next();
  const person = await consent.withdraw(req.params.id, req, req.body.reason);
  if (!person) return next();
  req.flash('success', `Consent withdrawn for ${person.full_name}. Their photos and stories have left the public site.`);
  return res.redirect(back(req, person.entry_id));
});

// ---------------------------------------------------------------- change requests
function requestQuery() {
  return knex('entry_edit_request as r')
    .join('edit_request_status as s', 's.id', 'r.status_id')
    .join('field_entry as e', 'e.id', 'r.entry_id')
    .join('project as p', 'p.id', 'e.project_id')
    .join('entry_type as et', 'et.id', 'e.entry_type_id')
    .join('staff_user as u', 'u.id', 'r.requested_by')
    .leftJoin('staff_user as rv', 'rv.id', 'r.resolved_by')
    .select('r.*', 's.code as status', 's.label as status_label', 'p.name as project_name', 'et.label as entry_type_label', 'et.code as entry_type', 'e.version as entry_version',
      knex.raw("u.first_name || ' ' || u.last_name as requested_by_name"), knex.raw("rv.first_name || ' ' || rv.last_name as resolved_by_name"));
}

router.get('/edit-requests', async (req, res) => {
  const tab = req.query.status === 'resolved' ? 'resolved' : 'open';
  const list = await requestQuery()
    .whereIn('s.code', tab === 'open' ? ['pending', 'conflict'] : ['merged', 'rejected'])
    .orderBy('r.requested_at', 'desc')
    .limit(100);
  res.render('admin/entries/requests', { title: 'Change requests', section: 'entries', tab, list });
});

// The entry's values as they were at an earlier version, rebuilt by undoing
// the audited edits made since. This is the "original" on the conflict screen.
async function valuesAtVersion(entry, version) {
  const original = {};
  EDITABLE.forEach((f) => { original[f] = entry[f]; });
  const edits = await knex('audit_log').where({ schema_name: 'field', table_name: 'field_entry', record_id: entry.id }).whereIn('action', ['update', 'merge_request']).orderBy('id', 'desc');
  for (const edit of edits) {
    const changes = edit.changes || {};
    if (!changes.version || changes.version[1] <= version) continue;
    for (const f of EDITABLE) if (changes[f]) original[f] = changes[f][0];
  }
  return original;
}

async function loadRequest(id) {
  if (!isUuid(id)) return null;
  const request = await requestQuery().where('r.id', id).first();
  if (!request) return null;
  const entry = await loadEntry(request.entry_id);
  const projects = Object.fromEntries((await knex('project').select('id', 'name')).map((p) => [p.id, p.name]));
  const isConflict = request.status === 'conflict';
  const original = isConflict ? await valuesAtVersion(entry, request.base_version) : null;
  const show = (field, value) => (value === null || value === undefined || value === '' ? '' : field === 'project_id' ? projects[value] || `#${value}` : field === 'entry_date' ? dateText(value) : String(value));
  // One row per field the entry type uses, with what each side says.
  const used = ['project_id', 'entry_date', ...(entries.FIELDS_BY_TYPE[request.entry_type] || []), 'note'];
  const rows = used.map((field) => ({
    field,
    label: FIELD_LABELS[field],
    current: show(field, entry[field]),
    requested: show(field, request[field]),
    original: original ? show(field, original[field]) : null,
    changed: !same(entry[field], request[field]),
    currentChanged: original ? !same(original[field], entry[field]) : false,
  }));
  return { request, entry, rows };
}

router.get('/edit-requests/:id', async (req, res, next) => {
  const data = await loadRequest(req.params.id);
  if (!data) return next();
  return res.render('admin/entries/request', { title: 'Change request', section: 'entries', ...data });
});

// Applies chosen values to the entry and closes the request, in one transaction.
async function applyRequest(req, data, chosen, summary, note) {
  const { request, entry } = data;
  const changes = {};
  for (const f of EDITABLE) if (f in chosen && !same(entry[f], chosen[f])) changes[f] = [f === 'entry_date' ? dateText(entry[f]) : entry[f], chosen[f]];
  await knex.transaction(async (trx) => {
    const update = {};
    Object.keys(changes).forEach((f) => { update[f] = changes[f][1]; });
    if (Object.keys(update).length) {
      update.version = entry.version + 1;
      changes.version = [entry.version, entry.version + 1];
    }
    // An entry held as "Conflict" goes back to the review queue. An Approved
    // entry stays Approved, and public results update by themselves.
    if (entry.status === 'conflict') update.review_status_id = await statusId('review_status', 'pending');
    if (Object.keys(update).length) await trx('field_entry').where({ id: entry.id }).update(update);
    await trx('entry_edit_request').where({ id: request.id }).update({ status_id: await statusId('edit_request_status', 'merged'), resolved_by: req.user.id, resolved_at: trx.fn.now(), resolution_note: note || null });
    await audit.log(req, { action: 'merge_request', table: 'field.field_entry', recordId: entry.id, summary, changes: { ...changes, request_id: request.id }, trx });
  });
}

router.post('/edit-requests/:id/accept', canReview, async (req, res, next) => {
  const data = await loadRequest(req.params.id);
  if (!data) return next();
  const { request, entry } = data;
  if (request.status !== 'pending') return res.redirect(`/admin/edit-requests/${request.id}`);
  // The entry changed after the phone wrote the request: nothing is
  // overwritten silently. Turn it into a conflict for a per-field decision.
  if (request.base_version !== entry.version) {
    await knex('entry_edit_request').where({ id: request.id }).update({ status_id: await statusId('edit_request_status', 'conflict') });
    req.flash('error', 'This entry changed after the request was written. Choose which value to keep for each field.');
    return res.redirect(`/admin/edit-requests/${request.id}`);
  }
  const chosen = {};
  data.rows.forEach((row) => { chosen[row.field] = request[row.field]; });
  await applyRequest(req, data, chosen, `Accepted a change request from ${request.requested_by_name}: ${request.reason || ''}`.trim(), null);
  req.flash('success', 'Change accepted. The entry was updated and the worker will see the result after their next sync.');
  return res.redirect('/admin/edit-requests');
});

router.post('/edit-requests/:id/reject', canReview, async (req, res, next) => {
  const data = await loadRequest(req.params.id);
  if (!data) return next();
  const { request, entry } = data;
  if (!['pending', 'conflict'].includes(request.status)) return res.redirect(`/admin/edit-requests/${request.id}`);
  const note = String(req.body.resolution_note || '').trim().slice(0, 2000);
  if (!note) {
    req.flash('error', 'Write a note to the field worker saying why the change is not accepted.');
    return res.redirect(`/admin/edit-requests/${request.id}`);
  }
  await knex.transaction(async (trx) => {
    // Rejected requests are kept, so the worker's proposed values are never lost.
    await trx('entry_edit_request').where({ id: request.id }).update({ status_id: await statusId('edit_request_status', 'rejected'), resolved_by: req.user.id, resolved_at: trx.fn.now(), resolution_note: note });
    if (entry.status === 'conflict') await trx('field_entry').where({ id: entry.id }).update({ review_status_id: await statusId('review_status', 'pending') });
    await audit.log(req, { action: 'reject_request', table: 'field.entry_edit_request', recordId: request.id, summary: `Rejected a change request from ${request.requested_by_name}: ${note}`, trx });
  });
  req.flash('success', 'Change request rejected. The worker will see your note.');
  return res.redirect('/admin/edit-requests');
});

// Conflict: the reviewer picks, field by field, the current or the requested value.
router.post('/edit-requests/:id/resolve', canReview, async (req, res, next) => {
  const data = await loadRequest(req.params.id);
  if (!data) return next();
  const { request, entry } = data;
  if (request.status !== 'conflict') return res.redirect(`/admin/edit-requests/${request.id}`);
  const chosen = {};
  const picked = [];
  for (const row of data.rows) {
    const pick = req.body[`pick_${row.field}`] === 'requested' ? 'requested' : 'current';
    chosen[row.field] = pick === 'requested' ? request[row.field] : entry[row.field];
    if (row.changed) picked.push(`${row.label}: kept the ${pick === 'requested' ? "worker's requested" : 'current'} value`);
  }
  const note = picked.join('; ') || 'No differences remained.';
  await applyRequest(req, data, chosen, `Resolved a conflicting change request from ${request.requested_by_name}. ${note}`, note);
  req.flash('success', 'Conflict resolved. Both versions stay in the audit log.');
  return res.redirect('/admin/edit-requests');
});

module.exports = router;
