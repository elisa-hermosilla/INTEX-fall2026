// Runs any script (an acceptance test, a one-off check) against a LOCAL
// throwaway database instead of the shared development database.
//
//   node tests/run-local.js <name> <script> [arguments...]
//   node tests/run-local.js acc tests/handoff.test.js
//   node tests/run-local.js mine --keep tests/shots.js out - - /about
//
// <name> is the local database to use; it is re-created from the template
// first, unless --keep comes before the script. See scripts/testdb.js.

const path = require('node:path');

const args = process.argv.slice(2);
const name = args.shift();
const keep = args[0] === '--keep' ? Boolean(args.shift()) : false;
const script = args.shift();
if (!name || !script) {
  console.log('Usage: node tests/run-local.js <name> [--keep] <script> [arguments...]');
  process.exit(1);
}

require('./local-env')(name, { fresh: !keep, env: { DB_POOL_MAX: process.env.DB_POOL_MAX || '5' } });
// The script sees its own arguments, as if it had been started directly.
process.argv = [process.argv[0], path.resolve(script), ...args];
require(path.resolve(script));
