// Acceptance test: field app sync (team decision "Field app sync").
//
//   A staff member records 10 entries with photos in airplane mode,
//   reconnects, and sees all of them in the admin site with nothing lost
//   or duplicated.
//
// Runs the real app in real Chrome with Chrome's offline mode.
// Usage: node tests/field-sync.test.js [--keep]
//   --keep leaves the 10 test entries in the database (they are removed by default).

const sharp = require('sharp');
const { startApp, launch, signIn, knex } = require('./helpers');
const phone = require('./regressions/phone');

const EMAIL = 'field.demo@example.org';
const PASSWORD = 'SrcaDemo-2026';
const COUNT = 10;
const MARK = `[sync test ${Date.now()}]`;

const results = [];
function check(name, ok, detail = '') {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

// A real camera-sized JPEG, so phone-side compression is exercised too.
function cameraPhoto(n) {
  return sharp({ create: { width: 3000, height: 2250, channels: 3, background: { r: 20 + n * 20, g: 120, b: 140 } } })
    .jpeg({ quality: 92 })
    .toBuffer();
}

const outbox = (page) => page.evaluate(() => self.SRCA.db.count('outbox'));

async function main() {
  const { base, close } = await startApp(3110);
  const browser = await launch();
  const context = await browser.newContext({
    viewport: { width: 390, height: 800 },
    geolocation: { latitude: -9.4456, longitude: 159.9729 },
    permissions: ['geolocation'],
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log(`[page error] ${e.message}`));
  page.on('dialog', (d) => d.accept()); // "You already recorded ... Save another?"

  try {
    const user = await knex('staff_user').where({ email: EMAIL }).first('id');

    // --- First setup, online: sign in, MFA, download lookups.
    await signIn(page, base, EMAIL, PASSWORD, '/app/');
    await page.waitForSelector('h1:has-text("Hello")', { timeout: 20000 });
    check('Signs in online and reaches the app home screen', true);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForSelector('h1:has-text("Hello")');
    const controlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
    check('Service worker is installed and controls the app', controlled);

    // --- Airplane mode.
    await context.setOffline(true);
    await page.reload();
    await page.waitForSelector('h1:has-text("Hello")', { timeout: 15000 });
    check('App opens with no connection', true);
    check('Shows the Offline status', (await page.textContent('#net-pill')).trim() === 'Offline');

    // OKR key result 1: every screen works offline.
    for (const [hash, heading] of [['#/entries', 'My entries'], ['#/settings', 'Settings'], ['#/new', 'Record an entry'], ['#/home', 'Hello']]) {
      await page.evaluate((h) => { location.hash = h; }, hash);
      await page.waitForSelector(`h1:has-text("${heading}")`, { timeout: 5000 });
    }
    check('Home, Record, My entries and Settings all open offline', true);

    // --- Record 10 entries, each with a photo, some with people and consent.
    const projectId = await page.evaluate(() => self.SRCA.db.lookup('projects').then((p) => p.find((x) => x.assigned).id));
    for (let n = 1; n <= COUNT; n += 1) {
      await page.evaluate(() => { location.hash = '#/new'; });
      await page.waitForSelector('h1:has-text("Record an entry")');
      await page.selectOption('#f-project', String(projectId));
      await page.check('input[name="f-type"][value="people_served"]');
      await page.fill('#f-peopleServed', String(10 + n));
      await page.fill('#f-note', `${MARK} entry ${n}`);
      await page.setInputFiles('#f-photos', { name: `photo-${n}.jpg`, mimeType: 'image/jpeg', buffer: await cameraPhoto(n) });
      await page.waitForSelector('.thumb-tile');
      // v0.6: four steps. Step 2 adds the person, step 3 says who is in the photo, step 4 saves.
      await page.click('[data-slot="next"]');
      if (n % 3 === 0) await phone.addPerson(page, { name: `Test Person ${n}`, agreed: true });
      await page.click('[data-slot="next"]');
      if (n % 3 === 0) await page.click('[data-slot="suggest"] button');
      else await page.check('#ph-none');
      await phone.finish(page);
      await page.waitForSelector('h1:has-text("Hello")', { timeout: 10000 });
    }
    check(`Recorded ${COUNT} entries with photos while offline`, true);
    check('All entries and photos are queued on the phone', (await outbox(page)) === COUNT * 2, `${await outbox(page)} items in the outbox`);
    check('Home shows them as waiting to upload', (await page.textContent('[data-slot="waiting"]')).trim() === String(COUNT));

    const photoSizes = await page.evaluate(() => self.SRCA.db.all('photos').then((rows) => rows.map((r) => r.blob.size)));
    check('Photos were made smaller on the phone', Math.max(...photoSizes) < 600 * 1024, `largest is ${Math.round(Math.max(...photoSizes) / 1024)} KB`);

    const before = await knex('field_entry').where('note', 'like', `${MARK}%`).count('* as n').first();
    check('Nothing reached the server while offline', Number(before.n) === 0);

    // --- Reconnect: uploads start by themselves.
    await context.setOffline(false);
    // Poll the phone's outbox until every item has been confirmed by the server.
    let left = COUNT * 2;
    for (let waited = 0; waited < 180 && left > 0; waited += 1) {
      await page.waitForTimeout(1000);
      left = await outbox(page);
    }
    check('Outbox empties after reconnecting', left === 0, `${left} items left`);

    const entries = await knex('field_entry as e').join('review_status as rs', 'rs.id', 'e.review_status_id').where('e.note', 'like', `${MARK}%`).select('e.id', 'e.recorded_by', 'e.latitude', 'e.expected_photos', 'rs.code as status');
    check(`All ${COUNT} entries are in the database`, entries.length === COUNT, `${entries.length} found`);
    check('Recorded under the signed-in worker', entries.every((e) => e.recorded_by === user.id));
    check('They wait for review (Pending)', entries.every((e) => e.status === 'pending'));
    check('GPS location was captured', entries.every((e) => e.latitude !== null));

    const ids = entries.map((e) => e.id);
    const photos = await knex('photo').whereIn('entry_id', ids).where({ upload_status: 'uploaded' }).select('id', 'entry_id', 'width', 'size_bytes');
    check(`All ${COUNT} photos arrived`, photos.length === COUNT, `${photos.length} found`);
    check('Each entry has its photo', new Set(photos.map((p) => p.entry_id)).size === COUNT);
    const people = await knex('entry_person').whereIn('entry_id', ids).select('id', 'consent_given_at');
    const links = await knex('photo_person').whereIn('photo_id', photos.map((p) => p.id)).count('* as n').first();
    check('People, consent and who is in each photo were saved', people.length === 3 && people.every((p) => p.consent_given_at) && Number(links.n) === 3, `${people.length} people, ${links.n} photo links`);

    // --- Nothing duplicated, even if the phone sends everything again.
    const repeat = await page.evaluate(async (entryIds) => {
      const all = await self.SRCA.db.all('entries');
      const mine = all.filter((e) => entryIds.includes(e.id));
      const statuses = [];
      for (const e of mine) {
        const res = await fetch(`/app/api/entries/${e.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'srca-app' },
          body: JSON.stringify({ project_id: e.projectId, entry_type: e.entryType, entry_date: e.entryDate, people_served: e.peopleServed, note: e.note, recorded_at: e.recordedAt }),
        });
        statuses.push(res.status);
      }
      return statuses;
    }, ids);
    const after = await knex('field_entry').where('note', 'like', `${MARK}%`).count('* as n').first();
    check('Sending the same entries again creates no duplicates', repeat.every((s) => s === 200) && Number(after.n) === COUNT, `${after.n} entries after the repeat`);

    const leftover = await page.evaluate(() => self.SRCA.db.count('photos'));
    check('Full-size photos were removed from the phone after upload', leftover === 0);
    const thumbs = await page.evaluate(() => self.SRCA.db.all('thumbs').then((rows) => rows.map((r) => r.blob.size)));
    check('Small thumbnails were kept for My entries', thumbs.length >= COUNT && Math.max(...thumbs) < 30 * 1024, `largest is ${Math.round(Math.max(...thumbs) / 1024)} KB`);

    // --- The reviewer sees them in the admin site.
    const admin = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    await signIn(admin, base, 'editor.demo@example.org', PASSWORD);
    await admin.goto(`${base}/admin/entries?status=pending&q=${encodeURIComponent(MARK)}`);
    const shown = await admin.locator('[data-entry-id]').count();
    check(`The admin review queue lists all ${COUNT} entries`, shown === COUNT, `${shown} listed`);

    if (!process.argv.includes('--keep')) {
      await knex('field_entry').whereIn('id', ids).del(); // photos and people go with them
    }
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
