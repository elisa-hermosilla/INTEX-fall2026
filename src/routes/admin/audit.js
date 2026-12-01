// Audit log (admins only): who changed, published, exported, erased or
// signed in to what, newest first. The log is append-only: this page only
// reads it, and nothing in the app updates or deletes its rows.

const express = require('express');
const knex = require('../../db/knex');
const { requireAdmin } = require('../../middleware/auth');

const router = express.Router();
const PAGE_SIZE = 50;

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
    user: /^\d+$/.test(String(req.query.user || '')) ? Number(req.query.user) : req.query.user === 'system' ? 'system' : '',
    table: String(req.query.table || '').slice(0, 130),
    action: String(req.query.action || '').slice(0, 50),
    days: PERIODS.some((p) => p.value === req.query.days) ? req.query.days : '',
  };
  const page = Math.min(1000, Math.max(1, parseInt(req.query.page, 10) || 1));
  // The page loads more rows as the reader scrolls (public/js/admin-list.js
  // fetches the next page and appends its rows). Without JavaScript the
  // "Load more" link is followed normally, so that request returns every row
  // up to and including the page asked for.
  const partial = req.get('x-requested-with') === 'fetch';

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
      .orderBy('a.created_at', 'desc')
      .orderBy('a.id', 'desc')
      .limit(partial ? PAGE_SIZE : page * PAGE_SIZE)
      .offset(partial ? (page - 1) * PAGE_SIZE : 0)
      .select('a.*', 'u.first_name', 'u.last_name'),
    knex('staff_user').orderBy(['first_name', 'last_name']).select('id', 'first_name', 'last_name'),
    knex('audit_log').distinct('schema_name', 'table_name').orderBy(['schema_name', 'table_name']),
    knex('audit_log').distinct('action').orderBy('action').pluck('action'),
  ]);

  // Each row's "changes" is shown as an old -> new table when it has that
  // shape ({ field: [old, new] }); anything else is shown as it was stored.
  rows.forEach((row) => {
    const c = row.changes;
    row.changeRows = c && typeof c === 'object' && !Array.isArray(c) && Object.values(c).every((v) => Array.isArray(v) && v.length === 2) ? Object.entries(c).map(([field, [before, after]]) => ({ field, before, after })) : null;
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
    page,
    hasMore: page * PAGE_SIZE < total,
    show(value) {
      if (value === null || value === undefined || value === '') return '(empty)';
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
    },
  });
});

module.exports = router;
