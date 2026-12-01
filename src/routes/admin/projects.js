// Projects & Businesses (v0.2): its own page in the sidebar instead of a card
// under Manage Data.
//
//   /admin/projects            Projects and Businesses tabs, search, Filters
//   /admin/projects/:id        one project's details. On the list the same
//                              details open in a pop-up; this page is what
//                              the row link leads to without JavaScript.
//   /admin/projects/:id/active Deactivate / Reactivate (admins)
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
const markdown = require('../../services/markdown');
const { requireAdmin } = require('../../middleware/auth');

const router = express.Router();
const STYLES = ['/css/admin-manage.css'];

const toId = (v) => (/^\d+$/.test(String(v)) ? Number(v) : null);

// Everything shown about a project, in one query: its lookups, the staff
// assigned to it, its primary photo and a little activity.
function projectQuery() {
  return knex('project as p')
    .join('project_type as t', 't.id', 'p.project_type_id')
    .join('pillar as pl', 'pl.id', 'p.pillar_id')
    .join('province as pr', 'pr.id', 'p.province_id')
    .leftJoin('photo as ph', 'ph.id', 'p.photo_id')
    .select(
      'p.*',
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
  const search = String(req.query.q || '').trim().slice(0, 100);
  const [pillars, provinces, counts] = await Promise.all([
    knex('pillar').where({ is_active: true }).orderBy('sort_order').select('id', 'name'),
    knex('province').where({ is_active: true }).orderBy('name').select('id', 'name'),
    knex('project as p').join('project_type as t', 't.id', 'p.project_type_id').where('p.is_active', true).groupBy('t.code').select('t.code', knex.raw('count(*)::int as n')),
  ]);
  // Only accept filter values that are real choices.
  const pillar = pillars.some((p) => p.id === toId(req.query.pillar)) ? toId(req.query.pillar) : '';
  const province = provinces.some((p) => p.id === toId(req.query.province)) ? toId(req.query.province) : '';
  const status = req.query.status === 'inactive' ? 'inactive' : '';

  const rows = await projectQuery()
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
    })
    .orderBy('p.name');
  rows.forEach((row) => {
    row.descriptionHtml = markdown.render(row.description || '');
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
  req.flash('success', makeActive ? `"${project.name}" is active again.` : `"${project.name}" was deactivated. Find it with the Status filter.`);
  return res.redirect(`/admin/projects?tab=${project.type === 'business' ? 'businesses' : 'projects'}`);
});

module.exports = router;
