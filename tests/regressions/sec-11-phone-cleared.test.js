// SEC-11 (field app part): when a field session is ended from somewhere else
// (an admin ends it because the phone was lost, the password is reset, or
// the account is deactivated), the phone clears the worker's saved data the
// next time it reaches the server.
//
// Before v0.4 the worker's entries, change requests and project list stayed
// readable in the phone's storage; only the app's own Sign out cleared them.
//
// What must hold:
//   - the API tells the phone that the session was ended, and why;
//   - history, the project list and the worker's name are cleared;
//   - anything that had not uploaded is KEPT (it must never be lost), and
//     uploads under the same worker once they sign in again.

const t = require('./lib')(__filename);
const phone = require('./phone');

t.run(async ({ base, launch, helpers, sql, client, signIn }) => {
  const accounts = require('../../src/services/accounts');
  const browser = await launch();
  const user = (await sql("select id from core.staff_user where email = 'field.demo@example.org'"))[0];
  const admin = (await sql("select id from core.staff_user where email = 'admin.demo@example.org'"))[0];
  const liveSignIn = async () => (await sql("select id from core.sign_in where user_id = ? and ended_at is null and app = 'field' order by id desc limit 1", [user.id]))[0].id;

  // ---------------------------------------------------------------- the API says why
  const api = client();
  await signIn(api, 'field.demo@example.org', { next: '/app/' });
  const boot = () => api.send('GET', '/app/api/bootstrap', { headers: { 'x-requested-with': 'srca-app' } });
  t.check('a live session gets the bootstrap', (await boot()).status === 200);
  await accounts.endSignIn(await liveSignIn(), { reason: 'revoked', endedBy: admin.id });
  const firstAnswer = await boot();
  const secondAnswer = await boot();
  t.check('after an admin ends the session, the API answers 401 with ended: "revoked"', firstAnswer.status === 401 && JSON.parse(firstAnswer.text).ended === 'revoked', `${firstAnswer.status} ${firstAnswer.text}`);
  t.check('it says so again on the next try (in case the first answer was lost on the way)', secondAnswer.status === 401 && JSON.parse(secondAnswer.text).ended === 'revoked', secondAnswer.text);
  const stranger = await client().send('GET', '/app/api/bootstrap', { headers: { 'x-requested-with': 'srca-app' } });
  t.check('someone who never signed in gets a plain 401, with no "ended"', stranger.status === 401 && !('ended' in JSON.parse(stranger.text)), stranger.text);
  const forged = await client().send('GET', '/app/api/bootstrap', { headers: { 'x-requested-with': 'srca-app', cookie: 'srca.sid=s%3Amade-up-session.bm90LWEtcmVhbC1zaWduYXR1cmU' } });
  t.check('a made-up session cookie learns nothing', forged.status === 401 && !('ended' in JSON.parse(forged.text)), forged.text);

  // ---------------------------------------------------------------- the phone is cleared
  const { context, page } = await phone.open(browser, base, helpers, 'field.demo@example.org');
  page.on('dialog', (d) => d.accept());
  const history = await phone.all(page, 'entries');
  t.check('the phone holds the worker\'s history, name and project list', history.length > 0 && (await phone.setting(page, 'user')).name === 'John Sade' && (await phone.all(page, 'lookups')).length === 1, `${history.length} entries`);

  // An entry recorded with no signal, with a person, that has not uploaded.
  await context.setOffline(true);
  const unsent = await phone.record(page, { served: 6, note: 'sec-11 unsent entry' });

  // The phone is reported lost: an admin ends the sign-in.
  await accounts.endSignIn(await liveSignIn(), { reason: 'revoked', endedBy: admin.id });

  // The next time the phone reaches the server:
  await context.setOffline(false);
  await page.waitForSelector('h1:has-text("Sign in to start")', { timeout: 30000 });
  t.check('the app goes to the sign-in screen', true);
  const notice = await phone.until(async () => { const text = (await page.textContent('[data-slot="notice"]')).trim(); return text || null; }, 10);
  t.check('with a short explanation', /An SR&C admin ended the sign-in on this phone/.test(notice || '') && /Entries that had not uploaded are still on this phone/.test(notice || ''), notice);
  await page.waitForSelector('[data-slot="signIn"]:visible', { timeout: 15000 });

  const left = await phone.all(page, 'entries');
  t.check('the history is gone from the phone', left.length === 1 && left[0].id === unsent, `${left.length} entries left`);
  t.check('the worker\'s name and the project list are gone', (await phone.setting(page, 'user')) === undefined && (await phone.all(page, 'lookups')).length === 0 && (await phone.setting(page, 'lastSyncAt')) === undefined);
  t.check('thumbnails and change requests of the history are gone', (await phone.all(page, 'thumbs')).length === 0 && (await phone.all(page, 'requests')).length === 0);
  const queue = await phone.all(page, 'outbox');
  t.check('the entry that had not uploaded is KEPT, still queued', queue.length === 1 && queue[0].id === unsent && left[0].note === 'sec-11 unsent entry' && left[0].peopleServed === 6, JSON.stringify(queue));
  t.check('only the owner\'s id is kept with it (so it cannot upload under anyone else)', JSON.stringify(await phone.setting(page, 'owner')) === JSON.stringify({ id: user.id }), JSON.stringify(await phone.setting(page, 'owner')));
  t.check('nothing was uploaded by the ended session', (await sql('select count(*)::int n from field.field_entry where id = ?', [unsent]))[0].n === 0);

  await page.reload();
  await page.waitForSelector('h1:has-text("Sign in to start")', { timeout: 20000 });
  t.check('opening the app again still shows the sign-in screen, not the old data', (await phone.all(page, 'entries')).length === 1);

  // The worker signs in again: the kept entry uploads under their name, and the history comes back.
  await phone.signInApp(page, base, helpers, 'field.demo@example.org');
  await page.waitForSelector('h1:has-text("Hello, John")', { timeout: 20000 });
  const row = await phone.until(async () => (await sql('select recorded_by, people_served from field.field_entry where id = ?', [unsent]))[0], 40);
  t.check('after signing in again, the kept entry uploads under the same worker', Boolean(row) && row.recorded_by === user.id && row.people_served === 6, JSON.stringify(row));
  t.check('and the history is loaded again', (await phone.all(page, 'entries')).length > 1 && (await phone.setting(page, 'owner')) === undefined);

  // ---------------------------------------------------------------- deactivated account
  await phone.until(async () => (await phone.all(page, 'outbox')).length === 0);
  await sql('update core.staff_user set is_active = false where id = ?', [user.id]);
  await page.evaluate(() => self.SRCA.sync.run());
  await page.waitForSelector('h1:has-text("Sign in to start")', { timeout: 30000 });
  const deactivated = await phone.until(async () => { const text = (await page.textContent('[data-slot="notice"]')).trim(); return text || null; }, 10);
  t.check('a deactivated account also clears the phone, and says why', /This account was deactivated/.test(deactivated || '') && (await phone.all(page, 'entries')).length === 0 && (await phone.setting(page, 'user')) === undefined, deactivated);
  await sql('update core.staff_user set is_active = true where id = ?', [user.id]);

  // ---------------------------------------------------------------- an ordinary expiry does NOT clear the phone
  // (The second demo worker uses Pijin; the test helper reads the English screens.)
  await sql("update core.staff_user set preferred_language = 'en' where email = 'field2.demo@example.org'");
  const second = await phone.open(browser, base, helpers, 'field2.demo@example.org');
  const before = (await phone.all(second.page, 'entries')).length;
  await second.context.clearCookies(); // the session simply is not there any more
  // Let a sync that started before the cookies went finish, then run a new one.
  await second.page.evaluate(() => self.SRCA.sync.run());
  const result = await second.page.evaluate(() => self.SRCA.sync.run());
  await second.page.waitForTimeout(1000);
  t.check('a session that simply ran out asks for a sign-in but keeps the worker\'s data on the phone (they can go on working offline)',
    result.needSignIn === true && !result.cleared && before > 0 && (await phone.all(second.page, 'entries')).length === before && Boolean(await phone.setting(second.page, 'user')), JSON.stringify(result));
});
