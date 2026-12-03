// Acceptance test: switching between the field app and the admin site (v0.4).
//
//   A person who holds an admin-site role and Field staff signs in through
//   the field app, then taps "Return to Admin Site". Before v0.4 the browser showed
//   "redirected you too many times". Now the sign-in page appears once, with
//   their email filled in; after signing in they land on the admin site, and
//   the Field app item in the sidebar opens the app with no second sign-in.
//   An entry still waiting on the phone must survive all of this.
//   A field-only account opening /admin gets "Not allowed", not a sign-in page.
//
// Usage: node tests/switch-apps.test.js   (npm run test:switch)

const { startApp, launch, signIn, knex } = require('./helpers');
const phoneSteps = require('./regressions/phone');

const PASSWORD = 'SrcaDemo-2026';
const ADMIN = 'admin.demo@example.org';
const MARK = `[switch test ${Date.now()}]`;

const results = [];
function check(name, ok, detail = '') {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

const at = (page) => new URL(page.url()).pathname;
const outbox = (page) => page.evaluate(() => self.SRCA.db.count('outbox'));

async function main() {
  const { base, close } = await startApp(3112);
  const browser = await launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 800 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log(`[page error] ${e.message}`));
  page.on('dialog', (d) => d.accept());

  // Count every redirect the browser follows for a page load. A loop shows up
  // as a failed navigation (ERR_TOO_MANY_REDIRECTS) or as a large number here.
  let redirects = 0;
  page.on('response', (r) => { if (r.status() >= 300 && r.status() < 400 && r.request().isNavigationRequest()) redirects += 1; });

  try {
    // --- Sign in through the field app.
    await signIn(page, base, ADMIN, PASSWORD, '/app/');
    await page.waitForSelector('h1:has-text("Hello")', { timeout: 20000 });
    check('Dual-role account signs in through the field app', at(page) === '/app/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForSelector('h1:has-text("Hello")');

    // --- Leave one entry waiting on the phone (its upload is held back).
    await page.route('**/app/api/entries/**', (route) => route.abort());
    const projectId = await page.evaluate(() => self.SRCA.db.lookup('projects').then((p) => p[0].id));
    await page.evaluate(() => { location.hash = '#/new'; });
    await page.waitForSelector('h1:has-text("Record an entry")');
    await page.selectOption('#f-project', String(projectId));
    await page.check('input[name="f-type"][value="visit"]');
    await page.fill('#f-note', `${MARK} waiting entry`);
    await phoneSteps.finish(page); // v0.6: Next, Next, Save Entry
    await page.waitForSelector('h1:has-text("Hello")', { timeout: 10000 });
    const waitingBefore = await outbox(page);
    check('An entry is waiting on the phone', waitingBefore >= 1, `${waitingBefore} in the outbox`);

    // --- Tap "Return to Admin Site".
    redirects = 0;
    let loopError = null;
    await Promise.all([
      page.waitForNavigation({ timeout: 15000 }).catch((e) => { loopError = e.message; }),
      page.click('[data-slot="adminSite"]'),
    ]);
    check('No redirect loop', !loopError && redirects <= 3, loopError ? loopError.split('\n')[0] : `${redirects} redirects`);
    check('The sign-in page appears', at(page) === '/sign-in', at(page));
    check('It says why', (await page.textContent('main')).includes('Sign in again to open the admin site.'));
    check('The email is already filled in', (await page.inputValue('#email')) === ADMIN);

    // --- Sign in again: password, and the emailed code unless the device is trusted.
    await page.fill('#password', PASSWORD);
    await Promise.all([page.waitForNavigation(), page.click('button[type=submit]')]);
    if (at(page) === '/sign-in/verify') {
      const row = await knex('email_message').where({ email_type: 'mfa_code', to_email: ADMIN }).orderBy('id', 'desc').first();
      await page.fill('#code', row.body.match(/\b\d{6}\b/)[0]);
      await Promise.all([page.waitForNavigation(), page.click('button[type=submit]')]);
    }
    check('After signing in they land on the admin site', at(page) === '/admin', at(page));
    check('The dashboard really opens (an admin session now)', (await page.textContent('h1')).includes('Dashboard'));

    // --- Back to the field app from the sidebar: no second sign-in.
    // The sidebar is behind the Menu toggle at phone width; use the link itself.
    redirects = 0;
    await page.goto(base + (await page.getAttribute('.sidebar a[href="/app/"]', 'href')));
    await page.waitForSelector('h1:has-text("Hello")', { timeout: 20000 });
    check('The Field app item opens the app without signing in again', at(page) === '/app/' && redirects === 0, `${at(page)}, ${redirects} redirects`);

    // --- The waiting entry survived, and uploads once the block is lifted.
    check('The entry is still waiting on the phone', (await outbox(page)) >= waitingBefore, `${await outbox(page)} in the outbox`);
    await page.unroute('**/app/api/entries/**');
    await page.evaluate(() => self.SRCA.sync.run());
    let left = 1;
    for (let i = 0; i < 30 && left > 0; i += 1) { await page.waitForTimeout(500); left = await outbox(page); }
    const saved = await knex('field_entry as e').join('staff_user as u', 'u.id', 'e.recorded_by').where('e.note', 'like', `${MARK}%`).select('u.email');
    check('It uploads afterwards under the same person', left === 0 && saved.length === 1 && saved[0].email === ADMIN, `${left} left, ${saved.length} saved`);

    // --- A field-only account at /admin: "Not allowed", not the sign-in page.
    const fieldPage = await (await browser.newContext({ viewport: { width: 390, height: 800 } })).newPage();
    await signIn(fieldPage, base, 'field.demo@example.org', PASSWORD, '/app/');
    const res = await fieldPage.goto(`${base}/admin`);
    check('A field-only account at /admin gets "Not allowed"', res.status() === 403 && (await fieldPage.textContent('main')).includes('You do not have access'), `${res.status()} at ${at(fieldPage)}`);
    const viaSignIn = await fieldPage.goto(`${base}/sign-in?next=%2Fadmin`);
    check('...also when they come through /sign-in?next=/admin', viaSignIn.status() === 403 && at(fieldPage) === '/admin', `${viaSignIn.status()} at ${at(fieldPage)}`);
  } finally {
    if (!process.argv.includes('--keep')) await knex('field_entry').where('note', 'like', `${MARK}%`).del();
    await browser.close();
    await close();
    await knex.destroy();
  }

  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed.`);
  if (failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
