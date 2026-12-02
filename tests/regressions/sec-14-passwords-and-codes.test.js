// SEC-14 (the sign-in parts) and the code-email part of LOAD-15.
//
//   Passwords: 10 to 72 characters; not one repeated character, not only
//     spaces, not the person's own name or email, not the temporary password
//     again, not a common password.
//   Codes: only the newest code works; one code email per 60 seconds whatever
//     asks for it; "a new code is on its way" only when one was sent; a right
//     code works once even when sent twice at the same moment.
//   A half-finished sign-in started before a password change is cancelled.
//   Cache-Control: no-store on the sign-in, code, reset and invite pages.
//   Signing out of the admin site is in the audit log.
//   When the code email cannot be sent, the page says so.

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql, knex, PASSWORD }) => {
  const h = require('./accounts-helpers')({ knex, sql });
  const accounts = require('../../src/services/accounts');
  const emailService = require('../../src/email');

  // ---------------------------------------------------------------- password rules (the one function every form uses)
  const person = { first_name: 'Mere', last_name: 'Taukei', email: 'mere.taukei@example.org' };
  const problem = (password, options = {}) => accounts.passwordProblem(password, { confirm: password, user: person, ...options });
  t.check('a good password is accepted', (await problem('four-Unrelated-words-9')) === null);
  t.check('9 characters is too short', /at least 10/.test(await problem('abcdefgh9')));
  t.check('10 characters is enough', (await problem('kq7-Zmpd4x')) === null);
  t.check('72 characters is allowed', (await problem(`${'ab1-'.repeat(18)}`)) === null);
  t.check('73 characters is refused (bcrypt would ignore the rest)', /72 characters or fewer/.test(await problem(`${'ab1-'.repeat(18)}x`)));
  t.check('more than 72 bytes is refused even under 72 characters', (await problem('é'.repeat(40))) !== null);
  t.check('one repeated character is refused', /repeated/.test(await problem('aaaaaaaaaaaa')));
  t.check('only spaces is refused', /only spaces/.test(await problem('            ')));
  t.check('a common password is refused', /too common/.test(await problem('Password123')) && /too common/.test(await problem('qwertyuiop')));
  t.check("the person's own email is refused", /own name or email/.test(await problem('mere.taukei@example.org')) && /own name or email/.test(await problem('Mere.Taukei1')));
  t.check("the person's own name is refused", /own name or email/.test(await problem('Mere Taukei 2026')) && /own name or email/.test(await problem('taukei-mere!!')));
  t.check('a missing confirm field is refused', /second time/.test(await accounts.passwordProblem('four-Unrelated-words-9', { user: person })));
  t.check('a confirm that differs is refused', /do not match/.test(await problem('four-Unrelated-words-9', { confirm: 'four-Unrelated-words-8' })));
  t.check('an object in place of the password is refused, not a crash', /at least 10/.test(await problem({ length: 20 })));

  // ---------------------------------------------------------------- the temporary password cannot be reused
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const TEMP = 'Temporary-words-55';
  const NEW_EMAIL = 'temp.person@example.org';
  const weak = await admin.post('/admin/users', { first_name: 'Temp', last_name: 'Person', email: NEW_EMAIL, roles: String(await h.roleId('viewer')), setup: 'password', temp_password: 'aaaaaaaaaaaa', _csrf: await admin.token('/admin/users') });
  t.check('an admin cannot set a weak temporary password', weak.status === 400 && weak.text.includes('repeated'), String(weak.status));
  const made = await admin.post('/admin/users', { first_name: 'Temp', last_name: 'Person', email: NEW_EMAIL, roles: String(await h.roleId('viewer')), setup: 'password', temp_password: TEMP, _csrf: await admin.token('/admin/users') });
  t.check('an account with a temporary password is created', made.status === 302, String(made.status));
  const temp = client();
  await h.passwordStep(temp, NEW_EMAIL, TEMP);
  const toChange = await h.codeStep(temp, NEW_EMAIL);
  t.check('the temporary password leads to "choose a new password"', toChange.status === 302 && toChange.location === '/change-password', `${toChange.status} ${toChange.location}`);
  const changePage = await temp.get('/change-password');
  t.check('that page is never stored', /no-store/.test(changePage.headers.get('cache-control') || ''));
  const same = await temp.post('/change-password', { password: TEMP, confirm: TEMP, _csrf: await temp.token('/change-password') });
  t.check('"changing" the temporary password to itself is refused', same.status === 400 && same.text.includes('different from the temporary one'), String(same.status));
  const changed = await temp.post('/change-password', { password: 'My-own-new-words-56', confirm: 'My-own-new-words-56', _csrf: await temp.token('/change-password') });
  t.check('a new password finishes the sign-in', changed.status === 302 && changed.location === '/admin', `${changed.status} ${changed.location}`);

  // ---------------------------------------------------------------- codes
  const EMAIL = 'editor.demo@example.org';
  const editor = await h.userByEmail(EMAIL);
  const codes = () => h.countEmails(EMAIL, 'mfa_code');

  // The right password three times in a row: one email.
  const a = client();
  const start = await codes();
  for (let i = 0; i < 3; i += 1) await h.passwordStep(a, EMAIL, PASSWORD);
  t.check('the right password three times sends one code email, not three', (await codes()) === start + 1, `${(await codes()) - start} emails`);

  // Resend inside the minute: no email, and no claim that one was sent.
  const early = await a.post('/sign-in/resend', { _csrf: await a.token('/sign-in/verify') });
  const earlyPage = await a.get(early.location);
  t.check('Resend inside 60 seconds sends nothing', (await codes()) === start + 1);
  t.check('...and does not say "a new code is on its way"', !earlyPage.text.includes('on its way') && earlyPage.text.includes('less than a minute ago'));
  t.check('adding ?sent=1 to the address does not say it either', !(await a.get('/sign-in/verify?sent=1')).text.includes('on its way'));
  t.check('the code page is never stored', /no-store/.test(earlyPage.headers.get('cache-control') || ''));

  // A minute later (simulated): Resend sends a new code and the old one stops working.
  const code1 = await h.lastCode(EMAIL);
  await sql(`update core.mfa_code set created_at = created_at - interval '61 seconds' where user_id = ?`, [editor.id]);
  const later = await a.post('/sign-in/resend', { _csrf: await a.token('/sign-in/verify') });
  const laterPage = await a.get(later.location);
  const code2 = await h.lastCode(EMAIL);
  t.check('after 60 seconds Resend sends a new code and says so', (await codes()) === start + 2 && laterPage.text.includes('on its way') && code2 !== null);
  t.check('...the message is shown once', !(await a.get('/sign-in/verify')).text.includes('on its way'));
  if (code1 !== code2) {
    const oldCode = await h.codeStep(a, EMAIL, { code: code1 });
    t.check('the older code no longer works', oldCode.status === 401, String(oldCode.status));
  }
  t.check('only one code can be live at a time', (await sql('select count(*)::int n from core.mfa_code where user_id = ? and used_at is null', [editor.id]))[0].n === 1);

  // The right code sent twice at the same moment works once.
  const token = await a.token('/sign-in/verify');
  const both = await Promise.all([a.post('/sign-in/verify', { code: code2, _csrf: token }), a.post('/sign-in/verify', { code: code2, _csrf: token })]);
  const sessions = (await sql(`select count(*)::int n from core.sign_in where user_id = ? and outcome = 'success' and ended_at is null`, [editor.id]))[0].n;
  t.check('the right code sent twice at once starts one session', sessions === 1 && both.every((r) => r.status < 500), both.map((r) => r.status).join(','));
  const reuse = client();
  await h.passwordStep(reuse, EMAIL, PASSWORD);
  const code3 = await h.lastCode(EMAIL);
  t.check('after a finished sign-in the next one gets a fresh code at once', code3 !== code2 || (await codes()) === start + 3);
  const replay = await h.codeStep(reuse, EMAIL, { code: code2 === code3 ? '000000' : code2 });
  t.check('a used code does not work again', replay.status === 401, String(replay.status));

  // ---------------------------------------------------------------- stale sign-in
  // `reuse` has passed the password step. Now the password changes.
  const reset = await h.forgot(client(), EMAIL);
  const NEW_PASSWORD = 'Changed-meanwhile-77';
  const resetDone = await h.useLink(client(), reset.link, NEW_PASSWORD);
  t.check('the password is reset meanwhile', resetDone.status === 200, String(resetDone.status));
  const stale = await reuse.get('/sign-in/verify');
  t.check('a sign-in started with the old password is cancelled', stale.status === 302 && stale.location === '/sign-in', `${stale.status} ${stale.location}`);
  const staleCode = await reuse.post('/sign-in/verify', { code: code3, _csrf: await reuse.token('/sign-in') });
  t.check('...its code cannot finish it', staleCode.status === 302 && staleCode.location === '/sign-in' && (await reuse.get('/admin')).status === 302, `${staleCode.status}`);

  // ---------------------------------------------------------------- headers
  const anon = client();
  for (const path of ['/sign-in', '/forgot-password', '/reset-password/AbCdEf123456789012345678', '/invite/AbCdEf123456789012345678']) {
    const res = await anon.get(path);
    t.check(`${path.split('/').slice(0, 2).join('/')} says Cache-Control: no-store`, /no-store/.test(res.headers.get('cache-control') || ''), res.headers.get('cache-control'));
  }

  // ---------------------------------------------------------------- sign-out is audited
  const before = (await sql(`select count(*)::int n from core.audit_log where action = 'sign_out'`))[0].n;
  await admin.post('/sign-out', { _csrf: await admin.token('/admin/users') });
  const out = await sql(`select summary from core.audit_log where action = 'sign_out' order by id desc limit 1`);
  t.check('signing out of the admin site is in the audit log', out.length === 1 && before === 0 && out[0].summary.includes('signed out of the admin site'), out[0] && out[0].summary);

  // ---------------------------------------------------------------- the code email fails (LOAD-15)
  const realSend = emailService.send;
  emailService.send = async (message) => (message.type === 'mfa_code' ? { ok: false, error: 'simulated outage' } : realSend(message));
  const f = client();
  const VIEWER = 'viewer.demo@example.org';
  const viewer = await h.userByEmail(VIEWER);
  let failedPage;
  try {
    const step = await h.passwordStep(f, VIEWER, PASSWORD);
    failedPage = await f.get(step.location);
  } finally {
    emailService.send = realSend;
  }
  t.check('when the code email fails the page says so', failedPage.text.includes("We couldn&#39;t send the code. Try again.") || failedPage.text.includes("We couldn't send the code. Try again."));
  t.check('...and does not claim a code was emailed', !failedPage.text.includes('We emailed a 6-digit code'));
  t.check('...and no unusable code is left behind', (await sql('select count(*)::int n from core.mfa_code where user_id = ? and used_at is null', [viewer.id]))[0].n === 0);
  const retry = await f.post('/sign-in/resend', { _csrf: await f.token('/sign-in/verify') });
  const retryPage = await f.get(retry.location);
  t.check('trying again at once sends the code', retryPage.text.includes('on its way') && (await h.lastCode(VIEWER)) !== null);
  const finished = await h.codeStep(f, VIEWER);
  t.check('...and it signs in', finished.status === 302 && finished.location === '/admin', `${finished.status} ${finished.location}`);
});
