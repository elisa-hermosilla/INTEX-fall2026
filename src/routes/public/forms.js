// Public form submissions: the Get Involved inquiry form and the Contact
// page's quick message. Both create an inquiry through the shared intake
// service, so repeat submitters, triage, auto-reply and ownership work the
// same way whichever form was used.
//
// Spam protection (team decision, no CAPTCHA):
//   - a hidden "honeypot" field that people never see but bots fill in;
//   - at most 10 ACCEPTED submissions per IP address per hour, with a separate
//     counter for each form (PUB-01: publicFormLimit in middleware/security.js
//     does not count a response with a 4xx status, so every refusal below
//     answers 422 and a visitor's typing mistakes never use up the allowance);
//   - the AI triage spam flag (applied inside the intake service).
//
// A honeypot hit gets the normal confirmation (a 303 or the thank-you
// message), so the bot learns nothing, and nothing is saved. Because it looks
// accepted it counts toward that address's limit: a bot posting in a loop is
// slowed down, and a visitor sharing the address still has their own
// separate counter per form.
//
// Double submits (PUB-03): every form carries a one-time token (onceField()).
// The first post with a token is handled; a second one (double click, Back
// button, second tab) is answered like the first and does nothing.

const express = require('express');
const q = require('../../db/queries/public');
const inquiries = require('../../services/inquiries');
const submitOnce = require('../../services/submit-once');
const v = require('../../validation');
const { publicFormLimit } = require('../../middleware/security');

const router = express.Router();

const asArray = (x) => (x === undefined || x === null || x === '' ? [] : Array.isArray(x) ? x : [x]);
const text = (x) => (typeof x === 'string' ? x : '');

// A filled honeypot means a bot, whatever shape the field arrived in
// (website=x, website[]=x, website[a]=x).
const isBot = (body) => v.isFilled(body.website);

// Where the form was sent from. Prefer the hidden field the page filled in;
// only local paths are accepted.
function sourcePage(req) {
  const given = text(req.body.source_page);
  return given.startsWith('/') && !given.startsWith('//') ? given.slice(0, 255) : req.path;
}

// The pop-up sends the same form with fetch and marks the request, so the
// server can answer with just the form (with errors) or just the thank-you
// message instead of a whole page.
const fromDialog = (req) => req.get('x-requested-with') === 'srca-inquiry-dialog';

// A page with a one-time token in it is different for every visitor, so no
// browser or cache may keep it and show it to someone else.
const noStore = (res) => res.set('Cache-Control', 'private, no-store');

const STEPS = ['You will get an email confirming we received it.', 'Someone from the SR&C office reads every inquiry.', 'We reply within 5 business days.'];
// The Contact page's quick message has its own wording (the same as its thank-you page, /contact/thanks).
const CONTACT_THANKS = { heading: 'Thank you. Your message is on its way.', steps: ['You will get an email confirming we received it.', 'We reply within 5 business days.'] };

// ---------------------------------------------------------------- inquiry form
router.post('/get-involved', publicFormLimit('inquiry'), async (req, res) => {
  noStore(res);
  const body = req.body;
  const token = body._once;
  const done = () => (fromDialog(req) ? res.render('public/partials/inquiry-thanks', { steps: STEPS }) : res.redirect(303, '/get-involved/thanks'));
  if (isBot(body)) return done();

  // A repeat of a form that was already handled is answered like the first.
  const once = await submitOnce.claim(token);
  if (once.repeat) return done();

  const { values, errors, options } = await inquiries.validate({ ...body, source_page: sourcePage(req) });
  if (Object.keys(errors).length) {
    await submitOnce.release(token);
    // Show the form again with what the person typed and each problem next
    // to its field: inside the pop-up, or on the form's own page. 422 is a
    // 4xx, so this attempt is not counted against the hourly limit.
    const locals = {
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
    };
    if (fromDialog(req)) return res.status(422).render('public/partials/inquiry-form', { ...locals, headingTag: 'h2', inDialog: true });
    return res.status(422).render('public/inquiry-form-page', locals);
  }

  try {
    await inquiries.create(values, req);
  } catch (err) {
    // Give the token back so the visitor can try the same form again.
    await submitOnce.release(token);
    throw err;
  }
  await submitOnce.finish(token, '/get-involved/thanks');
  // POST/Redirect/GET: refreshing the confirmation page cannot send the form twice.
  return done();
});

// ---------------------------------------------------------------- contact quick message
// Creates an "Ask a question" inquiry (v0.2), so it is triaged and answered
// like every other inquiry. Whatever inquiry_type is sent with it is ignored
// (PUB-06: it used to turn this short form into a donor inquiry).
router.post('/contact', publicFormLimit('contact'), async (req, res) => {
  noStore(res);
  const body = req.body;
  const token = body._once;
  // v0.6: with JavaScript the form is sent in the background (site.js) and
  // the thank-you shows in the pop-up, like the inquiry form. The form stays
  // on the page, so the answer carries a fresh one-time token for it: a
  // second message can then be sent without reloading. Without JavaScript the
  // thank-you page is the answer, as before.
  const done = () => {
    if (!fromDialog(req)) return res.redirect(303, '/contact/thanks');
    res.set('X-Next-Token', submitOnce.issue());
    return res.render('public/partials/inquiry-thanks', CONTACT_THANKS);
  };
  if (isBot(body)) return done();

  const once = await submitOnce.claim(token);
  if (once.repeat) return done();

  const { values, errors } = await inquiries.validate({ ...body, source_page: '/contact' }, { quick: true });
  if (Object.keys(errors).length) {
    await submitOnce.release(token);
    const typed = { name: text(body.name), email: text(body.email), message: text(body.message), consent: text(body.consent) };
    // In the background: just the form, with the problems marked, to replace the one in the page.
    if (fromDialog(req)) return res.status(422).render('public/partials/contact-form', { errors, values: typed });
    return res.status(422).render('public/contact', {
      title: 'Contact',
      description: '',
      page: await q.pageBlocks('contact'),
      errors,
      values: { name: text(body.name), email: text(body.email), message: text(body.message), consent: text(body.consent) },
    });
  }
  try {
    await inquiries.create(values, req);
  } catch (err) {
    await submitOnce.release(token);
    throw err;
  }
  await submitOnce.finish(token, '/contact/thanks');
  return done();
});

module.exports = router;
