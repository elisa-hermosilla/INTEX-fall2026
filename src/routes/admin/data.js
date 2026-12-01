// "Manage Data" (admins only): list, add, edit and archive/restore screens
// for the tables that have no screen of their own, all generated from the
// config in src/admin/data-tables.js. Nothing here deletes a row: records are
// archived or deactivated so their links and history stay intact.
//
// v0.2: the Manage Data page only shows data that cannot be edited anywhere
// else and that staff can really change. Tables marked `hidden` in the config
// (projects, which have their own page; fixed lookup lists; view-only logs)
// have no card, though their screens still answer at their address.

const crypto = require('node:crypto');
const express = require('express');
const knex = require('../../db/knex');
const audit = require('../../services/audit');
const images = require('../../services/images');
const storage = require('../../storage');
const tables = require('../../admin/data-tables');
const form = require('../../admin/content-form');
const { requireAdmin } = require('../../middleware/auth');
const { isoDate } = require('../../view-helpers');

const router = express.Router();
const PAGE_SIZE = 25;
const GROUPS = [
  ['records', 'Records', 'Data staff may need to add to or correct.'],
  ['lookups', 'Dropdown choices', 'The choices people pick from in forms. Values are deactivated, never deleted.'],
];

router.use('/data', requireAdmin);

const findTable = (slug) => tables.find((t) => t.slug === slug);
const fieldByName = (cfg, name) => cfg.fields.find((f) => f.name === name);
const sectionFor = (cfg) => (cfg.slug === 'projects' ? 'projects' : 'data');
// Where Back and "after saving" lead: the table's own list, unless it has a page elsewhere.
const homeOf = (cfg) => cfg.home || `/admin/data/${cfg.slug}`;
const STYLES = ['/css/admin-site.css', '/css/admin-manage.css'];
const slugify = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Options for every select field: fixed choices from the config, or rows of
// the table the field points at.
async function loadOptions(cfg) {
  const out = {};
  for (const field of cfg.fields.filter((f) => f.type === 'select')) {
    if (field.options) {
      out[field.name] = field.options;
      continue;
    }
    const { table, label, labelSql, order, whereRaw } = field.lookup;
    const q = knex(table).select('id as value', knex.raw(`${labelSql || knex.ref(label).toString()} as label`));
    if (whereRaw) q.whereRaw(whereRaw);
    out[field.name] = (await q.orderBy(order || 'id')).map((o) => ({ value: o.value, label: o.label }));
  }
  return out;
}

// For list cells and edit forms a select may point at a row that is no
// longer offered (a deactivated staff member, say); still show its name.
async function labelsFor(cfg, rows) {
  const maps = {};
  for (const field of cfg.fields.filter((f) => f.type === 'select')) {
    if (field.options) {
      maps[field.name] = Object.fromEntries(field.options.map((o) => [String(o.value), o.label]));
      continue;
    }
    const ids = [...new Set(rows.map((r) => r[field.name]).filter((v) => v !== null && v !== undefined))];
    if (ids.length === 0) {
      maps[field.name] = {};
      continue;
    }
    const { table, label, labelSql } = field.lookup;
    const found = await knex(table).whereIn('id', ids).select('id', knex.raw(`${labelSql || knex.ref(label).toString()} as label`));
    maps[field.name] = Object.fromEntries(found.map((r) => [String(r.id), r.label]));
  }
  return maps;
}

function archivedFilter(q, cfg, showArchived) {
  if (cfg.archive === 'archived') return showArchived ? q.whereNotNull('archived_at') : q.whereNull('archived_at');
  if (cfg.archive === 'is_active') return q.where('is_active', !showArchived);
  return q;
}

const isArchived = (cfg, row) => (cfg.archive === 'archived' ? Boolean(row.archived_at) : cfg.archive === 'is_active' ? !row.is_active : false);

// ---------------------------------------------------------------- index
router.get('/data', (req, res) => {
  const groups = GROUPS.map(([key, title, text]) => ({ title, text, tables: tables.filter((t) => t.group === key && !t.hidden) }));
  res.render('admin/data/index', { title: 'Manage Data', section: 'data', styles: STYLES, groups });
});

