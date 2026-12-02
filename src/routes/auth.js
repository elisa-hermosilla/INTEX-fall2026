// Sign-in for everyone (admin site and field app share one account system):
// email + password, then a 6-digit emailed code unless this device is trusted.
//
// Between the password step and the end of sign-in, the half-signed-in user
// is remembered in req.session.pending. They are not signed in (no
// req.session.userId) until every step has passed.

const express = require('express');
const knex = require('../db/knex');
const accounts = require('../services/accounts');
const links = require('../services/password-reset');
const audit = require('../services/audit');
const v = require('../validation');
const { findUser } = require('../middleware/auth');
const { signInLimit, resetPageLimit, resetRequestLimit, resetEmailLimit } = require('../middleware/security');

const router = express.Router();

// One answer for an unknown address, a deactivated account, a wrong password
// AND a locked account (v0.4, SEC-08). Before, the lock had its own message
// and status, which told an outsider that the address was a real account.
// The sentence about the lock is part of the one message, so a person who
// really is locked out still learns why, and nothing is given away.
const GENERIC_ERROR = `That email and password do not match an active account. After 5 wrong tries, an account is locked for ${accounts.LOCK_MINUTES} minutes.`;

// These pages hold passwords, codes and one-time links. They must never be
// kept by the browser or a shared cache (the Back button after sign-out,
// a computer several people use), so every answer says "do not store".
router.use(['/sign-in', '/forgot-password', '/reset-password', '/invite', '/change-password'], (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
// A set-password link has its token in the address bar: keep it out of the
// Referer header on every answer under these two addresses.
router.use(['/reset-password', '/invite'], (req, res, next) => {
  res.set('Referrer-Policy', 'no-referrer');
  next();
});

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
  const typed = v.email(req.body.email);
  // A password is text. Anything else (password[x]=1) is simply not one.
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const fail = (message, status = 401) => res.status(status).render('auth/sign-in', { next, email: typed.value.slice(0, 254), error: message, notice: null });

  if (!typed.value || !password) return fail('Enter your work email and password.', 400);

  // Every path below compares the typed password with exactly one hash (a
  // dummy one when there is no account to check), so the answer takes the
  // same time whether or not the address has an account (SEC-08).
  const user = typed.error ? null : await findUser(knex.raw('lower(email) = ?', [typed.value]));
  if (!user || !user.is_active) {
    await accounts.dummyCheck(password);
    // Wrong sign-ins for addresses with no account used to be recorded
    // nowhere (SEC-14). The typed address is kept (it is how an admin spots
    // someone guessing); the typed password never is.
    await audit.log(req, {
      action: 'sign_in_failed',
      table: 'core.staff_user',
      recordId: user ? user.id : null,
      userId: null,
      summary: user ? `Failed sign-in for the deactivated account of ${user.name}` : 'Failed sign-in for an address that has no account',
      changes: user ? null : { email: typed.error ? '(not an email address)' : typed.value },
    });
    return fail(GENERIC_ERROR);
  }

  const { kind } = destination(user, next);
  // Take one of the five places BEFORE comparing (see accounts.reserveAttempt).
  const place = await accounts.reserveAttempt(user.id);
  if (place === null) {
    // Locked. The password is not looked at, and nothing about the lock
    // changes, so trying again cannot keep the account locked.
    await accounts.dummyCheck(password);
    await accounts.logFailure(req, user.id, 'locked', kind);
    return fail(GENERIC_ERROR);
  }
  if (!(await accounts.checkPassword(password, user.password_hash))) {
    await accounts.logFailure(req, user.id, 'bad_password', kind);
    return fail(GENERIC_ERROR);
  }
  await accounts.releaseAttempt(user.id, place);

  req.session.pending = { userId: user.id, next, mfaPassed: false, pw: accounts.passwordFingerprint(user) };
  if (await accounts.isTrustedDevice(req, user.id)) {
    req.session.pending.mfaPassed = true;
    return finish(req, res, user);
  }
  const code = await accounts.sendMfaCode(user);
  if (code.failed) req.session.pending.notice = 'failed';
  return res.redirect('/sign-in/verify');
});

