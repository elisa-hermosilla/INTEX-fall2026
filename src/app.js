// Express configuration. Kept separate from server.js so the app can be
// loaded without opening a port (useful for scripts and tests).

const path = require('node:path');
const express = require('express');
const compression = require('compression');
const config = require('./config');
const knex = require('./db/knex');
const helpers = require('./view-helpers');
const validation = require('./validation');
const { sessionMiddleware } = require('./middleware/session');
const navCounts = require('./services/nav-counts');
const { httpsRedirect, safeClientIp, canonicalPath, securityHeaders, csrfLocals, csrfProtect } = require('./middleware/security');
const { loadUser } = require('./middleware/auth');

const app = express();

app.disable('x-powered-by');
// How many proxies in front of the app to believe (TRUST_PROXY). On Elastic
// Beanstalk the app sits behind one load balancer; trusting that one hop makes
// req.secure and req.ip reflect the real visitor, which secure cookies, the
// HTTPS redirect and rate limiting all depend on. On a laptop it is 0, so a
// made-up X-Forwarded-For header is ignored.
app.set('trust proxy', config.trustProxy);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));

// Helpers such as icon() and fmtDate() are available in every template.
// asset('/css/x.css') adds ?v=<hash of the files>, so the static handler below can cache them for a year (PUB-06).
Object.assign(app.locals, helpers, { siteName: 'Solomon Rise & Care Association', aiMode: config.ai.mode, asset: require('./services/assets').asset, brandAsset: require('./services/brand-version').brandAsset });

app.use(safeClientIp);
app.use(httpsRedirect);
app.use(compression());
app.use(securityHeaders);

// Health check for the load balancer: 200 only when the database answers.
// Registered before sessions so it never touches the session table. It must
// answer within 3 seconds whatever the connection pool is doing: when every
// connection is busy, waiting for one would make the load balancer wait too,
// so the check races the query against a timer.
app.get('/health', async (req, res) => {
  const slow = new Promise((resolve) => { setTimeout(() => resolve('timeout'), 3000).unref(); });
  const ask = knex.raw('select 1').then(() => 'ok', (err) => err);
  const result = await Promise.race([ask, slow]);
  if (result === 'ok') return res.json({ status: 'ok', database: 'ok' });
  console.error(`Health check: database ${result === 'timeout' ? 'did not answer within 3 seconds' : `unreachable: ${result.message}`}`);
  return res.status(503).json({ status: 'degraded', database: result === 'timeout' ? 'busy' : 'unreachable' });
});

// Static files come before sessions so CSS, JS and icons never cost a
// database query. The service worker must always be re-checked by the
// browser, so it is never cached; everything else may be cached for a day.
// README and other notes that ship inside vendored libraries are not served.
app.use(
  express.static(path.join(__dirname, '..', 'public'), {
    index: false,
    maxAge: config.isProduction ? '1d' : 0,
    setHeaders(res, filePath) {
      if (filePath.endsWith('sw.js')) res.set('Cache-Control', 'no-cache');
      // A stylesheet or script requested with ?v=<version> never changes at that
      // address (the version is a hash of the file contents, see
      // services/assets.js), so it may be kept for a year (PUB-06).
      else if (res.req && res.req.query && typeof res.req.query.v === 'string' && /\.(css|js)$/.test(filePath)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
    },
  })
);

// One spelling per page address (lower case, no trailing slash).
app.use(canonicalPath);

// The sidebar badge counts are remembered for 30 seconds (LOAD-08). Any
// request that is not a plain read may have changed them (a decision, a new
// inquiry, a field app sync), so the memory is cleared once it has finished.
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') res.on('finish', navCounts.clear);
  next();
});

// An all-digit part of an address is always an id. One that is too large for
// the database's integer type cannot exist, so it is "not found" here, before
// any route asks the database about it (which used to crash with a 500).
app.use((req, res, next) => {
  for (const part of req.path.split('/')) {
    if (/^[0-9]+$/.test(part) && (part.length > 10 || Number(part) > validation.INT_MAX)) return next('route-not-found');
  }
  return next();
});

// Who is signed in is worked out BEFORE the body is read (v0.4, AUTH-03): a body
// that is too large is refused while it is being read, and that error page
// (413) must still know whether the person is inside the admin site, so it can
// keep the admin layout. Nothing here needs the body.
app.use(sessionMiddleware);
app.use(loadUser);
app.use(csrfLocals);

// Body parsers: ordinary HTML forms and small JSON bodies (field app sync).
app.use(express.urlencoded({ extended: true, limit: '200kb' }));
app.use(express.json({ limit: '200kb' }));

// Every request gets a body object (a POST with no body, or with a content
// type nobody parsed, has none), and no value anywhere in the body or the
// query string contains a null or other control character: PostgreSQL
// refuses those, which used to surface as "Something went wrong". Field names
// that could reach into JavaScript's own objects are dropped.
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function clean(value, depth = 0) {
  if (typeof value === 'string') return validation.stripControl(value);
  if (depth > 6) return undefined;
  if (Array.isArray(value)) return value.slice(0, 1000).map((v) => clean(v, depth + 1));
  if (value && typeof value === 'object' && !Buffer.isBuffer(value)) {
    const out = {};
    for (const key of Object.keys(value)) if (!UNSAFE_KEYS.has(key)) out[key] = clean(value[key], depth + 1);
    return out;
  }
  return value;
}
app.use((req, res, next) => {
  req.body = req.body && typeof req.body === 'object' ? (Buffer.isBuffer(req.body) ? req.body : clean(req.body)) : {};
  // req.query is computed by Express on each read; replace it with a cleaned copy.
  Object.defineProperty(req, 'query', { value: clean(req.query || {}), writable: true, configurable: true, enumerable: true });
  next();
});

