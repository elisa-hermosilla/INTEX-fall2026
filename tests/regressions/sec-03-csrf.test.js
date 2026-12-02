// SEC-03: the form-token (CSRF) check covers every state-changing request,
// whatever the spelling of the address, and SEC-13: opening the signed-out
// pages stores no session.

const t = require('./lib')(__filename);

t.run(async ({ client, signIn, sql }) => {
  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  const token = await admin.token('/admin/users');
  const contact = (await sql('select id from crm.contact where erased_at is null order by id limit 1'))[0].id;
  const notes = async () => (await sql(`select count(*)::int n from crm.contact_note where body like 'csrf test%'`))[0].n;

  // --- the normal address
  const none = await admin.post(`/admin/contacts/${contact}/notes`, { body: 'csrf test no token' });
  t.check('a signed-in POST with no token is refused', none.status === 403 && none.text.includes('This form has expired'), String(none.status));
  const wrong = await admin.post(`/admin/contacts/${contact}/notes`, { body: 'csrf test wrong token', _csrf: 'x'.repeat(48) });
  t.check('...and with a wrong token', wrong.status === 403);
  const odd = await admin.post(`/admin/contacts/${contact}/notes`, { body: 'csrf test odd token', _csrf: 'é'.repeat(48) });
  t.check('...and a token of non-ASCII characters is refused, not a crash', odd.status === 403, String(odd.status));

  // --- other spellings of the same address (the bug)
  for (const path of [`/ADMIN/contacts/${contact}/notes`, `/Admin/contacts/${contact}/notes`, `/admin/contacts/${contact}/notes/`, `/admin/Contacts/${contact}/NOTES`]) {
    const res = await admin.post(path, { body: 'csrf test other spelling' });
    t.check(`POST ${path} with no token changes nothing`, res.status === 404 || res.status === 403, String(res.status));
  }
  t.check('no note was saved by any of those', (await notes()) === 0, `${await notes()} notes`);

  const out = await admin.post('/SIGN-OUT', {});
  t.check('POST /SIGN-OUT with no token does not sign out', out.status !== 302 && (await admin.get('/admin')).status === 200, String(out.status));

  // --- the right token still works
  const good = await admin.post(`/admin/contacts/${contact}/notes`, { body: 'csrf test good', _csrf: token });
  t.check('the right token is accepted', good.status === 302 && (await notes()) === 1, String(good.status));

  // --- GET in another spelling is redirected to the one canonical address
  const upper = await admin.get('/ADMIN/users');
  t.check('GET /ADMIN/users redirects to /admin/users', upper.status === 301 && upper.location === '/admin/users', `${upper.status} ${upper.location}`);
  const slash = await admin.get('/admin/users/?tab=roles');
  t.check('a trailing slash is removed and the query kept', slash.status === 301 && slash.location === '/admin/users?tab=roles', `${slash.status} ${slash.location}`);
  const anon = client();
  const about = await anon.get('/About');
  t.check('GET /About redirects to /about', about.status === 301 && about.location === '/about', `${about.status} ${about.location}`);
  t.check('/app/ keeps its trailing slash (service worker scope)', (await anon.get('/app/')).status === 200);
  const tokenPath = await anon.get('/reset-password/AbCdEf123456789012345678');
  t.check('an address that carries a token is not lower-cased', tokenPath.status === 410, String(tokenPath.status));

  // --- file-upload (multipart) forms: token as a hidden field, never in the address
  const boundary = '----t';
  const multipart = (fields) => Object.entries(fields).map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join('') + `--${boundary}--\r\n`;
  const upload = (fields, query = '') => admin.send('POST', `/admin/data/provinces${query}`, { headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, body: multipart(fields) });
  const before = (await sql('select count(*)::int n from core.province'))[0].n;
  t.check('a multipart form with no token is refused', (await upload({ name: 'Csrf Test Province', code: 'csrf_test' })).status === 403);
  t.check('...and the token in the address no longer counts', (await upload({ name: 'Csrf Test Province', code: 'csrf_test' }, `?_csrf=${token}`)).status === 403);
  t.check('nothing was created by those', (await sql('select count(*)::int n from core.province'))[0].n === before);
  const ok = await upload({ _csrf: token, name: 'Csrf Test Province', code: 'csrf_test' });
  t.check('with the hidden field it is accepted', ok.status !== 403, String(ok.status));

  // --- signed-out forms use a signed cookie, not a stored session
  const sessionsBefore = (await sql('select count(*)::int n from public.session'))[0].n;
  for (let i = 0; i < 20; i += 1) await client().get('/forgot-password');
  for (let i = 0; i < 5; i += 1) await client().get('/sign-in');
  t.check('opening /forgot-password and /sign-in stores no session rows', (await sql('select count(*)::int n from public.session'))[0].n === sessionsBefore);

  const visitor = client();
  const noToken = await visitor.post('/sign-in', { email: 'admin.demo@example.org', password: 'wrong-password-1' });
  t.check('a sign-in POST with no token is refused', noToken.status === 403, String(noToken.status));
  const forged = await visitor.post('/forgot-password', { email: 'admin.demo@example.org', _csrf: 'made-up.token' });
  t.check('a made-up signed-out token is refused', forged.status === 403, String(forged.status));
  const other = await client().token('/forgot-password');
  const borrowed = await visitor.post('/forgot-password', { email: 'admin.demo@example.org', _csrf: other });
  t.check("another browser's token is refused", borrowed.status === 403, String(borrowed.status));
  const real = await visitor.post('/sign-in', { email: 'admin.demo@example.org', password: 'wrong-password-1', _csrf: await visitor.token('/sign-in') });
  t.check('with its own token the form is processed', real.status === 401, String(real.status));

  // --- the exemptions still work without a token
  const pub = await client().post('/contact', { name: 'Csrf Test', email: 'csrf.test@example.org', message: 'A public form needs no token.', consent: 'yes' });
  t.check('the public Contact form needs no token', pub.status === 303 || pub.status === 302 || pub.status === 422, String(pub.status));
});
