// Field entry review: the queue, the review screen, reviewer edits, photos
// (hiding, and accepting ones that arrived after approval), duplicates, and
// change requests from the phone (including the conflict screen).
//
// Only Approved entries feed the public site (through the report views), so
// this is the gate between what field staff record and what donors see.
//
// Two rules run through every route that writes here (v0.4, Phase 5):
//
//   1. One decision at a time. Each decision opens a transaction, LOCKS the
//      entry row (and the change request row), reads the state again and
//      only then acts. Two reviewers pressing buttons in the same moment
//      therefore take turns, and the second is told "Already approved by
//      [name]" instead of silently overwriting the first (ENT-02).
//   2. Inside a transaction every query goes through `trx`. A lookup on the
//      shared pool from inside a transaction once froze the whole site
//      (LOAD-01).
//
// Consent is not withdrawn here any more (ENT-05): that happens only on
// Photos & Consent, behind a confirmation page.

const express = require('express');
const knex = require('../../db/knex');
const audit = require('../../services/audit');
const consent = require('../../services/consent');
const entries = require('../../services/entries');
const stale = require('../../services/stale');
const submitOnce = require('../../services/submit-once');
const v = require('../../validation');
const { errorTitle } = require('../../view-helpers');
const { requirePermission } = require('../../middleware/auth');

const router = express.Router();
const canReview = requirePermission('can_review_entries');
const { isUuid } = entries;
const OPEN_REQUEST = entries.UNDECIDED_REQUEST_CODES; // change requests still waiting for a reviewer
const WAITING = ['pending', 'conflict']; // entry statuses with no decision yet
const PAGE_SIZE = 50;

// The fields a reviewer or a change request may alter.
const EDITABLE = ['project_id', 'entry_date', 'people_served', 'hours', 'employees', 'monthly_revenue', 'note'];
const FIELD_LABELS = { project_id: 'Project', entry_date: 'Date', people_served: 'People served', hours: 'Hours worked', employees: 'Employees', monthly_revenue: 'Monthly revenue (SBD)', note: 'Note', latitude: 'Latitude', longitude: 'Longitude' };
// Digits allowed after the decimal point in each number field of the edit form.
const NUMBER_DECIMALS = { people_served: 0, employees: 0, hours: 1, monthly_revenue: 2 };

// The id of a lookup row by its code. Two rules, both from the deep test
// (LOAD-01): the answer is remembered, because lookup ids never change while
// the app runs; and inside a transaction the lookup goes through that
// transaction's own connection (pass `trx`). Using the shared pool there made
// each transaction hold one connection while waiting for a second, so more
// simultaneous approvals than pool connections froze the whole site.
const statusIds = new Map();
async function statusId(table, code, db = knex) {
  const key = `${table}:${code}`;
  if (!statusIds.has(key)) statusIds.set(key, (await db(table).where({ code }).first('id')).id);
  return statusIds.get(key);
}
const dateText = (d) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : d ? String(d).slice(0, 10) : null);

// Values as comparable text, so 24 and "24.0" or two Date objects match.
function same(a, b) {
  const norm = (x) => (x === null || x === undefined || x === '' ? null : x instanceof Date ? dateText(x) : /^-?\d+(\.\d+)?$/.test(String(x)) ? String(Number(x)) : String(x));
  return norm(a) === norm(b);
}

function entryQuery(db = knex) {
  return db('field_entry as e')
    .join('project as p', 'p.id', 'e.project_id')
    .join('project_type as pt', 'pt.id', 'p.project_type_id')
    .join('pillar as pl', 'pl.id', 'p.pillar_id')
    .join('entry_type as et', 'et.id', 'e.entry_type_id')
    .join('review_status as rs', 'rs.id', 'e.review_status_id')
    .join('staff_user as u', 'u.id', 'e.recorded_by')
    .leftJoin('staff_user as rv', 'rv.id', 'e.reviewed_by')
    .leftJoin('staff_user as ea', 'ea.id', 'e.edited_after_approval_by')
    .select(
      'e.*',
      'p.name as project_name', 'p.village', 'pt.code as project_type', 'pl.name as pillar_name',
      'et.code as entry_type', 'et.label as entry_type_label', 'rs.code as status', 'rs.label as status_label',
      db.raw("u.first_name || ' ' || u.last_name as recorded_by_name"),
      db.raw("rv.first_name || ' ' || rv.last_name as reviewed_by_name"),
      db.raw("ea.first_name || ' ' || ea.last_name as edited_after_approval_by_name")
    );
}

