// Version 0.4, Area D (CRM-11): one-word names.
//
// A person who gave one name ("Mononym") used to be stored with "-" as the
// last name, and every screen, email subject and the edit form then showed
// "Mononym -". From now on the last name is an empty string. The column stays
// NOT NULL: an empty string already means "no last name", and keeping
// NOT NULL means no template ever has to cope with null as well.
//
// This migration repairs the rows already stored with "-". The audit log is
// append-only and is not rewritten (its old summaries keep their wording).

exports.up = async function up(knex) {
  await knex.raw(`UPDATE crm.contact SET last_name = '' WHERE last_name = '-'`);
  await knex.raw(`COMMENT ON COLUMN crm.contact.last_name IS 'Last name. An empty string when the person gave only one name (never a placeholder such as a hyphen).'`);
};

exports.down = async function down(knex) {
  // The old code expected a placeholder, so put one back for one-word names.
  await knex.raw(`UPDATE crm.contact SET last_name = '-' WHERE last_name = '' AND erased_at IS NULL`);
  await knex.raw('COMMENT ON COLUMN crm.contact.last_name IS NULL');
};
