// Version 0.2 database changes (project-instructions/v0.2/v0.2-instructions.md).
// Everything here is small: one new inquiry type, page and block rows for the
// reorganized public site, and removal of the AI accuracy view.

const block = (slug, key, text, order) =>
  `((SELECT id FROM cms.page WHERE slug = '${slug}'), '${key}', ${text === null ? 'NULL' : `'${text.replace(/'/g, "''")}'`}, ${order})`;

exports.up = async function up(knex) {
  // --- New inquiry type "Ask a question": a short form (name, email,
  //     message, consent) used by the Contact page and the Get Involved page.
  await knex.raw(`UPDATE crm.inquiry_type SET sort_order = 7 WHERE code = 'other'`);
  await knex.raw(`INSERT INTO crm.inquiry_type (code, label, sort_order) VALUES ('question', 'Ask a question', 6)`);

  // --- The AI Accuracy page is gone, so its view goes too. crm.ai_triage and
  //     the override logging stay: inquiry triage depends on them.
  await knex.raw('DROP VIEW report.v_triage_accuracy');

  // --- Public site reorganization. "Info" was one page and is now five.
  //     The slugs 'info' and 'business-profiles' are kept as identifiers (so
  //     their text and version history stay); only the titles change.
  await knex.raw(`UPDATE cms.page SET title = 'Get Involved' WHERE slug = 'get-involved'`);
  await knex.raw(`UPDATE cms.page SET title = 'Impact & Results' WHERE slug = 'info'`);
  await knex.raw(`UPDATE cms.page SET title = 'Projects & Businesses' WHERE slug = 'business-profiles'`);
  await knex.raw(`
    INSERT INTO cms.page (slug, title, sort_order) VALUES
      ('stories', 'Stories', 11),
      ('documents', 'Documents', 12),
      ('university-projects', 'University Projects', 13)`);

  await knex.raw(`
    INSERT INTO cms.page_block (page_id, block_key, text_value, sort_order) VALUES
      ${[
        block('home', 'tagline', 'Rising Together, Caring Forever', 0),
        block('stories', 'intro', 'Stories from the people SR&C works alongside, shared with their consent.', 1),
        block('documents', 'intro', 'Annual reports, financial statements and governance documents, so anyone can see how SR&C is run and where the money goes.', 1),
        block('university-projects', 'intro', 'Real problems from our projects and businesses that a university team can take on. Apply for one and, if approved, your team works with SR&C staff and reports on each milestone.', 1),
        // The Contact page now shows office details instead of a named person.
        block('contact', 'contact_phone_1', '+677 715 0132', 5),
        block('contact', 'contact_phone_2', '+677 756 6868', 6),
        block('contact', 'contact_address', 'PO Box 739, Honiara, Solomon Islands', 7),
      ].join(',\n      ')}`);
  await knex.raw(`
    UPDATE cms.page_block SET text_value = 'SR&C Office'
    WHERE block_key = 'contact_name' AND page_id = (SELECT id FROM cms.page WHERE slug = 'contact')`);
  await knex.raw(`
    UPDATE cms.page_block SET text_value = 'solomonriseandcare@gmail.com'
    WHERE block_key = 'contact_email' AND page_id = (SELECT id FROM cms.page WHERE slug = 'contact')`);
};

exports.down = async function down(knex) {
  await knex.raw(`
    DELETE FROM cms.page_block
    WHERE (block_key = 'tagline' AND page_id = (SELECT id FROM cms.page WHERE slug = 'home'))
       OR (block_key IN ('contact_phone_1', 'contact_phone_2', 'contact_address') AND page_id = (SELECT id FROM cms.page WHERE slug = 'contact'))
       OR page_id IN (SELECT id FROM cms.page WHERE slug IN ('stories', 'documents', 'university-projects'))`);
  await knex.raw(`DELETE FROM cms.content_version WHERE page_id IN (SELECT id FROM cms.page WHERE slug IN ('stories', 'documents', 'university-projects'))`);
  await knex.raw(`DELETE FROM cms.page WHERE slug IN ('stories', 'documents', 'university-projects')`);
  await knex.raw(`UPDATE cms.page SET title = 'Get involved' WHERE slug = 'get-involved'`);
  await knex.raw(`UPDATE cms.page SET title = 'Info' WHERE slug = 'info'`);
  await knex.raw(`UPDATE cms.page SET title = 'Business profiles' WHERE slug = 'business-profiles'`);

  await knex.raw(`
    CREATE VIEW report.v_triage_accuracy AS
    SELECT COUNT(*) AS decided,
           ROUND(AVG((suggested_inquiry_type_id IS NOT DISTINCT FROM final_inquiry_type_id)::int) * 100, 1)   AS type_pct,
           ROUND(AVG((suggested_pillar_id IS NOT DISTINCT FROM final_pillar_id)::int) * 100, 1)               AS pillar_pct,
           ROUND(AVG((suggested_likely_value_id IS NOT DISTINCT FROM final_likely_value_id)::int) * 100, 1)   AS value_pct,
           ROUND(AVG((suggested_is_spam IS NOT DISTINCT FROM final_is_spam)::int) * 100, 1)                   AS spam_pct,
           ROUND(AVG((suggested_owner_user_id IS NOT DISTINCT FROM final_owner_user_id)::int) * 100, 1)       AS owner_pct
    FROM crm.ai_triage
    WHERE decision <> 'pending'`);
  await knex.raw(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srandc_app') THEN GRANT SELECT ON report.v_triage_accuracy TO srandc_app; END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srandc_readonly') THEN GRANT SELECT ON report.v_triage_accuracy TO srandc_readonly; END IF;
    END $$`);

  // Inquiries of the removed type become "Other" so no row is orphaned.
  await knex.raw(`
    UPDATE crm.inquiry SET inquiry_type_id = (SELECT id FROM crm.inquiry_type WHERE code = 'other')
    WHERE inquiry_type_id = (SELECT id FROM crm.inquiry_type WHERE code = 'question')`);
  await knex.raw(`DELETE FROM crm.inquiry_type WHERE code = 'question'`);
  await knex.raw(`UPDATE crm.inquiry_type SET sort_order = 6 WHERE code = 'other'`);
};
