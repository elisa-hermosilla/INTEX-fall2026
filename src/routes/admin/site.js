// Site management: staff edit public pages, focus areas, business and
// project profiles and board members without a developer.
//
// Every change is saved as a draft first. An editor or admin publishes it,
// and every published version stays in the history and can be restored.
// The versioning itself lives in src/services/content.js; this file only
// describes which fields each kind of content has.

const express = require('express');
const knex = require('../../db/knex');
const content = require('../../services/content');
const markdown = require('../../services/markdown');
const form = require('../../admin/content-form');
const { requirePermission } = require('../../middleware/auth');

const router = express.Router();
const canPublish = requirePermission('can_publish');

// ---------------------------------------------------------------- field definitions
// Page blocks by key. Short fields are plain text; long ones are Markdown;
// keys ending in "_photo" are photos (team decision "Site content format").
const BLOCKS = {
  hero_headline: { label: 'Headline', type: 'text', max: 200, required: true, display: 'heading' },
  hero_intro: { label: 'Mission statement', type: 'markdown', max: 1000 },
  hero_photo: { label: 'Leading photo', type: 'photo' },
  cta_heading: { label: 'Closing heading', type: 'text', max: 200, display: 'heading' },
  cta_text: { label: 'Closing text', type: 'text', max: 400 },
  intro: { label: 'Introduction', type: 'markdown', max: 2000 },
  mission: { label: 'Mission', type: 'markdown', max: 2000 },
  vision: { label: 'Vision', type: 'markdown', max: 2000 },
  values: { label: 'Values', type: 'markdown', max: 2000 },
  history: { label: 'Our history', type: 'markdown', max: 10000 },
  history_photo: { label: 'History photo', type: 'photo' },
  legal_status: { label: 'Legal status', type: 'markdown', max: 3000 },
  pillar_photo: { label: 'Focus area photo', type: 'photo' },
  contact_name: { label: 'Contact person: name', type: 'text', max: 100 },
  contact_role: { label: 'Contact person: role', type: 'text', max: 200 },
  contact_email: { label: 'Contact person: email', type: 'text', max: 254 },
  contact_photo: { label: 'Contact person: photo', type: 'photo' },
  body: { label: 'Page text', type: 'markdown', max: 60000 },
};

function blockDef(key) {
  const known = BLOCKS[key];
  if (known) return { name: key, ...known };
  // A block added later without an entry above still gets a sensible editor.
  const label = key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  return { name: key, label, type: key.endsWith('_photo') ? 'photo' : 'markdown', max: 10000 };
}

const PAGE_URLS = { home: '/', about: '/about', info: '/info', 'business-profiles': '/info#our-businesses', 'get-involved': '/get-involved', contact: '/contact', privacy: '/privacy' };

// Each kind of content the editor handles: how to find the record, which
// fields it has, and where it appears on the public site.
const KINDS = {
  page: {
    type: 'page',
    async load(id) {
      const page = await knex('page').where({ id }).first();
      if (!page || page.slug.startsWith('focus-')) return null; // focus pages are edited as focus areas
      return { id: page.id, slug: page.slug, name: page.title, publicUrl: PAGE_URLS[page.slug] || null, isHome: page.slug === 'home' };
    },
    defs(record, data) {
      const keys = Object.keys(data);
      // The named contact person also has a photo (editable content, not hard-coded).
      if (record.slug === 'contact' && !keys.includes('contact_photo')) keys.push('contact_photo');
      return keys.map(blockDef);
    },
  },
  pillar: {
    type: 'pillar',
    async load(id) {
      const pillar = await knex('pillar').where({ id }).first();
      return pillar ? { id: pillar.id, name: `Focus area: ${pillar.name}`, publicUrl: `/pillars/${pillar.slug}` } : null;
    },
    defs: () => [
      { name: 'intro', label: 'Introduction', type: 'markdown', max: 2000, hint: 'What this focus area is for and who it serves.' },
      { name: 'pillar_photo', label: 'Focus area photo', type: 'photo' },
      { name: 'goals', label: 'Goals', type: 'list', max: 300, hint: 'One goal per line. They appear as a list on the focus area page.' },
    ],
  },
  project: {
    type: 'project',
    async load(id) {
      const p = await knex('project as p').join('project_type as t', 't.id', 'p.project_type_id').where('p.id', id).first('p.id', 'p.name', 'p.slug', 't.code as type');
      return p ? { id: p.id, name: p.name, publicUrl: p.type === 'business' ? `/businesses/${p.slug}` : '/info#impact-map', isBusiness: p.type === 'business' } : null;
    },
    defs: (record) => [
      { name: 'description', label: record.isBusiness ? 'What the business does' : 'What the project does', type: 'markdown', max: 5000, required: true },
      { name: 'photo', label: 'Cover photo', type: 'photo' },
    ],
  },
  board: {
    type: 'board_member',
    async load(id) {
      const b = await knex('board_member').where({ id }).first();
      return b ? { id: b.id, name: b.full_name, publicUrl: '/about#board' } : null;
    },
    defs: () => [
      { name: 'full_name', label: 'Name', type: 'text', max: 100, required: true, display: 'heading' },
      { name: 'title', label: 'Title', type: 'text', max: 200, required: true },
      { name: 'bio', label: 'Short biography', type: 'markdown', max: 3000 },
      { name: 'photo', label: 'Photo', type: 'photo' },
    ],
  },
};