// ---------------------------------------------------------------- list
router.get('/data/:table', async (req, res, next) => {
  const cfg = findTable(req.params.table);
  if (!cfg) return next();
  // A table with its own page elsewhere has no generic list.
  if (cfg.home) return res.redirect(cfg.home);
  const showArchived = (req.query.tab === 'archived' || req.query.archived === '1') && Boolean(cfg.archive);
  const search = String(req.query.q || '').trim().slice(0, 100);
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const options = await loadOptions(cfg);

  const apply = (q) => {
    archivedFilter(q, cfg, showArchived);
    if (search && cfg.search.length) {
      // Knex binds the search text as a parameter; only column names come from the config.
      q.where((w) => cfg.search.forEach((column) => w.orWhere(column, 'ilike', `%${search.replace(/[%_\\]/g, '\\$&')}%`)));
    }
    for (const name of cfg.filters || []) {
      const value = req.query[name];
      if (value === undefined || value === '') continue;
      // Only accept values that are real choices for that filter.
      if (options[name] && options[name].some((o) => String(o.value) === String(value))) q.where(name, value);
    }
    return q;
  };

  const total = Number((await apply(knex(cfg.table)).count('* as n').first()).n);
  const rowsQuery = apply(knex(cfg.table).select('*'));
  cfg.sort.forEach(([column, order]) => rowsQuery.orderBy(column, order));
  const rows = await rowsQuery.orderBy('id').limit(PAGE_SIZE).offset((page - 1) * PAGE_SIZE);

  return res.render('admin/data/list', {
    title: cfg.title,
    section: sectionFor(cfg),
    styles: STYLES,
    filtersOpen: req.query.filters === 'open',
    cfg,
    columns: cfg.list.map((name) => fieldByName(cfg, name)),
    filterFields: (cfg.filters || []).map((name) => fieldByName(cfg, name)),
    options,
    labels: await labelsFor(cfg, rows),
    rows,
    total,
    page,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    showArchived,
    search,
    isArchived: (row) => isArchived(cfg, row),
  });
});

// ---------------------------------------------------------------- reading the form
function emptyValues(cfg) {
  const values = {};
  cfg.fields.forEach((f) => { values[f.name] = f.type === 'checkbox' ? false : f.name === 'sort_order' ? 0 : null; });
  return values;
}

