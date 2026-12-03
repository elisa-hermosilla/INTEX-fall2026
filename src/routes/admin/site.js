// Site Management: staff edit the public site without a developer.
//
// v0.2 layout (team decision after the first draft):
//   - The main page lists every editable section, grouped under the public
//     page it appears on. There is no page list and no dropdown.
//   - Clicking a section opens an editor with only that section's fields.
//   - Preview shows the section full screen, styled like the public site.
//
// Versioning has not changed: it is still per record (a page, a focus area,
// a project or business, a board member). A section is only a group of that
// record's fields, so saving a section updates the record's one draft, and
// publishing or restoring always applies to the whole record. The versioning
// itself lives in src/services/content.js.

const crypto = require('node:crypto');
const express = require('express');
const knex = require('../../db/knex');
const content = require('../../services/content');
const markdown = require('../../services/markdown');
const siteContact = require('../../services/site-contact');
const stale = require('../../services/stale');
const validation = require('../../validation');
const form = require('../../admin/content-form');
const { fmtDate, errorTitle } = require('../../view-helpers');
const { requirePermission } = require('../../middleware/auth');

const router = express.Router();
const canPublish = requirePermission('can_publish');

// ---------------------------------------------------------------- field definitions
// Page blocks by key. Short fields are plain text; long ones are Markdown
// (edited in the visual editor); keys ending in "_photo" are photos.
const BLOCKS = {
  tagline: { label: 'Tagline', type: 'text', max: 120, hint: 'The short line above the headline.' },
  hero_headline: { label: 'Headline', type: 'text', max: 200, required: true },
  hero_intro: { label: 'Opening text', type: 'markdown', max: 1000 },
  hero_photo: { label: 'Leading photo', type: 'photo' },
  cta_heading: { label: 'Closing heading', type: 'text', max: 200 },
  cta_text: { label: 'Closing text', type: 'text', max: 400 },
  intro: { label: 'Introduction', type: 'markdown', max: 2000 },
  mission: { label: 'Mission', type: 'markdown', max: 2000 },
  vision: { label: 'Vision', type: 'markdown', max: 2000 },
  values: { label: 'Values', type: 'markdown', max: 2000 },
  history: { label: 'Our history', type: 'markdown', max: 10000 },
  history_photo: { label: 'History photo', type: 'photo' },
  legal_status: { label: 'Legal status', type: 'markdown', max: 3000 },
  pillar_photo: { label: 'Focus area photo', type: 'photo' },
  contact_name: { label: 'Name shown', type: 'text', max: 100, hint: 'A person or "SR&C Office".' },
  contact_role: { label: 'Line under the name', type: 'text', max: 200 },
  contact_email: { label: 'Email', type: 'text', max: 254, format: 'email', hint: 'Shown on the Contact page, in the footer and in emails. Leave empty to use the built-in address.' },
  contact_phone_1: { label: 'Phone', type: 'text', max: 40, format: 'phone', hint: 'For example +677 715 0132.' },
  contact_phone_2: { label: 'Second phone', type: 'text', max: 40, format: 'phone' },
  contact_address: { label: 'Postal address', type: 'text', max: 200 },
  // v0.7: the named person to contact, shown above the office details on the Contact page.
  person_name: { label: 'Name', type: 'text', max: 100, hint: 'The person visitors can ask for. Leave empty to show only the office details.' },
  person_role: { label: 'Role', type: 'text', max: 200, hint: 'For example Office Manager.' },
  person_email: { label: 'Email', type: 'text', max: 254, format: 'email' },
  person_phone: { label: 'Phone (optional)', type: 'text', max: 40, format: 'phone', hint: 'For example +677 715 0132.' },
  body: { label: 'Page text', type: 'markdown', max: 60000 },
};

function blockDef(key) {
  const known = BLOCKS[key];
  if (known) return { name: key, ...known };
  // A block added later without an entry above still gets a sensible editor.
  const label = key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  return { name: key, label, type: key.endsWith('_photo') ? 'photo' : 'markdown', max: 10000 };
}

// Where each page lives on the public site. The slugs 'info' and
// 'business-profiles' are older identifiers for Impact & Results and
// Projects & Businesses (see the v0.2 migration).
const PAGE_URLS = {
  home: '/', about: '/about', info: '/impact', 'business-profiles': '/projects', stories: '/stories', documents: '/documents',
  'university-projects': '/university-projects', 'get-involved': '/get-involved', contact: '/contact', privacy: '/privacy',
};