// Everything the review screen shows for one entry. Pass `db` inside a transaction.
async function loadEntry(id, db = knex) {
  if (!isUuid(id)) return null;
  const entry = await entryQuery(db).where('e.id', id).first();
  if (!entry) return null;
  const [photos, people, assigned, requests, duplicate] = await Promise.all([
    db('photo').where({ entry_id: id }).orderBy('created_at'),
    consent.peopleForEntry(id, db),
    db('user_assignment').where({ user_id: entry.recorded_by, project_id: entry.project_id }).first('id'),
    // Every change request for this entry, newest first. The separate Change
    // Requests list is gone (v0.2), so the entry page is where the history lives.
    db('entry_edit_request as r')
      .join('edit_request_status as s', 's.id', 'r.status_id')
      .join('staff_user as u', 'u.id', 'r.requested_by')
      .where('r.entry_id', id)
      .orderBy('r.requested_at', 'desc')
      .select('r.id', 'r.reason', 'r.requested_at', 's.code as status', 's.label as status_label', db.raw("u.first_name || ' ' || u.last_name as requested_by_name")),
    entry.possible_duplicate_of_id ? entryQuery(db).where('e.id', entry.possible_duplicate_of_id).first() : null,
  ]);

  // Whether each photo may be published, by the same rule as the public
  // view (consent.photoState explains it): hidden and unreviewed photos are
  // out, and so is any photo where someone it shows, or may show, lacks consent.
  entry.photos = photos.map((ph) => {
    const shown = people.filter((p) => p.photoIds.includes(ph.id));
    const state = consent.photoState(ph, shown, people);
    return { ...ph, people: shown, state, blockers: state.blockers, publishable: ph.upload_status === 'uploaded' && !ph.is_hidden && !ph.needs_review && state.ok };
  });
  entry.people = people;
  entry.assigned = Boolean(assigned);
  entry.requests = requests;
  entry.openRequests = requests.filter((r) => OPEN_REQUEST.includes(r.status));
  // A flag pointing at an entry that was rejected since is no longer a question.
  entry.duplicate = duplicate && duplicate.status !== 'rejected' ? duplicate : null;
  entry.photosReceived = photos.filter((ph) => ph.upload_status === 'uploaded').length;
  // Photos that arrived after approval and still wait for a reviewer (SEC-02).
  entry.newPhotos = entry.photos.filter((ph) => ph.needs_review && !ph.is_hidden);
  return entry;
}

// ---------------------------------------------------------------- double submits
// Every decision form carries a one-time token (<%- onceField() %>). The
// first request with a token does the work; a repeat (double click, Back
// button, retry) is sent to wherever the first one ended up. `work` returns
// the address to redirect to.
async function once(req, res, fallback, work) {
  const token = req.body._once;
  const claim = await submitOnce.claim(token);
  if (claim.repeat) return res.redirect(303, claim.result || fallback);
  let to;
  try {
    to = await work();
  } catch (err) {
    await submitOnce.release(token); // nothing happened, so the form may be sent again
    throw err;
  }
  await submitOnce.finish(token, to);
  return res.redirect(303, to);
}

// ---------------------------------------------------------------- list
// One list with three tabs (v0.2). Change requests no longer have their own
// list: an entry with a waiting change request shows in Pending with a
// "Change request" or "Conflict" badge, whatever the entry's own status.
// Since v0.4 an approved entry with a photo that arrived after approval is
// there too, with a "New photos" badge.
//
// "Pending" means waiting for a reviewer. That rule lives in one place,
// services/entries.js (whereWaitingForReview), and the sidebar badge counts
// with the same function.
const TABS = ['pending', 'approved', 'rejected'];

// The tab, search, filters and page, read from the address. The detail page
// gets the same values so "Back to list" and Previous / Next follow the same
// list. (?status= is the older name for ?tab= and still works.) Ids go
// through the shared checks, so ?project=1e99 is simply "no filter" (ERR-02).
function listContext(query) {
  const raw = typeof query.tab === 'string' ? query.tab : typeof query.status === 'string' ? query.status : '';
  return {
    tab: TABS.includes(raw) ? raw : 'pending',
    q: v.stripControl(query.q).trim().slice(0, 100),
    project: v.toId(query.project) || '',
    by: v.toId(query.by) || '',
    type: v.toSmallId(query.type) || '',
    page: v.toId(query.page, { max: 100000 }) || 1,
  };
}

function listQuery(ctx, tab = ctx.tab, db = knex) {
  const query = entryQuery(db);
  if (tab === 'pending') entries.whereWaitingForReview(query);
  else query.where('rs.code', tab);
  if (ctx.project) query.where('e.project_id', ctx.project);
  if (ctx.by) query.where('e.recorded_by', ctx.by);
  if (ctx.type) query.where('e.entry_type_id', ctx.type);
  if (ctx.q) query.where((w) => w.whereILike('e.note', `%${ctx.q}%`).orWhereILike('p.name', `%${ctx.q}%`));
  return query;
}

// Newest upload first; the id breaks ties so the order never shuffles between pages.
const ordered = (query) => query.orderBy([{ column: 'e.synced_at', order: 'desc' }, { column: 'e.id', order: 'asc' }]);
const countOf = async (query) => Number((await query.clearSelect().count('* as n').first()).n);

router.get('/entries', async (req, res) => {
  const ctx = listContext(req.query);
  const [list, counts, projects, staff, types] = await Promise.all([
    // 50 rows a page (LOAD-09). Before v0.4 only the newest 200 could be reached at all.
    ordered(listQuery(ctx))
      .limit(PAGE_SIZE)
      .offset((ctx.page - 1) * PAGE_SIZE)
      .select(
        knex.raw("(select count(*)::int from photo ph where ph.entry_id = e.id and ph.upload_status = 'uploaded') as photos_received"),
        knex.raw('(select count(*)::int from photo np where np.entry_id = e.id and np.needs_review and not np.is_hidden) as new_photos'),
        // The waiting change request, if any: the row opens it directly.
        knex.raw("(select r.id from entry_edit_request r join edit_request_status s on s.id = r.status_id where r.entry_id = e.id and s.code in ('pending', 'conflict') order by (s.code = 'conflict') desc, r.requested_at limit 1) as open_request_id"),
        knex.raw("(select s.code from entry_edit_request r join edit_request_status s on s.id = r.status_id where r.entry_id = e.id and s.code in ('pending', 'conflict') order by (s.code = 'conflict') desc, r.requested_at limit 1) as open_request_status")
      ),
    Promise.all(TABS.map((tab) => countOf(listQuery(ctx, tab)))),
    knex('project').orderBy('name').select('id', 'name'),
    knex('staff_user as u').whereExists(knex('field_entry as f').whereRaw('f.recorded_by = u.id')).orderBy('u.first_name').select('u.id', 'u.first_name', 'u.last_name'),
    knex('entry_type').orderBy('sort_order').select('id', 'label'),
  ]);
  const tabCounts = Object.fromEntries(TABS.map((tab, i) => [tab, counts[i]]));
  const total = tabCounts[ctx.tab];

  res.render('admin/entries/index', {
    title: 'Field Entries',
    section: 'entries',
    ctx,
    list,
    counts: tabCounts,
    pager: { page: ctx.page, pageSize: PAGE_SIZE, total, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) },
    projects,
    staff,
    types,
    filtersOpen: req.query.filters === 'open',
  });
});

