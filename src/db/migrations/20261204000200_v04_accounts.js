// Version 0.4, sign-in and accounts (SEC-08, SEC-10, SEC-11, AUTH-02).
//
// 1. The lockout moves onto core.staff_user.
//    Before, "is this account locked?" was answered by counting rows in
//    core.sign_in, and the count was written by a separate statement. Twenty
//    five wrong passwords sent at the same moment were all checked, because
//    each one counted before any of the others had been written (SEC-10). An
//    attempt made while locked was also stored, which let anyone keep an
//    account locked for good (SEC-08).
//    Now three columns hold the state, and one UPDATE both checks and counts
//    (see reserveAttempt in src/services/accounts.js), so the database decides
//    who was first. It also gives the admin screen something to show and to
//    clear: "Locked" and the Unlock button (AUTH-02).
//
// 2. core.trusted_device gets last_used_at, so the user page can show when a
//    remembered browser last skipped the emailed code (SEC-11).

exports.up = async function up(knex) {
  await knex.raw('ALTER TABLE core.staff_user ADD COLUMN failed_sign_ins smallint NOT NULL DEFAULT 0');
  await knex.raw('ALTER TABLE core.staff_user ADD COLUMN failed_since timestamptz');
  await knex.raw('ALTER TABLE core.staff_user ADD COLUMN locked_until timestamptz');
  await knex.raw('ALTER TABLE core.staff_user ADD CONSTRAINT staff_user_failed_sign_ins_ck CHECK (failed_sign_ins >= 0)');
  await knex.raw(`COMMENT ON COLUMN core.staff_user.failed_sign_ins IS 'Wrong passwords and wrong sign-in codes since failed_since. Set back to 0 by a finished sign-in, a password change or an admin''s Unlock.'`);
  await knex.raw(`COMMENT ON COLUMN core.staff_user.failed_since IS 'When the current run of failed attempts began. A run older than 15 minutes starts again from 1.'`);
  await knex.raw(`COMMENT ON COLUMN core.staff_user.locked_until IS 'Sign-in is refused until this time (15 minutes after the 5th failed attempt). Attempts made while locked change nothing, so they cannot extend the lock.'`);

  await knex.raw('ALTER TABLE core.trusted_device ADD COLUMN last_used_at timestamptz');
  await knex.raw(`COMMENT ON COLUMN core.trusted_device.last_used_at IS 'When this remembered browser last signed in without the emailed code.'`);

  // Carry over a lock that is in force right now under the old rule (5 wrong
  // passwords in the last 15 minutes with no success or reset since), so
  // deploying this version does not quietly unlock an account under attack.
  await knex.raw(`
    UPDATE core.staff_user u
    SET failed_sign_ins = f.n, failed_since = f.first_at, locked_until = f.last_at + interval '15 minutes'
    FROM (
      SELECT s.user_id, count(*) AS n, min(s.started_at) AS first_at, max(s.started_at) AS last_at
      FROM core.sign_in s
      WHERE s.outcome = 'bad_password'
        AND s.started_at > now() - interval '15 minutes'
        AND s.started_at > coalesce((SELECT max(x.started_at) FROM core.sign_in x WHERE x.user_id = s.user_id AND x.outcome IN ('success', 'password_reset')), '-infinity')
      GROUP BY s.user_id
      HAVING count(*) >= 5
    ) f
    WHERE f.user_id = u.id`);
};

exports.down = async function down(knex) {
  await knex.raw('ALTER TABLE core.trusted_device DROP COLUMN last_used_at');
  await knex.raw('ALTER TABLE core.staff_user DROP CONSTRAINT staff_user_failed_sign_ins_ck');
  await knex.raw('ALTER TABLE core.staff_user DROP COLUMN locked_until');
  await knex.raw('ALTER TABLE core.staff_user DROP COLUMN failed_since');
  await knex.raw('ALTER TABLE core.staff_user DROP COLUMN failed_sign_ins');
};
