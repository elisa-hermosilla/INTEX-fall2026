// The only module that sends email. Every message is saved to
// crm.email_message first, then handed to the backend chosen by EMAIL_MODE:
//   dev - nothing is sent; the text is printed to the console and the HTML
//         is saved as a file the team can open in a browser
//   ses - Amazon SES (production)
// Switching modes changes nothing else in the app.
//
// Every email has two parts made from the same data by src/email/render.js:
// a branded HTML version and a plain-text version. Mail programs show the
// HTML when they can and the text when they cannot.

const fs = require('node:fs/promises');
const path = require('node:path');
const config = require('../config');
const knex = require('../db/knex');

// "Solomon Rise & Care Association" <no-reply@example.org>. The name is
// quoted (and any quote or backslash in it escaped) so characters such as
// "&" or "," cannot break the header.
function fromHeader() {
  const name = String(config.email.fromName || '').replace(/[\r\n]/g, ' ').replace(/(["\\])/g, '\\$1');
  return name ? `"${name}" <${config.email.from}>` : config.email.from;
}

let sesClient;
async function sendWithSes({ to, subject, text, html, headers, replyTo }) {
  const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
  // No credentials are passed: the SDK's default chain finds them (access
  // keys in .env on a laptop, the instance role on Elastic Beanstalk).
  if (!sesClient) sesClient = new SESv2Client({ region: config.aws.region });
  const body = { Text: { Data: text, Charset: 'UTF-8' } };
  if (html) body.Html = { Data: html, Charset: 'UTF-8' };
  const simple = { Subject: { Data: subject, Charset: 'UTF-8' }, Body: body };
  // Extra headers, used for the newsletter's List-Unsubscribe pair.
  if (headers && headers.length) simple.Headers = headers.map((h) => ({ Name: h.name, Value: h.value }));
  const command = {
    FromEmailAddress: fromHeader(),
    Destination: { ToAddresses: [to] },
    Content: { Simple: simple },
  };
  const replies = replyTo || config.email.replyTo;
  if (replies) command.ReplyToAddresses = [replies];
  const out = await sesClient.send(new SendEmailCommand(command));
  return { providerId: out.MessageId };
}

// Dev mode: the HTML goes to <storage dir>/dev-emails/ so each email can be
// opened and checked in a browser. A failure to write the file is only
// reported; it must never stop the "send".
async function saveDevHtml(type, html) {
  if (!html) return null;
  try {
    const dir = path.join(config.storage.diskDir, 'dev-emails');
    await fs.mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(dir, `${stamp}-${String(type).replace(/[^a-z0-9_-]/gi, '')}.html`);
    await fs.writeFile(file, html, 'utf8');
    return file;
  } catch (err) {
    console.error(`Could not save the dev copy of the email: ${err.message}`);
    return null;
  }
}

async function sendWithConsole({ to, subject, text, html, type, headers }) {
  const devFile = await saveDevHtml(type, html);
  const extra = (headers || []).map((h) => `${h.name}: ${h.value}\n`).join('');
  console.log(
    `\n--- EMAIL (dev mode, not sent) ---\nFrom: ${fromHeader()}\nTo: ${to}\nSubject: ${subject}\n${extra}\n${text}\n${devFile ? `\nHTML version: ${devFile}\n` : ''}----------------------------------\n`
  );
  return { providerId: null, devFile };
}

/**
 * Sends one email (HTML and plain text) and records it.
 *
 * type        one of the crm.email_message email types
 * text        the plain-text version (required). This is what is saved.
 * html        the HTML version (optional but expected; see render.js)
 * headers     optional extra headers: [{ name, value }]
 * replyTo     optional address for replies (default: EMAIL_REPLY_TO)
 * storedBody  optional text to save instead of the real body. Used for MFA
 *             codes and links that act as passwords, so in production a
 *             working code is never kept in the table.
 *
 * Never throws: a failed send is recorded as "failed" and returned as
 * { ok: false, error }, so a mail outage cannot break saving an inquiry or
 * signing in. Returns { ok: true, id, devFile } on success.
 */
async function send({ to, subject, text, html = null, headers = null, replyTo = null, type = 'other', contactId = null, inquiryId = null, sentByUserId = null, storedBody = null, existingId = null }) {
  let rowId = existingId;
  try {
    // v0.6: an email with nothing in it is never sent. A template or caller
    // that produced an empty subject, text or HTML part is a bug, and a blank
    // email from SR&C is worse than none. It is recorded as "failed" (so the
    // email log shows it) and reported in the server log.
    const blank = (value) => typeof value !== 'string' || value.trim() === '';
    const missing = [blank(subject) && 'subject', blank(text) && 'text', html !== null && blank(html) && 'HTML'].filter(Boolean);
    if (missing.length) {
      const reason = `Refused to send an empty email (type ${type}): no ${missing.join(', no ')}.`;
      const shown = { subject: blank(subject) ? '(empty)' : String(subject).slice(0, 200), body: blank(text) ? '(empty)' : text, status: 'failed' };
      if (existingId) await knex('email_message').where({ id: existingId }).update(shown);
      else [{ id: rowId }] = await knex('email_message').insert({ to_email: to, email_type: type, contact_id: contactId, inquiry_id: inquiryId, sent_by_user_id: sentByUserId, ...shown }).returning('id');
      console.error(reason);
      return { ok: false, id: rowId, error: reason };
    }

    // existingId (v0.4): the Donor Newsletter writes one "queued" row per
    // subscriber before sending. That row is completed here instead of adding a second one.
    const [row] = existingId ? await knex('email_message').where({ id: existingId }).update({ to_email: to, subject: String(subject).slice(0, 200), body: text }).returning('id') : await knex('email_message')
      .insert({
        to_email: to,
        email_type: type,
        subject: String(subject).slice(0, 200),
        body: config.email.mode === 'ses' && storedBody ? storedBody : text,
        contact_id: contactId,
        inquiry_id: inquiryId,
        sent_by_user_id: sentByUserId,
        status: 'queued',
      })
      .returning('id');
    rowId = row.id;

    const message = { to, subject, text, html, headers, replyTo, type };
    const result = config.email.mode === 'ses' ? await sendWithSes(message) : await sendWithConsole(message);
    await knex('email_message').where({ id: rowId }).update({ status: 'sent', sent_at: knex.fn.now(), provider_message_id: result.providerId });
    return { ok: true, id: rowId, devFile: result.devFile || null };
  } catch (err) {
    console.error(`Email to ${to} failed: ${err.message}`);
    if (rowId) await knex('email_message').where({ id: rowId }).update({ status: 'failed' }).catch(() => {});
    // The message is for the admin test page; ordinary callers only look at ok.
    return { ok: false, id: rowId, error: err.message };
  }
}

// Shared sign-off for plain-text emails, so every message reads the same way.
const SIGNATURE = '\n\nSolomon Rise & Care Association';

module.exports = { send, SIGNATURE, fromHeader };