// Where one entry sits in the list it was opened from, and its neighbors.
// Asked of the database (the rows just before and just after it in the list's
// order), so Previous / Next work across the whole list, however long it is;
// before v0.4 the first 500 ids were loaded and anything later had no neighbors.
async function neighbors(ctx, entryId) {
  const here = await listQuery(ctx).where('e.id', entryId).clearSelect().first('e.id');
  if (!here) return { position: 0, total: 0, prevId: null, nextId: null, page: 1 };
  // The list order is "synced_at newest first, then id". "Before" = sorts earlier in that order.
  const at = '(select s.synced_at from field_entry s where s.id = ?)';
  const before = (q) => q.whereRaw(`(e.synced_at > ${at} or (e.synced_at = ${at} and e.id < ?))`, [entryId, entryId, entryId]);
  const after = (q) => q.whereRaw(`(e.synced_at < ${at} or (e.synced_at = ${at} and e.id > ?))`, [entryId, entryId, entryId]);
  const [total, ahead, prev, next] = await Promise.all([
    countOf(listQuery(ctx)),
    countOf(before(listQuery(ctx))),
    before(listQuery(ctx)).clearSelect().orderBy([{ column: 'e.synced_at', order: 'asc' }, { column: 'e.id', order: 'desc' }]).first('e.id'),
    after(listQuery(ctx)).clearSelect().orderBy([{ column: 'e.synced_at', order: 'desc' }, { column: 'e.id', order: 'asc' }]).first('e.id'),
  ]);
  return { position: ahead + 1, total, prevId: prev ? prev.id : null, nextId: next ? next.id : null, page: Math.floor(ahead / PAGE_SIZE) + 1 };
}

// One entry on its own full page. When it was opened from the list, the
// address carries the tab, search and filters, so the page can offer "Back
// to list" and Previous / Next in the same order as the list.
router.get('/entries/:id', async (req, res, next) => {
  const entry = await loadEntry(req.params.id);
  if (!entry) return next();
  const ctx = listContext(req.query);
  return res.render('admin/entries/show', {
    title: `${entry.project_name}: ${entry.entry_type_label}`,
    section: 'entries',
    entry,
    ctx,
    nav: await neighbors(ctx, entry.id),
    labels: FIELD_LABELS,
  });
});

const inside = (value) => typeof value === 'string' && value.startsWith('/admin/') && !value.includes('//') && !value.includes('\\');
const back = (req, id) => (inside(req.body.return_to) ? req.body.return_to : `/admin/entries/${id}`);
// After approving or rejecting from the Pending list, the reviewer moves
// straight on to the next entry in the list (the form names it in "after").
const afterDecision = (req, id) => (inside(req.body.after) ? req.body.after : back(req, id));

// ---------------------------------------------------------------- decisions
// Locks one entry for the rest of the transaction and returns it as it is
// NOW. Anyone else deciding the same entry waits here until this
// transaction ends, then reads what it did.
async function lockEntry(trx, id) {
  await trx.raw('select 1 from field_entry where id = ? for update', [id]);
  return entryQuery(trx).where('e.id', id).first();
}

// The decision form says which status the reviewer was looking at
// (seen_status). If the entry has been approved or rejected since, the
// reviewer decided on something that is no longer true: they are told who
// got there first, and nothing changes. A form without the field (an old
// page) is treated as "was looking at an undecided entry".
function alreadyDecided(entry, req) {
  const seen = typeof req.body.seen_status === 'string' ? req.body.seen_status : 'pending';
  if (!['approved', 'rejected'].includes(entry.status) || seen === entry.status) return null;
  return `Already ${entry.status} by ${entry.reviewed_by_name || 'another reviewer'}. Nothing was changed.`;
}

// Flags, or clears the flag on, one entry after its project or date changed
// or after another entry left the picture (ENT-10). Rejected entries are
// never flagged: they do not count, so they cannot double count.
async function refreshDuplicateFlag(trx, entryId) {
  const entry = await trx('field_entry as e').join('review_status as rs', 'rs.id', 'e.review_status_id').where('e.id', entryId).first('e.id', 'e.project_id', 'e.entry_date', 'e.entry_type_id', 'e.possible_duplicate_of_id', 'rs.code as status');
  if (!entry) return;
  const other = entry.status === 'rejected' ? null : await entries.findPossibleDuplicate(trx, { id: entry.id, projectId: entry.project_id, entryDate: entry.entry_date, entryTypeId: entry.entry_type_id });
  if (other !== entry.possible_duplicate_of_id) await trx('field_entry').where({ id: entry.id }).update({ possible_duplicate_of_id: other });
}

// When an entry is rejected, entries flagged as its possible duplicate have
// nothing left to be a duplicate of (unless a third entry matches).
async function refreshFlagsPointingAt(trx, entryId) {
  const flagged = await trx('field_entry').where({ possible_duplicate_of_id: entryId }).select('id');
  for (const row of flagged) await refreshDuplicateFlag(trx, row.id);
}

