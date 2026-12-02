// Set-password links: the link lets its holder choose a new password, once.
// Two kinds share this file and every rule in it (v0.4, SEC-04):
//   'reset'   asked for on the "Forgot your password" page (60 minutes)
//   'invite'  sent by an admin, for a new account or a forgotten password (72 hours)
//
// Before v0.4 only 'reset' followed these rules; the admin-sent link was a
// separate, weaker copy (older links kept working, nothing was signed out).
// Now both kinds go through the same three functions: issue, find, complete.
//
// Security decisions, in one place:
//   - The link holds a long random token. Only its keyed hash is stored
//     (core.user_invite), so a copy of the database cannot be used to set
//     anyone's password. The token is never logged.
//   - A link works once. Sending a new link cancels the person's earlier
//     unused links of that kind. Using any link, or changing the password any
//     other way, cancels every other link the person has.
//   - Setting a password with a link signs the person out everywhere, forgets
//     their trusted devices, clears a lockout and emails them "your password
//     was changed". They still need the emailed code to sign in.
//   - A deactivated user cannot use a link, and gets no email.
//   - For "Forgot your password" the caller always shows the same message,
//     whether or not the address has an account, and every request costs the
//     same one password-hash comparison, so neither the page nor its timing
//     can be used to find out who works here (SEC-08).

const config = require('../config');
const knex = require('../db/knex');
const email = require('../email');
const { render } = require('../email/render');
const accounts = require('./accounts');
const audit = require('./audit');

const RESET_MINUTES = 60;
const INVITE_HOURS = 72;
const PURPOSES = ['reset', 'invite'];

/**
 * Creates a link for a user and returns its token (the caller emails it).
 *
 * The user's row is locked first. Without that, two requests at the same
 * moment each cancelled the links they could see, then each added one, and
 * both links worked (v0.4, Phase 5: "two requests at once leave one working link").
 */
async function issue(trx, userId, purpose, { minutes, createdBy = null }) {
  await trx('staff_user').where({ id: userId }).forUpdate().first('id');
  await trx('user_invite').where({ user_id: userId, purpose }).whereNull('used_at').update({ used_at: trx.fn.now() });
  const token = accounts.randomToken();
  await trx('user_invite').insert({ user_id: userId, purpose, token_hash: accounts.hashToken(token), expires_at: new Date(Date.now() + minutes * 60 * 1000), created_by: createdBy });
  return token;
}

/** "Forgot your password": emails a reset link if the address belongs to an active user. Never says which. */
async function request(req, emailAddress) {
  const work = async () => {
    const user = await knex('staff_user').whereRaw('lower(email) = ?', [emailAddress]).andWhere({ is_active: true }).first();
    if (!user) return;
    const token = await knex.transaction(async (trx) => {
      const made = await issue(trx, user.id, 'reset', { minutes: RESET_MINUTES });
      await audit.log(req, { action: 'password_reset_requested', table: 'core.staff_user', recordId: user.id, userId: user.id, summary: `A password reset link was requested for ${user.first_name} ${user.last_name}`, trx });
      return made;
    });

    // Not awaited on purpose: building and sending the email must not make
    // "this address has an account" answer more slowly than "it does not".
    // send() never throws; the catch covers the template step.
    render('password_reset', { name: user.first_name, resetUrl: `${config.appBaseUrl}/reset-password/${token}`, expiresMinutes: RESET_MINUTES })
      .then((message) => email.send({ to: user.email, ...message, type: 'password_reset', storedBody: 'Password reset link (not stored).' }))
      .catch((err) => console.error(`Password reset email failed: ${err.message}`));
  };
  // One hash comparison for every request, known address or not, running
  // alongside the database work. It takes far longer than the few queries
  // above, so the total time is the same either way (SEC-08).
  await Promise.all([accounts.dummyCheck(emailAddress), work()]);
}

/**
 * An admin sends a set-password link (a new account, an expired invite or a
 * forgotten password). Returns the result of email.send, { ok }, so the
 * admin can be told when the email could not be sent.
 */
async function sendInvite(user, createdBy) {
  const token = await knex.transaction((trx) => issue(trx, user.id, 'invite', { minutes: INVITE_HOURS * 60, createdBy }));
  const message = await render('invite', { firstName: user.first_name, link: `${config.appBaseUrl}/invite/${token}`, hours: INVITE_HOURS });
  return email.send({ to: user.email, ...message, sentByUserId: createdBy, storedBody: 'Invite link (not stored).' });
}

/** True for something that could be one of our tokens (so nonsense never reaches the database). */
const looksLikeToken = (token) => typeof token === 'string' && /^[A-Za-z0-9_-]{20,200}$/.test(token);

/**
 * The unused, unexpired link of this kind for this token, with its user:
 * { link, user }. Null when there is none. A deactivated user's link is
 * returned with `inactive: true` so the page can say why it cannot be used.
 */
async function find(token, purpose) {
  if (!looksLikeToken(token) || !PURPOSES.includes(purpose)) return null;
  const link = await knex('user_invite').where({ token_hash: accounts.hashToken(token), purpose }).whereNull('used_at').andWhere('expires_at', '>', knex.fn.now()).first();
  if (!link) return null;
  const user = await knex('staff_user').where({ id: link.user_id }).first();
  if (!user) return null;
  return { link, user, inactive: !user.is_active };
}

/** Records an attempt to use a link that is unknown, expired or already used. */
async function logBadLink(req, purpose = 'reset') {
  await audit.log(req, { action: 'password_reset_failed', table: 'core.user_invite', userId: null, summary: `A ${purpose === 'invite' ? 'set-password' : 'password reset'} link that is unknown, expired or already used was opened` });
}

/**
 * Saves the new password and shuts every door the old one opened.
 * Throws an error with code LINK_USED when another request used the link
 * first, or ACCOUNT_INACTIVE when the user was deactivated meanwhile.
 */
async function complete(req, { link, user }, password) {
  const passwordHash = await accounts.hashPassword(password);
  const fail = (code) => Object.assign(new Error(code), { code });

  const sessions = await knex.transaction(async (trx) => {
    // Lock the user and look again: the answer to "is this person active?"
    // must be the one that holds when the password is written.
    const current = await trx('staff_user').where({ id: user.id }).forUpdate().first('is_active');
    if (!current || !current.is_active) throw fail('ACCOUNT_INACTIVE');

    // Claim the link: if two requests race, only one gets a row back.
    const claimed = await trx('user_invite').where({ id: link.id }).whereNull('used_at').update({ used_at: trx.fn.now() });
    if (!claimed) throw fail('LINK_USED');

    // New password; lockout cleared; every other unused link cancelled.
    await accounts.setPassword(trx, user.id, passwordHash);

    // Sign out everywhere, and "trust this device" must not outlive the
    // password it was earned with.
    const sids = await accounts.endAllSignIns(trx, user.id, { reason: 'password_reset' });
    await accounts.revokeTrustedDevices(user.id, trx);

    const how = link.purpose === 'invite' ? 'set their password with a link an admin sent' : 'reset their password with an emailed link';
    await audit.log(req, { action: 'password_reset_completed', table: 'core.staff_user', recordId: user.id, userId: user.id, summary: `${user.first_name} ${user.last_name} ${how}`, trx });
    return sids;
  });

  await accounts.dropSessions(sessions);
  await email.send({ to: user.email, ...(await render('password_changed', { name: user.first_name })), type: 'password_changed' });
}

module.exports = { request, sendInvite, find, complete, logBadLink, RESET_MINUTES, INVITE_HOURS };