// The sections of each page: { key, label, hint, fields, view }.
// "view" names the preview layout in views/admin/site/_preview-section.ejs.
// A page not listed here gets one "Introduction" section, and any block that
// no section claims is collected into "Other text", so nothing is ever
// left without an editor.
const PAGE_SECTIONS = {
  home: [
    { key: 'hero', label: 'Top of the page', hint: 'Tagline, headline, opening text and the leading photo.', fields: ['tagline', 'hero_headline', 'hero_intro', 'hero_photo'], view: 'hero' },
    { key: 'closing', label: 'Closing call to action', hint: 'The band above the footer that invites people to give or partner.', fields: ['cta_heading', 'cta_text'], view: 'closing' },
  ],
  about: [
    { key: 'intro', label: 'Page introduction', hint: 'The short text under the page title.', fields: ['intro'], view: 'intro' },
    { key: 'guides', label: 'Mission, vision and values', hint: 'Shown as "What guides us" on the Home page.', fields: ['mission', 'vision', 'values'], view: 'guides' },
    { key: 'our-history', label: 'Our history', hint: 'The founders’ story and its photo.', fields: ['history', 'history_photo'], view: 'history' },
    { key: 'legal', label: 'Legal status', hint: 'Registration details.', fields: ['legal_status'], view: 'legal' },
  ],
  contact: [
    { key: 'intro', label: 'Page introduction', hint: 'The short text under the page title.', fields: ['intro'], view: 'intro' },
    { key: 'person', label: 'Contact person', hint: 'The named person shown at the top of the Contact page: name, role, email and an optional phone.', fields: ['person_name', 'person_role', 'person_email', 'person_phone'], view: 'person' },
    { key: 'office', label: 'Contact details', hint: 'Name, email, phone numbers and address. Also shown in the footer of every page.', fields: ['contact_name', 'contact_role', 'contact_email', 'contact_phone_1', 'contact_phone_2', 'contact_address'], view: 'office' },
  ],
  privacy: [{ key: 'body', label: 'Privacy policy text', hint: 'The whole policy.', fields: ['body'], view: 'body' }],
};

function pageSections(slug, data) {
  const keys = Object.keys(data);
  const base = PAGE_SECTIONS[slug] || [{ key: 'intro', label: 'Page introduction', hint: 'The short text under the page title.', fields: ['intro'], view: 'intro' }];
  const sections = base.map((s) => ({ ...s, fields: s.fields.filter((f) => keys.includes(f)) })).filter((s) => s.fields.length);
  const claimed = sections.flatMap((s) => s.fields);
  const rest = keys.filter((k) => !claimed.includes(k));
  if (rest.length) sections.push({ key: 'other', label: 'Other text', hint: 'Text on this page that has no section of its own yet.', fields: rest, view: 'generic' });
  return sections;
}

