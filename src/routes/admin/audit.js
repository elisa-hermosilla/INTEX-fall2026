// Audit log (admins only): who changed, published, exported, erased or
// signed in to what, newest first. The log is append-only: this page only
// reads it, and nothing in the app updates or deletes its rows.

const express = require('express');
const knex = require('../../db/knex');
const validation = require('../../validation');
const { requireAdmin } = require('../../middleware/auth');

const router = express.Router();
const PAGE_SIZE = 50;

// The log is read newest first, by id. Ids only ever go up, so "the rows
// older than id N" is a stable way to continue: rows added while someone is
// scrolling cannot shift the next batch and repeat a row, which page numbers
// did (SITE-08).
// "Period" filter choices: how many days back to look.
const PERIODS = [
  { value: '1', label: 'Last 24 hours' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
];

router.get('/audit', requireAdmin, async (req, res) => {
  // Search and filters come from the query string, so a view can be bookmarked or shared.
  const filters = {
    q: String(req.query.q || '').trim().slice(0, 100),
    user: validation.toId(String(req.query.user || '')) || (req.query.user === 'system' ? 'system' : ''),
    table: validation.stripControl(String(typeof req.query.table === 'string' ? req.query.table : '')).slice(0, 130),
    action: validation.stripControl(String(typeof req.query.action === 'string' ? req.query.action : '')).slice(0, 50),
    days: PERIODS.some((p) => p.value === req.query.days) ? req.query.days : '',
  };
  // "Load more" is a link to the rows OLDER than the last one shown (?before=id).
  // With JavaScript, admin-list.js fetches that address and appends the rows;
  // without it the link is followed and shows that ONE batch (never "pages 1 to
  // N" in one response, which was 28 MB at page 1000). Every batch is at most
  // PAGE_SIZE rows. ?page=N (an older address) is also one batch, not a pile.
  const cursor = /^[1-9][0-9]{0,15}$/.test(String(req.query.before || '')) ? String(req.query.before) : null;
  const pageNumber = validation.toId(String(typeof req.query.page === 'string' ? req.query.page : '')) || 1;

  const apply = (q) => {
    if (filters.user === 'system') q.whereNull('a.user_id');
    else if (filters.user) q.where('a.user_id', filters.user);
    if (filters.table.includes('.')) {
      const [schemaName, tableName] = filters.table.split('.');
      q.where({ 'a.schema_name': schemaName, 'a.table_name': tableName });
    }
    if (filters.action) q.where('a.action', filters.action);
    if (filters.days) q.where('a.created_at', '>=', knex.raw("now() - (? || ' days')::interval", [filters.days]));
    if (filters.q) {
      // Bound as a parameter; % and _ in the search text are matched literally.
      const like = `%${filters.q.replace(/[%_\\]/g, '\\$&')}%`;
      q.where((w) =>
        w.where('a.summary', 'ilike', like)
          .orWhere('a.table_name', 'ilike', like)
          .orWhere('a.action', 'ilike', like)
          .orWhere('a.record_id', 'ilike', like)
          .orWhereRaw("(u.first_name || ' ' || u.last_name) ilike ?", [like])
      );
    }
    return q;
  };
  const base = () => apply(knex('audit_log as a').leftJoin('staff_user as u', 'u.id', 'a.user_id'));

  const [count, rows, users, tableList, actions] = await Promise.all([
    base().count('* as n').first(),
    base()
      .modify((q) => { if (cursor) q.where('a.id', '<', cursor); })
      .orderBy('a.id', 'desc')
      .limit(PAGE_SIZE + 1) // one extra row says whether there is more
      .offset(cursor ? 0 : (Math.min(pageNumber, 20000) - 1) * PAGE_SIZE)
      .select('a.*', 'u.first_name', 'u.last_name'),
    knex('staff_user').orderBy(['first_name', 'last_name']).select('id', 'first_name', 'last_name'),
    knex('audit_log').distinct('schema_name', 'table_name').orderBy(['schema_name', 'table_name']),
    knex('audit_log').distinct('action').orderBy('action').pluck('action'),
  ]);

  const hasMore = rows.length > PAGE_SIZE;
  if (hasMore) rows.length = PAGE_SIZE;

  // Roles and projects are stored as ids ({"roles":[[1,2],[2]]}); show their
  // names. And "Signed a session out remotely" names whose session it was.
  const roleIds = new Set();
  const projectIds = new Set();
  const signInIds = [];
  for (const row of rows) {
    const c = row.changes;
    if (c && typeof c === 'object' && !Array.isArray(c)) {
      for (const [field, set] of [['roles', roleIds], ['projects', projectIds]]) {
        if (Array.isArray(c[field])) c[field].forEach((list) => { if (Array.isArray(list)) list.forEach((id) => { if (Number.isInteger(id)) set.add(id); }); });
      }
    }
    if (row.table_name === 'sign_in' && /^\d+$/.test(row.record_id || '')) signInIds.push(Number(row.record_id));
  }
  const [roleRows, projectRows, signInRows] = await Promise.all([
    roleIds.size ? knex('role').whereIn('id', [...roleIds]).select('id', 'label') : [],
    projectIds.size ? knex('project').whereIn('id', [...projectIds]).select('id', 'name') : [],
    signInIds.length ? knex('sign_in as s').join('staff_user as u', 'u.id', 's.user_id').whereIn('s.id', signInIds).select('s.id', knex.raw("u.first_name || ' ' || u.last_name as person")) : [],
  ]);
  const roleName = Object.fromEntries(roleRows.map((r) => [r.id, r.label]));
  const projectName = Object.fromEntries(projectRows.map((r) => [r.id, r.name]));
  const personOf = Object.fromEntries(signInRows.map((r) => [String(r.id), r.person]));
  const named = (field, value) => {
    const names = field === 'roles' ? roleName : field === 'projects' ? projectName : null;
    return names && Array.isArray(value) ? value.map((id) => names[id] || `#${id}`).join(', ') : value;
  };

  // Each row's "changes" is shown as an old -> new table when it has that
  // shape ({ field: [old, new] }); anything else is shown as it was stored.
  rows.forEach((row) => {
    const c = row.changes;
    row.changeRows = c && typeof c === 'object' && !Array.isArray(c) && Object.values(c).every((v) => Array.isArray(v) && v.length === 2) ? Object.entries(c).map(([field, [before, after]]) => ({ field, before: named(field, before), after: named(field, after) })) : null;
    row.target = row.table_name === 'sign_in' ? personOf[row.record_id] || null : null;
  });

  const total = Number(count.n);
  res.render('admin/audit/index', {
    title: 'Audit Log',
    section: 'audit',
    styles: ['/css/admin-site.css', '/css/admin-manage.css'],
    rows,
    filters,
    users,
    tables: tableList.map((t) => `${t.schema_name}.${t.table_name}`),
    periods: PERIODS,
    filtersOpen: req.query.filters === 'open',
    actions,
    total,
    pageNumber,
    cursor,
    // The address of the next batch (rows older than the last one shown).
    nextCursor: hasMore && rows.length ? rows[rows.length - 1].id : null,
    hasMore,
    show(value) {
      if (value === null || value === undefined || value === '') return '(empty)';
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
    },
  });
});

module.exports = router;
