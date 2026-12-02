// v0.5: the field app must sync with no Background Sync support.
//
// Safari on an iPhone has no SyncManager, so the service worker is never woken
// by the browser when signal returns. The app must therefore upload (1) when
// the phone comes back online while the app is open (the `online` event) and
// (2) every time the app is opened. This test removes `window.SyncManager` and
// `registration.sync` before any page script runs, then checks both.

const t = require('./lib')(__filename);
const phone = require('./phone');

t.run(async ({ base, launch, helpers, sql }) => {
  const browser = await launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 800 } });
  // Runs before the app's own scripts on every page of this profile: this is a
  // browser that has never heard of Background Sync.
  await context.addInitScript(() => {
    try { delete window.SyncManager; } catch (e) { window.SyncManager = undefined; }
    if (self.ServiceWorkerRegistration) {
      try { delete ServiceWorkerRegistration.prototype.sync; } catch (e) { /* ignore */ }
      Object.defineProperty(ServiceWorkerRegistration.prototype, 'sync', { get() { return undefined; }, configurable: true });
    }
  });
  const page = await context.newPage();
  page.on('dialog', (d) => d.accept()); // "You already recorded ... Save another?"
  page.on('pageerror', (e) => console.log(`[page error] ${e.message}`));

  await phone.signInApp(page, base, helpers, 'field.demo@example.org');
  await page.waitForSelector('h1:has-text("Hello")', { timeout: 20000 });
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForSelector('h1:has-text("Hello")');

  const absent = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return { manager: typeof window.SyncManager, sync: typeof registration.sync };
  });
  t.check('the browser really has no Background Sync', absent.manager === 'undefined' && absent.sync === 'undefined', JSON.stringify(absent));

  const onServer = async (note) => (await sql('select id from field.field_entry where note = ?', [note])).length > 0;

  // ---------------------------------------------------------------- 1. the online event
  await context.setOffline(true);
  await phone.record(page, { served: 11, note: 'v05 online event' });
  await page.waitForTimeout(1500);
  t.check('nothing reaches the server while offline', !(await onServer('v05 online event')));
  await context.setOffline(false);
  const first = await phone.until(() => onServer('v05 online event'), 40);
  t.check('the entry uploads when the phone comes back online, with the app open', Boolean(first));

  // ---------------------------------------------------------------- 2. opening the app
  await context.setOffline(true);
  await phone.record(page, { served: 12, note: 'v05 on open' });
  await page.close();
  // No page is open and no worker can be woken: only opening the app can upload.
  await context.setOffline(false);
  await new Promise((r) => setTimeout(r, 1500));
  t.check('nothing uploads while the app is closed', !(await onServer('v05 on open')));
  const reopened = await context.newPage();
  reopened.on('pageerror', (e) => console.log(`[page error] ${e.message}`));
  await reopened.goto(`${base}/app/`);
  const second = await phone.until(() => onServer('v05 on open'), 40);
  t.check('the entry uploads when the app is opened', Boolean(second));

  await browser.close();
});
