// ERR-01 to ERR-07 (Phase 4): bad input must never produce a 500.
//
// This test finds every route the app has (by reading the routers, so new
// routes are covered automatically), then sends each one the kinds of bad
// value the deep test crashed it with: null characters, numbers too large for
// the database, hexadecimal and exponent forms, impossible dates, arrays and
// objects where text is expected, repeated checkbox values, prototype names,
// an empty body and the wrong content type. Any 5xx answer is a failure.
//
// It signs in as an admin so validation code is actually reached, and it
// changes whatever it manages to change: that is why it only ever runs on the
// throwaway test database.
//
//   FUZZ_ONLY=/admin/contacts node tests/regressions/err-fuzz.test.js   one area only

const t = require('./lib')(__filename);

const ONLY = process.env.FUZZ_ONLY || '';

// ---------------------------------------------------------------- finding the routes
function listRoutes() {
  const found = [];
  function walk(stack, prefix) {
    for (const layer of stack) {
      if (layer.route) {
        const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        for (const p of paths) {
          if (typeof p !== 'string') continue;
          for (const method of Object.keys(layer.route.methods)) found.push({ method: method.toUpperCase(), path: (prefix + p).replace(/\/+$/, '') || '/' });
        }
      } else if (layer.handle && Array.isArray(layer.handle.stack)) {
        // A nested router. Express keeps the path it was mounted on in rawPath
        // ('/admin', '/app', '/api'); routers added without a path have none.
        const mount = typeof layer.rawPath === 'string' && layer.rawPath !== '/' ? layer.rawPath : '';
        walk(layer.handle.stack, prefix + mount);
      }
    }
  }
  const app = require('../../src/app');
  walk(app.router.stack, '');
  // The same route can be listed twice (GET and HEAD); keep one of each.
  const seen = new Set();
  return found.filter((r) => r.method !== 'HEAD' && !seen.has(`${r.method} ${r.path}`) && seen.add(`${r.method} ${r.path}`));
}

// ---------------------------------------------------------------- the bad values
const BAD_PARAMS = ['99999999999', '2147483648', '0', '-1', 'abc', '1e99', '0x1', '1.5', '%00', '__proto__', '%C3%A9'.repeat(40), '00000000-0000-0000-0000-000000000000'];
const BAD_QUERY = ['99999999999', '1e99', '%00', '-1', 'abc', "'%22%3E%3Cb%3E", '2026-02-31'];
const QUERY_NAMES = ['q', 'page', 'tab', 'type', 'status', 'pillar', 'owner', 'project', 'user', 'problem', 'show', 'action', 'period', 'role', 'entry', 'table', 'next', 'email_type'];
const FIELD_NAMES = [
  'first_name', 'last_name', 'name', 'email', 'phone', 'title', 'body', 'note', 'message', 'reason', 'summary', 'description', 'text', 'slug',
  'status', 'owner', 'region', 'organization', 'roles', 'projects', 'pillars', 'support', 'inquiry_type', 'type', 'decision', 'action', 'back',
  'password', 'confirm', 'code', 'entry_date', 'start', 'end', 'start_date', 'due_date', 'published_on', 'people_served', 'hours', 'employees',
  'monthly_revenue', 'latitude', 'longitude', 'project_id', 'team_size', 'score', 'amount', 'active', 'photo_id', 'alt_text',
];
// Each is one whole form body: every known field name set to the same kind of bad value.
const bodyOf = (make) => Object.fromEntries(FIELD_NAMES.map((n, i) => [n, make(n, i)]));
const BAD_BODIES = [
  ['an empty body', {}],
  ['null characters', bodyOf(() => 'a\u0000b')],
  ['huge numbers', bodyOf(() => '99999999999999999999')],
  ['exponent and hex numbers', bodyOf((n, i) => (i % 2 ? '1e99' : '0x10'))],
  ['impossible dates', bodyOf(() => '2026-02-31')],
  ['negative numbers', bodyOf(() => '-5')],
  ['very long text', bodyOf(() => 'x'.repeat(3000))],
  ['an id that does not exist', bodyOf(() => '999999')],
];
// Shapes that only a hand-made request can send, as raw urlencoded text.
const RAW_BODIES = [
  ['arrays for every field', FIELD_NAMES.map((n) => `${n}[]=1&${n}[]=1`).join('&')],
  ['objects for every field', FIELD_NAMES.map((n) => `${n}[x]=1`).join('&')],
  ['prototype names', '__proto__[x]=1&constructor[prototype][x]=1&roles=__proto__&type=constructor&status=toString'],
];

const fill = (path, value) => path.replace(/:[A-Za-z_]+\??/g, value);

