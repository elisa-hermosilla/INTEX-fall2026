// One-click unsubscribe links from Donor Newsletter emails.
//
// The link carries the contact id and a token that is an HMAC of that id
// made with the server secret. That needs no extra column and cannot be
// forged for another contact.
//
// The same address answers two kinds of request:
//   GET   a person clicked "Unsubscribe" in the email and sees a page
//   POST  a mail provider (Gmail, Yahoo, Outlook) pressed its own
//         "Unsubscribe" button for the person. The newsletter announces this
//         with the List-Unsubscribe and List-Unsubscribe-Post headers
//         (RFC 8058), and the provider posts with no cookies and no form.

const express = require('express');
const knex = require('../../db/knex');
const audit = require('../../services/audit');
const updates = require('../../services/donor-updates');

const router = express.Router();

/** Unsubscribes the contact the link belongs to. Returns false for a bad link. */
async function unsubscribe(req, how) {
  const contactId = Number(req.params.contactId);
  const valid = Number.isInteger(contactId) && contactId > 0 && updates.validUnsubscribe(contactId, req.params.token);
  const contact = valid ? await knex('contact').where({ id: contactId }).first('id', 'newsletter_opt_in_at') : null;
  if (!contact) return false;
  // Using the link twice is fine: the second time there is nothing to change.
  if (contact.newsletter_opt_in_at) {
    await knex('contact').where({ id: contact.id }).update({ newsletter_opt_in_at: null });
    await knex('contact_note').insert({ contact_id: contact.id, author_user_id: null, body: `Unsubscribed from the Donor Newsletter using ${how}.` });
    await audit.log(req, { action: 'unsubscribe', table: 'crm.contact', recordId: contact.id, userId: null, summary: `A contact unsubscribed from the Donor Newsletter using ${how}`, changes: { newsletter_opt_in_at: [contact.newsletter_opt_in_at, null] } });
  }
  return true;
}

router.get('/unsubscribe/:contactId/:token', async (req, res) => {
  const ok = await unsubscribe(req, 'the email link');
  res.set('Cache-Control', 'no-store');
  // Never say whether a contact exists: a bad link gets one plain message.
  if (!ok) return res.status(404).render('public/unsubscribe', { title: 'Link not valid', ok: false });
  return res.render('public/unsubscribe', { title: 'You are unsubscribed', ok: true });
});

// The mail provider's one-click request. It cannot carry a CSRF token, and
// does not need one: CSRF protection stops a signed-in person's browser from
// being tricked into acting as them, but this request acts for nobody who is
// signed in. The signed token in the address is the proof, exactly as for the
// GET above, and the only thing it can ever do is stop a newsletter.
// (csrfProtect in src/middleware/security.js only guards /admin and sign-out.)
router.post('/unsubscribe/:contactId/:token', async (req, res) => {
  const ok = await unsubscribe(req, "their mail program's unsubscribe button");
  res.set('Cache-Control', 'no-store');
  return res.status(ok ? 200 : 404).type('text/plain').send(ok ? 'Unsubscribed.' : 'This unsubscribe link is not valid.');
});

module.exports = router;
