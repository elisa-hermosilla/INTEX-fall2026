// SEC-04 (High): the set-password link an admin sends follows the same rules
// as "Forgot your password".
//
//   - a newer link cancels the older ones; a link works once;
//   - using any link, or finishing a reset, cancels every other link;
//   - setting a password this way ends the person's sessions, forgets their
//     trusted devices, lifts a lockout and sends "your password was changed";
//   - a deactivated user cannot use a link and gets no "account ready" email;
//   - the pages say no-store and no-referrer, and the confirm field is required.
//
// On the old code: the older link kept working, nothing was signed out, and a
// deactivated user could set a password.

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql, knex }) => {
  const h = require('./accounts-helpers')({ knex, sql });
  const EMAIL = 'link.tester@example.org';
  const PASSWORD_1 = 'First-chosen-words-7';
  const PASSWORD_2 = 'Second-chosen-words-8';

  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const adminPost = async (url, form = {}) => admin.post(url, { _csrf: await admin.token('/admin/users'), ...form });

  // --- an admin invites a new user: link 1
  const created = await adminPost('/admin/users', { first_name: 'Link', last_name: 'Tester', email: EMAIL, roles: String(await h.roleId('viewer')), setup: 'invite' });
  t.check('the invite form creates the account', created.status === 302, String(created.status));
  const user = await h.userByEmail(EMAIL);
  const link1 = await h.lastLink(EMAIL);

  // --- the admin sends another: link 2 replaces link 1
  await adminPost(`/admin/users/${user.id}/invite`);
  const link2 = await h.lastLink(EMAIL);
  t.check('each send emails a different link', Boolean(link1) && Boolean(link2) && link1 !== link2);

  const anon = client();
  const old = await anon.get(link1);
  t.check('the older link stops working when a newer one is sent', old.status === 410 && old.text.includes('no longer works'), String(old.status));

  const page = await anon.get(link2);
  t.check('the newest link opens the form', page.status === 200 && page.text.includes('name="confirm"'), String(page.status));
  t.check('the link page is never stored (Cache-Control: no-store)', /no-store/.test(page.headers.get('cache-control') || ''), page.headers.get('cache-control'));
  t.check('the link page sends no Referer (Referrer-Policy: no-referrer)', page.headers.get('referrer-policy') === 'no-referrer', page.headers.get('referrer-policy'));
  t.check('the 410 page has the same two headers', /no-store/.test(old.headers.get('cache-control') || '') && old.headers.get('referrer-policy') === 'no-referrer');

  const noConfirm = await h.useLink(anon, link2, PASSWORD_1, null);
  t.check('a post without the confirm field is refused', noConfirm.status === 400 && noConfirm.text.includes('second time'), String(noConfirm.status));
  const noToken = await anon.post(link2, { password: PASSWORD_1, confirm: PASSWORD_1 });
  t.check('a post without the form token is refused', noToken.status === 403, String(noToken.status));

  const readyBefore = await h.countEmails(EMAIL, 'account_ready');
  const set = await h.useLink(anon, link2, PASSWORD_1);
  t.check('the link sets the password', set.status === 200 && set.text.includes('Your password is set'), String(set.status));
  t.check('a new account gets the "account ready" email', (await h.countEmails(EMAIL, 'account_ready')) === readyBefore + 1);
  t.check('...and the "password changed" email', (await h.countEmails(EMAIL, 'password_changed')) === 1);
  const again = await anon.get(link2);
  t.check('the link works once', again.status === 410, String(again.status));

  // --- the person signs in on a device and trusts it
  const device = client();
  await h.passwordStep(device, EMAIL, PASSWORD_1);
  const signedIn = await h.codeStep(device, EMAIL, { trust: true });
  t.check('the new password signs in', signedIn.status === 302 && signedIn.location === '/admin', `${signedIn.status} ${signedIn.location}`);
  const trusted = async () => (await sql('select count(*)::int n from core.trusted_device where user_id = ? and revoked_at is null', [user.id]))[0].n;
  t.check('the device is trusted', (await trusted()) === 1);

  // --- then forgets the password: an unused reset link, a lockout, and an admin-sent link
  const reset = await h.forgot(client(), EMAIL);
  t.check('a reset link was emailed', Boolean(reset.link));
  await sql(`update core.staff_user set failed_sign_ins = 5, failed_since = now(), locked_until = now() + interval '15 minutes' where id = ?`, [user.id]);
  await adminPost(`/admin/users/${user.id}/invite`);
  const link3 = await h.lastLink(EMAIL);
  t.check('sending the link already forgets the trusted device', (await trusted()) === 0);
  await sql('update core.trusted_device set revoked_at = null where user_id = ?', [user.id]); // put it back, to prove that USING the link revokes too

  const changedBefore = await h.countEmails(EMAIL, 'password_changed');
  const used = await h.useLink(client(), link3, PASSWORD_2);
  t.check('the admin-sent link sets a new password', used.status === 200, String(used.status));
  const after = await device.get('/admin');
  t.check('the other session was ended', after.status === 302 && String(after.location).startsWith('/sign-in'), `${after.status} ${after.location}`);
  t.check('the sign-in record says why it ended', (await sql(`select count(*)::int n from core.sign_in where user_id = ? and end_reason = 'password_reset'`, [user.id]))[0].n === 1);
  t.check('trusted devices were forgotten', (await trusted()) === 0);
  const fresh = await h.userByEmail(EMAIL);
  t.check('the lockout was lifted', fresh.locked_until === null && fresh.failed_sign_ins === 0);
  t.check('a "password changed" email was sent', (await h.countEmails(EMAIL, 'password_changed')) === changedBefore + 1);
  t.check('an existing user gets no second "account ready" email', (await h.countEmails(EMAIL, 'account_ready')) === readyBefore + 1);
  const resetAfter = await anon.get(reset.link);
  t.check('using the admin-sent link cancels the unused reset link', resetAfter.status === 410, String(resetAfter.status));

  // --- finishing a self-service reset cancels an unused admin-sent link
  await adminPost(`/admin/users/${user.id}/invite`);
  const link4 = await h.lastLink(EMAIL);
  const reset2 = await h.forgot(client(), EMAIL);
  const done = await h.useLink(client(), reset2.link, PASSWORD_1);
  t.check('a reset link still works', done.status === 200 && done.text.includes('Your password is changed'), String(done.status));
  const link4After = await anon.get(link4);
  t.check('finishing a reset cancels the unused admin-sent link', link4After.status === 410, String(link4After.status));

  // --- a deactivated user
  await adminPost(`/admin/users/${user.id}/invite`);
  const link5 = await h.lastLink(EMAIL);
  await adminPost(`/admin/users/${user.id}/active`, { active: '0' });
  const hashBefore = (await h.userByEmail(EMAIL)).password_hash;
  const readyCount = await h.countEmails(EMAIL, 'account_ready');
  const changedCount = await h.countEmails(EMAIL, 'password_changed');
  const openDead = await anon.get(link5);
  t.check('a deactivated user opening a link gets a clear message', openDead.status === 403 && openDead.text.includes('deactivated'), String(openDead.status));
  const postDead = await h.useLink(client(), link5, PASSWORD_2);
  t.check('...and cannot set a password', postDead.status === 403 && (await h.userByEmail(EMAIL)).password_hash === hashBefore, String(postDead.status));
  t.check('...and gets no email', (await h.countEmails(EMAIL, 'account_ready')) === readyCount && (await h.countEmails(EMAIL, 'password_changed')) === changedCount);
  const sendDead = await adminPost(`/admin/users/${user.id}/invite`);
  t.check('an admin cannot send a link to a deactivated account', sendDead.status === 302 && (await h.lastLink(EMAIL)) === link5);
});
