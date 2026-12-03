// v0.6: Invite User shows the temporary password only when "Set a password now"
// is chosen, with the show-password eye; plus the .pill-list spacing of the
// Roles column on the Users page.
//
//   - hidden for "Send an invite" (the default), shown for "Set a password now",
//     in the pop-up and on the full page
//   - hidden means cleared and not sent; focus stays on the radio button
//   - the eye works there; the field is type=password, autocomplete=new-password
//   - visible without JavaScript, with its note
//   - setup=invite ignores a posted temporary password (not saved)
//   - an error with setup=password shows the field with its error
//   - the Roles column wraps its pills in .pill-list with a gap of at least 4 px

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql, launch, base, helpers, PASSWORD }) => {
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const viewerRole = (await sql(`select id from core.role where code = 'viewer'`))[0].id;

  // ------------------------------------------------------------------ server
  const send = async (fields) => {
    const body = new URLSearchParams({ _csrf: await admin.token('/admin/users/new'), first_name: 'Inv', last_name: 'Ited', roles: String(viewerRole), invite_kind: 'admin', ...fields });
    return admin.send('POST', '/admin/users', { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  };
  const typed = 'Abandoned-Secret-2026!';
  const invited = await send({ email: 'invite.ignored@example.org', setup: 'invite', temp_password: typed });
  t.check('"Send an invite" with a temporary password in the request is accepted', invited.status === 302, String(invited.status));
  const accounts = require('../../src/services/accounts');
  const row = (await sql(`select password_hash, must_change_password from core.staff_user where email = 'invite.ignored@example.org'`))[0];
  t.check('...the posted password was ignored: it does not open the account and no change is forced', row && !(await accounts.checkPassword(typed, row.password_hash)) && row.must_change_password === false);
  const weak = await send({ email: 'invite.weak@example.org', setup: 'password', temp_password: 'short' });
  t.check('"Set a password now" with a weak password comes back with an error (400)', weak.status === 400);
  t.check('...with "Set a password now" still chosen and the field and its error on the page', /name="setup" value="password" checked/.test(weak.text) && weak.text.includes('id="temp_password-error"') && /data-invite-password(?![^>]*hidden)/.test(weak.text));
  const page = (await admin.get('/admin/users/new')).text;
  t.check('the field is a password field that browsers will not fill with a saved password', /id="temp_password" name="temp_password" type="password" autocomplete="new-password"/.test(page) && page.includes('data-password-toggle'));
  t.check('the temporary password is in one container with its label and hint', /data-invite-password>\s*<label for="temp_password">[\s\S]*?id="temp_password-hint"[\s\S]*?<\/div>/.test(page));

  // ------------------------------------------------------------------ browser, full page
  const browser = await launch();
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const p = await context.newPage();
  await helpers.signIn(p, base, 'admin.demo@example.org', PASSWORD);
  const state = (scope) => p.evaluate((s) => {
    const root = document.querySelector(s);
    const box = root.querySelector('[data-invite-password]');
    const input = root.querySelector('#temp_password');
    return { hidden: box.hidden || getComputedStyle(box).display === 'none', value: input.value, disabled: input.disabled, type: input.type, active: document.activeElement && document.activeElement.getAttribute('value') };
  }, scope);

  await p.goto(`${base}/admin/users/new?role=viewer`);
  let s = await state('main');
  t.check('full page: hidden while "Send an invite" is selected, and disabled', s.hidden && s.disabled, JSON.stringify(s));
  await p.check('input[name=setup][value=password]');
  s = await state('main');
  t.check('full page: shown when "Set a password now" is selected', !s.hidden && !s.disabled && s.type === 'password', JSON.stringify(s));
  t.check('...and focus stays on the radio button', s.active === 'password', JSON.stringify(s));
  await p.fill('#temp_password', typed);
  await p.click('[data-invite-password] [data-password-toggle]');
  t.check('...the eye shows what was typed', (await state('main')).type === 'text');
  await p.check('input[name=setup][value=invite]');
  s = await state('main');
  t.check('...going back to "Send an invite" hides it, clears it, disables it and resets the eye', s.hidden && s.value === '' && s.disabled && s.type === 'password', JSON.stringify(s));
  await p.check('input[name=setup][value=password]');
  t.check('...and when shown again it is empty', (await state('main')).value === '');

  // An error with "Set a password now": the field shows with its error.
  await p.fill('#first_name', 'Pat');
  await p.fill('#last_name', 'Short');
  await p.fill('#email', 'pat.short@example.org');
  await p.fill('#temp_password', 'tiny');
  await Promise.all([p.waitForNavigation(), p.click('form[action="/admin/users"] button[type=submit]')]);
  s = await state('main');
  t.check('after a server error the field is shown, with its error', !s.hidden && (await p.locator('#temp_password-error').count()) === 1 && (await p.locator('input[name=setup][value=password]').isChecked()), JSON.stringify(s));

  // ------------------------------------------------------------------ browser, pop-up
  await p.goto(`${base}/admin/users?tab=users`);
  await p.click('a[data-modal][href^="/admin/users/new"]');
  await p.waitForSelector('#admin-modal[open] #temp_password', { state: 'attached' });
  s = await state('#admin-modal');
  t.check('pop-up: hidden for "Send an invite"', s.hidden && s.disabled, JSON.stringify(s));
  await p.check('#admin-modal input[name=setup][value=password]');
  s = await state('#admin-modal');
  t.check('pop-up: shown for "Set a password now"', !s.hidden && !s.disabled, JSON.stringify(s));
  await p.fill('#admin-modal #temp_password', 'Another-Secret-2026!');
  const eye = p.locator('#admin-modal [data-invite-password] [data-password-toggle]');
  t.check('pop-up: the eye is visible', await eye.isVisible());
  await eye.click();
  t.check('pop-up: the eye shows the password', (await state('#admin-modal')).type === 'text');
  await p.check('#admin-modal input[name=setup][value=invite]');
  s = await state('#admin-modal');
  t.check('pop-up: hiding clears the value', s.hidden && s.value === '' && s.disabled && s.type === 'password', JSON.stringify(s));
  // What the browser would send: a disabled field is left out.
  const sent = await p.evaluate(() => [...new FormData(document.querySelector('#admin-modal form')).keys()].includes('temp_password'));
  t.check('pop-up: a hidden field is not sent', sent === false);

  // ------------------------------------------------------------------ the Roles column (.pill-list)
  await p.goto(`${base}/admin/users?tab=users`);
  const list = await p.evaluate(() => {
    const lists = [...document.querySelectorAll('td .pill-list')].filter((l) => l.querySelectorAll('.pill').length >= 2);
    if (!lists.length) return null;
    const cs = getComputedStyle(lists[0]);
    const pills = lists[0].querySelectorAll('.pill');
    const gap = pills[1].getBoundingClientRect().left - pills[0].getBoundingClientRect().right;
    return { columnGap: parseFloat(cs.columnGap), rowGap: parseFloat(cs.rowGap), gap };
  });
  t.check('the Roles column wraps a user with two roles in .pill-list, with a gap of at least 4 px', list && list.columnGap >= 4 && list.rowGap >= 4 && list.gap >= 4, JSON.stringify(list));
  await context.close();

  // ------------------------------------------------------------------ without JavaScript
  const plain = await browser.newContext({ javaScriptEnabled: false });
  const q = await plain.newPage();
  await helpers.signIn(q, base, 'admin.demo@example.org', PASSWORD);
  await q.goto(`${base}/admin/users/new`);
  t.check('without JavaScript the field is visible with its note', (await q.locator('#temp_password').isVisible()) && (await q.locator('[data-invite-password]').innerText()).includes('only for "Set a password now"'));
  t.check('...and there is no dead eye button', (await q.locator('[data-password-toggle]:visible').count()) === 0);
  await plain.close();
});
