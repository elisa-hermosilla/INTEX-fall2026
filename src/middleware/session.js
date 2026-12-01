// Sessions stored in Postgres (public.session), so nothing lives in server
// memory and any instance behind the load balancer can serve any request.
//
// The store is a few lines on top of our existing Knex pool rather than
// connect-pg-simple, which would open a second connection pool. The table
// has the same shape connect-pg-simple uses.

const session = require('express-session');
const config = require('../config');
const knex = require('../db/knex');

const HOUR = 60 * 60 * 1000;
const ADMIN_IDLE_MS = 8 * HOUR; // admin sessions end after 8 hours of inactivity
const FIELD_SESSION_MS = 30 * 24 * HOUR; // field app sessions last about 30 days

const table = () => knex.withSchema('public').table('session');

function expiryOf(sess) {
  const maxAge = sess && sess.cookie && sess.cookie.originalMaxAge;
  return new Date(Date.now() + (maxAge || ADMIN_IDLE_MS));
}

class KnexSessionStore extends session.Store {
  get(sid, cb) {
    table()
      .where({ sid })
      .andWhere('expire', '>', knex.fn.now())
      .first()
      .then((row) => cb(null, row ? row.sess : null), cb);
  }

  set(sid, sess, cb) {
    table()
      .insert({ sid, sess: JSON.stringify(sess), expire: expiryOf(sess) })
      .onConflict('sid')
      .merge()
      .then(() => {
        // Tidy up old rows now and then instead of running a scheduled job.
        if (Math.random() < 0.02) table().where('expire', '<', knex.fn.now()).del().catch(() => {});
        if (cb) cb(null);
      }, cb);
  }

  // Called on requests that did not change the session: just push the expiry
  // forward, which is what makes the timeout an *inactivity* timeout.
  touch(sid, sess, cb) {
    table()
      .where({ sid })
      .update({ expire: expiryOf(sess) })
      .then(() => cb && cb(null), cb);
  }

  destroy(sid, cb) {
    table()
      .where({ sid })
      .del()
      .then(() => cb && cb(null), cb);
  }
}

const store = new KnexSessionStore();

const sessionMiddleware = session({
  name: 'srca.sid',
  secret: config.sessionSecret,
  store,
  resave: false,
  // No cookie and no database row for visitors who never sign in.
  saveUninitialized: false,
  // Refresh the cookie on every response so the idle clock restarts.
  rolling: true,
  cookie: {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: 'lax',
    maxAge: ADMIN_IDLE_MS,
  },
});

module.exports = { sessionMiddleware, store, ADMIN_IDLE_MS, FIELD_SESSION_MS };