// ---------------------------------------------------------------- shared loading
// The left-hand list of everything that can be edited, with Draft markers.
async function navigation() {
  const [pages, pillars, projects, board, pageDrafts, pillarDrafts, projectDrafts, boardDrafts] = await Promise.all([
    knex('page').orderBy('sort_order').select('id', 'slug', 'title'),
    knex('pillar').orderBy('sort_order').select('id', 'name'),
    knex('project as p').join('project_type as t', 't.id', 'p.project_type_id').where('p.is_active', true).orderBy([{ column: 't.sort_order', order: 'desc' }, 'p.name']).select('p.id', 'p.name', 't.label as type'),
    knex('board_member').where({ is_active: true }).orderBy('sort_order').select('id', 'full_name as name'),
    content.draftIds('page'),
    content.draftIds('pillar'),
    content.draftIds('project'),
    content.draftIds('board_member'),
  ]);
  const mark = (rows, kind, drafts, name = 'name') => rows.map((r) => ({ href: `/admin/site/${kind}/${r.id}`, key: `${kind}:${r.id}`, name: r[name], note: r.type || null, draft: drafts.includes(r.id) }));
  return [
    { title: 'Pages', items: mark(pages.filter((p) => !p.slug.startsWith('focus-')), 'page', pageDrafts, 'title'), open: true },
    { title: 'Focus areas', items: mark(pillars, 'pillar', pillarDrafts).map((i) => ({ ...i, name: `Focus area: ${i.name}` })), open: true },
    { title: 'Businesses and projects', items: mark(projects, 'project', projectDrafts) },
    { title: 'Board and leadership', items: mark(board, 'board', boardDrafts) },
  ];
}

async function loadRecord(req) {
  const kind = KINDS[req.params.kind];
  const id = Number(req.params.id);
  if (!kind || !Number.isInteger(id)) return null;
  const record = await kind.load(id);
  return record ? { kind, kindName: req.params.kind, record } : null;
}

// Renders the editor. "values" and "errors" are passed when a save failed,
// so the editor shows what was typed next to each problem.
async function renderEditor(req, res, ctx, { values = null, errors = {}, status = 200 } = {}) {
  const { kind, kindName, record } = ctx;
  const [state, history, nav, photos] = await Promise.all([content.current(kind.type, record.id), content.history(kind.type, record.id), navigation(), form.photoOptions()]);
  const data = values || state.data;
  const defs = kind.defs(record, state.data);
  res.status(status).render('admin/site/edit', {
    title: 'Site management',
    section: 'site',
    styles: ['/css/admin-site.css'],
    nav,
    activeKey: `${kindName}:${record.id}`,
    record,
    base: `/admin/site/${kindName}/${record.id}`,
    defs,
    data,
    errors,
    draft: state.draft,
    history,
    photos,
    md: markdown.render,
    canEdit: req.user.can.can_publish,
  });
}

// ---------------------------------------------------------------- routes
router.get('/site', async (req, res) => {
  const home = await knex('page').where({ slug: 'home' }).first('id');
  const first = home || (await knex('page').orderBy('sort_order').first('id'));
  res.redirect(`/admin/site/page/${first.id}`);
});

// Markdown preview for the editor toolbar. Uses the same renderer as the
// public site, so the preview is exactly what will be published.
router.post('/markdown-preview', (req, res) => {
  const text = req.body && typeof req.body.text === 'string' ? req.body.text.slice(0, 60000) : '';
  res.json({ html: markdown.render(text) });
});

router.get('/site/:kind/:id', async (req, res, next) => {
  const ctx = await loadRecord(req);
  if (!ctx) return next();
  return renderEditor(req, res, ctx);
});

// Save draft and Publish are two buttons on one form. Publish saves what is
// on the screen as the draft first, then publishes it, so nothing typed is lost.
async function save(req, res, next, { thenPublish }) {
  const ctx = await loadRecord(req);
  if (!ctx) return next();
  const { kind, record } = ctx;
  const state = await content.current(kind.type, record.id);
  const defs = kind.defs(record, state.data);
  const { data, errors } = await form.readFields(defs, req, state.data);
  if (Object.keys(errors).length) return renderEditor(req, res, ctx, { values: data, errors, status: 400 });

  const changed = JSON.stringify(data) !== JSON.stringify(state.data);
  if (changed) await content.saveDraft(kind.type, record.id, data, req);
  const base = `/admin/site/${req.params.kind}/${record.id}`;
  if (!thenPublish) {
    req.flash('success', changed ? 'Draft saved. The public site has not changed yet.' : 'No changes to save.');
    return res.redirect(base);
  }
  const published = await content.publish(kind.type, record.id, req);
  req.flash('success', published ? `Published. ${record.name} is now live on the public site.` : 'Nothing to publish: there are no changes since the last published version.');
  return res.redirect(base);
}

router.post('/site/:kind/:id/draft', canPublish, form.uploads, (req, res, next) => save(req, res, next, { thenPublish: false }));
router.post('/site/:kind/:id/publish', canPublish, form.uploads, (req, res, next) => save(req, res, next, { thenPublish: true }));

router.post('/site/:kind/:id/discard', canPublish, async (req, res, next) => {
  const ctx = await loadRecord(req);
  if (!ctx) return next();
  const done = await content.discardDraft(ctx.kind.type, ctx.record.id, req);
  req.flash('success', done ? 'Draft discarded. The published version is unchanged.' : 'There was no draft to discard.');
  return res.redirect(`/admin/site/${req.params.kind}/${ctx.record.id}`);
});

router.post('/site/:kind/:id/restore/:versionId', canPublish, async (req, res, next) => {
  const ctx = await loadRecord(req);
  const versionId = Number(req.params.versionId);
  if (!ctx || !Number.isInteger(versionId)) return next();
  const done = await content.restore(ctx.kind.type, ctx.record.id, versionId, req);
  req.flash(done ? 'success' : 'error', done ? 'That version is now the draft. Check it, then publish to make it live.' : 'That version could not be found.');
  return res.redirect(`/admin/site/${req.params.kind}/${ctx.record.id}`);
});

module.exports = router;
