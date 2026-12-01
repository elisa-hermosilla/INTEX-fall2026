// Every change listed under "Database changes" in the team's decisions file,
// applied on top of the baseline db/srandc_database.sql.
//
// Raw SQL is used (instead of the Knex schema builder) because the tables
// live in named schemas and two reporting views have to be rebuilt.

// Lookup tables that had no is_active column. Deactivating a value hides it
// from dropdowns without breaking rows that already point at it.
const LOOKUPS_WITHOUT_IS_ACTIVE = [
  'core.role',
  'core.pillar',
  'core.province',
  'core.project_type',
  'field.entry_type',
  'field.review_status',
  'field.edit_request_status',
  'crm.region',
  'crm.contact_status',
  'crm.inquiry_type',
  'crm.support_type',
  'crm.giving_range',
  'crm.likely_value',
  'cms.document_type',
  'uni.problem_status',
  'uni.application_status',
];

// Tables that are archived instead of deleted.
const ARCHIVABLE = ['crm.contact', 'crm.organization', 'cms.story', 'cms.document', 'uni.open_problem'];

// The baseline script grants rights to two group roles. New objects need the
// same grants, but only where those roles exist (they might not on a fresh
// database that was built some other way).
const GRANTS = `
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srandc_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON field.photo_person TO srandc_app;
    GRANT SELECT ON report.v_publishable_photo, report.v_public_story TO srandc_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srandc_readonly') THEN
    GRANT SELECT ON report.v_publishable_photo, report.v_public_story TO srandc_readonly;
  END IF;
END $$;`;

exports.up = async function up(knex) {
  // Both views select "table.*", so they must be dropped before the tables
  // under them change shape, then rebuilt at the end.
  await knex.raw('DROP VIEW report.v_public_story');
  await knex.raw('DROP VIEW report.v_publishable_photo');

  // --- Group photos: a photo can show several people, each with their own consent.
  await knex.raw(`
    CREATE TABLE field.photo_person (
      photo_id uuid NOT NULL,
      person_id uuid NOT NULL,
      CONSTRAINT photo_person_pk PRIMARY KEY (photo_id, person_id),
      CONSTRAINT photo_person_photo_id_fk FOREIGN KEY (photo_id) REFERENCES core.photo (id) ON DELETE CASCADE,
      CONSTRAINT photo_person_person_id_fk FOREIGN KEY (person_id) REFERENCES field.entry_person (id) ON DELETE CASCADE
    )`);
  await knex.raw('CREATE INDEX photo_person_person_id_idx ON field.photo_person (person_id)');
  await knex.raw(`COMMENT ON TABLE field.photo_person IS 'Who appears in each photo (many-to-many). No rows = no identifiable people. A photo is publishable only if every linked person has consent that has not been withdrawn.'`);

  // Keep any existing single-person links before the old column goes.
  await knex.raw(`
    INSERT INTO field.photo_person (photo_id, person_id)
    SELECT id, person_id FROM core.photo WHERE person_id IS NOT NULL`);
  await knex.raw('ALTER TABLE core.photo DROP COLUMN person_id');

  // --- Reviewers can hide one photo without rejecting the whole entry.
  await knex.raw('ALTER TABLE core.photo ADD COLUMN is_hidden boolean NOT NULL DEFAULT false');
  await knex.raw(`COMMENT ON COLUMN core.photo.is_hidden IS 'Hidden by a reviewer; never shown publicly.'`);

  // --- Archive instead of delete.
  for (const table of ARCHIVABLE) {
    const name = table.split('.')[1];
    await knex.raw(`ALTER TABLE ${table} ADD COLUMN archived_at timestamptz`);
    await knex.raw(`ALTER TABLE ${table} ADD COLUMN archived_by int`);
    await knex.raw(`ALTER TABLE ${table} ADD CONSTRAINT ${name}_archived_by_fk FOREIGN KEY (archived_by) REFERENCES core.staff_user (id)`);
    await knex.raw(`CREATE INDEX ${name}_archived_by_idx ON ${table} (archived_by)`);
    await knex.raw(`COMMENT ON COLUMN ${table}.archived_at IS 'Set when staff archive the record. Archived rows leave lists, dropdowns and the public site but keep their links.'`);
  }

  // --- Deactivate lookup values instead of deleting them.
  for (const table of LOOKUPS_WITHOUT_IS_ACTIVE) {
    await knex.raw(`ALTER TABLE ${table} ADD COLUMN is_active boolean NOT NULL DEFAULT true`);
  }

  // --- Fallback owner per inquiry type, used when AI triage suggests nobody.
  await knex.raw('ALTER TABLE crm.inquiry_type ADD COLUMN default_owner_user_id int');
  await knex.raw('ALTER TABLE crm.inquiry_type ADD CONSTRAINT inquiry_type_default_owner_user_id_fk FOREIGN KEY (default_owner_user_id) REFERENCES core.staff_user (id)');
  await knex.raw('CREATE INDEX inquiry_type_default_owner_user_id_idx ON crm.inquiry_type (default_owner_user_id)');

  // --- Duplicate detection no longer cares who recorded the entry.
  //     (The rule itself lives in the sync code; this keeps the docs honest.)
  await knex.raw(`COMMENT ON COLUMN field.field_entry.possible_duplicate_of_id IS 'Set on upload when another entry has the same project, date and type, whoever recorded it.'`);

  // --- Rebuild the two views.
  // A photo may appear publicly when it is uploaded, not hidden, from an
  // approved entry (or a staff upload), and nobody in it lacks consent.
  await knex.raw(`
    CREATE VIEW report.v_publishable_photo AS
    SELECT ph.*
    FROM core.photo ph
    LEFT JOIN field.field_entry e    ON e.id = ph.entry_id
    LEFT JOIN field.review_status rs ON rs.id = e.review_status_id
    WHERE ph.upload_status = 'uploaded'
      AND NOT ph.is_hidden
      AND (ph.entry_id IS NULL OR rs.code = 'approved')
      AND NOT EXISTS (
        SELECT 1
        FROM field.photo_person pp
        JOIN field.entry_person pe ON pe.id = pp.person_id
        WHERE pp.photo_id = ph.id
          AND (pe.consent_given_at IS NULL
               OR pe.withdrawn_at IS NOT NULL
               OR (pe.is_child AND pe.guardian_name IS NULL)))`);
  await knex.raw(`COMMENT ON VIEW report.v_publishable_photo IS 'Photos that may appear publicly: uploaded, not hidden, from an approved entry (or a staff upload), and every person linked through field.photo_person has consent (guardian for children) that has not been withdrawn.'`);

  await knex.raw(`
    CREATE VIEW report.v_public_story AS
    SELECT s.*, ae.pillar_id, ae.pillar_name, ae.project_id, ae.project_name
    FROM cms.story s
    JOIN report.v_approved_entry ae ON ae.id = s.source_entry_id
    WHERE s.published_at IS NOT NULL
      AND s.archived_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM field.entry_person pe
                      WHERE pe.entry_id = s.source_entry_id
                        AND (pe.consent_given_at IS NULL
                             OR pe.withdrawn_at IS NOT NULL
                             OR (pe.is_child AND pe.guardian_name IS NULL)))`);
  await knex.raw(`COMMENT ON VIEW report.v_public_story IS 'Published, non-archived stories whose source entry is approved and where no person in the entry has missing or withdrawn consent.'`);

  await knex.raw(GRANTS);
};

