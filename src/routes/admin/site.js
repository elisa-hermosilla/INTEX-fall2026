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

const express = require('express');
const knex = require('../../db/knex');
const content = require('../../services/content');
const markdown = require('../../services/markdown');
const form = require('../../admin/content-form');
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
  contact_email: { label: 'Email', type: 'text', max: 254 },
  contact_phone_1: { label: 'Phone', type: 'text', max: 40 },
  contact_phone_2: { label: 'Second phone', type: 'text', max: 40 },
  contact_address: { label: 'Postal address', type: 'text', max: 200 },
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
  const kind = KINDS[req.params.kind];
  const id = Number(req.params.id);
  if (!kind || !Number.isInteger(id)) return null;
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

// Renders the editor. "values" and "errors" are passed when a save failed,
// so the editor shows what was typed next to each problem.
async function renderEditor(req, res, ctx, { values = null, errors = {}, status = 200 } = {}) {
  const { record, state, section, defs, base } = ctx;
  res.status(status).render('admin/site/edit', {
    title: `${section.label} - Site Management`,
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
    photos: await form.photoOptions(),
    md: markdown.render,
    canEdit: req.user.can.can_publish,
  });
}

// ---------------------------------------------------------------- routes
router.get('/site', async (req, res) => {
  res.render('admin/site/index', {
    title: 'Site Management',
    section: 'site',
    styles: ['/css/admin-site.css'],
    groups: await overview(),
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
    history,
    canEdit: req.user.can.can_publish,
  });
});

// Full-screen preview of a saved version: every section of the record, as
// that version had it. Restoring brings back the whole record, so the whole
// record is what the preview shows.
router.get('/site/:kind/:id/version/:versionId/preview', async (req, res, next) => {
  const ctx = await loadRecord(req);
  const versionId = Number(req.params.versionId);
  if (!ctx || !Number.isInteger(versionId)) return next();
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
// on the screen as the draft first, then publishes it, so nothing typed is lost.
async function save(req, res, next, { thenPublish }) {
  const ctx = await loadSection(req);
  if (!ctx) return next();
  const { kind, record, state, section, defs, base } = ctx;
  const { data: fields, errors } = await form.readFields(defs, req, state.data);
  // The section's fields are laid over the rest of the record, because the
  // draft (and each version) is a snapshot of the whole record.
  const data = { ...state.data, ...fields };
  if (Object.keys(errors).length) return renderEditor(req, res, ctx, { values: data, errors, status: 400 });

  const changed = JSON.stringify(data) !== JSON.stringify(state.data);
  if (changed) await content.saveDraft(kind.type, record.id, data, req);
  if (!thenPublish) {
    req.flash('success', changed ? 'Draft saved. The public site has not changed yet.' : 'No changes to save.');
    return res.redirect(`${base}/${section.key}`);
  }
  const published = await content.publish(kind.type, record.id, req);
  req.flash('success', published ? `Published. ${record.name} is now live on the public site.` : 'Nothing to publish: there are no changes since the last published version.');
  return res.redirect(`${base}/${section.key}`);
}

router.post('/site/:kind/:id/:section/draft', canPublish, form.uploads, (req, res, next) => save(req, res, next, { thenPublish: false }));
router.post('/site/:kind/:id/:section/publish', canPublish, form.uploads, (req, res, next) => save(req, res, next, { thenPublish: true }));

// After discarding or restoring, go back to where the request came from when
// that is one of this record's own screens; otherwise to its history.
function backTo(req, base) {
  const from = String(req.body.back || '');
  return from.startsWith(`${base}/`) ? from : `${base}/history`;
}

router.post('/site/:kind/:id/discard', canPublish, async (req, res, next) => {
  const ctx = await loadRecord(req);
  if (!ctx) return next();
  const done = await content.discardDraft(ctx.kind.type, ctx.record.id, req);
  req.flash('success', done ? 'Draft discarded. The published version is unchanged.' : 'There was no draft to discard.');
  return res.redirect(backTo(req, ctx.base));
});

// Publishes the record's draft exactly as it is saved. Used from the history
// page after a restore, where there is no form to read.
router.post('/site/:kind/:id/publish-draft', canPublish, async (req, res, next) => {
  const ctx = await loadRecord(req);
  if (!ctx) return next();
  const published = await content.publish(ctx.kind.type, ctx.record.id, req);
  req.flash('success', published ? `Published. ${ctx.record.name} is now live on the public site.` : 'There was no draft to publish.');
  return res.redirect(backTo(req, ctx.base));
});

router.post('/site/:kind/:id/restore/:versionId', canPublish, async (req, res, next) => {
  const ctx = await loadRecord(req);
  const versionId = Number(req.params.versionId);
  if (!ctx || !Number.isInteger(versionId)) return next();
  const done = await content.restore(ctx.kind.type, ctx.record.id, versionId, req);
  req.flash(done ? 'success' : 'error', done ? `That version of ${ctx.record.name} is now the draft. Preview it, then publish to make it live.` : 'That version could not be found.');
  return res.redirect(`${ctx.base}/history`);
});

module.exports = router;
