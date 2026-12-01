// Sign-in for everyone (admin site and field app share one account system):
// email + password, then a 6-digit emailed code unless this device is trusted.
//
// Between the password step and the end of sign-in, the half-signed-in user
// is remembered in req.session.pending. They are not signed in (no
// req.session.userId) until every step has passed.

const express = require('express');
const knex = require('../db/knex');
const accounts = require('../services/accounts');
const audit = require('../services/audit');
const { findUser } = require('../middleware/auth');
const { signInLimit } = require('../middleware/security');

const router = express.Router();

const GENERIC_ERROR = 'That email and password do not match an active account.';

// Only allow redirects back into this site.
function safeNext(value) {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && !value.includes('\\') ? value : '';
}

// Which kind of session, and where to land: the field app keeps a 30-day
// session; the admin site an 8-hour one. Field staff always go to the app.
function destination(user, next) {
  if (next.startsWith('/app') || !user.hasAdminAccess) return { kind: 'field', url: next.startsWith('/app') ? next : '/app/' };
  return { kind: 'admin', url: next || '/admin' };
}

function maskEmail(address) {
  const [name, domain] = address.split('@');
  return `${name[0]}•••@${domain}`;
}

const page = (res, view, locals) => res.render(`auth/${view}`, { error: null, ...locals });

// ---------------------------------------------------------------- step 1
router.get('/sign-in', (req, res) => {
  const next = safeNext(req.query.next);
  if (req.user) return res.redirect(destination(req.user, next).url);
  return page(res, 'sign-in', { next, email: '' });
});

router.post('/sign-in', signInLimit, async (req, res) => {
  const next = safeNext(req.body.next);
  const emailAddress = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const fail = (message, status = 401) => res.status(status).render('auth/sign-in', { next, email: emailAddress, error: message });

  if (!emailAddress || !password) return fail('Enter your work email and password.', 400);

  const user = await findUser(knex.raw('lower(email) = ?', [emailAddress]));
  // Same message whether the email is unknown, inactive or the password is
  // wrong, so the form cannot be used to discover who has an account.
  if (!user || !user.is_active) return fail(GENERIC_ERROR);

  const { kind } = destination(user, next);
  if (await accounts.isLocked(user.id)) {
    await accounts.logFailure(req, user.id, 'locked', kind);
    return fail('This account is locked for 15 minutes after 5 failed attempts. Try again later or ask an SRCA admin.', 429);
  }
  if (!(await accounts.checkPassword(password, user.password_hash))) {
    await accounts.logFailure(req, user.id, 'bad_password', kind);
    return fail(GENERIC_ERROR);
  }

  req.session.pending = { userId: user.id, next, mfaPassed: false };
  if (await accounts.isTrustedDevice(req, user.id)) {
    req.session.pending.mfaPassed = true;
    return finish(req, res, user);
  }
  await accounts.sendMfaCode(user);
  return res.redirect('/sign-in/verify');
});

// ---------------------------------------------------------------- step 2
async function pendingUser(req) {
  const pending = req.session && req.session.pending;
  if (!pending) return null;
  return findUser({ id: pending.userId, is_active: true });
}

router.get('/sign-in/verify', async (req, res) => {
  const user = await pendingUser(req);
  if (!user) return res.redirect('/sign-in');
  return page(res, 'verify', { maskedEmail: maskEmail(user.email), wait: await accounts.resendWait(user.id), notice: req.query.sent ? 'A new code is on its way.' : null });
});

router.post('/sign-in/verify', signInLimit, async (req, res) => {
  const user = await pendingUser(req);
  if (!user) return res.redirect('/sign-in');
  const result = await accounts.checkMfaCode(user.id, String(req.body.code || '').replace(/\s/g, ''));
  if (result !== 'ok') {
    await accounts.logFailure(req, user.id, 'bad_code', destination(user, req.session.pending.next).kind);
    return res.status(401).render('auth/verify', {
      maskedEmail: maskEmail(user.email),
      wait: await accounts.resendWait(user.id),
      notice: null,
      error: result === 'expired' ? 'That code has expired or was tried too many times. Send a new code.' : 'That code is not right. Check the email and try again.',
    });
  }
  req.session.pending.mfaPassed = true;
  if (req.body.trust === 'yes') await accounts.trustDevice(req, res, user.id);
  return finish(req, res, user);
});

