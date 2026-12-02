// Check: where each kind of account lands after sign-in, and who may use the
// field app (v0.3, Phase 4).
//
//   - Anyone with an admin-site role (Admin, Editor, Viewer) lands on /admin,
//     even when the sign-in link carried next=/app/.
//   - Field staff alone land on /app/ and cannot open the admin site.
//   - The field app and its API are only for people who hold the Field staff
//     role. Someone who holds both kinds of role may open the field app.
//
// Uses the demo accounts as seeded (the admin demo account holds Admin and
// Field staff). Changes nothing.
//
// Usage: node tests/roles.test.js

const { startApp, launch, signIn, knex } = require('./helpers');

const PASSWORD = 'SrcaDemo-2026';

const results = [];
function check(name, ok, detail = '') {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

async function main() {
  const { base, close } = await startApp(3114);
  const browser = await launch();
  const fresh = async () => (await browser.newContext()).newPage();
  const at = (page) => new URL(page.url()).pathname;
  // The field app's API only answers requests that carry its own header.
  const api = (page) => page.evaluate(() => fetch('/app/api/bootstrap', { headers: { 'X-Requested-With': 'srca-app' } }).then((r) => r.status));

  try {
    // --- Admin-site roles land on /admin, whatever "next" says.
    let page = await fresh();
    await signIn(page, base, 'editor.demo@example.org', PASSWORD, '/app/');
    check('Editor with next=/app/ lands on the admin site', at(page) === '/admin', at(page));
    check('Editor is refused by the field app API', (await api(page)) === 403);
    await page.goto(`${base}/app/`);
    check('Editor opening /app/ is sent back to the admin site', at(page) === '/admin', at(page));
    check('Editor sees no Field app item in the sidebar', (await page.locator('.sidebar a[href="/app/"]').count()) === 0);

    page = await fresh();
    await signIn(page, base, 'viewer.demo@example.org', PASSWORD);
    check('Viewer lands on the admin site', at(page) === '/admin', at(page));
    check('Viewer is refused by the field app API', (await api(page)) === 403);

    // --- Field staff alone.
    page = await fresh();
    await signIn(page, base, 'field.demo@example.org', PASSWORD);
    check('Field staff land on the field app', at(page) === '/app/', at(page));
    check('Field staff may use the field app API', (await api(page)) === 200);
    const adminTry = await page.goto(`${base}/admin`);
    check('Field staff cannot open the admin site', adminTry.status() === 403, String(adminTry.status()));

    // --- Both kinds of role.
    page = await fresh();
    await signIn(page, base, 'admin.demo@example.org', PASSWORD);
    check('Admin who is also Field staff lands on the admin site by default', at(page) === '/admin', at(page));
    check('...and sees the Field app item in the sidebar', (await page.locator('.sidebar a[href="/app/"]').count()) === 1);
    check('...and may use the field app API', (await api(page)) === 200);

    page = await fresh();
    await signIn(page, base, 'admin.demo@example.org', PASSWORD, '/app/');
    check('...and lands on the field app when they opened its sign-in link', at(page) === '/app/', at(page));
  } finally {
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
