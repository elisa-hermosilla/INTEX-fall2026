// Projects & Businesses (v0.2): its own page in the sidebar instead of a card
// under Manage Data.
//
//   /admin/projects            Projects and Businesses tabs, search, Filters
//   /admin/projects/:id        one project's details. On the list the same
//                              details open in a pop-up; this page is what
//                              the row link leads to without JavaScript.
//   /admin/projects/:id/active Deactivate / Reactivate (admins)
//   /admin/projects/:id/staff  Manage Staff: who is assigned (admins; v0.6)
//
// Everyone with an admin-site role can look. Adding, editing and
// deactivating stay admin-only, as they were under Manage Data; the add and
// edit form is still the generic one at /admin/data/projects/... (see
// src/admin/data-tables.js), which sends people back here when they save.
//
// A project is never deleted: deactivating hides it from the public site,
// the field app's project list and dropdowns, and keeps its entries.

const express = require('express');
const knex = require('../../db/knex');
const audit = require('../../services/audit');
const assignments = require('../../services/assignments');
const submitOnce = require('../../services/submit-once');
const markdown = require('../../services/markdown');
const validation = require('../../validation');
const { requireAdmin } = require('../../middleware/auth');

const router = express.Router();
const STYLES = ['/css/admin-manage.css'];

// Ids and filter values: plain digits inside the integer range, else nothing (ERR-02).
const toId = (v) => validation.toId(typeof v === 'string' ? v : '');
const PAGE_SIZE = 50; // LOAD-09: the list is paged

// Everything shown about a project, in one query: its lookups, the staff
// assigned to it, its primary photo and a little activity.
//   forList: leaves the full description out and takes a short start of it
//   instead, so 500 rows never carry 500 long Markdown bodies (LOAD-09).
function projectQuery({ forList = false } = {}) {
  const columns = forList ? ['p.id', 'p.name', 'p.slug', 'p.project_type_id', 'p.pillar_id', 'p.province_id', 'p.village', 'p.latitude', 'p.longitude', 'p.start_date', 'p.is_active', 'p.created_at', 'p.updated_at', 'p.photo_id', knex.raw('left(p.description, 300) as description_start')] : ['p.*'];
  return knex('project as p')
    .join('project_type as t', 't.id', 'p.project_type_id')
    .join('pillar as pl', 'pl.id', 'p.pillar_id')
    .join('province as pr', 'pr.id', 'p.province_id')
    .leftJoin('photo as ph', 'ph.id', 'p.photo_id')
    .select(
      ...columns,
      't.code as type',
      't.label as type_label',
      'pl.name as pillar_name',
      'pr.name as province',
      'ph.alt_text as photo_alt',
      knex.raw(`(select coalesce(json_agg(json_build_object('id', u.id, 'name', u.first_name || ' ' || u.last_name, 'active', u.is_active) order by u.first_name, u.last_name), '[]')
                 from user_assignment ua join staff_user u on u.id = ua.user_id where ua.project_id = p.id) as staff`),
      knex.raw('(select count(*)::int from field_entry e where e.project_id = p.id) as entries'),
      knex.raw('(select max(e.entry_date) from field_entry e where e.project_id = p.id) as last_entry_date')
    );
}