router.post('/sign-in/resend', signInLimit, async (req, res) => {
  const user = await pendingUser(req);
  if (!user) return res.redirect('/sign-in');
  if ((await accounts.resendWait(user.id)) === 0) await accounts.sendMfaCode(user);
  return res.redirect('/sign-in/verify?sent=1');
});

// ---------------------------------------------------------------- finishing
// Called once the password and (if needed) the code have passed. A user
// with an admin-set temporary password must choose their own first.
async function finish(req, res, user) {
  const pending = req.session.pending;
  if (!pending || !pending.mfaPassed) return res.redirect('/sign-in');
  if (user.must_change_password) return res.redirect('/change-password');
  const { kind, url } = destination(user, pending.next || '');
  await accounts.startSession(req, user, kind);
  return res.redirect(url);
}

router.get('/change-password', async (req, res) => {
  const user = await pendingUser(req);
  if (!user || !req.session.pending.mfaPassed) return res.redirect('/sign-in');
  return page(res, 'set-password', { heading: 'Choose a new password', intro: 'Your account was set up with a temporary password. Choose your own to finish signing in.', action: '/change-password', minLength: accounts.MIN_PASSWORD });
});

router.post('/change-password', async (req, res) => {
  const user = await pendingUser(req);
  if (!user || !req.session.pending.mfaPassed) return res.redirect('/sign-in');
  const problem = accounts.passwordProblem(req.body.password, req.body.confirm);
  if (problem) {
    return res.status(400).render('auth/set-password', { heading: 'Choose a new password', intro: '', action: '/change-password', minLength: accounts.MIN_PASSWORD, error: problem });
  }
  await knex('staff_user').where({ id: user.id }).update({ password_hash: await accounts.hashPassword(req.body.password), must_change_password: false });
  await audit.log(req, { action: 'update', table: 'core.staff_user', recordId: user.id, userId: user.id, summary: `${user.name} replaced their temporary password` });
  await accounts.sendAccountReady(user);
  return finish(req, res, { ...user, must_change_password: false });
});

// ---------------------------------------------------------------- invites
router.get('/invite/:token', async (req, res) => {
  const invite = await accounts.findInvite(req.params.token);
  if (!invite) {
    return res.status(410).render('error', { title: 'Link expired', heading: 'This link has expired', message: 'Invite links work once and last 72 hours. Ask an SRCA admin to send you a new one.' });
  }
  return page(res, 'set-password', { heading: 'Set your password', intro: 'Choose a password for your SRCA account. You will then sign in with your email, this password and an emailed code.', action: `/invite/${req.params.token}`, minLength: accounts.MIN_PASSWORD });
});

router.post('/invite/:token', signInLimit, async (req, res) => {
  const invite = await accounts.findInvite(req.params.token);
  if (!invite) return res.redirect(`/invite/${req.params.token}`);
  const problem = accounts.passwordProblem(req.body.password, req.body.confirm);
  if (problem) {
    return res.status(400).render('auth/set-password', { heading: 'Set your password', intro: '', action: `/invite/${req.params.token}`, minLength: accounts.MIN_PASSWORD, error: problem });
  }
  const user = await knex('staff_user').where({ id: invite.user_id }).first();
  await knex.transaction(async (trx) => {
    await trx('staff_user').where({ id: user.id }).update({ password_hash: await accounts.hashPassword(req.body.password), must_change_password: false });
    await trx('user_invite').where({ id: invite.id }).update({ used_at: trx.fn.now() });
    await audit.log(req, { action: 'update', table: 'core.staff_user', recordId: user.id, userId: user.id, summary: `${user.first_name} ${user.last_name} set their password from an invite link`, trx });
  });
  await accounts.sendAccountReady(user);
  return res.render('auth/message', { heading: 'Your password is set', message: 'Your account is ready. Sign in with your email and new password.', linkHref: '/sign-in', linkText: 'Go to sign in' });
});

// ---------------------------------------------------------------- sign out
router.post('/sign-out', async (req, res) => {
  const signInId = req.session && req.session.signInId;
  if (signInId) await accounts.endSignIn(signInId, { reason: 'signed_out' });
  if (!req.session) return res.redirect('/sign-in');
  return req.session.destroy(() => {
    res.clearCookie('srca.sid');
    res.redirect('/sign-in');
  });
});

module.exports = router;
