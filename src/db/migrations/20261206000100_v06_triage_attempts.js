// Version 0.6: remember failed AI triage attempts on the inquiry.
//
// Until now a failed AI call left nothing behind on the inquiry: no
// crm.ai_triage row is written when the AI does not answer. The recovery job
// therefore saw "never followed up" every 10 minutes, ran the whole follow-up
// again and re-sent the auto-reply and owner email each time (found on AWS,
// Dec 2).
//
// Two columns record the attempts so recovery can stop after three and wait
// 10 minutes between them. Columns on crm.inquiry were chosen over a "failed"
// row in crm.ai_triage: every screen and the accuracy figures read ai_triage
// as "the AI's suggestion", and each would have needed a filter.
//
// Additive only, so v0.5 code keeps working against a migrated database.

exports.up = async function up(knex) {
  await knex.raw('ALTER TABLE crm.inquiry ADD COLUMN triage_attempts smallint NOT NULL DEFAULT 0');
  await knex.raw('ALTER TABLE crm.inquiry ADD COLUMN triage_last_attempt_at timestamptz');
  await knex.raw('ALTER TABLE crm.inquiry ADD CONSTRAINT inquiry_triage_attempts_ck CHECK (triage_attempts >= 0)');
  await knex.raw(`COMMENT ON COLUMN crm.inquiry.triage_attempts IS 'How many AI triage calls for this inquiry failed. Recovery stops retrying at 3.'`);
  await knex.raw(`COMMENT ON COLUMN crm.inquiry.triage_last_attempt_at IS 'When AI triage was last tried by the follow-up or recovery (failed or claimed). Recovery waits 10 minutes after it.'`);
};

exports.down = async function down(knex) {
  await knex.raw('ALTER TABLE crm.inquiry DROP CONSTRAINT inquiry_triage_attempts_ck');
  await knex.raw('ALTER TABLE crm.inquiry DROP COLUMN triage_last_attempt_at');
  await knex.raw('ALTER TABLE crm.inquiry DROP COLUMN triage_attempts');
};
