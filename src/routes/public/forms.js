// Public form submissions: the Get involved inquiry form and the Contact
// page's quick message. Both create an inquiry through the shared intake
// service, so repeat submitters, triage, auto-reply and ownership work the
// same way whichever form was used.
//
// Spam protection (team decision, no CAPTCHA):
//   - a hidden "honeypot" field that people never see but bots fill in;
//   - at most 5 submissions per IP address per hour;
//   - the AI triage spam flag (applied inside the intake service).

const express = require('express');
const q = require('../../db/queries/public');
const inquiries = require('../../services/inquiries');
const { publicFormLimit } = require('../../middleware/security');

const router = express.Router();

const asArray = (v) => (v === undefined || v === null || v === '' ? [] : Array.isArray(v) ? v : [v]);
const text = (v) => (typeof v === 'string' ? v : '');

// A filled honeypot means a bot. It gets the normal confirmation page so it
// learns nothing, and nothing is saved.
const isBot = (body) => text(body.website).trim() !== '';

// Where the form was sent from. Prefer the hidden field the page filled in;
// only local paths are accepted.
function sourcePage(req) {
  const given = text(req.body.source_page);
  return given.startsWith('/') && !given.startsWith('//') ? given.slice(0, 255) : req.path;
}

// ---------------------------------------------------------------- inquiry form
router.post('/get-involved', publicFormLimit, async (req, res) => {
  const body = req.body || {};
  if (isBot(body)) return res.redirect(303, '/get-involved/thanks');

  const { values, errors, options } = await inquiries.validate({ ...body, source_page: sourcePage(req) });
  if (Object.keys(errors).length) {
    // Show the form again on its own page with what the person typed and
    // each problem next to its field.
    return res.status(422).render('public/inquiry-form-page', {
      title: 'Tell us how you would like to help',
      description: '',
      noindex: true,
      options,
      errors,
      sourcePage: sourcePage(req),
      values: {
        inquiry_type: text(body.inquiry_type),
        name: text(body.name),
        email: text(body.email),
        phone: text(body.phone),
        organization: text(body.organization),
        job_title: text(body.job_title),
        region: text(body.region),
        pillars: asArray(body.pillars).map(String),
        support: asArray(body.support).map(String),
        giving_range: text(body.giving_range),
        academic_program: text(body.academic_program),
        message: text(body.message),
        consent: text(body.consent),
        newsletter: text(body.newsletter),
      },
    });
  }

  await inquiries.create(values, req);
  // POST/Redirect/GET: refreshing the confirmation page cannot send the form twice.
  return res.redirect(303, '/get-involved/thanks');
});

// ---------------------------------------------------------------- contact quick message
router.post('/contact', publicFormLimit, async (req, res) => {
  const body = req.body || {};
  if (isBot(body)) return res.redirect(303, '/contact/thanks');

  const { values, errors } = await inquiries.validate({ ...body, source_page: '/contact' }, { quick: true });
  if (Object.keys(errors).length) {
    return res.status(422).render('public/contact', {
      title: 'Contact',
      description: '',
      page: await q.pageBlocks('contact'),
      errors,
      values: { name: text(body.name), email: text(body.email), message: text(body.message), consent: text(body.consent) },
    });
  }
  await inquiries.create(values, req);
  return res.redirect(303, '/contact/thanks');
});

module.exports = router;
