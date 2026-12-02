// Stories, and Photos & Consent.
//
// v0.2: the Stories list has three tabs (Unapproved, Current, Archived) with
// one-click Publish, Unpublish, Archive and Restore, and Photos & Consent is
// its own page (/admin/stories/consent).
//
// v0.3: the story page only SHOWS consent (the story's photos and one
// "Consent given" indicator). Consent is managed in one place, Photos &
// Consent, where a photo opens a pop-up listing the people in it; that is
// also the only screen where consent is withdrawn.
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
const form = require('../../admin/content-form');
const { requirePermission } = require('../../middleware/auth');

const router = express.Router();
const canPublish = requirePermission('can_publish');
const canReview = requirePermission('can_review_entries');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const slugify = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 110);

const storyDefs = (entryPhotos) => [
  { name: 'title', label: 'Title', type: 'text', max: 200, required: true, display: 'heading' },
  { name: 'slug', label: 'Web address name', type: 'slug', max: 120, hint: 'Lowercase words joined by hyphens. Leave empty to make it from the title.' },
  { name: 'body', label: 'Story', type: 'markdown', max: 20000, required: true, hint: 'Write for the public. Use first names only, or no names, unless the person agreed to be named.' },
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

// Every photo on an entry, with whether it may be shown publicly and why not.
async function entryPhotos(entryId) {
  const photos = await knex('photo as ph')
    .where('ph.entry_id', entryId)
    .orderBy('ph.created_at')
    .select('ph.id', 'ph.alt_text', 'ph.is_hidden', 'ph.upload_status', knex.raw('exists (select 1 from v_publishable_photo v where v.id = ph.id) as is_public'));
  return photos;
}

async function loadStory(id) {
  if (!Number.isInteger(id)) return null;
  const story = await knex('story as s').where('s.id', id).first('s.*', knex.raw('exists (select 1 from v_public_story v where v.id = s.id) as is_public'));
  return story || null;
}

// Makes sure a web address name is not used by another story.
async function uniqueSlug(wanted, storyId) {
  const base = slugify(wanted) || 'story';
  let slug = base;
  for (let n = 2; n < 50; n += 1) {
    const clash = await knex('story').where({ slug }).modify((q) => storyId && q.whereNot({ id: storyId })).first('id');
    if (!clash) return slug;
    slug = `${base}-${n}`;
  }
  return `${base}-${Date.now()}`;
}

// ---------------------------------------------------------------- list
// Unapproved = written but never published (or unpublished again).
// Current    = published. Archived = taken out of use, restorable.
const STORY_TABS = ['unapproved', 'current', 'archived'];

function storyContext(query) {
  return {
    tab: STORY_TABS.includes(query.tab) ? query.tab : 'unapproved',
    q: String(query.q || '').trim().slice(0, 100),
    pillar: Number(query.pillar) || '',
    project: Number(query.project) || '',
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

router.get('/stories', async (req, res) => {
  // Photos & Consent used to be a tab here; old links go to its own page.
  if (req.query.tab === 'photos') return res.redirect(301, '/admin/stories/consent');
  const ctx = storyContext(req.query);

  const [drafts, stories, counts, pillars, projects, available] = await Promise.all([
    content.draftIds('story'),
    storyQuery(ctx)
      .orderByRaw('s.published_at desc nulls first, s.id desc')
      .select('s.id', 's.title', 's.photo_id', 's.is_featured', 's.published_at', 's.archived_at', 's.updated_at', 'p.name as project_name', 'pl.name as pillar_name', knex.raw('exists (select 1 from v_public_story v where v.id = s.id) as is_public')),
    Promise.all(STORY_TABS.map((tab) => storyQuery(ctx, tab).count('* as n').first())),
    knex('pillar').orderBy('sort_order').select('id', 'name'),
    knex('project').orderBy('name').select('id', 'name'),
    // Approved Story entries that have not been turned into a story yet.
    knex('field_entry as e')
      .join('entry_type as et', 'et.id', 'e.entry_type_id')
      .join('review_status as rs', 'rs.id', 'e.review_status_id')
      .join('project as p', 'p.id', 'e.project_id')
      .where({ 'et.code': 'story', 'rs.code': 'approved' })
      .whereNotExists(knex('story as s').whereRaw('s.source_entry_id = e.id'))
      .orderBy('e.entry_date', 'desc')
      .select('e.id', 'e.entry_date', 'e.note', 'p.name as project_name'),
  ]);
  stories.forEach((story) => { story.hasDraft = drafts.includes(story.id); });

  return res.render('admin/stories/index', {
    title: 'Stories',
    section: 'stories',
    styles: ['/css/admin-site.css', '/css/admin-entries.css'],
    ctx,
    stories,
    counts: Object.fromEntries(STORY_TABS.map((tab, i) => [tab, Number(counts[i].n)])),
    pillars,
    projects,
    available,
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
    q: String(query.q || '').trim().slice(0, 100),
    project: Number(query.project) || '',
    page: Math.max(1, parseInt(query.page, 10) || 1),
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

const PHOTO_COLUMNS = ['ph.id', 'ph.alt_text', 'ph.source', 'ph.is_hidden', 'ph.upload_status', 'ph.entry_id', 'e.entry_date', 'rs.code as entry_status', 'rs.label as entry_status_label', 'p.name as project_name'];

// Adds to each photo the people in it (with their consent) and, in plain
// language, every reason it is not public. Used by the list and by the
// pop-up for one photo, so both always say the same thing.
async function addPeopleAndReasons(photos) {
  const links = await knex('photo_person as pp').join('entry_person as pe', 'pe.id', 'pp.person_id').whereIn('pp.photo_id', photos.map((p) => p.id)).orderBy('pe.full_name').select('pp.photo_id', 'pe.*');
  for (const photo of photos) {
    photo.people = links.filter((l) => l.photo_id === photo.id).map((p) => ({ ...p, consent: consent.status(p) }));
    photo.withoutConsent = photo.people.filter((p) => !p.consent.ok).length;
    photo.reasons = [];
    if (photo.upload_status !== 'uploaded') photo.reasons.push('The upload has not finished.');
    if (photo.is_hidden) photo.reasons.push('A reviewer hid this photo.');
    if (photo.entry_id && photo.entry_status !== 'approved') photo.reasons.push(`Its field entry is ${String(photo.entry_status_label).toLowerCase()}, not approved.`);
    photo.people.filter((p) => !p.consent.ok).forEach((p) => photo.reasons.push(`${p.full_name}: ${p.consent.label.toLowerCase()}.`));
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
    canWithdraw: req.user.can.can_review_entries,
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

router.get('/stories/consent/photos/:photoId', async (req, res, next) => {
  if (!UUID.test(req.params.photoId)) return next();
  const [photo] = await consentQuery({ q: '', project: '' }, 'all')
    .where('ph.id', req.params.photoId)
    .select(...PHOTO_COLUMNS, knex.raw(`${IS_PUBLIC_SQL} as is_public`));
  if (!photo) return next();
  await addPeopleAndReasons([photo]);
  const back = backTo(req.query.back);
  return res.render('admin/stories/consent-photo', {
    title: 'People in this photo',
    section: 'consent',
    styles: ['/css/admin-entries.css'],
    photo,
    back,
    canWithdraw: req.user.can.can_review_entries,
  });
});

// ---------------------------------------------------------------- consent withdrawal
// A full page (not only a dialog) so it works without JavaScript and can
// explain the consequence in plain language before anything happens.

router.get('/stories/people/:personId/withdraw', canReview, async (req, res, next) => {
  if (!UUID.test(req.params.personId)) return next();
  const person = await knex('entry_person').where({ id: req.params.personId }).first();
  if (!person) return next();
  const [photoCount, storyCount] = await Promise.all([
    knex('photo_person').where({ person_id: person.id }).count('* as n').first(),
    knex('story').where({ source_entry_id: person.entry_id }).whereNull('archived_at').count('* as n').first(),
  ]);
  return res.render('admin/stories/withdraw', { title: 'Withdraw consent', section: 'consent', styles: ['/css/admin-site.css', '/css/admin-entries.css'], person, status: consent.status(person), photoCount: Number(photoCount.n), storyCount: Number(storyCount.n), back: backTo(req.query.back) });
});

router.post('/stories/people/:personId/withdraw', canReview, async (req, res, next) => {
  if (!UUID.test(req.params.personId)) return next();
  const person = await consent.withdraw(req.params.personId, req, req.body.reason);
  if (!person) return next();
  req.flash('success', `Consent withdrawn for ${person.full_name}. Everything showing them has left the public site.`);
  return res.redirect(backTo(req.body.back));
});

// ---------------------------------------------------------------- create
router.get('/stories/new', canPublish, async (req, res, next) => {
  const entryId = String(req.query.entry || '');
  if (!UUID.test(entryId)) return next();
  const entry = await sourceEntry(entryId);
  if (!entry || entry.type !== 'story' || entry.status !== 'approved') {
    req.flash('error', 'A story can only be made from an approved Story field entry.');
    return res.redirect('/admin/stories');
  }
  const existing = await knex('story').where({ source_entry_id: entryId }).first('id');
  if (existing) return res.redirect(`/admin/stories/${existing.id}`);
  const photos = (await form.photoOptions({ entryId })).map((p) => ({ ...p, project_name: p.alt_text || 'Photo from this entry' }));
  const first = photos[0];
  return res.render('admin/stories/new', {
    title: 'New story',
    section: 'stories',
    styles: ['/css/admin-site.css', '/css/admin-entries.css'],
    entry,
    people: await consent.peopleForEntry(entryId),
    photosOfEntry: await entryPhotos(entryId),
    defs: storyDefs(photos).filter((d) => d.name !== 'is_featured'),
    // Start from the raw story so the editor rewrites rather than retypes.
    data: { title: '', slug: '', body: entry.note || '', photo: content.photoValue(first ? first.id : null, first ? first.alt_text || '' : '') },
    errors: {},
    photos,
    canEdit: true,
  });
});

router.post('/stories', canPublish, form.uploads, async (req, res, next) => {
  const entryId = String(req.query.entry || '');
  if (!UUID.test(entryId)) return next();
  const entry = await sourceEntry(entryId);
  if (!entry || entry.type !== 'story' || entry.status !== 'approved') return next();
  const existing = await knex('story').where({ source_entry_id: entryId }).first('id');
  if (existing) return res.redirect(`/admin/stories/${existing.id}`);

  const photos = await form.photoOptions({ entryId });
  const defs = storyDefs(photos).filter((d) => d.name !== 'is_featured');
  const { data, errors } = await form.readFields(defs, req, {}, { allowedPhotos: photos.map((p) => p.id) });
  if (Object.keys(errors).length) {
    return res.status(400).render('admin/stories/new', { title: 'New story', section: 'stories', styles: ['/css/admin-site.css', '/css/admin-entries.css'], entry, people: await consent.peopleForEntry(entryId), photosOfEntry: await entryPhotos(entryId), defs, data, errors, photos, canEdit: true });
  }
  data.slug = await uniqueSlug(data.slug || data.title, null);
  data.is_featured = false;

  // The live row exists from the start but is not public until first publish.
  const [story] = await knex('story')
    .insert({ title: data.title, slug: data.slug, body: data.body, source_entry_id: entryId, photo_id: data.photo.photo_id, created_by: req.user.id })
    .returning('id');
  await content.saveDraft('story', story.id, data, req, { action: 'create', note: 'Created a draft of' });
  req.flash('success', 'Story draft created. Check it, then publish to put it on the public site.');
  return res.redirect(`/admin/stories/${story.id}`);
});

// ---------------------------------------------------------------- edit
async function renderStory(req, res, story, { values = null, errors = {}, status = 200 } = {}) {
  const [state, history, entry, people, photosOfEntry] = await Promise.all([
    content.current('story', story.id),
    content.history('story', story.id),
    sourceEntry(story.source_entry_id),
    consent.peopleForEntry(story.source_entry_id),
    entryPhotos(story.source_entry_id),
  ]);
  const choosable = photosOfEntry.filter((p) => p.is_public).map((p) => ({ id: p.id, alt_text: p.alt_text || 'Photo from this entry' }));
  // Why a published story is not showing publicly, in plain language.
  const hiddenReasons = [];
  if (story.published_at && !story.archived_at && !story.is_public) {
    if (entry.status !== 'approved') hiddenReasons.push(`Its field entry is ${entry.status_label.toLowerCase()}, not approved.`);
    people.filter((p) => !p.consent.ok).forEach((p) => hiddenReasons.push(`${p.full_name}: ${p.consent.label.toLowerCase()}.`));
  }
  res.status(status).render('admin/stories/edit', {
    title: story.title,
    section: 'stories',
    styles: ['/css/admin-site.css', '/css/admin-entries.css'],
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
    photos: choosable,
    md: markdown.render,
    canEdit: req.user.can.can_publish && !story.archived_at,
  });
}

router.get('/stories/:id', async (req, res, next) => {
  const story = await loadStory(Number(req.params.id));
  if (!story) return next();
  return renderStory(req, res, story);
});

async function saveStory(req, res, next, { thenPublish }) {
  const story = await loadStory(Number(req.params.id));
  if (!story || story.archived_at) return next();
  const state = await content.current('story', story.id);
  const allowed = (await form.photoOptions({ entryId: story.source_entry_id })).map((p) => p.id);
  const { data, errors } = await form.readFields(storyDefs([]), req, state.data, { allowedPhotos: allowed });
  if (Object.keys(errors).length) return renderStory(req, res, story, { values: data, errors, status: 400 });
  data.slug = await uniqueSlug(data.slug || data.title, story.id);

  const changed = JSON.stringify(data) !== JSON.stringify(state.data);
  if (changed) await content.saveDraft('story', story.id, data, req);
  if (!thenPublish) {
    req.flash('success', changed ? 'Draft saved. The public site has not changed yet.' : 'No changes to save.');
    return res.redirect(`/admin/stories/${story.id}`);
  }
  const published = await content.publish('story', story.id, req);
  if (!published && !story.published_at) {
    // First publish of a story whose draft was already applied: just switch it on.
    await knex('story').where({ id: story.id }).update({ published_at: knex.fn.now() });
    await audit.log(req, { action: 'publish', table: 'cms.story', recordId: story.id, summary: `Published the story "${story.title}"` });
  }
  req.flash('success', published || !story.published_at ? 'Published. The story is on the public site if everyone in it has given consent.' : 'Nothing to publish: there are no changes since the last published version.');
  return res.redirect(`/admin/stories/${story.id}`);
}

// Where a one-click action from the list returns to: the tab it was pressed on.
const listReturn = (req, fallback) => (typeof req.body.back === 'string' && req.body.back.startsWith('/admin/stories') && !req.body.back.includes('//') && !req.body.back.includes('\\') ? req.body.back : fallback);

// One-click Publish from the Unapproved tab: publishes the story as it is
// saved (its draft, if it has one), with no form to fill in.
router.post('/stories/:id/publish-now', canPublish, async (req, res, next) => {
  const story = await loadStory(Number(req.params.id));
  if (!story || story.archived_at) return next();
  const published = await content.publish('story', story.id, req);
  if (!published && !story.published_at) {
    await knex('story').where({ id: story.id }).update({ published_at: knex.fn.now() });
    await audit.log(req, { action: 'publish', table: 'cms.story', recordId: story.id, summary: `Published the story "${story.title}"` });
  }
  req.flash('success', `Published "${story.title}". It is on the public site if everyone in it has given consent.`);
  return res.redirect(listReturn(req, `/admin/stories/${story.id}`));
});

router.post('/stories/:id/draft', canPublish, form.uploads, (req, res, next) => saveStory(req, res, next, { thenPublish: false }));
router.post('/stories/:id/publish', canPublish, form.uploads, (req, res, next) => saveStory(req, res, next, { thenPublish: true }));

router.post('/stories/:id/discard', canPublish, async (req, res, next) => {
  const story = await loadStory(Number(req.params.id));
  if (!story) return next();
  const done = await content.discardDraft('story', story.id, req);
  req.flash('success', done ? 'Draft discarded.' : 'There was no draft to discard.');
  return res.redirect(`/admin/stories/${story.id}`);
});

router.post('/stories/:id/restore/:versionId', canPublish, async (req, res, next) => {
  const story = await loadStory(Number(req.params.id));
  const versionId = Number(req.params.versionId);
  if (!story || !Number.isInteger(versionId)) return next();
  const done = await content.restore('story', story.id, versionId, req);
  req.flash(done ? 'success' : 'error', done ? 'That version is now the draft. Check it, then publish to make it live.' : 'That version could not be found.');
  return res.redirect(`/admin/stories/${story.id}`);
});

// Unpublish takes the story off the public site but keeps it and its history.
router.post('/stories/:id/unpublish', canPublish, async (req, res, next) => {
  const story = await loadStory(Number(req.params.id));
  if (!story) return next();
  await knex('story').where({ id: story.id }).update({ published_at: null, is_featured: false });
  await audit.log(req, { action: 'update', table: 'cms.story', recordId: story.id, summary: `Unpublished the story "${story.title}"`, changes: { published_at: [story.published_at, null] } });
  req.flash('success', `"${story.title}" is no longer on the public site. It is in the Unapproved tab and can be published again at any time.`);
  return res.redirect(listReturn(req, `/admin/stories/${story.id}`));
});

// Archive instead of delete: the story leaves lists and the public site but
// keeps its links and history. Admins and editors can restore it.
router.post('/stories/:id/archive', canPublish, async (req, res, next) => {
  const story = await loadStory(Number(req.params.id));
  if (!story) return next();
  const archive = req.body.archive !== '0';
  await knex('story').where({ id: story.id }).update(archive ? { archived_at: knex.fn.now(), archived_by: req.user.id, is_featured: false } : { archived_at: null, archived_by: null });
  await audit.log(req, { action: archive ? 'archive' : 'restore', table: 'cms.story', recordId: story.id, summary: `${archive ? 'Archived' : 'Restored'} the story "${story.title}"` });
  req.flash('success', archive ? `"${story.title}" archived. It is off the public site and can be restored from the Archived tab.` : `"${story.title}" restored.`);
  return res.redirect(listReturn(req, archive ? '/admin/stories?tab=archived' : `/admin/stories/${story.id}`));
});

module.exports = router;
