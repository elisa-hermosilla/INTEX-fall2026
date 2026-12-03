// The field app (/app/): an offline-first Progressive Web App.
//
// The server's part is small on purpose:
//   GET  /app/            one app shell page (the same for everyone, so the
//                         service worker can cache it and open it offline)
//   GET  /app/sw.js       the service worker, with a version built from the
//                         app's files so any change produces a new cache
//   /app/api/*            the sync API the phone calls when it has signal
//
// Every write is idempotent: the phone makes the UUIDs, so sending the same
// entry or photo twice never creates a duplicate.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const knex = require('../../db/knex');
const audit = require('../../services/audit');
const images = require('../../services/images');
const accounts = require('../../services/accounts');
const entries = require('../../services/entries');
const validation = require('../../validation');
const config = require('../../config');

const router = express.Router();
const { isUuid } = entries;

const PUBLIC = path.join(__dirname, '..', '..', '..', 'public');

// Everything the app needs to run offline. The service worker downloads
// these on install; keep the list short so the first load stays small.
const PRECACHE = [
  '/app/',
  '/css/tokens.css',
  '/app/app.css',
  '/app/strings/en.js',
  '/app/strings/pis.js',
  '/app/js/db.js',
  '/app/js/sync.js',
  '/app/js/app.js',
  '/app/manifest.webmanifest',
  '/brand/icon-color-bordered.png',
  '/brand/icon-color-bordered@2x.png',
  '/brand/icon-color-lg.png',
  '/brand/icon-color-lg@2x.png',
  '/brand/icon-192.png',
];

// ---------------------------------------------------------------- shell + service worker
router.get('/', (req, res) => {
  // Someone signed in without the Field staff role has nothing to do here:
  // send them to the admin site instead of an app that would refuse them.
  // (Signed-out visitors still get the shell, which shows the sign-in link.)
  if (req.user && !req.user.hasFieldAccess && req.user.hasAdminAccess) return res.redirect('/admin');
  // No user data is rendered here: the page must be identical for everyone
  // and safe to cache on the phone.
  res.set('Cache-Control', 'no-cache');
  return res.render('app/shell');
});

// A fingerprint of every precached file plus the shell template. When any of
// them changes, the service worker file changes, the browser installs it in
// the background, and the new version takes over the next time the app opens.
function appVersion() {
  const hash = crypto.createHash('sha1');
  for (const url of PRECACHE.slice(1)) hash.update(fs.readFileSync(path.join(PUBLIC, url)));
  hash.update(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'views', 'app', 'shell.ejs')));
  hash.update(fs.readFileSync(path.join(__dirname, 'sw-template.js')));
  return hash.digest('hex').slice(0, 12);
}

