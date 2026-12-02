// Sign-in building blocks shared by the auth routes and staff user
// management: password rules and hashing, the lockout, emailed MFA codes,
// trusted devices, sessions and the "account ready" email.
//
// Set-password links (invites and password resets) live in
// services/password-reset.js, which builds on this file.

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
const MFA_RESEND_MS = 60 * 1000; // at most one code email per 60 seconds
const MFA_MAX_ATTEMPTS = 5;
const LOCK_AFTER_FAILURES = 5; // 5 failed attempts lock the account ...
const LOCK_MINUTES = 15; // ... for 15 minutes
const TRUST_MS = 30 * DAY; // "Trust this device for 30 days"
const TRUST_COOKIE = 'srca.td';
const MIN_PASSWORD = 10;
// bcrypt reads only the first 72 bytes of a password. A longer one would be
// accepted but silently cut, so two different long passwords could match.
const MAX_PASSWORD = 72;

// Codes and tokens are stored as keyed hashes, never as the values themselves,
// so a copy of the database cannot be used to sign in.
const hash = (value) => crypto.createHmac('sha256', config.sessionSecret).update(String(value)).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');

const hashPassword = (password) => bcrypt.hash(password, 10);
const checkPassword = (password, passwordHash) => bcrypt.compare(String(password), passwordHash);

// A real hash of a password nobody has. When there is no account to check
// (unknown address, deactivated, locked), the typed password is compared with
// this instead, so every answer costs the same one hash comparison and the
// response time does not show which addresses have an account (SEC-08).
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 10);
const dummyCheck = (password) => bcrypt.compare(String(password || ''), DUMMY_HASH).then(() => false);

// ---------------------------------------------------------------- password rules
// A short list of the passwords attackers try first. Only entries of 10 or
// more characters matter, because shorter ones are refused anyway. Compared
// in lower case.
const COMMON_PASSWORDS = new Set([
  'password12', 'password123', 'password1234', 'password12345', 'passwordpassword', 'password2024', 'password2025', 'password2026', 'password2027',
  'mypassword', 'mypassword1', 'mypassword123', 'yourpassword', 'thepassword', 'newpassword', 'newpassword1', 'p@ssword123', 'p@ssw0rd123', 'passw0rd123',
  '1234567890', '12345678910', '123456789a', '0123456789', '0987654321', '9876543210', '1234512345', '1122334455', '1234567891', '123456789012', '1q2w3e4r5t', '1q2w3e4r5t6y',
  'qwertyuiop', 'qwerty12345', 'qwerty123456', 'qwertyuiop123', 'asdfghjkl;', 'asdfghjkl1', 'asdfghjkl123', 'zxcvbnm123', '1qaz2wsx3edc', 'qazwsxedcrfv',
  'iloveyou12', 'iloveyou123', 'iloveyou1234', 'letmein123', 'letmein1234', 'welcome123', 'welcome1234', 'welcome2026', 'changeme123', 'changeme1234',
  'administrator', 'administrator1', 'admin12345', 'admin123456', 'adminadmin', 'adminadmin1', 'superman123', 'football123', 'baseball123', 'basketball', 'basketball1',
  'sunshine123', 'princess123', 'dragon12345', 'monkey12345', 'abcdefghij', 'abcdefghijk', 'abcdefghijkl', 'abcd123456', 'abc1234567', 'abc123abc123', 'a123456789', 'aa12345678',
  'trustno1234', 'temporary1', 'temporary123', 'temppassword', 'temppassword1', 'temp123456', 'testpassword', 'testtest12', 'test123456', 'test1234567',
  'solomonislands', 'solomon123', 'solomon1234', 'solomonrise', 'riseandcare', 'solomonriseandcare', 'honiara123', 'honiara1234',
]);

const lettersOnly = (s) => String(s || '').toLowerCase().replace(/[^\p{L}]/gu, '');

