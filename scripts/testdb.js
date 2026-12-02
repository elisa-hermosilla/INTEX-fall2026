// A throwaway LOCAL PostgreSQL for tests (npm run testdb -- <command>).
//
// Why: the team shares one development database. Regression tests create junk
// rows, break things on purpose and run many at once, so they must never touch
// it. This script runs a private PostgreSQL server on this computer, builds
// the SR&C database in it (baseline SQL, every migration, the demo seed) and
// hands out fresh copies of it in under a second.
//
// It only ever talks to 127.0.0.1 on its own port. It does not read
// DATABASE_URL from .env and cannot reach the shared database.
//
// Needs PostgreSQL 15+ installed on this computer (only the programs; no
// service has to be running). Set PG_BIN to its "bin" folder if it is not on
// PATH or in the usual Windows or macOS place.
//
// Commands:
//   start            start the private server (creates it on first use)
//   build            (re)build the template database; done automatically when
//                    the baseline, a migration or the seed has changed
//   clone <name>     drop and re-create the database <name> from the template
//   migrate <name>   apply new migration files to <name>, keeping its data
//   url <name>       print the connection string for <name>
//   stop             stop the private server
//   destroy          stop it and delete its files
//
// Other scripts use the functions exported at the bottom.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 54331;
const HOST = '127.0.0.1';
// Outside the project on purpose: not in Git, and not synced by OneDrive.
const HOME = path.join(os.tmpdir(), 'srandc-testdb');
const DATA = path.join(HOME, 'data');
// Every copy of the project (the main folder, a git worktree, a fresh clone)
// gets its own set of databases on the one private server, named after a
// short fingerprint of the folder's path. Two copies with different
// migrations can then be tested side by side without rebuilding each other's
// template.
const COPY = crypto.createHash('sha1').update(ROOT.toLowerCase()).digest('hex').slice(0, 6);
const STORAGE = path.join(HOME, `storage-${COPY}`);
const STAMP = path.join(HOME, `template-${COPY}.stamp`);
const TEMPLATE = `srandc_${COPY}_template`;

const dbName = (name) => (name === TEMPLATE ? TEMPLATE : `srandc_${COPY}_${name}`);
const url = (name) => `postgresql://postgres@${HOST}:${PORT}/${dbName(name)}`;
/** The short name back from a connection string made by url(). */
const nameFromUrl = (value) => new URL(value).pathname.replace(`/srandc_${COPY}_`, '');

// ---------------------------------------------------------------- finding PostgreSQL
function findBin() {
  const exe = process.platform === 'win32' ? '.exe' : '';
  const candidates = [];
  if (process.env.PG_BIN) candidates.push(process.env.PG_BIN);
  for (const dir of (process.env.PATH || '').split(path.delimiter)) candidates.push(dir);
  if (process.platform === 'win32') {
    const base = 'C:\\Program Files\\PostgreSQL';
    if (fs.existsSync(base)) for (const v of fs.readdirSync(base).sort((a, b) => Number(b) - Number(a))) candidates.push(path.join(base, v, 'bin'));
  } else {
    candidates.push('/opt/homebrew/opt/postgresql/bin', '/usr/local/opt/postgresql/bin', '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/15/bin');
  }
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, `initdb${exe}`)) && fs.existsSync(path.join(dir, `pg_ctl${exe}`))) return dir;
  }
  throw new Error('PostgreSQL programs (initdb, pg_ctl) were not found. Install PostgreSQL 15 or newer, or set PG_BIN to its "bin" folder.');
}

function pg(tool, args, { quiet = true } = {}) {
  const exe = process.platform === 'win32' ? '.exe' : '';
  const result = spawnSync(path.join(findBin(), tool + exe), args, { encoding: 'utf8', stdio: quiet ? 'pipe' : 'inherit' });
  if (result.status !== 0) throw new Error(`${tool} ${args.join(' ')} failed: ${(result.stderr || result.stdout || '').trim().slice(0, 600)}`);
  return result.stdout || '';
}

const CONNECT = ['-h', HOST, '-p', String(PORT), '-U', 'postgres'];

// ---------------------------------------------------------------- server
function isRunning() {
  const exe = process.platform === 'win32' ? '.exe' : '';
  const result = spawnSync(path.join(findBin(), `pg_isready${exe}`), ['-h', HOST, '-p', String(PORT)], { encoding: 'utf8' });
  return result.status === 0;
}

