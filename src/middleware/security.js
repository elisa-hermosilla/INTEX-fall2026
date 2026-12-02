// Security middleware that applies to the whole app: HTTPS redirect, one
// canonical form for addresses, response headers, CSRF protection and rate
// limiting.

const crypto = require('node:crypto');
const net = require('node:net');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const config = require('../config');

// Behind the load balancer the app sees plain HTTP; "trust proxy" (set in
// app.js from TRUST_PROXY) makes req.secure reflect what the visitor used.
// The redirect is built from APP_BASE_URL, never from the Host header, so a
// forged Host cannot turn it into a redirect to someone else's site.
function httpsRedirect(req, res, next) {
  if (!config.isProduction || req.secure || req.path === '/health') return next();
  return res.redirect(301, `${config.appBaseUrl.replace(/^http:/, 'https:')}${req.originalUrl}`);
}

// With TRUST_PROXY set, req.ip comes from a header. If that header holds
// something that is not an address, fall back to the real connection, so a
// malformed value can never reach the database's inet columns.
function safeClientIp(req, res, next) {
  if (!net.isIP(String(req.ip || ''))) {
    Object.defineProperty(req, 'ip', { value: (req.socket && req.socket.remoteAddress) || null, configurable: true });
  }
  next();
}

// --- One spelling per address -------------------------------------------------
// Express matches /ADMIN/users and /admin/users/ to the same route. Anything
// that compares paths (the CSRF check, caches, search engines) then sees
// several spellings of one page. So: pages are lower case with no trailing
// slash. A GET for another spelling is redirected to the canonical one; any
// other method is refused, because a redirect would drop the form's data.
//
// Not touched: addresses that carry a case-sensitive token, and "/app/",
// whose trailing slash is the field app's service worker scope.
const CASE_SENSITIVE = /^\/(reset-password|invite|unsubscribe|university-projects\/report)\//i;

function canonicalPath(req, res, next) {
  const original = req.path;
  let wanted = original;
  if (CASE_SENSITIVE.test(original)) {
    // Only the fixed first part is lower-cased; the token keeps its case.
    wanted = original.replace(CASE_SENSITIVE, (m) => m.toLowerCase());
  } else {
    wanted = original.toLowerCase();
  }
  if (wanted.length > 1 && wanted.endsWith('/') && wanted !== '/app/') wanted = wanted.replace(/\/+$/, '');
  if (wanted === original) return next();
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(404).render('error', { title: 'Page not found', heading: 'Page not found', message: 'That address does not match any page on this site.' });
  }
  const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
  return res.redirect(301, wanted + query);
}

// All scripts are served from our own files (no inline scripts), so the
// policy can forbid everything else. Map tiles are the one outside source.
const CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob: https://tile.openstreetmap.org https://*.tile.openstreetmap.org",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