/** True when the password is the person's own name or email address, however it is spaced or decorated. */
function isOwnDetail(password, user) {
  if (!user) return false;
  const lower = password.toLowerCase();
  const address = String(user.email || '').toLowerCase();
  const local = address.split('@')[0];
  if (address && lower.includes(address)) return true;
  // "mere.taukei" or "mere.taukei1": the part before the @, alone or with digits and symbols around it.
  if (local.length >= 3 && lower.replace(/[^a-z0-9]/g, '').replace(/^[0-9]+|[0-9]+$/g, '') === local.replace(/[^a-z0-9]/g, '').replace(/^[0-9]+|[0-9]+$/g, '')) return true;
  const first = lettersOnly(user.first_name);
  const last = lettersOnly(user.last_name);
  const typed = lettersOnly(password);
  const names = [first + last, last + first, first, last, first + first, last + last].filter((n) => n.length >= 3);
  return names.includes(typed);
}

/**
 * Checks a new password against the rules (v0.4, SEC-14). Returns a sentence
 * for the person, or null when the password is acceptable.
 *
 *   confirm      the "type it again" field
 *   needConfirm  false only where there is no second field (an admin typing a temporary password)
 *   user         whose password it is ({ first_name, last_name, email }), so their own name and address are refused
 *   currentHash  the hash being replaced, so a temporary password cannot be "changed" to itself
 */
async function passwordProblem(password, { confirm, needConfirm = true, user = null, currentHash = null } = {}) {
  // A form can send password[length]=20: that is an object, not a password.
  if (typeof password !== 'string' || Array.from(password).length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (Array.from(password).length > MAX_PASSWORD) return `Use ${MAX_PASSWORD} characters or fewer.`;
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD) return `That password is too long. Accented letters and symbols such as emoji count as more than one character; use fewer of them or a shorter password.`;
  if (password.trim() === '') return 'A password cannot be only spaces.';
  if (new Set(Array.from(password)).size === 1) return 'Do not use one character repeated. Try a few unrelated words.';
  if (COMMON_PASSWORDS.has(password.toLowerCase())) return 'That password is too common and easy to guess. Try a few unrelated words.';
  if (isOwnDetail(password, user)) return 'Do not use your own name or email address as the password.';
  if (needConfirm && typeof confirm !== 'string') return 'Type the password a second time to confirm it.';
  if (needConfirm && password !== confirm) return 'The two passwords do not match.';
  if (currentHash && (await bcrypt.compare(password, currentHash))) return 'Choose a password that is different from the temporary one.';
  return null;
}

// ---------------------------------------------------------------- attempts
function browserName(userAgent = '') {
  const browser = /Edg\//.test(userAgent) ? 'Edge' : /SamsungBrowser/.test(userAgent) ? 'Samsung Internet' : /Chrome\//.test(userAgent) ? 'Chrome' : /Firefox\//.test(userAgent) ? 'Firefox' : /Safari\//.test(userAgent) ? 'Safari' : 'Browser';
  const os = /Android/.test(userAgent) ? 'Android' : /iPhone|iPad/.test(userAgent) ? 'iOS' : /Windows/.test(userAgent) ? 'Windows' : /Mac OS/.test(userAgent) ? 'Mac' : /Linux/.test(userAgent) ? 'Linux' : '';
  return os ? `${browser}, ${os}` : browser;
}

/**
 * Records a failed attempt in core.sign_in (the history an admin can read).
 * Failed rows are closed immediately so they never count as live sign-ins.
 * This is a record only: the lock itself is kept on core.staff_user.
 */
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

