// Creates an admin account from the command line (npm run create-admin).
//
// Why this exists (v0.7): the baseline SQL script used to create a starter
// admin whose temporary password was written in a comment, so anyone who
// could read the repository could read it. The baseline now creates no
// account at all. The first admin of a new database is made here instead,
// with a password only the person at the keyboard knows.
//
//   npm run create-admin
//
// It asks for a first name, last name, email and password (typed twice, not
// shown). The same four answers can be piped in, one per line, when there is
// nobody to type them:
//
//   printf 'Mere\nTaukei\nmere@example.org\n<password>\n<password>\n' | npm run create-admin
//
// The password is never taken from the command line itself, where it would
// stay in the shell history, and it is never printed or logged.
//
// The account gets the Admin role and works at once. Everyone else is then
// invited from Users & Access in the admin site. An email that already has an
// account is refused; nothing existing is ever changed.

const readline = require('node:readline');
const knex = require('../src/db/knex');
const accounts = require('../src/services/accounts');
const audit = require('../src/services/audit');

const interactive = Boolean(process.stdin.isTTY);
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: interactive });
// Piped answers arrive faster than the questions are asked, so they are queued.
const queued = [];
const waiting = [];
let closed = false;
if (!interactive) {
  rl.on('line', (line) => (waiting.length ? waiting.shift()(line) : queued.push(line)));
  rl.on('close', () => {
    closed = true;
    while (waiting.length) waiting.shift()('');
  });
}

/** Asks one question. With hidden: true the typed characters are not shown. */
function ask(question, { hidden = false } = {}) {
  if (!interactive) {
    if (queued.length) return Promise.resolve(queued.shift());
    if (closed) return Promise.resolve('');
    return new Promise((resolve) => waiting.push(resolve));
  }
  return new Promise((resolve) => {
    // readline echoes through this method; while a password is typed only the question itself is written.
    rl._writeToOutput = (text) => rl.output.write(hidden && !text.includes(question) ? '' : text);
    rl.question(question, (answer) => {
      rl._writeToOutput = (text) => rl.output.write(text);
      if (hidden) rl.output.write('\n');
      resolve(answer);
    });
  });
}

async function main() {
  const first_name = (await ask('First name: ')).trim();
  const last_name = (await ask('Last name: ')).trim();
  const email = (await ask('Email: ')).trim().toLowerCase();
  const password = await ask('Password (not shown): ', { hidden: true });
  const confirm = await ask('Password again: ', { hidden: true });

  if (!first_name || !last_name || first_name.length > 100 || last_name.length > 100) throw new Error('Enter a first and a last name (100 characters or fewer each).');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error('Enter a valid email address.');
  // The same rules as every password set in the admin site.
  const problem = await accounts.passwordProblem(password, { confirm, user: { first_name, last_name, email } });
  if (problem) throw new Error(problem);

  const role = await knex('role').where({ code: 'admin' }).first('id');
  if (!role) throw new Error('This database has no Admin role. Run the baseline script and the migrations first.');
  const passwordHash = await accounts.hashPassword(password);

  await knex.transaction(async (trx) => {
    const existing = await trx('staff_user').whereRaw('lower(email) = ?', [email]).first('id');
    if (existing) throw new Error('An account with that email already exists. Nothing was changed.');
    const [user] = await trx('staff_user').insert({ first_name, last_name, email, password_hash: passwordHash }).returning('id');
    await trx('user_role').insert({ user_id: user.id, role_id: role.id });
    // No signed-in person did this, so the entry has no user; the summary says where it came from.
    await audit.log(null, { action: 'create', table: 'core.staff_user', recordId: user.id, summary: `Admin account created from the command line (npm run create-admin): ${first_name} ${last_name}`, userId: null, trx });
  });
  console.log(`\nAdmin account created for ${email}. Sign in at /sign-in.`);
}

main()
  .catch((err) => {
    console.error(`\nNot created: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    rl.close();
    await knex.destroy();
  });
