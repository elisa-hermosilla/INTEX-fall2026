// Version 0.4, Area E (Site Management, Manage Data, University Board).
//
// 1. cms.content_version remembers what each draft started from (SITE-03) and
//    who changed each field and when (SITE-04):
//      base_data   the published values at the moment the draft was created.
//                  Publishing applies only the fields the draft changed
//                  compared with this, so a field edited elsewhere in the
//                  meantime (Manage Data) is not silently put back.
//      field_log   { field: { by: staff id, at: ISO time } } for fields changed
//                  in the draft, for the publish confirm step and draft banner.
//      edit_no     counts saves of the draft (a version token for stale forms).
//
// 2. uni.application_score.max_points (SITE-05): the points a criterion was
//    worth when the application was scored, so retiring or changing a
//    criterion later cannot make totals exceed their maximum. Existing rows
//    are filled from the criterion as it is now (never below the score already given). A trigger fills it for any
//    insert that does not give it (the demo seed, old code), so the column can
//    be NOT NULL.
//
// 3. updated_at on the tables Manage Data edits (Phase 5, stale forms): the
//    version token a form carries. A table that already has one keeps it.
//    The shared set_updated_at() trigger keeps it current.

// Tables edited through the generic Manage Data forms and the University Board
// that had no updated_at before.
const NEEDS_UPDATED_AT = [
  'cms.board_member', 'cms.document', 'cms.pillar_goal', 'uni.rubric_criterion', 'uni.open_problem', 'crm.organization',
  'core.province', 'crm.region',
  'core.pillar', 'core.project_type', 'field.entry_type', 'field.review_status', 'field.edit_request_status',
  'crm.contact_status', 'crm.inquiry_type', 'crm.support_type', 'crm.giving_range', 'crm.likely_value',
  'cms.document_type', 'uni.problem_status', 'uni.application_status',
];

exports.up = async function up(knex) {
  // --- 1. drafts remember their starting point and who changed what
  await knex.raw('ALTER TABLE cms.content_version ADD COLUMN base_data jsonb');
  await knex.raw(`ALTER TABLE cms.content_version ADD COLUMN field_log jsonb NOT NULL DEFAULT '{}'::jsonb`);
  await knex.raw('ALTER TABLE cms.content_version ADD COLUMN edit_no int NOT NULL DEFAULT 1');
  await knex.raw(`COMMENT ON COLUMN cms.content_version.base_data IS 'For a draft: the published values when the draft was created. Publishing applies only the fields that differ from this. Null for drafts made before v0.4 (every field is applied).'`);
  await knex.raw(`COMMENT ON COLUMN cms.content_version.field_log IS 'For a draft: { field: { by: staff id, at: time } } for each field changed in the draft.'`);
  await knex.raw(`COMMENT ON COLUMN cms.content_version.edit_no IS 'Number of times the draft was saved; part of the version token a Site Management form carries.'`);

  // --- 2. the points each score was worth
  await knex.raw('ALTER TABLE uni.application_score ADD COLUMN max_points int');
  await knex.raw('UPDATE uni.application_score s SET max_points = GREATEST(c.max_points, s.score) FROM uni.rubric_criterion c WHERE c.id = s.criterion_id');
  await knex.raw(`
    CREATE FUNCTION uni.fill_score_max_points() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.max_points IS NULL THEN
        SELECT max_points INTO NEW.max_points FROM uni.rubric_criterion WHERE id = NEW.criterion_id;
      END IF;
      RETURN NEW;
    END $$`);
  await knex.raw('CREATE TRIGGER application_score_max_points BEFORE INSERT ON uni.application_score FOR EACH ROW EXECUTE FUNCTION uni.fill_score_max_points()');
  await knex.raw('ALTER TABLE uni.application_score ALTER COLUMN max_points SET NOT NULL');
  await knex.raw('ALTER TABLE uni.application_score ADD CONSTRAINT application_score_max_points_ck CHECK (max_points >= 0 AND score <= max_points)');
  await knex.raw(`COMMENT ON COLUMN uni.application_score.max_points IS 'The most this criterion was worth when the score was given. Totals and maximums use it, so changing or retiring a criterion later does not distort past scores.'`);

  // --- 3. version tokens for Manage Data forms
  for (const table of NEEDS_UPDATED_AT) {
    const name = table.split('.')[1];
    await knex.raw(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()`);
    await knex.raw(`DROP TRIGGER IF EXISTS ${name}_updated_at ON ${table}`);
    await knex.raw(`CREATE TRIGGER ${name}_updated_at BEFORE UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION core.set_updated_at()`);
  }
};

exports.down = async function down(knex) {
  for (const table of NEEDS_UPDATED_AT) {
    const name = table.split('.')[1];
    await knex.raw(`DROP TRIGGER IF EXISTS ${name}_updated_at ON ${table}`);
    await knex.raw(`ALTER TABLE ${table} DROP COLUMN IF EXISTS updated_at`);
  }
  await knex.raw('ALTER TABLE uni.application_score DROP CONSTRAINT application_score_max_points_ck');
  await knex.raw('DROP TRIGGER application_score_max_points ON uni.application_score');
  await knex.raw('DROP FUNCTION uni.fill_score_max_points()');
  await knex.raw('ALTER TABLE uni.application_score DROP COLUMN max_points');
  await knex.raw('ALTER TABLE cms.content_version DROP COLUMN edit_no');
  await knex.raw('ALTER TABLE cms.content_version DROP COLUMN field_log');
  await knex.raw('ALTER TABLE cms.content_version DROP COLUMN base_data');
};
