// Small helpers shared by the sign-in and accounts regression tests
// (sec-04, sec-08, sec-09, sec-10, sec-11, sec-14, users-access).
//
// Remember when writing these tests: sign-in, code entry and set-password
// links share one rate limit of 30 requests per 15 minutes per address, and
// each test file runs in its own process. Keep a file under that number.

module.exports = function accountsHelpers({ knex, sql }) {
  const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

  /** The newest saved email of a type for an address (dev mode keeps the full text). */
  const lastEmail = (to, type) => knex('email_message').where({ to_email: to, email_type: type }).orderBy('id', 'desc').first();
  const countEmails = async (to, type) => Number((await knex('email_message').where({ to_email: to, email_type: type }).count('* as n').first()).n);

  /** The 6-digit code in the newest sign-in email for an address. */
  async function lastCode(to) {
    const row = await lastEmail(to, 'mfa_code');
    return row ? (row.body.match(/\b\d{6}\b/) || [])[0] : null;
  }

  /** The path of the newest set-password link ('invite') or reset link ('password_reset') emailed to an address. */
  async function lastLink(to, type = 'invite') {
    const row = await lastEmail(to, type);
    const m = row && row.body.match(/\/(invite|reset-password)\/[\w-]+/);
    return m ? m[0] : null;
  }

  /** Waits until a new email of this type exists (reset emails are sent in the background). */
  async function waitForEmail(to, type, moreThan) {
    for (let i = 0; i < 40; i += 1) {
      if ((await countEmails(to, type)) > moreThan) return true;
      await sleep(100);
    }
    return false;
  }

  /** Password step only. Returns the response (302 to /sign-in/verify when the password was right). */
  async function passwordStep(c, email, password, next = '') {
    return c.post('/sign-in', { email, password, next, _csrf: await c.token('/sign-in') });
  }

  /** Code step, optionally ticking "Trust this device". */
  async function codeStep(c, email, { trust = false, code = null } = {}) {
    const form = { code: code || (await lastCode(email)), _csrf: await c.token('/sign-in/verify') };
    if (trust) form.trust = 'yes';
    return c.post('/sign-in/verify', form);
  }

  /** Asks for a "Forgot your password" link and returns its path once the email exists. */
  async function forgot(c, email) {
    const before = await countEmails(email, 'password_reset');
    const res = await c.post('/forgot-password', { email, _csrf: await c.token('/forgot-password') });
    const arrived = await waitForEmail(email, 'password_reset', before);
    return { res, link: arrived ? await lastLink(email, 'password_reset') : null };
  }

  /** Sets a password through a link page. */
  async function useLink(c, link, password, confirm = password) {
    const form = { password, _csrf: await tokenOf(c, link) };
    if (confirm !== undefined && confirm !== null) form.confirm = confirm;
    return c.post(link, form);
  }

  // The link pages are rate limited like sign-in, so the token is taken from
  // a page that is not (the same signed cookie serves every signed-out form).
  async function tokenOf(c) {
    return c.token('/forgot-password');
  }

  const userByEmail = async (email) => (await sql('select * from core.staff_user where lower(email) = lower(?)', [email]))[0];
  const roleId = async (code) => (await sql('select id from core.role where code = ?', [code]))[0].id;

  /** Creates an account straight in the database (no emails), with a known password and roles. */
  async function makeUser({ email, first = 'Test', last = 'Person', password = 'Correct-horse-42', roles = ['viewer'] }) {
    const accounts = require('../../src/services/accounts');
    const [user] = await knex('staff_user').insert({ first_name: first, last_name: last, email, password_hash: await accounts.hashPassword(password) }).returning('*');
    for (const code of roles) await knex('user_role').insert({ user_id: user.id, role_id: await roleId(code) });
    return { ...user, password };
  }

  return { sleep, lastEmail, countEmails, lastCode, lastLink, waitForEmail, passwordStep, codeStep, forgot, useLink, tokenOf, userByEmail, roleId, makeUser };
};
