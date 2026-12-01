// Public pages: five hub pages (each one page with linkable sections) and
// the detail pages their cards lead to. Every page is rendered on the server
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
const { fmtMoney } = require('../../view-helpers');

const router = express.Router();

// Markdown helpers for every public template (also used by the form routes,
// which run after this router).
router.use((req, res, next) => {
  res.locals.md = markdown.render;
  res.locals.excerpt = markdown.excerpt;
  next();
});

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
  const [home, about, results, pillars, stories, partners] = await Promise.all([q.pageBlocks('home'), q.pageBlocks('about'), q.headline(), q.pillars(), q.stories({ limit: 1 }), q.partners()]);
  res.render('public/home', {
    title: 'Solomon Rise & Care Association',
    description: home.hero_intro.text,
    home, about, results, pillars, story: stories[0] || null, partners,
  });
});

router.get('/about', async (req, res) => {
  const [about, pillars, board, partners] = await Promise.all([q.pageBlocks('about'), q.pillars(), q.boardMembers(), q.partners()]);
  res.render('public/about', {
    title: 'About us',
    description: 'The mission, history, focus areas, board and partners of Solomon Rise & Care Association.',
    about, pillars, board, partners,
  });
});

router.get('/info', async (req, res) => {
  const search = String(req.query.q || '').trim().slice(0, 100);
  const [info, pillars, projects, key, stories, businesses, businessIntro, documents, rate, monthly] = await Promise.all([
    q.pageBlocks('info'), q.pillars(), q.projects(), q.keyResults(), q.stories({ q: search, limit: 12 }), q.businesses(), q.pageBlocks('business-profiles'), q.documents(), exchangeRate.sbdToUsd(), q.allBusinessMonthly(),
  ]);
  const mapPillar = pillars.find((p) => p.code === req.query.pillar) || null;

  // Charts are small inline SVG drawn here on the server (no chart library),
  // so they cost almost nothing on first load.
  const note = 'From approved field entries.';
  const chartHtml = [
    charts.barChart({ title: 'People served by quarter', data: key.quarters.map((r) => ({ label: charts.quarterLabel(r.quarter_start), value: r.people_served })), asOf: key.asOf, note, categoryLabel: 'Quarter', valueLabel: 'People served' }),
    charts.barChart({ title: 'People employed by SRCA businesses', data: key.employed.map((r) => ({ label: charts.monthLabel(r.month), value: r.employees })), asOf: key.asOf, note, variant: 'alt', categoryLabel: 'Month', valueLabel: 'People employed' }),
    charts.barChart({ title: 'Entries by pillar', data: key.byPillar.map((r) => ({ label: r.pillar_name, value: r.entries })), asOf: key.asOf, note, variant: 'warm', categoryLabel: 'Pillar', valueLabel: 'Approved entries' }),
  ];

  res.render('public/info', {
    title: 'Info: impact map, results and stories',
    description: info.intro.text,
    info, pillars, mapPillar, projects: mapPillar ? projects.filter((p) => p.pillar_code === mapPillar.code) : projects,
    chartHtml, stories, search, businessIntro, documents, rate,
    // Each business card gets its month-by-month revenue for a small trend line.
    businesses: businesses.map((b) => ({ ...b, monthly: monthly[b.id] || [], revenueUsd: exchangeRate.toUsd(b.monthly_revenue, rate) })),
  });
});

router.get('/get-involved', async (req, res) => {
  const [page, options, problems] = await Promise.all([q.pageBlocks('get-involved'), inquiries.formOptions(), q.openProblems()]);
  res.render('public/get-involved', {
    title: 'Get involved',
    description: page.intro.text,
    page, options, problems,
    values: blankInquiry(String(req.query.type || ''), options),
    errors: {},
    sourcePage: req.originalUrl.slice(0, 255),
  });
});

// The same inquiry form on its own page. Validation errors are shown here.
router.get('/get-involved/form', async (req, res) => {
  const options = await inquiries.formOptions();
  res.render('public/inquiry-form-page', {
    title: 'Tell us how you would like to help',
    description: 'Send Solomon Rise & Care Association an inquiry about giving, partnering or a university project.',
    options,
    values: blankInquiry(String(req.query.type || ''), options),
    errors: {},
    sourcePage: req.originalUrl.slice(0, 255),
  });
});

router.get('/get-involved/thanks', (req, res) => {
  res.render('public/thanks', {
    title: 'Thank you',
    heading: 'Thank you. We have your inquiry.',
    steps: ['You will get an email confirming we received it.', 'A named member of the SRCA team reads every inquiry.', 'We reply within 5 business days.'],
    noindex: true,
  });
});

router.get('/contact', async (req, res) => {
  res.render('public/contact', {
    title: 'Contact',
    description: 'Email Solomon Rise & Care Association or send a quick message. A named person reads every message.',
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
router.get('/donate', (req, res) => res.redirect('/get-involved?type=donor#inquiry-form'));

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
    description: pillar.intro,
    pillar, pillars, page, results, goals, projects, story: stories[0] || null,
  });
});

router.get('/businesses/:slug', async (req, res) => {
  const business = await q.businessBySlug(req.params.slug);
  if (!business) return notFound(res);
  const [monthly, rate] = await Promise.all([q.businessMonthly(business.id), exchangeRate.sbdToUsd()]);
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

router.get('/stories/:slug', async (req, res) => {
  const story = await q.story(req.params.slug);
  if (!story) return notFound(res);
  // Old numeric links move to the readable address.
  if (story.slug !== req.params.slug) return res.redirect(301, `/stories/${story.slug}`);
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
    body = 'Our full privacy policy is being finalised. Until then: we collect only what you type into our forms, we use it only to reply to you, and we never sell it.';
  }
  res.render('public/privacy', { title: 'Privacy policy', description: 'How Solomon Rise & Care Association collects, uses and protects personal information.', body });
});

module.exports = router;
