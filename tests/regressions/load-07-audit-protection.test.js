// LOAD-07: the overdue-inquiry view counts business days by arithmetic, and
// must give exactly the answers the old day-by-day count gave.
// SEC-14: the audit log cannot be changed or emptied, by anyone.

const t = require('./lib')(__filename);

t.run(async ({ sql, knex }) => {
  // --- business days: compare the function with a plain day-by-day count
  const mismatches = await sql(`
    with pairs as (
      select d::date as from_day, (d + (n || ' days')::interval)::date as to_day
      from generate_series('2026-01-01'::date, '2026-01-14'::date, '1 day') d, generate_series(-3, 400) n
    )
    select from_day, to_day, core.business_days_after(from_day, to_day) as fast,
      (select count(*)::int from generate_series(from_day + 1, to_day, '1 day') x where extract(isodow from x) < 6) as slow
    from pairs
    where core.business_days_after(from_day, to_day)
       <> (select count(*)::int from generate_series(from_day + 1, to_day, '1 day') x where extract(isodow from x) < 6)
    limit 5`);
  t.check('business_days_after agrees with a day-by-day count for 5,656 date pairs', mismatches.length === 0, JSON.stringify(mismatches));

  // --- the view agrees with the old definition on the demo data
  const differ = await sql(`
    with old as (
      select i.id as inquiry_id,
        (select count(*) from generate_series((i.submitted_at::date + 1)::timestamptz, current_date::timestamptz, '1 day'::interval) d(d) where extract(isodow from d.d) < 6) as days
      from crm.inquiry i where not i.is_spam and i.first_response_at is null
    )
    select coalesce(o.inquiry_id, v.inquiry_id) as id, o.days as old_days, v.business_days_waiting as new_days
    from (select * from old where days > 5) o
    full join report.v_overdue_inquiry v on v.inquiry_id = o.inquiry_id
    where o.inquiry_id is null or v.inquiry_id is null or o.days <> v.business_days_waiting`);
  const count = (await sql('select count(*)::int n from report.v_overdue_inquiry'))[0].n;
  t.check(`the view lists the same overdue inquiries as before (${count} in the demo data)`, differ.length === 0 && count > 0, JSON.stringify(differ.slice(0, 3)));

  // --- it stays cheap with many old unanswered inquiries
  await sql(`
    insert into crm.inquiry (contact_id, inquiry_type_id, message, contact_consent_at, source_page, submitted_at)
    select (select id from crm.contact order by id limit 1), (select id from crm.inquiry_type where code = 'question'),
           'load test', now(), '/contact', now() - ((g % 900) || ' days')::interval
    from generate_series(1, 15000) g`);
  await sql('analyze crm.inquiry');
  const started = Date.now();
  const many = (await sql('select count(*)::int n from report.v_overdue_inquiry'))[0].n;
  const took = Date.now() - started;
  t.check(`counting ${many} overdue inquiries is fast`, many > 10000 && took < 1500, `${took} ms`);

  // --- the audit log is append-only
  // A fresh test database may have an empty log, so write one entry to try to change.
  await knex('audit_log').insert({ action: 'create', schema_name: 'core', table_name: 'test', summary: 'an entry to protect' });
  const before = (await sql('select count(*)::int n, max(id) max_id from core.audit_log'))[0];
  const attempt = async (text) => {
    try { await knex.raw(text); return 'allowed'; } catch (err) { return err.message.includes('append-only') ? 'refused' : `other error: ${err.message}`; }
  };
  t.check('UPDATE on the audit log is refused', (await attempt(`update core.audit_log set summary = 'changed' where id = ${before.max_id}`)) === 'refused');
  t.check('DELETE on the audit log is refused', (await attempt(`delete from core.audit_log where id = ${before.max_id}`)) === 'refused');
  t.check('TRUNCATE on the audit log is refused', (await attempt('truncate core.audit_log')) === 'refused');
  const after = (await sql('select count(*)::int n from core.audit_log'))[0];
  t.check('nothing was changed or removed', after.n === before.n);
  await knex('audit_log').insert({ action: 'create', schema_name: 'core', table_name: 'test', summary: 'append still works' });
  t.check('adding entries still works', (await sql('select count(*)::int n from core.audit_log'))[0].n === before.n + 1);

  // The one exception: an UPDATE inside a transaction marked as a privacy erase.
  await knex.transaction(async (trx) => {
    await trx.raw(`select set_config('srandc.audit_rewrite', 'erase', true)`);
    await trx.raw(`update core.audit_log set summary = 'Erased contact' where id = ${before.max_id}`);
  });
  t.check('an UPDATE inside a marked erase transaction is allowed', (await sql('select summary from core.audit_log where id = ?', [before.max_id]))[0].summary === 'Erased contact');
  t.check('...and the mark does not outlive that transaction', (await attempt(`update core.audit_log set summary = 'again' where id = ${before.max_id}`)) === 'refused');
  let deleteInErase = 'allowed';
  try {
    await knex.transaction(async (trx) => {
      await trx.raw(`select set_config('srandc.audit_rewrite', 'erase', true)`);
      await trx.raw(`delete from core.audit_log where id = ${before.max_id}`);
    });
  } catch (err) { deleteInErase = 'refused'; }
  t.check('even a marked transaction cannot DELETE log entries', deleteInErase === 'refused');
});