router.get('/sw.js', (req, res) => {
  const source = fs
    .readFileSync(path.join(__dirname, 'sw-template.js'), 'utf8')
    .replace('__VERSION__', appVersion())
    .replace("'__PRECACHE__'", JSON.stringify(PRECACHE));
  // The worker's scope is "/app" (no slash at the end) so that the address
  // /app also opens offline (APP-07). A scope above the script's own folder
  // is only allowed when the server says so with this header.
  res.set({ 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/app' });
  res.send(source);
});

// ---------------------------------------------------------------- API guards
const api = express.Router();

// Why this phone's session stopped, when it was ended from somewhere else:
//   'revoked'         an admin ended the sign-in (a lost phone)
//   'password_reset'  the password was reset
//   'deactivated'     the account was deactivated
// The phone clears the worker's saved history when it hears one of these
// (SEC-11). auth.js knows the reason only on the first request after the
// session ended, and that one answer could be lost on a bad connection. So
// the reason is also looked up from the sign-in record, using the session id
// in the phone's cookie: the phone hears it on every try until it has acted.
const SESSION_COOKIE = 'srca.sid';
function cookieSessionId(req) {
  const header = req.get('cookie') || '';
  const part = header.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  if (!part) return null;
  let raw;
  try { raw = decodeURIComponent(part.slice(SESSION_COOKIE.length + 1)); } catch { return null; }
  // express-session writes "s:<id>.<signature>". Only an id this server
  // signed is looked up, so nobody can ask about a made-up session.
  const m = raw.match(/^s:([^.]+)\.(.+)$/);
  if (!m) return null;
  const expected = crypto.createHmac('sha256', config.sessionSecret).update(m[1]).digest('base64').replace(/=+$/, '');
  const given = Buffer.from(m[2]);
  const wanted = Buffer.from(expected);
  if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) return null;
  return m[1];
}

async function endedReason(req) {
  if (req.sessionEnded) return req.sessionEnded;
  const sid = cookieSessionId(req);
  if (!sid) return null;
  const row = await knex('sign_in as s')
    .join('staff_user as u', 'u.id', 's.user_id')
    .where('s.session_sid', sid)
    .orderBy('s.id', 'desc')
    .first('s.ended_at', 's.end_reason', 'u.is_active');
  if (!row) return null;
  if (!row.is_active) return 'deactivated';
  return row.ended_at ? row.end_reason || 'ended' : null;
}

api.use(async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  // Browsers will not let another site add this header to a request, which
  // is what protects the API from cross-site request forgery.
  if (req.get('x-requested-with') !== 'srca-app') return res.status(400).json({ error: 'bad_request' });
  // 401 tells the phone to keep everything queued and ask the worker to sign
  // in. "ended" adds why the session stopped, when someone else ended it.
  if (!req.user) {
    const ended = await endedReason(req);
    return res.status(401).json({ error: 'sign_in', ...(ended ? { ended } : {}) });
  }
  // Every API route is for Field staff only (v0.3). 403, not 401: signing in
  // again would not help. The phone keeps its queue and tries again later,
  // so nothing is lost if the role is given back.
  if (!req.user.hasFieldAccess) return res.status(403).json({ error: 'not_field' });
  // The phone says whose queue it is uploading. If a different person is
  // signed in, refuse, so entries are never recorded under the wrong name.
  // Only the exact id counts ("5", not "5.0" or "0x5").
  const claimed = req.get('x-srca-user');
  if (claimed && validation.toId(claimed) !== req.user.id) return res.status(401).json({ error: 'wrong_user' });
  return next();
});

// Answers a refused item. `fields` are sentences in English (for logs and
// older copies of the app); `codes` are what the app translates and shows.
function invalid(res, errors, codes) {
  return res.status(422).json({ error: 'invalid', fields: errors, codes });
}

async function codeMap(table) {
  const rows = await knex(table).select('id', 'code');
  return { byCode: Object.fromEntries(rows.map((r) => [r.code, r.id])), byId: Object.fromEntries(rows.map((r) => [r.id, r.code])) };
}