// ---------------------------------------------------------------- step 2
// The half-signed-in user, or null. A pending sign-in is dropped when the
// account was deactivated, or when the password has changed since it was
// typed: someone who passed the OLD password just before a reset must not be
// able to finish with a fresh code (v0.4, SEC-14).
async function pendingUser(req) {
  const pending = req.session && req.session.pending;
  if (!pending || !v.toId(pending.userId)) return null;
  const user = await findUser({ id: pending.userId, is_active: true });
  if (!user || pending.pw !== accounts.passwordFingerprint(user)) {
    delete req.session.pending;
    return null;
  }
  return user;
}

// What the last step left to say on the code page. Kept in the session and
// shown once, so "a new code is on its way" appears only when a code really
// was sent (before, adding ?sent=1 to the address was enough).
function verifyMessages(req) {
  const what = req.session.pending.notice;
  delete req.session.pending.notice;
  if (what === 'failed') return { error: "We couldn't send the code. Try again.", sendFailed: true };
  if (what === 'sent') return { notice: 'A new code is on its way.' };
  if (what === 'wait') return { notice: 'A code was sent less than a minute ago. Check your email for it before asking for another.' };
  return {};
}

async function verifyPage(req, res, user, extra = {}, status = 200) {
  return res.status(status).render('auth/verify', { error: null, notice: null, sendFailed: false, maskedEmail: maskEmail(user.email), wait: await accounts.resendWait(user.id), ...extra });
}

router.get('/sign-in/verify', async (req, res) => {
  const user = await pendingUser(req);
  if (!user) return res.redirect('/sign-in');
  return verifyPage(req, res, user, verifyMessages(req));
});

router.post('/sign-in/verify', signInLimit, async (req, res) => {
  const user = await pendingUser(req);
  if (!user) return res.redirect('/sign-in');
  const typed = v.text(req.body.code, { max: 40 });
  const code = typed.value.replace(/\s/g, '');
  // Something that is not six digits is a slip of the hand, not a guess: it
  // is not compared and does not use up a try.
  if (typed.error || !/^[0-9]{6}$/.test(code)) return verifyPage(req, res, user, { error: 'Enter the 6-digit code from the email, using digits only.' }, 400);

  const kind = destination(user, req.session.pending.next || '').kind;
  const locked = () => {
    delete req.session.pending;
    // The person has already proved the password, so naming the lock here
    // tells an outsider nothing.
    return res.status(401).render('auth/sign-in', { next: '', email: user.email, notice: null, error: `Too many wrong tries. This account is locked for ${accounts.LOCK_MINUTES} minutes. Try again later or ask an SR&C admin.` });
  };
  if (await accounts.isLocked(user.id)) return locked();

  const result = await accounts.checkMfaCode(user.id, code);
  if (result === 'wrong') {
    // Wrong codes count toward the same lock as wrong passwords (SEC-10).
    await accounts.logFailure(req, user.id, 'bad_code', kind);
    if (await accounts.recordFailure(user.id)) return locked();
    return verifyPage(req, res, user, { error: 'That code is not right. Check the email and try again.' }, 401);
  }
  if (result !== 'ok') return verifyPage(req, res, user, { error: 'That code has expired, was already used or was tried too many times. Send a new code.' }, 401);

  req.session.pending.mfaPassed = true;
  if (v.isChecked(req.body.trust)) await accounts.trustDevice(req, res, user.id);
  return finish(req, res, user);
});

