// Proves the app runs from a fresh clone (npm run check:clone).
//
// Why this exists: for two versions a .gitignore rule hid src/storage/ from
// Git, so the app worked on the computer it was written on and failed with
// MODULE_NOT_FOUND for everyone else. Nothing on the author's machine can
// show that kind of mistake, so this script does what a teammate does:
//
//   1. git clone the current branch into a temporary folder
//   2. npm ci (installs exactly what package-lock.json lists)
//   3. load the app with a dummy environment, and resolve every require()
//      in src/ and scripts/, including the ones only reached in SES or S3 mode
//
// Only COMMITTED files are cloned. Commit first, then run this.
// The temporary folder is outside the project (and outside OneDrive) and is
// removed afterwards, whether the check passes or fails.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execSync, spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const git = (args) => execSync(`git ${args}`, { cwd: root, encoding: 'utf8' }).trim();

// Runs inside the clone. It loads the whole Express app, then checks every
// require('...') string in the source, so a file or package that is only
// needed on a rarely used path (for example Amazon SES) still fails here.
const PROBE = `
const fs = require('node:fs');
const path = require('node:path');
require('./src/app');
const problems = [];
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []);
// check-clone.js is skipped: it holds this text, which is not real require() calls.
for (const file of [...walk('src'), ...walk('scripts'), 'knexfile.js'].filter((f) => !f.endsWith('check-clone.js'))) {
  const text = fs.readFileSync(file, 'utf8');
  for (const m of text.matchAll(/require\\((['"])([^'"]+)\\1\\)/g)) {
    try { require.resolve(m[2], { paths: [path.resolve(path.dirname(file))] }); }
    catch (err) { problems.push(file + ' requires ' + m[2]); }
  }
}
if (problems.length) { console.error('Cannot resolve:\\n  ' + problems.join('\\n  ')); process.exit(1); }
console.log('App loaded and every require() resolves.');
process.exit(0);
`;

function run(label, command, options) {
  console.log(`\n> ${label}`);
  // One command line run by the shell, so "npm" finds npm.cmd on Windows.
  const result = spawnSync(command, { stdio: 'inherit', shell: true, ...options });
  if (result.status !== 0) throw new Error(`${label} failed (exit code ${result.status})`);
}

function main() {
  const branch = git('rev-parse --abbrev-ref HEAD');
  const dirty = git('status --porcelain');
  if (dirty) console.log('Note: uncommitted changes are NOT part of the clone, so they are not checked:\n' + dirty);

  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'srandc-clone-'));
  console.log(`Cloning branch "${branch}" into ${folder}`);
  let failed = null;
  try {
    run('git clone', `git clone --quiet --branch "${branch}" --single-branch "${root}" "${folder}"`);
    run('npm ci', 'npm ci --no-audit --no-fund', { cwd: folder });

    // A dummy environment: nothing here is real, and nothing connects. It
    // only has to satisfy src/config.js so every module can be loaded.
    const env = {
      ...process.env,
      NODE_ENV: 'development',
      DATABASE_URL: 'postgresql://nobody:nothing@127.0.0.1:1/none',
      DATABASE_SSL: 'false',
      SESSION_SECRET: 'check-clone-dummy-secret',
      EMAIL_MODE: 'dev',
      STORAGE_MODE: 'disk',
      AI_MODE: 'mock',
    };
    fs.writeFileSync(path.join(folder, 'check-clone-probe.js'), PROBE);
    run('load the app', 'node check-clone-probe.js', { cwd: folder, env });
  } catch (err) {
    failed = err;
  } finally {
    // Windows can hold a file for a moment after npm exits, so retry.
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    console.log(`Removed ${folder}`);
  }

  if (failed) {
    console.error(`\nFRESH CLONE CHECK FAILED: ${failed.message}`);
    process.exitCode = 1;
  } else {
    console.log(`\nFresh clone check passed for branch "${branch}".`);
  }
}

main();
