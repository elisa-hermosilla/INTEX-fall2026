// Audit log (admins only): who changed, published, exported, erased or
// signed in to what, newest first. The log is append-only: this page only
// reads it, and nothing in the app updates or deletes its rows.

const express = require('express');
const knex = require('../../db/knex');
const { requireAdmin } = require('../../middleware/auth');

const router = express.Router();
const PAGE_SIZE = 50;

const validDate = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(new Date(`${v}T00:00:00Z`).getTime()) ? v : '');

router.get('/audit', requireAdmin, async (req, res) => {
  // Filters come from the query string, so a filtered view can be bookmarked or shared.
  const filters = {
    user: /^\d+$/.test(String(req.query.user || '')) ? Number(req.query.user) : req.query.user === 'system' ? 'system' : '',
    table: String(req.query.table || '').slice(0, 130),
    action: String(req.query.action || '').slice(0, 50),
    from: validDate(req.query.from),
    to: validDate(req.query.to),
  };
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);

  const apply = (q) => {
    if (filters.user === 'system') q.whereNull('a.user_id');
    else if (filters.user) q.where('a.user_id', filters.user);
    if (filters.table.includes('.')) {
      const [schemaName, tableName] = filters.table.split('.');
      q.where({ 'a.schema_name': schemaName, 'a.table_name': tableName });
    }
    if (filters.action) q.where('a.action', filters.action);
    if (filters.from) q.where('a.created_at', '>=', filters.from);
    // "To" includes the whole of that day.
    if (filters.to) q.where('a.created_at', '<', knex.raw("?::date + interval '1 day'", [filters.to]));
    return q;
  };

  const [count, rows, users, tableList, actions] = await Promise.all([
    apply(knex('audit_log as a')).count('* as n').first(),
    apply(knex('audit_log as a'))
      .leftJoin('staff_user as u', 'u.id', 'a.user_id')
      .orderBy('a.created_at', 'desc')
      .orderBy('a.id', 'desc')
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE)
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
    title: 'Audit log',
    section: 'audit',
    styles: ['/css/admin-site.css'],
    rows,
    filters,
    users,
    tables: tableList.map((t) => `${t.schema_name}.${t.table_name}`),
    actions,
    total,
    page,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    show(value) {
      if (value === null || value === undefined || value === '') return '(empty)';
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
    },
  });
});

module.exports = router;
