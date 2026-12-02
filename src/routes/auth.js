// Sign-in for everyone (admin site and field app share one account system):
// email + password, then a 6-digit emailed code unless this device is trusted.
//
// Between the password step and the end of sign-in, the half-signed-in user
// is remembered in req.session.pending. They are not signed in (no
// req.session.userId) until every step has passed.

const express = require('express');
const knex = require('../db/knex');
const accounts = require('../services/accounts');
const passwordReset = require('../services/password-reset');
const audit = require('../services/audit');
const { findUser } = require('../middleware/auth');
const { signInLimit, resetRequestLimit, resetEmailLimit, anonymousCsrfToken, anonymousCsrfValid } = require('../middleware/security');

const router = express.Router();

const GENERIC_ERROR = 'That email and password do not match an active account.';

// Only allow redirects back into this site, and only in their plain form.
// The address is resolved first, so "/app/../admin/users" is treated as what
// a browser would really open ("/admin/users") before any rule looks at it.
function safeNext(value) {
  if (typeof value !== 'string' || value.length > 2000) return '';
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\') || /[\u0000-\u001f]/.test(value)) return '';
  let url;
  try {
    url = new URL(value, 'http://local.invalid');
  } catch {
    return '';
  }
  if (url.origin !== 'http://local.invalid') return '';
  const clean = url.pathname + url.search;
  return clean.startsWith('//') ? '' : clean;
}

const wantsApp = (next) => next === '/app' || next.startsWith('/app/');
const wantsAdmin = (next) => next === '/admin' || next.startsWith('/admin/');

// Which kind of session, and where to land: the field app keeps a 30-day
// session; the admin site an 8-hour one.
//
// The rule (v0.3): anyone with an admin-site role (Admin, Editor, Viewer)
// lands on /admin. Only people whose roles are Field staff alone land on
// /app/. Before v0.3 any "next" that started with /app won, so an admin who
// had once opened the field app's sign-in link was sent to the field app.
// Now a /app "next" is honored only for someone who really holds the Field
// staff role, which means they opened the field app themselves.
function destination(user, next) {
  if (!user.hasAdminAccess) return { kind: 'field', url: wantsApp(next) ? next : '/app/' };
  if (wantsApp(next) && user.hasFieldAccess) return { kind: 'field', url: next };
  return { kind: 'admin', url: wantsApp(next) ? '/admin' : next || '/admin' };
}

// Where someone who is ALREADY signed in should go when they open /sign-in,
// or null when they must sign in again first.
//
// The rule that prevents redirect loops (v0.4): only redirect to a place the
// current session is allowed to open. A 30-day field session is not accepted
// by the admin site, so for a field session asking for an admin page the
// answer is "show the sign-in page", never "redirect to /admin" (which would
// send them straight back here, forever).
function signedInDestination(req, next) {
  if (req.sessionKind === 'admin') return destination(req.user, next).url;
  // A field session.
  if (wantsAdmin(next) && req.user.hasAdminAccess) return null;
  // Field staff alone asking for /admin are sent there to get the plain
  // "Not allowed" page; everything else goes to the app.
  if (wantsAdmin(next)) return next;
  return wantsApp(next) ? next : '/app/';
}

function maskEmail(address) {
  const [name, domain] = address.split('@');
  return `${name[0]}•••@${domain}`;
}

const page = (res, view, locals) => res.render(`auth/${view}`, { error: null, notice: null, ...locals });

// ---------------------------------------------------------------- step 1
router.get('/sign-in', (req, res) => {
  const next = safeNext(req.query.next);
  if (req.user) {
    const url = signedInDestination(req, next);
    if (url) return res.redirect(url);
    // Signed in to the field app, asking for the admin site: same person,
    // so the email is filled in, but the password (and code) are asked again.
    return page(res, 'sign-in', { next, email: req.user.email, notice: 'Sign in again to open the admin site.' });
  }
  return page(res, 'sign-in', { next, email: '' });
});