// Each kind of content the editor handles: how to find the record, its
// field definitions, its sections, and where it appears on the public site.
const KINDS = {
  page: {
    type: 'page',
    async load(id) {
      const page = await knex('page').where({ id }).first();
      if (!page || page.slug.startsWith('focus-')) return null; // focus pages are edited as focus areas
      return { id: page.id, slug: page.slug, name: page.title, publicUrl: PAGE_URLS[page.slug] || null };
    },
    defs: (record, data) => Object.keys(data).map(blockDef),
    sections: (record, data) => pageSections(record.slug, data),
  },
  pillar: {
    type: 'pillar',
    async load(id) {
      const pillar = await knex('pillar').where({ id }).first();
      return pillar ? { id: pillar.id, name: `Focus area: ${pillar.name}`, shortName: pillar.name, publicUrl: `/pillars/${pillar.slug}` } : null;
    },
    defs: () => [
      { name: 'intro', label: 'Introduction', type: 'markdown', max: 2000, hint: 'What this focus area is for and who it serves.' },
      { name: 'pillar_photo', label: 'Focus area photo', type: 'photo' },
      { name: 'goals', label: 'Goals', type: 'list', max: 300, hint: 'One goal per line. They appear as a list on the focus area page.' },
    ],
    sections: () => [
      { key: 'intro', label: 'Introduction and photo', hint: 'The text and photo at the top of the focus area page.', fields: ['intro', 'pillar_photo'], view: 'pillar-intro' },
      { key: 'goals', label: 'Goals', hint: 'The list of goals on the focus area page.', fields: ['goals'], view: 'pillar-goals' },
    ],
  },
  project: {
    type: 'project',
    async load(id) {
      const p = await knex('project as p').join('project_type as t', 't.id', 'p.project_type_id').where('p.id', id).first('p.id', 'p.name', 'p.slug', 't.code as type');
      return p ? { id: p.id, name: p.name, publicUrl: p.type === 'business' ? `/businesses/${p.slug}` : '/projects', isBusiness: p.type === 'business' } : null;
    },
    defs: (record) => [
      { name: 'description', label: record.isBusiness ? 'What the business does' : 'What the project does', type: 'markdown', max: 5000, required: true },
      { name: 'photo', label: 'Primary photo', type: 'photo' },
    ],
    sections: (record) => [{ key: 'profile', label: record.name, hint: 'Description and primary photo.', fields: ['description', 'photo'], view: 'project' }],
  },
  board: {
    type: 'board_member',
    async load(id) {
      const b = await knex('board_member').where({ id }).first();
      return b ? { id: b.id, name: b.full_name, publicUrl: '/about#board' } : null;
    },
    defs: () => [
      { name: 'full_name', label: 'Name', type: 'text', max: 100, required: true },
      { name: 'title', label: 'Title', type: 'text', max: 200, required: true },
      { name: 'bio', label: 'Short biography', type: 'markdown', max: 3000 },
      { name: 'photo', label: 'Photo', type: 'photo' },
    ],
    sections: (record) => [{ key: 'profile', label: record.name, hint: 'Name, title, biography and photo.', fields: ['full_name', 'title', 'bio', 'photo'], view: 'board' }],
  },
};

// ---------------------------------------------------------------- the main page
// Everything that can be edited, grouped under the public page it appears on,
// in the order of the public navigation.
async function overview() {
  const [pages, blocks, pillars, projects, board, pageDrafts, pillarDrafts, projectDrafts, boardDrafts] = await Promise.all([
    knex('page').orderBy('sort_order').select('id', 'slug', 'title'),
    knex('page_block').orderBy('sort_order').select('page_id', 'block_key'),
    knex('pillar').orderBy('sort_order').select('id', 'name', 'slug'),
    knex('project as p').join('project_type as t', 't.id', 'p.project_type_id').where('p.is_active', true).orderBy([{ column: 't.sort_order' }, 'p.name']).select('p.id', 'p.name', 't.label as type'),
    knex('board_member').where({ is_active: true }).orderBy('sort_order').select('id', 'full_name as name', 'title'),
    content.draftIds('page'),
    content.draftIds('pillar'),
    content.draftIds('project'),
    content.draftIds('board_member'),
  ]);

  const pageGroup = (slug) => {
    const page = pages.find((p) => p.slug === slug);
    if (!page) return null;
    // Only the block keys are needed to work out the sections.
    const keys = Object.fromEntries(blocks.filter((b) => b.page_id === page.id).map((b) => [b.block_key, '']));
    const base = `/admin/site/page/${page.id}`;
    return {
      id: `page-${slug}`,
      title: page.title,
      publicUrl: PAGE_URLS[slug] || null,
      historyHref: `${base}/history`,
      draft: pageDrafts.includes(page.id),
      sections: pageSections(slug, keys).map((s) => ({ href: `${base}/${s.key}`, label: s.label, hint: s.hint })),
    };
  };
  const records = (rows, kind, drafts, note) => rows.map((r) => ({ href: `/admin/site/${kind}/${r.id}/profile`, label: r.name, hint: note(r), draft: drafts.includes(r.id) }));

  const about = pageGroup('about');
  if (about) about.extra = { title: 'Board and leadership', items: records(board, 'board', boardDrafts, (r) => r.title) };
  const projectsPage = pageGroup('business-profiles');
  if (projectsPage) projectsPage.extra = { title: 'Each project and business', items: records(projects, 'project', projectDrafts, (r) => `${r.type}: description and primary photo`) };
  const stories = pageGroup('stories');
  if (stories) stories.note = { text: 'Stories themselves are written and published under Stories.', href: '/admin/stories' };

  const focus = pillars.map((p) => ({
    id: `pillar-${p.slug}`,
    title: `Focus area: ${p.name}`,
    publicUrl: `/pillars/${p.slug}`,
    historyHref: `/admin/site/pillar/${p.id}/history`,
    draft: pillarDrafts.includes(p.id),
    sections: KINDS.pillar.sections().map((s) => ({ href: `/admin/site/pillar/${p.id}/${s.key}`, label: s.label, hint: s.hint })),
  }));

  const known = ['home', 'about', 'get-involved', 'info', 'stories', 'business-profiles', 'documents', 'university-projects', 'contact', 'privacy'];
  // Pages added later (not in the list above) still show up, at the end.
  const others = pages.filter((p) => !known.includes(p.slug) && !p.slug.startsWith('focus-')).map((p) => pageGroup(p.slug));
  return [pageGroup('home'), about, ...focus, pageGroup('get-involved'), pageGroup('info'), stories, projectsPage, pageGroup('documents'), pageGroup('university-projects'), pageGroup('contact'), pageGroup('privacy'), ...others].filter(Boolean);
}

