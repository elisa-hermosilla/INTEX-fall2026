// Public pages: Home, About, Get Involved, Contact and the detail pages
// their cards lead to (the pages under Info are in info.js). Every page is rendered on the server
// from published content and the report views, so it is readable on the
// first request with no JavaScript.

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const q = require('../../db/queries/public');
const charts = require('../../services/charts');
const markdown = require('../../services/markdown');
const exchangeRate = require('../../services/exchange-rate');
const inquiries = require('../../services/inquiries');
const siteContact = require('../../services/site-contact');
const config = require('../../config');
const v = require('../../validation');
const { fmtMoney } = require('../../view-helpers');

const router = express.Router();

// Markdown helpers for every public template (also used by the form routes,
// which run after this router).
router.use((req, res, next) => {
  res.locals.md = markdown.render;
  res.locals.excerpt = markdown.excerpt;
  // The one address a page should be known by (PUB-06): this site's address
  // from APP_BASE_URL plus the path, and only the query parts that change what
  // the page is (the Projects tab and pillar filter). Never the Host header.
  const keep = new URLSearchParams();
  if (req.path === '/projects') {
    if (req.query.tab === 'businesses') keep.set('tab', 'businesses');
    if (typeof req.query.pillar === 'string' && /^[a-z_]{1,30}$/.test(req.query.pillar)) keep.set('pillar', req.query.pillar);
  }
  res.locals.canonicalUrl = config.appBaseUrl + (req.path === '/' ? '' : req.path) + (keep.toString() ? '?' + keep : '');
  // A story's address: its web address name, or its number when the name is
  // all digits (a numeric name could otherwise take over another story's number).
  res.locals.storyPath = (s) => '/stories/' + (/^[0-9]+$/.test(String(s.slug)) ? s.id : encodeURIComponent(s.slug));
  next();
});

// Cache-Control for public pages (PUB-06): a minute, so a busy page costs the
// database little but an edit in Site Management shows quickly. Pages that
// contain a one-time form token override this with "private, no-store".
// Only successful GET pages are cached: errors and posts never are.
router.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    const original = res.render;
    res.render = function render(...args) {
      if (!res.get('Cache-Control') && res.statusCode === 200) res.set('Cache-Control', 'public, max-age=60');
      return original.apply(this, args);
    };
  }
  next();
});

// The office contact details for the footer of every public page.
router.use(siteContact.locals);

// Values for the inquiry form partial. "type" pre-selects the inquiry type,
// which is how the Donate and path buttons work without JavaScript.
function blankInquiry(type, options) {
  const known = options.types.some((t) => t.code === type);
  return { inquiry_type: known ? type : '', name: '', email: '', phone: '', organization: '', job_title: '', region: '', pillars: [], support: [], giving_range: '', academic_program: '', message: '', consent: '', newsletter: '' };
}

const notFound = (res) =>
  res.status(404).render('error', { title: 'Page not found', heading: 'Page not found', message: 'That address does not match any page on this site.' });

// ---------------------------------------------------------------- hub pages
router.get('/', async (req, res) => {
  // The three pillars are no longer on Home (v0.2: they live on About only).
  const [home, about, results, stories, partners] = await Promise.all([q.pageBlocks('home'), q.pageBlocks('about'), q.headline(), q.stories({ limit: 1 }), q.partners()]);
  res.render('public/home', {
    title: 'Solomon Rise & Care Association',
    description: markdown.excerpt(home.hero_intro.text, 160),
    home, about, results, story: stories[0] || null, partners,
  });
});

router.get('/about', async (req, res) => {
  // "What guides us" and the partners strip are on Home only (v0.2).
  const [about, pillars, board] = await Promise.all([q.pageBlocks('about'), q.pillars(), q.boardMembers()]);
  res.render('public/about', {
    title: 'About us',
    description: 'The history, focus areas, board and legal status of Solomon Rise & Care Association.',
    about, pillars, board,
  });
});

// The pages that used to be sections of /info (impact map, stories, projects,
// documents, university projects) are in routes/public/info.js.

