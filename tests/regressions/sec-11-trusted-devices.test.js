// SEC-11 (server side): "Trust this device" can be revoked.
//
// A trusted browser skips the emailed code for 30 days. Every trusted device
// of a user is revoked when an admin ends one of their sessions, deactivates
// them, changes their roles, or sends them a set-password link; and an admin
// can see the devices on the user page and remove one.
// On the old code nothing ever set revoked_at and no screen listed devices.
//
// Also AUTH-04 here, because it is the same screen: Active Sign-ins lists
// only sessions that still exist, ending a missing one says so and writes no
// audit row, and ending your own session asks first.

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql, knex, PASSWORD }) => {
  const h = require('./accounts-helpers')({ knex, sql });
  const EMAIL = 'field.demo@example.org';
  const worker = await h.userByEmail(EMAIL);
  const live = async () => (await sql('select count(*)::int n from core.trusted_device where user_id = ? and revoked_at is null', [worker.id]))[0].n;

  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const adminPost = async (url, form = {}) => admin.post(url, { _csrf: await admin.token('/admin/users'), ...form });

  // One browser (cookie jar) for the worker throughout: the "lost phone".
  const phone = client();
  /** Signs the phone in. Returns true when the emailed code was skipped (the device was trusted). */
  async function phoneSignIn({ trust = true } = {}) {
    await phone.post('/sign-out', { _csrf: await phone.token('/app/') }).catch(() => {});
    phone.jar.delete('srca.sid');
    const first = await h.passwordStep(phone, EMAIL, PASSWORD, '/app/');
    if (first.status === 302 && first.location === '/app/') return true;
    const second = await h.codeStep(phone, EMAIL, { trust });
    if (second.status !== 302) throw new Error(`worker sign-in failed: ${second.status}`);
    return false;
  }
  const expectCodeAgain = async (what) => {
    const skipped = await phoneSignIn();
    t.check(`${what}: the next sign-in asks for the emailed code again`, skipped === false);
  };

  // --- trusting works, and is noted
  t.check('first sign-in needs the code', (await phoneSignIn()) === false);
  t.check('the device is now trusted', (await live()) === 1);
  t.check('a trusted device skips the code', (await phoneSignIn()) === true);
  t.check('...and its last use is recorded', (await sql('select last_used_at from core.trusted_device where user_id = ? and revoked_at is null', [worker.id]))[0].last_used_at !== null);

  // --- the user page lists it
  const page = await admin.get(`/admin/users/${worker.id}`);
  t.check('the user page lists trusted devices with a Remove button', page.text.includes('Trusted devices') && /devices\/\d+\/remove/.test(page.text) && page.text.includes('Last used'));

  // --- 1. an admin ends the session
  const signInRow = (await sql(`select id from core.sign_in where user_id = ? and outcome = 'success' and ended_at is null order by id desc limit 1`, [worker.id]))[0];
  const list = await admin.get('/admin/users?tab=signins');
  t.check('Active Sign-ins lists the live session', list.text.includes(`/admin/sign-ins/${signInRow.id}/end`));
  const ended = await adminPost(`/admin/sign-ins/${signInRow.id}/end`);
  t.check('ending the session works', ended.status === 302 && (await phone.get('/app/api/bootstrap', { headers: { 'x-requested-with': 'srca-app' } })).status === 401, String(ended.status));
  t.check('ending a session revokes the trusted devices (rows kept, revoked_at set)', (await live()) === 0 && (await sql('select count(*)::int n from core.trusted_device where user_id = ? and revoked_at is not null', [worker.id]))[0].n === 1);
  const whose = (await sql(`select summary from core.audit_log where table_name = 'sign_in' order by id desc limit 1`))[0];
  t.check('the audit entry says whose session was ended', Boolean(whose) && whose.summary.includes(`${worker.first_name} ${worker.last_name}`), whose && whose.summary);
  await expectCodeAgain('after an admin ended the session');

  // --- 2. deactivate and restore
  await adminPost(`/admin/users/${worker.id}/active`, { active: '0' });
  t.check('deactivating revokes the trusted devices', (await live()) === 0);
  await adminPost(`/admin/users/${worker.id}/active`, { active: '1' });
  await expectCodeAgain('after deactivating and restoring');

  // --- 3. roles changed
  const form = { first_name: worker.first_name, last_name: worker.last_name, email: worker.email, preferred_language: 'en' };
  const body = new URLSearchParams({ ...form, _csrf: await admin.token('/admin/users') });
  body.append('roles', String(await h.roleId('field_staff')));
  body.append('roles', String(await h.roleId('viewer')));
  for (const p of await sql('select project_id from core.user_assignment where user_id = ?', [worker.id])) body.append('projects', String(p.project_id));
  const saved = await admin.send('POST', `/admin/users/${worker.id}`, { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  t.check('changing roles revokes the trusted devices', saved.status === 302 && (await live()) === 0, String(saved.status));
  await sql('delete from core.user_role where user_id = ? and role_id = ?', [worker.id, await h.roleId('viewer')]);
  await expectCodeAgain('after a role change');

  // --- 4. an admin sends a set-password link
  await adminPost(`/admin/users/${worker.id}/invite`);
  t.check('sending a set-password link revokes the trusted devices', (await live()) === 0);
  await expectCodeAgain('after an admin-sent set-password link');

  // --- 5. the Remove button
  const deviceId = (await sql('select id from core.trusted_device where user_id = ? and revoked_at is null', [worker.id]))[0].id;
  const removed = await adminPost(`/admin/users/${worker.id}/devices/${deviceId}/remove`);
  t.check('Remove revokes that device', removed.status === 302 && (await live()) === 0, String(removed.status));
  t.check('...and is in the audit log', (await sql(`select count(*)::int n from core.audit_log where table_name = 'trusted_device' and record_id = ?`, [String(deviceId)]))[0].n === 1);
  const twice = await adminPost(`/admin/users/${worker.id}/devices/${deviceId}/remove`);
  t.check('removing it again changes nothing and logs nothing', twice.status === 302 && (await sql(`select count(*)::int n from core.audit_log where table_name = 'trusted_device' and record_id = ?`, [String(deviceId)]))[0].n === 1);

  // ---------------------------------------------------------------- AUTH-04
  const auditCount = async () => (await sql(`select count(*)::int n from core.audit_log where table_name = 'sign_in'`))[0].n;
  const beforeMissing = await auditCount();
  const missing = await adminPost('/admin/sign-ins/987654/end');
  const afterPage = await admin.get('/admin/users?tab=signins');
  t.check('ending a session that does not exist says so', missing.status === 302 && afterPage.text.includes('already ended'), String(missing.status));
  t.check('...and writes no audit entry', (await auditCount()) === beforeMissing);

  // A sign-in whose stored session is gone (expired, or replaced in that browser) is not listed.
  await phoneSignIn();
  const ghost = (await sql(`select id, session_sid from core.sign_in where user_id = ? and outcome = 'success' and ended_at is null order by id desc limit 1`, [worker.id]))[0];
  t.check('a live session is listed', (await admin.get('/admin/users?tab=signins')).text.includes(`/admin/sign-ins/${ghost.id}/end`));
  await sql('delete from public.session where sid = ?', [ghost.session_sid]);
  const listed = await admin.get('/admin/users?tab=signins');
  t.check('a sign-in whose session no longer exists is not listed', !listed.text.includes(`/admin/sign-ins/${ghost.id}/end`));
  const endGhost = await adminPost(`/admin/sign-ins/${ghost.id}/end`);
  t.check('...and ending it reports that it had already ended', endGhost.status === 302 && (await auditCount()) === beforeMissing);

  // Ending your own session asks first, on a page (no JavaScript needed).
  const own = (await sql(`select s.id from core.sign_in s join core.staff_user u on u.id = s.user_id where u.email = 'admin.demo@example.org' and s.outcome = 'success' and s.ended_at is null order by s.id desc limit 1`))[0];
  t.check('your own session is marked in the list', listed.text.includes('This session'));
  const ask = await adminPost(`/admin/sign-ins/${own.id}/end`);
  t.check('ending your own session shows a confirm page first', ask.status === 200 && ask.text.includes('Sign yourself out?') && ask.text.includes('name="confirm" value="1"'), String(ask.status));
  t.check('...and you are still signed in', (await admin.get('/admin/users')).status === 200);
  const yes = await adminPost(`/admin/sign-ins/${own.id}/end`, { confirm: '1' });
  t.check('confirming signs you out', yes.status === 302 && yes.location === '/sign-in' && (await admin.get('/admin/users')).status === 302, `${yes.status} ${yes.location}`);
});
