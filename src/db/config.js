// Database settings shared by the Express app, the Knex CLI (via knexfile.js)
// and the setup/check scripts.

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');

// With a CA bundle (RDS in production) the server certificate and hostname
// are verified. Without one (Supabase in dev) the connection is still
// encrypted, but the certificate is not checked against a CA.
function sslOption() {
  if (!config.db.ssl) return false;
  if (config.db.caPath) {
    return { ca: fs.readFileSync(config.db.caPath, 'utf8'), rejectUnauthorized: true };
  }
  return { rejectUnauthorized: false };
}

const connection = {
  connectionString: config.db.url,
  ssl: sslOption(),
};

module.exports = {
  client: 'pg',
  connection,
  // The SQL script puts tables in six schemas with unique table names, so
  // listing them here lets queries use bare names like knex('contact').
  searchPath: ['core', 'field', 'crm', 'cms', 'uni', 'report', 'public'],
  // One small pool per app process. The Supabase session pooler has a low
  // connection limit, so keep max modest.
  pool: { min: 0, max: config.db.poolMax },
  migrations: {
    directory: path.join(__dirname, 'migrations'),
    // Keep Knex's bookkeeping tables out of the app schemas.
    schemaName: 'public',
  },
};