// Where each button's inquiry form lives as a full page. The same address is
// the link's href, so the buttons work with JavaScript off; with it on,
// site.js opens the form in a pop-up instead (see data-inquiry-open).
router.get('/get-involved', async (req, res) => {
  // Old links such as /get-involved?type=donor used to pre-fill a form on
  // this page. The form now has its own address.
  if (req.query.type) return res.redirect(`/get-involved/form?type=${encodeURIComponent(String(req.query.type).slice(0, 30))}`);
  const page = await q.pageBlocks('get-involved');
  return res.render('public/get-involved', { title: 'Get Involved', description: markdown.excerpt(page.intro.text, 160), page });
});

// The inquiry form on its own page: the no-JavaScript fallback, the target
// of direct links, and where validation errors are shown without JavaScript.
// With ?fragment=1 only the form is returned, for the pop-up.
router.get('/get-involved/form', async (req, res) => {
  // The form holds a one-time token: no browser or cache may hand it to someone else.
  res.set('Cache-Control', 'private, no-store');
  const options = await inquiries.formOptions();
  const fragment = req.query.fragment === '1';
  const locals = {
    title: 'Tell us how you would like to help',
    description: 'Send Solomon Rise & Care Association an inquiry about giving, partnering, a university project or a question.',
    options,
    values: blankInquiry(String(req.query.type || ''), options),
    errors: {},
    // In the pop-up, record the page the visitor was on, not the fragment address.
    sourcePage: (fragment && String(req.query.from || '').startsWith('/') && !String(req.query.from).startsWith('//') ? String(req.query.from) : req.originalUrl).slice(0, 255),
  };
  if (fragment) return res.render('public/partials/inquiry-form', { ...locals, headingTag: 'h2', inDialog: true });
  return res.render('public/inquiry-form-page', locals);
});

const INQUIRY_STEPS = ['You will get an email confirming we received it.', 'Someone from the SR&C office reads every inquiry.', 'We reply within 5 business days.'];

router.get('/get-involved/thanks', (req, res) => {
  res.render('public/thanks', { title: 'Thank you', heading: 'Thank you. We have your inquiry.', steps: INQUIRY_STEPS, noindex: true });
});

router.get('/contact', async (req, res) => {
  res.set('Cache-Control', 'private, no-store'); // the form holds a one-time token
  res.render('public/contact', {
    title: 'Contact',
    description: 'Email or call Solomon Rise & Care Association, or send a quick message. Someone from the office reads every message.',
    page: await q.pageBlocks('contact'),
    values: { name: '', email: '', message: '', consent: '' },
    errors: {},
  });
});

router.get('/contact/thanks', (req, res) => {
  res.render('public/thanks', {
    title: 'Message sent',
    heading: 'Thank you. Your message is on its way.',
    steps: ['You will get an email confirming we received it.', 'We reply within 5 business days.'],
    noindex: true,
  });
});

// "Donate" has no payment page (a deliberate team decision): it leads to the
// donor inquiry form.
router.get('/donate', (req, res) => res.redirect('/get-involved/form?type=donor'));

// ---------------------------------------------------------------- detail pages
router.get('/pillars/:slug', async (req, res) => {
  const pillars = await q.pillars();
  const pillar = pillars.find((p) => p.slug === req.params.slug);
  if (!pillar) return notFound(res);
  const [page, results, goals, projects, stories] = await Promise.all([
    q.pageBlocks(`focus-${pillar.code.replace(/_/g, '-')}`), q.pillarResults(pillar.id), q.pillarGoals(pillar.id), q.projects({ pillarId: pillar.id }), q.stories({ pillarId: pillar.id, limit: 1 }),
  ]);
  return res.render('public/pillar', {
    title: `${pillar.name}: goals, projects and results`,
    description: markdown.excerpt(page.intro.text || pillar.intro, 160),
    pillar, pillars, page, results, goals, projects, story: stories[0] || null,
  });
});

