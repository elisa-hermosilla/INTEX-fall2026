// Express configuration. Kept separate from server.js so the app can be
// loaded without opening a port (useful for scripts and tests).

const path = require('node:path');
const express = require('express');
const compression = require('compression');
const config = require('./config');
const knex = require('./db/knex');
const helpers = require('./view-helpers');
const { sessionMiddleware } = require('./middleware/session');
const { httpsRedirect, securityHeaders, csrfLocals, csrfProtect } = require('./middleware/security');
const { loadUser } = require('./middleware/auth');

const app = express();

app.disable('x-powered-by');
// On Elastic Beanstalk the app sits behind one load balancer. Trusting that
// one hop makes req.secure and req.ip reflect the real visitor, which secure
// cookies, the HTTPS redirect and rate limiting all depend on.
app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));

// Helpers such as icon() and fmtDate() are available in every template.
Object.assign(app.locals, helpers, { siteName: 'Solomon Rise & Care Association', aiMode: config.ai.mode });

app.use(httpsRedirect);
app.use(compression());
app.use(securityHeaders);

// Health check for the load balancer: 200 only when the database answers.
// Registered before sessions so it never touches the session table.
app.get('/health', async (req, res) => {
  try {
    await knex.raw('select 1').timeout(3000);
    res.json({ status: 'ok', database: 'ok' });
  } catch (err) {
    console.error(`Health check: database unreachable: ${err.message}`);
    res.status(503).json({ status: 'degraded', database: 'unreachable' });
  }
});

// Static files come before sessions so CSS, JS and icons never cost a
// database query. The service worker must always be re-checked by the
// browser, so it is never cached; everything else may be cached for a day.
app.use(
  express.static(path.join(__dirname, '..', 'public'), {
    index: false,
    maxAge: config.isProduction ? '1d' : 0,
    setHeaders(res, filePath) {
      if (filePath.endsWith('sw.js')) res.set('Cache-Control', 'no-cache');
    },
  })
);

// Body parsers: ordinary HTML forms and small JSON bodies (field app sync).
app.use(express.urlencoded({ extended: true, limit: '200kb' }));
app.use(express.json({ limit: '200kb' }));

app.use(sessionMiddleware);
app.use(loadUser);
app.use(csrfLocals);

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

// No route matched.
app.use((req, res) => {
  if (req.path.startsWith('/app/api/')) return res.status(404).json({ error: 'not_found' });
  return res.status(404).render('error', {
    title: 'Page not found',
    heading: 'Page not found',
    message: 'That address does not match any page on this site.',
  });
});

// Express recognises an error handler by its four arguments.
// Details go to the server log; the visitor gets a plain message.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  if (req.path.startsWith('/app/api/')) return res.status(status).json({ error: 'server_error' });
  if (res.headersSent) return res.end();
  return res.status(status).render('error', {
    title: 'Something went wrong',
    heading: 'Something went wrong',
    message: 'The page could not be loaded. Please try again in a moment.',
    detail: config.isProduction ? null : err.message,
  });
});

module.exports = app;
