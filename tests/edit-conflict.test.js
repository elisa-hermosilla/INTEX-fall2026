// Acceptance test: edit request conflict (team decision "Edit request conflict").
//
//   On the phone in airplane mode, request a change to an uploaded entry.
//   Meanwhile, edit the same entry in admin. Reconnect and sync. The request
//   appears as Conflict, the reviewer sees original, current and requested
//   values, and picks per field. No value is lost.
//
// Usage: node tests/edit-conflict.test.js [--keep]

const { startApp, launch, signIn, knex } = require('./helpers');
const phoneSteps = require('./regressions/phone');

const PASSWORD = 'SrcaDemo-2026';
const MARK = `[conflict test ${Date.now()}]`;

const results = [];
function check(name, ok, detail = '') {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

async function waitForEmptyOutbox(page) {
  let left = 1;
  for (let i = 0; i < 90 && left > 0; i += 1) {
    await page.waitForTimeout(1000);
    left = await page.evaluate(() => self.SRCA.db.count('outbox'));
  }
  return left;
}

async function main() {
  const { base, close } = await startApp(3111);
  const browser = await launch();
  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 800 } });
  const phone = await phoneContext.newPage();
  const admin = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  phone.on('dialog', (d) => d.accept());
  phone.on('response', (r) => r.url().includes('/app/api/') && r.status() >= 400 && console.log('[api]', r.status(), r.url()));
  admin.on('dialog', (d) => d.accept());
  let entryId = null;

  try {
    // --- An uploaded entry: 20 people served.
    await signIn(phone, base, 'field.demo@example.org', PASSWORD, '/app/');
    await phone.waitForSelector('h1:has-text("Hello")', { timeout: 20000 });
    await phone.evaluate(() => navigator.serviceWorker.ready);
    await phone.reload();
    await phone.waitForSelector('h1:has-text("Hello")');
    const projectId = await phone.evaluate(() => self.SRCA.db.lookup('projects').then((p) => p.find((x) => x.assigned).id));
    await phone.evaluate(() => { location.hash = '#/new'; });
    await phone.waitForSelector('h1:has-text("Record an entry")');
    await phone.selectOption('#f-project', String(projectId));
    await phone.check('input[name="f-type"][value="people_served"]');
    await phone.fill('#f-peopleServed', '20');
    await phone.fill('#f-note', `${MARK} original note`);
    await phoneSteps.finish(phone); // v0.6: Next, Next, Save Entry
    await phone.waitForSelector('h1:has-text("Hello")');
    const firstLeft = await waitForEmptyOutbox(phone);
    if (firstLeft) console.log(await phone.evaluate(() => self.SRCA.db.all('outbox')));
    check('Entry recorded and uploaded', firstLeft === 0);
    const row = await knex('field_entry').where('note', 'like', `${MARK}%`).first('id', 'version');
    entryId = row.id;

    // --- Airplane mode: the worker asks for a change (20 -> 25, new note).
    await phoneContext.setOffline(true);
    await phone.evaluate((id) => { location.hash = `#/change/${id}`; }, entryId);
    await phone.waitForSelector('h1:has-text("Request a change")');
    await phone.fill('#f-peopleServed', '25');
    await phone.fill('#f-note', `${MARK} worker's new note`);
    await phone.fill('#f-reason', 'Five more people arrived after I saved.');
    await phone.click('[data-slot="save"]');
    await phone.waitForSelector('#toast:has-text("Change request saved")', { timeout: 10000 });
    check('Change request saved on the phone while offline', (await phone.evaluate(() => self.SRCA.db.count('outbox'))) === 1);

    // --- Meanwhile a reviewer edits the same entry in admin (20 -> 22).
    await signIn(admin, base, 'editor.demo@example.org', PASSWORD);
    await admin.goto(`${base}/admin/entries/${entryId}/edit`);
    await admin.fill('#people_served', '22');
    await Promise.all([admin.waitForNavigation(), admin.click('button[type="submit"]:text-is("Save")')]);
    const edited = await knex('field_entry').where({ id: entryId }).first('people_served', 'version');
    check('Reviewer edit saved and the version went up', edited.people_served === 22 && edited.version === 2, `people served ${edited.people_served}, version ${edited.version}`);

    // --- Reconnect and sync.
    await phoneContext.setOffline(false);
    check('Change request uploaded after reconnecting', (await waitForEmptyOutbox(phone)) === 0);
    const request = await knex('entry_edit_request as r').join('edit_request_status as s', 's.id', 'r.status_id').where('r.entry_id', entryId).first('r.id', 'r.people_served', 'r.base_version', 's.code as status');
    check('The request appears as Conflict', request && request.status === 'conflict', request ? `status ${request.status}, base version ${request.base_version}` : 'no request found');
    const held = await knex('field_entry as e').join('review_status as rs', 'rs.id', 'e.review_status_id').where('e.id', entryId).first('e.people_served', 'rs.code as status');
    check('The entry was not overwritten', held.people_served === 22 && held.status === 'conflict', `people served ${held.people_served}, status ${held.status}`);

    // --- The reviewer sees original, current and requested, and picks per field.
    await admin.goto(`${base}/admin/edit-requests/${request.id}`);
    const tableText = await admin.locator('table').innerText();
    check('Reviewer sees the original (20), current (22) and requested (25) values', ['20', '22', '25'].every((v) => tableText.includes(v)));
    check('Approve is blocked while the conflict is open', await admin.goto(`${base}/admin/entries/${entryId}`).then(() => admin.locator('button:has-text("Approve and Publish")').isDisabled()));
    await admin.goto(`${base}/admin/edit-requests/${request.id}`);
    await admin.check('input[name="pick_people_served"][value="requested"]'); // take the worker's number
    await admin.check('input[name="pick_note"][value="current"]'); // keep the current note
    await Promise.all([admin.waitForNavigation(), admin.click('button:has-text("Save the Chosen Values")')]);

    const final = await knex('field_entry as e').join('review_status as rs', 'rs.id', 'e.review_status_id').where('e.id', entryId).first('e.people_served', 'e.note', 'e.version', 'rs.code as status');
    check('Chosen values applied field by field', final.people_served === 25 && final.note.endsWith('original note') && final.version === 3, `people served ${final.people_served}, version ${final.version}`);
    check('The entry returns to the review queue', final.status === 'pending');
    const resolved = await knex('entry_edit_request as r').join('edit_request_status as s', 's.id', 'r.status_id').where('r.id', request.id).first('s.code as status', 'r.note', 'r.resolution_note');
    check('The request is closed as Merged with a note of what was chosen', resolved.status === 'merged' && Boolean(resolved.resolution_note));

    // --- No value is lost: all three numbers and the unchosen note are still on record.
    const audits = await knex('audit_log').where({ table_name: 'field_entry', record_id: entryId }).select('changes');
    const history = JSON.stringify(audits.map((a) => a.changes));
    check('Audit log holds 20 -> 22 and 22 -> 25', history.includes('[20,22]') && history.includes('[22,25]'));
    check("The worker's unchosen note is kept on the request", resolved.note.endsWith("worker's new note"));

    // --- The phone shows the result after the next sync.
    await phone.evaluate(() => self.SRCA.sync.run());
    await phone.evaluate((id) => { location.hash = `#/entry/${id}`; }, entryId);
    await phone.waitForSelector('text=Your change was accepted', { timeout: 15000 });
    check('The phone shows the request result', true);
  } finally {
    if (entryId && !process.argv.includes('--keep')) await knex('field_entry').where({ id: entryId }).del();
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
