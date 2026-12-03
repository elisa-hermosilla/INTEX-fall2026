// v0.6 field app: a new entry (or an edit) is four short steps, an unfinished
// entry is kept as a draft, the date always starts on today, and the date box
// does not run past the right margin on a 360 px phone.
//
// Steps: 1 details and photos, 2 people and consent, 3 who is in each photo
// (skipped with no photos), 4 review. Addresses #/new/1 ... #/new/4 and
// #/edit/<id>/<step>.

const sharp = require('sharp');
const t = require('./lib')(__filename);
const phone = require('./phone');

const PHONE = { width: 360, height: 740 };
const A = 'field.demo@example.org';

t.run(async ({ base, launch, helpers, sql }) => {
  const browser = await launch();
  const jpeg = (color) => sharp({ create: { width: 400, height: 300, channels: 3, background: color } }).jpeg().toBuffer();
  const { context, page } = await phone.open(browser, base, helpers, A, PHONE);
  const seen = [];
  page.on('dialog', (d) => { seen.push(d.message()); d.accept(); });

  const hash = () => page.evaluate(() => location.hash);
  const today = () => page.evaluate(() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; });
  const drafts = () => phone.all(page, 'drafts');
  const stepText = async () => (await page.textContent('#screen h1 .step-line')).trim();
  const topLine = async () => ((await page.isVisible('[data-slot="formError"]')) ? (await page.textContent('[data-slot="formErrorText"]')).trim() : '');
  const user = await phone.setting(page, 'user');
  const projectId = await page.evaluate(() => self.SRCA.db.lookup('projects').then((p) => p.find((x) => x.assigned).id));
  const waitStep = (n) => page.waitForFunction((x) => location.hash.endsWith('/' + x), n);
  // Cancel the entry on screen (the confirm is accepted above), so the next check starts clean.
  async function discard() {
    await page.click('[data-slot="cancel"]');
    await page.waitForSelector('h1:has-text("Hello")');
  }

  // ---------------------------------------------------------------- 1. step 1 and its errors
  await phone.go(page, '#/new');
  await page.waitForSelector('h1:has-text("Record an entry")');
  t.check('"#/new" alone opens step 1 at #/new/1', (await hash()) === '#/new/1', await hash());
  t.check('the step line reads "Step 1 of 4: Details and photos"', (await stepText()) === 'Step 1 of 4: Details and photos', await stepText());
  t.check('step 1 has Next but no Back', (await page.isVisible('[data-slot="next"]')) && !(await page.isVisible('[data-slot="prev"]')));
  t.check('the date starts on today', (await page.inputValue('#f-date')) === (await today()), await page.inputValue('#f-date'));

  await page.selectOption('#f-project', '');
  await page.click('[data-slot="next"]');
  t.check('Next with nothing filled in stays on step 1', (await hash()) === '#/new/1');
  t.check('the top line says to fill out all required fields', (await topLine()) === 'Please fill out all required fields.', await topLine());
  t.check('the top line is an alert', (await page.getAttribute('[data-slot="formError"]', 'role')) === 'alert');
  t.check('the project field is red, aria-invalid, with a short message tied to it', (await page.getAttribute('#f-project', 'aria-invalid')) === 'true' && (await page.getAttribute('#f-project', 'aria-describedby')) === 'f-project-err' && (await page.textContent('#f-project-err')).trim() === 'Required');
  t.check('focus moves to the first field with a problem', await page.evaluate(() => document.activeElement.id === 'f-project'));
  await page.selectOption('#f-project', String(projectId));
  t.check('a field\'s red state clears as soon as it changes', (await page.getAttribute('#f-project', 'aria-invalid')) === null && (await page.locator('#f-project-err').count()) === 0);
  t.check('the top line stays while problems are left', (await topLine()) !== '');
  await page.check('input[name="f-type"][value="visit"]');
  await page.fill('#f-note', 'steps test');
  t.check('the top line goes when no problems are left', (await topLine()) === '');
  await page.fill('#f-note', '');
  await page.click('[data-slot="next"]');
  t.check('exactly one problem is named in a few words', (await topLine()) === 'A visit needs a short note.', await topLine());
  await page.fill('#f-note', 'steps test');

  // ---------------------------------------------------------------- 2. steps, Back, Next, no photos
  await page.click('[data-slot="next"]');
  await waitStep(2);
  t.check('Next opens step 2 (People)', (await hash()) === '#/new/2' && (await stepText()) === 'Step 2 of 4: People', await stepText());
  await page.click('[data-slot="next"]');
  await waitStep(4);
  t.check('with no photos, Next on step 2 skips step 3 and opens Review', (await hash()) === '#/new/4' && (await stepText()) === 'Step 4 of 4: Review');
  t.check('Review has Save Entry in place of Next', (await page.isVisible('[data-slot="save"]')) && !(await page.isVisible('[data-slot="next"]')));
  await page.click('[data-slot="prev"]');
  await waitStep(2);
  t.check('Back from Review (no photos) goes to step 2', (await hash()) === '#/new/2');
  // A fresh walk with Next only: the phone's back button retraces it.
  await phone.go(page, '#/new/1');
  await waitStep(1);
  await page.click('[data-slot="next"]');
  await waitStep(2);
  await page.click('[data-slot="next"]');
  await waitStep(4);
  await page.goBack();
  await waitStep(2);
  await page.goBack();
  await waitStep(1);
  t.check('the phone\'s back button walks 4, 2, 1', (await hash()) === '#/new/1', await hash());
  await phone.go(page, '#/new/3');
  await waitStep(4);
  t.check('step 3 cannot be opened with no photos', (await hash()) === '#/new/4');

  // ---------------------------------------------------------------- 3. photos, people, who is in each photo
  await phone.go(page, '#/new/1');
  await page.setInputFiles('#f-photos', [{ name: 'a.jpg', mimeType: 'image/jpeg', buffer: await jpeg('#336699') }, { name: 'b.jpg', mimeType: 'image/jpeg', buffer: await jpeg('#996633') }]);
  await phone.until(async () => (await page.locator('.thumb-tile').count()) === 2, 20);
  t.check('two photos show as thumbnails on step 1', (await page.locator('.thumb-tile').count()) === 2);
  await page.click('[data-slot="next"]');
  await waitStep(2);

  await page.click('[data-slot="addPerson"]');
  await page.waitForSelector('dialog[open] #pd-name');
  t.check('"Agreed" starts off for a new person', !(await page.isChecked('#pd-agreed')));
  t.check('the guardian box is hidden until "Child" is on', !(await page.isVisible('#pd-guardian')));
  await page.click('dialog[open] button[type="submit"]');
  t.check('the pop-up asks for a name, with the short style', (await page.textContent('dialog[open] [data-slot="formErrorText"]')).includes('Enter a name') && (await page.getAttribute('#pd-name', 'aria-invalid')) === 'true');
  await page.fill('#pd-name', 'Mary');
  await page.check('#pd-child');
  await page.click('dialog[open] button[type="submit"]');
  t.check('a child needs a guardian name', (await page.getAttribute('#pd-guardian', 'aria-invalid')) === 'true' && (await page.textContent('#pd-guardian-err')).trim() === 'Required');
  await page.fill('#pd-guardian', 'Anna');
  await page.click('dialog[open] button[type="submit"]');
  await phone.until(async () => (await page.locator('dialog[open]').count()) === 0, 5);
  await page.click('[data-slot="addPerson"]');
  await page.fill('#pd-name', 'Tom');
  await page.check('#pd-agreed');
  await page.click('dialog[open] button[type="submit"]');
  await phone.until(async () => (await page.locator('.person-row').count()) === 2, 5);
  const rows = await page.locator('.person-row').count();
  const mary = await page.locator('.person-row').nth(0);
  t.check('the list has one row per person, with a "Child" tag', rows === 2 && (await mary.textContent()).includes('Mary') && (await mary.textContent()).includes('Child'));
  t.check('Mary (agreed off) shows as said no, Tom as agreed', /said no/.test(await mary.locator('.consent-toggle').getAttribute('aria-label')) && /agreed/.test(await page.locator('.person-row').nth(1).locator('.consent-toggle').getAttribute('aria-label')));
  const box = await page.locator('.consent-toggle').first().boundingBox();
  t.check('the check/X buttons are at least 44 px', box.width >= 44 && box.height >= 44, JSON.stringify(box));
  await page.click('.consent-toggle >> nth=0');
  await page.click('.consent-toggle >> nth=0');
  t.check('tapping the check or X changes it (and back)', /said no/.test(await page.locator('.consent-toggle').first().getAttribute('aria-label')));
  const consentTime = await page.evaluate(() => self.SRCA.db.all('drafts').then((d) => d[0].people.map((p) => p.consentAt)));
  t.check('the draft records consentAt only for the person who agreed', consentTime[0] === null && typeof consentTime[1] === 'string', JSON.stringify(consentTime));
  t.check('the "Reading to a guardian" switch swaps the statement', await (async () => {
    const adult = await page.textContent('[data-slot="statement"]');
    await page.check('[data-slot="reading"]');
    const child = await page.textContent('[data-slot="statement"]');
    await page.uncheck('[data-slot="reading"]');
    return adult !== child && /child/.test(child);
  })());

  await page.click('[data-slot="next"]');
  await waitStep(3);
  t.check('with photos, Next on step 2 opens step 3', (await stepText()) === 'Step 3 of 4: Who is in each photo', await stepText());
  t.check('step 3 shows "Photo 1 of 2"', (await page.textContent('[data-slot="count"]')).trim() === 'Photo 1 of 2');
  await page.click('[data-slot="next"]');
  t.check('Next with nobody chosen for the photo is refused with the one problem', (await hash()) === '#/new/3' && (await topLine()).startsWith('Say who is in photo 1'), await topLine());
  t.check('the refusal marks the search box', (await page.getAttribute('#ph-search', 'aria-invalid')) === 'true');
  await page.check('#ph-none');
  t.check('choosing "No people in this photo" clears the red state', (await topLine()) === '' && (await page.textContent('label:has(#ph-none)')).trim() === 'No people in this photo');
  await page.click('[data-slot="nextPhoto"]');
  t.check('Next Photo shows photo 2', (await page.textContent('[data-slot="count"]')).trim() === 'Photo 2 of 2');
  await page.fill('#ph-search', 'ma');
  const suggestions = await page.locator('[data-slot="suggest"] button').allTextContents();
  t.check('the search suggests only people from step 2 that match', suggestions.length === 1 && suggestions[0] === 'Mary', JSON.stringify(suggestions));
  await page.fill('#ph-search', 'zzz');
  t.check('with no match, a link back to step 2 is offered', (await page.textContent('[data-slot="suggestNote"]')).includes('No one') && (await page.getAttribute('[data-slot="addInStep2"]', 'href')) === '#/new/2');
  await page.fill('#ph-search', '');
  // v0.7: adding or taking off a person does not change whether the search
  // box is active (it used to take the cursor every time, which opens the
  // on-screen keyboard on a phone).
  const inSearch = () => page.evaluate(() => document.activeElement && document.activeElement.id === 'ph-search');
  t.check('the search box is active after typing in it', await inSearch());
  await page.click('[data-slot="suggest"] button:has-text("Mary")');
  t.check('tapping a name adds a chip with its X (she said no)', (await page.locator('.chip').count()) === 1 && /said no/.test(await page.textContent('.chip')));
  t.check('...and the search box, which was active, stays active', await inSearch());
  t.check('a photo with someone who said no shows a warning', await page.isVisible('[data-slot="noConsent"]'));
  await page.evaluate(() => document.getElementById('ph-search').blur());
  await page.click('.chip-remove');
  t.check('the chip\'s x takes the person off the photo', (await page.locator('.chip').count()) === 0 && !(await page.isVisible('[data-slot="noConsent"]')));
  t.check('...and the search box, which was not active, stays inactive', !(await inSearch()));
  await page.click('[data-slot="suggest"] button:has-text("Tom")');
  t.check('adding a person who agreed shows no warning', !(await page.isVisible('[data-slot="noConsent"]')));
  t.check('...and adding a name does not activate the search box either', !(await inSearch()));
  // With the keyboard: the focus was on the name's button, which is now gone; it goes to a button nearby, not to the search box.
  await page.focus('[data-slot="suggest"] button:has-text("Mary")');
  await page.keyboard.press('Enter');
  t.check('a photo can hold several people', (await page.locator('.chip').count()) === 2);
  t.check('with the keyboard, the focus moves to a nearby button, not into the search box', await page.evaluate(() => document.activeElement && document.activeElement.tagName === 'BUTTON' && Boolean(document.activeElement.closest('[data-slot="suggest"], [data-slot="chips"], .chips, ul'))));

  // ---------------------------------------------------------------- 4. leave and return, reload
  await page.click('.field-nav a[data-tab="home"]');
  await page.waitForSelector('h1:has-text("Hello")');
  await page.click('.field-nav a[data-tab="new"]');
  await page.waitForSelector('h1:has-text("Record an entry")');
  t.check('leaving through the bottom tabs and returning reopens the same step', (await hash()) === '#/new/3', await hash());
  t.check('...with the same photo showing', (await page.textContent('[data-slot="count"]')).trim() === 'Photo 2 of 2' && (await page.locator('.chip').count()) === 2);
  const stored = await drafts();
  t.check('one draft is saved for the new entry, owned by the signed-in worker', stored.length === 1 && stored[0].key === 'new' && stored[0].ownerId === user.id && stored[0].photos.length === 2 && stored[0].people.length === 2, JSON.stringify(stored.map((d) => ({ key: d.key, owner: d.ownerId }))));
  t.check('the draft holds the date, the type and the photos\' people', stored[0].entryDate === (await today()) && stored[0].entryType === 'visit' && stored[0].photos[1].people.length === 2 && stored[0].photos[0].none === true);
  t.check('"Draft saved" is shown (in a polite live region)', (await page.textContent('[data-slot="draftHint"]')).trim() === 'Draft saved' && (await page.getAttribute('[data-slot="draftHint"]', 'aria-live')) === 'polite');
  await page.reload();
  await page.waitForSelector('h1:has-text("Record an entry")');
  await phone.go(page, '#/new');
  await waitStep(3);
  t.check('after a reload the draft is back, on its step, with its photos and people', (await hash()) === '#/new/3' && (await page.textContent('[data-slot="count"]')).trim() === 'Photo 1 of 2');
  await phone.go(page, '#/new/1');
  await page.waitForSelector('.thumb-tile');
  t.check('step 1 shows the saved fields and photos', (await page.inputValue('#f-note')) === 'steps test' && (await page.inputValue('#f-project')) === String(projectId) && (await page.locator('.thumb-tile').count()) === 2);

  // ---------------------------------------------------------------- 5. a story where someone said no
  await page.check('input[name="f-type"][value="story"]');
  await page.click('[data-slot="next"]');
  await waitStep(2);
  await page.click('[data-slot="next"]');
  t.check('a story with someone who said no cannot go on from step 2 (err.storyConsent)', (await hash()) === '#/new/2' && (await topLine()).startsWith('Everyone in a story must agree first'), await topLine());
  t.check('the person who said no is marked', (await page.locator('.person-row .consent-toggle[aria-invalid="true"]').count()) === 1);
  // Even from the Review address the entry cannot be saved.
  await phone.go(page, '#/new/4');
  await page.click('[data-slot="save"]');
  await waitStep(2);
  t.check('Save on Review sends the worker back to the step with the problem', (await hash()) === '#/new/2' && (await topLine()).startsWith('Everyone in a story must agree first'));
  t.check('...and nothing was saved', (await phone.all(page, 'entries')).every((e) => e.note !== 'steps test'));
  await page.click('.consent-toggle >> nth=0');
  t.check('turning Agreed on clears the red state and the line', (await topLine()) === '');
  await page.click('.consent-toggle >> nth=0');
  await page.click('.consent-toggle >> nth=0');

  // ---------------------------------------------------------------- 6. Review, Save, the draft goes
  await phone.go(page, '#/new/1');
  await page.check('input[name="f-type"][value="visit"]');
  await phone.go(page, '#/new/4');
  const review = await page.textContent('#screen');
  t.check('Review lists the details, each photo with its people, and an Edit link per part', review.includes('steps test') && review.includes('Photo 2') && review.includes('Mary') && review.includes('No people in this photo') && (await page.locator('.review-card a:has-text("Edit")').count()) === 3);
  await phone.until(() => page.evaluate(() => [...document.querySelectorAll('.review-photo img')].every((i) => i.complete && i.naturalWidth > 0)), 5);
  t.check('the photo thumbnails on Review load', await page.evaluate(() => document.querySelectorAll('.review-photo img').length === 2 && [...document.querySelectorAll('.review-photo img')].every((i) => i.complete && i.naturalWidth > 0)));
  t.check('the Edit links go to steps 1, 3 and 2', (await page.getAttribute('[data-slot="editDetails"]', 'href')) === '#/new/1' && (await page.getAttribute('[data-slot="editPhotos"]', 'href')) === '#/new/3' && (await page.getAttribute('[data-slot="editPeople"]', 'href')) === '#/new/2');
  t.check('the Save button keeps its wording', (await page.textContent('[data-slot="save"]')).trim() === 'Save Entry');
  // Offline, so the entry stays "not uploaded yet" and can still be edited.
  await context.setOffline(true);
  await page.click('[data-slot="save"]');
  await page.waitForSelector('h1:has-text("Hello")', { timeout: 10000 });
  const saved = (await phone.all(page, 'entries')).find((e) => e.note === 'steps test');
  const savedPhotos = await page.evaluate((id) => self.SRCA.db.byIndex('photos', 'entryId', id), saved.id);
  t.check('the entry is saved as before: people inline, photo rows with people and none', saved.people.length === 2 && saved.people.find((p) => p.name === 'Mary').isChild && saved.people.find((p) => p.name === 'Mary').guardianName === 'Anna' && savedPhotos.length === 2 && savedPhotos.some((p) => p.none === true) && savedPhotos.some((p) => p.people.length === 2), JSON.stringify(saved.people));
  t.check('saving deletes the draft', (await drafts()).length === 0);

  // ---------------------------------------------------------------- 7. editing an unsent entry
  await phone.go(page, `#/edit/${saved.id}`);
  await page.waitForSelector('h1:has-text("Edit entry")');
  t.check('editing an unsent entry opens on step 4 (Review)', (await hash()) === `#/edit/${saved.id}/4` && (await stepText()) === 'Step 4 of 4: Review', await hash());
  await page.click('[data-slot="editDetails"]');
  await waitStep(1);
  await page.fill('#f-note', 'steps test edited');
  await phone.until(async () => (await drafts()).length === 1, 5);
  t.check('an edit has its own draft', (await drafts())[0].key === `edit:${saved.id}`, JSON.stringify((await drafts()).map((d) => d.key)));
  await page.click('.field-nav a[data-tab="entries"]');
  await page.waitForSelector('h1:has-text("My entries")');
  await phone.go(page, `#/edit/${saved.id}/1`);
  await page.waitForSelector('#f-note');
  t.check('leaving and returning to the edit restores the edit draft', (await page.inputValue('#f-note')) === 'steps test edited');
  await page.click('[data-slot="cancel"]');
  await page.waitForSelector('h1:has-text("steps test"), h1:has-text("Entries"), #screen h1');
  t.check('Cancel asks "Discard this entry?" wording for a new entry and deletes the edit draft', (await drafts()).length === 0 && seen.some((m) => /Discard your changes/.test(m)), seen.join(' | '));
  await context.setOffline(false);
  t.check('the saved entry is unchanged after Cancel', (await phone.all(page, 'entries')).find((e) => e.id === saved.id).note === 'steps test');

  // ---------------------------------------------------------------- 8. Cancel on a new entry
  seen.length = 0;
  await phone.go(page, '#/new/1');
  await page.waitForSelector('#f-note');
  await page.fill('#f-note', 'to be discarded');
  await phone.until(async () => (await drafts()).length === 1, 5);
  await page.click('[data-slot="cancel"]');
  await page.waitForSelector('h1:has-text("Hello")');
  t.check('Cancel asks "Discard this entry?"', seen.length === 1 && seen[0] === 'Discard this entry?', seen.join(' | '));
  t.check('...and deletes the draft', (await drafts()).length === 0);
  await phone.go(page, '#/new');
  await page.waitForSelector('#f-note');
  t.check('a new entry after Cancel starts blank', (await page.inputValue('#f-note')) === '' && (await hash()) === '#/new/1');
  await discard();

  // ---------------------------------------------------------------- 9. a draft is not shown to a different user
  await phone.go(page, '#/new/1');
  await page.waitForSelector('#f-note');
  await page.fill('#f-note', 'belongs to someone else');
  await phone.until(async () => (await drafts()).length === 1, 5);
  await page.evaluate(() => self.SRCA.db.all('drafts').then((d) => { d[0].ownerId = 'someone-else'; return self.SRCA.db.put('drafts', d[0]); }));
  await page.reload();
  await page.waitForSelector('#f-note');
  t.check('a draft owned by someone else is never opened', (await page.inputValue('#f-note')) === '' && (await hash()) === '#/new/1');
  await page.evaluate(() => self.SRCA.db.clear('drafts'));
  await discard();

  // SEC-11 at the data level: a draft is not unsent work, and who keeps it.
  await phone.go(page, '#/new/1');
  await page.waitForSelector('#f-note');
  await page.fill('#f-note', 'kept draft');
  await phone.until(async () => (await drafts()).length === 1, 5);
  const waiting = await page.evaluate(() => self.SRCA.sync.waiting().then((w) => w.waiting));
  const unsynced = await page.evaluate(() => self.SRCA.sync.unsynced().then((u) => u.length));
  t.check('a draft is not unsent work (nothing in the queue, nothing waiting)', unsynced === 0 && waiting === 0, `${unsynced} ${waiting}`);
  await page.evaluate(() => self.SRCA.sync.clearUserData(true));
  t.check('when the session ends, the owner\'s draft is kept', (await drafts()).length === 1 && (await drafts())[0].ownerId === user.id);
  await page.evaluate(() => self.SRCA.sync.clearUserData(false));
  t.check('a full wipe (another worker signs in) deletes it', (await drafts()).length === 0);
  await context.close();

  // ---------------------------------------------------------------- 10. the date, every way in
  const dates = await phone.open(browser, base, helpers, A, PHONE);
  const p2 = dates.page;
  p2.on('dialog', (d) => d.accept());
  const todayOf = () => p2.evaluate(() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; });
  async function dateAfter(label, open) {
    await p2.evaluate(() => self.SRCA.db.clear('drafts'));
    await p2.reload();
    await p2.waitForSelector('h1:has-text("Hello")');
    await open();
    await p2.waitForSelector('#f-date');
    const value = await p2.inputValue('#f-date');
    t.check(`the date starts on today: ${label}`, value === (await todayOf()), value);
    // Cancel (accepted above) so the next way in starts from nothing.
    await p2.click('[data-slot="cancel"]');
    await p2.waitForSelector('h1:has-text("Hello")');
  }
  await dateAfter('#/new', () => phone.go(p2, '#/new'));
  await dateAfter('#/new/1', () => phone.go(p2, '#/new/1'));
  await dateAfter(`#/start/${projectId}`, () => phone.go(p2, `#/start/${projectId}`));
  await dateAfter('the Record tab', () => p2.click('.field-nav a[data-tab="new"]'));
  await dateAfter('the Home button', () => p2.click('a.btn-cta:has-text("Record")'));
  await dateAfter('the plus button on a project row', () => p2.click('.project-row .plus-btn >> nth=0'));
  await dateAfter('the button on a project page', async () => { await p2.click('.project-row .row-link >> nth=0'); await p2.click('[data-slot="record"]'); });
  // A draft that holds an empty date (an older copy, or the worker cleared the box) opens on today.
  await p2.evaluate(() => self.SRCA.db.clear('drafts'));
  await phone.go(p2, '#/new/1');
  await p2.waitForSelector('#f-note');
  await p2.fill('#f-note', 'empty date');
  await phone.until(async () => (await phone.all(p2, 'drafts')).length === 1, 5);
  await p2.evaluate(() => self.SRCA.db.all('drafts').then((d) => { d[0].entryDate = ''; return self.SRCA.db.put('drafts', d[0]); }));
  await p2.reload();
  await p2.waitForSelector('#f-date');
  t.check('a draft with an empty date opens on today', (await p2.inputValue('#f-date')) === (await todayOf()));
  await p2.fill('#f-date', '');
  await phone.until(async () => (await phone.all(p2, 'drafts'))[0].entryDate !== '', 5);
  t.check('a new entry\'s draft never stores an empty date', (await phone.all(p2, 'drafts'))[0].entryDate === (await todayOf()));

  // ---------------------------------------------------------------- 11. the date box at 360 px
  await phone.go(p2, '#/new/1');
  await p2.waitForSelector('#f-date');
  const date = await p2.locator('#f-date').boundingBox();
  const noteBox = await p2.locator('#f-note').boundingBox();
  t.check('the date box lines up with the other fields (field app, 360 px)', Math.abs(date.x - noteBox.x) < 1 && date.x + date.width <= noteBox.x + noteBox.width + 0.5 && date.x + date.width <= PHONE.width - 8, JSON.stringify({ date, noteBox }));
  const selectBox = await p2.locator('#f-project').boundingBox();
  t.check('...and is as tall as the other inputs', Math.abs(date.height - selectBox.height) <= 4, `${date.height} vs ${selectBox.height}`);
  t.check('the page does not scroll sideways', await p2.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await dates.context.close();

  const admin = await phone.newPhone(browser, PHONE);
  await helpers.signIn(admin.page, base, 'admin.demo@example.org', phone.PASSWORD, '/admin');
  const entry = (await sql('select id from field.field_entry order by id limit 1'))[0];
  await admin.page.goto(`${base}/admin/entries/${entry.id}/edit`);
  await admin.page.waitForSelector('input[type="date"]');
  const adminDate = await admin.page.locator('input[type="date"]').first().boundingBox();
  const adminSibling = await admin.page.locator('form input[type="text"], form select, form textarea').first().boundingBox();
  t.check('the date box on an admin page stays inside the right margin at 360 px', adminDate.x + adminDate.width <= PHONE.width - 8 && adminDate.x + adminDate.width <= adminSibling.x + adminSibling.width + 0.5, JSON.stringify({ adminDate, adminSibling }));
  t.check('...and the admin page does not scroll sideways', await admin.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await admin.context.close();
  await browser.close();
});
