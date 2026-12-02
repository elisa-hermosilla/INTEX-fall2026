// v0.3: two more kinds of email for the forgot-password flow.
//
// crm.email_message.email_type only accepts a fixed list (a CHECK
// constraint), so each new kind of email has to be added to that list
// before the app can record one.

const BEFORE = "'auto_reply','owner_notification','staff_reply','donor_update','mfa_code','invite','account_ready','university','other'";
const AFTER = "'auto_reply','owner_notification','staff_reply','donor_update','mfa_code','invite','account_ready','university','password_reset','password_changed','other'";

exports.up = async function up(knex) {
  await knex.raw('ALTER TABLE crm.email_message DROP CONSTRAINT email_message_ck2');
  await knex.raw(`ALTER TABLE crm.email_message ADD CONSTRAINT email_message_ck2 CHECK (email_type IN (${AFTER}))`);
  await knex.raw(`COMMENT ON COLUMN crm.email_message.email_type IS 'One of: auto_reply, owner_notification, staff_reply, donor_update, mfa_code, invite, account_ready, university, password_reset, password_changed, other.'`);
};

exports.down = async function down(knex) {
  await knex.raw('ALTER TABLE crm.email_message DROP CONSTRAINT email_message_ck2');
  // Rows of the two new kinds are kept, relabelled so the old list accepts them.
  await knex.raw(`UPDATE crm.email_message SET email_type = 'other' WHERE email_type IN ('password_reset','password_changed')`);
  await knex.raw(`ALTER TABLE crm.email_message ADD CONSTRAINT email_message_ck2 CHECK (email_type IN (${BEFORE}))`);
};
