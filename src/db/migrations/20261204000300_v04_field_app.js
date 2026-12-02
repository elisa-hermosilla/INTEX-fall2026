// Version 0.4, field app (SEC-11).
//
// When a phone's session was ended from somewhere else (an admin ended it,
// the password was reset, the account was deactivated), the field app API
// tells the phone why, so the phone can clear the worker's saved history.
// The API finds the reason from the session id in the phone's cookie, by
// looking it up in core.sign_in.session_sid. That lookup had no index, so
// each one read the whole sign-in history.
//
// No table or column changes: only the index.

exports.up = async function up(knex) {
  await knex.raw('CREATE INDEX IF NOT EXISTS sign_in_session_sid_idx ON core.sign_in (session_sid)');
};

exports.down = async function down(knex) {
  await knex.raw('DROP INDEX IF EXISTS core.sign_in_session_sid_idx');
};
