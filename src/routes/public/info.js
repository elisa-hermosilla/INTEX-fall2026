// The pages under "Info" in the top bar. In v0.1 these were sections of one
// long /info page; the team asked for separate pages so each has its own
// address and the map can be much larger:
//   /impact               Impact & Results: map and key results charts
//   /stories              Stories (with search)
//   /projects             Projects & Businesses
//   /documents            Documents (called "Accountability" in v0.1)
//   /university-projects  University Projects: the project board
// /info and its old links redirect to the matching new page.
//
// Everything is rendered on the server from published content and the
// report views, so each page reads on the first request with no JavaScript.
// (res.locals.md and excerpt are set by the pages router, which runs first.)

const express = require('express');
const q = require('../../db/queries/public');
const charts = require('../../services/charts');
const exchangeRate = require('../../services/exchange-rate');

const router = express.Router();

// ---------------------------------------------------------------- Impact & Results
router.get('/impact', async (req, res) => {
  const [page, pillars, projects, key] = await Promise.all([q.pageBlocks('info'), q.pillars(), q.projects(), q.keyResults()]);
  const mapPillar = pillars.find((p) => p.code === req.query.pillar) || null;

  // Charts are small inline SVG drawn here on the server (no chart library),
  // so they cost almost nothing on first load.
  const note = 'From approved field entries.';
  const chartHtml = [
    charts.barChart({ title: 'People served by quarter', data: key.quarters.map((r) => ({ label: charts.quarterLabel(r.quarter_start), value: r.people_served })), asOf: key.asOf, note, categoryLabel: 'Quarter', valueLabel: 'People served' }),
    charts.barChart({ title: 'People employed by SR&C businesses', data: key.employed.map((r) => ({ label: charts.monthLabel(r.month), value: r.employees })), asOf: key.asOf, note, variant: 'alt', categoryLabel: 'Month', valueLabel: 'People employed' }),
    charts.barChart({ title: 'Entries by pillar', data: key.byPillar.map((r) => ({ label: r.pillar_name, value: r.entries })), asOf: key.asOf, note, variant: 'warm', categoryLabel: 'Pillar', valueLabel: 'Approved entries' }),
  ];

  res.render('public/impact', {
    title: 'Impact & Results',
    description: page.intro.text,
    page, pillars, mapPillar, chartHtml,
    projects: mapPillar ? projects.filter((p) => p.pillar_code === mapPillar.code) : projects,
  });
});

// ---------------------------------------------------------------- Stories
router.get('/stories', async (req, res) => {
  const search = String(req.query.q || '').trim().slice(0, 100);
  const [page, stories] = await Promise.all([q.pageBlocks('stories'), q.stories({ q: search, limit: 48 })]);
  res.render('public/stories', { title: 'Stories', description: page.intro.text, page, stories, search });
});

// ---------------------------------------------------------------- Projects & Businesses
router.get('/projects', async (req, res) => {
  const [page, all, businesses, rate, monthly] = await Promise.all([
    q.pageBlocks('business-profiles'), q.projects(), q.businesses(), exchangeRate.sbdToUsd(), q.allBusinessMonthly(),
  ]);
  res.render('public/projects', {
    title: 'Projects & Businesses',
    description: 'The projects Solomon Rise & Care Association runs and the small businesses it has started in the Solomon Islands.',
    page, rate,
    // Businesses are also rows in the project table; they get their own cards below.
    projects: all.filter((p) => p.type !== 'business'),
    // Each business card gets its month-by-month revenue for a small trend line.
    businesses: businesses.map((b) => ({ ...b, monthly: monthly[b.id] || [], revenueUsd: exchangeRate.toUsd(b.monthly_revenue, rate) })),
  });
});

// ---------------------------------------------------------------- Documents
// The files themselves are served by /documents/:id/file (routes/media.js).
router.get('/documents', async (req, res) => {
  const [page, documents] = await Promise.all([q.pageBlocks('documents'), q.documents()]);
  res.render('public/documents', { title: 'Documents', description: page.intro.text, page, documents });
});

// ---------------------------------------------------------------- University Projects
// The project board: open problems, how applying works, and the rubric
// reviewers score against. Each problem's own page (and its apply form) is
// in routes/public/university.js.
router.get('/university-projects', async (req, res) => {
  const [page, problems, rubric] = await Promise.all([q.pageBlocks('university-projects'), q.openProblems(), q.rubricCriteria()]);
  res.render('public/university-projects', { title: 'University Projects', description: page.intro.text, page, problems, rubric });
});

// ---------------------------------------------------------------- old addresses
// /info was one page with sections. A fragment (#stories) never reaches the
// server, so only the query string can tell us what the visitor wanted:
// a story search goes to Stories, anything else to Impact & Results.
router.get('/info', (req, res) => {
  const search = String(req.query.q || '').trim().slice(0, 100);
  if (search) return res.redirect(301, `/stories?q=${encodeURIComponent(search)}`);
  const pillar = String(req.query.pillar || '');
  return res.redirect(301, /^[a-z_]{1,30}$/.test(pillar) ? `/impact?pillar=${pillar}` : '/impact');
});

module.exports = router;