// ---------------------------------------------------------------- lockout
// Five failed attempts (wrong passwords or wrong codes) within 15 minutes
// lock the account for 15 minutes.
//
// The check and the count are ONE statement (v0.4, SEC-10). An attempt first
// "reserves" a place: the UPDATE below adds one to the counter and returns a
// row only when the account is not locked. PostgreSQL runs UPDATEs of the
// same row one after another, so of 25 requests arriving together exactly
// five get a row back and the other twenty are refused without their
// password ever being compared.
//
// A refused attempt changes nothing, so trying while locked can neither
// extend nor restart the lock (SEC-08).
const ATTEMPT_SQL = `
  UPDATE staff_user SET
    failed_sign_ins = CASE WHEN failed_since IS NULL OR failed_since <= now() - make_interval(mins => :window) THEN 1 ELSE failed_sign_ins + 1 END,
    failed_since    = CASE WHEN failed_since IS NULL OR failed_since <= now() - make_interval(mins => :window) THEN now() ELSE failed_since END,
    locked_until    = CASE WHEN (CASE WHEN failed_since IS NULL OR failed_since <= now() - make_interval(mins => :window) THEN 1 ELSE failed_sign_ins + 1 END) >= :limit
                           THEN now() + make_interval(mins => :window) ELSE NULL END
  WHERE id = :id AND (locked_until IS NULL OR locked_until <= now())
  RETURNING failed_sign_ins`;

/**
 * Takes one of the five places before a password is compared.
 * Returns the place number (1 to 5), or null when the account is locked.
 */
async function reserveAttempt(userId) {
  const { rows } = await knex.raw(ATTEMPT_SQL, { id: userId, window: LOCK_MINUTES, limit: LOCK_AFTER_FAILURES });
  return rows.length ? rows[0].failed_sign_ins : null;
}

/**
 * Gives a place back because the password was right. The counter goes down
 * by one rather than to zero: only a FINISHED sign-in (password and code)
 * clears it, otherwise someone who knows the password could reset the count
 * between guesses at the code. If this attempt was the one that set the
 * lock (place 5), the lock is lifted with it.
 */
async function releaseAttempt(userId, place) {
  await knex('staff_user')
    .where({ id: userId })
    .update({
      failed_sign_ins: knex.raw('greatest(failed_sign_ins - 1, 0)'),
      ...(place >= LOCK_AFTER_FAILURES ? { locked_until: null } : {}),
    });
}

/** Counts a wrong sign-in code toward the lock. Returns true when the account is now locked. */
async function recordFailure(userId) {
  const place = await reserveAttempt(userId);
  return place === null || place >= LOCK_AFTER_FAILURES;
}

async function isLocked(userId) {
  const row = await knex('staff_user').where({ id: userId }).andWhere('locked_until', '>', knex.fn.now()).first('id');
  return Boolean(row);
}

/** Clears the counter and any lock: after a finished sign-in, a password change, or an admin's Unlock. */
const clearLock = (userId, db = knex) => db('staff_user').where({ id: userId }).update({ failed_sign_ins: 0, failed_since: null, locked_until: null });

// ---------------------------------------------------------------- MFA codes
/**
 * Creates a 6-digit code, stores its hash and emails it.
 *
 * At most one code email per 60 seconds, whatever asked for it (the password
 * step or "Resend code"): while the newest code is under a minute old and
 * can still be used, no new one is made (v0.4, SEC-14). A new code cancels
 * every older one, so only the newest code ever works.
 *
 * Returns { sent: true }, { sent: false, wait: seconds } when a code was sent
 * too recently, or { sent: false, failed: true } when the email could not be
 * sent (the caller says so instead of pretending, LOAD-15).
 */
async function sendMfaCode(user) {
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const created = await knex.transaction(async (trx) => {
    // Lock the user's row so two requests at the same moment cannot both
    // decide "no recent code" and send two emails.
    await trx('staff_user').where({ id: user.id }).forUpdate().first('id');
    const wait = await resendWait(user.id, trx);
    if (wait > 0) return { wait };
    await trx('mfa_code').where({ user_id: user.id }).whereNull('used_at').update({ used_at: trx.fn.now() });
    const [row] = await trx('mfa_code')
      .insert({ user_id: user.id, code_hash: hash(`${user.id}:${code}`), sent_to: user.email, expires_at: new Date(Date.now() + MFA_TTL_MS) })
      .returning('id');
    return { id: row.id };
  });
  if (!created.id) return { sent: false, wait: created.wait };

  const message = await renderEmail('mfa_code', { code, minutes: Math.round(MFA_TTL_MS / 60000) });
  const result = await email.send({ to: user.email, ...message, storedBody: 'Sign-in code (not stored).' });
  if (!result.ok) {
    // Nobody received this code. Remove it, so the person can ask again at
    // once instead of waiting a minute for a code that never arrived.
    await knex('mfa_code').where({ id: created.id }).del();
    return { sent: false, failed: true };
  }
  return { sent: true };
}

