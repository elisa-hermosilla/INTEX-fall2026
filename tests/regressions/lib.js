// Shared helpers for the regression tests in this folder.
//
//   const t = require('./lib')(__filename);
//   t.run(async ({ base, browser, http }) => {
//     const res = await http.get('/health');
//     t.check('health answers', res.status === 200);
//   });
//
// Run one file by itself with:  node tests/regressions/<file>   (it then uses
// its own local database, re-created each time).
//
// What a test gets:
//   base       the running app's address
//   browser    headless Chrome (Playwright), started only when first used
//   http       tiny client with a cookie jar: http.get(path), http.post(path, form),
//              http.send(method, path, { headers, body, json, form })
//   signIn     signIn(client, email) signs an http client in (password + emailed code)
//   knex, sql  the test database: knex, and sql(text, bindings) -> rows
//   PASSWORD   the demo password

const path = require('node:path');

module.exports = function lib(filename) {
  const label = path.basename(filename, '.test.js');

  // Started by run.js: the environment already points at this file's own
  // database. Started directly: make a fresh one now.
  if (!process.env.TEST_PORT) {
    require('../local-env')(`one_${label.replace(/[^a-z0-9]/gi, '_').toLowerCase().slice(0, 30)}`, { fresh: true });
  } else {
    require('../local-env')(require('../../scripts/testdb').nameFromUrl(process.env.DATABASE_URL));
  }

  const helpers = require('../helpers');
  const { knex } = helpers;
  const PASSWORD = 'SrcaDemo-2026';
  const port = Number(process.env.TEST_PORT) || 3399;
  const results = [];

  function check(name, ok, detail = '') {
    results.push(Boolean(ok));
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}: ${name}${detail ? `  (${detail})` : ''}`);
  }

  const sql = async (text, bindings = []) => (await knex.raw(text, bindings)).rows;

  /** An HTTP client that keeps cookies, like one browser. */
  function client(base) {
    const jar = new Map();
    const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    async function send(method, url, { headers = {}, body, form, json, redirect = 'manual' } = {}) {
      const h = { ...headers };
      if (jar.size) h.cookie = cookieHeader();
      let payload = body;
      if (form) { payload = new URLSearchParams(form).toString(); h['content-type'] = 'application/x-www-form-urlencoded'; }
      if (json !== undefined) { payload = JSON.stringify(json); h['content-type'] = 'application/json'; }
      const res = await fetch(base + url, { method, headers: h, body: payload, redirect });
      for (const line of res.headers.getSetCookie ? res.headers.getSetCookie() : []) {
        const [pair] = line.split(';');
        const eq = pair.indexOf('=');
        const value = pair.slice(eq + 1);
        if (value === '' || /expires=Thu, 01 Jan 1970/i.test(line)) jar.delete(pair.slice(0, eq));
        else jar.set(pair.slice(0, eq), value);
      }
      const text = await res.text();
      return { status: res.status, headers: res.headers, location: res.headers.get('location'), text };
    }
    /** The hidden form token on a page, for posting its form. */
    async function token(url) {
      const page = await send('GET', url);
      const m = page.text.match(/name="_csrf" value="([^"]*)"/);
      return m ? m[1] : '';
    }
    return {
      jar,
      send,
      token,
      get: (url, options) => send('GET', url, options),
      post: (url, form, options = {}) => send('POST', url, { form, ...options }),
      /** POST a form with the token taken from `from` (default: the same address). */
      async submit(url, form = {}, from = url) {
        return send('POST', url, { form: { _csrf: await token(from), ...form } });
      },
    };
  }

  /** Signs an http client in through the real forms. `next` as on the sign-in link. */
  async function signIn(c, email, { password = PASSWORD, next = '' } = {}) {
    const first = await c.post('/sign-in', { email, password, next, _csrf: await c.token(`/sign-in${next ? `?next=${encodeURIComponent(next)}` : ''}`) });
    if (first.status !== 302) return first;
    if (!String(first.location).includes('/sign-in/verify')) return first;
    const row = await knex('email_message').where({ email_type: 'mfa_code', to_email: email }).orderBy('id', 'desc').first();
    const code = (row.body.match(/\b\d{6}\b/) || [])[0];
    return c.post('/sign-in/verify', { code, _csrf: await c.token('/sign-in/verify') });
  }

  function run(fn) {
    (async () => {
      const { base, close } = await helpers.startApp(port);
      let browser = null;
      const tools = {
        base,
        knex,
        sql,
        PASSWORD,
        signIn,
        client: () => client(base),
        http: client(base),
        helpers,
        get browser() { return browser; },
        async launch() { if (!browser) browser = await helpers.launch(); return browser; },
      };
      try {
        await fn(tools);
      } catch (err) {
        results.push(false);
        console.log(`ERROR  ${label}: ${err.stack || err.message}`);
      } finally {
        if (browser) await browser.close().catch(() => {});
        await close();
        await knex.destroy();
      }
      const bad = results.filter((ok) => !ok).length;
      console.log(`${results.length - bad} of ${results.length} checks passed.`);
      process.exit(bad ? 1 : 0);
    })();
  }

  return { check, run, sql, knex, PASSWORD, label };
};