router.post('/sign-in/resend', signInLimit, async (req, res) => {
  const user = await pendingUser(req);
  if (!user) return res.redirect('/sign-in');
  const code = await accounts.sendMfaCode(user);
  req.session.pending.notice = code.sent ? 'sent' : code.failed ? 'failed' : 'wait';
  return res.redirect('/sign-in/verify');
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

// One page for the three "choose a password" forms.
const passwordForm = (res, locals, status = 200) =>
  res.status(status).render('auth/set-password', { error: null, intro: '', minLength: accounts.MIN_PASSWORD, maxLength: accounts.MAX_PASSWORD, ...locals });

router.get('/change-password', async (req, res) => {
  const user = await pendingUser(req);
  if (!user || !req.session.pending.mfaPassed) return res.redirect('/sign-in');
  return passwordForm(res, { heading: 'Choose a new password', intro: 'Your account was set up with a temporary password. Choose your own to finish signing in.', action: '/change-password' });
});

router.post('/change-password', async (req, res) => {
  const user = await pendingUser(req);
  if (!user || !req.session.pending.mfaPassed) return res.redirect('/sign-in');
  // currentHash: the temporary password cannot be "changed" to itself.
  const problem = await accounts.passwordProblem(req.body.password, { confirm: req.body.confirm, user, currentHash: user.password_hash });
  if (problem) return passwordForm(res, { heading: 'Choose a new password', action: '/change-password', error: problem }, 400);

  const passwordHash = await accounts.hashPassword(req.body.password);
  await knex.transaction(async (trx) => {
    await accounts.setPassword(trx, user.id, passwordHash);
    await audit.log(req, { action: 'update', table: 'core.staff_user', recordId: user.id, userId: user.id, summary: `${user.name} replaced their temporary password`, trx });
  });
  // This sign-in goes on with the new password; any OTHER half-finished
  // sign-in that used the temporary one is now refused (see pendingUser).
  req.session.pending.pw = accounts.passwordFingerprint({ id: user.id, password_hash: passwordHash });
  await accounts.sendAccountReady(user);
  return finish(req, res, { ...user, must_change_password: false });
});

// ---------------------------------------------------------------- set-password links
// Two kinds of emailed link lead to the same form and the same rules
// (services/password-reset.js): the admin-sent link (/invite/...) and the
// "Forgot your password" link (/reset-password/...). One set of routes
// serves both, so they cannot drift apart again (v0.4, SEC-04).

const message = (res, status, locals) => res.status(status).render('auth/message', locals);

const LINKS = {
  invite: {
    path: '/invite',
    heading: 'Set your password',
    intro: 'Choose a password for your SR&C account. You will then sign in with your email, this password and an emailed code. You will be signed out everywhere else.',
    gone: {
      heading: 'This link no longer works',
      message: 'Set-password links work once and last 72 hours. This one has expired, was already used, or was replaced by a newer link. Ask an SR&C admin to send you a new one, or use "Forgot your password".',
      linkHref: '/forgot-password',
      linkText: 'Forgot your password',
      secondHref: '/sign-in',
      secondText: 'Back to sign in',
    },
    done: { heading: 'Your password is set', message: 'Your account is ready. Sign in with your email and new password. You will be asked for an emailed code.', linkHref: '/sign-in', linkText: 'Go to sign in' },
  },
  reset: {
    path: '/reset-password',
    heading: 'Choose a new password',
    intro: 'Choose a new password for your SR&C account. You will be signed out everywhere else.',
    gone: {
      heading: 'This link no longer works',
      message: 'Password reset links work once and last 60 minutes. This one has expired or was already used. You can ask for a new one.',
      linkHref: '/forgot-password',
      linkText: 'Send a new link',
      secondHref: '/sign-in',
      secondText: 'Back to sign in',
    },
    done: { heading: 'Your password is changed', message: 'Sign in with your email and new password. You will be asked for an emailed code as usual.', linkHref: '/sign-in', linkText: 'Go to sign in' },
  },
};

// Whoever holds the link received it at the account's own address, so
// saying plainly that the account is deactivated gives nothing away.
const DEACTIVATED = {
  heading: 'This account is deactivated',
  message: 'You cannot set a password, because this account has been deactivated. Ask an SR&C admin to restore it.',
  linkHref: '/',
  linkText: 'Go to the home page',
};

for (const [purpose, text] of Object.entries(LINKS)) {
  // Finds the link, or answers for it when it cannot be used.
  const usable = async (req, res) => {
    const found = await links.find(req.params.token, purpose);
    if (!found) {
      await links.logBadLink(req, purpose);
      message(res, 410, text.gone);
      return null;
    }
    if (found.inactive) {
      message(res, 403, DEACTIVATED);
      return null;
    }
    return found;
  };
  // `action` is built from the token only after find() has checked its shape.
  const form = (req, res, extra = {}, status = 200) => passwordForm(res, { heading: text.heading, intro: extra.error ? '' : text.intro, action: `${text.path}/${req.params.token}`, ...extra }, status);

  // signInLimit on both: it slows guessing of tokens and keeps the audit log
  // from being flooded with failed attempts.
  router.get(`${text.path}/:token`, signInLimit, async (req, res) => {
    const found = await usable(req, res);
    return found ? form(req, res) : undefined;
  });

  router.post(`${text.path}/:token`, signInLimit, async (req, res) => {
    const found = await usable(req, res);
    if (!found) return undefined;
    const problem = await accounts.passwordProblem(req.body.password, { confirm: req.body.confirm, user: found.user });
    if (problem) return form(req, res, { error: problem }, 400);

    // Someone who has never signed in is setting up a new account: they also
    // get the "your account is ready" email that says where to sign in.
    const isNewAccount = purpose === 'invite' && !(await knex('sign_in').where({ user_id: found.user.id, outcome: 'success' }).first('id'));
    try {
      await links.complete(req, found, req.body.password);
    } catch (err) {
      // Two submissions of the same link at once: the second one loses.
      if (err.code === 'LINK_USED') return message(res, 410, text.gone);
      if (err.code === 'ACCOUNT_INACTIVE') return message(res, 403, DEACTIVATED);
      throw err;
    }
    if (isNewAccount) await accounts.sendAccountReady(found.user);
    // This browser may itself hold one of the sessions that were just ended,
    // or a half-finished sign-in made with the old password.
    if (req.session) delete req.session.pending;
    return message(res, 200, text.done);
  });
}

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

// The form token for these signed-out pages is a signed cookie, checked for
// every POST by csrfProtect (src/middleware/security.js) before any route or
// rate limit runs, so a post this app rejects never uses up the real person's
// per-address allowance.
router.get('/forgot-password', resetPageLimit, (req, res) => page(res, 'forgot-password', { email: '' }));

// Order matters: the per-address limit answers with the same "check your
// email" page (and sends nothing), so being limited reveals nothing either.
router.post('/forgot-password', resetRequestLimit, resetEmailLimit(resetSent), async (req, res) => {
  const typed = v.email(req.body.email, { label: 'your work email address' });
  if (typed.error) {
    return res.status(400).render('auth/forgot-password', { email: typed.value.slice(0, 254), notice: null, error: 'Enter your work email address, for example name@example.org.' });
  }
  await links.request(req, typed.value);
  return resetSent(req, res);
});

// ---------------------------------------------------------------- sign out
router.post('/sign-out', async (req, res) => {
  const signInId = req.session && req.session.signInId;
  // Signing out of the admin site was not in the audit log, although signing
  // in was (v0.4, SEC-14).
  if (req.user) {
    await audit.log(req, { action: 'sign_out', table: 'core.staff_user', recordId: req.user.id, summary: `${req.user.name} signed out of the ${req.sessionKind === 'field' ? 'field app' : 'admin site'}` });
  }
  if (signInId) await accounts.endSignIn(signInId, { reason: 'signed_out' });
  if (!req.session) return res.redirect('/sign-in');
  return req.session.destroy(() => {
    res.clearCookie('srca.sid');
    res.redirect('/sign-in');
  });
});

module.exports = router;
