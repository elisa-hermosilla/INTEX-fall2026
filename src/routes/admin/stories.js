// Stories, and Photos & Consent.
//
// v0.2: the Stories list has three tabs (Unapproved, Current, Archived) with
// one-click Publish, Unpublish, Archive and Restore, and Photos & Consent is
// its own page (/admin/stories/consent).
//
// v0.3: the story page only SHOWS consent (the story's photos and one
// indicator). Consent is managed in one place, Photos & Consent, where a
// photo opens a pop-up listing the people in it.
//
// v0.4:
//   - Photos & Consent is the ONLY place consent is withdrawn, always
//     through a confirmation page. Consent can be recorded again there
//     (ENT-05), and an admin can take a wrongly linked person off a photo
//     (the recovery tool for SEC-01).
//   - "Nobody recorded" is never shown as "consent given". Publishing a story
//     whose entry has no people recorded needs the publisher to confirm that
//     no identifiable person is named or shown (ENT-04).
//   - A story that is not public because of consent cannot be featured, and
//     the message after publishing says exactly why it is not public (ENT-11).
//   - The editor notices when someone else saved the story in the meantime.
//   - Lists are paged, and ids from the address go through the shared checks.
//
// A public story is built by an editor from an APPROVED field entry of type
// Story (the raw story is the entry's note). Stories use the same
// draft / publish / version history as other site content.
//
// The public site re-checks consent on every request, so a withdrawal takes
// effect immediately.

const express = require('express');
const knex = require('../../db/knex');
const audit = require('../../services/audit');
const consent = require('../../services/consent');
const content = require('../../services/content');
const markdown = require('../../services/markdown');
const stale = require('../../services/stale');
const stories = require('../../services/stories');
const submitOnce = require('../../services/submit-once');
const v = require('../../validation');
const form = require('../../admin/content-form');
const { requirePermission, requireAdmin } = require('../../middleware/auth');
const { errorTitle } = require('../../view-helpers');

const router = express.Router();
const canPublish = requirePermission('can_publish');
const canReview = requirePermission('can_review_entries');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isUuid = (value) => typeof value === 'string' && UUID.test(value);
const STYLES = ['/css/admin-site.css', '/css/admin-entries.css'];
const PAGE_SIZE = 50;
const NO_PEOPLE_STATEMENT = 'No identifiable person is named or shown in this story';

const storyDefs = (entryPhotos) => [
  { name: 'title', label: 'Title', type: 'text', max: 200, required: true, display: 'heading' },
  { name: 'slug', label: 'Web address name', type: 'slug', max: 120, hint: 'Lowercase words joined by hyphens. Leave empty to make it from the title. If you change it, the old address keeps working and leads here.' },
  { name: 'body', label: 'Story', type: 'markdown', max: 20000, required: true, hint: 'Write for the public. Use first names only, or no names, unless the person agreed to be named. Pictures in the text must come from this site.' },
  { name: 'photo', label: 'Story photo', type: 'photo', options: entryPhotos, allowUpload: false },
  { name: 'is_featured', label: 'Feature this story on the home page', type: 'checkbox', hint: 'Only one story is featured at a time. Featuring this one replaces the current one when published.' },
];

// The field entry a story comes from, with its project and pillar.
function sourceEntry(entryId) {
  return knex('field_entry as e')
    .join('entry_type as et', 'et.id', 'e.entry_type_id')
    .join('review_status as rs', 'rs.id', 'e.review_status_id')
    .join('project as p', 'p.id', 'e.project_id')
    .join('pillar as pl', 'pl.id', 'p.pillar_id')
    .join('staff_user as u', 'u.id', 'e.recorded_by')
    .where('e.id', entryId)
    .first('e.id', 'e.project_id', 'e.note', 'e.entry_date', 'et.code as type', 'rs.code as status', 'rs.label as status_label', 'p.name as project_name', 'pl.name as pillar_name', knex.raw("u.first_name || ' ' || u.last_name as recorded_by_name"));
}

// Every photo on an entry, with whether it may be shown publicly.
function entryPhotos(entryId) {
  return knex('photo as ph')
    .where('ph.entry_id', entryId)
    .orderBy('ph.created_at')
    .select('ph.id', 'ph.alt_text', 'ph.is_hidden', 'ph.upload_status', knex.raw('exists (select 1 from v_publishable_photo v where v.id = ph.id) as is_public'));
}

// The id comes from the address: plain digits within range, anything else is "not found" (ERR-02).
async function loadStory(rawId) {
  const id = v.toId(rawId);
  if (!id) return null;
  const story = await knex('story as s').where('s.id', id).first('s.*', knex.raw('exists (select 1 from v_public_story v where v.id = s.id) as is_public'));
  return story || null;
}

// Why a published story would not be on the public site, in plain language.
// The same two conditions as report.v_public_story: the entry must be
// approved, and nobody recorded on it may lack consent.
function whyNotPublic(entry, people) {
  const reasons = [];
  if (entry.status !== 'approved') reasons.push(`Its field entry is ${entry.status_label.toLowerCase()}, not approved.`);
  people.filter((p) => !p.consent.ok).forEach((p) => reasons.push(`${p.full_name}: ${p.consent.label.toLowerCase()}.`));
  return reasons;
}

