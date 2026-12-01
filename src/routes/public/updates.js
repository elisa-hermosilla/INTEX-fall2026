// One-click unsubscribe links from donor update emails.
//
// The link carries the contact id and a token that is an HMAC of that id
// made with the server secret. That needs no extra column and cannot be
// forged for another contact.

const express = require('express');
const knex = require('../../db/knex');
const audit = require('../../services/audit');
const updates = require('../../services/donor-updates');

const router = express.Router();

router.get('/unsubscribe/:contactId/:token', async (req, res) => {
  const contactId = Number(req.params.contactId);
  const valid = Number.isInteger(contactId) && contactId > 0 && updates.validUnsubscribe(contactId, req.params.token);
  const contact = valid ? await knex('contact').where({ id: contactId }).first('id', 'newsletter_opt_in_at') : null;

  // Never say whether a contact exists: a bad link gets one plain message.
  if (!contact) {
    return res.status(404).render('public/unsubscribe', { title: 'Link not valid', ok: false });
  }
  // Opening the link twice is fine: the second time there is nothing to change.
  if (contact.newsletter_opt_in_at) {
    await knex('contact').where({ id: contact.id }).update({ newsletter_opt_in_at: null });
    await knex('contact_note').insert({ contact_id: contact.id, author_user_id: null, body: 'Unsubscribed from donor updates using the email link.' });
    await audit.log(req, { action: 'unsubscribe', table: 'crm.contact', recordId: contact.id, userId: null, summary: 'A contact unsubscribed from donor updates using their email link', changes: { newsletter_opt_in_at: [contact.newsletter_opt_in_at, null] } });
  }
  res.set('Cache-Control', 'no-store');
  return res.render('public/unsubscribe', { title: 'You are unsubscribed', ok: true });
});

module.exports = router;
