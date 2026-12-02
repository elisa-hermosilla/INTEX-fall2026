// "Manage Data" (admins only): list, add, edit and archive/restore screens
// for the tables that have no screen of their own, all generated from the
// config in src/admin/data-tables.js. Nothing here deletes a row: records are
// archived or deactivated so their links and history stay intact.
//
// v0.2: the Manage Data page only shows data that cannot be edited anywhere
// else and that staff can really change. Tables marked `hidden` in the config
// (projects, which have their own page; fixed lookup lists; view-only logs)
// have no card, though their screens still answer at their address.
//
// v0.4 (Area E): every id, number, date and text goes through
// src/validation.js; a form carries the record's version so a save over
// someone else's newer save is stopped (src/services/stale.js); a record that
// points at a deactivated value keeps it and shows it as "(deactivated)"
// instead of silently dropping it; files and photos are stored only once the
// whole form is known to be good; adding is protected against double submits.

const crypto = require('node:crypto');
const express = require('express');
const knex = require('../../db/knex');
const audit = require('../../services/audit');
const images = require('../../services/images');
const storage = require('../../storage');
const stale = require('../../services/stale');
const submitOnce = require('../../services/submit-once');
const validation = require('../../validation');
const tables = require('../../admin/data-tables');
const form = require('../../admin/content-form');
const { checkPdf } = require('../../admin/pdf-check');
const { requireAdmin } = require('../../middleware/auth');
const markdown = require('../../services/markdown');
const { isoDate, errorTitle } = require('../../view-helpers');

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
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

// ---------------------------------------------------------------- table facts
// Which columns a table has, and how big its ids can be. Looked up once per
// table and kept: both are fixed by the database design.
const factsCache = new Map();
async function factsOf(table) {
  if (!factsCache.has(table)) {
    const [schema, name] = table.split('.');
    const rows = (await knex.raw('select column_name, data_type from information_schema.columns where table_schema = ? and table_name = ?', [schema, name])).rows;
    const columns = new Set(rows.map((r) => r.column_name));
    const idType = (rows.find((r) => r.column_name === 'id') || {}).data_type;
    factsCache.set(table, { columns, idMax: idType === 'smallint' ? validation.SMALLINT_MAX : validation.INT_MAX });
  }
  return factsCache.get(table);
}

// The expression that says a looked-up row has been retired.
const inactiveSql = (columns) => (columns.has('is_active') ? 'not is_active' : columns.has('archived_at') ? 'archived_at is not null' : 'false');

// Options for every select field: fixed choices from the config, or rows of
// the table the field points at.
//   current   the record being edited (or the values just submitted): a
//             select whose saved value is no longer offered still lists it,
//             as "[name] (deactivated)", so saving keeps it unless the person
//             picks something else (CRM-03, SITE-09).
//   all       list filters offer every value, deactivated ones marked.
// Deactivated values are NOT offered as new choices.
async function loadOptions(cfg, { current = null, all = false } = {}) {
  const out = {};
  for (const field of cfg.fields.filter((f) => f.type === 'select')) {
    if (field.options) {
      out[field.name] = field.options;
      continue;
    }
    const { table, label, labelSql, order, whereRaw } = field.lookup;
    const { columns } = await factsOf(table);
    const labelExpr = labelSql || knex.ref(label).toString();
    const q = knex(table).select('id as value', knex.raw(`${labelExpr} as label`), knex.raw(`(${inactiveSql(columns)}) as inactive`));
    if (!all) {
      if (columns.has('is_active')) q.where('is_active', true);
      if (columns.has('archived_at')) q.whereNull('archived_at');
      if (whereRaw) q.whereRaw(whereRaw);
    }
    const rows = await q.orderBy(order || 'id');
    out[field.name] = rows.map((o) => ({ value: o.value, label: o.inactive ? `${o.label} (deactivated)` : o.label }));

    // A saved value that is not in the list: add it, labelled, so it is kept.
    const saved = current ? current[field.name] : null;
    if (saved !== null && saved !== undefined && saved !== '' && !out[field.name].some((o) => String(o.value) === String(saved))) {
      const id = validation.toId(String(saved));
      const row = id ? await knex(table).where({ id }).first('id', knex.raw(`${labelExpr} as label`), knex.raw(`(${inactiveSql(columns)}) as inactive`)) : null;
      if (row) out[field.name].push({ value: row.id, label: `${row.label} (${row.inactive ? 'deactivated' : 'no longer offered'})` });
    }
  }
  return out;
}

// For list cells a select may point at a row that is no longer offered (a
// deactivated staff member, say); still show its name.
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

