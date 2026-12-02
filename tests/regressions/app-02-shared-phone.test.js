// APP-02 (High): a second worker on a shared phone.
//
// Before v0.4, when worker A's session had ended (not through the app's own
// Sign out) and worker B signed in on the same phone, the app kept greeting
// A and showing A's entries; B's new entries were refused by the server, the
// "Sign in" banner looped, sign-out was blocked, and when A signed in again
// B's entries uploaded under A's name.
//
// Now the app checks who is signed in:
//   - A left nothing unsent: A's data is cleared and B's is loaded.
//   - A has unsent entries: B cannot work. B sees "This phone has entries
//     from A that haven't uploaded..." and a Sign out button. Nothing of A's
//     is deleted, and nothing uploads under B's name.

const t = require('./lib')(__filename);
const phone = require('./phone');

const A = 'field.demo@example.org';
const B = 'field2.demo@example.org';

t.run(async ({ base, launch, helpers, sql }) => {
  const browser = await launch();
  const users = await sql('select id, email, first_name, last_name from core.staff_user where email in (?, ?)', [A, B]);
  const a = users.find((u) => u.email === A);
  const b = users.find((u) => u.email === B);
  const nameA = `${a.first_name} ${a.last_name}`;
  // The second demo worker uses Pijin; this test reads the English screens.
  await sql("update core.staff_user set preferred_language = 'en' where id = ?", [b.id]);

  // ---------------------------------------------------------------- 1. nothing waiting
  {
    const { context, page } = await phone.open(browser, base, helpers, A);
    const before = await phone.all(page, 'entries');
    t.check(`${a.first_name}'s entries are on the phone`, before.length > 0 && (await phone.setting(page, 'user')).id === a.id, `${before.length} entries`);

    // A's session ends without the app's Sign out (here: the cookies are
    // gone), then B signs in on the same phone.
    await context.clearCookies();
    await phone.signInApp(page, base, helpers, B);
    await page.waitForSelector(`h1:has-text("Hello, ${b.first_name}")`, { timeout: 20000 });
    t.check(`the app greets ${b.first_name}, not ${a.first_name}`, true);

    const owner = await phone.setting(page, 'user');
    const after = await phone.all(page, 'entries');
    const mine = (await sql('select id from field.field_entry where recorded_by = ?', [b.id])).map((r) => r.id);
    const foreign = after.filter((e) => !mine.includes(e.id));
    t.check(`the phone now belongs to ${b.first_name}`, owner.id === b.id, JSON.stringify(owner));
    t.check(`none of ${a.first_name}'s entries are left on the phone`, foreign.length === 0 && !after.some((e) => before.some((x) => x.id === e.id)), `${foreign.length} of ${after.length} are not ${b.first_name}'s`);

    // B can record and upload, under B's own name.
    page.on('dialog', (d) => d.accept());
    const id = await phone.record(page, { served: 4, note: 'app-02 recorded by B' });
    const row = await phone.until(async () => (await sql('select recorded_by from field.field_entry where id = ?', [id]))[0]);
    t.check(`${b.first_name}'s new entry uploads under ${b.first_name}'s name`, Boolean(row) && row.recorded_by === b.id, JSON.stringify(row));
    await context.close();
  }

  // ---------------------------------------------------------------- 2. A has unsent entries
  {
    const { context, page } = await phone.open(browser, base, helpers, A);
    page.on('dialog', (d) => d.accept());
    await context.setOffline(true);
    const unsent = await phone.record(page, { served: 9, note: 'app-02 unsent entry of A' });
    await context.clearCookies(); // A's session is gone before the entry could upload
    await context.setOffline(false);

    await phone.signInApp(page, base, helpers, B);
    await page.waitForSelector('h1:has-text("This phone is in use")', { timeout: 20000 });
    const text = await page.textContent('#screen');
    t.check('B is told whose entries are on the phone and what has to happen',
      text.includes(`This phone has entries from ${nameA} that haven’t uploaded. ${nameA} needs to sign in and upload them first.`), text.replace(/\s+/g, ' ').slice(0, 200));
    t.check('B gets a Sign out button and no way into the app', await page.isVisible('[data-slot="signOut"]') && !(await page.isVisible('#tabs')));

    // Trying to reach the entry form anyway leads back to the same screen.
    await phone.go(page, '#/new');
    await page.waitForTimeout(600);
    t.check('the entry form cannot be opened', (await page.textContent('#screen h1')).includes('This phone is in use'));
    await page.reload();
    await page.waitForSelector('h1:has-text("This phone is in use")', { timeout: 20000 });
    t.check('the phone stays locked after the app is opened again', true);

    const queued = await phone.all(page, 'outbox');
    const kept = (await phone.all(page, 'entries')).find((e) => e.id === unsent);
    t.check("A's unsent entry is still on the phone, untouched", queued.some((i) => i.id === unsent) && Boolean(kept) && kept.state === 'saved' && (await phone.setting(page, 'user')).id === a.id);
    t.check('nothing was uploaded, under either name', (await sql('select count(*)::int n from field.field_entry where id = ?', [unsent]))[0].n === 0);

    // B signs out; the phone goes back to waiting for A.
    await page.click('[data-slot="signOut"]');
    await page.waitForSelector('[data-slot="signIn"]:visible', { timeout: 15000 });
    t.check('Sign out works and leads to the sign-in screen', (await page.textContent('[data-slot="notice"]')).includes(`${nameA} can sign in now`), await page.textContent('[data-slot="notice"]'));
    t.check("signing out did not delete A's entry", (await phone.all(page, 'outbox')).some((i) => i.id === unsent));
    const signedOut = await page.evaluate(() => fetch('/app/api/bootstrap', { headers: { 'X-Requested-With': 'srca-app' } }).then((r) => r.status));
    t.check("B's session is really ended", signedOut === 401, String(signedOut));

    // A signs in again: the entry uploads, under A's name.
    await phone.signInApp(page, base, helpers, A);
    await page.waitForSelector(`h1:has-text("Hello, ${a.first_name}")`, { timeout: 20000 });
    const row = await phone.until(async () => (await sql('select recorded_by from field.field_entry where id = ?', [unsent]))[0]);
    t.check("when A signs in again, A's entry uploads under A's name", Boolean(row) && row.recorded_by === a.id, JSON.stringify(row));
    t.check('nothing from this phone was recorded under B', (await sql("select count(*)::int n from field.field_entry where recorded_by = ? and note like 'app-02 unsent%'", [b.id]))[0].n === 0);
    await context.close();
  }
});
