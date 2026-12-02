// Shared helpers for the Playwright acceptance scripts in this folder.
// They start the real Express app on a spare port and drive real Chrome.

const { chromium } = require('playwright');
const app = require('../src/app');
const knex = require('../src/db/knex');

// TEST_PORT_OFFSET moves every test's port by the same amount, so several
// copies of the project (git worktrees) can run their tests at the same time
// on one computer without fighting over a port.
const PORT_OFFSET = Number(process.env.TEST_PORT_OFFSET) || 0;

/** Starts the app on the given port (plus TEST_PORT_OFFSET) and resolves with { base, close }. */
function startApp(requested = 3100) {
  const port = requested + PORT_OFFSET;
  return new Promise((resolve, reject) => {
    const server = app.listen(port, () => {
      resolve({
        base: `http://localhost:${port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
    // A port already in use must fail loudly, not hang the test.
    server.on('error', reject);
  });
}

/** Launches the installed Chrome (no browser download needed). */
function launch(options = {}) {
  return chromium.launch({ channel: 'chrome', headless: true, ...options });
}

/**
 * Signs in through the real form. In EMAIL_MODE=dev the 6-digit code is
 * saved to crm.email_message, so the test reads it from there.
 */
async function signIn(page, base, email, password, next = '') {
  await page.goto(`${base}/sign-in${next ? `?next=${encodeURIComponent(next)}` : ''}`);
  await page.fill('#email', email);
  await page.fill('#password', password);
  await Promise.all([page.waitForNavigation(), page.click('button[type=submit]')]);
  if (page.url().includes('/sign-in/verify')) {
    const row = await knex('email_message').where({ email_type: 'mfa_code', to_email: email }).orderBy('id', 'desc').first();
    const code = row.body.match(/\d{6}/)[0];
    await page.fill('#code', code);
    await Promise.all([page.waitForNavigation(), page.click('button[type=submit]')]);
  }
}

module.exports = { startApp, launch, signIn, knex };
