// The only module that sends email. Every message is saved to
// crm.email_message first, then handed to the backend chosen by EMAIL_MODE:
//   dev - nothing is sent; the message is printed to the console
//   ses - Amazon SES (production)
// Switching modes changes nothing else in the app.

const config = require('../config');
const knex = require('../db/knex');

let sesClient;
async function sendWithSes({ to, subject, text }) {
  const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
  if (!sesClient) sesClient = new SESv2Client({ region: config.aws.region });
  const out = await sesClient.send(
    new SendEmailCommand({
      FromEmailAddress: config.email.from,
      Destination: { ToAddresses: [to] },
      Content: { Simple: { Subject: { Data: subject }, Body: { Text: { Data: text } } } },
    })
  );
  return out.MessageId;
}

async function sendWithConsole({ to, subject, text }) {
  console.log(`\n--- EMAIL (dev mode, not sent) ---\nTo: ${to}\nSubject: ${subject}\n\n${text}\n----------------------------------\n`);
  return null;
}

/**
 * Sends one plain-text email and records it.
 *
 * type        one of the crm.email_message email types
 * storedBody  optional text to save instead of the real body. Used for MFA
 *             codes in production so a working code is never kept in the table.
 * Never throws: a failed send is recorded as "failed" and returned as ok:false,
 * so a mail outage cannot break saving an inquiry or signing in.
 */
async function send({ to, subject, text, type = 'other', contactId = null, inquiryId = null, sentByUserId = null, storedBody = null }) {
  const [row] = await knex('email_message')
    .insert({
      to_email: to,
      email_type: type,
      subject: subject.slice(0, 200),
      body: config.email.mode === 'ses' && storedBody ? storedBody : text,
      contact_id: contactId,
      inquiry_id: inquiryId,
      sent_by_user_id: sentByUserId,
      status: 'queued',
    })
    .returning('id');

  try {
    const providerId = config.email.mode === 'ses' ? await sendWithSes({ to, subject, text }) : await sendWithConsole({ to, subject, text });
    await knex('email_message').where({ id: row.id }).update({ status: 'sent', sent_at: knex.fn.now(), provider_message_id: providerId });
    return { ok: true, id: row.id };
  } catch (err) {
    console.error(`Email to ${to} failed: ${err.message}`);
    await knex('email_message').where({ id: row.id }).update({ status: 'failed' });
    return { ok: false, id: row.id };
  }
}

// Shared sign-off so every message reads the same way.
const SIGNATURE = '\n\nSolomon Rise & Care Association';

module.exports = { send, SIGNATURE };
