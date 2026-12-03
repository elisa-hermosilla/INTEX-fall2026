// APP-01 (High): an edit must never be lost because the entry uploaded while
// its edit form was open.
//
// Before v0.4 the form saved the edit as if the entry had not uploaded yet,
// said "Entry saved on this phone", and the server (which already had the
// entry) answered "already have it": phone and server kept the old values
// and no change request existed. Now the edit becomes a change request and
// the worker is told so.
//
// Two ways into the same race are tested:
//   1. the entry finishes uploading, then the worker saves the open form;
//   2. the worker saves the form while the upload is still on its way.

const t = require('./lib')(__filename);
const phone = require('./phone');

t.run(async ({ base, launch, helpers, sql }) => {
  const browser = await launch();
  const { context, page } = await phone.open(browser, base, helpers, 'field.demo@example.org');
  page.on('dialog', (d) => d.accept()); // "You already recorded ... Save another?"

  const serverEntry = async (id) => (await sql('select people_served, note, version from field.field_entry where id = ?', [id]))[0];
  const serverRequests = (id) => sql('select r.people_served, r.note, r.reason, s.code as status from field.entry_edit_request r join field.edit_request_status s on s.id = r.status_id where r.entry_id = ?', [id]);

  // ---------------------------------------------------------------- 1. uploaded, then saved
  await context.setOffline(true);
  const first = await phone.record(page, { served: 20, note: 'app-01 first' });
  await phone.go(page, `#/edit/${first}`);
  await page.waitForSelector('h1:has-text("Edit entry")');

  // Signal returns while the form is open: the entry uploads by itself.
  await context.setOffline(false);
  const uploaded = await phone.until(() => serverEntry(first));
  t.check('the entry uploads while its edit form is open', Boolean(uploaded) && uploaded.people_served === 20, JSON.stringify(uploaded));
  await phone.until(async () => (await phone.all(page, 'outbox')).length === 0);

  // v0.6: an edit opens on Review; the numbers are on step 1.
  await page.click('[data-slot="editDetails"]');
  await page.fill('#f-peopleServed', '25');
  await page.fill('#f-note', 'app-01 first, corrected');
  await phone.finish(page);
  await page.waitForSelector('h1:not(:has-text("Edit entry"))', { timeout: 10000 });
  const toast = await phone.until(async () => {
    const text = (await page.textContent('#toast')).trim();
    return text.includes('already uploaded') ? text : null;
  }, 10);
  t.check('the worker is told the changes were sent as a change request', Boolean(toast) && /already uploaded, so your changes were sent as a change request/.test(toast), toast || (await page.textContent('#toast')));
  t.check('the app does not say "Entry saved on this phone"', !/Entry saved on this phone/.test(await page.textContent('#toast')));
  await page.waitForTimeout(5000);
  t.check('that message stays until it is dismissed', await page.isVisible('#toast') && await page.isVisible('#toast-close'));

  const requests = await phone.until(async () => { const rows = await serverRequests(first); return rows.length ? rows : null; });
  t.check('the server has a change request with the edited values', Boolean(requests) && requests.length === 1 && requests[0].people_served === 25 && requests[0].note === 'app-01 first, corrected', JSON.stringify(requests));
  const kept = await serverEntry(first);
  t.check('the uploaded entry itself is unchanged until a reviewer decides', kept.people_served === 20 && kept.note === 'app-01 first', JSON.stringify(kept));
  const local = (await phone.all(page, 'entries')).find((e) => e.id === first);
  t.check('the phone shows the entry as uploaded, with what the server has', local.state === 'sent' && local.peopleServed === 20, JSON.stringify({ state: local.state, served: local.peopleServed }));
  await phone.go(page, `#/entry/${first}`);
  await page.waitForSelector('text=Your change request is waiting for a reviewer', { timeout: 15000 });
  t.check('the entry screen shows the change request', true);
  await page.click('#toast-close');
  t.check('the message can be dismissed', !(await page.isVisible('#toast')));

  // An edit that changes nothing does not invent a change request.
  await context.setOffline(true);
  const second = await phone.record(page, { served: 7, note: 'app-01 second' });
  await phone.go(page, `#/edit/${second}`);
  await page.waitForSelector('h1:has-text("Edit entry")');
  await context.setOffline(false);
  await phone.until(() => serverEntry(second));
  await phone.until(async () => (await phone.all(page, 'outbox')).length === 0);
  await page.click('[data-slot="save"]');
  await phone.until(async () => ((await page.textContent('#toast')).includes('Nothing was changed') ? true : null), 10);
  t.check('saving the form unchanged says nothing was changed', (await page.textContent('#toast')).includes('This entry already uploaded. Nothing was changed.'), await page.textContent('#toast'));
  t.check('and makes no change request', (await serverRequests(second)).length === 0);
  await page.click('#toast-close');

  // ---------------------------------------------------------------- 2. saved while the upload is on its way
  await context.setOffline(true);
  const third = await phone.record(page, { served: 30, note: 'app-01 third' });
  await phone.go(page, `#/edit/${third}`);
  await page.waitForSelector('h1:has-text("Edit entry")');

  // Hold the upload at the door until the form has been saved.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let arrived;
  const reached = new Promise((resolve) => { arrived = resolve; });
  await page.route(`**/app/api/entries/${third}`, async (route) => { arrived(); await held; await route.continue(); });
  await context.setOffline(false);
  await reached;

  await page.click('[data-slot="editDetails"]');
  await page.fill('#f-peopleServed', '35');
  await phone.finish(page);
  await page.waitForSelector('h1:has-text("Hello")', { timeout: 10000 });
  t.check('nothing has reached the server yet', !(await serverEntry(third)));
  release();

  const lateRequests = await phone.until(async () => { const rows = await serverRequests(third); return rows.length ? rows : null; }, 60);
  const lateEntry = await serverEntry(third);
  t.check('saved during the upload: the server keeps the uploaded entry (30)', Boolean(lateEntry) && lateEntry.people_served === 30, JSON.stringify(lateEntry));
  t.check('saved during the upload: the edit (35) arrives as a change request', Boolean(lateRequests) && lateRequests[0].people_served === 35, JSON.stringify(lateRequests));
  const lateToast = await page.textContent('#toast');
  t.check('saved during the upload: the worker is told', /already uploaded, so your changes were sent as a change request/.test(lateToast), lateToast);
  await page.unroute(`**/app/api/entries/${third}`);

  const left = await phone.until(async () => (await phone.all(page, 'outbox')).length === 0, 30);
  t.check('nothing is left waiting on the phone', Boolean(left), JSON.stringify(await phone.all(page, 'outbox')));
});