// ---------------------------------------------------------------- shared loading
async function loadRecord(req) {
  // Own properties only: "__proto__" and "constructor" are not kinds (ERR-04).
  const kind = Object.hasOwn(KINDS, req.params.kind) ? KINDS[req.params.kind] : null;
  const id = validation.toId(req.params.id);
  if (!kind || !id) return null;
  const record = await kind.load(id);
  return record ? { kind, kindName: req.params.kind, record, base: `/admin/site/${req.params.kind}/${id}` } : null;
}

// Adds the section named in the URL, with its field definitions.
async function loadSection(req) {
  const ctx = await loadRecord(req);
  if (!ctx) return null;
  const state = await content.current(ctx.kind.type, ctx.record.id);
  const section = ctx.kind.sections(ctx.record, state.data).find((s) => s.key === req.params.section);
  if (!section) return null;
  const all = ctx.kind.defs(ctx.record, state.data);
  const defs = section.fields.map((name) => all.find((d) => d.name === name)).filter(Boolean);
  return { ...ctx, state, section, defs };
}

// What a preview needs for one section: its layout name and the values.
const previewPart = (record, section, data) => ({ view: section.view, label: section.label, fields: section.fields, record, data });

// ---------------------------------------------------------------- versions and pending changes
// The version token of one SECTION: a short fingerprint of its saved values.
// A form carries the token it was opened with. If someone else saved this
// section since, the token no longer matches and the save is stopped (see
// src/services/stale.js). Saving a different section of the same page does
// not change this token, so two people editing different sections never
// collide (the draft is one per page, but a conflict is only a clash on the
// same fields).
const valuesOf = (data, names) => Object.fromEntries(names.map((n) => [n, data[n]]));
const sectionToken = (data, names) => crypto.createHash('sha1').update(content.stable(valuesOf(data, names))).digest('hex').slice(0, 16);

// How a value is shown beside another person's in the "someone else changed
// this" table.
function showValue(value) {
  if (content.isPhoto(value)) return value.photo_id ? `Photo: ${value.alt || 'no description'}` : 'No photo';
  if (Array.isArray(value)) return value.join('; ');
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return value;
}

// The sections of a record that have unpublished changes, with who changed
// them and when (SITE-04): [{ key, label, text, people, at }], where text reads
// "Our history (edited by Mele, Dec 1)". The person looking is "you".
async function pendingSections(ctx, req, data) {
  const { draft, fields } = await content.draftChanges(ctx.kind.type, ctx.record.id);
  if (!draft) return { draft: null, sections: [], token: '' };
  const sections = ctx.kind.sections(ctx.record, data);
  const claimed = new Set();
  const out = [];
  const describe = (key, label, mine) => {
    const people = [...new Set(mine.map((f) => (f.by === req.user.id ? 'you' : f.byName)))];
    const at = new Date(Math.max(...mine.map((f) => f.at.getTime())));
    out.push({ key, label, people, at, text: `${label} (edited by ${people.join(' and ')}, ${fmtDate(at, { year: false })})` });
  };
  for (const section of sections) {
    const mine = fields.filter((f) => section.fields.includes(f.name));
    mine.forEach((f) => claimed.add(f.name));
    if (mine.length) describe(section.key, section.label, mine);
  }
  const rest = fields.filter((f) => !claimed.has(f.name));
  if (rest.length) describe('other', 'Other text', rest);
  return { draft, sections: out, token: `${draft.id}-${draft.edit_no}` };
}