router.post('/entries/:id/approve', canReview, async (req, res, next) => {
  if (!isUuid(req.params.id)) return next();
  const note = v.text(req.body.review_note, { max: 2000, label: 'the note to field staff' });
  return once(req, res, `/admin/entries/${req.params.id}`, async () => {
    const outcome = await knex.transaction(async (trx) => {
      const entry = await lockEntry(trx, req.params.id);
      if (!entry) return { missing: true };
      if (note.error) return { entry, error: note.error };
      const decided = alreadyDecided(entry, req);
      if (decided) return { entry, error: decided };
      if (entry.status === 'approved') return { entry, error: `This entry is already approved (by ${entry.reviewed_by_name || 'a reviewer'}).` };
      const conflict = await trx('entry_edit_request as r').join('edit_request_status as s', 's.id', 'r.status_id').where({ 'r.entry_id': entry.id, 's.code': 'conflict' }).first('r.id');
      if (conflict) return { entry, error: 'This entry has a conflicting change request. Resolve it before approving.' };
      // A possible duplicate must be decided first, or both entries would count (ENT-10).
      if (entry.possible_duplicate_of_id) {
        const other = await trx('field_entry as o').join('review_status as rs', 'rs.id', 'o.review_status_id').where('o.id', entry.possible_duplicate_of_id).first('rs.code as status');
        if (other && other.status !== 'rejected') return { entry, error: 'This entry may be a duplicate of another one. Choose "Not a duplicate" or "Reject as duplicate" first.' };
        await trx('field_entry').where({ id: entry.id }).update({ possible_duplicate_of_id: null });
      }
      await trx('field_entry').where({ id: entry.id }).update({ review_status_id: await statusId('review_status', 'approved', trx), reviewed_by: req.user.id, reviewed_at: trx.fn.now(), review_note: note.value || null, edited_after_approval_at: null, edited_after_approval_by: null });
      await audit.log(req, { action: 'approve_entry', table: 'field.field_entry', recordId: entry.id, summary: `Approved ${entry.entry_type_label} for ${entry.project_name} (${dateText(entry.entry_date)})`, changes: { status: [entry.status, 'approved'] }, trx });
      return { entry, ok: true };
    });
    if (outcome.missing) return '/admin/entries';
    if (outcome.error) {
      req.flash('error', outcome.error);
      return back(req, outcome.entry.id);
    }
    req.flash('success', `Approved: ${outcome.entry.entry_type_label} for ${outcome.entry.project_name}. It now counts toward the public results.`);
    return afterDecision(req, outcome.entry.id);
  });
});

router.post('/entries/:id/reject', canReview, async (req, res, next) => {
  if (!isUuid(req.params.id)) return next();
  // The worker sees this note on their phone, so a reason is required.
  const note = v.text(req.body.review_note, { max: 2000, required: true, label: 'a note to the field worker saying why the entry is rejected' });
  return once(req, res, `/admin/entries/${req.params.id}`, async () => {
    const outcome = await knex.transaction(async (trx) => {
      const entry = await lockEntry(trx, req.params.id);
      if (!entry) return { missing: true };
      if (note.error) return { entry, error: note.error };
      const decided = alreadyDecided(entry, req);
      if (decided) return { entry, error: decided };
      if (entry.status === 'rejected') return { entry, error: `This entry is already rejected (by ${entry.reviewed_by_name || 'a reviewer'}).` };
      await trx('field_entry').where({ id: entry.id }).update({ review_status_id: await statusId('review_status', 'rejected', trx), reviewed_by: req.user.id, reviewed_at: trx.fn.now(), review_note: note.value });
      await audit.log(req, { action: 'reject_entry', table: 'field.field_entry', recordId: entry.id, summary: `Rejected ${entry.entry_type_label} for ${entry.project_name}: ${note.value}`, changes: { status: [entry.status, 'rejected'] }, trx });
      await refreshFlagsPointingAt(trx, entry.id);
      return { entry, ok: true };
    });
    if (outcome.missing) return '/admin/entries';
    if (outcome.error) {
      req.flash('error', outcome.error);
      return back(req, outcome.entry.id);
    }
    req.flash('success', `Rejected: ${outcome.entry.entry_type_label} for ${outcome.entry.project_name}. The worker will see your note after their next sync.`);
    return afterDecision(req, outcome.entry.id);
  });
});