// The "version" of a story for the edit form: the later of the story row's
// last change and its draft's last save. The form carries it; a save from a
// form opened before someone else's save is not applied (services/stale.js).
function storyVersion(story, draft) {
  const times = [new Date(story.updated_at).getTime()];
  if (draft) times.push(new Date(draft.created_at).getTime());
  return { updated_at: new Date(Math.max(...times)) };
}

// A message for one request, shown on the next page.
const archivedMessage = 'This story is archived. Restore it from the Archived tab before changing it.';

// ---------------------------------------------------------------- list
// Unapproved = written but never published (or unpublished again).
// Current    = published. Archived = taken out of use, restorable.
const STORY_TABS = ['unapproved', 'current', 'archived'];

function storyContext(query) {
  return {
    tab: STORY_TABS.includes(query.tab) ? query.tab : 'unapproved',
    q: v.stripControl(query.q).trim().slice(0, 100),
    pillar: v.toSmallId(query.pillar) || '',
    project: v.toId(query.project) || '',
    page: v.toId(query.page, { max: 100000 }) || 1,
  };
}

function storyQuery(ctx, tab = ctx.tab) {
  const query = knex('story as s').join('field_entry as e', 'e.id', 's.source_entry_id').join('project as p', 'p.id', 'e.project_id').join('pillar as pl', 'pl.id', 'p.pillar_id');
  if (tab === 'archived') query.whereNotNull('s.archived_at');
  else if (tab === 'current') query.whereNull('s.archived_at').whereNotNull('s.published_at');
  else query.whereNull('s.archived_at').whereNull('s.published_at');
  if (ctx.q) query.where((w) => w.whereILike('s.title', `%${ctx.q}%`).orWhereILike('p.name', `%${ctx.q}%`));
  if (ctx.pillar) query.where('p.pillar_id', ctx.pillar);
  if (ctx.project) query.where('e.project_id', ctx.project);
  return query;
}

// Approved Story entries that have not been turned into a story yet.
const availableEntries = () =>
  knex('field_entry as e')
    .join('entry_type as et', 'et.id', 'e.entry_type_id')
    .join('review_status as rs', 'rs.id', 'e.review_status_id')
    .join('project as p', 'p.id', 'e.project_id')
    .where({ 'et.code': 'story', 'rs.code': 'approved' })
    .whereNotExists(knex('story as s').whereRaw('s.source_entry_id = e.id'));

router.get('/stories', async (req, res) => {
  // Photos & Consent used to be a tab here; old links go to its own page.
  if (req.query.tab === 'photos') return res.redirect(301, '/admin/stories/consent');
  const ctx = storyContext(req.query);

  const [drafts, list, counts, pillars, projects, available, availableCount] = await Promise.all([
    content.draftIds('story'),
    // 50 rows a page, and only the columns the table shows: with 763 stories
    // this page was 5.9 MB because every row carried its whole text (LOAD-09).
    storyQuery(ctx)
      .orderByRaw('s.published_at desc nulls first, s.id desc')
      .limit(PAGE_SIZE)
      .offset((ctx.page - 1) * PAGE_SIZE)
      .select('s.id', 's.title', 's.photo_id', 's.is_featured', 's.published_at', 's.archived_at', 's.updated_at', 'p.name as project_name', 'pl.name as pillar_name',
        knex.raw('exists (select 1 from v_public_story v where v.id = s.id) as is_public'),
        knex.raw('(select count(*)::int from entry_person pe where pe.entry_id = s.source_entry_id) as people_count')),
    Promise.all(STORY_TABS.map((tab) => storyQuery(ctx, tab).count('* as n').first())),
    knex('pillar').orderBy('sort_order').select('id', 'name'),
    knex('project').orderBy('name').select('id', 'name'),
    // The newest 50, with only the start of each note (the row shows a short excerpt).
    availableEntries().orderBy([{ column: 'e.entry_date', order: 'desc' }, { column: 'e.id', order: 'asc' }]).limit(PAGE_SIZE).select('e.id', 'e.entry_date', knex.raw('left(e.note, 400) as note'), 'p.name as project_name'),
    availableEntries().count('* as n').first(),
  ]);
  list.forEach((story) => { story.hasDraft = drafts.includes(story.id); });
  const tabCounts = Object.fromEntries(STORY_TABS.map((tab, i) => [tab, Number(counts[i].n)]));
  const total = tabCounts[ctx.tab];

  return res.render('admin/stories/index', {
    title: 'Stories',
    section: 'stories',
    styles: STYLES,
    ctx,
    stories: list,
    counts: tabCounts,
    pager: { page: ctx.page, pageSize: PAGE_SIZE, total, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) },
    pillars,
    projects,
    available,
    availableCount: Number(availableCount.n),
    excerpt: markdown.excerpt,
    canEdit: req.user.can.can_publish,
    filtersOpen: req.query.filters === 'open',
  });
});

