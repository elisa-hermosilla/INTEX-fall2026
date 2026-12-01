// Express configuration. Kept separate from server.js so the app can be
// loaded without opening a port (useful for tests later).

const path = require('node:path');
const express = require('express');
const config = require('./config');

const app = express();

app.disable('x-powered-by');
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));

// Parse normal HTML form posts and small JSON bodies.
app.use(express.urlencoded({ extended: false }));
app.use(express.json({ limit: '100kb' }));

app.use(express.static(path.join(__dirname, '..', 'public')));

app.use('/', require('./routes/index'));

// No route matched.
app.use((req, res) => {
  res.status(404).render('404', { title: 'Page not found' });
});

// Express recognises an error handler by its four arguments.
// Details go to the server log; the visitor gets a plain message.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).render('500', {
    title: 'Something went wrong',
    detail: config.isProduction ? null : err.message,
  });
});

module.exports = app;
