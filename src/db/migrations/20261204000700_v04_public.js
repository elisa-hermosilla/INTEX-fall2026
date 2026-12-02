// Version 0.4, Area F: the public site (PUB-03, PUB-04, PUB-06, LOAD-02, LOAD-04,
// LOAD-12, SEC-14, TXT-02).
//
// What this migration does:
//
//  1. Report views behind the public numbers (PUB-04, PUB-06). Column names and
//     meanings other than the ones listed below are unchanged, so the Donor
//     Newsletter and the admin dashboard keep working:
//       v_business_latest_metrics  ties on the same date are now broken by the
//                                  entry approved last (before: an arbitrary one).
//       v_business_monthly_revenue one row per business and month that holds the
//                                  LATEST approved report of that month (before:
//                                  revenue summed and employees maximized, which
//                                  disagreed with the business card).
//       v_headline_results         people_employed counts active businesses only.
//                                  people_served still counts every approved entry,
//                                  including those of deactivated projects (history).
//       v_pillar_results           active_projects counts projects of type
//                                  "project" only (as Home does); the new last column
//                                  active_businesses counts type "business".
//       v_public_story             a story dated in the future is not public until
//                                  that date.
//       v_people_employed_by_month NEW: people employed per month with every active
//                                  business's latest report carried forward.
//  2. Indexes for the public photo lookup and story paging (LOAD-02, LOAD-04).
//  3. crm.organization: unique on lower-case name, after merging duplicates
//     (LOAD-12).
//  4. uni.application: one application per team per problem (PUB-03).
//  5. crm.inquiry.submitted_name: the name typed on that inquiry (SEC-14).
//  6. The Home mission text says "Solomon Rise & Care Association" (TXT-02).

const GRANTS = `
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srandc_app') THEN
    GRANT SELECT ON report.v_public_story, report.v_people_employed_by_month TO srandc_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srandc_readonly') THEN
    GRANT SELECT ON report.v_public_story, report.v_people_employed_by_month TO srandc_readonly;
  END IF;
END $$;`;

// The story view selects "s.*", so it is dropped and rebuilt (CREATE OR REPLACE
// would fail if another migration had added a column to cms.story meanwhile,
// because the column list would then change in the middle).
const STORY_VIEW = (extra) => `
  CREATE VIEW report.v_public_story AS
  SELECT s.id, s.title, s.slug, s.body, s.source_entry_id, s.photo_id, s.is_featured, s.published_at,
         s.created_by, s.created_at, s.updated_at, s.archived_at, s.archived_by,
         ae.pillar_id, ae.pillar_name, ae.project_id, ae.project_name
  FROM cms.story s
  JOIN report.v_approved_entry ae ON ae.id = s.source_entry_id
  WHERE s.published_at IS NOT NULL
    ${extra}
    AND s.archived_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM field.entry_person pe
                    WHERE pe.entry_id = s.source_entry_id
                      AND (pe.consent_given_at IS NULL
                           -- A consent time in the future is not consent yet (ENT-04; the
                           -- same rule as in migration 20261204000400, which this view must keep).
                           OR pe.consent_given_at > now()
                           OR pe.withdrawn_at IS NOT NULL
                           OR (pe.is_child AND pe.guardian_name IS NULL)))`;

