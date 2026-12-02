// Version 0.4, SEC-02: a photo that arrives after its field entry was
// approved is not public until a reviewer has looked at it.
//
// Before, the consent view asked only "is the entry approved?", so a worker
// could add a photo to an approved entry and it went straight onto the public
// site, unseen by any reviewer.
//
// core.photo gets three columns:
//   needs_review  true for a photo uploaded when its entry was already approved
//   reviewed_at / reviewed_by  set when a reviewer accepts such a photo
// and report.v_publishable_photo leaves out any photo still waiting.
// (Hiding such a photo uses the existing is_hidden column.)

const VIEW = (extra) => `
  CREATE OR REPLACE VIEW report.v_publishable_photo AS
  SELECT ph.id, ph.entry_id, ph.source, ph.file_key, ph.mime_type, ph.size_bytes, ph.width, ph.height,
         ph.alt_text, ph.upload_status, ph.uploaded_by, ph.created_at, ph.uploaded_at, ph.is_hidden
  FROM core.photo ph
  LEFT JOIN field.field_entry e ON e.id = ph.entry_id
  LEFT JOIN field.review_status rs ON rs.id = e.review_status_id
  WHERE ph.upload_status = 'uploaded'
    AND NOT ph.is_hidden
    ${extra}
    AND (ph.entry_id IS NULL OR rs.code = 'approved')
    AND NOT EXISTS (
      SELECT 1 FROM field.photo_person pp
      JOIN field.entry_person pe ON pe.id = pp.person_id
      WHERE pp.photo_id = ph.id
        AND (pe.consent_given_at IS NULL OR pe.withdrawn_at IS NOT NULL OR (pe.is_child AND pe.guardian_name IS NULL))
    )`;

exports.up = async function up(knex) {
  await knex.raw('ALTER TABLE core.photo ADD COLUMN needs_review boolean NOT NULL DEFAULT false');
  await knex.raw('ALTER TABLE core.photo ADD COLUMN reviewed_at timestamptz');
  await knex.raw('ALTER TABLE core.photo ADD COLUMN reviewed_by int');
  await knex.raw('ALTER TABLE core.photo ADD CONSTRAINT photo_reviewed_by_fk FOREIGN KEY (reviewed_by) REFERENCES core.staff_user (id)');
  await knex.raw(`COMMENT ON COLUMN core.photo.needs_review IS 'True for a photo that was uploaded after its field entry had been approved. It is not public until a reviewer accepts it (which clears this) or hides it.'`);
  await knex.raw(`COMMENT ON COLUMN core.photo.reviewed_at IS 'When a reviewer accepted a photo that arrived after approval.'`);
  await knex.raw(`COMMENT ON COLUMN core.photo.reviewed_by IS 'The reviewer who accepted it.'`);
  await knex.raw('CREATE INDEX photo_needs_review_idx ON core.photo (entry_id) WHERE needs_review');
  await knex.raw(VIEW('AND NOT ph.needs_review'));
};

exports.down = async function down(knex) {
  await knex.raw(VIEW(''));
  await knex.raw('DROP INDEX core.photo_needs_review_idx');
  await knex.raw('ALTER TABLE core.photo DROP CONSTRAINT photo_reviewed_by_fk');
  await knex.raw('ALTER TABLE core.photo DROP COLUMN reviewed_by');
  await knex.raw('ALTER TABLE core.photo DROP COLUMN reviewed_at');
  await knex.raw('ALTER TABLE core.photo DROP COLUMN needs_review');
};
