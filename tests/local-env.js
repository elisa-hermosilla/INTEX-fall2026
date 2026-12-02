// Points this process at a LOCAL throwaway database before the app is loaded.
//
//   require('./local-env')('myname');          // must be the first line of a script
//   const { startApp, launch, signIn, knex } = require('./helpers');
//
// It sets DATABASE_URL (and the dev-mode switches) in process.env. Because
// src/config.js reads .env with dotenv, which never replaces a variable that
// is already set, the app then uses the local copy instead of the shared
// development database. It refuses to continue if that did not work.
//
// Options: { fresh: true } re-creates the database from the template first
// (the default re-uses it if it exists); { env: {...} } adds overrides.

const testdb = require('../scripts/testdb');

module.exports = function localEnv(name, { fresh = false, env = {} } = {}) {
  if (fresh) testdb.clone(name);
  else testdb.start();
  Object.assign(process.env, testdb.envFor(name, env));

  const config = require('../src/config');
  const host = new URL(config.db.url);
  if (host.hostname !== testdb.HOST || Number(host.port) !== testdb.PORT) {
    throw new Error('Refusing to run: the app is not pointed at the local test database.');
  }
  return { url: config.db.url, name };
};
