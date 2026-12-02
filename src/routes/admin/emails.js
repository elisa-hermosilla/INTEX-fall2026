// Email templates (admins only): shows every email the app sends, rendered
// with made-up sample data, in both its HTML and its plain-text form.
//
// Nothing on this page reads or changes real data. The one action, "Send
// test email to me", sends the chosen template (still with the sample data)
// to the signed-in admin's own address through whichever email mode is
// configured, so the team can check Amazon SES end to end.

const express = require('express');
const email = require('../../email');
const templates = require('../../email/render');
const audit = require('../../services/audit');
const config = require('../../config');
const { requireAdmin } = require('../../middleware/auth');

const router = express.Router();

const known = (name) => templates.list().find((t) => t.name === name);

// The address the admin is using right now. The preview's logo is loaded
// from here rather than APP_BASE_URL, so it also shows on a laptop where
// APP_BASE_URL still points at another port or at the live site.
const origin = (req) => `${req.protocol}://${req.get('host')}`;

router.get('/email-templates', requireAdmin, async (req, res) => {
  const list = templates.list();
  const current = known(req.query.t) || list[0];
  const rendered = await templates.render(current.name, templates.sample(current.name), { baseUrl: origin(req) });
  res.render('admin/emails/index', {
    title: 'Email templates',
    section: 'emails',
    styles: ['/css/admin-emails.css'],
    list,
    current,
    subject: rendered.subject,
    text: rendered.text,
    emailMode: config.email.mode,
    fromHeader: email.fromHeader(),
    replyTo: config.email.replyTo,
  });
});

// The HTML version on its own, shown inside an <iframe> on the page above.
// It is a whole HTML document with its own styles, so it cannot simply be
// placed inside the admin page. The stricter policy below is for this one
// response: an email never needs scripts, forms or anything from another
// site, so none are allowed even if a template were ever to contain them.
router.get('/email-templates/:name/html', requireAdmin, async (req, res, next) => {
  if (!known(req.params.name)) return next();
  const rendered = await templates.render(req.params.name, templates.sample(req.params.name), { baseUrl: origin(req) });
  res.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'");
  return res.type('html').send(rendered.html);
});

router.post('/email-templates/:name/send', requireAdmin, async (req, res, next) => {
  const entry = known(req.params.name);
  if (!entry) return next();
  // Links and the logo in a real email must use the public address.
  const rendered = await templates.render(entry.name, templates.sample(entry.name));
  // Saved as type "other": a test must not look like a real sign-in code or
  // invite in the email log.
  const result = await email.send({ to: req.user.email, ...rendered, type: 'other', subject: `[TEST] ${rendered.subject}`, sentByUserId: req.user.id });
  await audit.log(req, { action: 'send_test', table: 'crm.email_message', recordId: result.id, summary: `Sent a test of the "${entry.label}" email template to ${req.user.email}${result.ok ? '' : ' (failed)'}` });
  if (result.ok) {
    req.flash('success', config.email.mode === 'ses' ? `Test email sent to ${req.user.email} through Amazon SES.` : `Dev mode: nothing was really sent. The email was printed in the terminal and saved as ${result.devFile || 'a file in storage/dev-emails/'}.`);
  } else {
    // The provider's own words (for example "Email address is not verified")
    // are the quickest way for an admin to see what to fix in SES.
    req.flash('error', `The test email could not be sent: ${result.error}`);
  }
  return res.redirect(`/admin/email-templates?t=${encodeURIComponent(entry.name)}`);
});

module.exports = router;
