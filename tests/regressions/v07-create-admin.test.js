// v0.7: the starter admin's password is no longer in the repository; the
// first admin is made with "npm run create-admin".
//
//   - no tracked file contains the old temporary password
//   - the baseline script creates no staff account
//   - the script creates a working Admin, refuses a duplicate email, a weak
//     password and two passwords that differ, and never prints the password

const t = require('./lib')(__filename);
const { spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');

t.run(async ({ client, signIn, sql }) => {
  // The old password, built from parts so this file does not contain it either.
  const old = ['ChangeMe', 'SRandC', '2026'].join('-');
  const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  const hits = tracked.filter((f) => /\.(js|sql|md|json|ejs|css|txt|example)$/.test(f) && fs.existsSync(path.join(root, f)) && fs.readFileSync(path.join(root, f), 'utf8').includes(old));
  t.check('no tracked file contains the old starter password', hits.length === 0, hits.join(', '));
  const baseline = fs.readFileSync(path.join(root, 'db', 'srandc_database.sql'), 'utf8');
  t.check('the baseline script creates no staff account', !/INSERT INTO core\.staff_user/i.test(baseline) && !baseline.includes('admin@example.org'));
  t.check('...and this database has no starter account', (await sql(`select count(*)::int n from core.staff_user where email = 'admin@example.org'`))[0].n === 0);

  // The answers are piped in, one per line, as the script's header describes.
  const run = (lines) => spawnSync(process.execPath, ['scripts/create-admin.js'], { cwd: root, env: process.env, input: `${lines.join('\n')}\n`, encoding: 'utf8', timeout: 60000 });
  const good = 'four unrelated quiet words';
  const count = async (email) => (await sql(`select count(*)::int n from core.staff_user where lower(email) = ?`, [email]))[0].n;

  const weak = run(['Mere', 'Taukei', 'first.admin@example.org', 'password123', 'password123']);
  t.check('a common password is refused', weak.status === 1 && /too common/.test(weak.stderr) && (await count('first.admin@example.org')) === 0, String(weak.stderr).trim());
  const differ = run(['Mere', 'Taukei', 'first.admin@example.org', good, `${good}!`]);
  t.check('two passwords that differ are refused', differ.status === 1 && /do not match/.test(differ.stderr) && (await count('first.admin@example.org')) === 0, String(differ.stderr).trim());
  const badEmail = run(['Mere', 'Taukei', 'not an email', good, good]);
  t.check('a bad email is refused', badEmail.status === 1 && /valid email/.test(badEmail.stderr), String(badEmail.stderr).trim());

  const made = run(['Mere', 'Taukei', 'First.Admin@example.org', good, good]);
  t.check('a valid answer creates the account', made.status === 0 && (await count('first.admin@example.org')) === 1, `${made.status} ${String(made.stderr).trim()}`);
  t.check('the password is never printed', !`${made.stdout}${made.stderr}`.includes(good));
  const roles = await sql(`select r.code from core.user_role ur join core.role r on r.id = ur.role_id join core.staff_user u on u.id = ur.user_id where u.email = 'first.admin@example.org'`);
  t.check('it has the Admin role and nothing else', roles.length === 1 && roles[0].code === 'admin', JSON.stringify(roles));
  t.check('the audit log records it', (await sql(`select count(*)::int n from core.audit_log where summary like 'Admin account created from the command line%'`))[0].n === 1);

  const again = run(['Other', 'Person', 'first.admin@example.org', good, good]);
  t.check('the same email again is refused and nothing changes', again.status === 1 && /already exists/.test(again.stderr) && (await count('first.admin@example.org')) === 1, String(again.stderr).trim());

  // The new admin can really sign in and open an admin-only page.
  const c = client();
  await signIn(c, 'first.admin@example.org', { password: good });
  t.check('the new admin can sign in and open Users & Access', (await c.get('/admin/users')).status === 200);
});
