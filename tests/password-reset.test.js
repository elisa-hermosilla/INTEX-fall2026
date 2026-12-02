// Acceptance test: "Forgot your password" (v0.3, Phase 3).
//
//   Ask for a reset link, read it from the development email output, choose a
//   new password. The old password stops working, the new one works (with the
//   emailed sign-in code as usual), the link cannot be used twice, an earlier
//   link is cancelled by a newer one, other sessions are ended, a lockout is
//   cleared, and an unknown address gets exactly the same answer.
//
// It uses its own account, reset.test@example.org, so no demo password ever
// changes. The account is created on first run and left DEACTIVATED afterwards
// (it is not deleted, because the audit log keeps a reference to it).
//
// Needs EMAIL_MODE=dev: the link is read from crm.email_message, where dev
// mode saves the full text of every email instead of sending it.
//
// Usage: node tests/password-reset.test.js

const bcrypt = require('bcryptjs');
const { startApp, launch, signIn, knex } = require('./helpers');
const config = require('../src/config');

const EMAIL = 'reset.test@example.org';
const OLD_PASSWORD = `Old-password-${Date.now()}`;
const NEW_PASSWORD = `New-password-${Date.now()}`;
const SAME_MESSAGE = "If that email has an account, we've sent a link to reset the password.";