// ---------------------------------------------------------------- bootstrap
// Lookup data and the worker's recent history. The phone refreshes this on
// first sign-in and after every sync, so it works from saved data offline.
//
// It is sent on every sync over a slow connection, so it carries only what
// the app shows (LOAD-15): a project's description is sent only for the
// worker's own projects, the only ones with a project page in the app.
api.get('/bootstrap', async (req, res) => {
  const user = req.user;
  const assigned = (await knex('user_assignment').where({ user_id: user.id }).select('project_id')).map((r) => r.project_id);

  const projects = await knex('project as p')
    .join('project_type as t', 't.id', 'p.project_type_id')
    .join('pillar as pl', 'pl.id', 'p.pillar_id')
    .join('province as pr', 'pr.id', 'p.province_id')
    .where('p.is_active', true)
    .orderBy('p.name')
    .select('p.id', 'p.name', 'p.village', 'p.description', 't.code as type', 'pl.code as pillar', 'pl.name as pillar_name', 'pr.name as province');

  // What the phone keeps (APP-06): an entry for 30 days after it uploaded,
  // and longer (up to 90 days) while it is still waiting for a reviewer or
  // was decided in the last 30 days, so the worker always gets to see the
  // result. The project name comes with each entry because the list above
  // has only active projects, and an entry of a project that was deactivated
  // later must still show its name.
  const mine = await knex('field_entry as e')
    .join('entry_type as et', 'et.id', 'e.entry_type_id')
    .join('review_status as rs', 'rs.id', 'e.review_status_id')
    .join('project as p', 'p.id', 'e.project_id')
    .where('e.recorded_by', user.id)
    .andWhere((w) =>
      w.where('e.synced_at', '>', knex.raw("now() - interval '30 days'")).orWhere((late) =>
        late
          .where('e.synced_at', '>', knex.raw("now() - interval '90 days'"))
          .andWhere((open) => open.whereIn('rs.code', ['pending', 'conflict']).orWhere('e.reviewed_at', '>', knex.raw("now() - interval '30 days'")))
      )
    )
    .orderBy('e.recorded_at', 'desc')
    .select(
      'e.id', 'e.project_id', 'p.name as project_name', 'et.code as entry_type', 'e.entry_date', 'e.people_served', 'e.hours', 'e.employees', 'e.monthly_revenue',
      'e.note', 'e.latitude', 'e.longitude', 'e.recorded_at', 'e.synced_at', 'e.version', 'e.review_note', 'rs.code as status',
      knex.raw("(select count(*)::int from photo ph where ph.entry_id = e.id and ph.upload_status = 'uploaded') as photos_received"),
      knex.raw("(select count(*)::int from photo ph where ph.entry_id = e.id and ph.upload_status = 'uploaded' and ph.needs_review and not ph.is_hidden) as photos_in_review")
    );

  const requests = await knex('entry_edit_request as r')
    .join('edit_request_status as s', 's.id', 'r.status_id')
    .where('r.requested_by', user.id)
    .andWhere('r.requested_at', '>', knex.raw("now() - interval '90 days'"))
    .select('r.id', 'r.entry_id', 's.code as status', 'r.resolution_note', 'r.requested_at');

  await knex('staff_user').where({ id: user.id }).update({ last_synced_at: knex.fn.now() });

  res.json({
    serverTime: new Date().toISOString(),
    // roleCodes let the app show the role names in the worker's language;
    // roles (the English labels) stay for a role the app has no word for.
    user: { id: user.id, firstName: user.first_name, name: user.name, initials: user.initials, language: user.preferred_language, roles: user.roleLabels, roleCodes: user.roles, assignedCount: assigned.length, adminSite: user.hasAdminAccess },
    projects: projects.map((p) => {
      const mineToo = assigned.includes(p.id);
      return { id: p.id, name: p.name, village: p.village, province: p.province, type: p.type, pillar: p.pillar, pillar_name: p.pillar_name, assigned: mineToo, ...(mineToo && p.description ? { description: p.description } : {}) };
    }),
    entries: mine.map((e) => ({ ...e, entry_date: toIsoDate(e.entry_date), hours: num(e.hours), monthly_revenue: num(e.monthly_revenue), latitude: num(e.latitude), longitude: num(e.longitude) })),
    requests,
  });
});