// Renders the editor. "values" and "errors" are passed when a save failed,
// so the editor shows what was typed next to each problem. "conflict" carries
// the stale-form warning (someone else saved this section first).
async function renderEditor(req, res, ctx, { values = null, errors = {}, status = 200, conflict = null, droppedUploads = [] } = {}) {
  const { record, state, section, defs, base } = ctx;
  const pending = await pendingSections(ctx, req, state.data);
  res.status(status).render('admin/site/edit', {
    title: errorTitle(`${section.label} - Site Management`, errors),
    section: 'site',
    styles: ['/css/admin-site.css'],
    scripts: ['/js/admin-site.js'],
    record,
    part: section,
    base,
    sectionBase: `${base}/${section.key}`,
    defs,
    data: values || state.data,
    errors,
    draft: state.draft,
    pending: pending.sections,
    // Always the CURRENT version, also when re-showing a form after a
    // conflict: the person has now seen what changed, so saving again is allowed.
    versionRow: { version: sectionToken(state.data, section.fields) },
    stale: conflict ? conflict.rows : null,
    who: conflict ? conflict.who : null,
    when: conflict ? conflict.when : null,
    droppedUploads,
    photos: await form.photoOptions(),
    md: markdown.render,
    forEditor: markdown.forEditor,
    canEdit: req.user.can.can_publish,
  });
}
// ---------------------------------------------------------------- routes
router.get('/site', async (req, res) => {
  const groups = await overview();
  // ?page=<card id> opens that page's card; anything that is not a card id is
  // ignored and the first page (Home) opens, so publishing stays three clicks.
  const wanted = typeof req.query.page === 'string' ? req.query.page : '';
  res.render('admin/site/index', {
    title: 'Site Management',
    section: 'site',
    styles: ['/css/admin-site.css'],
    groups,
    openId: groups.some((g) => g.id === wanted) ? wanted : null,
    canEdit: req.user.can.can_publish,
  });
});

// Markdown preview for the older Markdown toolbar (still used on a few forms).
// Uses the same renderer as the public site.
router.post('/markdown-preview', (req, res) => {
  const text = req.body && typeof req.body.text === 'string' ? req.body.text.slice(0, 60000) : '';
  res.json({ html: markdown.render(text) });
});

// Version history for one record (a page, focus area, project or board
// member), with Preview and Restore for every past version.
router.get('/site/:kind/:id/history', async (req, res, next) => {
  const ctx = await loadRecord(req);
  if (!ctx) return next();
  const [state, history] = await Promise.all([content.current(ctx.kind.type, ctx.record.id), content.history(ctx.kind.type, ctx.record.id)]);
  return res.render('admin/site/history', {
    title: `History: ${ctx.record.name}`,
    section: 'site',
    styles: ['/css/admin-site.css'],
    scripts: ['/js/admin-site.js'],
    record: ctx.record,
    base: ctx.base,
    draft: state.draft,
    pending: (await pendingSections(ctx, req, state.data)).sections,
    history,
    canEdit: req.user.can.can_publish,
  });
});

// Full-screen preview of a saved version: every section of the record, as
// that version had it. Restoring brings back the whole record, so the whole
// record is what the preview shows.
router.get('/site/:kind/:id/version/:versionId/preview', async (req, res, next) => {
  const ctx = await loadRecord(req);
  const versionId = validation.toId(req.params.versionId);
  if (!ctx || !versionId) return next();
  const version = await knex('content_version').where({ id: versionId, content_type: ctx.kind.type, record_id: ctx.record.id }).first();
  if (!version) return next();
  const live = await content.getLive(ctx.kind.type, ctx.record.id);
  const data = { ...live, ...version.data };
  return res.render('admin/site/preview', {
    title: `Preview: ${ctx.record.name}`,
    label: version.status === 'draft' ? 'Preview of the draft' : `Preview of version ${version.version_no}`,
    parts: ctx.kind.sections(ctx.record, data).map((s) => previewPart(ctx.record, s, data)),
    md: markdown.render,
  });
});

// The old address of a record's editor: go to its first section.
router.get('/site/:kind/:id', async (req, res, next) => {
  const ctx = await loadRecord(req);
  if (!ctx) return next();
  const state = await content.current(ctx.kind.type, ctx.record.id);
  const first = ctx.kind.sections(ctx.record, state.data)[0];
  return first ? res.redirect(`${ctx.base}/${first.key}`) : next();
});

router.get('/site/:kind/:id/:section', async (req, res, next) => {
  const ctx = await loadSection(req);
  if (!ctx) return next();
  return renderEditor(req, res, ctx);
});

