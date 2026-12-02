// Removes rows that have done their job (npm run cleanup).
//
// Several tables only ever grew: every sign-in code, every set-password link,
// every sign-in attempt and every anonymous form token stayed forever. None
// of it is needed once it has expired, and the privacy policy promises that
// sign-in records are kept for 2 years, not indefinitely.
//
// What is removed, and when:
//   core.mfa_code         sign-in codes more than 1 day old (they expire after 10 minutes)
//   core.user_invite      set-password and reset links used or expired more than 7 days ago
//   core.trusted_device   "trust this device" records revoked or expired more than 30 days ago
//   core.form_submission  one-time form tokens more than 7 days old
//   public.session        sessions past their expiry time
//   core.sign_in          failed attempts more than 90 days old;
//                         finished sign-ins more than 2 years old
//   crm.email_message     the log of emails the system sent, more than 2 years old
//                         (v0.5; the same limit as sign-in records, and what
//                         the privacy policy says). An AI reply draft that
//                         pointed at a removed email keeps its text and
//                         loses only the link.
//   storage/dev-emails    (development only) email copies more than 7 days old
//
// Never touched: the audit log, contacts, entries, photos, or any sign-in
// that is still live.
//
// Safe to run at any time and as often as you like; run it weekly or monthly.
//   npm run cleanup              do it
//   npm run cleanup -- --dry-run only count what would be removed

const fs = require('node:fs/promises');
const path = require('node:path');
const config = require('../src/config');
const knex = require('../src/db/knex');

const dryRun = process.argv.includes('--dry-run');

const JOBS = [
  ['sign-in codes older than 1 day', 'core.mfa_code', `created_at < now() - interval '1 day'`],
  ['set-password and reset links used or expired over 7 days ago', 'core.user_invite', `(used_at < now() - interval '7 days') or (expires_at < now() - interval '7 days')`],
  ['trusted devices revoked or expired over 30 days ago', 'core.trusted_device', `(revoked_at < now() - interval '30 days') or (expires_at < now() - interval '30 days')`],
  ['one-time form tokens older than 7 days', 'core.form_submission', `created_at < now() - interval '7 days'`],
  ['expired sessions', 'public.session', 'expire < now()'],
  ['failed sign-in attempts older than 90 days', 'core.sign_in', `outcome <> 'success' and started_at < now() - interval '90 days'`],
  ['finished sign-ins older than 2 years', 'core.sign_in', `outcome = 'success' and ended_at is not null and started_at < now() - interval '2 years'`],
  ['emails in the email log older than 2 years', 'crm.email_message', `created_at < now() - interval '2 years'`],
];

async function oldDevEmails() {
  if (config.email.mode !== 'dev' || config.storage.mode !== 'disk') return null;
  const dir = path.join(config.storage.diskDir, 'dev-emails');
  let names;
  try {
    names = await fs.readdir(dir);
  } catch {
    return 0;
  }
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const name of names) {
    if (!name.endsWith('.html')) continue;
    const file = path.join(dir, name);
    const stat = await fs.stat(file);
    if (stat.mtimeMs < cutoff) {
      if (!dryRun) await fs.unlink(file);
      removed += 1;
    }
  }
  return removed;
}

async function main() {
  console.log(dryRun ? 'Dry run: nothing is removed.\n' : 'Cleaning up...\n');
  for (const [label, table, where] of JOBS) {
    // Table names and conditions are fixed text above, never input.
    const result = dryRun
      ? await knex.raw(`select count(*)::int as n from ${table} where ${where}`)
      : await knex.raw(`with gone as (delete from ${table} where ${where} returning 1) select count(*)::int as n from gone`);
    console.log(`  ${String(result.rows[0].n).padStart(7)}  ${label}`);
  }
  const files = await oldDevEmails();
  if (files !== null) console.log(`  ${String(files).padStart(7)}  development email copies older than 7 days`);
  console.log(dryRun ? '\nRun without --dry-run to remove them.' : '\nDone.');
}

main()
  .catch((err) => {
    console.error(`Cleanup failed: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => knex.destroy());
