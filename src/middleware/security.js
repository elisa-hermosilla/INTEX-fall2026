// Security middleware that applies to the whole app: HTTPS redirect,
// response headers, CSRF protection and form rate limiting.

const crypto = require('node:crypto');
const { rateLimit } = require('express-rate-limit');
const config = require('../config');

// Behind the load balancer the app sees plain HTTP; "trust proxy" (set in
// app.js) makes req.secure reflect what the visitor actually used.
function httpsRedirect(req, res, next) {
  if (!config.isProduction || req.secure || req.path === '/health') return next();
  return res.redirect(301, `https://${req.headers.host}${req.originalUrl}`);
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
// One random token per session, sent back in a hidden field (or header) on
// every write. Only signed-in sessions are protected: an anonymous visitor
// has no session to abuse, and public forms use the honeypot and rate limit.

function csrfToken(req) {
  if (!req.session) return '';
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  return req.session.csrf;
}

function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

// Makes the token available to every template for signed-in users.
function csrfLocals(req, res, next) {
  res.locals.csrfToken = req.session && req.session.userId ? csrfToken(req) : '';
  next();
}

// Checks the token on writes. Multipart forms (file uploads) cannot be read
// until multer has parsed them, so those forms pass the token in the URL
// (?_csrf=...) instead of a hidden field.
function csrfProtect(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (!req.session || !req.session.userId) return next();
  // Only staff actions need the token: the admin site and sign-out. Public
  // forms change nothing on behalf of the signed-in user, and the field app
  // API is protected by a custom header instead (see routes/app).
  if (!req.path.startsWith('/admin/') && req.path !== '/sign-out') return next();
  const sent = (req.body && req.body._csrf) || req.query._csrf || req.get('x-csrf-token');
  if (sameToken(sent, req.session.csrf)) return next();
  return res.status(403).render('error', {
    title: 'Form expired',
    heading: 'This form has expired',
    message: 'For your security the form could not be sent. Go back, reload the page and try again.',
  });
}

// --- Rate limits ------------------------------------------------------------
// Counters are kept in memory per instance. That is acceptable for abuse
// protection (a limit that is slightly generous across instances still stops
// floods); it is not application state.

function limiter(limit, windowMinutes, message) {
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
  });
}

// Public forms: 5 submissions per IP per hour (team decision).
const publicFormLimit = limiter(5, 60, 'You have sent several forms in a short time. Please try again in an hour, or email us instead.');
// Sign-in and code entry: slows password guessing from one address.
const signInLimit = limiter(30, 15, 'Too many sign-in attempts from this network. Please try again in 15 minutes.');

// --- Forgot your password (v0.3) -------------------------------------------
// Two limits on asking for a reset link: 5 an hour from one address on the
// internet, and 3 an hour for one email address (so nobody can flood a
// colleague's inbox from many places).
const resetRequestLimit = limiter(5, 60, 'Too many password reset requests from this network. Please try again in an hour, or ask an SR&C admin.');

// The per-email limit must not reveal anything: when it is reached, the
// caller's own handler runs (it shows the usual "check your email" page) and
// simply no email is sent. Counted per typed address, whether or not that
// address has an account.
function resetEmailLimit(handler) {
  return rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 3,
    standardHeaders: false,
    legacyHeaders: false,
    keyGenerator: (req) => `reset:${String((req.body && req.body.email) || '').trim().toLowerCase().slice(0, 254)}`,
    handler,
  });
}

// The forgot-password and reset forms are used while signed out, so they
// cannot use the signed-in token check above. They get the same kind of
// token, kept in the visitor's (anonymous) session and checked by the route.
// It stops another website from submitting these forms from someone's browser.
const anonymousCsrfToken = (req) => csrfToken(req);
const anonymousCsrfValid = (req) => Boolean(req.session) && sameToken(String((req.body && req.body._csrf) || ''), req.session.csrf);

module.exports = { httpsRedirect, securityHeaders, csrfLocals, csrfProtect, csrfToken, publicFormLimit, signInLimit, resetRequestLimit, resetEmailLimit, anonymousCsrfToken, anonymousCsrfValid };
