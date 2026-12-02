// AUTH-01 (v0.4 Phase 1): no route may redirect to an address that redirects
// back. For every kind of account and every kind of session, follow the
// redirects from each sign-in related address and fail on a loop.

const t = require('./lib')(__filename);

const START = [
  '/sign-in', '/sign-in?next=/admin', '/sign-in?next=/admin/users', '/sign-in?next=/app/', '/sign-in?next=/app/../admin/users',
  '/sign-in/verify', '/change-password', '/forgot-password', '/reset-password/not-a-real-token',
  '/admin', '/admin/inquiries', '/app/', '/app',
];

// Follows redirects by hand. Returns { chain, loop } where loop is true when
// an address repeats or the chain is longer than 6 hops.
async function follow(c, start) {
  const chain = [start];
  let url = start;
  for (let hop = 0; hop < 8; hop += 1) {
    const res = await c.get(url);
    if (res.status < 300 || res.status >= 400 || !res.location) return { chain, loop: false, status: res.status, text: res.text };
    url = res.location.replace(/^https?:\/\/[^/]+/, '');
    if (chain.includes(url)) return { chain: [...chain, url], loop: true };
    chain.push(url);
  }
  return { chain, loop: true };
}

t.run(async ({ client, signIn, sql }) => {
  const cases = [
    ['signed out', null, ''],
    ['field-only, field session', 'field.demo@example.org', '/app/'],
    ['editor, admin session', 'editor.demo@example.org', ''],
    ['admin + field, admin session', 'admin.demo@example.org', ''],
    ['admin + field, FIELD session', 'admin.demo@example.org', '/app/'],
  ];

  for (const [label, email, next] of cases) {
    const c = client();
    if (email) await signIn(c, email, { next });
    const loops = [];
    for (const start of START) {
      const result = await follow(c, start);
      if (result.loop) loops.push(result.chain.join(' -> '));
    }
    t.check(`no redirect loop: ${label}`, loops.length === 0, loops.join(' | '));
  }

  // The case from the bug report, in detail.
  const dual = client();
  await signIn(dual, 'admin.demo@example.org', { next: '/app/' });
  const kind = (await sql(`select app from core.sign_in where user_id = (select id from core.staff_user where email = 'admin.demo@example.org') and ended_at is null and outcome = 'success' order by id desc limit 1`))[0].app;
  t.check('signing in through the field app link gives a field session', kind === 'field', kind);

  const admin = await follow(dual, '/admin');
  t.check('a field session asking for /admin ends on the sign-in page', admin.status === 200 && admin.chain.at(-1).startsWith('/sign-in'), admin.chain.join(' -> '));
  t.check('...which says why and has the email filled in', admin.text.includes('Sign in again to open the admin site.') && admin.text.includes('value="admin.demo@example.org"'));

  // Signing in again turns it into an admin session, on the page asked for.
  // (Other clients in this test are signed in as the same person, so count
  // the live field sign-ins before and after rather than expecting one row.)
  const liveField = async () => (await sql(`select count(*)::int n from core.sign_in where user_id = (select id from core.staff_user where email = 'admin.demo@example.org') and ended_at is null and outcome = 'success' and app = 'field'`))[0].n;
  const fieldBefore = await liveField();
  const again = await signIn(dual, 'admin.demo@example.org', { next: '/admin/inquiries' });
  t.check('signing in again lands on the admin page that was asked for', again.status === 302 && again.location === '/admin/inquiries', `${again.status} ${again.location}`);
  t.check('the admin site now opens', (await dual.get('/admin/inquiries')).status === 200);
  t.check('the field app still opens with the admin session (no second sign-in)', (await dual.get('/app/')).status === 200);
  const fieldAfter = await liveField();
  t.check('the replaced field session is recorded as ended', fieldAfter === fieldBefore - 1, `${fieldBefore} -> ${fieldAfter} live field sign-ins`);

  // Field staff alone: "Not allowed", never the sign-in page.
  const field = client();
  await signIn(field, 'field.demo@example.org', { next: '/app/' });
  const refused = await follow(field, '/sign-in?next=/admin');
  t.check('field-only account asking for /admin gets the Not allowed page', refused.status === 403 && refused.text.includes('You do not have access'), `${refused.status} ${refused.chain.join(' -> ')}`);

  // A crafted "next" cannot leave the site or smuggle a path.
  const out = client();
  for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example/', '/app/../admin/users']) {
    const page = await out.get(`/sign-in?next=${encodeURIComponent(bad)}`);
    const kept = (page.text.match(/name="next" value="([^"]*)"/) || [])[1];
    t.check(`next=${bad} is ${bad.includes('..') ? 'normalized' : 'dropped'}`, bad.includes('..') ? kept === '/admin/users' : kept === '', `kept "${kept}"`);
  }
});