// ---------------------------------------------------------------- photos & consent
// Every photo, who is in it, and whether it may be shown publicly (and if
// not, why not, in plain language).
const CONSENT_TABS = ['all', 'public', 'blocked'];
const CONSENT_PAGE = 24;
const IS_PUBLIC_SQL = 'exists (select 1 from v_publishable_photo v where v.id = ph.id)';

function consentContext(query) {
  return {
    tab: CONSENT_TABS.includes(query.tab) ? query.tab : 'all',
    q: v.stripControl(query.q).trim().slice(0, 100),
    project: v.toId(query.project) || '',
    page: v.toId(query.page, { max: 100000 }) || 1,
  };
}

function consentQuery(ctx, tab = ctx.tab) {
  const query = knex('photo as ph').leftJoin('field_entry as e', 'e.id', 'ph.entry_id').leftJoin('review_status as rs', 'rs.id', 'e.review_status_id').leftJoin('project as p', 'p.id', 'e.project_id');
  if (tab === 'public') query.whereRaw(IS_PUBLIC_SQL);
  if (tab === 'blocked') query.whereRaw(`not ${IS_PUBLIC_SQL}`);
  if (ctx.project) query.where('e.project_id', ctx.project);
  if (ctx.q) {
    // Search the description, the project, and the names of people in the photo.
    const like = `%${ctx.q}%`;
    query.where((w) =>
      w.whereILike('ph.alt_text', like).orWhereILike('p.name', like).orWhereExists(knex('photo_person as pp').join('entry_person as pe', 'pe.id', 'pp.person_id').whereRaw('pp.photo_id = ph.id').whereILike('pe.full_name', like))
    );
  }
  return query;
}

const PHOTO_COLUMNS = ['ph.id', 'ph.alt_text', 'ph.source', 'ph.is_hidden', 'ph.needs_review', 'ph.no_people', 'ph.upload_status', 'ph.entry_id', 'e.entry_date', 'rs.code as entry_status', 'rs.label as entry_status_label', 'p.name as project_name'];

// Adds to each photo the people in it (with their consent) and, in plain
// language, every reason it is not public. Used by the list and by the
// pop-up for one photo, so both always say the same thing. The reasons
// follow the public view's rule (consent.photoState), including the v0.4
// part: a photo nobody was marked in counts as showing everyone on its entry.
async function addPeopleAndReasons(photos) {
  const ids = photos.map((p) => p.id);
  const entryIds = [...new Set(photos.map((p) => p.entry_id).filter(Boolean))];
  const [links, onEntries] = await Promise.all([
    ids.length ? knex('photo_person as pp').join('entry_person as pe', 'pe.id', 'pp.person_id').whereIn('pp.photo_id', ids).orderBy('pe.full_name').select('pp.photo_id', 'pe.*') : [],
    entryIds.length ? knex('entry_person').whereIn('entry_id', entryIds).orderBy('full_name') : [],
  ]);
  const withConsent = (p) => ({ ...p, consent: consent.status(p) });
  for (const photo of photos) {
    photo.people = links.filter((l) => l.photo_id === photo.id).map(withConsent);
    photo.entryPeople = onEntries.filter((p) => p.entry_id === photo.entry_id).map(withConsent);
    photo.state = consent.photoState(photo, photo.people, photo.entryPeople);
    photo.withoutConsent = photo.people.filter((p) => !p.consent.ok).length;
    photo.reasons = [];
    if (photo.upload_status !== 'uploaded') photo.reasons.push('The upload has not finished.');
    if (photo.is_hidden) photo.reasons.push('A reviewer hid this photo.');
    if (photo.needs_review && !photo.is_hidden) photo.reasons.push('It arrived after its field entry was approved, and no reviewer has accepted it yet. Open the entry to accept or hide it.');
    if (photo.entry_id && photo.entry_status !== 'approved') photo.reasons.push(`Its field entry is ${String(photo.entry_status_label).toLowerCase()}, not approved.`);
    if (photo.state.kind === 'unmarked' && !photo.state.ok) photo.reasons.push('Nobody was marked in this photo and the worker did not choose "No identifiable people", so it counts as showing everyone recorded on its entry:');
    photo.state.blockers.forEach((p) => photo.reasons.push(`${p.full_name}: ${p.consent.label.toLowerCase()}.`));
  }
  return photos;
}