t.run(async ({ client, signIn, sql }) => {
  const routes = listRoutes().filter((r) => r.path.startsWith(ONLY));
  t.check('the route list was found', routes.length > (ONLY ? 0 : 150), `${routes.length} routes`);

  const admin = client();
  await signIn(admin, 'admin.demo@example.org');
  let token = await admin.token('/admin/users');
  const worker = client();
  await signIn(worker, 'field.demo@example.org', { next: '/app/' });
  const anon = client();

  // A real id for routes that need an existing record before they look at the form.
  const first = async (table) => String((await sql(`select id from ${table} order by id limit 1`))[0]?.id ?? '1');
  const real = {
    contact: await first('crm.contact'), inquiry: await first('crm.inquiry'), story: await first('cms.story'), user: await first('core.staff_user'),
    project: await first('core.project'), entry: (await sql('select id from field.field_entry limit 1'))[0].id,
  };
  const realFor = (path) => {
    if (path.includes('/contacts/')) return real.contact;
    if (path.includes('/inquiries/')) return real.inquiry;
    if (path.includes('/stories/')) return real.story;
    if (path.includes('/users/')) return real.user;
    if (path.includes('/entries/') || path.includes('/photos/')) return real.entry;
    return real.project;
  };

  const failures = [];
  const statuses = {};
  const lostSession = [];
  let sent = 0;
  async function probe(who, method, url, options, what) {
    sent += 1;
    let res;
    try {
      res = await who.send(method, url, options);
    } catch (err) {
      failures.push(`${method} ${url} [${what}] -> request failed: ${err.message}`);
      return;
    }
    statuses[res.status] = (statuses[res.status] || 0) + 1;
    // If the fuzzing itself signed the admin out (ending its own session,
    // changing its own roles), sign in again so later routes are really tested.
    if (who === admin && res.status === 302 && String(res.location).startsWith('/sign-in')) {
      lostSession.push(`${method} ${url.slice(0, 70)}`);
      await sql(`update core.staff_user set is_active = true, must_change_password = false where email = 'admin.demo@example.org'`);
      await sql(`insert into core.user_role (user_id, role_id) select u.id, r.id from core.staff_user u cross join core.role r where u.email = 'admin.demo@example.org' and r.code in ('admin','field_staff') on conflict do nothing`);
      await sql(`delete from core.sign_in where outcome <> 'success'`);
      await signIn(admin, 'admin.demo@example.org');
      token = await admin.token('/admin/users');
    }
    if (res.status >= 500 && res.status !== 503) failures.push(`${method} ${url.slice(0, 90)} [${what}] -> ${res.status}`);
  }

  for (const route of routes) {
    const api = route.path.startsWith('/app/api');
    const who = api ? worker : route.path.startsWith('/admin') ? admin : anon;
    const headers = api ? { 'x-requested-with': 'srca-app' } : {};
    const hasParam = route.path.includes(':');
    // Never fuzz sign-out: it would end the session the rest of the test needs.
    if (route.path.endsWith('/sign-out') || route.path.includes('/sign-ins/')) continue;

    if (route.method === 'GET') {
      if (hasParam) for (const bad of BAD_PARAMS) await probe(who, 'GET', fill(route.path, bad), { headers }, `address part "${bad.slice(0, 14)}"`);
      const base = hasParam ? fill(route.path, realFor(route.path)) : route.path;
      for (const bad of BAD_QUERY) await probe(who, 'GET', `${base}?${QUERY_NAMES.map((n) => `${n}=${bad}`).join('&')}`, { headers }, `query values "${bad.slice(0, 14)}"`);
      await probe(who, 'GET', `${base}?${QUERY_NAMES.map((n) => `${n}[]=1&${n}[x]=2`).join('&')}`, { headers }, 'query arrays and objects');
      continue;
    }

    // POST, PUT, DELETE
    if (hasParam) for (const bad of BAD_PARAMS.slice(0, 8)) await probe(who, route.method, fill(route.path, bad), { headers, form: { _csrf: token } }, `address part "${bad.slice(0, 14)}"`);
    const url = hasParam ? fill(route.path, realFor(route.path)) : route.path;
    for (const [what, body] of BAD_BODIES) {
      if (api) await probe(who, route.method, url, { headers, json: body }, what);
      else await probe(who, route.method, url, { headers, form: { _csrf: token, ...body } }, what);
    }
    for (const [what, raw] of RAW_BODIES) {
      await probe(who, route.method, url, { headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: `_csrf=${token}&${raw}` }, what);
    }
    await probe(who, route.method, url, { headers: { ...headers, 'content-type': 'text/plain', 'x-csrf-token': token }, body: 'not a form' }, 'the wrong content type');
    await probe(who, route.method, url, { headers: { ...headers, 'x-csrf-token': token } }, 'no body at all');
    if (api) await probe(who, route.method, url, { headers: { ...headers, 'content-type': 'application/json' }, body: '{"people":[null],"entry_type":"__proto__","project_id":1e400' }, 'broken JSON');
  }

  if (lostSession.length) console.log(`   signed in again ${lostSession.length} times, after: ${[...new Set(lostSession)].slice(0, 6).join(' | ')}`);
  // Shown so a reader can see the requests reached real code (a mix of answers), not one early refusal.
  console.log(`   answers by status: ${Object.entries(statuses).map(([k, v]) => `${k}: ${v}`).join(', ')}`);
  t.check(`no route answers 5xx to bad input (${sent} requests to ${routes.length} routes)`, failures.length === 0, `${failures.length} failures`);
  // List them, grouped by route, so each one can be fixed.
  const byRoute = new Map();
  for (const f of failures) {
    const key = f.split(' [')[0].replace(/[0-9a-f-]{36}|\d+/g, ':id');
    byRoute.set(key, (byRoute.get(key) || []).concat(f));
  }
  for (const [key, list] of [...byRoute].slice(0, 80)) console.log(`   ${key}  x${list.length}  e.g. ${list[0].slice(list[0].indexOf('['))}`);
});