router.get('/projects', async (req, res) => {
  const tab = req.query.tab === 'businesses' ? 'businesses' : 'projects';
  const type = tab === 'businesses' ? 'business' : 'project';
  const search = validation.stripControl(typeof req.query.q === 'string' ? req.query.q : '').trim().slice(0, 100);
  const [pillars, provinces, counts] = await Promise.all([
    knex('pillar').where({ is_active: true }).orderBy('sort_order').select('id', 'name'),
    knex('province').where({ is_active: true }).orderBy('name').select('id', 'name'),
    knex('project as p').join('project_type as t', 't.id', 'p.project_type_id').where('p.is_active', true).groupBy('t.code').select('t.code', knex.raw('count(*)::int as n')),
  ]);
  // Only accept filter values that are real choices.
  const pillar = pillars.some((p) => p.id === toId(req.query.pillar)) ? toId(req.query.pillar) : '';
  const province = provinces.some((p) => p.id === toId(req.query.province)) ? toId(req.query.province) : '';
  const status = req.query.status === 'inactive' ? 'inactive' : '';

  const page = toId(req.query.page) || 1;

  // The same filters count the rows and fetch one page of them.
  const filtered = (query) => query
    .where('t.code', type)
    .where('p.is_active', status !== 'inactive')
    .modify((q) => {
      if (pillar) q.where('p.pillar_id', pillar);
      if (province) q.where('p.province_id', province);
      if (search) {
        // Bound as a parameter; % and _ in the search text are matched literally.
        const like = `%${search.replace(/[%_\\]/g, '\\$&')}%`;
        q.where((w) => w.where('p.name', 'ilike', like).orWhere('p.village', 'ilike', like).orWhere('p.description', 'ilike', like));
      }
    });
  const total = Number((await filtered(knex('project as p').join('project_type as t', 't.id', 'p.project_type_id')).count('* as n').first()).n);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const rows = await filtered(projectQuery({ forList: true })).orderBy('p.name').orderBy('p.id').limit(PAGE_SIZE).offset((Math.min(page, pages) - 1) * PAGE_SIZE);
  // The list shows a plain-text start of each description; the full text is on the project's own page.
  rows.forEach((row) => {
    row.descriptionStart = markdown.excerpt(row.description_start || '', 200);
  });

  const countOf = (code) => (counts.find((c) => c.code === code) || { n: 0 }).n;
  res.render('admin/projects/index', {
    title: 'Projects & Businesses',
    section: 'projects',
    styles: STYLES,
    tab,
    tabs: [
      { key: 'projects', label: 'Projects', count: countOf('project') },
      { key: 'businesses', label: 'Businesses', count: countOf('business') },
    ],
    search,
    pillar,
    province,
    status,
    pillars,
    provinces,
    rows,
    total,
    page: Math.min(page, pages),
    pages,
    filtersOpen: req.query.filters === 'open',
  });
});

async function loadProject(id) {
  if (!id) return null;
  const row = await projectQuery().where('p.id', id).first();
  if (row) row.descriptionHtml = markdown.render(row.description || '');
  return row || null;
}

router.get('/projects/:id', async (req, res, next) => {
  const project = await loadProject(toId(req.params.id));
  if (!project) return next();
  return res.render('admin/projects/show', { title: project.name, section: 'projects', styles: STYLES, project });
});

// Deactivate or reactivate. The public site, the field app and every
// dropdown only list active projects, so this takes effect straight away.
router.post('/projects/:id/active', requireAdmin, async (req, res, next) => {
  const project = await loadProject(toId(req.params.id));
  if (!project) return next();
  // Only "0" or "1" is a decision. Anything else used to deactivate (SITE-09).
  if (req.body.active !== '0' && req.body.active !== '1') return next(Object.assign(new Error('That request was not understood.'), { status: 400 }));
  const makeActive = req.body.active === '1';
  if (project.is_active !== makeActive) {
    await knex.transaction(async (trx) => {
      await trx('project').where({ id: project.id }).update({ is_active: makeActive, updated_at: trx.fn.now() });
      await audit.log(req, {
        action: makeActive ? 'restore' : 'archive',
        table: 'core.project',
        recordId: project.id,
        summary: `${makeActive ? 'Reactivated' : 'Deactivated'} ${project.type} "${project.name}"`,
        changes: { is_active: [project.is_active, makeActive] },
        trx,
      });
    });
  }
  req.flash('success', makeActive ? `"${project.name}" is active again.` : `"${project.name}" was deactivated. To find it again, open Filters and set Status to Deactivated.`);
  return res.redirect(`/admin/projects?tab=${project.type === 'business' ? 'businesses' : 'projects'}`);
});

// ---------------------------------------------------------------- Manage Staff (v0.6)
// Assign field staff to a project from the project itself. The same rows
// (core.user_assignment) can be changed from a user's page; both go through
// services/assignments.js so the add/remove rule is written once.
//
//   GET  /projects/:id/staff   the checklist (a page; the pop-up through data-modal)
//   POST /projects/:id/staff   save: adds what was ticked, removes what was unticked
//
// Admin only, like editing users. Only active people with the Field staff
// role can be newly assigned; someone already assigned stays listed (and
// ticked) even when deactivated, so saving never drops them by accident.

