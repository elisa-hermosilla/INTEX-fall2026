// Version 0.7: give the database roles back their read access to one report view.
//
// Found while building the full v0.7 SQL script. The v0.4 migration
// (20261204000700_v04_public) dropped and re-created
// report.v_business_monthly_revenue. Dropping a view also drops its grants,
// and that migration did not grant them again. Where the app signs in to the
// database as the owner of the tables nothing was noticed. Where it signs in
// with the least-privilege role srandc_app, the business pages and the
// Impact page charts would fail with "permission denied".
//
// The same statement as the baseline script uses for every report view, so
// it is safe to run on any database. The roles are optional (a development
// database may not have them), so each grant is skipped when its role is missing.

exports.up = async function up(knex) {
  await knex.raw(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srandc_app') THEN GRANT SELECT ON ALL TABLES IN SCHEMA report TO srandc_app; END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srandc_readonly') THEN GRANT SELECT ON ALL TABLES IN SCHEMA report TO srandc_readonly; END IF;
    END $$`);
};

// Nothing to undo: taking the grants away again would only bring the fault back.
exports.down = async function down() {};