function securityHeaders(req, res, next) {
  res.set({
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'geolocation=(self), camera=(self)',
  });
  if (config.isProduction) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

// --- CSRF -----------------------------------------------------------------
// A form on another website must not be able to make a signed-in person's
// browser change something here. Every state-changing request (anything but
// GET, HEAD, OPTIONS) therefore has to carry a token that only our own pages
// know, UNLESS its address is on the short exemption list below.
//
// "Protected unless exempt" is deliberate (v0.4): before, the check listed
// what to protect and compared paths case-sensitively, so /ADMIN/... slipped
// through.
//
// Two kinds of token:
//   - signed in: one random token kept in the person's session;
//   - signed out, on the sign-in pages: a signed cookie whose value must be
//     sent back in the form ("double submit"). It needs no stored session, so
//     opening /forgot-password does not create a database row.
//
// Exempt, and why:
//   /app/api/...             the field app sends a custom header instead, which
//                            another site's form cannot add (see routes/app)
//   /get-involved, /contact,
//   /university-projects/...  public forms: they act for nobody's account, and
//                            are covered by the honeypot and rate limits
//   /unsubscribe/...          the signed link is the proof; mail providers post
//                            to it with no cookies at all (one-click unsubscribe)
const EXEMPT = [/^\/app\/api\//, /^\/get-involved(\/|$)/, /^\/contact$/, /^\/university-projects\//, /^\/unsubscribe\//];

// Sign-in pages used while signed out. They get the cookie token.
const AUTH_FORMS = [/^\/sign-in(\/|$)/, /^\/forgot-password$/, /^\/reset-password\//, /^\/invite\//, /^\/change-password$/];

const matches = (list, path) => list.some((re) => re.test(path));
// The path as the rules see it: lower case, no trailing slash. canonicalPath
// already refuses other spellings, so this is a second belt, not the first.
const rulePath = (req) => (req.path.toLowerCase().replace(/\/+$/, '') || '/');

function csrfToken(req) {
  if (!req.session) return '';
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  return req.session.csrf;
}

function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  // Compare bytes, not characters: timingSafeEqual throws when the byte
  // lengths differ, which a non-ASCII value of the same character length would cause.
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > -1 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return '';
}

// The signed-out token: "<random>.<signature>". The signature proves this
// server issued it, so a made-up cookie planted by another site is refused.
const ANON_COOKIE = 'srca.at';
const signAnon = (raw) => crypto.createHmac('sha256', config.sessionSecret).update(`anon-form:${raw}`).digest('base64url');

function anonTokenValid(token) {
  if (typeof token !== 'string' || token.length > 200) return false;
  const dot = token.indexOf('.');
  return dot > 0 && sameToken(token.slice(dot + 1), signAnon(token.slice(0, dot)));
}

/** The signed-out token for this browser, setting its cookie if needed. */
function anonymousCsrfToken(req, res) {
  const existing = readCookie(req, ANON_COOKIE);
  if (anonTokenValid(existing)) return existing;
  if (res.locals && res.locals.anonCsrfIssued) return res.locals.anonCsrfIssued;
  const raw = crypto.randomBytes(18).toString('base64url');
  const token = `${raw}.${signAnon(raw)}`;
  res.cookie(ANON_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: config.isProduction, maxAge: 4 * 60 * 60 * 1000, path: '/' });
  if (res.locals) res.locals.anonCsrfIssued = token;
  return token;
}

const sentToken = (req) => String((req.body && typeof req.body._csrf === 'string' && req.body._csrf) || req.get('x-csrf-token') || '');

/** True when a signed-out form came from our own page in this browser. */
function anonymousCsrfValid(req) {
  const cookie = readCookie(req, ANON_COOKIE);
  return anonTokenValid(cookie) && sameToken(sentToken(req), cookie);
}

const isSignedIn = (req) => Boolean(req.session && req.session.userId);

// Makes the right token available to every template as csrfToken.
function csrfLocals(req, res, next) {
  if (isSignedIn(req)) res.locals.csrfToken = csrfToken(req);
  else if (matches(AUTH_FORMS, rulePath(req))) res.locals.csrfToken = anonymousCsrfToken(req, res);
  else res.locals.csrfToken = '';
  next();
}

function refuseForm(res) {
  return res.status(403).render('error', {
    title: 'Form expired',
    heading: 'This form has expired',
    message: 'For your security the form could not be sent. Go back, reload the page and try again.',
  });
}

/** True when this request's token is right for whoever is making it. */
function csrfValid(req) {
  return isSignedIn(req) ? sameToken(sentToken(req), req.session.csrf) : anonymousCsrfValid(req);
}

// Checks the token on every state-changing request that is not exempt.
//
// File-upload forms (multipart) cannot be read here: their fields only exist
// after the upload middleware has parsed the body. For those, the check is
// handed on: req.csrfDeferred is set, and src/middleware/upload.js verifies
// the token as soon as the fields are available. The token is a hidden field
// like on any other form; it is never put in the address.
function csrfProtect(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const path = rulePath(req);
  if (matches(EXEMPT, path)) return next();
  // Signed out and not a sign-in form: there is no account to act for, and
  // the route itself will send the person to sign in.
  if (!isSignedIn(req) && !matches(AUTH_FORMS, path)) return next();
  if ((req.get('content-type') || '').toLowerCase().startsWith('multipart/form-data') && !req.get('x-csrf-token')) {
    req.csrfDeferred = true;
    return next();
  }
  if (csrfValid(req)) return next();
  return refuseForm(res);
}

// --- Rate limits ------------------------------------------------------------
// Counters are kept in this process's memory. That is enough for one small
// server; they exist to slow abuse (password guessing, form floods), not as
// application state.

function limiter(limit, windowMinutes, message, options = {}) {
  return rateLimit({
    windowMs: windowMinutes * 60 * 1000,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) =>
      res.status(429).render('error', {
        title: 'Too many requests',
        heading: 'Please wait a little while',
        message,
      }),
    ...options,
  });
}