function start() {
  if (isRunning()) return;
  if (!fs.existsSync(path.join(DATA, 'PG_VERSION'))) {
    fs.mkdirSync(HOME, { recursive: true });
    // "trust" means no password, which is fine for a server that only listens
    // on this computer and only holds demo data.
    pg('initdb', ['-D', DATA, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8']);
  }
  // stdio must be "ignore" here: the server process inherits pg_ctl's output
  // pipes, and with pipes Node would wait for the server itself to exit.
  const exe = process.platform === 'win32' ? '.exe' : '';
  const result = spawnSync(path.join(findBin(), `pg_ctl${exe}`), ['-D', DATA, '-o', `-p ${PORT} -c listen_addresses=${HOST} -c max_connections=200`, '-l', path.join(HOME, 'server.log'), '-w', 'start'], { stdio: 'ignore' });
  if (result.status !== 0 || !isRunning()) throw new Error(`The local test PostgreSQL did not start. See ${path.join(HOME, 'server.log')}`);
}

function stop() {
  if (isRunning()) pg('pg_ctl', ['-D', DATA, '-m', 'fast', '-w', 'stop']);
}

// ---------------------------------------------------------------- template
// A fingerprint of everything the template is built from. When any of it
// changes, the template is rebuilt the next time it is needed.
function fingerprint() {
  const hash = crypto.createHash('sha1');
  const files = [path.join(ROOT, 'db', 'srandc_database.sql'), path.join(ROOT, 'src', 'db', 'seed.js')];
  for (const dir of [path.join(ROOT, 'src', 'db', 'migrations'), path.join(ROOT, 'src', 'db', 'seed-data')]) {
    for (const f of fs.readdirSync(dir).sort()) files.push(path.join(dir, f));
  }
  for (const f of files) hash.update(f).update(fs.readFileSync(f));
  return hash.digest('hex');
}

/** Environment for running the app or a script against one local database. */
function envFor(name, extra = {}) {
  return {
    ...process.env,
    DATABASE_URL: url(name),
    DATABASE_SSL: 'false',
    DATABASE_CA_PATH: '',
    NODE_ENV: 'development',
    EMAIL_MODE: 'dev',
    AI_MODE: 'mock',
    STORAGE_MODE: 'disk',
    STORAGE_DIR: path.join(STORAGE, name),
    ...extra,
  };
}

function node(args, name) {
  const result = spawnSync(process.execPath, args, { cwd: ROOT, env: envFor(name), encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`node ${args.join(' ')} failed:\n${(result.stderr || result.stdout || '').trim().slice(-1500)}`);
  return result.stdout;
}

function build({ force = false } = {}) {
  start();
  const want = fingerprint();
  const have = fs.existsSync(STAMP) ? fs.readFileSync(STAMP, 'utf8') : '';
  const exists = pg('psql', [...CONNECT, '-d', 'postgres', '-At', '-c', `select 1 from pg_database where datname = '${TEMPLATE}'`]).trim() === '1';
  if (exists && have === want && !force) return false;

  console.log('Building the local test database (baseline, migrations, seed) ...');
  pg('psql', [...CONNECT, '-d', 'postgres', '-q', '-c', `drop database if exists ${TEMPLATE} with (force)`]);
  pg('createdb', [...CONNECT, TEMPLATE]);
  // The baseline script is the same file "npm run db:setup" uses, but here it
  // can only reach this private server.
  pg('psql', [...CONNECT, '-d', TEMPLATE, '-q', '-v', 'ON_ERROR_STOP=1', '-f', path.join(ROOT, 'db', 'srandc_database.sql')]);
  node([require.resolve('knex/bin/cli.js'), 'migrate:latest'], TEMPLATE);
  node([path.join(ROOT, 'src', 'db', 'seed.js')], TEMPLATE);
  fs.writeFileSync(STAMP, want);
  return true;
}

/** Drops and re-creates srandc_<name> as a copy of the template. Returns its URL. */
function clone(name) {
  if (!/^[a-z0-9_]{1,40}$/.test(name)) throw new Error('Database names are lower-case letters, digits and underscores.');
  build();
  const db = dbName(name);
  pg('psql', [...CONNECT, '-d', 'postgres', '-q', '-c', `drop database if exists ${db} with (force)`]);
  pg('createdb', [...CONNECT, '-T', TEMPLATE, db]);
  // Each copy gets its own copy of the seeded files too.
  const from = path.join(STORAGE, TEMPLATE);
  const to = path.join(STORAGE, name);
  fs.rmSync(to, { recursive: true, force: true });
  if (fs.existsSync(from)) fs.cpSync(from, to, { recursive: true });
  return url(name);
}

/** Applies any new migration files to an existing copy (keeps its data). */
function migrate(name) {
  start();
  return node([require.resolve('knex/bin/cli.js'), 'migrate:latest'], name);
}

function destroy() {
  stop();
  fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}

module.exports = { start, stop, build, clone, migrate, destroy, url, nameFromUrl, envFor, isRunning, PORT, HOST };

if (require.main === module) {
  const [command, name] = process.argv.slice(2);
  try {
    if (command === 'start') { start(); console.log(`Local test PostgreSQL is running on ${HOST}:${PORT}`); }
    else if (command === 'build') { build({ force: true }); console.log('Template database built.'); }
    else if (command === 'clone') { console.log(clone(name || 'dev')); }
    else if (command === 'url') { console.log(url(name || 'dev')); }
    else if (command === 'migrate') { console.log(migrate(name || 'dev').trim()); }
    else if (command === 'stop') { stop(); console.log('Stopped.'); }
    else if (command === 'destroy') { destroy(); console.log('Stopped and deleted.'); }
    else console.log('Usage: npm run testdb -- start | build | clone <name> | migrate <name> | url <name> | stop | destroy');
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
