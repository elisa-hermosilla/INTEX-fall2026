// Version 0.3 database changes for "Forgot your password" and for the field
// app role rule (project-instructions/v0.3/v0.3-instructions.md, Phases 3-4).
//
// No new table: a password reset link is the same kind of thing as an invite
// link (a one-time token for one user, stored only as a hash, with an expiry
// and a used-at time), so core.user_invite gets a "purpose" column instead.

exports.up = async function up(knex) {
  // --- Reset links share the invite table. 'invite' = an admin sent a
  //     set-password link (72 hours); 'reset' = the person asked for one on
  //     the Forgot your password page (60 minutes).
  await knex.raw(`ALTER TABLE core.user_invite ADD COLUMN purpose varchar(20) NOT NULL DEFAULT 'invite'`);
  await knex.raw(`ALTER TABLE core.user_invite ADD CONSTRAINT user_invite_purpose_ck CHECK (purpose IN ('invite','reset'))`);
  await knex.raw(`COMMENT ON COLUMN core.user_invite.purpose IS 'invite = set-password link sent by an admin (72 hours). reset = link requested on the Forgot your password page (60 minutes).'`);
  await knex.raw(`COMMENT ON TABLE core.user_invite IS 'One-time set-password links: invites for new staff and password reset links. Only the hash of the token is stored; a link works once and then expires.'`);

  // --- A completed reset ends every session of that user and is recorded in
  //     core.sign_in as a marker row, which also clears a lockout (the lockout
  //     counts wrong passwords since the last success or reset).
  await knex.raw('ALTER TABLE core.sign_in DROP CONSTRAINT sign_in_ck2');
  await knex.raw(`ALTER TABLE core.sign_in ADD CONSTRAINT sign_in_ck2 CHECK (end_reason IS NULL OR end_reason IN ('signed_out','revoked','expired','password_reset'))`);
  await knex.raw('ALTER TABLE core.sign_in DROP CONSTRAINT sign_in_ck3');
  await knex.raw(`ALTER TABLE core.sign_in ADD CONSTRAINT sign_in_ck3 CHECK (outcome IN ('success','bad_password','locked','bad_code','password_reset'))`);
  await knex.raw(`COMMENT ON COLUMN core.sign_in.outcome IS 'success, bad_password, locked (account locked after 5 failures), bad_code (wrong MFA code) or password_reset (a marker written when the password is reset; not a sign-in).'`);

  // --- Demo data only: the admin demo account also gets the Field staff
  //     role, so the team can show the switch between the admin site and the
  //     field app. It does nothing on a database without that demo account
  //     (production). The seed gives the same roles after a reseed.
  await knex.raw(`
    INSERT INTO core.user_role (user_id, role_id)
    SELECT u.id, r.id
    FROM core.staff_user u CROSS JOIN core.role r
    WHERE lower(u.email) = 'admin.demo@example.org' AND r.code = 'field_staff'
      AND NOT EXISTS (SELECT 1 FROM core.user_role ur WHERE ur.user_id = u.id AND ur.role_id = r.id)`);
};

exports.down = async function down(knex) {
  await knex.raw(`
    DELETE FROM core.user_role ur USING core.staff_user u, core.role r
    WHERE ur.user_id = u.id AND ur.role_id = r.id AND lower(u.email) = 'admin.demo@example.org' AND r.code = 'field_staff'`);

  await knex.raw(`DELETE FROM core.sign_in WHERE outcome = 'password_reset'`);
  await knex.raw(`UPDATE core.sign_in SET end_reason = 'revoked' WHERE end_reason = 'password_reset'`);
  await knex.raw('ALTER TABLE core.sign_in DROP CONSTRAINT sign_in_ck3');
  await knex.raw(`ALTER TABLE core.sign_in ADD CONSTRAINT sign_in_ck3 CHECK (outcome IN ('success','bad_password','locked','bad_code'))`);
  await knex.raw('ALTER TABLE core.sign_in DROP CONSTRAINT sign_in_ck2');
  await knex.raw(`ALTER TABLE core.sign_in ADD CONSTRAINT sign_in_ck2 CHECK (end_reason IS NULL OR end_reason IN ('signed_out','revoked','expired'))`);

  await knex.raw(`DELETE FROM core.user_invite WHERE purpose = 'reset'`);
  await knex.raw('ALTER TABLE core.user_invite DROP CONSTRAINT user_invite_purpose_ck');
  await knex.raw('ALTER TABLE core.user_invite DROP COLUMN purpose');
};