/**
 * Seconds until another code may be sent (0 = now). Only a code that can
 * still be used holds the next one back: after a finished sign-in (code
 * used) or five wrong tries (code spent), a new one is needed at once.
 */
async function resendWait(userId, db = knex) {
  const latest = await db('mfa_code').where({ user_id: userId }).orderBy([{ column: 'created_at', order: 'desc' }, { column: 'id', order: 'desc' }]).first();
  if (!latest || latest.used_at || latest.attempts >= MFA_MAX_ATTEMPTS || new Date(latest.expires_at) <= new Date()) return 0;
  const waited = Date.now() - new Date(latest.created_at).getTime();
  return Math.max(0, Math.ceil((MFA_RESEND_MS - waited) / 1000));
}

/**
 * Checks a code against the newest one sent. Returns 'ok', 'wrong' or
 * 'expired' (expired, already used, or tried five times).
 *
 * As with passwords, counting the try and deciding whether it is allowed is
 * one UPDATE (SEC-10): of many wrong codes sent at once, five are compared
 * and the rest get 'expired'. Before, they raced past the limit and then
 * broke the counter's check constraint, which answered 500.
 */
async function checkMfaCode(userId, code) {
  const { rows } = await knex.raw(
    `UPDATE mfa_code SET attempts = attempts + 1
     WHERE id = (SELECT id FROM mfa_code WHERE user_id = :userId ORDER BY created_at DESC, id DESC LIMIT 1)
       AND used_at IS NULL AND expires_at > now() AND attempts < :max
     RETURNING id, code_hash`,
    { userId, max: MFA_MAX_ATTEMPTS }
  );
  if (!rows.length) return 'expired';
  const given = Buffer.from(hash(`${userId}:${String(code).trim()}`));
  const stored = Buffer.from(String(rows[0].code_hash));
  if (given.length !== stored.length || !crypto.timingSafeEqual(given, stored)) return 'wrong';
  // The right code works once, even if it is sent twice at the same moment.
  const used = await knex('mfa_code').where({ id: rows[0].id }).whereNull('used_at').update({ used_at: knex.fn.now() });
  return used ? 'ok' : 'expired';
}

// ---------------------------------------------------------------- trusted devices
/** True when this browser holds a live "trust this device" cookie for the user. Notes the use. */
async function isTrustedDevice(req, userId) {
  const token = readCookie(req, TRUST_COOKIE);
  if (!token) return false;
  const rows = await knex('trusted_device')
    .where({ token_hash: hash(token), user_id: userId })
    .whereNull('revoked_at')
    .andWhere('expires_at', '>', knex.fn.now())
    .update({ last_used_at: knex.fn.now() })
    .returning('id');
  return rows.length > 0;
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

/** The browsers that may still skip the emailed code for this user, newest first. */
async function listTrustedDevices(userId) {
  const rows = await knex('trusted_device').where({ user_id: userId }).whereNull('revoked_at').andWhere('expires_at', '>', knex.fn.now()).orderBy('created_at', 'desc').select('id', 'user_agent', 'created_at', 'last_used_at', 'expires_at');
  return rows.map((r) => ({ ...r, browser: browserName(r.user_agent || '') }));
}

/**
 * Makes every remembered browser of a user ask for the emailed code again
 * (v0.4, SEC-11). Called whenever something about the account changes that
 * an old "trust this device" should not outlive: an admin ends a session,
 * deactivates the user, changes their roles, or a password is set or reset.
 * Rows are kept with revoked_at set, as a record. Returns how many were revoked.
 * Pass one device id to revoke just that one.
 */
function revokeTrustedDevices(userId, db = knex, deviceId = null) {
  return db('trusted_device')
    .where({ user_id: userId })
    .whereNull('revoked_at')
    .modify((q) => deviceId && q.where({ id: deviceId }))
    .update({ revoked_at: db.fn.now() });
}

// Tiny cookie reader, so the app needs no cookie-parsing package.
function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) {
      // A cookie with a broken % sequence is just "no cookie", not a crash.
      try { return decodeURIComponent(rest.join('=')); } catch { return null; }
    }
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
        // A finished sign-in is what ends a run of failed attempts.
        await clearLock(user.id);
        await audit.log(req, { action: 'sign_in', table: 'core.staff_user', recordId: user.id, userId: user.id, summary: `${user.first_name} ${user.last_name} signed in to the ${kind === 'field' ? 'field app' : 'admin site'}` });
        return req.session.save((saveErr) => (saveErr ? reject(saveErr) : resolve()));
      } catch (e) {
        return reject(e);
      }
    });
  });
}