router.get('/stories/consent', async (req, res) => {
  const ctx = consentContext(req.query);
  const [photos, counts, projects] = await Promise.all([
    consentQuery(ctx)
      .orderBy([{ column: 'ph.created_at', order: 'desc' }, { column: 'ph.id', order: 'asc' }])
      .limit(CONSENT_PAGE)
      .offset((ctx.page - 1) * CONSENT_PAGE)
      .select(...PHOTO_COLUMNS, knex.raw(`${IS_PUBLIC_SQL} as is_public`)),
    Promise.all(CONSENT_TABS.map((tab) => consentQuery(ctx, tab).count('* as n').first())),
    knex('project').orderBy('name').select('id', 'name'),
  ]);
  await addPeopleAndReasons(photos);
  const tabCounts = Object.fromEntries(CONSENT_TABS.map((tab, i) => [tab, Number(counts[i].n)]));
  return res.render('admin/stories/consent', {
    title: 'Photos & Consent',
    section: 'consent',
    styles: ['/css/admin-entries.css'],
    ctx,
    photos,
    counts: tabCounts,
    projects,
    hasMore: ctx.page * CONSENT_PAGE < tabCounts[ctx.tab],
    filtersOpen: req.query.filters === 'open',
  });
});

// ---------------------------------------------------------------- one photo
// Who is in one photo and whether each of them gave consent. Photos & Consent
// opens this in a pop-up when a photo card is pressed (the card is an
// ordinary link here, so it also works as a page without JavaScript).
function backTo(value) {
  return typeof value === 'string' && value.startsWith('/admin/') && !value.includes('//') && !value.includes('\\') ? value : '/admin/stories/consent';
}

async function loadPhoto(photoId) {
  if (!isUuid(photoId)) return null;
  const [photo] = await consentQuery({ q: '', project: '' }, 'all')
    .where('ph.id', photoId)
    .select(...PHOTO_COLUMNS, knex.raw(`${IS_PUBLIC_SQL} as is_public`));
  if (!photo) return null;
  await addPeopleAndReasons([photo]);
  return photo;
}

router.get('/stories/consent/photos/:photoId', async (req, res, next) => {
  const photo = await loadPhoto(req.params.photoId);
  if (!photo) return next();
  return res.render('admin/stories/consent-photo', {
    title: 'People in this photo',
    section: 'consent',
    styles: ['/css/admin-entries.css'],
    photo,
    back: backTo(req.query.back),
    canWithdraw: req.user.can.can_review_entries,
    canRemove: req.user.isAdmin,
  });
});

// ---------------------------------------------------------------- consent: withdraw, record again
// Full pages (not only dialogs), so they work without JavaScript and can
// explain the consequence in plain language before anything happens.
async function loadPerson(personId) {
  if (!isUuid(personId)) return null;
  const person = await knex('entry_person').where({ id: personId }).first();
  if (!person) return null;
  const [photoCount, storyCount] = await Promise.all([
    knex('photo_person').where({ person_id: person.id }).count('* as n').first(),
    knex('story').where({ source_entry_id: person.entry_id }).whereNull('archived_at').count('* as n').first(),
  ]);
  return { person, status: consent.status(person), photoCount: Number(photoCount.n), storyCount: Number(storyCount.n) };
}

function renderWithdraw(req, res, data, { errors = {}, values = {}, back, status = 200 }) {
  return res.status(status).render('admin/stories/withdraw', { title: errorTitle('Withdraw consent', errors), section: 'consent', styles: STYLES, ...data, back, errors, values });
}

router.get('/stories/people/:personId/withdraw', canReview, async (req, res, next) => {
  const data = await loadPerson(req.params.personId);
  if (!data) return next();
  return renderWithdraw(req, res, data, { back: backTo(req.query.back) });
});

router.post('/stories/people/:personId/withdraw', canReview, async (req, res, next) => {
  const data = await loadPerson(req.params.personId);
  if (!data) return next();
  const back = backTo(req.body.back);
  const reason = v.text(req.body.reason, { max: 1000, multiline: true, label: 'the reason' });
  if (reason.error) return renderWithdraw(req, res, data, { errors: { reason: reason.error }, values: { reason: reason.value }, back, status: 400 });
  const person = await consent.withdraw(data.person.id, req, reason.value);
  if (!person) return next();
  req.flash('success', `Consent withdrawn for ${person.full_name}. Everything showing them has left the public site.`);
  return res.redirect(back);
});

// Record consent (again): after a withdrawal made by mistake, a change of
// mind, or consent obtained later. A note saying how it was obtained is
// required and goes into the audit log, which is the consent history.
function renderRecord(req, res, data, { errors = {}, values = {}, back, status = 200 }) {
  return res.status(status).render('admin/stories/record-consent', { title: errorTitle(data.person.withdrawn_at ? 'Record consent again' : 'Record consent', errors), section: 'consent', styles: STYLES, ...data, back, errors, values });
}

router.get('/stories/people/:personId/consent', canReview, async (req, res, next) => {
  const data = await loadPerson(req.params.personId);
  if (!data) return next();
  return renderRecord(req, res, data, { back: backTo(req.query.back), values: { guardian_name: data.person.guardian_name || '' } });
});

