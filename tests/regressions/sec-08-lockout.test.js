// SEC-08: the lockout and account discovery.
//
//   - an unknown address, a wrong password, a deactivated account and a
//     LOCKED account all get the same page and the same status;
//   - each takes about the same time (one password-hash comparison each),
//     on sign-in and on "Forgot your password";
//   - attempts made while locked neither extend nor restart the 15-minute lock;
//   - the lock still comes after 5 wrong passwords and ends by itself.
// Also SEC-14: a wrong sign-in for an address with no account is in the audit
// log, without the typed password.
//
// On the old code: a locked account answered 429 with its own message, an
// unknown address answered in 5 ms against 100 ms, and trying while locked
// kept the account locked for good.

const t = require('./lib')(__filename);

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

t.run(async ({ client, sql, knex, PASSWORD }) => {
  const h = require('./accounts-helpers')({ knex, sql });
  const KNOWN = 'viewer.demo@example.org';
  const UNKNOWN = 'nobody.here@example.org';
  const SECRET = 'Wrong-typed-secret-93';
  const c = client();
  const token = await c.token('/sign-in');

  // The page with everything that legitimately differs (the typed address) removed.
  const shape = (res, email) => `${res.status} ${res.text.split(email).join('EMAIL').replace(/\s+/g, ' ')}`;
  async function attempt(email, password) {
    const started = process.hrtime.bigint();
    const res = await c.post('/sign-in', { email, password, _csrf: token });
    return { res, ms: Number(process.hrtime.bigint() - started) / 1e6, shape: shape(res, email) };
  }

  // --- one warm-up each, then timed attempts, alternating so drift affects both alike
  await attempt(UNKNOWN, SECRET);
  const unknown = [];
  const wrong = [];
  for (let i = 0; i < 4; i += 1) {
    unknown.push(await attempt(UNKNOWN, SECRET));
    wrong.push(await attempt(KNOWN, SECRET));
  }
  t.check('unknown address and wrong password: same status and page', unknown[0].res.status === 401 && unknown[0].shape === wrong[0].shape, `${unknown[0].res.status} / ${wrong[0].res.status}`);
  const [mUnknown, mWrong] = [median(unknown.map((a) => a.ms)), median(wrong.map((a) => a.ms))];
  const ratio = mUnknown / mWrong;
  t.check('...and a comparable response time', ratio > 0.5 && ratio < 2, `unknown ${mUnknown.toFixed(0)} ms, wrong password ${mWrong.toFixed(0)} ms`);
  t.check('an unknown address really costs a hash comparison', mUnknown > 20, `${mUnknown.toFixed(0)} ms`);

  // --- the fifth wrong password locks
  const before = await h.userByEmail(KNOWN);
  t.check('four wrong passwords do not lock', before.failed_sign_ins === 4 && before.locked_until === null, `${before.failed_sign_ins}`);
  const fifth = await attempt(KNOWN, SECRET);
  const locked = await h.userByEmail(KNOWN);
  const minutes = (new Date(locked.locked_until) - Date.now()) / 60000;
  t.check('the fifth locks the account for 15 minutes', locked.failed_sign_ins === 5 && minutes > 14 && minutes <= 15.1, `${minutes.toFixed(1)} minutes`);
  t.check('the fifth attempt itself gets the same page', fifth.shape === wrong[0].shape);

  // --- while locked
  const rightWhileLocked = await attempt(KNOWN, PASSWORD);
  t.check('the correct password is refused while locked, with the same page and status', rightWhileLocked.res.status === 401 && rightWhileLocked.shape === wrong[0].shape, String(rightWhileLocked.res.status));
  const lockedTimes = [rightWhileLocked.ms];
  for (let i = 0; i < 2; i += 1) lockedTimes.push((await attempt(KNOWN, SECRET)).ms);
  const lockedRatio = median(lockedTimes) / mWrong;
  t.check('a locked account answers in a comparable time', lockedRatio > 0.5 && lockedRatio < 2, `${median(lockedTimes).toFixed(0)} ms`);
  const still = await h.userByEmail(KNOWN);
  t.check('attempts while locked do not extend or restart the lock', String(still.locked_until) === String(locked.locked_until) && still.failed_sign_ins === 5);
  const rows = await sql(`select outcome, count(*)::int n from core.sign_in where user_id = ? and outcome <> 'success' group by outcome`, [locked.id]);
  const byOutcome = Object.fromEntries(rows.map((r) => [r.outcome, r.n]));
  t.check('the history records 5 wrong passwords and 3 refused attempts', byOutcome.bad_password === 5 && byOutcome.locked === 3, JSON.stringify(byOutcome));

  // --- a deactivated account looks the same too
  await sql(`update core.staff_user set is_active = false where email = 'field2.demo@example.org'`);
  const inactive = await attempt('field2.demo@example.org', PASSWORD);
  t.check('a deactivated account gets the same page and status', inactive.shape === wrong[0].shape, String(inactive.res.status));

  // --- the lock ends by itself (15 minutes later, simulated)
  await sql(`update core.staff_user set locked_until = now() - interval '1 second', failed_since = failed_since - interval '16 minutes' where id = ?`, [locked.id]);
  const afterLock = await attempt(KNOWN, PASSWORD);
  t.check('after the lock has run out the correct password works', afterLock.res.status === 302 && afterLock.res.location === '/sign-in/verify', `${afterLock.res.status} ${afterLock.res.location}`);
  const done = await h.codeStep(c, KNOWN);
  const cleared = await h.userByEmail(KNOWN);
  t.check('a finished sign-in clears the count', done.status === 302 && cleared.failed_sign_ins === 0 && cleared.locked_until === null, `${done.status} ${cleared.failed_sign_ins}`);

  // --- the audit log
  const audits = await sql(`select summary, changes::text as changes, user_id from core.audit_log where action = 'sign_in_failed'`);
  t.check('failed sign-ins for an unknown address are in the audit log', audits.filter((a) => (a.changes || '').includes(UNKNOWN)).length === 5, `${audits.length} rows`);
  t.check('...and for a deactivated account', audits.some((a) => a.summary.includes('deactivated')));
  const everything = JSON.stringify(await sql(`select * from core.audit_log`)) + JSON.stringify(await sql('select * from core.sign_in'));
  t.check('the typed password is never recorded', !everything.includes(SECRET) && !everything.includes(PASSWORD));

  // --- Forgot your password: same page, comparable time
  const f = client();
  const fToken = await f.token('/forgot-password');
  async function ask(email) {
    const started = process.hrtime.bigint();
    const res = await f.post('/forgot-password', { email, _csrf: fToken });
    return { res, ms: Number(process.hrtime.bigint() - started) / 1e6 };
  }
  // At most 5 requests an hour from one address, so two of each.
  const askKnown = [await ask('editor.demo@example.org'), await ask('editor.demo@example.org')];
  const askUnknown = [await ask(UNKNOWN), await ask(UNKNOWN)];
  t.check('forgot-password: same page for a known and an unknown address', askKnown[0].res.status === 200 && askKnown[0].res.text === askUnknown[0].res.text);
  const fr = Math.min(...askKnown.map((a) => a.ms)) / Math.min(...askUnknown.map((a) => a.ms));
  t.check('forgot-password: comparable response time', fr > 0.5 && fr < 2, `known ${Math.min(...askKnown.map((a) => a.ms)).toFixed(0)} ms, unknown ${Math.min(...askUnknown.map((a) => a.ms)).toFixed(0)} ms`);
  t.check('forgot-password: an unknown address really costs a hash comparison', Math.min(...askUnknown.map((a) => a.ms)) > 20);
});
