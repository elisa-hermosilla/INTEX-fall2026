// Shared steps for the regression tests that drive the field app in a real
// browser at phone size (app-01, app-02, app-03-04, sec-11). Not a test
// itself: run.js only picks up files named *.test.js.
//
//   const phone = require('./phone');
//   const { context, page } = await phone.open(browser, base, helpers, 'field.demo@example.org');

const PASSWORD = 'SrcaDemo-2026';

/** A new phone-sized browser profile. Background Sync is switched off so the test decides when uploads happen. */
async function newPhone(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 800 } });
  // With Background Sync on, the service worker may upload in parallel with
  // the page, where the test cannot watch or delay the request.
  await context.addInitScript(() => {
    if (self.ServiceWorkerRegistration) Object.defineProperty(ServiceWorkerRegistration.prototype, 'sync', { get() { return undefined; } });
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log(`[page error] ${e.message}`));
  return { context, page };
}

/** Signs in to the field app and waits until it is set up and controlled by its service worker. */
async function signInApp(page, base, helpers, email) {
  await helpers.signIn(page, base, email, PASSWORD, '/app/');
  await page.waitForSelector('#screen h1', { timeout: 20000 });
}

async function open(browser, base, helpers, email) {
  const phone = await newPhone(browser);
  await signInApp(phone.page, base, helpers, email);
  await phone.page.waitForSelector('h1:has-text("Hello")', { timeout: 20000 });
  await phone.page.evaluate(() => navigator.serviceWorker.ready);
  await phone.page.reload();
  await phone.page.waitForSelector('h1:has-text("Hello")');
  return phone;
}

const all = (page, store) => page.evaluate((s) => self.SRCA.db.all(s), store);
const setting = (page, key) => page.evaluate((k) => self.SRCA.db.setting(k), key);
const go = (page, hash) => page.evaluate((h) => { location.hash = h; }, hash);

/** Fills in and saves a "People served" entry. Returns its id (read from the phone). */
async function record(page, { served = 20, note = 'regression entry', project = null } = {}) {
  // Let a redraw that is already scheduled (after going offline, or a sync) finish first.
  await page.waitForTimeout(400);
  await go(page, '#/new');
  await page.waitForSelector('h1:has-text("Record an entry")');
  const projectId = project || (await page.evaluate(() => self.SRCA.db.lookup('projects').then((p) => p.find((x) => x.assigned).id)));
  await page.selectOption('#f-project', String(projectId));
  await page.check('input[name="f-type"][value="people_served"]');
  await page.fill('#f-peopleServed', String(served));
  await page.fill('#f-note', note);
  await page.click('[data-slot="save"]');
  await page.waitForSelector('h1:has-text("Hello")', { timeout: 10000 });
  const entries = await all(page, 'entries');
  return entries.find((e) => e.note === note).id;
}

/** Polls until `fn` returns something truthy, or gives up after `seconds`. */
async function until(fn, seconds = 30) {
  for (let i = 0; i < seconds * 4; i += 1) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

module.exports = { PASSWORD, newPhone, signInApp, open, all, setting, go, record, until };