router.post('/sign-in', signInLimit, async (req, res) => {
  const next = safeNext(req.body.next);
  const emailAddress = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const fail = (message, status = 401) => res.status(status).render('auth/sign-in', { next, email: emailAddress, error: message, notice: null });

  if (!emailAddress || !password) return fail('Enter your work email and password.', 400);

  const user = await findUser(knex.raw('lower(email) = ?', [emailAddress]));
  // Same message whether the email is unknown, inactive or the password is
  // wrong, so the form cannot be used to discover who has an account.
  if (!user || !user.is_active) return fail(GENERIC_ERROR);

  const { kind } = destination(user, next);
  if (await accounts.isLocked(user.id)) {
    await accounts.logFailure(req, user.id, 'locked', kind);
    return fail('This account is locked for 15 minutes after 5 failed attempts. Try again later or ask an SR&C admin.', 429);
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
    return res.status(410).render('error', { title: 'Link expired', heading: 'This link has expired', message: 'Invite links work once and last 72 hours. Ask an SR&C admin to send you a new one.' });
  }
  return page(res, 'set-password', { heading: 'Set your password', intro: 'Choose a password for your SR&C account. You will then sign in with your email, this password and an emailed code.', action: `/invite/${req.params.token}`, minLength: accounts.MIN_PASSWORD });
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

// ---------------------------------------------------------------- forgot password
// The same page is shown whether or not the address has an account, so the
// form cannot be used to discover who has one.
const RESET_SENT = {
  heading: 'Check your email',
  message: "If that email has an account, we've sent a link to reset the password. The link works for 60 minutes. If nothing arrives, check your spam folder or ask an SR&C admin.",
  linkHref: '/sign-in',
  linkText: 'Back to sign in',
};
const resetSent = (req, res) => res.render('auth/message', RESET_SENT);

const EXPIRED_FORM = (res) =>
  res.status(403).render('auth/message', { heading: 'This form has expired', message: 'For your security the form could not be sent. Please try again.', linkHref: '/forgot-password', linkText: 'Start again' });

router.get('/forgot-password', (req, res) => page(res, 'forgot-password', { email: '', csrf: anonymousCsrfToken(req) }));

// Order matters: the per-address limit answers with the same "check your
// email" page (and sends nothing), so being limited reveals nothing either.
router.post('/forgot-password', resetRequestLimit, resetEmailLimit(resetSent), async (req, res) => {
  if (!anonymousCsrfValid(req)) return EXPIRED_FORM(res);
  const emailAddress = String(req.body.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailAddress) || emailAddress.length > 254) {
    return res.status(400).render('auth/forgot-password', { email: emailAddress, csrf: anonymousCsrfToken(req), error: 'Enter your work email address, for example name@example.org.' });
  }
  await passwordReset.request(req, emailAddress);
  return resetSent(req, res);
});

const BAD_LINK = (res) =>
  res.status(410).render('auth/message', {
    heading: 'This link no longer works',
    message: 'Password reset links work once and last 60 minutes. This one has expired or was already used. You can ask for a new one.',
    linkHref: '/forgot-password',
    linkText: 'Send a new link',
    secondHref: '/sign-in',
    secondText: 'Back to sign in',
  });

const resetForm = (req, res, extra = {}) =>
  res.status(extra.error ? 400 : 200).render('auth/set-password', {
    heading: 'Choose a new password',
    intro: extra.error ? '' : 'Choose a new password for your SR&C account. You will be signed out everywhere else.',
    action: `/reset-password/${req.params.token}`,
    minLength: accounts.MIN_PASSWORD,
    csrf: anonymousCsrfToken(req),
    error: null,
    ...extra,
  });

// signInLimit on both: it slows guessing of tokens and keeps the audit log
// from being flooded with failed attempts.
router.get('/reset-password/:token', signInLimit, async (req, res) => {
  const found = await passwordReset.find(req.params.token);
  if (!found) {
    await passwordReset.logBadLink(req);
    return BAD_LINK(res);
  }
  // The token is in the address bar: keep it out of the Referer header.
  res.set('Referrer-Policy', 'no-referrer');
  return resetForm(req, res);
});

router.post('/reset-password/:token', signInLimit, async (req, res) => {
  if (!anonymousCsrfValid(req)) return EXPIRED_FORM(res);
  const found = await passwordReset.find(req.params.token);
  if (!found) {
    await passwordReset.logBadLink(req);
    return BAD_LINK(res);
  }
  const problem = accounts.passwordProblem(req.body.password, req.body.confirm);
  if (problem) return resetForm(req, res, { error: problem });
  try {
    await passwordReset.complete(req, found, req.body.password);
  } catch (err) {
    // Two submissions of the same link at once: the second one loses.
    if (err.code === 'LINK_USED') return BAD_LINK(res);
    throw err;
  }
  // This browser may itself hold one of the sessions that were just ended.
  delete req.session.pending;
  return res.render('auth/message', { heading: 'Your password is changed', message: 'Sign in with your email and new password. You will be asked for an emailed code as usual.', linkHref: '/sign-in', linkText: 'Go to sign in' });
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