// Flagged duplicates: reject one as a duplicate, or clear the flag. Only for
// an entry that IS flagged; "Reject as duplicate" only while the entry is
// still waiting for a decision. (Before v0.4 this address rejected any
// entry it was pointed at, flagged or not, approved or not.)
router.post('/entries/:id/duplicate', canReview, async (req, res, next) => {
  if (!isUuid(req.params.id)) return next();
  const decision = req.body.decision;
  if (decision !== 'reject' && decision !== 'keep') return res.status(400).render('error', { title: 'Not understood', heading: 'That choice is not one of the two', message: 'Choose "Not a duplicate" or "Reject as duplicate" on the entry page.' });
  return once(req, res, `/admin/entries/${req.params.id}`, async () => {
    const outcome = await knex.transaction(async (trx) => {
      const entry = await lockEntry(trx, req.params.id);
      if (!entry) return { missing: true };
      if (!entry.possible_duplicate_of_id) return { entry, error: 'This entry is not flagged as a possible duplicate, so there is nothing to decide.' };
      if (decision === 'keep') {
        await trx('field_entry').where({ id: entry.id }).update({ possible_duplicate_of_id: null });
        await audit.log(req, { action: 'update', table: 'field.field_entry', recordId: entry.id, summary: 'Marked as not a duplicate', changes: { possible_duplicate_of_id: [entry.possible_duplicate_of_id, null] }, trx });
        return { entry, message: 'Marked as not a duplicate.' };
      }
      if (!WAITING.includes(entry.status)) return { entry, error: `Already ${entry.status} by ${entry.reviewed_by_name || 'another reviewer'}. To reject it now, use Reject with a note.` };
      await trx('field_entry').where({ id: entry.id }).update({ review_status_id: await statusId('review_status', 'rejected', trx), reviewed_by: req.user.id, reviewed_at: trx.fn.now(), review_note: 'Duplicate of another entry for the same project, date and type.' });
      await audit.log(req, { action: 'reject_entry', table: 'field.field_entry', recordId: entry.id, summary: `Rejected as a duplicate of entry ${entry.possible_duplicate_of_id}`, changes: { status: [entry.status, 'rejected'] }, trx });
      await refreshFlagsPointingAt(trx, entry.id);
      return { entry, message: 'Rejected as a duplicate.' };
    });
    if (outcome.missing) return '/admin/entries';
    req.flash(outcome.error ? 'error' : 'success', outcome.error || outcome.message);
    return back(req, outcome.entry.id);
  });
});

// ---------------------------------------------------------------- reviewer edits
async function editOptions(entry) {
  const projects = await knex('project').where({ is_active: true }).orWhere({ id: entry.project_id }).orderBy('name').select('id', 'name', 'latitude', 'longitude', 'is_active');
  return { projects };
}

function renderEdit(res, entry, options, { values, errors = {}, bigChanges = [], staleRows = null, status = 200 }) {
  return res.status(status).render('admin/entries/edit', { title: errorTitle('Edit entry', errors), section: 'entries', entry, values, errors, bigChanges, stale: staleRows, staleWho: null, ...options });
}

router.get('/entries/:id/edit', canReview, async (req, res, next) => {
  const entry = await loadEntry(req.params.id);
  if (!entry) return next();
  return renderEdit(res, entry, await editOptions(entry), { values: { ...entry, entry_date: dateText(entry.entry_date) } });
});

// Number fields that changed by more than ten times in either direction
// (12 to 999999, or 500 to 5): almost always a slip of the finger, and on an
// approved entry it changes the public totals at once (ENT-03). The form
// asks for a second look before saving. From nothing or zero, anything above
// ten counts.
function bigNumberChanges(entry, after) {
  const out = [];
  for (const field of entries.NUMBER_FIELDS) {
    const from = entry[field] === null || entry[field] === undefined ? null : Number(entry[field]);
    const to = after[field] === null || after[field] === undefined ? null : Number(after[field]);
    if (from === null || to === null || from === to) continue;
    const low = Math.max(Math.min(from, to), 1);
    if (Math.max(from, to) > low * 10) out.push({ field, label: FIELD_LABELS[field], from, to });
  }
  return out;
}

router.post('/entries/:id/edit', canReview, async (req, res, next) => {
  const entry = await loadEntry(req.params.id);
  if (!entry) return next();
  const options = await editOptions(entry);
  const typed = { ...req.body };
  const fail = (extra) => renderEdit(res, entry, options, { values: typed, status: 400, ...extra });

  const found = await entries.findProject(v.toId(req.body.project_id));
  // An entry recorded for a project that was deactivated later keeps that
  // project unless the reviewer picks another one; only a CHANGE of project
  // must be to an active one.
  const project = found && found.id === entry.project_id ? { ...found, is_active: true } : found;
  // currentProjectId: an entry keeps its own project even if that project was
  // deactivated since, so it can still be corrected.
  const { values, errors } = entries.validateEntry(req.body, project, entry.entry_type, { currentProjectId: entry.project_id });
  // Plain digits only (ERR-06): "0x10" and "1e3" are refused here whatever
  // the shared entry rules accept, using the one number check for the app.
  for (const field of entries.FIELDS_BY_TYPE[entry.entry_type] || []) {
    const checked = v.number(req.body[field], { max: 9_999_999_999, decimals: NUMBER_DECIMALS[field], label: FIELD_LABELS[field].toLowerCase() });
    if (checked.error && !errors[field]) errors[field] = checked.error;
  }
  if (Object.keys(errors).length) return fail({ errors });

  const after = { project_id: project.id, ...values };
  const fields = [...EDITABLE, 'latitude', 'longitude'];
  const diff = (from) => {
    const changes = {};
    for (const f of fields) if (!same(from[f], after[f])) changes[f] = [f === 'entry_date' ? dateText(from[f]) : from[f], after[f]];
    return changes;
  };
  if (Object.keys(diff(entry)).length === 0) {
    req.flash('success', 'No changes.');
    return res.redirect(`/admin/entries/${entry.id}`);
  }
  // A very large change needs the box checked (works without JavaScript:
  // the form comes back with the question in it).
  const bigChanges = bigNumberChanges(entry, after);
  if (bigChanges.length && !v.isChecked(req.body.confirm_big_change)) {
    return fail({ bigChanges, errors: { confirm_big_change: 'Check the box to confirm the large change, or correct the number.' } });
  }

  const outcome = await knex.transaction(async (trx) => {
    const now = await lockEntry(trx, entry.id);
    if (!now) return { missing: true };
    // Someone else saved this entry while the form was open: show both
    // versions instead of writing the form's old values over theirs.
    if (stale.isStale(now, req.body._version)) return { stale: now };
    const changes = diff(now);
    if (Object.keys(changes).length === 0) return { unchanged: true };
    // Every edit raises the version; change requests use it to detect conflicts.
    const update = { ...after, version: now.version + 1 };
    // The entry stays approved, but the page will say who changed it afterwards.
    if (now.status === 'approved') Object.assign(update, { edited_after_approval_at: trx.fn.now(), edited_after_approval_by: req.user.id });
    await trx('field_entry').where({ id: now.id }).update(update);
    changes.version = [now.version, now.version + 1];
    const names = Object.keys(changes).filter((k) => k !== 'version').map((k) => FIELD_LABELS[k]).join(', ');
    await audit.log(req, { action: 'update', table: 'field.field_entry', recordId: now.id, summary: `Reviewer edited ${names}${now.status === 'approved' ? ' on an approved entry' : ''}`, changes, trx });
    // A change request written against the old version is now a conflict.
    const pending = await statusId('edit_request_status', 'pending', trx);
    const conflict = await statusId('edit_request_status', 'conflict', trx);
    const hit = await trx('entry_edit_request').where({ entry_id: now.id, status_id: pending }).update({ status_id: conflict });
    if (hit && now.status === 'pending') await trx('field_entry').where({ id: now.id }).update({ review_status_id: await statusId('review_status', 'conflict', trx) });
    // The same project, date and type as another entry is a possible duplicate (ENT-10).
    if (changes.project_id || changes.entry_date) await refreshDuplicateFlag(trx, now.id);
    return { saved: true, approved: now.status === 'approved' };
  });
  if (outcome.missing) return next();
  if (outcome.stale) {
    const projectNames = Object.fromEntries(options.projects.map((p) => [String(p.id), p.name]));
    const show = (f) => ({ name: f, label: FIELD_LABELS[f], format: (x) => (f === 'project_id' ? projectNames[String(x)] || x : f === 'entry_date' ? dateText(x) : x) });
    const theirs = { ...outcome.stale, entry_date: dateText(outcome.stale.entry_date) };
    // The form is shown again holding what this person typed and the NEW version, so a second save goes through.
    return res.status(409).render('admin/entries/edit', { title: 'Edit entry', section: 'entries', entry: { ...entry, version: outcome.stale.version }, values: typed, errors: {}, bigChanges, stale: stale.compare(theirs, after, fields.filter((f) => f in after).map(show)), staleWho: null, ...options });
  }
  req.flash('success', outcome.unchanged ? 'No changes.' : `Entry updated. The change is recorded in the audit log.${outcome.approved ? ' The entry stays approved, and the page now shows that it was edited after approval.' : ''}`);
  return res.redirect(`/admin/entries/${entry.id}`);
});