const FORM_LIMIT_MESSAGE = "You've sent several messages. Please try again in an hour or email us.";

/**
 * A limit for one public form: 10 ACCEPTED submissions per address per hour.
 * Posts the form itself refuses (a mistyped email, a missing field) are not
 * counted, so correcting a mistake never locks anyone out, and each form has
 * its own counter (v0.4, PUB-01). The route marks a refused post by answering
 * with a 4xx status, which is what "skipFailedRequests" looks at.
 */
function publicFormLimit(name) {
  return limiter(10, 60, FORM_LIMIT_MESSAGE, {
    // ipKeyGenerator groups an IPv6 network into one key, as the library's default does.
    keyGenerator: (req) => `${name}:${ipKeyGenerator(req.ip || '')}`,
    skipFailedRequests: true,
    handler: (req, res) => {
      // The inquiry pop-up asks for JSON-free HTML fragments; give it a
      // status it can recognize and a short message it can show.
      res.status(429);
      // (The pop-up marks its requests 'srca-inquiry-dialog'; other scripts use 'fetch'. PUB-02.)
      if (['fetch', 'srca-inquiry-dialog'].includes(req.get('x-requested-with'))) return res.type('text/plain').send(FORM_LIMIT_MESSAGE);
      return res.render('error', { title: 'Too many requests', heading: 'Please wait a little while', message: FORM_LIMIT_MESSAGE });
    },
  });
}

// Sign-in and code entry: slows password guessing from one address.
const signInLimit = limiter(30, 15, 'Too many sign-in attempts from this network. Please try again in 15 minutes.');

// --- Forgot your password ----------------------------------------------------
// Opening the page and asking for a link are both limited per address on the
// internet; asking is also limited per email address (so nobody can flood a
// colleague's inbox from many places).
const resetPageLimit = limiter(60, 15, 'Too many requests from this network. Please try again in 15 minutes.');
const resetRequestLimit = limiter(5, 60, 'Too many password reset requests from this network. Please try again in an hour, or ask an SR&C admin.');

// The per-email limit must not reveal anything: when it is reached, the
// caller's own handler runs (it shows the usual "check your email" page) and
// simply no email is sent. Counted per typed address, whether or not that
// address has an account. Routes must run the form-token check BEFORE this
// limit, so that posts the app rejects do not use up the real person's allowance.
function resetEmailLimit(handler) {
  return rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 3,
    standardHeaders: false,
    legacyHeaders: false,
    keyGenerator: (req) => `reset:${String((req.body && typeof req.body.email === 'string' && req.body.email) || '').trim().toLowerCase().slice(0, 254)}`,
    handler,
  });
}

module.exports = {
  httpsRedirect,
  safeClientIp,
  canonicalPath,
  securityHeaders,
  csrfLocals,
  csrfProtect,
  csrfToken,
  csrfValid,
  sameToken,
  refuseForm,
  readCookie,
  publicFormLimit,
  signInLimit,
  resetPageLimit,
  resetRequestLimit,
  resetEmailLimit,
  anonymousCsrfToken,
  anonymousCsrfValid,
};