// Where to return to after saving: the page the admin came from, when it is
// a Projects page of this site; otherwise the project's own page.
function backTo(value, fallback) {
  return typeof value === 'string' && /^\/admin\/projects(\/|\?|$)/.test(value) && !value.includes('//') && !value.includes('\\') ? value : fallback;
}

async function staffChoices(project) {
  const assigned = (await knex('user_assignment').where({ project_id: project.id }).select('user_id')).map((r) => r.user_id);
  const people = await knex('staff_user as u')
    .where((w) => w
      .whereExists(knex('user_role as ur').join('role as r', 'r.id', 'ur.role_id').whereRaw('ur.user_id = u.id').where('r.code', 'field_staff').andWhere('u.is_active', true).select(knex.raw('1')))
      .orWhereIn('u.id', assigned.length ? assigned : [0]))
    .orderBy(['u.first_name', 'u.last_name', 'u.id'])
    .select('u.id', 'u.first_name', 'u.last_name', 'u.is_active');
  return { assigned, people: people.map((u) => ({ id: u.id, name: `${u.first_name} ${u.last_name}`, shown: `${u.first_name} ${u.last_name}${u.is_active ? '' : ' (deactivated)'}`, active: u.is_active })) };
}

async function renderStaff(res, project, { back, ticked, errors = {} }, status = 200) {
  const { assigned, people } = await staffChoices(project);
  return res.status(status).render('admin/projects/staff', {
    title: 'Manage Staff',
    section: 'projects',
    styles: STYLES,
    project,
    people,
    ticked: ticked || assigned,
    back,
    errors,
  });
}

router.get('/projects/:id/staff', requireAdmin, async (req, res, next) => {
  const project = await loadProject(toId(req.params.id));
  if (!project) return next();
  return renderStaff(res, project, { back: backTo(req.query.back, `/admin/projects/${project.id}`) });
});

router.post('/projects/:id/staff', requireAdmin, async (req, res, next) => {
  const project = await loadProject(toId(req.params.id));
  if (!project) return next();
  const back = backTo(req.body.back, `/admin/projects/${project.id}`);

  // A double click or a repeated send saves once and gives the same answer.
  const once = await submitOnce.claim(req.body._once);
  if (once.repeat) return res.redirect(303, once.result || back);

  const { assigned, people } = await staffChoices(project);
  const picked = validation.idList(req.body.users, { label: 'people' });
  // Offered = active field staff or already assigned. Anything else is refused,
  // not ignored: the page never offers it, so it was made up or is out of date.
  const offered = new Set(people.filter((p) => p.active || assigned.includes(p.id)).map((p) => p.id));
  if (picked.error || picked.value.some((id) => !offered.has(id))) {
    await submitOnce.release(req.body._once);
    return renderStaff(res, project, { back, ticked: picked.value.filter((id) => offered.has(id)), errors: { users: 'Choose people from the list.' } }, 400);
  }

  let result;
  try {
    result = await knex.transaction(async (trx) => {
      const changed = await assignments.setAssignments(trx, { projectId: project.id }, picked.value);
      if (!changed.added.length && !changed.removed.length) return { ...changed, names: { added: [], removed: [] } };
      // Names, not ids, so the audit log reads without a lookup.
      const rows = await trx('staff_user').whereIn('id', [...changed.added, ...changed.removed]).select('id', 'first_name', 'last_name');
      const nameOf = (id) => { const r = rows.find((x) => x.id === id); return r ? `${r.first_name} ${r.last_name}` : `#${id}`; };
      const names = { added: changed.added.map(nameOf), removed: changed.removed.map(nameOf) };
      await audit.log(req, {
        action: 'update',
        table: 'core.project',
        recordId: project.id,
        summary: 'Assigned staff changed',
        changes: { added: names.added, removed: names.removed },
        trx,
      });
      return { ...changed, names };
    });
  } catch (err) {
    await submitOnce.release(req.body._once);
    throw err;
  }

  const { added, removed } = result.names;
  if (!added.length && !removed.length) req.flash('info', 'No changes.');
  else {
    const parts = [];
    if (added.length) parts.push(`added ${added.join(', ')}`);
    if (removed.length) parts.push(`removed ${removed.join(', ')}`);
    req.flash('success', `Assigned staff updated: ${parts.join('; ')}.`);
  }
  await submitOnce.finish(req.body._once, back);
  return res.redirect(back);
});

module.exports = router;
