// SR&C's office contact details, shown in the footer of every public page
// and on the Contact page. Staff edit them in Site Management (the Contact
// page's blocks), so they are read from the database, but kept in memory
// for a minute so the footer does not cost a query on every page view.

const knex = require('../db/knex');
const validation = require('../validation');

const CACHE_MS = 60 * 1000;

// Used until the first read finishes, and if the database cannot be reached,
// so the footer is never empty. Same values the seed and migration set.
const DEFAULTS = {
  name: 'SR&C Office',
  email: 'solomonriseandcare@gmail.com',
  phones: ['+677 715 0132', '+677 756 6868'],
  address: 'PO Box 739, Honiara, Solomon Islands',
};

let cached = DEFAULTS;
let loadedAt = 0;

/** "+677 715 0132" -> "+6777150132" for a tel: link. */
const telHref = (phone) => `tel:${String(phone).replace(/[^\d+]/g, '')}`;
// The same email rule as everywhere else (src/validation.js), so an address the
// Site Management form refuses can never reach a footer or an email either.
const looksLikeEmail = (value) => validation.isEmail(value);

async function get() {
  if (Date.now() - loadedAt < CACHE_MS) return cached;
  try {
    const rows = await knex('page_block as b').join('page as p', 'p.id', 'b.page_id').where('p.slug', 'contact').select('b.block_key', 'b.text_value');
    const block = Object.fromEntries(rows.map((r) => [r.block_key, (r.text_value || '').trim()]));
    cached = {
      name: block.contact_name || DEFAULTS.name,
      email: looksLikeEmail(block.contact_email || '') ? block.contact_email : DEFAULTS.email,
      phones: [block.contact_phone_1, block.contact_phone_2].filter(Boolean),
      address: block.contact_address || DEFAULTS.address,
    };
    loadedAt = Date.now();
  } catch (err) {
    console.error(`Could not read the contact details: ${err.message}`);
  }
  return cached;
}

/**
 * Forgets the kept copy so the next page view reads the database again. Called
 * when Site Management publishes, so a new address or phone number shows in the
 * footer and in emails at once instead of up to a minute later (SITE-06).
 * (Only this process's copy: another running copy still waits out its minute.)
 */
function clear() {
  loadedAt = 0;
}

/** Express middleware: makes the details available to every template as siteContact. */
async function locals(req, res, next) {
  res.locals.siteContact = await get();
  next();
}

module.exports = { get, clear, locals, telHref, DEFAULTS };