router.post('/stories/people/:personId/consent', canReview, async (req, res, next) => {
  const data = await loadPerson(req.params.personId);
  if (!data) return next();
  const back = backTo(req.body.back);
  const errors = {};
  const note = v.text(req.body.note, { max: 1000, required: true, multiline: true, label: 'how consent was obtained' });
  if (note.error) errors.note = note.error;
  // A child's consent is given by a guardian, who must be named (also a database rule).
  const guardian = v.text(req.body.guardian_name, { max: 100, required: data.person.is_child, label: "the guardian's name" });
  if (data.person.is_child && guardian.error) errors.guardian_name = guardian.error;
  if (data.status.ok) errors._form = 'Consent is already on record for this person. Nothing was changed.';
  if (Object.keys(errors).length) return renderRecord(req, res, data, { errors, values: { note: note.value, guardian_name: guardian.value }, back, status: 400 });
  const person = await consent.recordAgain(data.person.id, req, { note: note.value, guardianName: data.person.is_child ? guardian.value : null });
  if (!person) return next();
  req.flash('success', `Consent recorded for ${person.full_name}. Their photos and stories can appear on the public site again if nothing else holds them back.`);
  return res.redirect(back);
});

// ---------------------------------------------------------------- recovery: take a person off a photo
// SEC-01: before v0.4 a field worker could link one of their own "no
// consent" people to anyone's photo, which hid it from the public site, and
// no screen could undo that. An admin can now remove a wrong link. A reason
// is required and is written to the audit log.
async function loadLink(req) {
  const photo = await loadPhoto(req.params.photoId);
  const person = photo && isUuid(req.params.personId) ? photo.people.find((p) => p.id === req.params.personId) : null;
  return person ? { photo, person } : null;
}

function renderRemove(req, res, data, { errors = {}, values = {}, back, status = 200 }) {
  return res.status(status).render('admin/stories/remove-person', { title: errorTitle('Remove a person from a photo', errors), section: 'consent', styles: STYLES, ...data, back, errors, values });
}

router.get('/stories/consent/photos/:photoId/people/:personId/remove', requireAdmin, async (req, res, next) => {
  const data = await loadLink(req);
  if (!data) return next();
  return renderRemove(req, res, data, { back: backTo(req.query.back) });
});

router.post('/stories/consent/photos/:photoId/people/:personId/remove', requireAdmin, async (req, res, next) => {
  const data = await loadLink(req);
  if (!data) return next();
  const back = backTo(req.body.back);
  const reason = v.text(req.body.reason, { max: 1000, required: true, multiline: true, label: 'the reason' });
  if (reason.error) return renderRemove(req, res, data, { errors: { reason: reason.error }, values: { reason: reason.value }, back, status: 400 });
  const removed = await consent.removeFromPhoto(data.photo.id, data.person.id, req, reason.value);
  req.flash('success', removed ? `${removed.full_name} was removed from the photo. Their consent record was not changed.` : 'That person was already removed from the photo.');
  return res.redirect(back);
});

// ---------------------------------------------------------------- create
async function renderNew(req, res, entry, { defs, data, errors = {}, photos, status = 200 }) {
  return res.status(status).render('admin/stories/new', {
    title: errorTitle('New story', errors),
    section: 'stories',
    styles: STYLES,
    entry,
    people: await consent.peopleForEntry(entry.id),
    photosOfEntry: await entryPhotos(entry.id),
    defs,
    data,
    errors,
    photos,
    canEdit: true,
  });
}

router.get('/stories/new', canPublish, async (req, res, next) => {
  const entryId = typeof req.query.entry === 'string' ? req.query.entry : '';
  if (!isUuid(entryId)) return next();
  const entry = await sourceEntry(entryId);
  if (!entry || entry.type !== 'story' || entry.status !== 'approved') {
    req.flash('error', 'A story can only be made from an approved Story field entry.');
    return res.redirect('/admin/stories');
  }
  const existing = await knex('story').where({ source_entry_id: entryId }).first('id');
  if (existing) return res.redirect(`/admin/stories/${existing.id}`);
  const photos = (await form.photoOptions({ entryId })).map((p) => ({ ...p, project_name: p.alt_text || 'Photo from this entry' }));
  const first = photos[0];
  return renderNew(req, res, entry, {
    defs: storyDefs(photos).filter((d) => d.name !== 'is_featured'),
    // Start from the raw story so the editor rewrites rather than retypes.
    data: { title: '', slug: '', body: entry.note || '', photo: content.photoValue(first ? first.id : null, first ? first.alt_text || '' : '') },
    photos,
  });
});

