// LOAD-01: more simultaneous Approve clicks than database connections must
// all finish. Before v0.4 each approval's transaction held one connection and
// then asked the pool for a second; with every connection held that way the
// whole site froze for 60 seconds.
//
// The runner starts this test with a pool of 5 (DB_POOL_MAX), so 12 approvals
// at once is well past the pool size.

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql, http }) => {
  const config = require('../../src/config');
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');

  // Make sure there are enough pending entries to approve.
  const pending = await sql(`select e.id from field.field_entry e join field.review_status rs on rs.id = e.review_status_id where rs.code = 'pending' order by e.recorded_at limit 12`);
  const want = 12;
  if (pending.length < want) {
    await sql(`update field.field_entry set review_status_id = (select id from field.review_status where code = 'pending'), reviewed_by = null, reviewed_at = null
               where id in (select e.id from field.field_entry e join field.review_status rs on rs.id = e.review_status_id where rs.code = 'approved' limit ?)`, [want - pending.length]);
  }
  const ids = (await sql(`select e.id from field.field_entry e join field.review_status rs on rs.id = e.review_status_id where rs.code = 'pending' order by e.recorded_at limit ?`, [want])).map((r) => r.id);
  t.check(`pool is smaller than the number of approvals (${config.db.poolMax} < ${ids.length})`, config.db.poolMax < ids.length);
  // Since v0.4 (ENT-10) an entry flagged as a possible duplicate cannot be
  // approved until that is decided. This test is about the pool, so the
  // question is answered ("not a duplicate") for the entries it approves.
  await sql('update field.field_entry set possible_duplicate_of_id = null where id = any(?)', [ids]);

  const token = await admin.token('/admin/entries');
  const started = Date.now();
  const [answers, health] = await Promise.all([
    Promise.all(ids.map((id) => admin.post(`/admin/entries/${id}/approve`, { _csrf: token }))),
    // While they run, an unrelated page must keep answering.
    new Promise((resolve) => { setTimeout(() => http.get('/health').then(resolve), 150); }),
  ]);
  const took = Date.now() - started;

  const ok = answers.filter((a) => a.status === 302 || a.status === 303).length;
  t.check('every approval answers with a redirect, none with an error', ok === ids.length, answers.map((a) => a.status).join(','));
  t.check('they finish in seconds, not a minute', took < 15000, `${took} ms`);
  t.check('/health kept answering meanwhile', health.status === 200, String(health.status));

  const approved = await sql(`select count(*)::int n from field.field_entry e join field.review_status rs on rs.id = e.review_status_id where rs.code = 'approved' and e.id = any(?)`, [ids]);
  t.check('every entry is approved', approved[0].n === ids.length, `${approved[0].n} of ${ids.length}`);
});