// ---------------------------------------------------------------- photos
// Hide one photo without rejecting the whole entry (and show it again).
router.post('/photos/:id/hidden', canReview, async (req, res, next) => {
  if (!isUuid(req.params.id)) return next();
  const hide = req.body.hidden === '1';
  const photo = await knex.transaction(async (trx) => {
    const row = await trx('photo').where({ id: req.params.id }).forUpdate().first();
    if (!row || row.is_hidden === hide) return row;
    await trx('photo').where({ id: row.id }).update({ is_hidden: hide });
    await audit.log(req, { action: 'update', table: 'core.photo', recordId: row.id, summary: hide ? `Hid a photo from the public site${row.needs_review ? ' (it arrived after the entry was approved)' : ''}` : 'Made a hidden photo available again', changes: { is_hidden: [row.is_hidden, hide] }, trx });
    return row;
  });
  if (!photo) return next();
  req.flash('success', hide ? 'Photo hidden. It will never appear publicly.' : photo.needs_review ? 'Photo is no longer hidden. It arrived after approval, so it still needs to be accepted before it can be public.' : 'Photo is no longer hidden.');
  return res.redirect(photo.entry_id ? back(req, photo.entry_id) : inside(req.body.return_to) ? req.body.return_to : '/admin/stories/consent');
});

// Accept a photo that arrived after its entry was approved (SEC-02). Until
// a reviewer does this (or hides it) the photo is not public, and the entry
// shows in the Pending tab with a "New photos" badge.
router.post('/photos/:id/accept', canReview, async (req, res, next) => {
  if (!isUuid(req.params.id)) return next();
  const result = await knex.transaction(async (trx) => {
    const row = await trx('photo').where({ id: req.params.id }).forUpdate().first();
    if (!row) return null;
    if (!row.needs_review) return { row, already: true };
    await trx('photo').where({ id: row.id }).update({ needs_review: false, reviewed_at: trx.fn.now(), reviewed_by: req.user.id });
    await audit.log(req, { action: 'accept_photo', table: 'core.photo', recordId: row.id, summary: 'Accepted a photo that arrived after its entry was approved', changes: { needs_review: [true, false], entry_id: row.entry_id }, trx });
    return { row };
  });
  if (!result) return next();
  req.flash('success', result.already ? 'That photo was already accepted.' : 'Photo accepted. It can appear publicly if nobody in it lacks consent.');
  return res.redirect(back(req, result.row.entry_id));
});

// ---------------------------------------------------------------- change requests
function requestQuery(db = knex) {
  return db('entry_edit_request as r')
    .join('edit_request_status as s', 's.id', 'r.status_id')
    .join('field_entry as e', 'e.id', 'r.entry_id')
    .join('project as p', 'p.id', 'e.project_id')
    .join('entry_type as et', 'et.id', 'e.entry_type_id')
    .join('staff_user as u', 'u.id', 'r.requested_by')
    .leftJoin('staff_user as rv', 'rv.id', 'r.resolved_by')
    .select('r.*', 's.code as status', 's.label as status_label', 'p.name as project_name', 'et.label as entry_type_label', 'et.code as entry_type', 'e.version as entry_version',
      db.raw("u.first_name || ' ' || u.last_name as requested_by_name"), db.raw("rv.first_name || ' ' || rv.last_name as resolved_by_name"));
}