router.get('/businesses/:slug', async (req, res) => {
  const business = await q.businessBySlug(req.params.slug);
  if (!business) return notFound(res);
  // The rate service is asked only when this page shows a dollar amount (PUB-05).
  const monthly = await q.businessMonthly(business.id);
  const rate = business.monthly_revenue !== null ? await exchangeRate.sbdToUsd() : null;
  const asOf = business.metrics_date;
  const chartHtml = charts.lineChart({
    title: 'Monthly revenue (SBD)',
    data: monthly.map((m) => ({ label: charts.monthLabel(m.month), value: m.monthly_revenue })),
    asOf,
    note: 'From approved field entries.',
    categoryLabel: 'Month',
    valueLabel: 'Revenue (SBD)',
    format: (v) => fmtMoney(v, 'SBD'),
  });
  return res.render('public/business', {
    title: business.name,
    description: markdown.excerpt(business.description, 155),
    business, monthly, chartHtml, rate,
    revenueUsd: exchangeRate.toUsd(business.monthly_revenue, rate),
  });
});

// Story addresses (PUB-06). A story is found by ONE query, by number first and
// then by name (q.story), so a story named "2" never hides story number 2.
// When the name in the address is not the story's current one:
//   - a number leads to the readable name (301);
//   - an OLD name (the story was renamed) is looked up in Area C's list of old
//     names, storyByOldSlug(slug) in src/services/stories.js, and leads to the
//     story's current address. That module may not exist in every build, so it
//     is loaded defensively: without it an old name is simply "not found".
// Contract: storyByOldSlug(slug) resolves to { slug } (the story's CURRENT address
// name) or null. Only a successful load is remembered; a missing module is
// looked for again on the next unknown address (rare, and cheap).
let storyService = null;
function oldStoryAddress(slug) {
  if (!storyService) {
    try {
      storyService = require('../../services/stories');
    } catch (err) {
      if (err.code !== 'MODULE_NOT_FOUND' || !String(err.message).includes('services/stories')) throw err;
      return null;
    }
  }
  return typeof storyService.storyByOldSlug === 'function' ? storyService.storyByOldSlug(slug) : null;
}

router.get('/stories/:slug', async (req, res) => {
  const key = String(req.params.slug);
  const story = await q.story(key);
  if (!story) {
    const moved = await oldStoryAddress(key);
    if (moved && moved.slug) return res.redirect(301, `/stories/${encodeURIComponent(moved.slug)}`);
    return notFound(res);
  }
  // Old numeric links (and a name that differs only by what was typed) move to the readable address.
  const canonical = res.locals.storyPath(story);
  if (canonical !== `/stories/${encodeURIComponent(key)}`) return res.redirect(301, canonical);
  const more = (await q.stories({ limit: 4 })).filter((s) => s.id !== story.id).slice(0, 3);
  return res.render('public/story', { title: story.title, description: markdown.excerpt(story.body, 155), story, more });
});

// The privacy policy is kept as a Markdown document in docs/ (so the team
// reviews one copy). Once staff write their own text in Site management,
// that published text is shown instead.
const PRIVACY_FILE = path.join(__dirname, '..', '..', '..', 'docs', 'privacy-policy.md');

router.get('/privacy', async (req, res) => {
  const page = await q.pageBlocks('privacy');
  let body = page.body.text;
  const isPlaceholder = !body || /^\[.*\]$/s.test(body.trim());
  if (isPlaceholder && fs.existsSync(PRIVACY_FILE)) {
    body = fs
      .readFileSync(PRIVACY_FILE, 'utf8')
      .replace(/^\s*#\s+.*\n/, '') // the page supplies its own heading
      .replace(/^\s*(>\s*)?\**DRAFT[^\n]*\n/im, ''); // the "DRAFT - team to review" marker is for the team, not visitors
  } else if (isPlaceholder) {
    body = 'Our full privacy policy is being finalized. Until then: we collect only what you type into our forms, we use it only to reply to you, and we never sell it.';
  }
  res.render('public/privacy', { title: 'Privacy policy', description: 'How Solomon Rise & Care Association collects, uses and protects personal information.', body });
});

module.exports = router;
