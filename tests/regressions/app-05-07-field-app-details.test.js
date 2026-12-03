// APP-05, APP-06, APP-07 and the field app parts of SEC-02, TXT-02, A11Y-04,
// A11Y-07 and A11Y-09: the smaller field app findings, each checked in a real
// browser at phone size.

const sharp = require('sharp');

const t = require('./lib')(__filename);
const phone = require('./phone');

t.run(async ({ base, launch, helpers, sql }) => {
  const browser = await launch();
  const user = (await sql("select id from core.staff_user where email = 'field.demo@example.org'"))[0];

  // ---------------------------------------------------------------- APP-05: "Ready to work offline"
  const { context, page } = await phone.newPhone(browser);
  page.on('dialog', (d) => d.accept());
  await phone.signInApp(page, base, helpers, 'field.demo@example.org');
  await page.waitForSelector('#screen [data-ready="yes"]', { timeout: 30000 });
  t.check('"Ready to work offline ✓" appears after the first setup', (await page.textContent('#screen [data-ready="yes"]')).includes('Ready to work offline ✓'));
  await page.waitForTimeout(4000); // Home is redrawn several times in these seconds
  t.check('and is still there seconds later (Home is not redrawn over it)', await page.isVisible('#screen [data-ready="yes"]'));
  await phone.go(page, '#/settings');
  await page.waitForSelector('h1:has-text("Settings")');
  t.check('Settings always shows whether the app works offline', (await page.textContent('[data-slot="offlineReady"]')).trim() === 'Ready ✓');
  await phone.go(page, '#/home');
  await page.waitForSelector('h1:has-text("Hello")');
  t.check('the banner is gone after the worker has been elsewhere', !(await page.isVisible('#screen [data-ready]')));

  // ---------------------------------------------------------------- titles, 12-hour time
  const titles = {};
  for (const [hash, heading] of [['#/home', 'Hello'], ['#/entries', 'My entries'], ['#/settings', 'Settings'], ['#/new', 'Record an entry']]) {
    await phone.go(page, hash);
    await page.waitForSelector(`h1:has-text("${heading}")`);
    titles[hash] = await page.title();
  }
  t.check('every screen has its own browser title', new Set(Object.values(titles)).size === 4 && titles['#/entries'] === 'My entries · SR&C field app', JSON.stringify(titles));
  await phone.go(page, '#/home');
  await page.waitForSelector('h1:has-text("Hello")');
  const lastSync = await page.textContent('[data-slot="lastSync"]');
  t.check('times use the 12-hour clock ("Today, 8:22 PM")', /Today, \d{1,2}:\d{2} (AM|PM)/.test(lastSync), lastSync);

  // ---------------------------------------------------------------- /app opens offline
  await page.reload();
  await page.waitForSelector('h1:has-text("Hello")');
  await context.setOffline(true);
  await page.goto(`${base}/app`);
  await page.waitForSelector('h1:has-text("Hello")', { timeout: 15000 });
  t.check('/app (no slash at the end) opens with no connection', true);
  const scopes = await page.evaluate(() => navigator.serviceWorker.getRegistrations().then((all) => all.map((r) => new URL(r.scope).pathname)));
  t.check('one service worker, with the scope /app', scopes.length === 1 && scopes[0] === '/app', JSON.stringify(scopes));

  // ---------------------------------------------------------------- the phone's limits match the server's
  await phone.go(page, '#/new');
  await page.waitForSelector('h1:has-text("Record an entry")');
  const projectId = await page.evaluate(() => self.SRCA.db.lookup('projects').then((p) => p.find((x) => x.assigned).id));
  await page.selectOption('#f-project', String(projectId));
  await page.check('input[name="f-type"][value="people_served"]');
  const line = async () => ((await page.isVisible('[data-slot="formError"]')) ? (await page.textContent('[data-slot="formErrorText"]')).trim() : '');
  // v0.6: each step checks its own fields when Next is tapped, and one problem is said in full.
  await page.fill('#f-peopleServed', '1000001');
  await page.click('[data-slot="next"]');
  t.check("a number over the server's limit is refused on the phone", (await line()).includes('People served cannot be more than 1,000,000.'), await line());
  await page.fill('#f-peopleServed', '5');
  await page.fill('#f-date', '2019-12-31');
  await page.click('[data-slot="next"]');
  t.check('a date before 2020 is refused on the phone', (await line()).includes('The date cannot be before 1 January 2020.'), await line());
  await page.fill('#f-peopleServed', '1000001');
  await page.click('[data-slot="next"]');
  t.check('with two problems the top line points at the red fields', (await line()) === 'Please fix the fields marked in red.', await line());
  t.check('nothing was saved', (await phone.all(page, 'outbox')).length === 0);
  // The shared error pattern.
  t.check('the fields are marked aria-invalid, with a short message each', (await page.getAttribute('#f-peopleServed', 'aria-invalid')) === 'true' && (await page.getAttribute('#f-date', 'aria-invalid')) === 'true' && (await page.getAttribute('#f-note', 'aria-invalid')) === null && (await page.getAttribute('#f-date', 'aria-describedby')) === 'f-date-err');
  t.check('focus is on the first field with a problem and the title starts with "Error:"', await page.evaluate(() => document.activeElement.id === 'f-date') && (await page.title()).startsWith('Error: '), await page.title());
  t.check('required fields say so to screen readers', (await page.getAttribute('#f-peopleServed', 'aria-required')) === 'true' && (await page.getAttribute('#f-project', 'aria-required')) === 'true');
  // Today on the phone's own clock (not UTC, which can already be tomorrow).
  await page.fill('#f-date', await page.evaluate(() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; }));
  t.check('changing a field clears its red state', (await page.getAttribute('#f-date', 'aria-invalid')) === null && (await line()) !== '');
  await page.fill('#f-peopleServed', '1e3');
  await page.click('[data-slot="next"]');
  t.check('"1e3" is not accepted as a number', (await line()).includes('must be a whole number'), await line());
  await page.fill('#f-peopleServed', '5');

  // ---------------------------------------------------------------- SEC-02: at most 10 photos in the form
  const jpeg = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#336699' } }).jpeg().toBuffer();
  await page.setInputFiles('#f-photos', Array.from({ length: 12 }, (_, i) => ({ name: `p${i}.jpg`, mimeType: 'image/jpeg', buffer: jpeg })));
  await phone.until(async () => (await page.locator('.thumb-tile').count()) >= 10, 20);
  await page.waitForTimeout(500);
  t.check('12 chosen photos become 10 in the form', (await page.locator('.thumb-tile').count()) === 10);
  t.check('the worker is told, and "Add photo" goes away', (await page.textContent('#toast')).includes('at most 10 photos') && !(await page.isVisible('[data-slot="photoAdd"]')) && (await page.textContent('[data-slot="photoFull"]')).includes('at most 10 photos'));
  await page.click('#toast-close');
  await page.click('.thumb-tile .thumb-remove >> nth=0');
  t.check('removing one brings "Add photo" back', await page.isVisible('[data-slot="photoAdd"]') && (await page.locator('.thumb-tile').count()) === 9);
  await page.focus('#f-photos');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  const outline = await page.evaluate(() => getComputedStyle(document.querySelector('label[for="f-photos"]')).outlineStyle);
  t.check('"Choose Photos" shows a focus outline for keyboard users', outline === 'solid', outline);
  await page.focus('#f-photo-take');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  const outlineTake = await page.evaluate(() => getComputedStyle(document.querySelector('label[for="f-photo-take"]')).outlineStyle);
  t.check('"Take Photo" shows a focus outline for keyboard users', outlineTake === 'solid', outlineTake);

  // ---------------------------------------------------------------- APP-07: nothing half-saved after a failed save
  // Steps 2 and 3: nobody is in the 9 photos.
  await page.click('[data-slot="next"]');
  await page.click('[data-slot="next"]');
  await page.waitForSelector('[data-slot="count"]');
  for (let i = 0; i < 9; i += 1) {
    await page.check('#ph-none');
    if (i < 8) await page.click('[data-slot="nextPhoto"]');
  }
  await page.click('[data-slot="next"]');
  await page.waitForSelector('[data-slot="save"]:visible');
  await page.evaluate(() => {
    // The phone "runs out of space" at the moment the entry itself is written.
    window.realPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function put(value) {
      if (this.name === 'entries') throw new DOMException('Quota exceeded', 'QuotaExceededError');
      return window.realPut.apply(this, arguments);
    };
  });
  await page.click('[data-slot="save"]');
  await page.waitForSelector('[data-slot="formError"]:has-text("could not save")', { timeout: 10000 });
  await page.evaluate(() => { IDBObjectStore.prototype.put = window.realPut; });
  const orphans = { photos: (await phone.all(page, 'photos')).length, thumbs: (await phone.all(page, 'thumbs')).filter((x) => !x.fromBefore).length, outbox: (await phone.all(page, 'outbox')).length, entries: (await phone.all(page, 'entries')).filter((e) => e.state !== 'sent').length };
  t.check('a save that fails part-way says so and leaves no photo data behind', orphans.photos === 0 && orphans.outbox === 0 && orphans.entries === 0, JSON.stringify(orphans));
  await page.click('[data-slot="save"]');
  await page.waitForSelector('h1:has-text("Hello")', { timeout: 15000 });
  t.check('saving again then works: the entry and its 9 photos are queued', (await phone.all(page, 'outbox')).length === 10 && (await phone.all(page, 'photos')).length === 9);

  // ---------------------------------------------------------------- one shared count, right plurals
  const home = (await page.textContent('#screen [data-slot="waiting"]')).trim();
  const banner = await page.textContent('#screen [data-slot="banners"]');
  const badge = (await page.textContent('#tab-badge')).trim();
  await phone.go(page, '#/settings');
  await page.waitForSelector('h1:has-text("Settings")');
  // A queued language change must not change the count.
  await page.selectOption('#s-language', 'pis');
  await page.waitForSelector('h1:has-text("Seting")');
  t.check('in Pijin the role name is translated', (await page.textContent('[data-slot="role"]')).includes('Wakaman long fil'), await page.textContent('[data-slot="role"]'));
  await page.selectOption('#s-language', 'en');
  await page.waitForSelector('h1:has-text("Settings")');
  const settings = (await page.textContent('#screen [data-slot="waiting"]')).trim();
  const storage = await page.textContent('#screen [data-slot="storage"]');
  await phone.go(page, '#/entries');
  await page.waitForSelector('h1:has-text("My entries")');
  const entriesTitle = await page.textContent('[data-slot="waitingTitle"]');
  t.check('Home, the badge, Settings and My entries show the same waiting count', home === '1' && badge === '1' && settings === '1' && entriesTitle.includes('(1)'), JSON.stringify({ home, badge, settings, entriesTitle }));
  t.check('"1 entry", not "1 entries"', banner.includes('1 entry is saved on this phone') && storage.includes('1 entry, 9 photos waiting'), `${banner.trim()} | ${storage}`);
  await phone.go(page, '#/settings');
  await page.waitForSelector('h1:has-text("Settings")');
  t.check('"N projects" is right for the count too', /· (1 project|\d+ projects)$/.test((await page.textContent('[data-slot="role"]')).trim()), await page.textContent('[data-slot="role"]'));

  // ---------------------------------------------------------------- upload, then a photo after approval (SEC-02)
  await context.setOffline(false);
  await phone.until(async () => (await phone.all(page, 'outbox')).length === 0, 90);
  const uploaded = (await sql("select e.id from field.field_entry e where e.recorded_by = ? order by e.synced_at desc limit 1", [user.id]))[0];
  t.check('the entry and its photos uploaded', (await sql("select count(*)::int n from core.photo where entry_id = ? and upload_status = 'uploaded'", [uploaded.id]))[0].n === 9);
  await sql("update field.field_entry set review_status_id = (select id from field.review_status where code = 'approved'), reviewed_at = now() where id = ?", [uploaded.id]);
  await page.evaluate(async (entryId) => {
    const canvas = document.createElement('canvas');
    canvas.width = 200; canvas.height = 150;
    canvas.getContext('2d').fillRect(0, 0, 200, 150);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    const id = self.SRCA.uuid();
    await self.SRCA.db.put('photos', { id, entryId, blob, people: [], none: true });
    await self.SRCA.db.put('thumbs', { id, entryId, blob });
    await self.SRCA.db.put('outbox', { id, kind: 'photo', entryId, createdAt: new Date().toISOString() });
    await self.SRCA.sync.run();
  }, uploaded.id);
  await phone.go(page, `#/entry/${uploaded.id}`);
  await page.waitForSelector('#screen :text("was added after this entry was approved")', { timeout: 20000 });
  t.check('a photo added after approval: the entry screen says it is waiting for a reviewer', (await page.textContent('#screen')).includes('1 photo was added after this entry was approved. It is waiting for a reviewer before it can be shown.'));
  t.check('the server holds it for review', (await sql('select count(*)::int n from core.photo where entry_id = ? and needs_review', [uploaded.id]))[0].n === 1);

  // ---------------------------------------------------------------- APP-06: what stays on the phone
  const days = (n) => new Date(Date.now() - n * 86400000).toISOString();
  const kept = await page.evaluate(async (stamps) => {
    const make = (id, extra) => self.SRCA.db.put('entries', Object.assign({ id, projectId: 1, entryType: 'visit', entryDate: '2026-10-01', note: id, people: [], photoIds: [], state: 'sent', status: 'pending' }, extra));
    await make('old-recorded-new-upload', { recordedAt: stamps.d40, syncedAt: stamps.d0 });
    await make('old-upload-undecided', { recordedAt: stamps.d40, syncedAt: stamps.d40 });
    await make('old-upload-result-unseen', { recordedAt: stamps.d40, syncedAt: stamps.d40, status: 'approved' });
    await make('old-upload-result-seen', { recordedAt: stamps.d40, syncedAt: stamps.d40, status: 'rejected', seenStatus: 'rejected' });
    await make('very-old-upload', { recordedAt: stamps.d100, syncedAt: stamps.d100, status: 'approved' });
    await make('old-not-uploaded', { recordedAt: stamps.d100, state: 'saved', status: null });
    await self.SRCA.sync.prune();
    const left = (await self.SRCA.db.all('entries')).map((e) => e.id);
    for (const id of ['old-recorded-new-upload', 'old-upload-undecided', 'old-upload-result-unseen', 'old-not-uploaded']) await self.SRCA.db.del('entries', id);
    return left;
  }, { d0: days(0), d40: days(40), d100: days(100) });
  t.check('an entry recorded 40 days ago that uploaded today stays on the phone', kept.includes('old-recorded-new-upload'));
  t.check('an entry stays past 30 days until its review result has been seen', kept.includes('old-upload-undecided') && kept.includes('old-upload-result-unseen'));
  t.check('once the result was seen (and 30 days passed since upload) it goes; after 90 days it goes anyway', !kept.includes('old-upload-result-seen') && !kept.includes('very-old-upload'));
  t.check('an entry that has not uploaded is never removed, however old', kept.includes('old-not-uploaded'));

  // The server keeps sending an old entry while the worker still needs its result.
  const two = await sql('select id from field.field_entry where recorded_by = ? and id <> ? order by synced_at desc limit 2', [user.id, uploaded.id]);
  await sql("update field.field_entry set synced_at = now() - interval '40 days', reviewed_at = null, review_status_id = (select id from field.review_status where code = 'pending') where id = ?", [two[0].id]);
  await sql("update field.field_entry set synced_at = now() - interval '40 days', reviewed_at = now() - interval '35 days', review_status_id = (select id from field.review_status where code = 'approved') where id = ?", [two[1].id]);
  const boot = await page.evaluate(() => fetch('/app/api/bootstrap', { headers: { 'X-Requested-With': 'srca-app' } }).then((r) => r.json()));
  t.check('the server still sends an entry uploaded 40 days ago that waits for review, but not one decided 35 days ago',
    boot.entries.some((e) => e.id === two[0].id) && !boot.entries.some((e) => e.id === two[1].id));
  await page.evaluate(() => self.SRCA.sync.run());
  await phone.go(page, `#/entry/${uploaded.id}`);
  await page.waitForSelector('#screen .pill:has-text("Approved")', { timeout: 15000 });
  const seen = await phone.until(async () => (await phone.all(page, 'entries')).find((e) => e.id === uploaded.id).seenStatus === 'approved', 5);
  t.check('opening an approved entry records that its result was seen', Boolean(seen));

  // ---------------------------------------------------------------- a queued language change does not block sign-out
  await page.route('**/app/api/settings', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"server_error"}' }));
  await phone.go(page, '#/settings');
  await page.waitForSelector('h1:has-text("Settings")');
  await page.selectOption('#s-language', 'pis');
  await page.waitForSelector('h1:has-text("Seting")');
  await page.selectOption('#s-language', 'en');
  await page.waitForSelector('h1:has-text("Settings")');
  await page.waitForTimeout(1500);
  const queued = await phone.all(page, 'outbox');
  t.check('a language change that could not be sent is the only thing queued', queued.length === 1 && queued[0].kind === 'settings', JSON.stringify(queued));
  await page.click('[data-slot="signOut"]');
  await page.waitForSelector('h1:has-text("Sign in to start")', { timeout: 15000 });
  t.check('it does not block sign-out', (await phone.setting(page, 'user')) === undefined && (await phone.all(page, 'entries')).length === 0);
});
