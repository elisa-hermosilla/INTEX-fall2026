// Version 0.4: two database-level changes that belong to no single screen.
//
// 1. LOAD-07. report.v_overdue_inquiry counted business days by generating
//    one row for every calendar day since each unanswered inquiry arrived,
//    and did it twice per inquiry. With thousands of old inquiries the
//    dashboard and inbox took seconds. The count is now arithmetic: whole
//    weeks times five, plus at most six days checked one by one.
//    The view's columns and meaning are unchanged: an inquiry is overdue when
//    it is not spam, has no first response, and more than 5 business days
//    (Monday to Friday) have passed since the day it was submitted.
//
// 2. SEC-14. The audit log was append-only by convention only. A trigger now
//    refuses every UPDATE, DELETE and TRUNCATE on core.audit_log, whoever is
//    connected. There is exactly one exception, and it has to be asked for:
//    erasing a contact (a privacy request) replaces that person's name in the
//    log rows about them. The erase code marks its own transaction with
//      select set_config('srandc.audit_rewrite', 'erase', true)
//    and only UPDATEs inside a transaction marked that way are let through.
//    Deleting log rows is never allowed.

exports.up = async function up(knex) {
  // ---- 1. business days
  await knex.raw(`
    CREATE FUNCTION core.business_days_after(from_day date, to_day date) RETURNS integer
    LANGUAGE sql IMMUTABLE AS $$
      -- Weekdays d with from_day < d <= to_day.
      SELECT CASE WHEN to_day <= from_day THEN 0 ELSE
        ((to_day - from_day) / 7) * 5
        + (SELECT count(*)::int
           FROM generate_series(1, (to_day - from_day) % 7) AS g
           WHERE EXTRACT(isodow FROM from_day + ((to_day - from_day) / 7) * 7 + g) < 6)
      END
    $$`);
  await knex.raw(`COMMENT ON FUNCTION core.business_days_after(date, date) IS 'Number of weekdays (Monday to Friday) after from_day up to and including to_day. Public holidays are not considered.'`);
  await knex.raw(`
    CREATE OR REPLACE VIEW report.v_overdue_inquiry AS
    SELECT i.id AS inquiry_id, i.contact_id, i.submitted_at, b.days AS business_days_waiting
    FROM crm.inquiry i
    CROSS JOIN LATERAL (SELECT core.business_days_after(i.submitted_at::date, CURRENT_DATE)::bigint AS days) b
    WHERE NOT i.is_spam AND i.first_response_at IS NULL AND b.days > 5`);
  // The view filters on these two columns for every admin page load.
  await knex.raw('CREATE INDEX IF NOT EXISTS inquiry_unanswered_idx ON crm.inquiry (submitted_at) WHERE first_response_at IS NULL AND NOT is_spam');

  // ---- 2. audit log protection
  await knex.raw(`
    CREATE FUNCTION core.audit_log_protect() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'UPDATE' AND current_setting('srandc.audit_rewrite', true) = 'erase' THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'core.audit_log is append-only: % refused', TG_OP USING ERRCODE = 'insufficient_privilege';
    END $$`);
  await knex.raw('CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON core.audit_log FOR EACH ROW EXECUTE FUNCTION core.audit_log_protect()');
  await knex.raw('CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON core.audit_log FOR EACH STATEMENT EXECUTE FUNCTION core.audit_log_protect()');
  await knex.raw(`COMMENT ON FUNCTION core.audit_log_protect() IS 'Refuses UPDATE, DELETE and TRUNCATE on core.audit_log. The one exception: an UPDATE inside a transaction that set srandc.audit_rewrite to erase (a privacy erase rewriting a person''s name).'`);
};

exports.down = async function down(knex) {
  await knex.raw('DROP TRIGGER audit_log_no_truncate ON core.audit_log');
  await knex.raw('DROP TRIGGER audit_log_append_only ON core.audit_log');
  await knex.raw('DROP FUNCTION core.audit_log_protect()');
  await knex.raw('DROP INDEX IF EXISTS crm.inquiry_unanswered_idx');
  await knex.raw(`
    CREATE OR REPLACE VIEW report.v_overdue_inquiry AS
    SELECT i.id AS inquiry_id, i.contact_id, i.submitted_at,
      (SELECT count(*) FROM generate_series((i.submitted_at::date + 1)::timestamptz, CURRENT_DATE::timestamptz, '1 day'::interval) d(d) WHERE EXTRACT(isodow FROM d.d) < 6) AS business_days_waiting
    FROM crm.inquiry i
    WHERE NOT i.is_spam AND i.first_response_at IS NULL
      AND (SELECT count(*) FROM generate_series((i.submitted_at::date + 1)::timestamptz, CURRENT_DATE::timestamptz, '1 day'::interval) d(d) WHERE EXTRACT(isodow FROM d.d) < 6) > 5`);
  await knex.raw('DROP FUNCTION core.business_days_after(date, date)');
};