// Preview of one section. GET shows what is saved (the draft if there is
// one); POST shows what is in the form right now, without saving anything.
router.get('/site/:kind/:id/:section/preview', async (req, res, next) => {
  const ctx = await loadSection(req);
  if (!ctx) return next();
  return res.render('admin/site/preview', {
    title: `Preview: ${ctx.section.label}`,
    label: 'Preview',
    parts: [previewPart(ctx.record, ctx.section, ctx.state.data)],
    md: markdown.render,
  });
});

router.post('/site/:kind/:id/:section/preview', canPublish, form.uploads, async (req, res, next) => {
  const ctx = await loadSection(req);
  if (!ctx) return next();
  // A preview must not store anything, so a photo picked from the computer is
  // ignored here (it uploads when the section is saved). Problems with the
  // values are ignored too: the editor reports them on save.
  req.files = [];
  const { data } = await form.readFields(ctx.defs.map((d) => ({ ...d, allowUpload: false })), req, ctx.state.data);
  return res.render('admin/site/preview', {
    title: `Preview: ${ctx.section.label}`,
    label: 'Preview (not saved yet)',
    parts: [previewPart(ctx.record, ctx.section, { ...ctx.state.data, ...data })],
    md: markdown.render,
  });
});

// Save Draft and Publish are two buttons on one form. Publish saves what is
// on the screen as the draft first, then sends the person to a confirm step
// that lists everything the publish will make live (SITE-04).
async function save(req, res, next, { thenPublish }) {
  const ctx = await loadSection(req);
  if (!ctx) return next();
  const { kind, record, state, section, defs, base } = ctx;

  // Stale form (Phase 5): the section was saved by someone else after this
  // form was opened. Nothing is written; the person sees the differences.
  if (stale.isStale({ version: sectionToken(state.data, section.fields) }, req.body._version)) {
    req.files = [];
    const { data: theirs } = await form.readFields(defs.map((d) => ({ ...d, allowUpload: false })), req, state.data);
    const changes = await content.draftChanges(kind.type, record.id);
    const latest = changes.fields.filter((f) => section.fields.includes(f.name)).sort((a, b) => b.at - a.at)[0];
    const rows = stale.compare(valuesOf(state.data, section.fields), theirs, defs.map((d) => ({ name: d.name, label: d.label, format: showValue })));
    return renderEditor(req, res, ctx, { values: { ...state.data, ...theirs }, status: 409, conflict: { rows, who: latest ? latest.byName : null, when: latest ? latest.at : null } });
  }

  const { data: fields, errors, droppedUploads } = await form.readFields(defs, req, state.data);
  if (Object.keys(errors).length) return renderEditor(req, res, ctx, { values: { ...state.data, ...fields }, errors, status: 400, droppedUploads });

  // Only this section's fields are laid over the draft, inside the save's own
  // lock, so another person's save of a different section is never undone.
  const changed = await content.saveDraft(kind.type, record.id, fields, req, { overlay: true });
  if (!thenPublish) {
    req.flash('success', changed ? 'Draft saved. The public site has not changed yet.' : 'No changes to save.');
    return res.redirect(`${base}/${section.key}`);
  }
  // The confirm step exists to show what ELSE the publish would make live
  // (SITE-04). When the only unpublished changes are this person's own, in
  // the section they are looking at, there is nothing else to show, so the
  // publish happens now and the common case stays within three clicks.
  const pending = await pendingSections(ctx, req, { ...state.data, ...fields });
  const onlyMine = pending.sections.every((s) => s.key === section.key && s.people.length === 1 && s.people[0] === 'you');
  if (pending.draft && onlyMine) {
    const published = await content.publish(kind.type, record.id, req);
    siteContact.clear(); // the footer reads contact details from a short cache (SITE-06)
    req.flash('success', published ? `Published. ${record.name} is now live on the public site.` : 'There was no draft to publish.');
    return res.redirect(`${base}/${section.key}`);
  }
  return res.redirect(`${base}/publish?from=${encodeURIComponent(section.key)}`);
}

router.post('/site/:kind/:id/:section/draft', canPublish, form.uploads, (req, res, next) => save(req, res, next, { thenPublish: false }));
router.post('/site/:kind/:id/:section/publish', canPublish, form.uploads, (req, res, next) => save(req, res, next, { thenPublish: true }));

