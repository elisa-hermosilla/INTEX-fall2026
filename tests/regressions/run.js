// Runs every regression test (npm run test:regressions).
//
// Each file in this folder named *.test.js is one test. It runs in its own
// process against its own fresh copy of the local test database (see
// scripts/testdb.js), so tests cannot disturb each other or the shared
// development database, and can be as destructive as they need to be.
//
//   npm run test:regressions                 all tests
//   npm run test:regressions -- sec-01 csrf  only files whose name contains one of these words
//
// A test file starts with:
//   const t = require('./lib')(__filename);
// and ends with:
//   t.done();
// See lib.js.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const testdb = require('../../scripts/testdb');

const only = process.argv.slice(2).map((s) => s.toLowerCase());
const files = fs
  .readdirSync(__dirname)
  .filter((f) => f.endsWith('.test.js'))
  .filter((f) => only.length === 0 || only.some((word) => f.toLowerCase().includes(word)))
  .sort();

if (files.length === 0) {
  console.log('No regression tests matched.');
  process.exit(0);
}

testdb.build();

let failedFiles = 0;
let passed = 0;
let failed = 0;
const started = Date.now();

files.forEach((file, index) => {
  // A fresh database per file; a different port per file so a slow shutdown
  // of one test cannot block the next.
  const name = `reg_${index}`;
  testdb.clone(name);
  const env = testdb.envFor(name, { TEST_PORT: String(3400 + index), DB_POOL_MAX: process.env.DB_POOL_MAX || '5' });
  console.log(`\n=== ${file}`);
  const result = spawnSync(process.execPath, [path.join(__dirname, file)], { cwd: path.join(__dirname, '..', '..'), env, encoding: 'utf8', timeout: 5 * 60 * 1000 });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  // Show the checks; hide the dev-mode email printouts, which are long.
  const lines = output.split('\n').filter((l) => /^(PASS|FAIL|SKIP|ERROR)\b/.test(l) || /checks passed/.test(l));
  console.log(lines.join('\n') || output.slice(-800));
  passed += lines.filter((l) => l.startsWith('PASS')).length;
  failed += lines.filter((l) => l.startsWith('FAIL') || l.startsWith('ERROR')).length;
  if (result.status !== 0) {
    failedFiles += 1;
    if (!lines.some((l) => l.startsWith('FAIL') || l.startsWith('ERROR'))) {
      failed += 1;
      console.log(`ERROR  ${file} ended with exit code ${result.status}${result.signal ? ` (${result.signal})` : ''}\n${output.slice(-1200)}`);
    }
  }
});

console.log(`\n${passed} checks passed, ${failed} failed, in ${files.length} test files (${Math.round((Date.now() - started) / 1000)} s).`);
process.exitCode = failedFiles ? 1 : 0;