// Values every template can use, plus one-time "flash" messages that survive
// the redirect after a successful form post (POST/Redirect/GET).
app.use((req, res, next) => {
  res.locals.currentPath = req.path;
  res.locals.query = req.query;
  res.locals.flash = (req.session && req.session.flash) || null;
  if (req.session && req.session.flash) delete req.session.flash;
  req.flash = (type, message) => {
    req.session.flash = { type, message };
  };
  next();
});

app.use(csrfProtect);

// Routes. Each area keeps its own files under src/routes/.
app.use(require('./routes/media'));
app.use(require('./routes/auth'));
app.use('/app', require('./routes/app'));
app.use('/admin', require('./routes/admin'));
app.use(require('./routes/public'));

const isApi = (req) => req.path.toLowerCase().startsWith('/app/api/');

// The error page keeps the layout of the part of the site the person is in:
// the admin sidebar inside the admin site, the public header and footer
// elsewhere (see views/error.ejs).
function errorPage(req, res, status, locals) {
  if (res.headersSent) return res.end();
  // An error raised while the body was being read comes before the middleware
  // that sets currentPath and flash; views/error.ejs needs them to choose and fill
  // the admin layout.
  if (res.locals.currentPath === undefined) res.locals.currentPath = req.path;
  if (res.locals.flash === undefined) res.locals.flash = null;
  return res.status(status).render('error', locals);
}

// No route matched.
app.use((req, res) => {
  if (isApi(req)) return res.status(404).json({ error: 'not_found' });
  return errorPage(req, res, 404, {
    title: 'Page not found',
    heading: 'Page not found',
    message: 'That address does not match any page on this site.',
  });
});

// What to tell the person for each kind of failure that is their request's
// fault, not the app's. Each says what was wrong, because "try again in a
// moment" is no help when trying again cannot work.
const CLIENT_ERRORS = {
  400: { code: 'bad_request', heading: 'That request could not be read', message: 'Something in the address or the form was not in a form this site understands. Go back, check what you entered and try again.' },
  413: { code: 'too_large', heading: 'That is too large to send', message: 'The form or file is larger than this site accepts. Shorten the text or choose a smaller file, then try again.' },
  415: { code: 'bad_request', heading: 'That kind of content is not accepted', message: 'The form was sent in a format this site does not accept. Go back and send it again from the page.' },
  409: { code: 'conflict', heading: 'That was already saved', message: 'The same thing was saved a moment ago, perhaps by a second click or by someone else. Go back and check before trying again.' },
};

// Express recognizes an error handler by its four arguments.
// Details go to the server log; the visitor gets a plain message.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  // The id check above uses this to fall through to "Page not found".
  if (err === 'route-not-found') {
    if (isApi(req)) return res.status(404).json({ error: 'not_found' });
    return errorPage(req, res, 404, { title: 'Page not found', heading: 'Page not found', message: 'That address does not match any page on this site.' });
  }

  let status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  // Last line of defence: a database error that means "the input was wrong"
  // (a value out of range, an impossible date, an id that does not exist) is
  // the request's fault. Routes should catch these with src/validation.js and
  // show a message beside the field; if one slips through, it is a 400, not a
  // crash. A duplicate that slipped through is a 409.
  if (status === 500 && validation.isBadInputError(err)) status = 400;
  if (status === 500 && validation.uniqueViolation(err)) status = 409;
  // A pool with no free connection within 5 seconds: the site is busy.
  const busy = status === 500 && /Timeout acquiring a connection|canceling statement due to statement timeout/i.test(String(err.message));
  if (busy) status = 503;

  if (status >= 500) console.error(err);
  else if (!CLIENT_ERRORS[status] || status === 400 || status === 409) console.warn(`${req.method} ${req.path} -> ${status}: ${String(err.message).split('\n')[0].slice(0, 200)}`);

  if (isApi(req)) {
    // The phone treats 5xx as "try again later" and 4xx as "this item needs
    // attention", so the label and the status must be honest.
    const code = CLIENT_ERRORS[status] ? CLIENT_ERRORS[status].code : status >= 500 ? 'server_error' : 'bad_request';
    return res.status(status).json({ error: code });
  }

  const known = CLIENT_ERRORS[status];
  if (known) return errorPage(req, res, status, { title: known.heading, heading: known.heading, message: known.message });
  if (busy) return errorPage(req, res, 503, { title: 'Busy', heading: 'The site is busy right now', message: 'Please wait a few seconds and try again.' });
  return errorPage(req, res, status, {
    title: 'Something went wrong',
    heading: 'Something went wrong',
    message: 'The page could not be loaded. Please try again in a moment.',
    // The technical message is shown only on a developer's own computer.
    detail: config.nodeEnv === 'development' ? err.message : null,
  });
});

module.exports = app;
