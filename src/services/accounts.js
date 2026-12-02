// Sign-in building blocks shared by the auth routes and staff user
// management: password hashing, lockout, emailed MFA codes, trusted devices,
// invites and the "account ready" email.

const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const config = require('../config');
const knex = require('../db/knex');
const email = require('../email');
// Builds the HTML and text versions of an email from one set of values.
const { render: renderEmail } = require('../email/render');
const audit = require('./audit');
const { ADMIN_IDLE_MS, FIELD_SESSION_MS } = require('../middleware/session');

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const MFA_TTL_MS = 10 * MINUTE; // codes are valid for 10 minutes
const MFA_RESEND_MS = 60 * 1000; // "Resend code" is available after 60 seconds
const MFA_MAX_ATTEMPTS = 5;
const LOCK_AFTER_FAILURES = 5; // 5 failed sign-ins lock the account ...
const LOCK_WINDOW_MS = 15 * MINUTE; // ... for 15 minutes
const TRUST_MS = 30 * DAY; // "Trust this device for 30 days"
const INVITE_MS = 72 * 60 * MINUTE; // invite links expire in 72 hours
const TRUST_COOKIE = 'srca.td';
const MIN_PASSWORD = 10;

// Codes and tokens are stored as keyed hashes, never as the values themselves,
// so a copy of the database cannot be used to sign in.
const hash = (value) => crypto.createHmac('sha256', config.sessionSecret).update(String(value)).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');

const hashPassword = (password) => bcrypt.hash(password, 10);
const checkPassword = (password, passwordHash) => bcrypt.compare(password, passwordHash);

