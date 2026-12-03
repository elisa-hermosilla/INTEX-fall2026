// Version 0.7: a named contact person on the Contact page.
//
// The client asks for a named person to contact. Until now the page showed
// only the office ("SR&C Office"). Four new text blocks on the Contact page
// hold the person's name, role, email and (optional) phone. They are edited
// in Site Management with draft, publish and history, like every other block.
//
// The office blocks (contact_name, contact_email, ...) stay as they are: the
// footer of every page and the emails read them.
//
// The values below are a clearly marked placeholder until the team names the
// real person. No tables or columns change; rows are only added where missing,
// so text staff have already entered is never overwritten.

// TODO(team): replace the placeholder in Site Management > Contact > Contact person.
const BLOCKS = [
  ['person_name', 'Name to come', 8],
  ['person_role', 'Office Manager', 9],
  ['person_email', 'solomonriseandcare@gmail.com', 10],
  ['person_phone', '', 11],
];

exports.up = async function up(knex) {
  for (const [key, text, order] of BLOCKS) {
    await knex.raw(
      `INSERT INTO cms.page_block (page_id, block_key, text_value, sort_order)
       SELECT p.id, ?, ?, ? FROM cms.page p
       WHERE p.slug = 'contact'
         AND NOT EXISTS (SELECT 1 FROM cms.page_block b WHERE b.page_id = p.id AND b.block_key = ?)`,
      [key, text, order, key],
    );
  }
};

exports.down = async function down(knex) {
  await knex.raw(
    `DELETE FROM cms.page_block b USING cms.page p
     WHERE p.id = b.page_id AND p.slug = 'contact' AND b.block_key = ANY(?)`,
    [BLOCKS.map((b) => b[0])],
  );
};