const num = (v) => (v === null || v === undefined ? null : Number(v));
function toIsoDate(d) {
  if (typeof d === 'string') return d.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- entries
// PUT is used (not POST) because the phone chooses the id: sending the same
// entry again is a harmless repeat, which is what makes retries safe.
api.put('/entries/:id', async (req, res) => {
  const id = req.params.id.toLowerCase();
  if (!isUuid(id)) return res.status(400).json({ error: 'bad_id' });

  const existing = await knex('field_entry').where({ id }).first('recorded_by', 'version');
  if (existing) {
    // Already received on an earlier try: confirm without changing anything.
    if (existing.recorded_by === req.user.id) return res.json({ ok: true, already: true });
    return res.status(409).json({ error: 'id_in_use' });
  }

  // Every value goes through the shared checks (ERR-04, ERR-06). A value
  // that is wrong is answered with 422 and a code the app can translate; it
  // is never quietly turned into something else, and never reaches the
  // database to crash there.
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const typeCode = typeof body.entry_type === 'string' ? body.entry_type : '';
  const project = await entries.findProject(body.project_id);
  const { values, errors, codes } = entries.validateEntry(body, project, typeCode);
  const extra = entries.validateSyncFields(body);
  Object.assign(errors, extra.errors);
  Object.assign(codes, extra.codes);
  const people = entries.validatePeople(body.people, typeCode);
  if (people.errors.length) { errors.people = people.errors[0]; codes.people = people.codes[0]; }
  if (Object.keys(errors).length) return invalid(res, errors, codes);

  const types = await codeMap('entry_type');
  const pending = (await codeMap('review_status')).byCode.pending;
  const entryTypeId = types.byCode[typeCode];

  try {
    await knex.transaction(async (trx) => {
      const duplicateOf = await entries.findPossibleDuplicate(trx, { id, projectId: project.id, entryDate: values.entry_date, entryTypeId });
      await trx('field_entry').insert({
        id,
        project_id: project.id,
        entry_type_id: entryTypeId,
        ...values,
        // The server decides who recorded it, never the phone.
        recorded_by: req.user.id,
        recorded_at: extra.values.recorded_at,
        review_status_id: pending,
        possible_duplicate_of_id: duplicateOf,
        expected_photos: extra.values.expected_photos,
      });
      if (people.people.length) {
        const stored = await trx('entry_person').insert(people.people.map((p) => ({ ...p, entry_id: id }))).onConflict('id').ignore().returning('id');
        // A person id that already belongs to another entry used to be
        // dropped without a word, leaving the entry without that person (and
        // their consent). Refuse the whole entry instead; nothing is stored.
        if (stored.length !== people.people.length) {
          const err = new Error('person id in use');
          err.code = 'PERSON_IN_USE';
          throw err;
        }
      }
    });
  } catch (err) {
    // Two tries arriving at the same moment: the second finds the row there.
    if (err.code === '23505') return res.json({ ok: true, already: true });
    if (err.code === 'PERSON_IN_USE') return invalid(res, { people: 'A person has no valid id.' }, { people: 'person_id' });
    throw err;
  }
  await knex('staff_user').where({ id: req.user.id }).update({ last_synced_at: knex.fn.now() });
  return res.json({ ok: true });
});

// ---------------------------------------------------------------- photos
// One photo per request, sent as the raw image body and keyed by its UUID.
// An interrupted upload simply starts again; a completed one is never re-sent.
//
// The rules (v0.4, SEC-01 and SEC-02):
//   - The entry must be the signed-in worker's own.
//   - A photo id that already exists is accepted only when that photo belongs
//     to this same entry. Anything else is refused: a worker can never touch,
//     or attach people to, a photo they do not own.
//   - People can be linked to a photo only when they are recorded on the
//     same entry, and only while the photo has not been reviewed.
//   - At most MAX_PHOTOS photos per entry.
//   - A photo that arrives after the entry was approved is stored but marked
//     "needs review": it is not public until a reviewer accepts it.
//   - Every upload and every people link is written to the audit log.
const { MAX_PHOTOS } = entries; // 10; the entry form in the app has the same limit

api.put('/photos/:id', express.raw({ type: ['image/*', 'application/octet-stream'], limit: '8mb' }), async (req, res) => {
  const id = String(req.params.id).toLowerCase();
  const entryId = typeof req.query.entry === 'string' ? req.query.entry.toLowerCase() : '';
  if (!isUuid(id) || !isUuid(entryId)) return res.status(400).json({ error: 'bad_id' });
  // Who is in the photo: a list of person ids. Something in the list that is
  // not an id at all means the request is damaged, so the photo is refused
  // (and flagged on the phone) rather than stored without its people.
  if (req.query.people !== undefined && typeof req.query.people !== 'string') return invalid(res, { people: 'A person has no valid id.' }, { people: 'person_id' });
  const wanted = [...new Set((req.query.people || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))];
  if (wanted.length > entries.MAX_PEOPLE || !wanted.every(isUuid)) return invalid(res, { people: 'A person has no valid id.' }, { people: 'person_id' });

  const entry = await knex('field_entry as e')
    .join('review_status as rs', 'rs.id', 'e.review_status_id')
    .where({ 'e.id': entryId })
    .first('e.recorded_by', 'rs.code as status');
  // The entry text is always sent first. If it is not here yet, ask the phone to retry.
  if (!entry) return res.status(409).json({ error: 'entry_missing' });
  if (entry.recorded_by !== req.user.id) return res.status(403).json({ error: 'not_yours' });
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(422).json({ error: 'empty' });

  const existing = await knex('photo').where({ id }).first('id', 'entry_id', 'upload_status', 'needs_review');
  if (existing && existing.entry_id !== entryId) return res.status(403).json({ error: 'not_yours' });
  if (!existing) {
    const count = await knex('photo').where({ entry_id: entryId }).count('* as n').first();
    if (Number(count.n) >= MAX_PHOTOS) return res.status(422).json({ error: 'too_many_photos', max: MAX_PHOTOS });
  }

  // After approval, a new photo waits for a reviewer before it can be public.
  const late = entry.status === 'approved';
  let photo;
  try {
    // The server resizes again whatever the phone sent.
    photo = await images.storePhoto({ buffer: req.body, id, entryId, source: 'field', uploadedBy: req.user.id, needsReview: late });
  } catch (err) {
    if (err.code === 'NOT_YOURS') return res.status(403).json({ error: 'not_yours' });
    // 422 tells the phone this photo itself is the problem (damaged, or not a
    // photo), so it is flagged for the worker instead of retried forever.
    if (err.userMessage) return res.status(422).json({ error: 'not_an_image' });
    throw err;
  }
  const isNew = !photo.alreadyStored;
  // v0.4 (ENT-04): remember that the worker chose "No identifiable people" for
  // this photo (the app sends none=1). Without it, a photo with nobody linked
  // counts as possibly showing anyone recorded on the entry.
  if (isNew && req.query.none === '1') await knex('photo').where({ id }).update({ no_people: true });

  // Who is in the photo. Only people recorded on the same entry are accepted,
  // and only for a photo that is new in this request or still waiting for
  // review: links on an already public photo change only through a reviewer.
  let linked = 0;
  if (wanted.length && (isNew || photo.needs_review || !late)) {
    const valid = await knex('entry_person').where({ entry_id: entryId }).whereIn('id', wanted).select('id');
    if (valid.length) {
      const rows = await knex('photo_person').insert(valid.map((p) => ({ photo_id: id, person_id: p.id }))).onConflict(['photo_id', 'person_id']).ignore().returning('person_id');
      linked = rows.length;
    }
  }

  if (isNew || linked) {
    await audit.log(req, {
      action: isNew ? 'create' : 'update',
      table: 'core.photo',
      recordId: id,
      summary: `${isNew ? `Uploaded a photo from the field app${late ? ' after the entry was approved (waiting for review)' : ''}` : 'Linked people to a photo from the field app'}${linked ? `; ${linked} ${linked === 1 ? 'person' : 'people'} linked` : ''}`,
      changes: { entry_id: [null, entryId], ...(linked ? { people_linked: [0, linked] } : {}) },
    });
  }
  // The app tells the worker that this photo waits for a reviewer. Also said
  // on a repeat, in case the first answer was lost on the way.
  return res.json({ ok: true, ...((late && isNew) || photo.needs_review ? { needs_review: true } : {}) });
});

// ---------------------------------------------------------------- change requests
// An uploaded entry is locked on the phone. A change is a request that a
// reviewer accepts or rejects in admin (like a pull request).
api.put('/edit-requests/:id', async (req, res) => {
  const id = req.params.id.toLowerCase();
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const entryId = typeof body.entry_id === 'string' ? body.entry_id.toLowerCase() : '';
  if (!isUuid(id) || !isUuid(entryId)) return res.status(400).json({ error: 'bad_id' });

  // Already received on an earlier try: confirm without changing anything.
  // Only for the worker who sent it; anyone else is told the id is taken.
  const sent = await knex('entry_edit_request').where({ id }).first('id', 'requested_by');
  if (sent) return sent.requested_by === req.user.id ? res.json({ ok: true, already: true }) : res.status(409).json({ error: 'id_in_use' });

  const entry = await knex('field_entry as e').join('entry_type as et', 'et.id', 'e.entry_type_id').join('review_status as rs', 'rs.id', 'e.review_status_id').where('e.id', entryId).first('e.*', 'et.code as entry_type', 'rs.code as status');
  if (!entry) return res.status(409).json({ error: 'entry_missing' });
  if (entry.recorded_by !== req.user.id) return res.status(403).json({ error: 'not_yours' });

  const project = await entries.findProject(body.project_id);
  // The entry keeps its own project even if that project was deactivated
  // since: the worker is correcting a number, not moving the entry.
  const { values, errors, codes } = entries.validateEntry({ ...body, latitude: null, longitude: null }, project, entry.entry_type, { currentProjectId: entry.project_id });
  const extra = entries.validateRequestFields(body);
  Object.assign(errors, extra.errors);
  Object.assign(codes, extra.codes);
  if (Object.keys(errors).length) return invalid(res, errors, codes);

  const statuses = await codeMap('edit_request_status');
  const baseVersion = extra.values.base_version;

  try {
    await knex.transaction(async (trx) => {
      // Lock the entry and read its version and status again (v0.4): two change
      // requests for one entry arriving in the same moment now take turns, so the
      // second one sees the first and becomes a conflict, as designed.
      const now = (await trx.raw('select e.version, rs.code as status from field_entry e join review_status rs on rs.id = e.review_status_id where e.id = ? for update of e', [entryId])).rows[0];
      if (now) Object.assign(entry, now);
      // Conflict: the entry changed since the phone last saw it, or another
      // request is already waiting. Nothing is overwritten; a reviewer decides.
      const open = await trx('entry_edit_request').where({ entry_id: entryId }).whereIn('status_id', [statuses.byCode.pending, statuses.byCode.conflict]).first('id');
      const isConflict = entry.version !== baseVersion || Boolean(open);
      await trx('entry_edit_request').insert({
        id,
        entry_id: entryId,
        base_version: baseVersion,
        project_id: project.id,
        entry_date: values.entry_date,
        people_served: values.people_served,
        hours: values.hours,
        employees: values.employees,
        monthly_revenue: values.monthly_revenue,
        note: values.note,
        reason: extra.values.reason,
        requested_by: req.user.id,
        status_id: isConflict ? statuses.byCode.conflict : statuses.byCode.pending,
      });
      if (isConflict && entry.status === 'pending') {
        const review = await trx('review_status').where({ code: 'conflict' }).first('id');
        await trx('field_entry').where({ id: entryId }).update({ review_status_id: review.id });
      }
    });
  } catch (err) {
    // Two tries arriving at the same moment: the second finds the row there.
    if (err.code === '23505') return res.json({ ok: true, already: true });
    throw err;
  }
  return res.json({ ok: true });
});

// ---------------------------------------------------------------- settings and sign-out
api.post('/settings', async (req, res) => {
  // Only the two languages the app has; anything else is refused, not guessed.
  const language = req.body ? req.body.language : undefined;
  if (language !== 'en' && language !== 'pis') return invalid(res, { language: 'Choose English or Pijin.' }, { language: 'language' });
  await knex('staff_user').where({ id: req.user.id }).update({ preferred_language: language });
  res.json({ ok: true });
});

api.post('/sign-out', async (req, res) => {
  if (req.session.signInId) await accounts.endSignIn(req.session.signInId, { reason: 'signed_out' });
  await audit.log(req, { action: 'sign_out', table: 'core.staff_user', recordId: req.user.id, summary: `${req.user.name} signed out of the field app` });
  req.session.destroy(() => {
    res.clearCookie('srca.sid');
    res.json({ ok: true });
  });
});

router.use('/api', api);

module.exports = router;
