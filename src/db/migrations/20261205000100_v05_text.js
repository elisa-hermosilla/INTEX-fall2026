// Version 0.5: wording changes in stored text. No table or column changes.
//
//  1. Document type "Where the money goes" is renamed "Use of Funds" (first
//     user test). Only the label changes. The code stays where_money_goes, so
//     every document, filter and link that points at it keeps working.
//  2. The sample document "Where the money goes 2025" becomes
//     "Use of Funds 2025", only if it still has exactly the old title.
//  3. The Documents page introduction said "... and where the money goes".
//     It now says "... and how funds are used", only where the stored text is
//     still exactly the original sentence. Text staff have edited in Site
//     Management is never overwritten.
//  4. Privacy policy: the old sentence "Sign-in and audit logs are kept for 2
//     years." is replaced where a copy of the policy was saved in Site
//     Management. (Normally the public page reads docs/privacy-policy.md,
//     which is changed in the same version.) The audit log is kept
//     permanently (it cannot be deleted, v0.4 SEC-14), so the old sentence
//     was wrong.

//  5. Placeholder text (v0.5). The demo data held two invented board members,
//     an invented title and biography for a real one, and three invented
//     partner organizations on the public Home page. Until the team supplies
//     the real details, each is shown as a clearly marked placeholder. Only
//     rows that still hold exactly the invented text are changed. The three
//     invented organizations stay in the CRM demo data (they have demo
//     contacts) but are no longer shown as partners on the public site.

const PLACEHOLDER_BIO = "Placeholder: the team will add this person's name, role and biography.";
const INVENTED_BOARD = [
  ['Nelson Kaoni', 'Country director', 'Born in Malaita. Oversees projects and field staff in the Solomon Islands.', 'Board member (placeholder)'],
  ['Lydia Fonoti', 'Board member', 'Public health nurse focused on clean water and sanitation in the Pacific.', 'Board member (placeholder 2)'],
];
const DEVIN_OLD = ['Board member, partnerships', 'Devin serves on the board of Solomon Rise & Care Association and helps connect the association with partners in the United States.'];
const INVENTED_PARTNERS = ['Pacific Water Alliance', 'Harbor Rotary Club', 'South Seas Shipping'];

const OLD_INTRO = 'Annual reports, financial statements and governance documents, so anyone can see how SR&C is run and where the money goes.';
const NEW_INTRO = 'Annual reports, financial statements and governance documents, so anyone can see how SR&C is run and how funds are used.';

const OLD_RETENTION = 'Sign-in and audit logs are kept for 2 years.';
const NEW_RETENTION = [
  'Sign-in records are kept for 2 years. A failed sign-in attempt records the email address that was typed (never the password), to protect accounts from misuse.',
  '- Emails sent by the system are kept for 2 years.',
  '- The audit log, a record of changes made in the system, is kept permanently for security and accountability. When a contact is erased, their name, email address and phone number are removed from it.',
].join('\n');

exports.up = async function up(knex) {
  await knex.raw(`UPDATE cms.document_type SET label = 'Use of Funds' WHERE code = 'where_money_goes' AND label = 'Where the money goes'`);
  await knex.raw(`COMMENT ON TABLE cms.document_type IS 'Annual report, Use of Funds, Governance, Financial statements.'`);
  await knex.raw(`UPDATE cms.document SET title = 'Use of Funds 2025' WHERE title = 'Where the money goes 2025'`);
  await knex.raw(
    `UPDATE cms.page_block b SET text_value = ? FROM cms.page p
     WHERE p.id = b.page_id AND p.slug = 'documents' AND b.block_key = 'intro' AND b.text_value = ?`,
    [NEW_INTRO, OLD_INTRO],
  );
  await knex.raw(
    `UPDATE cms.page_block b SET text_value = replace(b.text_value, ?, ?) FROM cms.page p
     WHERE p.id = b.page_id AND p.slug = 'privacy' AND position(? in b.text_value) > 0`,
    [OLD_RETENTION, NEW_RETENTION, OLD_RETENTION],
  );

  // ---- 5. placeholders
  for (const [name, title, bio, placeholder] of INVENTED_BOARD) {
    await knex.raw(
      `UPDATE cms.board_member SET full_name = ?, title = 'Name and role to be added', bio = ? WHERE full_name = ? AND title = ? AND bio = ?`,
      [placeholder, PLACEHOLDER_BIO, name, title, bio],
    );
  }
  await knex.raw(
    `UPDATE cms.board_member SET title = 'Board member', bio = 'Placeholder: biography to be added.' WHERE full_name = 'Devin Lindley' AND title = ? AND bio = ?`,
    DEVIN_OLD,
  );
  for (const [i, name] of INVENTED_PARTNERS.entries()) {
    // Take the invented organization off the public strip and put a marked
    // placeholder in its position. Nothing happens if staff already changed it.
    const moved = await knex.raw(
      `UPDATE crm.organization SET is_public_partner = false, partner_sort_order = NULL
       WHERE name = ? AND is_public_partner RETURNING partner_sort_order`,
      [name],
    );
    if (moved.rows.length) {
      await knex.raw(
        `INSERT INTO crm.organization (name, is_public_partner, partner_sort_order)
         SELECT ?, true, ? WHERE NOT EXISTS (SELECT 1 FROM crm.organization WHERE lower(name) = lower(?))`,
        [`Partner (placeholder ${i + 1})`, i + 3, `Partner (placeholder ${i + 1})`],
      );
    }
  }
};

exports.down = async function down(knex) {
  // The placeholders are put back as the invented demo rows they replaced.
  for (const [i, name] of INVENTED_PARTNERS.entries()) {
    const gone = await knex.raw(`DELETE FROM crm.organization WHERE name = ? AND is_public_partner RETURNING id`, [`Partner (placeholder ${i + 1})`]);
    if (gone.rows.length) await knex.raw(`UPDATE crm.organization SET is_public_partner = true, partner_sort_order = ? WHERE name = ?`, [i + 3, name]);
  }
  for (const [name, title, bio, placeholder] of INVENTED_BOARD) {
    await knex.raw(`UPDATE cms.board_member SET full_name = ?, title = ?, bio = ? WHERE full_name = ? AND bio = ?`, [name, title, bio, placeholder, PLACEHOLDER_BIO]);
  }
  await knex.raw(`UPDATE cms.board_member SET title = ?, bio = ? WHERE full_name = 'Devin Lindley' AND bio = 'Placeholder: biography to be added.'`, DEVIN_OLD);
  await knex.raw(`UPDATE cms.document_type SET label = 'Where the money goes' WHERE code = 'where_money_goes' AND label = 'Use of Funds'`);
  await knex.raw(`COMMENT ON TABLE cms.document_type IS 'Annual report, Where the money goes, Governance, Financial statements.'`);
  await knex.raw(`UPDATE cms.document SET title = 'Where the money goes 2025' WHERE title = 'Use of Funds 2025'`);
  await knex.raw(
    `UPDATE cms.page_block b SET text_value = ? FROM cms.page p
     WHERE p.id = b.page_id AND p.slug = 'documents' AND b.block_key = 'intro' AND b.text_value = ?`,
    [OLD_INTRO, NEW_INTRO],
  );
  await knex.raw(
    `UPDATE cms.page_block b SET text_value = replace(b.text_value, ?, ?) FROM cms.page p
     WHERE p.id = b.page_id AND p.slug = 'privacy' AND position(? in b.text_value) > 0`,
    [NEW_RETENTION, OLD_RETENTION, NEW_RETENTION],
  );
};