// The separate Change Requests list was merged into the Pending tab (v0.2).
// Old links and bookmarks land there.
router.get('/edit-requests', (req, res) => res.redirect(301, '/admin/entries?tab=pending'));

// The entry's values as they were at an earlier version, rebuilt by undoing
// the audited edits made since. This is the "original" on the conflict screen.
async function valuesAtVersion(entry, version, db = knex) {
  const original = {};
  EDITABLE.forEach((f) => { original[f] = entry[f]; });
  const edits = await db('audit_log').where({ schema_name: 'field', table_name: 'field_entry', record_id: entry.id }).whereIn('action', ['update', 'merge_request']).orderBy('id', 'desc');
  for (const edit of edits) {
    const changes = edit.changes || {};
    if (!changes.version || changes.version[1] <= version) continue;
    for (const f of EDITABLE) if (changes[f]) original[f] = changes[f][0];
  }
  return original;
}

// One change request with its entry and the field-by-field comparison. Pass `db` inside a transaction.
async function loadRequest(id, db = knex) {
  if (!isUuid(id)) return null;
  const request = await requestQuery(db).where('r.id', id).first();
  if (!request) return null;
  const entry = await loadEntry(request.entry_id, db);
  const projects = Object.fromEntries((await db('project').select('id', 'name')).map((p) => [p.id, p.name]));
  const isConflict = request.status === 'conflict';
  const original = isConflict ? await valuesAtVersion(entry, request.base_version, db) : null;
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

// Locks the request and its entry (always the entry first, so two
// transactions can never wait on each other) and returns both as they are
// now. Returns null when there is no such request.
async function lockRequest(trx, id) {
  if (!isUuid(id)) return null;
  const head = await trx('entry_edit_request').where({ id }).first('entry_id');
  if (!head) return null;
  await trx.raw('select 1 from field_entry where id = ? for update', [head.entry_id]);
  await trx.raw('select 1 from entry_edit_request where id = ? for update', [id]);
  return loadRequest(id, trx);
}

// What the second reviewer is told when the request was decided a moment ago (ENT-02).
function requestDecided(request) {
  const how = request.status === 'merged' ? 'accepted' : request.status === 'rejected' ? 'rejected' : request.status_label.toLowerCase();
  return `Already decided by ${request.resolved_by_name || 'another reviewer'}: the request was ${how}. Nothing was changed.`;
}

// Applies chosen values to the entry and closes the request, inside the caller's transaction.
async function applyRequest(trx, req, data, chosen, summary, note) {
  const { request, entry } = data;
  const changes = {};
  for (const f of EDITABLE) if (f in chosen && !same(entry[f], chosen[f])) changes[f] = [f === 'entry_date' ? dateText(entry[f]) : entry[f], chosen[f]];
  const update = {};
  Object.keys(changes).forEach((f) => { update[f] = changes[f][1]; });
  const valuesChanged = Object.keys(update).length > 0;
  if (valuesChanged) {
    update.version = entry.version + 1;
    changes.version = [entry.version, entry.version + 1];
    // An approved entry stays approved and public results update by
    // themselves; the page shows that it was changed after approval (ENT-03).
    if (entry.status === 'approved') Object.assign(update, { edited_after_approval_at: trx.fn.now(), edited_after_approval_by: req.user.id });
  }
  // An entry held as "Conflict" goes back to the review queue. So does a
  // REJECTED entry whose change request was accepted: the worker corrected
  // it, so a reviewer should look at it again (ENT-11). Before v0.4 it kept
  // the new values but stayed rejected, with no hint anywhere.
  // Any OTHER request still waiting on this entry was written against the
  // values that just changed, so it becomes a conflict, and while one is
  // open the entry itself stays held as "Conflict".
  const pendingId = await statusId('edit_request_status', 'pending', trx);
  const conflictId = await statusId('edit_request_status', 'conflict', trx);
  if (valuesChanged) await trx('entry_edit_request').where({ entry_id: entry.id, status_id: pendingId }).whereNot({ id: request.id }).update({ status_id: conflictId });
  const otherConflict = await trx('entry_edit_request').where({ entry_id: entry.id, status_id: conflictId }).whereNot({ id: request.id }).first('id');
  if (entry.status === 'conflict' || entry.status === 'rejected' || (entry.status === 'pending' && otherConflict)) {
    const to = otherConflict ? 'conflict' : 'pending';
    if (to !== entry.status) {
      update.review_status_id = await statusId('review_status', to, trx);
      changes.status = [entry.status, to];
    }
    if (entry.status === 'rejected') Object.assign(update, { reviewed_by: null, reviewed_at: null, review_note: null });
  }
  if (Object.keys(update).length) await trx('field_entry').where({ id: entry.id }).update(update);
  await trx('entry_edit_request').where({ id: request.id }).update({ status_id: await statusId('edit_request_status', 'merged', trx), resolved_by: req.user.id, resolved_at: trx.fn.now(), resolution_note: note || null });
  await audit.log(req, { action: 'merge_request', table: 'field.field_entry', recordId: entry.id, summary, changes: { ...changes, request_id: request.id }, trx });
  if (changes.project_id || changes.entry_date || changes.status) await refreshDuplicateFlag(trx, entry.id);
  return { returnedToQueue: entry.status === 'rejected' };
}

router.post('/edit-requests/:id/accept', canReview, async (req, res, next) => {
  if (!isUuid(req.params.id)) return next();
  const page = `/admin/edit-requests/${req.params.id}`;
  return once(req, res, page, async () => {
    const outcome = await knex.transaction(async (trx) => {
      const data = await lockRequest(trx, req.params.id);
      if (!data) return { missing: true };
      const { request, entry } = data;
      if (request.status === 'conflict') return { error: 'This request conflicts with a later change. Choose which value to keep for each field.' };
      if (request.status !== 'pending') return { error: requestDecided(request) };
      // The entry changed after the phone wrote the request: nothing is
      // overwritten silently. Turn it into a conflict for a per-field decision.
      if (request.base_version !== entry.version) {
        await trx('entry_edit_request').where({ id: request.id }).update({ status_id: await statusId('edit_request_status', 'conflict', trx) });
        return { error: 'This entry changed after the request was written. Choose which value to keep for each field.' };
      }
      const chosen = {};
      data.rows.forEach((row) => { chosen[row.field] = request[row.field]; });
      const applied = await applyRequest(trx, req, data, chosen, `Accepted a change request from ${request.requested_by_name}: ${request.reason || ''}`.trim(), null);
      return { ok: true, ...applied };
    });
    if (outcome.missing) return '/admin/entries?tab=pending';
    if (outcome.error) {
      req.flash('error', outcome.error);
      return page;
    }
    req.flash('success', `Change accepted. The entry was updated and the worker will see the result after their next sync.${outcome.returnedToQueue ? ' The entry had been rejected, so it is back in Pending for a new decision.' : ''}`);
    return '/admin/entries?tab=pending';
  });
});

router.post('/edit-requests/:id/reject', canReview, async (req, res, next) => {
  if (!isUuid(req.params.id)) return next();
  const page = `/admin/edit-requests/${req.params.id}`;
  const note = v.text(req.body.resolution_note, { max: 2000, required: true, label: 'a note to the field worker saying why the change is not accepted' });
  return once(req, res, page, async () => {
    const outcome = await knex.transaction(async (trx) => {
      const data = await lockRequest(trx, req.params.id);
      if (!data) return { missing: true };
      const { request, entry } = data;
      if (!OPEN_REQUEST.includes(request.status)) return { error: requestDecided(request) };
      if (note.error) return { error: note.error };
      // Rejected requests are kept, so the worker's proposed values are never lost.
      await trx('entry_edit_request').where({ id: request.id }).update({ status_id: await statusId('edit_request_status', 'rejected', trx), resolved_by: req.user.id, resolved_at: trx.fn.now(), resolution_note: note.value });
      // The entry leaves "Conflict" only when no other conflicting request is still waiting.
      if (entry.status === 'conflict') {
        const other = await trx('entry_edit_request as r').join('edit_request_status as s', 's.id', 'r.status_id').where({ 'r.entry_id': entry.id, 's.code': 'conflict' }).whereNot('r.id', request.id).first('r.id');
        if (!other) await trx('field_entry').where({ id: entry.id }).update({ review_status_id: await statusId('review_status', 'pending', trx) });
      }
      await audit.log(req, { action: 'reject_request', table: 'field.entry_edit_request', recordId: request.id, summary: `Rejected a change request from ${request.requested_by_name}: ${note.value}`, trx });
      return { ok: true };
    });
    if (outcome.missing) return '/admin/entries?tab=pending';
    if (outcome.error) {
      req.flash('error', outcome.error);
      return page;
    }
    req.flash('success', 'Change request rejected. The worker will see your note.');
    return '/admin/entries?tab=pending';
  });
});

// Conflict: the reviewer picks, field by field, the current or the requested value.
router.post('/edit-requests/:id/resolve', canReview, async (req, res, next) => {
  if (!isUuid(req.params.id)) return next();
  const page = `/admin/edit-requests/${req.params.id}`;
  return once(req, res, page, async () => {
    const outcome = await knex.transaction(async (trx) => {
      const data = await lockRequest(trx, req.params.id);
      if (!data) return { missing: true };
      const { request, entry } = data;
      if (request.status === 'pending') return { error: 'This request is not a conflict. Accept or reject it.' };
      if (request.status !== 'conflict') return { error: requestDecided(request) };
      // The reviewer chose between the values the page showed. If the entry
      // was edited again since, those are not the values on offer any more.
      if (typeof req.body.entry_version === 'string' && req.body.entry_version !== String(entry.version)) {
        return { error: 'This entry was changed again while you were choosing. Check the values below and choose again.' };
      }
      const chosen = {};
      const picked = [];
      for (const row of data.rows) {
        const pick = req.body[`pick_${row.field}`] === 'requested' ? 'requested' : 'current';
        chosen[row.field] = pick === 'requested' ? request[row.field] : entry[row.field];
        if (row.changed) picked.push(`${row.label}: kept the ${pick === 'requested' ? "worker's requested" : 'current'} value`);
      }
      const note = picked.join('; ') || 'No differences remained.';
      const applied = await applyRequest(trx, req, data, chosen, `Resolved a conflicting change request from ${request.requested_by_name}. ${note}`, note);
      return { ok: true, ...applied };
    });
    if (outcome.missing) return '/admin/entries?tab=pending';
    if (outcome.error) {
      req.flash('error', outcome.error);
      return page;
    }
    req.flash('success', `Conflict resolved. Both versions stay in the audit log.${outcome.returnedToQueue ? ' The entry had been rejected, so it is back in Pending for a new decision.' : ''}`);
    return '/admin/entries?tab=pending';
  });
});

module.exports = router;