// Turns the submitted form into column values and a list of problems.
// "existing" is the row being edited (null when adding).
async function readForm(cfg, req, existing, options) {
  const body = req.body || {};
  const values = {};
  const errors = {};
  if (req.uploadError) errors._upload = req.uploadError;

  for (const field of cfg.fields) {
    const name = field.name;
    const raw = typeof body[name] === 'string' ? body[name].replace(/\r\n/g, '\n').trim() : '';
    const label = field.label;

    // Codes and other locked fields keep their value once the row exists.
    if (field.lockOnEdit && existing) continue;

    if (field.type === 'checkbox') {
      values[name] = body[name] === '1';
    } else if (field.type === 'number') {
      if (raw === '') {
        values[name] = null;
        if (field.required) errors[name] = `Enter ${label.toLowerCase()}.`;
      } else {
        const n = Number(raw);
        const lo = field.min !== undefined ? field.min : -Infinity;
        const hi = field.maxValue !== undefined ? field.maxValue : Infinity;
        if (!Number.isFinite(n) || (field.integer && !Number.isInteger(n))) errors[name] = `${label} must be a ${field.integer ? 'whole ' : ''}number.`;
        else if (n < lo || n > hi) errors[name] = `${label} must be between ${lo} and ${hi}.`;
        values[name] = Number.isFinite(n) ? n : raw;
      }
    } else if (field.type === 'date') {
      if (raw === '') {
        values[name] = null;
        if (field.required) errors[name] = `Enter ${label.toLowerCase()}.`;
      } else if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(new Date(`${raw}T00:00:00Z`).getTime())) {
        errors[name] = `${label} must be a real date.`;
        values[name] = null;
      } else {
        // Midday UTC keeps a timestamp column on the same calendar day everywhere.
        values[name] = field.timestamp ? `${raw}T12:00:00Z` : raw;
      }
    } else if (field.type === 'select') {
      if (raw === '') {
        values[name] = null;
        if (field.required) errors[name] = `Choose ${label.toLowerCase()}.`;
      } else if (!options[name].some((o) => String(o.value) === raw) && !(existing && String(existing[name]) === raw)) {
        errors[name] = `Choose ${label.toLowerCase()} from the list.`;
        values[name] = null;
      } else {
        values[name] = field.options ? raw : Number(raw);
      }
    } else if (field.type === 'photo') {
      values[name] = existing ? existing[name] : null;
      const file = req.files.find((f) => f.fieldname === name);
      if (file && file.size > 0) {
        try {
          const alt = String(body[`${name}_alt`] || '').trim().slice(0, 255) || String(body.name || body.full_name || label).slice(0, 255);
          values[name] = (await images.storePhoto({ buffer: file.buffer, source: 'staff', uploadedBy: req.user.id, altText: alt })).id;
        } catch (err) {
          if (!err.userMessage) throw err;
          errors[name] = err.userMessage;
        }
      } else if (body[`${name}_remove`] === '1') {
        values[name] = null;
      }
      if (field.required && !values[name] && !errors[name]) errors[name] = `Choose ${label.toLowerCase()}.`;
    } else if (field.type === 'file') {
      values[name] = existing ? existing[name] : null;
      const file = req.files.find((f) => f.fieldname === name);
      if (file && file.size > 0) {
        // Check the content, not just the file name: a PDF starts with "%PDF".
        if (file.buffer.subarray(0, 4).toString('latin1') !== '%PDF') {
          errors[name] = `${label} must be a PDF.`;
        } else {
          const key = `documents/${crypto.randomUUID()}.pdf`;
          await storage.save(key, file.buffer, 'application/pdf');
          values[name] = key;
        }
      }
      if (field.required && !values[name] && !errors[name]) errors[name] = `Choose a PDF for ${label.toLowerCase()}.`;
    } else {
      // text, textarea, markdown
      let value = raw;
      if (!value && field.slugFrom) value = slugify(body[field.slugFrom]).slice(0, field.max || 120);
      if (field.required && !value) errors[name] = `Enter ${label.toLowerCase()}.`;
      else if (field.max && value.length > field.max) errors[name] = `Keep ${label.toLowerCase()} under ${field.max} characters.`;
      else if (value && field.pattern && !field.pattern.test(value)) errors[name] = field.hint ? `${label}: ${field.hint}` : `${label} is not in the right format.`;
      values[name] = value || null;
      if (value && field.unique && !errors[name]) {
        const clash = await knex(cfg.table).whereRaw('lower(??::text) = ?', [name, value.toLowerCase()]).modify((q) => existing && q.whereNot({ id: existing.id })).first('id');
        if (clash) errors[name] = `Another ${cfg.singular} already uses that ${label.toLowerCase()}.`;
      }
    }
  }
  return { values, errors };
}

async function renderForm(req, res, cfg, { row, values, errors = {}, status = 200 }) {
  const options = await loadOptions(cfg);
  const labels = row ? await labelsFor(cfg, [row]) : {};
  res.status(status).render('admin/data/form', {
    title: row ? `Edit ${cfg.singular}` : `Add ${cfg.singular}`,
    section: sectionFor(cfg),
    styles: STYLES,
    home: homeOf(cfg),
    cfg,
    row,
    values,
    errors,
    options,
    labels,
    archived: row ? isArchived(cfg, row) : false,
  });
}

// Values in a form that can be compared fairly with what the database returns
// (dates as YYYY-MM-DD, numbers as numbers), so the audit log only records
// fields that really changed.
function comparable(cfg, source, names) {
  const out = {};
  for (const name of names) {
    const field = fieldByName(cfg, name);
    const v = source[name];
    if (v === null || v === undefined || v === '') out[name] = null;
    else if (field.type === 'date') out[name] = v instanceof Date ? (field.timestamp ? v.toISOString().slice(0, 10) : isoDate(v)) : String(v).slice(0, 10);
    else if (field.type === 'number') out[name] = Number(v);
    else out[name] = v;
  }
  return out;
}

// ---------------------------------------------------------------- add
router.get('/data/:table/new', async (req, res, next) => {
  const cfg = findTable(req.params.table);
  if (!cfg || cfg.readOnly || cfg.canCreate === false) return next();
  return renderForm(req, res, cfg, { row: null, values: emptyValues(cfg) });
});