// A list does not need long text: leave Markdown and text-area columns out
// unless the list shows them, so a list of 500 rows never carries 500 long
// descriptions (LOAD-09).
function listColumns(cfg) {
  const wanted = new Set(['id', ...cfg.list]);
  for (const f of cfg.fields) if (!['markdown', 'textarea'].includes(f.type)) wanted.add(f.name);
  if (cfg.archive === 'archived') wanted.add('archived_at');
  if (cfg.archive === 'is_active') wanted.add('is_active');
  return [...wanted];
}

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
  const search = validation.stripControl(typeof req.query.q === 'string' ? req.query.q : '').trim().slice(0, 100);
  const page = validation.toId(typeof req.query.page === 'string' ? req.query.page : '') || 1;
  const options = await loadOptions(cfg, { all: true });

  const apply = (q) => {
    archivedFilter(q, cfg, showArchived);
    if (search && cfg.search.length) {
      // Knex binds the search text as a parameter; only column names come from the config.
      q.where((w) => cfg.search.forEach((column) => w.orWhere(column, 'ilike', `%${search.replace(/[%_\\]/g, '\\$&')}%`)));
    }
    for (const name of cfg.filters || []) {
      const value = req.query[name];
      if (typeof value !== 'string' || value === '') continue;
      // Only accept values that are real choices for that filter.
      if (options[name] && options[name].some((o) => String(o.value) === value)) q.where(name, value);
    }
    return q;
  };

  const total = Number((await apply(knex(cfg.table)).count('* as n').first()).n);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const rowsQuery = apply(knex(cfg.table).select(listColumns(cfg)));
  cfg.sort.forEach(([column, order]) => rowsQuery.orderBy(column, order));
  const rows = await rowsQuery.orderBy('id').limit(PAGE_SIZE).offset((Math.min(page, pages) - 1) * PAGE_SIZE);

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
    page: Math.min(page, pages),
    pages,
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
//   existing  the row being edited (null when adding)
//   store     false to check the form without keeping any uploaded file
//             (used to show a stale-form comparison)
// Photos and PDFs are stored only AFTER every field has passed, so a form that
// is sent back with a problem leaves no photo row or file behind (SITE-09).
// Returns { values, errors, dropped } where dropped lists file fields whose
// chosen file was not kept because the form had other problems.
async function readForm(cfg, req, existing, options, { store = true } = {}) {
  const body = req.body || {};
  const values = {};
  const errors = {};
  const pendingFiles = []; // [{ field, file }] stored at the end when nothing failed
  if (req.uploadError) errors._upload = req.uploadError;
  const files = req.files || [];

  for (const field of cfg.fields) {
    const name = field.name;
    const label = field.label;
    const lower = label.toLowerCase();
    const raw = body[name];

    // Codes and other locked fields keep their value once the row exists.
    if (field.lockOnEdit && existing) continue;

    if (field.type === 'checkbox') {
      values[name] = validation.isChecked(raw);
    } else if (field.type === 'number') {
      const decimals = field.integer ? 0 : field.decimals || 7;
      const r = validation.number(raw, { min: field.min !== undefined ? field.min : 0, max: field.maxValue !== undefined ? field.maxValue : validation.INT_MAX, decimals, required: field.required, label: lower });
      values[name] = r.value;
      if (r.error) errors[name] = r.error;
    } else if (field.type === 'date') {
      const r = validation.date(raw, { required: field.required, label: lower, min: field.minDate, max: field.maxDate });
      values[name] = r.value ? (field.timestamp ? `${r.value}T12:00:00Z` : r.value) : null;
      if (r.error) errors[name] = r.error;
    } else if (field.type === 'select') {
      const choice = typeof raw === 'string' ? raw.trim() : '';
      if (raw !== undefined && typeof raw !== 'string') {
        errors[name] = `Choose ${lower} from the list.`;
        values[name] = null;
      } else if (choice === '') {
        values[name] = null;
        if (field.required) errors[name] = `Choose ${lower}.`;
      } else if (!options[name].some((o) => String(o.value) === choice) && !(existing && String(existing[name]) === choice)) {
        // Deactivated values are not in the list, so a new choice of one is
        // refused; the value already saved on the record is still accepted.
        errors[name] = `Choose ${lower} from the list.`;
        values[name] = null;
      } else {
        values[name] = field.options ? choice : Number(choice);
      }
    } else if (field.type === 'photo') {
      values[name] = existing ? existing[name] : null;
      const file = files.find((f) => f.fieldname === name);
      if (file && file.size > 0) pendingFiles.push({ field, file });
      else if (body[`${name}_remove`] === '1') values[name] = null;
      if (field.required && !values[name] && !pendingFiles.some((p) => p.field === field)) errors[name] = `Choose ${lower}.`;
    } else if (field.type === 'file') {
      values[name] = existing ? existing[name] : null;
      const file = files.find((f) => f.fieldname === name);
      if (file && file.size > 0) {
        // The whole file is checked, not just its first bytes (SEC-14).
        const check = checkPdf(file.buffer);
        if (!check.ok) errors[name] = `${label} must be a real PDF file (${check.reason}).`;
        else pendingFiles.push({ field, file });
      }
      if (field.required && !values[name] && !pendingFiles.some((p) => p.field === field) && !errors[name]) errors[name] = `Choose a PDF for ${lower}.`;
    } else {
      // text, textarea, markdown. Over-long text is refused, never cut.
      const multiline = field.type !== 'text';
      let r = validation.text(raw, { max: field.max, required: field.required && !field.slugFrom, label: lower, multiline });
      let value = r.value;
      let generated = false;
      if (!value && field.slugFrom && !r.error) {
        // A web address name made from the name; a name with no Latin letters
        // or digits gets a fallback instead of an empty address (ERR-04).
        const source = typeof body[field.slugFrom] === 'string' ? body[field.slugFrom] : '';
        value = validation.slugify(source, cfg.singular.replace(/[^a-z0-9]+/gi, '-').toLowerCase()).slice(0, field.max || 120);
        generated = true;
        r = { value, error: null };
      }
      if (r.error) errors[name] = r.error;
      else if (field.required && !value) errors[name] = `Enter ${lower}.`;
      else if (value && field.pattern && !field.pattern.test(value)) errors[name] = field.hint ? `${label}: ${field.hint}` : `${label} is not in the right format.`;
      values[name] = value || null;
      if (value && field.unique && !errors[name]) {
        const clash = await knex(cfg.table).whereRaw('lower(??::text) = ?', [name, value.toLowerCase()]).modify((q) => existing && q.whereNot({ id: existing.id })).first('id');
        if (clash) {
          // A clash on a generated web address is the NAME's fault, so say it there (SITE-09).
          const target = generated && field.slugFrom ? field.slugFrom : name;
          errors[target] = generated ? `Another ${cfg.singular} already has this name, so its web address would be the same. Change the name, or type a different web address name.` : `Another ${cfg.singular} already uses that ${lower}.`;
        }
      }
    }
  }

  // Latitude and longitude only make sense as a pair (ERR-06).
  if (fieldByName(cfg, 'latitude') && fieldByName(cfg, 'longitude') && !errors.latitude && !errors.longitude) {
    const pair = validation.coordinates(body.latitude, body.longitude);
    if (pair.error) {
      const blankLat = body.latitude === undefined || String(body.latitude).trim() === '';
      errors[blankLat ? 'latitude' : 'longitude'] = pair.error;
    }
  }

  // Rows that must be unique as a group (a country and state together).
  if (cfg.uniqueTogether && !cfg.uniqueTogether.some((n) => errors[n])) {
    const q = knex(cfg.table);
    cfg.uniqueTogether.forEach((n) => q.whereRaw("lower(coalesce(??::text, '')) = ?", [n, String(values[n] || '').toLowerCase()]));
    if (existing) q.whereNot({ id: existing.id });
    if (await q.first('id')) errors[cfg.uniqueTogether[0]] = `That ${cfg.singular} is already in the list.`;
  }

  // Everything passed: now keep the uploaded files.
  const dropped = [];
  if (Object.keys(errors).length === 0 && store) {
    for (const { field, file } of pendingFiles) {
      if (field.type === 'photo') {
        try {
          const alt = (validation.text(body[`${field.name}_alt`], { max: 255, label: 'the photo description' }).value || String(body.name || body.full_name || field.label)).slice(0, 255);
          values[field.name] = (await images.storePhoto({ buffer: file.buffer, source: 'staff', uploadedBy: req.user.id, altText: alt })).id;
        } catch (err) {
          if (!err.userMessage) throw err;
          errors[field.name] = err.userMessage;
        }
      } else {
        const key = `documents/${crypto.randomUUID()}.pdf`;
        await storage.save(key, file.buffer, 'application/pdf');
        values[field.name] = key;
      }
    }
  } else if (pendingFiles.length) {
    // A browser cannot keep a chosen file across a reload: say so.
    pendingFiles.forEach((p) => dropped.push(p.field.name));
  }
  return { values, errors, dropped };
}

