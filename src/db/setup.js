// Creates (or resets) the database from db/srandc_database.sql.
//
// WARNING: the script begins with DROP SCHEMA ... CASCADE, so it wipes every
// SR&C table before rebuilding. It is for the development database only.
//
// Usage: npm run db:setup

const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const config = require('../config');
const dbConfig = require('./config');

const SQL_FILE = path.join(__dirname, '..', '..', 'db', 'srandc_database.sql');

async function main() {
  if (config.isProduction) {
    throw new Error('Refusing to run: NODE_ENV is production and this script drops every SR&C schema.');
  }

  const host = new URL(config.db.url).hostname;
  console.log(`Target database host: ${host}`);

  const sql = fs.readFileSync(SQL_FILE, 'utf8');
  const client = new Client(dbConfig.connection);
  await client.connect();
  try {
    // A query with no parameters uses the simple protocol, which accepts the
    // whole multi-statement file (including its own BEGIN/COMMIT) in one call.
    await client.query(sql);
    console.log('Database created from db/srandc_database.sql');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(`Database setup failed: ${err.message}`);
  if (err.position) console.error(`At character ${err.position} of the SQL file`);
  process.exitCode = 1;
});
