// Unsubscribe links from Donor Newsletter emails.
//
// The link carries the contact id and a token that is an HMAC of that id
// made with the server secret. That needs no extra column and cannot be
// forged for another contact.
//
// The same address answers three kinds of request (v0.4, SEC-14):
//   GET   a person (or a mail scanner that follows links) opens the link. It
//         changes NOTHING: it shows a page with an "Unsubscribe" button. Before
//         v0.4 the GET itself unsubscribed, so a security scanner that opened
//         every link in an email removed readers who never asked to leave.
//   POST  the page's button. It unsubscribes, then sends the person back to the
//         GET address, which now says they are unsubscribed.
//   POST  with the body "List-Unsubscribe=One-Click": a mail provider (Gmail,
//         Yahoo, Outlook) pressed its own "Unsubscribe" button for the person.
//         The newsletter announces this with the List-Unsubscribe and
//         List-Unsubscribe-Post headers (RFC 8058); the provider posts with no
//         cookies and no form, and expects a plain 200.

const express = require('express');
const knex = require('../../db/knex');
const audit = require('../../services/audit');
const updates = require('../../services/donor-updates');
const v = require('../../validation');

const router = express.Router();

/** The contact a link belongs to, or null for a bad link. */
async function contactFor(req) {
  const contactId = v.toId(req.params.contactId);
  if (contactId === null || !updates.validUnsubscribe(contactId, String(req.params.token))) return null;
  return (await knex('contact').where({ id: contactId }).first('id', 'newsletter_opt_in_at')) || null;
}

/** Unsubscribes the contact the link belongs to. Returns false for a bad link. */
async function unsubscribe(req, how) {
  const contact = await contactFor(req);
  if (!contact) return false;
  // Using the link twice is fine: the second time there is nothing to change.
  if (contact.newsletter_opt_in_at) {
    await knex('contact').where({ id: contact.id }).update({ newsletter_opt_in_at: null });
    await knex('contact_note').insert({ contact_id: contact.id, author_user_id: null, body: `Unsubscribed from the Donor Newsletter using ${how}.` });
    await audit.log(req, { action: 'unsubscribe', table: 'crm.contact', recordId: contact.id, userId: null, summary: `A contact unsubscribed from the Donor Newsletter using ${how}`, changes: { newsletter_opt_in_at: [contact.newsletter_opt_in_at, null] } });
  }
  return true;
}

// Opening the link: a confirm page, and no change. Once the person has
// unsubscribed (their opt-in is gone), the same address says so.
router.get('/unsubscribe/:contactId/:token', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const contact = await contactFor(req);
  // Never say whether a contact exists: a bad link gets one plain message.
  if (!contact) return res.status(404).render('public/unsubscribe', { title: 'Link not valid', state: 'invalid' });
  if (!contact.newsletter_opt_in_at) return res.render('public/unsubscribe', { title: 'You are unsubscribed', state: 'done' });
  return res.render('public/unsubscribe', { title: 'Unsubscribe from the newsletter', state: 'confirm', action: req.originalUrl.split('?')[0] });
});

// Both kinds of POST. It cannot carry a CSRF token, and does not need one: CSRF
// protection stops a signed-in person's browser from being tricked into acting
// as them, but this request acts for nobody who is signed in. The signed token
// in the address is the proof, and the only thing it can ever do is stop a
// newsletter. (csrfProtect in src/middleware/security.js exempts /unsubscribe/.)
router.post('/unsubscribe/:contactId/:token', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const oneClick = req.body && req.body['List-Unsubscribe'] === 'One-Click';
  const ok = await unsubscribe(req, oneClick ? "their mail program's unsubscribe button" : 'the email link');
  if (oneClick || !ok) return res.status(ok ? 200 : 404).type('text/plain').send(ok ? 'Unsubscribed.' : 'This unsubscribe link is not valid.');
  // POST/Redirect/GET: the address now shows "You are unsubscribed".
  return res.redirect(303, req.originalUrl.split('?')[0]);
});

module.exports = router;