router.post('/stories', canPublish, form.uploads, async (req, res, next) => {
  const entryId = typeof req.query.entry === 'string' ? req.query.entry : '';
  if (!isUuid(entryId)) return next();
  const entry = await sourceEntry(entryId);
  if (!entry || entry.type !== 'story' || entry.status !== 'approved') return next();
  const existing = await knex('story').where({ source_entry_id: entryId }).first('id');
  if (existing) return res.redirect(`/admin/stories/${existing.id}`);

  const photos = await form.photoOptions({ entryId });
  const defs = storyDefs(photos).filter((d) => d.name !== 'is_featured');
  const { data, errors } = await form.readFields(defs, req, {}, { allowedPhotos: photos.map((p) => p.id) });
  const outside = stories.outsideImages(data.body);
  if (outside.length && !errors.body) errors.body = `Pictures in the story must come from this site. Remove or replace: ${outside.join(', ')}`;
  if (Object.keys(errors).length) return renderNew(req, res, entry, { defs, data, errors, photos, status: 400 });

  // A double click on "Create draft" makes one story (the form's one-time token).
  const claim = await submitOnce.claim(req.body._once);
  if (claim.repeat) return res.redirect(303, claim.result || '/admin/stories');
  data.is_featured = false;
  let storyId = null;
  // The web address name is checked, then inserted. If two people create
  // stories with the same title in the same moment, the database's unique
  // rule refuses the second insert; it simply tries again with the next name.
  for (let attempt = 0; attempt < 3 && !storyId; attempt += 1) {
    data.slug = await stories.uniqueSlug(data.slug || data.title, null);
    const made = await v.onDuplicate(
      // The live row exists from the start but is not public until first publish.
      () => knex('story').insert({ title: data.title, slug: data.slug, body: data.body, source_entry_id: entryId, photo_id: data.photo.photo_id, created_by: req.user.id }).returning('id'),
      ['story_slug_uq']
    );
    if (!made.duplicate) storyId = made.value[0].id;
    else data.slug = `${data.slug.slice(0, 100)}-${Date.now().toString(36)}`;
  }
  if (!storyId) {
    await submitOnce.release(req.body._once);
    return renderNew(req, res, entry, { defs, data, errors: { slug: 'That web address name is already used by another story. Enter a different one.' }, photos, status: 409 });
  }
  await content.saveDraft('story', storyId, data, req, { action: 'create', note: 'Created a draft of' });
  await submitOnce.finish(req.body._once, `/admin/stories/${storyId}`);
  req.flash('success', 'Story draft created. Check it, then publish to put it on the public site.');
  return res.redirect(`/admin/stories/${storyId}`);
});

// ---------------------------------------------------------------- edit
async function renderStory(req, res, story, { values = null, errors = {}, status = 200, staleRows = null, staleWho = null, staleWhen = null } = {}) {
  const [state, history, entry, people, photosOfEntry] = await Promise.all([
    content.current('story', story.id),
    content.history('story', story.id),
    sourceEntry(story.source_entry_id),
    consent.peopleForEntry(story.source_entry_id),
    entryPhotos(story.source_entry_id),
  ]);
  const choosable = photosOfEntry.filter((p) => p.is_public).map((p) => ({ id: p.id, alt_text: p.alt_text || 'Photo from this entry' }));
  // Why a published story is not showing publicly, in plain language.
  const notPublic = whyNotPublic(entry, people);
  const hiddenReasons = story.published_at && !story.archived_at && !story.is_public ? notPublic : [];
  res.status(status).render('admin/stories/edit', {
    title: errorTitle(story.title, errors),
    section: 'stories',
    styles: STYLES,
    story,
    record: { name: story.title },
    base: `/admin/stories/${story.id}`,
    defs: storyDefs(choosable),
    data: values || state.data,
    errors,
    draft: state.draft,
    history,
    entry,
    people,
    photosOfEntry,
    hiddenReasons,
    notPublic,
    photos: choosable,
    md: markdown.render,
    canEdit: req.user.can.can_publish && !story.archived_at,
    version: storyVersion(story, state.draft),
    stale: staleRows,
    staleWho,
    staleWhen,
    noPeopleStatement: NO_PEOPLE_STATEMENT,
    confirmNoPeople: v.isChecked(req.body && req.body.confirm_no_people),
  });
}

router.get('/stories/:id', async (req, res, next) => {
  const story = await loadStory(req.params.id);
  if (!story) return next();
  return renderStory(req, res, story);
});

// What the story page says after a publish: whether the story is really on
// the public site and, when it is not, exactly why (ENT-11).
async function publishedMessage(req, story, reasons) {
  const live = await knex('v_public_story').where({ id: story.id }).first('id');
  if (live) return req.flash('success', `Published "${story.title}". It is on the public site.`);
  return req.flash('warning', `Published "${story.title}", but it is NOT on the public site yet. ${reasons.length ? reasons.join(' ') : 'Its field entry is not approved, or consent is not complete.'}`);
}

// Publishes the saved draft (or switches on a story whose text is already
// live). Returns { ok } or { slugTaken: 'who has it' }.
async function publishStory(req, story, slug, { confirmedNoPeople }) {
  // The first of two drafts wanting the same web address name wins; the
  // second is told so here instead of crashing on the database's unique rule (ERR-04).
  const takenBy = await stories.slugTakenBy(slug, story.id, knex, { drafts: false });
  if (takenBy) return { slugTaken: takenBy };
  const done = await v.onDuplicate(() => content.publish('story', story.id, req), ['story_slug_uq']);
  if (done.duplicate) return { slugTaken: 'another story' };
  if (!done.value && !story.published_at) {
    // First publish of a story whose draft was already applied: just switch it on.
    await knex('story').where({ id: story.id }).whereNull('published_at').update({ published_at: knex.fn.now() });
    await audit.log(req, { action: 'publish', table: 'cms.story', recordId: story.id, summary: `Published the story "${story.title}"` });
  }
  const changed = Boolean(done.value) || !story.published_at;
  if (confirmedNoPeople && changed) {
    await audit.log(req, { action: 'confirm_no_people', table: 'cms.story', recordId: story.id, summary: `Confirmed when publishing "${story.title}": ${NO_PEOPLE_STATEMENT.toLowerCase()} (its field entry has no people recorded)` });
  }
  return { ok: true, changed };
}