/**
 * Ends a sign-in row and its stored session (used by sign-out and remote
 * sign-out). Returns the row it ended, or null when there was nothing live
 * to end, so the caller can say so.
 */
async function endSignIn(signInId, { reason, endedBy = null }) {
  const [row] = await knex('sign_in').where({ id: signInId }).whereNull('ended_at').update({ ended_at: knex.fn.now(), end_reason: reason, ended_by_user_id: endedBy }).returning('*');
  if (!row) return null;
  if (row.session_sid) await dropSessions([row.session_sid]);
  return row;
}

/**
 * Marks every live sign-in of a user as ended, inside the caller's
 * transaction. Returns the stored session ids; delete them with
 * dropSessions() once the transaction has committed.
 */
async function endAllSignIns(trx, userId, { reason, endedBy = null }) {
  const rows = await trx('sign_in').where({ user_id: userId, outcome: 'success' }).whereNull('ended_at').update({ ended_at: trx.fn.now(), end_reason: reason, ended_by_user_id: endedBy }).returning('session_sid');
  return rows.map((r) => r.session_sid).filter(Boolean);
}

async function dropSessions(sids) {
  if (sids.length) await knex.withSchema('public').table('session').whereIn('sid', sids).del();
}

/**
 * A short fingerprint of the user's current password hash. A half-finished
 * sign-in remembers it, and is thrown away if the password has changed since
 * (v0.4, SEC-14): someone who typed the OLD password just before a reset
 * must not be able to finish with a fresh code.
 */
const passwordFingerprint = (user) => hash(`pw:${user.id}:${user.password_hash}`).slice(0, 24);

/**
 * Saves a new password hash, inside the caller's transaction, and does what
 * must happen every time a password changes: the "must change" flag and any
 * lockout are cleared, and every unused set-password link of the user stops
 * working (v0.4, SEC-04: using one link cancels all the others).
 */
async function setPassword(trx, userId, passwordHash) {
  await trx('staff_user').where({ id: userId }).update({ password_hash: passwordHash, must_change_password: false, failed_sign_ins: 0, failed_since: null, locked_until: null });
  await trx('user_invite').where({ user_id: userId }).whereNull('used_at').update({ used_at: trx.fn.now() });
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
  dummyCheck,
  passwordProblem,
  browserName,
  logFailure,
  reserveAttempt,
  releaseAttempt,
  recordFailure,
  isLocked,
  clearLock,
  sendMfaCode,
  resendWait,
  checkMfaCode,
  isTrustedDevice,
  trustDevice,
  listTrustedDevices,
  revokeTrustedDevices,
  startSession,
  endSignIn,
  endAllSignIns,
  dropSessions,
  passwordFingerprint,
  setPassword,
  sendAccountReady,
  readCookie,
  MIN_PASSWORD,
  MAX_PASSWORD,
  LOCK_MINUTES,
  // Shared with services/password-reset.js, so every link is hashed the same way.
  hashToken: hash,
};