exports.up = async function up(knex) {
  // ------------------------------------------------------------ views (PUB-04)
  await knex.raw(`
    CREATE OR REPLACE VIEW report.v_business_latest_metrics AS
    SELECT DISTINCT ON (ae.project_id)
           ae.project_id, ae.project_name, ae.entry_date, ae.employees, ae.hours, ae.monthly_revenue
    FROM report.v_approved_entry ae
    WHERE ae.entry_type = 'business_metrics'
    ORDER BY ae.project_id, ae.entry_date DESC, ae.reviewed_at DESC NULLS LAST, ae.id DESC`);
  await knex.raw(`COMMENT ON VIEW report.v_business_latest_metrics IS 'Each business''s latest approved business-metrics report (newest date; if two share a date, the one approved last). Includes deactivated businesses; callers filter on core.project.is_active.'`);

  // Dropped and rebuilt: the old SUM() gave an unconstrained numeric column and
  // CREATE OR REPLACE may not change a column's type.
  await knex.raw('DROP VIEW report.v_business_monthly_revenue');
  await knex.raw(`
    CREATE VIEW report.v_business_monthly_revenue AS
    SELECT DISTINCT ON (ae.project_id, date_trunc('month', ae.entry_date))
           ae.project_id, ae.project_name, date_trunc('month', ae.entry_date)::date AS month,
           ae.monthly_revenue, ae.employees
    FROM report.v_approved_entry ae
    WHERE ae.entry_type = 'business_metrics'
    ORDER BY ae.project_id, date_trunc('month', ae.entry_date), ae.entry_date DESC, ae.reviewed_at DESC NULLS LAST, ae.id DESC`);
  await knex.raw(`COMMENT ON VIEW report.v_business_monthly_revenue IS 'One row per business and month: the revenue and employees of the LATEST approved report in that month (not the sum or maximum of several reports).'`);

  await knex.raw(`
    CREATE OR REPLACE VIEW report.v_headline_results AS
    SELECT
      (SELECT COALESCE(SUM(people_served),0) FROM report.v_approved_entry)                       AS people_served,
      (SELECT COUNT(*) FROM core.project p JOIN core.project_type t ON t.id = p.project_type_id
        WHERE p.is_active AND t.code = 'project')                                                 AS active_projects,
      (SELECT COUNT(*) FROM core.project p JOIN core.project_type t ON t.id = p.project_type_id
        WHERE p.is_active AND t.code = 'business')                                                AS active_businesses,
      (SELECT COALESCE(SUM(m.employees),0) FROM report.v_business_latest_metrics m
        JOIN core.project p ON p.id = m.project_id WHERE p.is_active)                             AS people_employed,
      (SELECT MAX(reviewed_at) FROM report.v_approved_entry)                                      AS as_of`);
  await knex.raw(`COMMENT ON VIEW report.v_headline_results IS 'Home page numbers. people_served: every approved entry, including entries of deactivated (completed) projects, which are history. active_projects / active_businesses: active projects by type. people_employed: latest report of each ACTIVE business.'`);

  await knex.raw(`
    CREATE OR REPLACE VIEW report.v_pillar_results AS
    SELECT pl.id AS pillar_id, pl.code AS pillar_code, pl.name AS pillar_name,
           COALESCE((SELECT SUM(people_served) FROM report.v_approved_entry a WHERE a.pillar_id = pl.id),0) AS people_served,
           (SELECT COUNT(*) FROM report.v_approved_entry a WHERE a.pillar_id = pl.id AND a.entry_type = 'visit'
              AND a.entry_date >= date_trunc('year', current_date))                                          AS visits_this_year,
           (SELECT COUNT(*) FROM core.project p JOIN core.project_type t ON t.id = p.project_type_id
             WHERE p.pillar_id = pl.id AND p.is_active AND t.code = 'project')                               AS active_projects,
           (SELECT MAX(reviewed_at) FROM report.v_approved_entry a WHERE a.pillar_id = pl.id)                AS as_of,
           (SELECT COUNT(*) FROM core.project p JOIN core.project_type t ON t.id = p.project_type_id
             WHERE p.pillar_id = pl.id AND p.is_active AND t.code = 'business')                              AS active_businesses
    FROM core.pillar pl`);
  await knex.raw(`COMMENT ON VIEW report.v_pillar_results IS 'Numbers on a pillar page. active_projects counts active projects of type project, active_businesses those of type business (the same split as Home). people_served includes deactivated projects.'`);

  await knex.raw(`
    CREATE VIEW report.v_people_employed_by_month AS
    -- The monthly rows of active businesses are worked out ONCE (MATERIALIZED),
    -- then each month picks every business's latest row up to that month. Asking
    -- the monthly view again for each month took 4 seconds at 100,000 entries.
    WITH monthly AS MATERIALIZED (
      SELECT r.project_id, r.month, r.employees
      FROM report.v_business_monthly_revenue r
      JOIN core.project p ON p.id = r.project_id AND p.is_active
    ),
    months AS (
      SELECT generate_series(MIN(month), MAX(month), interval '1 month')::date AS month FROM monthly
    )
    SELECT ms.month, COALESCE(SUM(x.employees), 0)::bigint AS employees
    FROM months ms
    LEFT JOIN LATERAL (
      SELECT DISTINCT ON (r.project_id) r.employees
      FROM monthly r
      WHERE r.month <= ms.month
      ORDER BY r.project_id, r.month DESC
    ) x ON true
    GROUP BY ms.month`);
  await knex.raw(`COMMENT ON VIEW report.v_people_employed_by_month IS 'People employed by SR&C businesses per month: each ACTIVE business''s latest report up to that month is carried forward into months with no report, so the chart and the Home number agree.'`);

  await knex.raw('DROP VIEW report.v_public_story');
  await knex.raw(STORY_VIEW('AND s.published_at <= now()'));
  await knex.raw(`COMMENT ON VIEW report.v_public_story IS 'Published, non-archived stories whose publication date has arrived, whose source entry is approved and where no person in the entry has missing or withdrawn consent.'`);
  await knex.raw(GRANTS);

  // ---------------------------------------------------- indexes (LOAD-02, LOAD-04)
  // Newest public photo of a project: entries of one project (field_entry_project_id_idx
  // exists), then the photos of those entries, newest first.
  await knex.raw(`CREATE INDEX photo_entry_newest_idx ON core.photo (entry_id, created_at DESC) WHERE upload_status = 'uploaded' AND NOT is_hidden`);
  await knex.raw('CREATE INDEX field_entry_project_status_idx ON field.field_entry (project_id, review_status_id)');
  // The public stories list: featured first, newest first, paged.
  await knex.raw('CREATE INDEX story_public_order_idx ON cms.story (is_featured DESC, published_at DESC, id DESC) WHERE published_at IS NOT NULL AND archived_at IS NULL');

  // ------------------------------------------- organizations: one per name (LOAD-12)
  // Merge existing duplicates first: the lowest id stays, its contacts take over.
  await knex.raw(`
    WITH keep AS (SELECT lower(name) AS key, MIN(id) AS keep_id FROM crm.organization GROUP BY lower(name) HAVING COUNT(*) > 1),
         dup AS (SELECT o.id, k.keep_id FROM crm.organization o JOIN keep k ON k.key = lower(o.name) WHERE o.id <> k.keep_id),
         moved AS (UPDATE crm.contact c SET organization_id = d.keep_id FROM dup d WHERE c.organization_id = d.id RETURNING c.id),
         flags AS (UPDATE crm.organization o SET is_public_partner = true
                   WHERE o.id IN (SELECT keep_id FROM dup) AND EXISTS (SELECT 1 FROM dup d2 JOIN crm.organization x ON x.id = d2.id WHERE d2.keep_id = o.id AND x.is_public_partner) RETURNING o.id)
    DELETE FROM crm.organization WHERE id IN (SELECT id FROM dup)`);
  await knex.raw('CREATE UNIQUE INDEX organization_name_lower_uq ON crm.organization (lower(name))');

  // ------------------------------------- applications: one per team and problem (PUB-03)
  // A repeat from an earlier double submit keeps its row; its team name gets a
  // number so the index can be built and staff can see and decline it.
  await knex.raw(`
    UPDATE uni.application a SET team_name = left(a.team_name, 140) || ' (repeat ' || r.n || ')'
    FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY problem_id, lower(team_name) ORDER BY id) AS n FROM uni.application) r
    WHERE a.id = r.id AND r.n > 1`);
  await knex.raw('CREATE UNIQUE INDEX application_problem_team_uq ON uni.application (problem_id, lower(team_name))');

  // ----------------------------------------------- the typed name on an inquiry (SEC-14)
  await knex.raw('ALTER TABLE crm.inquiry ADD COLUMN submitted_name varchar(200)');
  await knex.raw(`COMMENT ON COLUMN crm.inquiry.submitted_name IS 'The name typed on this inquiry''s form. A repeat submitter keeps the contact''s own name; the new spelling is kept here.'`);

  // ------------------------------------------------------- Home mission text (TXT-02)
  await knex.raw(`UPDATE cms.page_block SET text_value = replace(text_value, 'Solomon Rise and Care exists', 'Solomon Rise & Care Association exists') WHERE text_value LIKE 'Solomon Rise and Care exists%'`);
  await knex.raw(`UPDATE cms.content_version SET data = replace(data::text, 'Solomon Rise and Care exists', 'Solomon Rise & Care Association exists')::jsonb WHERE data::text LIKE '%Solomon Rise and Care exists%'`);
};