router.post('/data/:table', form.uploads, async (req, res, next) => {
  const cfg = findTable(req.params.table);
  if (!cfg || cfg.readOnly || cfg.canCreate === false) return next();
  const options = await loadOptions(cfg);
  const { values, errors } = await readForm(cfg, req, null, options);
  if (Object.keys(errors).length) return renderForm(req, res, cfg, { row: null, values: { ...emptyValues(cfg), ...values }, errors, status: 400 });

  const row = await knex.transaction(async (trx) => {
    const [created] = await trx(cfg.table).insert({ ...values, ...(cfg.defaults ? cfg.defaults(req) : {}) }).returning('*');
    await audit.log(req, {
      action: 'create',
      table: cfg.table,
      recordId: created.id,
      summary: `Added ${cfg.singular} "${cfg.describe(created)}"`,
      changes: audit.diff({}, comparable(cfg, values, Object.keys(values)), Object.keys(values)),
      trx,
    });
    return created;
  });
  req.flash('success', `Added "${cfg.describe(row)}".`);
  return res.redirect(homeOf(cfg));
});

// ---------------------------------------------------------------- edit
async function loadRow(cfg, id) {
  if (!/^\d+$/.test(String(id))) return null;
  return knex(cfg.table).where({ id }).first();
}

router.get('/data/:table/:id', async (req, res, next) => {
  const cfg = findTable(req.params.table);
  if (!cfg || cfg.readOnly) return next();
  const row = await loadRow(cfg, req.params.id);
  if (!row) return next();
  return renderForm(req, res, cfg, { row, values: row });
});

router.post('/data/:table/:id', form.uploads, async (req, res, next) => {
  const cfg = findTable(req.params.table);
  if (!cfg || cfg.readOnly) return next();
  const row = await loadRow(cfg, req.params.id);
  if (!row) return next();
  const options = await loadOptions(cfg);
  const { values, errors } = await readForm(cfg, req, row, options);
  if (Object.keys(errors).length) return renderForm(req, res, cfg, { row, values: { ...row, ...values }, errors, status: 400 });

  const names = Object.keys(values);
  const changes = audit.diff(comparable(cfg, row, names), comparable(cfg, values, names), names);
  if (Object.keys(changes).length === 0) {
    req.flash('success', 'No changes to save.');
    return res.redirect(homeOf(cfg));
  }
  await knex.transaction(async (trx) => {
    await trx(cfg.table).where({ id: row.id }).update(values);
    await audit.log(req, { action: 'update', table: cfg.table, recordId: row.id, summary: `Edited ${cfg.singular} "${cfg.describe({ ...row, ...values })}"`, changes, trx });
  });
  req.flash('success', 'Changes saved.');
  return res.redirect(homeOf(cfg));
});

// ---------------------------------------------------------------- archive and restore
// Archived rows disappear from lists, dropdowns and the public site but keep
// every link. Admins can restore them from the Archived filter.
router.post('/data/:table/:id/archive', async (req, res, next) => {
  const cfg = findTable(req.params.table);
  if (!cfg || cfg.readOnly || !cfg.archive) return next();
  const row = await loadRow(cfg, req.params.id);
  if (!row) return next();
  const restore = req.body.restore === '1';
  const update = cfg.archive === 'archived' ? (restore ? { archived_at: null, archived_by: null } : { archived_at: knex.fn.now(), archived_by: req.user.id }) : { is_active: restore };
  await knex.transaction(async (trx) => {
    await trx(cfg.table).where({ id: row.id }).update(update);
    await audit.log(req, { action: restore ? 'restore' : 'archive', table: cfg.table, recordId: row.id, summary: `${restore ? 'Restored' : 'Archived'} ${cfg.singular} "${cfg.describe(row)}"`, trx });
  });
  req.flash('success', restore ? `Restored "${cfg.describe(row)}".` : `Archived "${cfg.describe(row)}". Find it again under the ${cfg.archive === 'is_active' ? 'Deactivated' : 'Archived'} tab.`);
  return res.redirect(homeOf(cfg));
});

module.exports = router;
