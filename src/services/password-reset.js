// "Forgot your password": the person asks for a link, the link lets them
// choose a new password once.
//
// Security decisions, in one place:
//   - The link holds a long random token. Only its keyed hash is stored
//     (core.user_invite, purpose 'reset'), so a copy of the database cannot
//     be used to reset anyone's password. The token is never logged.
//   - A link lasts 60 minutes and works once. Asking again cancels the
//     person's earlier unused links.
//   - The caller always shows the same message, whether or not the address
//     has an account, so the form cannot be used to find out who works here.
//     For the same reason nothing here waits for the email to be sent.
//   - Deactivated users get no email.
//   - A finished reset signs the person out everywhere, forgets their trusted
//     devices and clears a lockout. They still need the emailed code to sign in.

const config = require('../config');
const knex = require('../db/knex');
const email = require('../email');
const { render } = require('../email/render');
const accounts = require('./accounts');
const audit = require('./audit');

const RESET_MINUTES = 60;

/** Emails a reset link if the address belongs to an active user. Never says which. */
async function request(req, emailAddress) {
  const user = await knex('staff_user').whereRaw('lower(email) = ?', [emailAddress]).andWhere({ is_active: true }).first();
  if (!user) return;

  const token = accounts.randomToken();
  await knex.transaction(async (trx) => {
    // Cancel earlier unused links, so only the newest email works.
    await trx('user_invite').where({ user_id: user.id, purpose: 'reset' }).whereNull('used_at').update({ used_at: trx.fn.now() });
    await trx('user_invite').insert({
      user_id: user.id,
      purpose: 'reset',
      token_hash: accounts.hashToken(token),
      expires_at: new Date(Date.now() + RESET_MINUTES * 60 * 1000),
    });
    await audit.log(req, { action: 'password_reset_requested', table: 'core.staff_user', recordId: user.id, userId: user.id, summary: `A password reset link was requested for ${user.first_name} ${user.last_name}`, trx });
  });

  // Not awaited on purpose: building and sending the email must not make
  // "this address has an account" answer more slowly than "it does not".
  // send() never throws; the catch covers the template step.
  render('password_reset', {
    name: user.first_name,
    resetUrl: `${config.appBaseUrl}/reset-password/${token}`,
    expiresMinutes: RESET_MINUTES,
  })
    .then((message) => email.send({ to: user.email, ...message, type: 'password_reset', storedBody: 'Password reset link (not stored).' }))
    .catch((err) => console.error(`Password reset email failed: ${err.message}`));
}

/** The unused, unexpired reset link for this token, with its (active) user. Null otherwise. */
async function find(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
  const row = await knex('user_invite')
    .where({ token_hash: accounts.hashToken(token), purpose: 'reset' })
    .whereNull('used_at')
    .andWhere('expires_at', '>', knex.fn.now())
    .first();
  if (!row) return null;
  const user = await knex('staff_user').where({ id: row.user_id, is_active: true }).first();
  return user ? { link: row, user } : null;
}

/** Records an attempt to use a link that is unknown, expired or already used. */
async function logBadLink(req) {
  await audit.log(req, { action: 'password_reset_failed', table: 'core.user_invite', userId: null, summary: 'A password reset link that is unknown, expired or already used was opened' });
}

/** Saves the new password and shuts every door the old one opened. */
async function complete(req, { link, user }, password) {
  const passwordHash = await accounts.hashPassword(password);
  const sessions = [];

  await knex.transaction(async (trx) => {
    // Claim the link first: if two requests race, only one gets a row back.
    const claimed = await trx('user_invite').where({ id: link.id }).whereNull('used_at').update({ used_at: trx.fn.now() });
    if (!claimed) throw Object.assign(new Error('link already used'), { code: 'LINK_USED' });

    await trx('staff_user').where({ id: user.id }).update({ password_hash: passwordHash, must_change_password: false });

    // Sign out everywhere: mark each live sign-in ended and collect its
    // session id so the stored session can be deleted.
    const live = await trx('sign_in').where({ user_id: user.id, outcome: 'success' }).whereNull('ended_at').select('id', 'session_sid');
    if (live.length) await trx('sign_in').whereIn('id', live.map((r) => r.id)).update({ ended_at: trx.fn.now(), end_reason: 'password_reset' });
    sessions.push(...live.map((r) => r.session_sid).filter(Boolean));

    // "Trust this device" must not outlive the password it was earned with.
    await trx('trusted_device').where({ user_id: user.id }).del();

    // A marker row. accounts.isLocked counts wrong passwords since the last
    // success OR reset, so this is what lifts a lockout.
    await trx('sign_in').insert({ user_id: user.id, app: 'admin', outcome: 'password_reset', ip: req.ip, ended_at: trx.fn.now() });

    await audit.log(req, { action: 'password_reset_completed', table: 'core.staff_user', recordId: user.id, userId: user.id, summary: `${user.first_name} ${user.last_name} reset their password with an emailed link`, trx });
  });

  if (sessions.length) await knex.withSchema('public').table('session').whereIn('sid', sessions).del();

  await email.send({ to: user.email, ...(await render('password_changed', { name: user.first_name })), type: 'password_changed' });
}

module.exports = { request, find, complete, logBadLink, RESET_MINUTES };