exports.down = async function down(knex) {
  await knex.raw('ALTER TABLE crm.inquiry DROP COLUMN submitted_name');
  await knex.raw('DROP INDEX uni.application_problem_team_uq');
  await knex.raw('DROP INDEX crm.organization_name_lower_uq');
  await knex.raw('DROP INDEX cms.story_public_order_idx');
  await knex.raw('DROP INDEX field.field_entry_project_status_idx');
  await knex.raw('DROP INDEX core.photo_entry_newest_idx');

  await knex.raw('DROP VIEW report.v_public_story');
  await knex.raw(STORY_VIEW(''));
  await knex.raw('DROP VIEW report.v_people_employed_by_month');
  // Back to the v0.3 definitions. CREATE OR REPLACE cannot drop a column, so
  // v_pillar_results is dropped and rebuilt.
  await knex.raw('DROP VIEW report.v_pillar_results');
  await knex.raw(`
    CREATE VIEW report.v_pillar_results AS
    SELECT pl.id AS pillar_id, pl.code AS pillar_code, pl.name AS pillar_name,
           COALESCE((SELECT SUM(people_served) FROM report.v_approved_entry a WHERE a.pillar_id = pl.id),0) AS people_served,
           (SELECT COUNT(*) FROM report.v_approved_entry a WHERE a.pillar_id = pl.id AND a.entry_type = 'visit'
              AND a.entry_date >= date_trunc('year', current_date))                                          AS visits_this_year,
           (SELECT COUNT(*) FROM core.project p WHERE p.pillar_id = pl.id AND p.is_active)                   AS active_projects,
           (SELECT MAX(reviewed_at) FROM report.v_approved_entry a WHERE a.pillar_id = pl.id)                AS as_of
    FROM core.pillar pl`);
  await knex.raw(`
    CREATE OR REPLACE VIEW report.v_headline_results AS
    SELECT
      (SELECT COALESCE(SUM(people_served),0) FROM report.v_approved_entry)                       AS people_served,
      (SELECT COUNT(*) FROM core.project p JOIN core.project_type t ON t.id = p.project_type_id
        WHERE p.is_active AND t.code = 'project')                                                 AS active_projects,
      (SELECT COUNT(*) FROM core.project p JOIN core.project_type t ON t.id = p.project_type_id
        WHERE p.is_active AND t.code = 'business')                                                AS active_businesses,
      (SELECT COALESCE(SUM(employees),0) FROM report.v_business_latest_metrics)                   AS people_employed,
      (SELECT MAX(reviewed_at) FROM report.v_approved_entry)                                      AS as_of`);
  await knex.raw('DROP VIEW report.v_business_monthly_revenue');
  await knex.raw(`
    CREATE VIEW report.v_business_monthly_revenue AS
    SELECT project_id, project_name, date_trunc('month', entry_date)::date AS month,
           SUM(monthly_revenue) AS monthly_revenue, MAX(employees) AS employees
    FROM report.v_approved_entry
    WHERE entry_type = 'business_metrics'
    GROUP BY project_id, project_name, date_trunc('month', entry_date)`);
  await knex.raw(`
    CREATE OR REPLACE VIEW report.v_business_latest_metrics AS
    SELECT DISTINCT ON (ae.project_id)
           ae.project_id, ae.project_name, ae.entry_date, ae.employees, ae.hours, ae.monthly_revenue
    FROM report.v_approved_entry ae
    WHERE ae.entry_type = 'business_metrics'
    ORDER BY ae.project_id, ae.entry_date DESC`);
  // The "and" spelling of the Home mission text and the merged organizations are not restored.
};
