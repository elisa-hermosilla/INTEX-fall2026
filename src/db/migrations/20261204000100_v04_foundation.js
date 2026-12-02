// Version 0.4, shared pieces (project-instructions/v0.4/v0.4-instructions.md, Phase 5).
//
// core.form_submission: one row per form that has been acted on, so a second
// copy of the same form (a double click, the Back button, a retry) is
// recognized and not acted on again. See src/services/submit-once.js.
// Only a hash of the form's one-time token is stored; the row says nothing
// about who sent it or what it contained.

exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE core.form_submission (
      token_hash char(64) NOT NULL,
      created_at timestamptz DEFAULT now() NOT NULL,
      result varchar(500),
      CONSTRAINT form_submission_pk PRIMARY KEY (token_hash)
    )`);
  await knex.raw('CREATE INDEX form_submission_created_at_idx ON core.form_submission (created_at)');
  await knex.raw(`COMMENT ON TABLE core.form_submission IS 'One row per submitted form (hash of its one-time token), so a repeat of the same form is not acted on twice. Rows older than a few days are removed by the cleanup script.'`);
  await knex.raw(`COMMENT ON COLUMN core.form_submission.result IS 'Where the first submission was sent afterwards (a site path), so a repeat can be answered the same way.'`);
  await knex.raw(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srandc_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON core.form_submission TO srandc_app;
      END IF;
    END $$;`);
};

exports.down = async function down(knex) {
  await knex.raw('DROP TABLE core.form_submission');
};