// After discarding or restoring, go back to where the request came from when
// that is one of this record's own screens; otherwise to its history.
function backTo(req, base) {
  const from = typeof req.body.back === 'string' ? req.body.back : '';
  return from.startsWith(`${base}/`) && !from.includes('..') ? from : `${base}/history`;
}

router.post('/site/:kind/:id/discard', canPublish, async (req, res, next) => {
  const ctx = await loadRecord(req);
  if (!ctx) return next();
  const done = await content.discardDraft(ctx.kind.type, ctx.record.id, req);
  req.flash('success', done ? 'Draft discarded. The published version is unchanged.' : 'There was no draft to discard.');
  return res.redirect(backTo(req, ctx.base));
});

// The confirm step before publishing (SITE-04). There is one draft per page,
// so publishing publishes every section with unpublished changes, including
// another person's unfinished work on a different section. This page says so
// first: "Publishing will also publish: Our history (edited by Mele, Dec 1)".
// It is an ordinary page and form, so it works without JavaScript.
router.get('/site/:kind/:id/publish', canPublish, async (req, res, next) => {
  const ctx = await loadRecord(req);
  if (!ctx) return next();
  const state = await content.current(ctx.kind.type, ctx.record.id);
  const pending = await pendingSections(ctx, req, state.data);
  const sections = ctx.kind.sections(ctx.record, state.data);
  const from = sections.some((s) => s.key === req.query.from) ? req.query.from : null;
  return res.render('admin/site/publish', {
    title: `Publish ${ctx.record.name}`,
    section: 'site',
    styles: ['/css/admin-site.css'],
    record: ctx.record,
    base: ctx.base,
    from,
    backHref: from ? `${ctx.base}/${from}` : `${ctx.base}/history`,
    own: pending.sections.filter((s) => s.key === from),
    others: pending.sections.filter((s) => s.key !== from),
    token: pending.token,
  });
});

// Publishes the record's draft as it is saved, once the confirm step has been
// answered (confirm=1). Without it the person is sent to the confirm step.
router.post('/site/:kind/:id/publish-draft', canPublish, async (req, res, next) => {
  const ctx = await loadRecord(req);
  if (!ctx) return next();
  const back = backTo(req, ctx.base);
  const from = back.startsWith(`${ctx.base}/`) && !back.endsWith('/history') ? back.slice(ctx.base.length + 1).split('/')[0] : '';
  const confirmUrl = `${ctx.base}/publish${from ? `?from=${encodeURIComponent(from)}` : ''}`;
  if (req.body.confirm !== '1') return res.redirect(confirmUrl);
  // If the draft was saved again after the person looked at the list, the list
  // is out of date: show it again instead of publishing something unseen.
  const current = await content.getDraft(ctx.kind.type, ctx.record.id);
  if (current && typeof req.body._version === 'string' && req.body._version !== `${current.id}-${current.edit_no}`) {
    req.flash('error', 'The draft changed while you were reading this page. Check the list again before publishing.');
    return res.redirect(confirmUrl);
  }
  const published = await content.publish(ctx.kind.type, ctx.record.id, req);
  // The footer and emails read the contact details from a short-lived cache:
  // clear it so a published change shows at once (SITE-06).
  siteContact.clear();
  req.flash('success', published ? `Published. ${ctx.record.name} is now live on the public site.` : 'There was no draft to publish.');
  return res.redirect(back);
});

router.post('/site/:kind/:id/restore/:versionId', canPublish, async (req, res, next) => {
  const ctx = await loadRecord(req);
  const versionId = validation.toId(req.params.versionId);
  if (!ctx || !versionId) return next();
  const done = await content.restore(ctx.kind.type, ctx.record.id, versionId, req);
  req.flash(done ? 'success' : 'error', done ? `That version of ${ctx.record.name} is now the draft. Preview it, then publish to make it live.` : 'That version could not be found.');
  return res.redirect(`${ctx.base}/history`);
});

// The names of every field that holds Markdown, from the definitions above.
// Used by a test that checks each one is rendered as Markdown on the public site (SITE-01).
router.markdownFieldNames = () => {
  const names = new Set(Object.entries(BLOCKS).filter(([, d]) => d.type === 'markdown').map(([k]) => k));
  for (const defs of [KINDS.pillar.defs(), KINDS.project.defs({ isBusiness: false }), KINDS.board.defs()]) defs.filter((d) => d.type === 'markdown').forEach((d) => names.add(d.name));
  return [...names];
};

module.exports = router;
