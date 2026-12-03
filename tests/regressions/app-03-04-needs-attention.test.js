// APP-03: something the server permanently refuses is marked "Needs
// attention" with the reason, and the worker can Edit and resend it or
// Discard it. Such items do not block sign-out (after a warning).
// Before v0.4 a refused change request or photo could never be fixed,
// retried or deleted, and blocked sign-out for ever.
//
// APP-04: "Sync now" says what really happened, and the message stays until
// it is dismissed. Before v0.4 it said "Everything is uploaded." after a 500,
// 429, 409 or 403, for about a fifth of a second.

const t = require('./lib')(__filename);
const phone = require('./phone');

t.run(async ({ base, launch, helpers, sql }) => {
  const browser = await launch();
  const { context, page } = await phone.open(browser, base, helpers, 'field.demo@example.org');
  let confirmText = '';
  page.on('dialog', (d) => { confirmText = d.message(); d.accept(); });
  const user = (await sql("select id from core.staff_user where email = 'field.demo@example.org'"))[0];
  const note = () => page.locator('#screen [data-slot="syncNote"]');
  const syncNow = async () => {
    await phone.go(page, '#/entries');
    await page.waitForSelector('h1:has-text("My entries")');
    await page.click('[data-slot="sync"]');
    await page.waitForSelector('#screen [data-slot="syncNote"]:visible', { timeout: 30000 });
    return (await page.textContent('#screen [data-slot="syncMessage"]')).trim();
  };

  // ---------------------------------------------------------------- APP-04
  await context.setOffline(true);
  const first = await phone.record(page, { served: 11, note: 'app-04 entry' });
  // The server fails (500) for this entry. (Set up before signal returns:
  // the app starts uploading by itself the moment it is back online.)
  await page.route(`**/app/api/entries/${first}`, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"server_error"}' }));
  await context.setOffline(false);
  let said = await syncNow();
  t.check('after a server error, Sync now says the item could not upload', /1 item could not upload because the server had a problem/.test(said) && !/Everything is uploaded/.test(said), said);
  await page.waitForTimeout(2500);
  t.check('the message is still there seconds later', await note().isVisible() && (await page.textContent('#screen [data-slot="syncMessage"]')).includes('could not upload'));
  t.check('the entry is still waiting on the phone', (await phone.all(page, 'outbox')).some((i) => i.id === first && !i.blocked));

  // Too many requests (429).
  await page.unroute(`**/app/api/entries/${first}`);
  await page.route(`**/app/api/entries/${first}`, (route) => route.fulfill({ status: 429, contentType: 'application/json', body: '{"error":"too_many"}' }));
  said = await syncNow();
  t.check('after "too many requests", Sync now says the server is busy', /could not upload because the server is busy/.test(said), said);
  await page.unroute(`**/app/api/entries/${first}`);

  // The Field staff role is taken away.
  await sql("delete from core.user_role where user_id = ? and role_id = (select id from core.role where code = 'field_staff')", [user.id]);
  said = await syncNow();
  t.check('without the Field staff role, Sync now says the account cannot upload', said === 'Your account can’t upload right now. Ask an SR&C admin.', said);
  await phone.go(page, '#/home');
  await page.waitForSelector('#screen .banner:has-text("can’t upload right now")', { timeout: 10000 });
  t.check('Home says so too, although the pill says Online', (await page.textContent('#net-pill')).trim() === 'Online');
  t.check('nothing was lost: the entry still waits', (await phone.all(page, 'outbox')).some((i) => i.id === first));
  await sql("insert into core.user_role (user_id, role_id) select ?, id from core.role where code = 'field_staff'", [user.id]);

  // With the role back, it uploads and says so.
  said = await syncNow();
  t.check('when everything uploaded, Sync now says so', said === 'Everything is uploaded.', said);
  t.check('the entry is on the server', (await sql('select count(*)::int n from field.field_entry where id = ?', [first]))[0].n === 1);
  await page.click('#screen [data-slot="syncDismiss"]');
  t.check('the message goes away when dismissed', !(await note().isVisible()));

  // No connection.
  await context.setOffline(true);
  await page.click('[data-slot="sync"]');
  await page.waitForSelector('#screen [data-slot="syncNote"]:visible');
  t.check('with no connection, Sync now says so', (await page.textContent('#screen [data-slot="syncMessage"]')).includes('No signal'));
  await page.click('#screen [data-slot="syncDismiss"]');

  // ---------------------------------------------------------------- APP-03: a refused entry
  // Recorded offline for a project that an admin deactivates before it uploads.
  const projects = await phone.all(page, 'lookups').then((rows) => rows.find((r) => r.key === 'projects').value);
  const doomed = projects.filter((p) => p.type === 'project' && !p.assigned)[0];
  const refusedEntry = await phone.record(page, { served: 3, note: 'app-03 refused entry', project: doomed.id });
  await sql('update core.project set is_active = false where id = ?', [doomed.id]);
  await context.setOffline(false);
  said = await syncNow();
  t.check('Sync now reports the refused item', /1 item was not accepted and needs your attention/.test(said), said);
  const blocked = (await phone.all(page, 'outbox')).find((i) => i.id === refusedEntry);
  t.check('the refused entry is kept and marked as needing attention, with the server\'s code', Boolean(blocked) && blocked.blocked === true && blocked.problem.code === 'project', JSON.stringify(blocked));
  t.check('My entries shows "Needs attention"', Boolean(await phone.until(async () => (await page.textContent('#screen [data-slot="waiting"]')).includes('Needs attention'), 5)));

  await phone.go(page, `#/entry/${refusedEntry}`);
  await page.waitForSelector('#screen [data-problem="entry"]');
  const reason = await page.textContent('#screen [data-problem="entry"]');
  t.check('the entry screen gives the reason in plain words', reason.includes('This entry could not be uploaded') && reason.includes('Choose a project that is still active.'), reason);
  t.check('the deactivated project still shows its name', (await page.textContent('#screen h1')).trim() === doomed.name, await page.textContent('#screen h1'));
  t.check('the worker is offered "Edit and resend" and "Discard"', await page.isVisible('#screen a:has-text("Edit and resend")') && await page.isVisible('#screen button:has-text("Discard")'));

  // Edit and resend: pick an active project.
  await page.click('#screen a:has-text("Edit and resend")');
  await page.waitForSelector('h1:has-text("Edit entry")');
  await page.click('[data-slot="editDetails"]'); // v0.6: an edit opens on Review; the project is on step 1
  t.check('the form shows the deactivated project by name, not an empty box', (await page.locator('#f-project option:checked').textContent()).includes(`${doomed.name} (deactivated)`), await page.locator('#f-project option:checked').textContent());
  const active = projects.find((p) => p.assigned && p.type === 'project') || projects.find((p) => p.assigned);
  await page.selectOption('#f-project', String(active.id));
  await phone.finish(page);
  await page.waitForSelector('h1:has-text("Hello")', { timeout: 10000 });
  const resent = await phone.until(async () => (await sql('select project_id from field.field_entry where id = ?', [refusedEntry]))[0]);
  t.check('after Edit and resend the entry uploads', Boolean(resent) && resent.project_id === active.id, JSON.stringify(resent));

  // ---------------------------------------------------------------- APP-03: a refused change request
  await phone.until(async () => (await phone.all(page, 'outbox')).length === 0);
  await context.setOffline(true);
  await phone.go(page, `#/change/${first}`);
  await page.waitForSelector('h1:has-text("Request a change")');
  await page.fill('#f-peopleServed', '12');
  await page.fill('#f-reason', 'One more person came.');
  await page.click('[data-slot="save"]');
  await page.waitForSelector('#toast:has-text("Change request saved")');
  // Damage the saved request the way a bug or a full phone might, so the
  // server refuses it for good.
  await page.evaluate(async () => {
    const [r] = (await self.SRCA.db.all('requests')).filter((x) => x.state !== 'sent');
    r.baseVersion = 3000000000;
    await self.SRCA.db.put('requests', r);
  });
  await context.setOffline(false);
  said = await syncNow();
  t.check('a refused change request is reported, not called uploaded', /needs your attention/.test(said), said);
  await phone.go(page, `#/entry/${first}`);
  await page.waitForSelector('#screen [data-problem="request"]');
  const requestReason = await page.textContent('#screen [data-problem="request"]');
  t.check('the entry screen says the request was not accepted and why', requestReason.includes('Your change request was not accepted') && requestReason.includes('out of date'), requestReason);
  t.check('it no longer claims the request "will be sent when signal returns"', !(await page.textContent('#screen')).includes('will be sent when signal returns'));

  // Sign-out is not blocked by it, but warns first.
  await phone.go(page, '#/settings');
  await page.waitForSelector('h1:has-text("Settings")');
  confirmText = '';
  page.removeAllListeners('dialog');
  page.on('dialog', (d) => { confirmText = d.message(); d.dismiss(); });
  await page.click('[data-slot="signOut"]');
  await phone.until(async () => confirmText !== '', 5);
  t.check('signing out with only refused items warns that they will be deleted', /1 item needs your attention and has not uploaded\. If you sign out, it is deleted/.test(confirmText), confirmText);
  t.check('and is not refused as "entries are waiting to upload"', !(await page.isVisible('[data-slot="signOutMessage"]')));
  t.check('saying no keeps the worker signed in and the item on the phone', (await phone.setting(page, 'user')).id === user.id && (await phone.all(page, 'outbox')).length === 1);
  page.removeAllListeners('dialog');
  page.on('dialog', (d) => { confirmText = d.message(); d.accept(); });

  // Edit and resend the request: the form is filled in from it, and saving sends it with the right version.
  await phone.go(page, `#/entry/${first}`);
  await page.waitForSelector('#screen [data-problem="request"]');
  await page.click('#screen [data-problem="request"] a:has-text("Edit and resend")');
  await page.waitForSelector('h1:has-text("Request a change")');
  t.check('Edit and resend opens the request with what the worker typed', (await page.inputValue('#f-peopleServed')) === '12' && (await page.inputValue('#f-reason')) === 'One more person came.');
  await page.click('[data-slot="save"]');
  const accepted = await phone.until(async () => (await sql('select people_served, base_version from field.entry_edit_request where entry_id = ?', [first]))[0]);
  t.check('the corrected request is accepted by the server', Boolean(accepted) && accepted.people_served === 12 && accepted.base_version === 1, JSON.stringify(accepted));

  // ---------------------------------------------------------------- APP-03: a refused photo, and Discard
  await phone.until(async () => (await phone.all(page, 'outbox')).length === 0);
  await page.evaluate(async (entryId) => {
    // A photo that is not a photo, queued for an uploaded entry.
    const id = self.SRCA.uuid();
    const blob = new Blob(['this is not a photo'], { type: 'image/jpeg' });
    await self.SRCA.db.put('photos', { id, entryId, blob, people: [], none: true });
    await self.SRCA.db.put('thumbs', { id, entryId, blob });
    await self.SRCA.db.put('outbox', { id, kind: 'photo', entryId, createdAt: new Date().toISOString() });
    const e = await self.SRCA.db.get('entries', entryId);
    e.photoIds = (e.photoIds || []).concat(id);
    await self.SRCA.db.put('entries', e);
  }, refusedEntry);
  said = await syncNow();
  t.check('a damaged photo is reported as needing attention', /needs your attention/.test(said), said);
  await phone.go(page, `#/entry/${refusedEntry}`);
  await page.waitForSelector('#screen [data-problem="photo"]');
  const photoReason = await page.textContent('#screen [data-problem="photo"]');
  t.check('the entry screen says which photo problem it is', photoReason.includes('A photo could not be uploaded') && photoReason.includes('damaged'), photoReason);
  await page.click('#screen [data-problem="photo"] button:has-text("Discard photo")');
  await phone.until(async () => (await phone.all(page, 'outbox')).length === 0, 10);
  t.check('Discard asks first, then removes the photo from the phone', /Discard this photo\?/.test(confirmText) && (await phone.all(page, 'outbox')).length === 0 && (await phone.all(page, 'photos')).length === 0, confirmText);
  t.check('the badge and Home agree that nothing is waiting', await page.locator('#tab-badge').isHidden());
});
