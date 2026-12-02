// SEC-10 (passwords): 25 wrong passwords sent at the same moment.
//
// Checking "is the account locked?" and counting the attempt are one
// database statement now, so exactly five of them are compared and the other
// twenty are refused unchecked. On the old code all 25 were compared.

const t = require('./lib')(__filename);

t.run(async ({ client, sql, knex, PASSWORD }) => {
  const h = require('./accounts-helpers')({ knex, sql });
  const EMAIL = 'editor.demo@example.org';
  const c = client();
  const token = await c.token('/sign-in');
  const user = await h.userByEmail(EMAIL);

  const answers = await Promise.all(Array.from({ length: 25 }, (_, i) => c.post('/sign-in', { email: EMAIL, password: `Wrong-guess-number-${i}`, _csrf: token })));
  const statuses = answers.map((a) => a.status);
  t.check('all 25 get the same 401 answer', statuses.every((s) => s === 401), [...new Set(statuses)].join(','));
  t.check('none answers 500', !statuses.some((s) => s >= 500));

  const rows = await sql(`select outcome, count(*)::int n from core.sign_in where user_id = ? and outcome <> 'success' group by outcome`, [user.id]);
  const by = Object.fromEntries(rows.map((r) => [r.outcome, r.n]));
  t.check('exactly 5 passwords were compared', by.bad_password === 5, JSON.stringify(by));
  t.check('the other 20 were refused without a comparison', by.locked === 20, JSON.stringify(by));

  const after = await h.userByEmail(EMAIL);
  t.check('the account is locked, with a count of 5', after.failed_sign_ins === 5 && new Date(after.locked_until) > new Date(), `${after.failed_sign_ins}`);

  const right = await c.post('/sign-in', { email: EMAIL, password: PASSWORD, _csrf: token });
  t.check('the correct password is refused while locked', right.status === 401, String(right.status));

  // An admin unlocks (AUTH-02): tested in users-access; here only that the
  // count starts again from zero afterwards.
  await sql('update core.staff_user set failed_sign_ins = 0, failed_since = null, locked_until = null where id = ?', [user.id]);
  const ok = await c.post('/sign-in', { email: EMAIL, password: PASSWORD, _csrf: token });
  const mid = await h.userByEmail(EMAIL);
  t.check('a correct password does not leave a failed attempt behind', ok.status === 302 && mid.failed_sign_ins === 0 && mid.locked_until === null, `${ok.status} ${mid.failed_sign_ins}`);
});