async function renderForm(req, res, cfg, { row, values, errors = {}, status = 200, conflict = null, dropped = [] }) {
  const options = await loadOptions(cfg, { current: row });
  const labels = row ? await labelsFor(cfg, [row]) : {};
  res.status(status).render('admin/data/form', {
    title: errorTitle(row ? `Edit ${cfg.singular}` : `Add ${cfg.singular}`, errors),
    section: sectionFor(cfg),
    styles: STYLES,
    home: homeOf(cfg),
    cfg,
    row,
    values,
    errors,
    options,
    labels,
    dropped,
    stale: conflict ? conflict.rows : null,
    who: null,
    when: conflict ? conflict.when : null,
    forEditor: markdown.forEditor,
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
  // A double click, a Back-and-resubmit or a second tab adds the record once.
  const once = await submitOnce.claim(req.body._once);
  if (once.repeat) return res.redirect(once.result || homeOf(cfg));

  const options = await loadOptions(cfg);
  const { values, errors, dropped } = await readForm(cfg, req, null, options);
  const failed = async (found) => {
    await submitOnce.release(req.body._once);
    return renderForm(req, res, cfg, { row: null, values: { ...emptyValues(cfg), ...values }, errors: found, dropped, status: 400 });
  };
  if (Object.keys(errors).length) return failed(errors);

  const result = await validation.onDuplicate(() => knex.transaction(async (trx) => {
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
  }));
  // Two people adding the same thing at the same moment: the database says no
  // to the second, and they get a message on the form instead of a crash.
  if (result.duplicate) return failed({ [cfg.uniqueTogether ? cfg.uniqueTogether[0] : (cfg.fields.find((f) => f.unique) || cfg.fields[0]).name]: `That ${cfg.singular} already exists.` });
  req.flash('success', `Added "${cfg.describe(result.value)}".`);
  await submitOnce.finish(req.body._once, homeOf(cfg));
  return res.redirect(homeOf(cfg));
});

// ---------------------------------------------------------------- edit
// An id too big for the table's column (or not plain digits) is "not found",
// never a database error (ERR-02: /admin/data/provinces/999999).
async function loadRow(cfg, id) {
  const { idMax } = await factsOf(cfg.table);
  const key = validation.toId(String(id), { max: idMax });
  if (!key) return null;
  return knex(cfg.table).where({ id: key }).first();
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
  const options = await loadOptions(cfg, { current: row });

  // Stale form: the record was saved by someone else after this form opened.
  // Nothing is written; the person sees the differences and their own values.
  if (stale.isStale(row, req.body._version)) {
    const { values } = await readForm(cfg, req, row, options, { store: false });
    const labels = await labelsFor(cfg, [row, values]);
    const names = cfg.fields.filter((f) => !f.lockOnEdit && f.type !== 'photo' && f.type !== 'file').map((f) => f.name);
    const rows = stale.compare(comparable(cfg, row, names), comparable(cfg, values, names), names.map((n) => {
      const f = fieldByName(cfg, n);
      return { name: n, label: f.label, format: f.type === 'select' ? (v) => (labels[n] || {})[String(v)] || v : f.type === 'checkbox' ? (v) => (v ? 'Yes' : 'No') : undefined };
    }));
    return renderForm(req, res, cfg, { row, values: { ...row, ...values }, status: 409, conflict: { rows, when: row.updated_at } });
  }

  const { values, errors, dropped } = await readForm(cfg, req, row, options);
  if (Object.keys(errors).length) return renderForm(req, res, cfg, { row, values: { ...row, ...values }, errors, dropped, status: 400 });

  const names = Object.keys(values);
  const changes = audit.diff(comparable(cfg, row, names), comparable(cfg, values, names), names);
  if (Object.keys(changes).length === 0) {
    req.flash('success', 'No changes to save.');
    return res.redirect(homeOf(cfg));
  }
  const result = await validation.onDuplicate(() => knex.transaction(async (trx) => {
    await trx(cfg.table).where({ id: row.id }).update(values);
    await audit.log(req, { action: 'update', table: cfg.table, recordId: row.id, summary: `Edited ${cfg.singular} "${cfg.describe({ ...row, ...values })}"`, changes, trx });
  }));
  if (result.duplicate) return renderForm(req, res, cfg, { row, values: { ...row, ...values }, errors: { [cfg.uniqueTogether ? cfg.uniqueTogether[0] : (cfg.fields.find((f) => f.unique) || cfg.fields[0]).name]: `That ${cfg.singular} already exists.` }, status: 400 });

  // A replaced PDF leaves the old file behind in storage: delete it now that
  // the new one is saved (SITE-09). Failing to delete is logged, not shown.
  for (const field of cfg.fields.filter((f) => f.type === 'file')) {
    if (row[field.name] && values[field.name] && row[field.name] !== values[field.name]) {
      try { await storage.delete(row[field.name]); } catch (err) { console.error(`Could not delete the replaced file ${row[field.name]}: ${err.message}`); }
    }
  }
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
  if (req.body.restore !== undefined && req.body.restore !== '1' && req.body.restore !== '0') return next(badRequest('That request was not understood.'));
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
