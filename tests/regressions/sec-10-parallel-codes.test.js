// SEC-10 (codes): 25 wrong sign-in codes sent at the same moment.
//
// At most five are compared, none answers 500, and wrong codes count toward
// the account lock. On the old code six or seven were compared, most of the
// rest answered 500 (the counter broke its check constraint) and wrong codes
// never locked anything.

const t = require('./lib')(__filename);

t.run(async ({ client, sql, knex, PASSWORD }) => {
  const h = require('./accounts-helpers')({ knex, sql });
  const EMAIL = 'viewer.demo@example.org';
  const c = client();
  const user = await h.userByEmail(EMAIL);

  const first = await h.passwordStep(c, EMAIL, PASSWORD);
  t.check('the password step passes', first.status === 302 && first.location === '/sign-in/verify', `${first.status}`);
  const real = await h.lastCode(EMAIL);
  const wrongCode = real === '000000' ? '111111' : '000000';
  const token = await c.token('/sign-in/verify');

  const answers = await Promise.all(Array.from({ length: 25 }, () => c.post('/sign-in/verify', { code: wrongCode, _csrf: token })));
  const statuses = answers.map((a) => a.status);
  t.check('none of the 25 answers 500', !statuses.some((s) => s >= 500), [...new Set(statuses)].join(','));
  t.check('none of the 25 signs in', !statuses.some((s) => s === 302 && !String(answers[0].location || '').includes('sign-in')) && !(await sql(`select 1 from core.sign_in where user_id = ? and outcome = 'success' and ended_at is null`, [user.id])).length, [...new Set(statuses)].join(','));

  const codeRow = (await sql('select attempts, used_at from core.mfa_code where user_id = ? order by id desc limit 1', [user.id]))[0];
  t.check('at most 5 codes were compared', codeRow.attempts === 5, `${codeRow.attempts} attempts`);
  const compared = (await sql(`select count(*)::int n from core.sign_in where user_id = ? and outcome = 'bad_code'`, [user.id]))[0].n;
  t.check('the history shows 5 wrong codes', compared === 5, String(compared));

  const after = await h.userByEmail(EMAIL);
  t.check('wrong codes count toward the lock: the account is locked', after.failed_sign_ins === 5 && after.locked_until !== null && new Date(after.locked_until) > new Date(), `${after.failed_sign_ins}`);

  // The right code no longer helps: the account is locked and the code is spent.
  const c2 = client();
  const again = await h.passwordStep(c2, EMAIL, PASSWORD);
  t.check('the password step is refused while locked', again.status === 401, String(again.status));
  const late = await c.post('/sign-in/verify', { code: real, _csrf: await c.token('/sign-in') });
  t.check('the right code is refused after the lock', late.status !== 302 || String(late.location).startsWith('/sign-in'), `${late.status} ${late.location}`);
  t.check('nobody was signed in', (await c.get('/admin')).status === 302);
});