/** Returns an error message, or null when the password is acceptable. */
function passwordProblem(password, confirm) {
  if (!password || password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (password.length > 200) return 'Use 200 characters or fewer.';
  if (confirm !== undefined && password !== confirm) return 'The two passwords do not match.';
  return null;
}

// ---------------------------------------------------------------- attempts
function browserName(userAgent = '') {
  const browser = /Edg\//.test(userAgent) ? 'Edge' : /SamsungBrowser/.test(userAgent) ? 'Samsung Internet' : /Chrome\//.test(userAgent) ? 'Chrome' : /Firefox\//.test(userAgent) ? 'Firefox' : /Safari\//.test(userAgent) ? 'Safari' : 'Browser';
  const os = /Android/.test(userAgent) ? 'Android' : /iPhone|iPad/.test(userAgent) ? 'iOS' : /Windows/.test(userAgent) ? 'Windows' : /Mac OS/.test(userAgent) ? 'Mac' : /Linux/.test(userAgent) ? 'Linux' : '';
  return os ? `${browser}, ${os}` : browser;
}

/** Records a failed attempt. Failed rows are closed immediately so they never count as live sign-ins. */
async function logFailure(req, userId, outcome, app) {
  await knex('sign_in').insert({
    user_id: userId,
    app,
    outcome,
    browser: browserName(req.get('user-agent')),
    ip: req.ip,
    ended_at: knex.fn.now(),
  });
}

/**
 * True when the account has 5 failed passwords in the last 15 minutes with no
 * success since. A password reset counts like a success: it writes a
 * 'password_reset' marker row, which is how a reset lifts a lockout.
 */
async function isLocked(userId) {
  const since = new Date(Date.now() - LOCK_WINDOW_MS);
  const lastSuccess = await knex('sign_in').where({ user_id: userId }).whereIn('outcome', ['success', 'password_reset']).max('started_at as at').first();
  const from = lastSuccess.at && new Date(lastSuccess.at) > since ? lastSuccess.at : since;
  const row = await knex('sign_in').where({ user_id: userId, outcome: 'bad_password' }).andWhere('started_at', '>', from).count('* as n').first();
  return Number(row.n) >= LOCK_AFTER_FAILURES;
}

// ---------------------------------------------------------------- MFA codes
/** Creates a 6-digit code, stores its hash and emails it. */
async function sendMfaCode(user) {
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await knex('mfa_code').insert({
    user_id: user.id,
    code_hash: hash(`${user.id}:${code}`),
    sent_to: user.email,
    expires_at: new Date(Date.now() + MFA_TTL_MS),
  });
  const message = await renderEmail('mfa_code', { code, minutes: Math.round(MFA_TTL_MS / 60000) });
  await email.send({ to: user.email, ...message, storedBody: 'Sign-in code (not stored).' });
}

/** Seconds until another code may be sent (0 = now). */
async function resendWait(userId) {
  const latest = await knex('mfa_code').where({ user_id: userId }).orderBy('created_at', 'desc').first('created_at');
  if (!latest) return 0;
  const waited = Date.now() - new Date(latest.created_at).getTime();
  return Math.max(0, Math.ceil((MFA_RESEND_MS - waited) / 1000));
}

/** Checks a code against the newest unused one. Returns 'ok', 'wrong' or 'expired'. */
async function checkMfaCode(userId, code) {
  const row = await knex('mfa_code').where({ user_id: userId }).whereNull('used_at').orderBy('created_at', 'desc').first();
  if (!row || new Date(row.expires_at) < new Date() || row.attempts >= MFA_MAX_ATTEMPTS) return 'expired';
  if (row.code_hash !== hash(`${userId}:${String(code).trim()}`)) {
    await knex('mfa_code').where({ id: row.id }).increment('attempts', 1);
    return 'wrong';
  }
  await knex('mfa_code').where({ id: row.id }).update({ used_at: knex.fn.now() });
  return 'ok';
}

// ---------------------------------------------------------------- trusted devices
async function isTrustedDevice(req, userId) {
  const token = readCookie(req, TRUST_COOKIE);
  if (!token) return false;
  const row = await knex('trusted_device').where({ token_hash: hash(token), user_id: userId }).whereNull('revoked_at').andWhere('expires_at', '>', knex.fn.now()).first('id');
  return Boolean(row);
}

async function trustDevice(req, res, userId) {
  const token = randomToken();
  await knex('trusted_device').insert({
    user_id: userId,
    token_hash: hash(token),
    user_agent: (req.get('user-agent') || '').slice(0, 255),
    expires_at: new Date(Date.now() + TRUST_MS),
  });
  res.cookie(TRUST_COOKIE, token, { httpOnly: true, secure: config.isProduction, sameSite: 'lax', maxAge: TRUST_MS });
}

// Tiny cookie reader, so the app needs no cookie-parsing package.
function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

// ---------------------------------------------------------------- sessions
/**
 * Finishes a sign-in: a fresh session id (so a pre-login id cannot be
 * reused), the right lifetime for the kind of session, and a core.sign_in row.
 */
function startSession(req, user, kind) {
  // Signing in again in the same browser (for example moving from the field
  // app to the admin site) replaces the session. Its sign-in record is closed
  // here, so Active Sign-ins never lists a session that no longer exists.
  const replaced = req.session && req.session.signInId;
  return new Promise((resolve, reject) => {
    req.session.regenerate(async (err) => {
      if (err) return reject(err);
      try {
        if (replaced) await knex('sign_in').where({ id: replaced }).whereNull('ended_at').update({ ended_at: knex.fn.now(), end_reason: 'signed_out' });
        req.session.userId = user.id;
        req.session.kind = kind;
        req.session.cookie.maxAge = kind === 'field' ? FIELD_SESSION_MS : ADMIN_IDLE_MS;
        const [row] = await knex('sign_in')
          .insert({ user_id: user.id, session_sid: req.sessionID, app: kind, browser: browserName(req.get('user-agent')), ip: req.ip })
          .returning('id');
        req.session.signInId = row.id;
        await audit.log(req, { action: 'sign_in', table: 'core.staff_user', recordId: user.id, userId: user.id, summary: `${user.first_name} ${user.last_name} signed in to the ${kind === 'field' ? 'field app' : 'admin site'}` });
        return req.session.save((saveErr) => (saveErr ? reject(saveErr) : resolve()));
      } catch (e) {
        return reject(e);
      }
    });
  });
}

/** Ends a sign-in row and its stored session (used by sign-out and remote sign-out). */
async function endSignIn(signInId, { reason, endedBy = null }) {
  const row = await knex('sign_in').where({ id: signInId }).first();
  if (!row || row.ended_at) return;
  await knex('sign_in').where({ id: signInId }).update({ ended_at: knex.fn.now(), end_reason: reason, ended_by_user_id: endedBy });
  if (row.session_sid) await knex.withSchema('public').table('session').where({ sid: row.session_sid }).del();
}

// ---------------------------------------------------------------- invites
/** Creates a 72-hour invite link and emails it. Also used to reset a forgotten password. */
async function sendInvite(user, createdBy) {
  const token = randomToken();
  await knex('user_invite').insert({ user_id: user.id, token_hash: hash(token), expires_at: new Date(Date.now() + INVITE_MS), created_by: createdBy });
  const link = `${config.appBaseUrl}/invite/${token}`;
  const message = await renderEmail('invite', { firstName: user.first_name, link, hours: Math.round(INVITE_MS / 3600000) });
  return email.send({ to: user.email, ...message, sentByUserId: createdBy, storedBody: 'Invite link (not stored).' });
}

async function findInvite(token) {
  if (!token) return null;
  return knex('user_invite').where({ token_hash: hash(token), purpose: 'invite' }).whereNull('used_at').andWhere('expires_at', '>', knex.fn.now()).first();
}

async function sendAccountReady(user) {
  const adminRole = await knex('user_role').join('role', 'role.id', 'user_role.role_id').where({ user_id: user.id }).whereIn('role.code', ['admin', 'editor', 'viewer']).first('role.id');
  const where = adminRole ? `${config.appBaseUrl}/admin` : `${config.appBaseUrl}/app/`;
  const message = await renderEmail('account_ready', { firstName: user.first_name, link: where, fieldOnly: !adminRole });
  return email.send({ to: user.email, ...message });
}

module.exports = {
  hash,
  randomToken,
  hashPassword,
  checkPassword,
  passwordProblem,
  logFailure,
  isLocked,
  sendMfaCode,
  resendWait,
  checkMfaCode,
  isTrustedDevice,
  trustDevice,
  startSession,
  endSignIn,
  sendInvite,
  findInvite,
  sendAccountReady,
  readCookie,
  MIN_PASSWORD,
  // Shared with services/password-reset.js, so reset links are hashed the same way as invites.
  hashToken: hash,
  randomToken,
};