const results = [];
function check(name, ok, detail = '') {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

/** Creates (or re-opens) the test account with a known old password and the Viewer role. */
async function prepareUser() {
  const passwordHash = await bcrypt.hash(OLD_PASSWORD, 10);
  let user = await knex('staff_user').whereRaw('lower(email) = ?', [EMAIL]).first();
  if (user) {
    await knex('staff_user').where({ id: user.id }).update({ password_hash: passwordHash, is_active: true, must_change_password: false });
  } else {
    [user] = await knex('staff_user').insert({ first_name: 'Reset', last_name: 'Test', email: EMAIL, password_hash: passwordHash }).returning('*');
  }
  const viewer = await knex('role').where({ code: 'viewer' }).first('id');
  await knex('user_role').where({ user_id: user.id }).del();
  await knex('user_role').insert({ user_id: user.id, role_id: viewer.id });
  // Start clean: no old links, sessions, trusted devices or failed attempts.
  await knex('user_invite').where({ user_id: user.id }).del();
  await knex('trusted_device').where({ user_id: user.id }).del();
  await knex('sign_in').where({ user_id: user.id }).del();
  return user;
}

const resetEmails = () => knex('email_message').where({ to_email: EMAIL, email_type: 'password_reset' }).orderBy('id', 'desc');

async function latestLink() {
  const [row] = await resetEmails();
  const match = row && row.body.match(/https?:\/\/\S+\/reset-password\/[\w-]+/);
  return match ? match[0].replace(config.appBaseUrl, '') : null;
}

async function askForLink(page, base, address) {
  await page.goto(`${base}/forgot-password`);
  await page.fill('#email', address);
  await Promise.all([page.waitForNavigation(), page.click('button[type=submit]')]);
  // The email is sent in the background (so the answer takes the same time
  // for known and unknown addresses); give it a moment to be saved.
  await page.waitForTimeout(1500);
  return page.textContent('main');
}

async function tryPassword(page, base, password) {
  await page.goto(`${base}/sign-in`);
  await page.fill('#email', EMAIL);
  await page.fill('#password', password);
  await Promise.all([page.waitForNavigation(), page.click('button[type=submit]')]);
  return { url: page.url(), text: await page.textContent('main') };
}

async function main() {
  if (config.email.mode !== 'dev') throw new Error('This test needs EMAIL_MODE=dev.');
  const user = await prepareUser();
  const { base, close } = await startApp(3113);
  const browser = await launch();
  const page = await (await browser.newContext()).newPage();
  const other = await (await browser.newContext()).newPage(); // a second device, signed in before the reset

  try {
    // --- A second device is signed in with the old password and trusted.
    await signIn(other, base, EMAIL, OLD_PASSWORD);
    await other.goto(`${base}/admin`);
    check('Before the reset, the other device is signed in', new URL(other.url()).pathname === '/admin');

    // --- The sign-in page links to the form.
    await page.goto(`${base}/sign-in`);
    await Promise.all([page.waitForNavigation(), page.click('a[href="/forgot-password"]')]);
    check('Sign-in page links to Forgot your password', new URL(page.url()).pathname === '/forgot-password');

    // --- Ask twice. Both answers are the same page; the second link replaces the first.
    const before = (await resetEmails()).length;
    const answerKnown = await askForLink(page, base, EMAIL);
    const firstLink = await latestLink();
    await askForLink(page, base, EMAIL.toUpperCase()); // the address is not case sensitive
    const secondLink = await latestLink();
    check('A known address gets the neutral message', answerKnown.includes(SAME_MESSAGE));
    check('Each request sends one email with a link', (await resetEmails()).length === before + 2 && Boolean(firstLink) && Boolean(secondLink) && firstLink !== secondLink);

    const answerUnknown = await askForLink(page, base, `nobody-${Date.now()}@example.org`);
    check('An unknown address gets exactly the same page', answerUnknown.replace(/\s+/g, ' ') === answerKnown.replace(/\s+/g, ' '));

    await page.goto(base + firstLink);
    check('The earlier link was cancelled by the newer one', (await page.textContent('main')).includes('no longer works'));

    // --- Only the hash of the token is stored.
    const token = secondLink.split('/').pop();
    const stored = await knex('user_invite').where({ user_id: user.id, purpose: 'reset' }).orderBy('id', 'desc').first();
    check('The database holds a hash, not the token', stored.token_hash !== token && !JSON.stringify(stored).includes(token));

    // --- Lock the account with wrong passwords; the reset must lift the lock.
    for (let i = 0; i < 5; i += 1) await tryPassword(page, base, 'definitely-wrong-password');
    const locked = await tryPassword(page, base, OLD_PASSWORD);
    // v0.4 (SEC-08): a locked account answers exactly like a wrong password,
    // so the lock is read from the database, and the page must not sign in.
    const lockRow = await knex('staff_user').where({ id: user.id }).first('locked_until', 'failed_sign_ins');
    check('Five wrong passwords lock the account', new URL(locked.url).pathname === '/sign-in' && locked.text.includes('do not match') && lockRow.failed_sign_ins === 5 && new Date(lockRow.locked_until) > new Date());

    // --- Use the link. Password rules are enforced first.
    await page.goto(base + secondLink);
    await page.fill('#password', 'short');
    await page.fill('#confirm', 'short');
    await Promise.all([page.waitForNavigation(), page.click('button[type=submit]')]);
    check('A password that is too short is refused', (await page.textContent('main')).includes('at least'));

    await page.fill('#password', NEW_PASSWORD);
    await page.fill('#confirm', NEW_PASSWORD);
    await Promise.all([page.waitForNavigation(), page.click('button[type=submit]')]);
    check('The new password is accepted', (await page.textContent('main')).includes('Your password is changed'));

    // --- Afterwards.
    await page.goto(base + secondLink);
    check('The link cannot be used a second time', (await page.textContent('main')).includes('no longer works'));

    await other.goto(`${base}/admin`);
    check('The other device was signed out', new URL(other.url()).pathname === '/sign-in');
    // v0.4 (SEC-11): trusted devices are revoked (the row stays as a record) rather than deleted.
    check('Trusted devices were forgotten', Number((await knex('trusted_device').where({ user_id: user.id }).whereNull('revoked_at').count('* as n').first()).n) === 0);

    const oldTry = await tryPassword(page, base, OLD_PASSWORD);
    check('The old password no longer works', new URL(oldTry.url).pathname === '/sign-in' && oldTry.text.includes('do not match'));

    await signIn(page, base, EMAIL, NEW_PASSWORD);
    await page.goto(`${base}/admin`);
    check('The new password works (lockout cleared, emailed code still required)', new URL(page.url()).pathname === '/admin');

    const changed = await knex('email_message').where({ to_email: EMAIL, email_type: 'password_changed' }).orderBy('id', 'desc').first();
    check('A "your password was changed" email was sent', Boolean(changed) && Date.now() - new Date(changed.created_at || changed.sent_at).getTime() < 5 * 60 * 1000);

    const audits = await knex('audit_log').where({ record_id: String(user.id) }).whereIn('action', ['password_reset_requested', 'password_reset_completed']).andWhere('created_at', '>', knex.raw("now() - interval '10 minutes'")).select('action', 'summary');
    const failures = await knex('audit_log').where({ action: 'password_reset_failed' }).andWhere('created_at', '>', knex.raw("now() - interval '10 minutes'")).select('summary', 'changes');
    check('The audit log has the requests, the completed reset and the failed attempts', audits.filter((a) => a.action === 'password_reset_requested').length >= 2 && audits.some((a) => a.action === 'password_reset_completed') && failures.length >= 2);
    check('The token is never written to the audit log', !JSON.stringify([audits, failures]).includes(token));
  } finally {
    // Leave the test account closed: it cannot sign in until the next run.
    await knex('staff_user').where({ id: user.id }).update({ is_active: false });
    await knex('user_invite').where({ user_id: user.id }).del();
    await knex('trusted_device').where({ user_id: user.id }).del();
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