async function saveStory(req, res, next, { thenPublish }) {
  const story = await loadStory(req.params.id);
  if (!story) return next();
  // Archived stories are read-only until restored, also for a form posted directly (ENT-11).
  if (story.archived_at) {
    req.flash('error', archivedMessage);
    return res.redirect(`/admin/stories/${story.id}`);
  }
  const state = await content.current('story', story.id);
  const allowed = (await form.photoOptions({ entryId: story.source_entry_id })).map((p) => p.id);
  const { data, errors } = await form.readFields(storyDefs([]), req, state.data, { allowedPhotos: allowed });
  const outside = stories.outsideImages(data.body);
  if (outside.length && !errors.body) errors.body = `Pictures in the story must come from this site. Remove or replace: ${outside.join(', ')}`;

  // Someone else saved or published this story after the form was opened.
  // Their version is shown beside this person's; nothing is written.
  if (stale.isStale(storyVersion(story, state.draft), req.body._version)) {
    const flat = (d) => ({ title: d.title, slug: d.slug, body: d.body, photo: d.photo && d.photo.photo_id ? d.photo.alt || 'A photo' : 'No photo', is_featured: d.is_featured ? 'Yes' : 'No' });
    const who = state.draft ? await knex('staff_user').where({ id: state.draft.created_by }).first('first_name', 'last_name') : null;
    return renderStory(req, res, story, {
      values: data,
      errors: {},
      status: 409,
      staleRows: stale.compare(flat(state.data), flat({ ...data, slug: data.slug || state.data.slug }), [
        { name: 'title', label: 'Title' }, { name: 'slug', label: 'Web address name' }, { name: 'body', label: 'Story' }, { name: 'photo', label: 'Story photo' }, { name: 'is_featured', label: 'Featured on the home page' },
      ]),
      staleWho: who ? `${who.first_name} ${who.last_name}` : null,
      staleWhen: state.draft ? state.draft.created_at : story.updated_at,
    });
  }

  const [entry, people] = await Promise.all([sourceEntry(story.source_entry_id), consent.peopleForEntry(story.source_entry_id)]);
  const reasons = whyNotPublic(entry, people);
  if (thenPublish) {
    // Nobody recorded is not the same as nobody shown: the publisher says so explicitly (ENT-04).
    if (people.length === 0 && !v.isChecked(req.body.confirm_no_people)) errors.confirm_no_people = `Check the box "${NO_PEOPLE_STATEMENT}" to publish. If someone is named or shown, do not publish: their consent is not on record.`;
    // Featuring a story nobody can see would take the featured place away from a visible one (ENT-11).
    if (data.is_featured && reasons.length) errors.is_featured = `This story cannot be featured, because it would not be on the public site. ${reasons.join(' ')}`;
  }
  if (Object.keys(errors).length) return renderStory(req, res, story, { values: data, errors, status: 400 });
  data.slug = await stories.uniqueSlug(data.slug || data.title, story.id);

  const changed = JSON.stringify(data) !== JSON.stringify(state.data);
  if (changed) await content.saveDraft('story', story.id, data, req);
  if (!thenPublish) {
    req.flash('success', changed ? 'Draft saved. The public site has not changed yet.' : 'No changes.');
    return res.redirect(`/admin/stories/${story.id}`);
  }
  const done = await publishStory(req, story, data.slug, { confirmedNoPeople: people.length === 0 });
  if (done.slugTaken) return renderStory(req, res, story, { values: data, errors: { slug: `That web address name is already used by ${done.slugTaken}. Enter a different one.` }, status: 409 });
  if (done.changed) await publishedMessage(req, story, reasons);
  else req.flash('success', 'Nothing to publish: there are no changes since the last published version.');
  return res.redirect(`/admin/stories/${story.id}`);
}

// Where a one-click action from the list returns to: the tab it was pressed on.
const listReturn = (req, fallback) => (typeof req.body.back === 'string' && req.body.back.startsWith('/admin/stories') && !req.body.back.includes('//') && !req.body.back.includes('\\') ? req.body.back : fallback);