exports.down = async function down(knex) {
  await knex.raw('DROP VIEW report.v_public_story');
  await knex.raw('DROP VIEW report.v_publishable_photo');

  await knex.raw('ALTER TABLE crm.inquiry_type DROP COLUMN default_owner_user_id');
  for (const table of LOOKUPS_WITHOUT_IS_ACTIVE) {
    await knex.raw(`ALTER TABLE ${table} DROP COLUMN is_active`);
  }
  for (const table of ARCHIVABLE) {
    await knex.raw(`ALTER TABLE ${table} DROP COLUMN archived_by`);
    await knex.raw(`ALTER TABLE ${table} DROP COLUMN archived_at`);
  }
  await knex.raw('ALTER TABLE core.photo DROP COLUMN is_hidden');

  // Put back the single person link. A group photo keeps only one of its people.
  await knex.raw('ALTER TABLE core.photo ADD COLUMN person_id uuid');
  await knex.raw('ALTER TABLE core.photo ADD CONSTRAINT photo_person_id_fk FOREIGN KEY (person_id) REFERENCES field.entry_person (id) ON DELETE SET NULL');
  await knex.raw('CREATE INDEX photo_person_id_idx ON core.photo (person_id)');
  await knex.raw(`
    UPDATE core.photo ph SET person_id = pp.person_id
    FROM (SELECT DISTINCT ON (photo_id) photo_id, person_id FROM field.photo_person ORDER BY photo_id) pp
    WHERE pp.photo_id = ph.id`);
  await knex.raw('DROP TABLE field.photo_person');

  await knex.raw(`
    CREATE VIEW report.v_publishable_photo AS
    SELECT ph.*
    FROM core.photo ph
    LEFT JOIN field.field_entry e    ON e.id = ph.entry_id
    LEFT JOIN field.review_status rs ON rs.id = e.review_status_id
    LEFT JOIN field.entry_person pe  ON pe.id = ph.person_id
    WHERE ph.upload_status = 'uploaded'
      AND (ph.entry_id IS NULL OR rs.code = 'approved')
      AND (ph.person_id IS NULL OR (pe.consent_given_at IS NOT NULL AND pe.withdrawn_at IS NULL
                                   AND (NOT pe.is_child OR pe.guardian_name IS NOT NULL)))`);
  await knex.raw(`
    CREATE VIEW report.v_public_story AS
    SELECT s.*, ae.pillar_id, ae.pillar_name, ae.project_id, ae.project_name
    FROM cms.story s
    JOIN report.v_approved_entry ae ON ae.id = s.source_entry_id
    WHERE s.published_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM field.entry_person pe
                      WHERE pe.entry_id = s.source_entry_id
                        AND (pe.consent_given_at IS NULL OR pe.withdrawn_at IS NOT NULL))`);
};