// One-click Publish from the Unapproved tab: publishes the story as it is
// saved (its draft, if it has one), with no form to fill in. Anything that
// needs a person's answer first sends them to the story page instead.
router.post('/stories/:id/publish-now', canPublish, async (req, res, next) => {
  const story = await loadStory(req.params.id);
  if (!story) return next();
  const page = `/admin/stories/${story.id}`;
  if (story.archived_at) {
    req.flash('error', archivedMessage);
    return res.redirect(page);
  }
  const [state, entry, people] = await Promise.all([content.current('story', story.id), sourceEntry(story.source_entry_id), consent.peopleForEntry(story.source_entry_id)]);
  const reasons = whyNotPublic(entry, people);
  if (people.length === 0 && !v.isChecked(req.body.confirm_no_people)) {
    req.flash('error', `Not published yet. This story's field entry has no people recorded, so before publishing you must confirm below that ${NO_PEOPLE_STATEMENT.toLowerCase()}.`);
    return res.redirect(`${page}#confirm_no_people`);
  }
  if (state.data.is_featured && reasons.length) {
    req.flash('error', `Not published. This story is set to be featured, but it would not be on the public site. ${reasons.join(' ')}`);
    return res.redirect(page);
  }
  const done = await publishStory(req, story, state.data.slug, { confirmedNoPeople: people.length === 0 });
  if (done.slugTaken) {
    req.flash('error', `Not published. The web address name "${state.data.slug}" is already used by ${done.slugTaken}. Change it here, then publish.`);
    return res.redirect(page);
  }
  await publishedMessage(req, story, reasons);
  return res.redirect(listReturn(req, page));
});

router.post('/stories/:id/draft', canPublish, form.uploads, (req, res, next) => saveStory(req, res, next, { thenPublish: false }));
router.post('/stories/:id/publish', canPublish, form.uploads, (req, res, next) => saveStory(req, res, next, { thenPublish: true }));

router.post('/stories/:id/discard', canPublish, async (req, res, next) => {
  const story = await loadStory(req.params.id);
  if (!story) return next();
  if (story.archived_at) {
    req.flash('error', archivedMessage);
    return res.redirect(`/admin/stories/${story.id}`);
  }
  const done = await content.discardDraft('story', story.id, req);
  req.flash('success', done ? 'Draft discarded.' : 'There was no draft to discard.');
  return res.redirect(`/admin/stories/${story.id}`);
});

router.post('/stories/:id/restore/:versionId', canPublish, async (req, res, next) => {
  const story = await loadStory(req.params.id);
  const versionId = v.toId(req.params.versionId);
  if (!story || !versionId) return next();
  if (story.archived_at) {
    req.flash('error', archivedMessage);
    return res.redirect(`/admin/stories/${story.id}`);
  }
  const done = await content.restore('story', story.id, versionId, req);
  req.flash(done ? 'success' : 'error', done ? 'That version is now the draft. Check it, then publish to make it live.' : 'That version could not be found.');
  return res.redirect(`/admin/stories/${story.id}`);
});

// Unpublish takes the story off the public site but keeps it and its history.
router.post('/stories/:id/unpublish', canPublish, async (req, res, next) => {
  const story = await loadStory(req.params.id);
  if (!story) return next();
  const page = `/admin/stories/${story.id}`;
  // An archived story is already off the site; "unpublishing" it would
  // quietly move it to another tab when it is restored (ENT-11).
  if (story.archived_at) {
    req.flash('error', archivedMessage);
    return res.redirect(page);
  }
  if (!story.published_at) {
    req.flash('success', `"${story.title}" was not published. Nothing was changed.`);
    return res.redirect(listReturn(req, page));
  }
  await knex('story').where({ id: story.id }).update({ published_at: null, is_featured: false });
  await audit.log(req, { action: 'update', table: 'cms.story', recordId: story.id, summary: `Unpublished the story "${story.title}"`, changes: { published_at: [story.published_at, null] } });
  req.flash('success', `"${story.title}" is no longer on the public site. It is in the Unapproved tab and can be published again at any time.`);
  return res.redirect(listReturn(req, page));
});

// Archive instead of delete: the story leaves lists and the public site but
// keeps its links and history. Admins and editors can restore it.
router.post('/stories/:id/archive', canPublish, async (req, res, next) => {
  const story = await loadStory(req.params.id);
  if (!story) return next();
  const archive = req.body.archive !== '0';
  if (archive === Boolean(story.archived_at)) {
    req.flash('success', archive ? `"${story.title}" was already archived.` : `"${story.title}" is not archived.`);
    return res.redirect(listReturn(req, `/admin/stories/${story.id}`));
  }
  await knex('story').where({ id: story.id }).update(archive ? { archived_at: knex.fn.now(), archived_by: req.user.id, is_featured: false } : { archived_at: null, archived_by: null });
  await audit.log(req, { action: archive ? 'archive' : 'restore', table: 'cms.story', recordId: story.id, summary: `${archive ? 'Archived' : 'Restored'} the story "${story.title}"` });
  const restoredTo = story.published_at ? 'Current' : 'Unapproved';
  req.flash('success', archive ? `"${story.title}" archived. It is off the public site and can be restored from the Archived tab.` : `"${story.title}" restored. It is in the ${restoredTo} tab.`);
  return res.redirect(listReturn(req, archive ? '/admin/stories?tab=archived' : `/admin/stories/${story.id}`));
});

module.exports = router;
